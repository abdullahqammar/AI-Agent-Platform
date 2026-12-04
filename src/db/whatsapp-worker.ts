import type { createConnection } from "./connection.ts";
import { prepareWhatsAppReply } from "./whatsapp-automation.ts";
import { dispatchWhatsAppReply } from "./whatsapp-outbound.ts";
import { whatsappDailyBudget, whatsappModelRate, whatsappReservationMicros } from "../lib/whatsapp/pricing.ts";
import { whatsappAssistantConfig, whatsappAutomationEnabled } from "../lib/whatsapp/automation.ts";
import { resolveWhatsAppCredential } from "../lib/whatsapp/credentials.ts";
import type { WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

type Client = ReturnType<typeof createConnection>;
type Dispatch = Parameters<typeof dispatchWhatsAppReply>[3];

async function candidates(client: Client, route: WhatsAppRoute, dispatch: boolean, generate: boolean) {
  return client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [service] = await tx`
      select b.whatsapp_suspended,exists (
        select 1 from channel_connections ch where ch.business_id=b.id
          and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
      ) as channel_registered
      from businesses b where b.id=${route.businessId}`;
    if (!service || (!service.whatsapp_suspended && !service.channel_registered)) {
      throw new Error("WhatsApp route unavailable");
    }
    const recovered = await tx`
      with expired as (
        select attempt.source_message_id,c.id as thread
        from whatsapp_ai_attempts attempt
        join messages m on m.business_id=attempt.business_id and m.id=attempt.source_message_id
        join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
        join channel_connections ch on ch.business_id=m.business_id and ch.id=m.channel_id
        where attempt.business_id=${route.businessId} and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
          and attempt.state='running' and attempt.lease_until<=statement_timestamp()
        order by attempt.lease_until,attempt.source_message_id limit 10 for update of c skip locked
      ), changed as (
        update whatsapp_ai_attempts a set state='uncertain' from expired e
        where a.business_id=${route.businessId} and a.source_message_id=e.source_message_id
          and a.state='running' and a.lease_until<=statement_timestamp()
        returning e.thread
      ), handed_off as (
        update conversations c set needs_human=true,automation_epoch=automation_epoch+1
        where c.business_id=${route.businessId} and c.closed_at is null and not c.needs_human
          and exists (select 1 from changed where thread=c.id)
      )
      insert into audit_events(business_id,action,target_id)
      select ${route.businessId},'whatsapp.automation.lease_expired',thread from changed returning id`;
    if (service.whatsapp_suspended) return { expired: recovered.length, queued: [], inbound: [], paused: true };
    const queued = dispatch ? await tx<{ id: string; conversation_id: string }[]>`
      select m.id,m.conversation_id from whatsapp_outbox o join messages m on m.business_id=o.business_id and m.id=o.message_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join channel_connections ch on ch.business_id=m.business_id and ch.id=m.channel_id
      where o.business_id=${route.businessId} and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
        and c.agent_id=${route.agentId ?? null} and o.state='queued'
        and (m.staff_membership_id is null or not exists (select 1 from whatsapp_outbox other
          join messages prior on prior.business_id=other.business_id and prior.id=other.message_id
          where prior.conversation_id=c.id and other.source_message_id is not null and other.state='uncertain'))
      order by o.created_at,m.id limit 10` : [];
    const inbound = generate ? await tx<{ id: string; conversation_id: string }[]>`
      select latest.id,c.id as conversation_id from conversations c
      join businesses b on b.id=c.business_id
      join channel_connections ch on ch.business_id=c.business_id and ch.id=c.channel_id
      join agents a on a.business_id=c.business_id and a.id=c.agent_id and a.published_version=c.agent_version
      cross join lateral (select id,occurred_at,access_generation,created_at from messages where conversation_id=c.id and direction='inbound'
        order by occurred_at desc,id desc limit 1) latest
      where c.business_id=${route.businessId} and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
        and c.agent_id=${route.agentId ?? null} and a.active and not c.needs_human and c.closed_at is null
        and (b.whatsapp_service_changed_at is null or latest.created_at>=b.whatsapp_service_changed_at)
        and latest.access_generation=a.access_generation and latest.occurred_at between now()-interval '24 hours' and now()
        and not exists (select 1 from whatsapp_ai_attempts where source_message_id=latest.id)
        and not exists (select 1 from whatsapp_outbox where source_message_id=latest.id)
        and not exists (select 1 from messages m join whatsapp_ai_attempts job on job.source_message_id=m.id
          where m.conversation_id=c.id and job.state='running')
        and not exists (select 1 from messages m join whatsapp_outbox job on job.message_id=m.id
          where m.conversation_id=c.id and job.state in ('queued','uncertain'))
      order by latest.occurred_at,latest.id limit 10` : [];
    return { expired: recovered.length, queued, inbound, paused: false };
  });
}

