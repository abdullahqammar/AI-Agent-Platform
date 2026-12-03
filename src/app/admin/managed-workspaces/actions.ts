"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { setManagedWhatsAppSuspension } from "@/db/managed-whatsapp-service";
import { registerManagedWhatsAppChannel, type RegistrationTarget } from "@/db/managed-whatsapp-channel";
import { configuredRoutes } from "@/lib/whatsapp/delivery";
import { onboarding } from "@/lib/validation";
import { verifyManagedSetupCode } from "@/lib/managed-setup-code";
import { verifiedSession, workspaceStore } from "@/lib/workspace";
import { isPlatformAdmin } from "@/lib/platform-identity";

export async function provisionManagedWorkspace(form: FormData) {
  const session = await verifiedSession();
  if (!session || !await isPlatformAdmin(session.user.id)) notFound();
  const path = "/admin/managed-workspaces";
  const code = form.get("code");
  const secret = process.env.BETTER_AUTH_SECRET;
  const owner = typeof code === "string" && secret ? verifyManagedSetupCode(code.trim(), secret) : undefined;
  const email = z.email().max(254).safeParse(form.get("email"));
  const details = onboarding.safeParse(Object.fromEntries(
    ["businessName", "locationName", "timezone", "address"].map(name => [name, form.get(name) ?? ""]),
  ));
  if (!owner || !email.success || !details.success) redirect(path + "?result=invalid");
  const result = await workspaceStore().provisionManaged(session.user.id, { ...owner, email: email.data }, details.data);
  if (result.status === "denied") notFound();
  if (result.status === "created") returnToRegister(result.status, 1, result.businessId);
  redirect(path + "?result=" + result.status);
}

export async function changeManagedWhatsAppService(businessId: string, epoch: number, page: number, workspace: string | undefined, form: FormData) {
  const session = await verifiedSession();
  if (!session || !z.uuid().safeParse(businessId).success) notFound();
  const action = z.enum(["pause", "resume"]).safeParse(form.get("action"));
  if (!action.success) notFound();
  const result = await setManagedWhatsAppSuspension(getConnection(), session.user.id, businessId, action.data === "pause", epoch);
  if (result === "denied" || result === "unavailable") notFound();
  returnToRegister(result, page, workspace);
}

export async function registerWhatsAppChannel(businessId: string, expected: RegistrationTarget, page: number, workspace: string | undefined) {
  const session = await verifiedSession();
  if (!session || !z.uuid().safeParse(businessId).success) notFound();
  const result = await registerManagedWhatsAppChannel(
    getConnection(), session.user.id, businessId, configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES), expected,
  );
  if (result === "denied" || result === "unavailable") notFound();
  returnToRegister(result, page, workspace);
}


function returnToRegister(result: string, page: number, workspace: string | undefined): never {
  const query = new URLSearchParams({ result });
  if (workspace) query.set("workspace", workspace);
  else query.set("page", String(page));
  redirect("/admin/managed-workspaces?" + query);
}
