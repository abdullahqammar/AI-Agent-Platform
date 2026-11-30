"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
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
  redirect(path + "?result=" + result.status);
}
