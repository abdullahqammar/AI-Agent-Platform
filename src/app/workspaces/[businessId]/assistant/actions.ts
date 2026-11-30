"use server";
import { sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { z } from "zod";
import { platformOpenAIKey } from "@/lib/assistant/credential-vault";
import { enforceManagedModel } from "@/lib/assistant/managed-model";
import { featureAvailable } from "@/lib/feature-availability";
import { assistantConfig, modelCatalog } from "@/lib/assistant/config";
import { generateAnswer, LocalProviderError, ProviderCreditsExhausted } from "@/lib/assistant/provider";
import { messages } from "@/db/schema";
import type { CatalogueMatch } from "@/lib/assistant/catalogue";
import { assignableFacts } from "../knowledge/library";
import { asAssistantManager, localInferencePreference, usesManagedModel } from "./store";

export async function act(business: string, form: FormData) {
  const action = z
    .enum(["save", "publish", "disable", "test", "chat", "send", "handoff"])
    .parse(form.get("action"));
  let agent = z.uuid().nullable().parse(form.get("agent"));
  let thread = z.uuid().nullable().parse(form.get("thread"));
  let notice = "";
  await asAssistantManager(business, async ({ tx, membershipId }) => {
    const audit = (event: string, target: string) =>
      tx.execute(sql`insert into audit_events(business_id,membership_id,action,target_id)
      values(${business},${membershipId},${event},${target})`);
    if (!agent && action !== "save") throw Error("Agent required");
    const [current] = agent
      ? await tx.execute(
          sql`select * from agents where id=${agent} and business_id=${business} for update`,
        )
      : [];
    if (agent && !current) throw Error("Agent unavailable");
    if (action === "save") {
      const managed = await usesManagedModel(tx, business);
      const config = assistantConfig.parse(enforceManagedModel(
        JSON.parse(z.string().max(950000).parse(form.get("config"))), managed,
      ));
      const selected = config.knowledge.flatMap(source => source.shared ? [source.shared.id] : []);
      if (selected.length) {
        const facts = await assignableFacts(tx, business, selected);
        if (facts.length !== selected.length || new Set(facts.map(fact => fact.key)).size !== facts.length) {
          notice = "knowledgeChanged";
          return;
        }
        const byId = new Map(facts.map(fact => [fact.id, fact]));
        config.knowledge = config.knowledge.map(source => {
          if (!source.shared) return source;
          const fact = byId.get(source.shared.id)!;
          return { title: fact.title, text: fact.body, shared: { id: fact.id, key: fact.key, revision: fact.revision } };
        });
      }
      if (!agent) {
        const [row] = await tx.execute(
          sql`insert into agents(business_id,name,active) values(${business},${config.name},false) returning id`,
        );
        agent = String(row.id);
      }
      await tx.execute(sql`insert into agent_configurations(business_id,agent_id,version,identity,instructions,tone,languages,settings)
        select ${business},${agent},coalesce(max(version),0)+1,${config.role},${config.instructions},${config.tone},ARRAY[${config.language}]::text[],${JSON.stringify(config)}::jsonb
        from agent_configurations where agent_id=${agent}`);
      await tx.execute(sql`delete from agent_knowledge a using knowledge_documents d
        where a.business_id=${business} and a.agent_id=${agent} and d.business_id=a.business_id
        and d.id=a.document_id and d.library_key is not null`);
      for (const id of selected) {
        await tx.execute(sql`insert into agent_knowledge(business_id,agent_id,document_id) values(${business},${agent},${id})`);
      }
      await audit("assistant.draft.saved", agent);
      return;
    }
    if (!current || !agent) throw Error("Agent unavailable");
    const version = z.coerce
      .number()
      .int()
      .positive()
      .parse(form.get("version"));
    const [row] = await tx.execute(
      sql`select settings from agent_configurations where agent_id=${agent} and version=${version}`,
    );
    if (!row) throw Error("Version unavailable");
    const managed = await usesManagedModel(tx, business);
    const config = action === "disable" || action === "handoff" ? null : assistantConfig.parse(enforceManagedModel(row.settings, managed));
    if (action === "publish" || action === "disable") {
      if (action === "publish" && config) {
        const ids = config.knowledge.flatMap(source => source.shared ? [source.shared.id] : []);
        if (ids.length && (await assignableFacts(tx, business, ids)).length !== ids.length) {
          notice = "knowledgeChanged";
          return;
        }
        if (current.tested_version !== version)
          throw Error("Test this version successfully before publishing");
        await tx.execute(
          sql`update agents set name=${config.name},active=true,published_version=${version} where id=${agent}`,
        );
      } else
        await tx.execute(sql`update agents set active=false where id=${agent}`);
      await audit("assistant." + action, agent);
      return;
    }
    if (action === "test" || action === "chat") {
      if (
        action === "chat" &&
        (!current.active || current.published_version !== version)
      )
        throw Error("Version unavailable");
      const [channel] =
        await tx.execute(sql`insert into channel_connections(business_id,provider,external_account_id)
        values(${business},'in-app',${business}) on conflict(provider,external_account_id) do update set provider=excluded.provider returning id`);
      const channelId = String(channel.id);
      await tx.execute(
        sql`insert into agent_channels(business_id,agent_id,channel_id) values(${business},${agent},${channelId}) on conflict do nothing`,
      );
      const name = z
        .string()
        .trim()
        .min(1)
        .max(120)
        .parse(form.get("customer"));
      const [customer] = await tx.execute(
        sql`insert into customers(business_id,name) values(${business},${name}) returning id`,
      );
      const [created] =
        await tx.execute(sql`insert into conversations(business_id,customer_id,channel_id,agent_id,agent_version,test_mode)
        values(${business},${String(customer.id)},${channelId},${agent},${version},${action === "test"}) returning id`);
      thread = String(created.id);
      await audit("assistant.conversation.started", thread);
      return;
    }
    if (!thread) throw Error("Conversation required");
    const [conversation] = await tx.execute(
      sql`select c.* from conversations c join channel_connections ch
        on ch.business_id=c.business_id and ch.id=c.channel_id
        where c.id=${thread} and c.agent_id=${agent} and c.agent_version=${version}
        and ch.provider='in-app' for update of c`,
    );
    if (!conversation || conversation.closed_at || conversation.needs_human)
      throw Error("Conversation unavailable");
    if (action === "handoff") {
      await tx.execute(
        sql`update conversations set needs_human=true where id=${thread}`,
      );
      await audit("assistant.handoff.requested", thread);
      return;
    }
    if (
      !conversation.test_mode &&
      (!current.active || current.published_version !== version)
    )
      throw Error("Version inactive");
    if (!config) throw Error("Configuration unavailable");
    if (modelCatalog[config.model].provider === "ollama" &&
      !featureAvailable("local-inference", business, undefined, await localInferencePreference(tx, business))) {
      notice = "featureDisabled";
      return;
    }
    const message = z
      .string()
      .trim()
      .min(1)
      .max(3000)
      .parse(form.get("message"));
    const context = await tx.execute<{ direction: string; body: string }>(
      sql`select direction,body from messages where conversation_id=${thread} and access_generation=${Number(current.access_generation)} order by occurred_at desc,id desc limit 12`,
    );
    const append = (
      direction: "inbound" | "outbound",
      body: string,
      usage: object | null,
      knowledgeIndexes: number[] | null = null,
    ) =>
      tx.insert(messages).values({
        businessId: business,
        conversationId: String(conversation.id),
        channelId: String(conversation.channel_id),
        direction, body, usage, knowledgeIndexes, accessGeneration: Number(current.access_generation),
        occurredAt: sql`clock_timestamp()`,
      });
    await append("inbound", message, null);
    const catalogue = await tx.execute<CatalogueMatch>(sql`select item->>'sku' as sku,item->>'name' as name,
      item->>'description' as description,d.title as source,d.processed_at::text as imported
      from agent_knowledge k join knowledge_documents d on d.id=k.document_id and d.business_id=k.business_id
      cross join lateral jsonb_array_elements(d.catalogue_items) item
      cross join lateral (select count(*) as matches from unnest(tsvector_to_array(to_tsvector('english',${message}))) token
        where token=any(tsvector_to_array(to_tsvector('english',concat_ws(' ',item->>'sku',item->>'name',item->>'description'))))) score
      where k.business_id=${business} and k.agent_id=${agent} and d.source_ref='catalogue-import'
        and d.disconnected_at is null and (score.matches>0 or lower(item->>'sku')=lower(${message}))
      order by (lower(item->>'sku')=lower(${message})) desc, score.matches desc,d.id,item->>'sku' limit 4`);
    let result;
    try {
      const [credential] = managed ? await tx.execute<{ encrypted_key: string | null; key_version: string | null }>(
        sql`select encrypted_key,key_version from platform_ai_credentials where provider='openai'`,
      ) : [];
      const key = managed ? platformOpenAIKey(credential, process.env.AGENTFLOW_OPENAI_KEY) ?? "" : undefined;
      result = await generateAnswer(config, [...context].reverse(), message, undefined, key, catalogue);
    } catch (error) {
      notice = error instanceof ProviderCreditsExhausted ? "billing" : error instanceof LocalProviderError ? error.reason : "unavailable";
      await audit(notice === "billing" ? "assistant.provider.quota_exhausted" : "assistant.provider.failed", thread);
      return;
    }
    await append("outbound", result.answer, result.usage, conversation.test_mode ? result.knowledgeIndexes : null);
    if (conversation.test_mode)
      await tx.execute(
        sql`update agents set tested_version=${version} where id=${agent}`,
      );
    if (result.handoff && config.allowHandoff) {
      await tx.execute(
        sql`update conversations set needs_human=true where id=${thread}`,
      );
      await audit("assistant.handoff.requested", thread);
    }
  }).catch((error: unknown) => {
    const conflict = z.object({ code: z.literal("40001") });
    if (!["save", "publish", "send"].includes(action) || !(conflict.safeParse(error).success || conflict.safeParse(error instanceof Error && error.cause).success)) throw error;
    agent = z.uuid().nullable().parse(form.get("agent"));
    notice = action === "send" ? "conversationChanged" : "knowledgeChanged";
  });
  const params = new URLSearchParams();
  if (agent) params.set("agent", agent);
  if (thread) params.set("thread", thread);
  if (notice === "knowledgeChanged") params.set("knowledgeChanged", "1");
  else if (notice === "conversationChanged") params.set("conversationChanged", "1");
  else if (notice) params.set("providerError", notice);
  redirect(`/workspaces/${business}/assistant?${params}`);
}
