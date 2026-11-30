"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { setPlatformOpenAIKey } from "@/db/platform-ai-credentials";
import { verifiedSession } from "@/lib/workspace";

export async function changeOpenAIKey(form: FormData) {
  const session = await verifiedSession();
  if (!session) notFound();
  const action = z.enum(["save", "revoke"]).parse(form.get("action"));
  const value = action === "save" ? z.string().trim().regex(/^[!-~]{12,512}$/).safeParse(form.get("key")) : null;
  const path = "/admin/ai-credentials";
  if (action === "revoke" && form.get("confirm") !== "on") redirect(path + "?result=invalid");
  if (value && !value.success) redirect(path + "?result=invalid");
  const result = await setPlatformOpenAIKey(getConnection(), session.user.id, value?.data ?? null);
  if (result === "denied") notFound();
  redirect(path + "?result=" + result);
}
