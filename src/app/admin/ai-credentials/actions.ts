"use server";

import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getConnection } from "@/db/connection";
import { setPlatformOpenAIKey } from "@/db/platform-ai-credentials";
import { openAIKeyFormat } from "@/lib/assistant/credential-vault";
import { verifiedSession } from "@/lib/workspace";

export async function changeOpenAIKey(expectedRevision: string | null, form: FormData) {
  const session = await verifiedSession();
  if (!session) notFound();
  const path = "/admin/ai-credentials";
  const parsedAction = z.enum(["save", "revoke"]).safeParse(form.get("action"));
  if (!parsedAction.success) redirect(path + "?result=invalid");
  const action = parsedAction.data;
  const value = action === "save" ? z.string().trim().pipe(openAIKeyFormat).safeParse(form.get("key")) : null;
  if (action === "revoke" && form.get("confirm") !== "on") redirect(path + "?result=invalid");
  if (value && !value.success) redirect(path + "?result=invalid");
  const result = await setPlatformOpenAIKey(getConnection(), session.user.id, value?.data ?? null, expectedRevision);
  if (result === "denied") notFound();
  redirect(path + "?result=" + result);
}