export async function runWhatsAppCycle(client: Client, routes: WhatsAppRoute[], options: {
  dispatch?: Dispatch;
  model?: Parameters<typeof prepareWhatsAppReply>[3];
  signal?: AbortSignal;
}) {
  const stats = { recovered: 0, generation: 0, dispatch: 0, failedRoutes: 0, pausedRoutes: 0, dispatchOutcomes: { accepted: 0, uncertain: 0, blocked: 0 },
    generationOutcomes: { queued: 0, handoff: 0 }, failures: { polling: 0, dispatch: 0, generation: 0 },
  };
  const byWorkspace = new Map<string, WhatsAppRoute[]>();
  for (const route of routes) {
    if (!route.agentId) continue;
    const workspaceRoutes = byWorkspace.get(route.businessId);
    if (workspaceRoutes) workspaceRoutes.push(route);
    else byWorkspace.set(route.businessId, [route]);
  }
  const groups = byWorkspace.values();

  async function processRoute(route: WhatsAppRoute) {
    try {
      const jobs = await candidates(
        client, route, Boolean(options.dispatch), Boolean(options.model && whatsappAutomationEnabled(route)),
      );
      stats.recovered += jobs.expired;
      if (jobs.paused) stats.pausedRoutes++;
      const failedConversations = new Set<string>();
      if (options.dispatch) {
        for (const job of jobs.queued) {
          if (options.signal?.aborted) break;
          if (failedConversations.has(job.conversation_id)) continue;
          try {
            const outcome = await dispatchWhatsAppReply(client, route, job.id, options.dispatch);
            if (outcome) {
              stats.dispatch++;
              stats.dispatchOutcomes[outcome]++;
            }
          } catch {
            stats.failures.dispatch++;
            failedConversations.add(job.conversation_id);
          }
        }
      }
      if (options.model) {
        for (const job of jobs.inbound) {
          if (options.signal?.aborted) break;
          if (failedConversations.has(job.conversation_id)) continue;
          try {
            const outcome = await prepareWhatsAppReply(client, route, job.id, options.model);
            if (outcome?.state === "queued" || outcome?.state === "handoff") {
              stats.generation++;
              stats.generationOutcomes[outcome.state]++;
            }
          } catch {
            stats.failures.generation++;
            failedConversations.add(job.conversation_id);
          }
        }
      }
      if (failedConversations.size) stats.failedRoutes++;
    } catch {
      stats.failures.polling++;
      stats.failedRoutes++;
    }
  }

  async function processWorkspaces() {
    for (const workspaceRoutes of groups) {
      for (const route of workspaceRoutes) {
        if (options.signal?.aborted) return;
        await processRoute(route);
      }
    }
  }

  await Promise.all([processWorkspaces(), processWorkspaces()]);
  return stats;
}

export async function checkWhatsAppWorkerRoutes(
  client: Client,
  routes: WhatsAppRoute[],
  options: { checkCredentials?: boolean; checkGeneration?: boolean } = {},
) {
  const matched = await client.begin("read only", async tx => {
    await tx`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const matches: { businessId: string; ref: string | null; generation: boolean; automationBlocked: boolean; settings: unknown; managed: boolean; paused: boolean }[] = [];
    for (const route of routes) {
      if (!route.agentId) continue;
      await tx`select set_config('agentflow.business_id', ${route.businessId}, true)`;
      const generation = Boolean(options.checkGeneration && whatsappAutomationEnabled(route));
      const [match] = await tx<{ ref: string | null; settings: unknown; managed: boolean; paused: boolean }[]>`
        select ch.credential_ref as ref,case when ${generation} then cfg.settings end as settings,
          exists(select 1 from managed_workspace_provisions where business_id=ch.business_id) as managed,
          b.whatsapp_suspended as paused
        from channel_connections ch
        join businesses b on b.id=ch.business_id
        join agent_channels ac on ac.business_id=ch.business_id and ac.channel_id=ch.id
        join agents a on a.business_id=ac.business_id and a.id=ac.agent_id
        join agent_configurations cfg on cfg.business_id=a.business_id and cfg.agent_id=a.id and cfg.version=a.published_version
        where ch.business_id=${route.businessId} and ch.provider='whatsapp'
          and ch.external_account_id=${route.phoneNumberId} and a.id=${route.agentId} and a.active
        limit 1`;
      if (match) matches.push({
        ...match, businessId: route.businessId, generation,
        automationBlocked: Boolean(options.checkGeneration && route.automaticReplies && !generation),
      });
    }
    return matches;
  });

  let ready = 0;
  let credentialsUnavailable = 0;
  let invalidAssistantConfigurations = 0;
  let missingModelRates = 0;
  let budgetsBelowReservation = 0;
  for (const match of matched) {
    let credentialMissing = false;
    if (options.checkCredentials) {
      const token = match.ref ? await resolveWhatsAppCredential(client, match.ref).catch(() => undefined) : undefined;
      credentialMissing = !token;
      if (credentialMissing) credentialsUnavailable++;
    }
    if (match.generation) {
      const config = whatsappAssistantConfig(match.settings, match.managed);
      if (!config) {
        invalidAssistantConfigurations++;
        continue;
      }
      const price = whatsappModelRate(config.model);
      if (!price) {
        missingModelRates++;
        continue;
      }
      const budget = whatsappDailyBudget(match.businessId);
      if (budget === undefined) continue; // The CLI reports missing workspace budgets separately.
      if (budget < whatsappReservationMicros(price)) {
        budgetsBelowReservation++;
        continue;
      }
    }
    if (!match.paused && !match.automationBlocked && !credentialMissing) ready++;
  }
  return {
    ready,
    paused: matched.filter(match => match.paused).length,
    unmatched: routes.length - matched.length,
    automationBlocked: matched.filter(match => match.automationBlocked).length,
    credentialsUnavailable,
    invalidAssistantConfigurations,
    missingModelRates,
    budgetsBelowReservation,
  };
}
