import type { createConnection } from "./connection.ts";
import type { WhatsAppRoute } from "../lib/whatsapp/delivery.ts";

export type RegistrationTarget = Pick<WhatsAppRoute, "accountId" | "phoneNumberId" | "agentId">;

export async function registerManagedWhatsAppChannel(
  client: ReturnType<typeof createConnection>,
  actor: string,
  businessId: string,
  routes: WhatsAppRoute[],
  expected?: RegistrationTarget,
) {
  return client.begin(async tx => {
    await tx`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${actor} for share`;
    if (!admin) return "denied";
    const [managed] = await tx`select 1 from managed_workspace_provisions where business_id=${businessId}`;
    if (!managed) return "unavailable";
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const [workspace] = await tx`select whatsapp_setup from businesses where id=${businessId} for update`;
    const draft = workspace?.whatsapp_setup;
    if (expected && (draft?.accountId !== expected.accountId || draft?.phoneNumberId !== expected.phoneNumberId)) {
      return "registration-stale";
    }
    const route = routes.find(item => item.businessId === businessId && item.agentId &&
      item.accountId === draft?.accountId && item.phoneNumberId === draft?.phoneNumberId);
    if (!route?.agentId) return "route-required";
    if (expected && route.agentId !== expected.agentId) return "registration-stale";
    const [assistant] = await tx`
      select a.id from agents a join agent_configurations cfg
        on cfg.business_id=a.business_id and cfg.agent_id=a.id and cfg.version=a.published_version
      where a.business_id=${businessId} and a.id=${route.agentId} and a.active for share of a`;
    if (!assistant) return "assistant-required";

    const [created] = await tx`
      insert into channel_connections(business_id,provider,external_account_id)
      values(${businessId},'whatsapp',${route.phoneNumberId})
      on conflict(provider,external_account_id) do nothing returning id`;
    const [channel] = created ? [created] : await tx`
      select id from channel_connections where business_id=${businessId} and provider='whatsapp'
        and external_account_id=${route.phoneNumberId}`;
    if (!channel) return "channel-unavailable";
    const [assigned] = await tx`insert into agent_channels(business_id,agent_id,channel_id)
      values(${businessId},${assistant.id},${channel.id}) on conflict do nothing returning id`;
    if (!assigned && !created) return "already-registered";
    await tx`insert into audit_events(business_id,action,target_id)
      values(${businessId},'whatsapp.channel.registered',${channel.id})`;
    await tx`insert into managed_whatsapp_registration_events(business_id,channel_id,actor_subject)
      values(${businessId},${channel.id},${actor})`;
    return "registered";
  }).catch((error: unknown) => {
    if (error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return "registration-busy" as const;
    throw error;
  });
}
