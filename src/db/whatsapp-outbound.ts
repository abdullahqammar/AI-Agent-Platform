import type { TransactionSql } from "postgres";
import { lockWhatsAppService } from "./managed-whatsapp-service.ts";
import type { createConnection } from "./connection.ts";
import { whatsappAutomationEnabled } from "../lib/whatsapp/automation.ts";
import { preferenceRetentionDays, preferredLanguages } from "../lib/whatsapp/preferences.ts";
import type { WhatsAppRoute } from "../lib/whatsapp/delivery.ts";
import { sendWhatsAppText, type WhatsAppSendResult } from "../lib/whatsapp/send.ts";

async function readCandidate(tx: TransactionSql, route: WhatsAppRoute, messageId: string, state: "queued" | "uncertain") {
  const automationEnabled = whatsappAutomationEnabled(route);
  const [row] = await tx<{
    body: string | null; credential_ref: string | null; recipient: string;
    personalized: boolean; eligible: boolean; automation_epoch: number; thread: string; policy_blocked: boolean;
  }[]>`
      select c.id as thread,c.automation_epoch,m.body,
        (o.source_message_id is not null and m.staff_membership_id is null and not ${automationEnabled}) as policy_blocked, ch.credential_ref, ci.external_customer_id as recipient, o.preference_id is not null as personalized,
        (c.closed_at is null and assistant.active and (
          (o.source_message_id is null and c.needs_human and staff.active and staff_role.name in ('Owner','Assistant manager') and assignment.id is not null)
          or (o.source_message_id is not null and m.staff_membership_id is null and ${automationEnabled}
            and not c.needs_human and assistant.published_version=c.agent_version and m.access_generation=assistant.access_generation
            and o.source_message_id=(select latest.id from messages latest
              where latest.business_id=m.business_id and latest.conversation_id=c.id and latest.direction='inbound'
              order by latest.occurred_at desc,latest.id desc limit 1)
            and not exists (select 1 from conversation_assignments a where a.business_id=c.business_id
              and a.conversation_id=c.id and a.ended_at is null)))
          and exists (select 1 from messages recent where recent.business_id=m.business_id
            and recent.conversation_id=c.id and recent.direction='inbound'
            and recent.occurred_at between now()-interval '24 hours' and now())) as eligible
      from whatsapp_outbox o
      join messages m on m.business_id=o.business_id and m.id=o.message_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      join channel_connections ch on ch.business_id=m.business_id and ch.id=m.channel_id
      join customer_identities ci on ci.business_id=c.business_id and ci.channel_id=c.channel_id and ci.customer_id=c.customer_id
      left join business_memberships staff on staff.business_id=m.business_id and staff.id=m.staff_membership_id
      left join roles staff_role on staff_role.business_id=staff.business_id and staff_role.id=staff.role_id
      join agents assistant on assistant.business_id=c.business_id and assistant.id=c.agent_id
      left join conversation_assignments assignment on assignment.business_id=c.business_id
        and assignment.conversation_id=c.id and assignment.membership_id=staff.id and assignment.ended_at is null
      where o.business_id=${route.businessId} and o.message_id=${messageId} and o.state=${state}
        and ch.provider='whatsapp' and ch.external_account_id=${route.phoneNumberId}
        and c.agent_id=${route.agentId ?? null} and m.direction='outbound'
      for update of o,c`;
  return row;
}

async function handoffUnsentReply(tx: TransactionSql, businessId: string, thread: string) {
  const [changed] = await tx`update conversations set needs_human=true,automation_epoch=automation_epoch+1
    where business_id=${businessId} and id=${thread} and closed_at is null and not needs_human returning id`;
  if (changed) await tx`insert into audit_events(business_id,action,target_id)
    values(${businessId},'whatsapp.automation.handoff',${thread})`;
}

