"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { withWorkspaceRoles } from "../assistant/store";

const metaId = z.string().trim().regex(/^[0-9]{5,32}$/);

export async function saveWhatsAppSetup(businessId: string, form: FormData) {
  const path = `/workspaces/${businessId}/whatsapp`;
  const result = await withWorkspaceRoles(businessId, ["Owner"], async ({ tx, membershipId }) => {
    const details = z.object({ accountId: metaId, phoneNumberId: metaId }).safeParse({
      accountId: form.get("accountId"),
      phoneNumberId: form.get("phoneNumberId"),
    });
    if (!details.success) return "invalid";
    const draft = JSON.stringify(details.data);
    const updated = await tx.execute(sql`update businesses set whatsapp_setup=${draft}::jsonb
      where id=${businessId} and whatsapp_setup is distinct from ${draft}::jsonb returning id`);
    if (updated.length) {
      await tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
        values(${businessId},${membershipId},'whatsapp.setup.saved',${businessId})`);
    }
    return "saved";
  });
  revalidatePath(path);
  redirect(`${path}?setup=${result}`);
}
