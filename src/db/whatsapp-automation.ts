import { lockWhatsAppService } from "./managed-whatsapp-service.ts";
import type { createConnection } from "./connection.ts";
import { preferenceRetentionDays, preferredLanguages } from "../lib/whatsapp/preferences.ts";
import { generateAnswer } from "../lib/assistant/provider.ts";
import { whatsappAssistantConfig, whatsappAutomationEnabled, whatsappAutomationLimit } from "../lib/whatsapp/automation.ts";
import { costMicros, whatsappPriceConfiguration, whatsappReservationMicros } from "../lib/whatsapp/pricing.ts";
import type { WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

export async function prepareWhatsAppReply(
  client: ReturnType<typeof createConnection>,
  route: WhatsAppRoute,
  inboundId: string,
  model: { send: typeof fetch; key?: string; resolveKey?: () => Promise<string | undefined> },
) {
  const agentId = route.agentId;
  if (!agentId || !whatsappAutomationEnabled(route)) return;
  const key = model.resolveKey ? await model.resolveKey() : model.key;
  const claim = await client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const service = await lockWhatsAppService(tx, route.businessId);
    if (!service || service.suspended) return;
    await tx`select pg_advisory_xact_lock(hashtextextended(${"whatsapp-automation:" + route.businessId}, 0))`;
    const [source] = await tx`
      select c.id as thread,c.channel_id,c.customer_id,m.body,m.occurred_at,c.automation_epoch,a.access_generation,cfg.settings
      from messages m
      join businesses b on b.id=m.business_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join agents a on a.business_id=c.business_id and a.id=c.agent_id and a.published_version=c.agent_version
      join agent_configurations cfg on cfg.business_id=a.business_id and cfg.agent_id=a.id and cfg.version=c.agent_version
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where m.business_id=${route.businessId} and m.id=${inboundId} and m.direction='inbound'
        and (b.whatsapp_service_changed_at is null or m.created_at>=b.whatsapp_service_changed_at)
        and m.access_generation=a.access_generation and m.occurred_at between now()-interval '24 hours' and now()
        and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
        and a.id=${agentId} and a.active and not c.test_mode and not c.needs_human and c.closed_at is null
      for update of c`;
    if (!source) return;

    const [attempted] = await tx`select 1 from whatsapp_ai_attempts attempt join messages original on original.business_id=attempt.business_id
      and original.id=attempt.source_message_id where attempt.source_message_id=${inboundId}
        or (original.conversation_id=${source.thread} and attempt.state='running')`;
    if (attempted) return;
    const [already] = await tx`select 1 from whatsapp_outbox o join messages m
      on m.business_id=o.business_id and m.id=o.message_id
      where o.business_id=${route.businessId} and
        (o.source_message_id=${inboundId} or (m.conversation_id=${source.thread} and o.state in ('queued','uncertain'))) limit 1`;
    if (already) return;
    const [latest] = await tx`select id from messages where conversation_id=${source.thread}
      and direction='inbound' order by occurred_at desc,id desc limit 1`;
    if (latest?.id !== inboundId) return;

    const [result] = await tx`select exists (
      select 1 from conversation_assignments where conversation_id=${source.thread} and ended_at is null
    ) as assigned`;
    if (result.assigned) return;
    const [workspace] = await tx`select exists (
      select 1 from managed_workspace_provisions where business_id=${route.businessId}
    ) as managed`;
    const handoff = async () => {
      await tx`update conversations set needs_human=true where id=${source.thread}`;
      await tx`insert into audit_events(business_id,action,target_id)
        values(${route.businessId},'whatsapp.automation.handoff',${source.thread})`;
      return { state: "handoff" as const };
    };
    if (!key) return handoff();
    const config = whatsappAssistantConfig(source.settings, workspace.managed);
    if (!config ||
        typeof source.body !== "string" || source.body.length > 3000) return handoff();
    const [usage] = await tx<{ turns: number; reserved_at: string }[]>`
      select count(*)::int as turns, statement_timestamp()::text as reserved_at from audit_events
      where business_id=${route.businessId} and action='whatsapp.automation.attempt'
        and created_at >= statement_timestamp()-interval '1 hour'`;
    if (usage.turns >= whatsappAutomationLimit()) return handoff();
    const pricing = whatsappPriceConfiguration(route.businessId, config.model);
    if (!pricing) return handoff();
    const reserve = whatsappReservationMicros(pricing.price);
    const [budget] = await tx`select coalesce(sum(coalesce(estimated_cost_micros,reserved_cost_micros,0)),0)::text as consumed,
      coalesce(bool_or(estimated_cost_micros > reserved_cost_micros),false) as exceeded
      from whatsapp_ai_attempts where business_id=${route.businessId}
        and created_at >= date_trunc('day', ${usage.reserved_at}::timestamptz at time zone 'UTC') at time zone 'UTC'`;
    if (budget.exceeded || BigInt(budget.consumed) + BigInt(reserve) > BigInt(pricing.budget)) return handoff();
    const [savedPreference] = preferenceRetentionDays() ? await tx<{ id: string; language: string }[]>`select id,language from whatsapp_customer_preferences
      where business_id=${route.businessId} and customer_id=${source.customer_id} and channel_id=${source.channel_id}
        and agent_id=${agentId} and expires_at>now()` : [];
    const language = savedPreference ? preferredLanguages().get(String(savedPreference.language)) : undefined;
    const history = await tx<{ direction: string; body: string }[]>`
      select m.direction,m.body from messages m left join whatsapp_outbox o
        on o.business_id=m.business_id and o.message_id=m.id
      where m.conversation_id=${source.thread} and m.id<>${inboundId}
        and m.access_generation=${source.access_generation} and m.body is not null
        and (m.direction='inbound' or o.state='accepted')
      order by m.occurred_at desc,m.id desc limit 12`;
    await tx`insert into audit_events(business_id,action,target_id,created_at)
      values(${route.businessId},'whatsapp.automation.attempt',${source.thread},${usage.reserved_at}::timestamptz)`;
    await tx`insert into whatsapp_ai_attempts(business_id,source_message_id,agent_id,model,state,lease_until,
        price_version,input_rate_micros_per_million,output_rate_micros_per_million,reserved_cost_micros,created_at)
      values(${route.businessId},${inboundId},${agentId},${config.model},'running',clock_timestamp()+interval '60 seconds',
        ${pricing.price.version},${pricing.price.inputRate},${pricing.price.outputRate},${reserve},${usage.reserved_at}::timestamptz)`;
    return {
      state: "claimed" as const, serviceEpoch: service.epoch, source, config, history: [...history].reverse(),
      language, preference: language ? savedPreference : undefined, price: pricing.price,
    };
  });
  if (!key || !claim || claim.state !== "claimed") return claim;

  const { source, config, history } = claim;
  let contacted = false;
  let providerRequestId: string | null = null;
  const boundedSend: typeof fetch = async (url, init) => {
    // Conservatively bound prompt bytes and leave allowance for provider framing.
    if (Buffer.byteLength(String(init?.body ?? "")) + 1024 > claim.price.inputCeiling) throw new Error("Prompt exceeds reservation");
    if (model.resolveKey && await model.resolveKey() !== key) throw new Error("Platform credential changed");
    contacted = true;
    const response = await model.send(url, init);
    const requestId = response.headers.get("x-request-id");
    if (requestId && /^req_[A-Za-z0-9]{1,123}$/.test(requestId)) providerRequestId = requestId;
    return response;
  };
  const reply = await generateAnswer(config, history, String(source.body), boundedSend, key, [], claim.language).catch(() => null);
  const estimated = reply
    ? costMicros({ input: reply.usage.inputTokens, output: reply.usage.outputTokens }, claim.price)
    : contacted ? null : 0;
  return client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const service = await lockWhatsAppService(tx, route.businessId);
    const [current] = await tx`select c.needs_human,c.automation_epoch,c.closed_at,a.active,
        a.access_generation,a.published_version=c.agent_version as current_version,
        (select id from messages where conversation_id=c.id and direction='inbound'
          order by occurred_at desc,id desc limit 1) as latest
      from conversations c join agents a on a.business_id=c.business_id and a.id=c.agent_id
      where c.id=${source.thread} for update of c for share of a`;
    const [attempt] = await tx`update whatsapp_ai_attempts
      set state=${reply || !contacted ? 'finished' : 'uncertain'},
          estimated_cost_micros=${estimated},provider_request_id=${providerRequestId},
          input_tokens=${reply?.usage.inputTokens ?? null},output_tokens=${reply?.usage.outputTokens ?? null}
      where source_message_id=${inboundId} and state='running' and lease_until>clock_timestamp() returning source_message_id`;
    if (!attempt || !service || service.suspended || service.epoch !== claim.serviceEpoch ||
        !current || current.needs_human || current.closed_at ||
        current.automation_epoch !== source.automation_epoch) return;
    let preferenceChanged = false;
    let preferenceExpiry: string | null = null;
    if (claim.preference) {
      const [currentPreference] = await tx<{ expiry: string }[]>`
        select expires_at::text as expiry from whatsapp_customer_preferences
        where business_id=${route.businessId} and customer_id=${source.customer_id} and channel_id=${source.channel_id}
          and agent_id=${agentId} and id=${claim.preference.id} and language=${claim.preference.language}
          and expires_at>clock_timestamp() for share`;
      preferenceExpiry = currentPreference?.expiry ?? null;
      preferenceChanged = !currentPreference || !preferenceRetentionDays() ||
        preferredLanguages().get(claim.preference.language) !== claim.language;
    }
    if (!preferenceChanged && reply?.handoff && current.active && current.current_version &&
        current.access_generation === source.access_generation && current.latest === inboundId) {
      await tx`insert into assistant_learning_signals(business_id,source_message_id,kind)
        values(${route.businessId},${inboundId},'possible_knowledge_gap')
        on conflict(business_id,source_message_id,kind) do nothing`;
    }
    if (preferenceChanged || !reply || reply.handoff || reply.answer.length > 3000) {
      await tx`update conversations set needs_human=true,automation_epoch=automation_epoch+1 where id=${source.thread}`;
      await tx`insert into audit_events(business_id,action,target_id)
        values(${route.businessId},'whatsapp.automation.handoff',${source.thread})`;
      return { state: "handoff" as const };
    }
    if (!current.active || !current.current_version || current.access_generation !== source.access_generation ||
        current.latest !== inboundId || !whatsappAutomationEnabled(route)) return;
    const [outbound] = await tx`insert into messages(business_id,conversation_id,channel_id,direction,body,usage,access_generation)
      values(${route.businessId},${source.thread},${source.channel_id},'outbound',${reply.answer},${JSON.stringify(reply.usage)}::text::jsonb,${source.access_generation})
      returning id`;
    await tx`insert into whatsapp_outbox(business_id,message_id,source_message_id,preference_id,preference_expires_at)
      values(${route.businessId},${outbound.id},${inboundId},${claim.preference?.id ?? null},${preferenceExpiry}::timestamptz)`;
    return { state: "queued" as const, messageId: String(outbound.id) };
  });
}