export async function dispatchWhatsAppReply(
  client: ReturnType<typeof createConnection>,
  route: WhatsAppRoute,
  messageId: string,
  options: {
    graphVersion: string;
    resolveCredential: (credentialRef: string) => Promise<string | undefined>;
    send?: typeof fetch;
  },
) {
  const job = await client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const service = await lockWhatsAppService(tx, route.businessId);
    if (!service || service.suspended) return;
    const row = await readCandidate(tx, route, messageId, "queued");
    if (!row) return;
    // Read again after acquiring the conversation lock so concurrent claims are visible.
    const [pending] = await tx`select 1 from whatsapp_outbox other
      join messages prior on prior.business_id=other.business_id and prior.id=other.message_id
      where other.business_id=${route.businessId} and prior.conversation_id=${row.thread}
        and other.state='uncertain' limit 1`;
    if (pending) return;
    const ready = row.eligible && row.credential_ref && row.body;
    // Claim before I/O. A crash after the claim leaves an uncertain job, which is never auto-replayed.
    if (ready) await tx`update whatsapp_outbox set state='uncertain' where message_id=${messageId}`;
    else await tx`update whatsapp_outbox set state='blocked',preference_id=null,preference_expires_at=null where message_id=${messageId}`;
    if (row.policy_blocked) await handoffUnsentReply(tx, route.businessId, row.thread);
    if (ready) return {
      epoch: service.epoch, body: String(row.body), credentialRef: String(row.credential_ref),
      recipient: row.recipient, personalized: row.personalized, automationEpoch: row.automation_epoch,
    };
  });
  if (!job) return;

  let outcome: WhatsAppSendResult = { state: "blocked" };
  const token = await options.resolveCredential(job.credentialRef).catch(() => undefined);
  const unchanged = token && await options.resolveCredential(job.credentialRef).catch(() => undefined) === token;
  const active = unchanged && await client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const service = await lockWhatsAppService(tx, route.businessId);
    if (!service || service.suspended || service.epoch !== job.epoch) return false;
    const candidate = await readCandidate(tx, route, messageId, "uncertain");
    if (candidate?.policy_blocked && candidate.automation_epoch === job.automationEpoch) {
      await handoffUnsentReply(tx, route.businessId, candidate.thread);
      await tx`update whatsapp_outbox set state='blocked',preference_id=null,preference_expires_at=null
        where business_id=${route.businessId} and message_id=${messageId} and state='uncertain'`;
      return "blocked" as const;
    }
    if (!candidate?.eligible || candidate.automation_epoch !== job.automationEpoch ||
        candidate.credential_ref !== job.credentialRef || candidate.recipient !== job.recipient || candidate.body !== job.body) return false;
    if (!job.personalized) return true;
    const [current] = await tx<{ thread: string; language: string | null }[]>`
      select c.id as thread,(select p.language from whatsapp_customer_preferences p
        where p.business_id=c.business_id and p.customer_id=c.customer_id and p.channel_id=c.channel_id
          and p.agent_id=c.agent_id and p.id=o.preference_id and p.expires_at=o.preference_expires_at
          and p.expires_at>clock_timestamp() for share) as language
      from whatsapp_outbox o
      join messages m on m.business_id=o.business_id and m.id=o.message_id
      join conversations c on c.business_id=m.business_id and c.id=m.conversation_id
      where o.business_id=${route.businessId} and o.message_id=${messageId} and o.state='uncertain'
      for update of c`;
    if (!current) return false;
    if (current.language && preferenceRetentionDays() && preferredLanguages().has(current.language)) return true;
    await handoffUnsentReply(tx, route.businessId, current.thread);
    return false;
  });
  if (active === "blocked") return active;
  if (active && token) outcome = await sendWhatsAppText({
    phoneNumberId: route.phoneNumberId, recipient: job.recipient, body: job.body, messageId, token,
    graphVersion: options.graphVersion,
  }, options.send);
  await client.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${route.businessId}, true),
      set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [pending] = await tx`select state from whatsapp_outbox where message_id=${messageId} for update`;
    if (pending?.state !== "uncertain") return;
    if (outcome.state === "accepted") {
      await tx`update messages set external_message_id=${outcome.providerMessageId} where id=${messageId}`;
      await tx`insert into message_delivery_events (business_id,message_id,status,occurred_at)
        values(${route.businessId},${messageId},'sent',now())`;
    }
    await tx`update whatsapp_outbox set state=${outcome.state},preference_id=null,preference_expires_at=null where message_id=${messageId} and state='uncertain'`;
  });
  return outcome.state;
}
