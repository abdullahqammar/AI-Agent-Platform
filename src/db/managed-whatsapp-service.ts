import type { TransactionSql } from "postgres";
import type { createConnection } from "./connection.ts";

export async function lockWhatsAppService(tx: TransactionSql, businessId: string) {
  const [service] = await tx<{ suspended: boolean; epoch: number }[]>`
    select whatsapp_suspended as suspended,whatsapp_service_epoch as epoch
    from businesses where id=${businessId} for share`;
  return service;
}

export async function setManagedWhatsAppSuspension(
  client: ReturnType<typeof createConnection>,
  actor: string,
  businessId: string,
  suspended: boolean,
  expectedEpoch?: number,
) {
  return client.begin(async tx => {
    await tx`select set_config('lock_timeout', '3000', true), set_config('statement_timeout', '10000', true)`;
    const [admin] = await tx`select 1 from platform_admins where user_id=${actor} for share`;
    if (!admin) return "denied";
    const [managed] = await tx`select 1 from managed_workspace_provisions where business_id=${businessId}`;
    if (!managed) return "unavailable";
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const [updated] = await tx`
      update businesses set whatsapp_suspended=${suspended},whatsapp_service_epoch=whatsapp_service_epoch+1,
        whatsapp_service_changed_at=clock_timestamp()
      where id=${businessId} and whatsapp_suspended is distinct from ${suspended}
        and (${expectedEpoch ?? null}::integer is null or whatsapp_service_epoch=${expectedEpoch ?? null})
      returning id`;
    if (!updated) {
      if (expectedEpoch === undefined) return "unchanged";
      const [current] = await tx`select whatsapp_service_epoch as epoch from businesses where id=${businessId}`;
      return current?.epoch === expectedEpoch ? "unchanged" : "service-stale";
    }
    if (suspended) {
      await tx`update whatsapp_outbox set state='blocked',preference_id=null,preference_expires_at=null where business_id=${businessId} and state='queued'`;
    }
    await tx`insert into managed_workspace_service_events(business_id,actor_subject,suspended)
      values(${businessId},${actor},${suspended})`;
    await tx`insert into audit_events(business_id,action,target_id)
      values(${businessId},${suspended ? "whatsapp.service.suspended" : "whatsapp.service.resumed"},${businessId})`;
    return suspended ? "suspended" : "resumed";
  }).catch((error: unknown) => {
    if (error instanceof Error && "code" in error &&
        (error.code === "55P03" || error.code === "57014")) return "busy" as const;
    throw error;
  });
}
