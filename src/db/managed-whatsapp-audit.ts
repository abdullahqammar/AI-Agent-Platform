import type { createConnection } from "./connection.ts";

export function readManagedWhatsAppAudit(
  client: ReturnType<typeof createConnection>,
  actor: string,
  businessId: string,
) {
  return client.begin("read only", async tx => {
    const [admin] = await tx`select 1 from platform_admins where user_id=${actor}`;
    if (!admin) return null;
    const [managed] = await tx`select 1 from managed_workspace_provisions where business_id=${businessId}`;
    if (!managed) return null;
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const [business] = await tx<{ name: string }[]>`select name from businesses where id=${businessId}`;
    if (!business) return null;

    const events = await tx<{
      id: string;
      operator: string;
      action: "paused" | "resumed" | "registered";
      occurred_at: string;
    }[]>`
      select id, operator, action, to_char(created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') as occurred_at
      from (
        (select id, actor_subject as operator, case when suspended then 'paused' else 'resumed' end as action, created_at
          from managed_workspace_service_events where business_id=${businessId}
          order by created_at desc,id desc limit 25)
        union all
        (select id, actor_subject as operator, 'registered' as action, created_at
          from managed_whatsapp_registration_events where business_id=${businessId}
          order by created_at desc,id desc limit 25)
      ) recent order by created_at desc,id desc limit 25`;
    return { name: business.name, events };
  });
}
