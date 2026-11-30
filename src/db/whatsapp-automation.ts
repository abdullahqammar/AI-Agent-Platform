import type { createConnection } from "./connection.ts";
import { assistantConfig, modelCatalog } from "../lib/assistant/config.ts";
import { generateAnswer } from "../lib/assistant/provider.ts";
import { whatsappAutomationEnabled, whatsappAutomationLimit } from "../lib/whatsapp/automation.ts";
import type { WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

export async function prepareWhatsAppReply(
  client: ReturnType<typeof createConnection>,
  route: WhatsAppRoute,
  inboundId: string,
  model: { send: typeof fetch; key: string },
) {
  const agentId = route.agentId;
  if (!agentId || !whatsappAutomationEnabled(route) || !model.key) return;
  return client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true)`;
    await tx`select pg_advisory_xact_lock(hashtextextended(${"whatsapp-automation:" + route.businessId}, 0))`;
    const [source] = await tx`
      select c.id as thread,c.channel_id,m.body,m.occurred_at,a.access_generation,cfg.settings
      from messages m
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join agents a on a.business_id=c.business_id and a.id=c.agent_id and a.published_version=c.agent_version
      join agent_configurations cfg on cfg.business_id=a.business_id and cfg.agent_id=a.id and cfg.version=c.agent_version
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      where m.business_id=${route.businessId} and m.id=${inboundId} and m.direction='inbound'
        and m.access_generation=a.access_generation and m.occurred_at between now()-interval '24 hours' and now()
        and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
        and a.id=${agentId} and a.active and not c.test_mode and not c.needs_human and c.closed_at is null
      for update of c`;
    if (!source) return;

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
    const config = assistantConfig.safeParse(source.settings);
    const handoff = async () => {
      await tx`update conversations set needs_human=true where id=${source.thread}`;
      await tx`insert into audit_events(business_id,action,target_id)
        values(${route.businessId},'whatsapp.automation.handoff',${source.thread})`;
      return { state: "handoff" as const };
    };
    if (!config.success || modelCatalog[config.data.model].provider !== "openai" ||
        typeof source.body !== "string" || source.body.length > 3000) return handoff();
    const history = await tx<{ direction: string; body: string }[]>`
      select m.direction,m.body from messages m left join whatsapp_outbox o
        on o.business_id=m.business_id and o.message_id=m.id
      where m.conversation_id=${source.thread} and m.id<>${inboundId}
        and m.access_generation=${source.access_generation} and m.body is not null
        and (m.direction='inbound' or o.state='accepted')
      order by m.occurred_at desc,m.id desc limit 12`;
    const [usage] = await tx`select count(*)::int as turns from audit_events
      where business_id=${route.businessId} and action='whatsapp.automation.attempt'
        and created_at >= now()-interval '1 hour'`;
    if (usage.turns >= whatsappAutomationLimit()) return handoff();
    await tx`insert into audit_events(business_id,action,target_id)
      values(${route.businessId},'whatsapp.automation.attempt',${source.thread})`;
    const reply = await generateAnswer(config.data, [...history].reverse(), source.body, model.send, model.key).catch(() => null);
    if (!reply || reply.handoff || reply.answer.length > 3000) return handoff();
    // Publishing or revoking knowledge while the model was running invalidates the reply.
    const [current] = await tx`select 1 from agents a join conversations c on c.business_id=a.business_id and c.agent_id=a.id
      where c.id=${source.thread} and a.active and a.published_version=c.agent_version
        and a.access_generation=${source.access_generation} for share of a`;
    if (!current) return handoff();
    const [outbound] = await tx`insert into messages(business_id,conversation_id,channel_id,direction,body,usage,access_generation)
      values(${route.businessId},${source.thread},${source.channel_id},'outbound',${reply.answer},${JSON.stringify(reply.usage)}::text::jsonb,${source.access_generation})
      returning id`;
    await tx`insert into whatsapp_outbox(business_id,message_id,source_message_id)
      values(${route.businessId},${outbound.id},${inboundId})`;
    return { state: "queued" as const, messageId: String(outbound.id) };
  });
}
