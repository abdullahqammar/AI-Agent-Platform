import { readPlatformOpenAIKey, setPlatformOpenAIKey } from "../src/db/platform-ai-credentials.ts";
import { parseManagedWhatsAppAuditCursor, readManagedWhatsAppAudit } from "../src/db/managed-whatsapp-audit.ts";
import { parseWhatsAppCostCursor, readUncertainWhatsAppAttempts, readUncertainWhatsAppCosts } from "../src/db/whatsapp-cost-reconciliation.ts";
import { readWhatsAppOperations } from "../src/db/whatsapp-operations.ts";
import { countExpiredCustomerPreferences, purgeExpiredCustomerPreferences } from "../src/db/customer-preference-retention.ts";
import { sealCredential } from "../src/lib/assistant/credential-vault.ts";
import { resolveWhatsAppCredential, whatsappCredentialRef } from "../src/lib/whatsapp/credentials.ts";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { test } from "node:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { createConnection } from "../src/db/connection.ts";
import * as schema from "../src/db/schema.ts";
import { registerManagedWhatsAppChannel } from "../src/db/managed-whatsapp-channel.ts";
import { setManagedWhatsAppSuspension } from "../src/db/managed-whatsapp-service.ts";
import { checkWhatsAppWorkerRoutes, runWhatsAppCycle } from "../src/db/whatsapp-worker.ts";
import { prepareWhatsAppReply } from "../src/db/whatsapp-automation.ts";
import { businessTemplate } from "../src/lib/assistant/config.ts";
import { storeWhatsAppWebhook } from "../src/db/whatsapp-webhook.ts";
import { storeWhatsAppReceipts } from "../src/db/whatsapp-receipts.ts";
import { dispatchWhatsAppReply } from "../src/db/whatsapp-outbound.ts";
import { storeWhatsAppDelivery } from "../src/db/whatsapp-inbound.ts";
import { createTenantAccess, TenantAccessDenied } from "../src/db/tenant.ts";

function postgresError(code: string, constraint?: string) {
  return (error: unknown) => {
    const cause = (error as Error).cause as { code?: string; constraint_name?: string } | undefined;
    return cause?.code === code && (!constraint || cause.constraint_name === constraint);
  };
}

test("AgentFlow schema and tenant boundaries", async (t) => {
  delete process.env.DATABASE_URL;
  process.loadEnvFile(".env.local");
  const client = createConnection();
  const issuer = "agentflow-db-test";
  const subject = randomUUID();
  const user = randomUUID();
  const permission = `test:${subject}`;
  const businesses = [randomUUID(), randomUUID()];
  const roles = [randomUUID(), randomUUID()];
  const customers = [randomUUID(), randomUUID()];
  const [a, b] = businesses;
  const [ownCustomer, otherCustomer] = customers;
  const request = { identity: { issuer, subject }, businessId: a };
  const otherCatalogue = randomUUID();
  const ownAgent = randomUUID();
  let seeded = false;

  try {
    await t.test("catalog matches the Drizzle schema", async () => {
      const [target] = await client`
        SELECT current_database() = 'agentflow_dev' AND current_user = 'agentflow_app'
          AND session_user = 'agentflow_app' AND NOT (rolsuper OR rolbypassrls) AS verified
        FROM pg_roles WHERE rolname = current_user
      `;
      assert.equal(target.verified, true);
      const tables = await client`
        SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
          (SELECT count(*) FROM pg_constraint WHERE conrelid = c.oid AND contype = 'f') AS fks,
          (SELECT count(*) FROM pg_constraint WHERE conrelid = c.oid AND contype = 'u') AS uniques,
          (SELECT count(*) FROM pg_constraint WHERE conrelid = c.oid AND contype = 'c') AS checks,
          (SELECT count(*) FROM pg_index WHERE indrelid = c.oid AND indisvalid) AS indexes,
          (SELECT count(*) FROM pg_policy WHERE polrelid = c.oid) AS policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
      `;
      for (const table of Object.values(schema).filter((value) => value instanceof PgTable)) {
        const config = getTableConfig(table);
        const row = tables.find((entry) => entry.relname === config.name);
        assert.ok(row, config.name);
        assert.equal(row.relrowsecurity, config.enableRLS, config.name);
        assert.equal(row.relforcerowsecurity, config.enableRLS, config.name);
        assert.equal(Number(row.policies), Number(config.enableRLS) + Number(config.name === "business_memberships"), config.name);
        assert.equal(Number(row.fks), config.foreignKeys.length, config.name);
        assert.equal(Number(row.uniques), config.uniqueConstraints.length, config.name);
        assert.equal(Number(row.checks), config.checks.length, config.name);
        assert.equal(Number(row.indexes), config.indexes.length + config.uniqueConstraints.length + 1, config.name);
      }
    });

    await client.begin(async (tx) => {
      await tx`SELECT set_config('agentflow.identity_issuer', ${issuer}, true),
        set_config('agentflow.identity_subject', ${subject}, true)`;
      await tx`INSERT INTO users (id, identity_issuer, identity_subject) VALUES (${user}, ${issuer}, ${subject})`;
      await tx`INSERT INTO permissions (key) VALUES (${permission})`;
      for (const [index, business] of businesses.entries()) {
        await tx`SELECT set_config('agentflow.business_id', ${business}, true)`;
        await tx`INSERT INTO businesses (id, name, timezone) VALUES (${business}, 'Test business', 'Asia/Karachi')`;
        await tx`INSERT INTO roles (id, business_id, name) VALUES (${roles[index]}, ${business}, 'Test role')`;
        await tx`INSERT INTO customers (id, business_id) VALUES (${customers[index]}, ${business})`;
      }
      await tx`SELECT set_config('agentflow.business_id', ${b}, true)`;
      await tx`INSERT INTO knowledge_documents(id,business_id,title,source_ref,catalogue_items)
        VALUES(${otherCatalogue},${b},'Foreign catalogue','catalogue-import','[]'::jsonb)`;
      await tx`SELECT set_config('agentflow.business_id', ${a}, true)`;
      await tx`INSERT INTO agents(id,business_id,name) VALUES (${ownAgent},${a},'Test assistant')`;
      await tx`INSERT INTO business_memberships (business_id, user_id, role_id) VALUES (${a}, ${user}, ${roles[0]})`;
      await tx`INSERT INTO role_permissions (business_id, role_id, permission_key) VALUES (${a}, ${roles[0]}, ${permission})`;
    });
    seeded = true;

    const withTenant = createTenantAccess(client);
    await t.test("authorized reads and cross-tenant ID substitution", async () => {
      await withTenant(request, permission, async ({ tx }) => {
        const rows = await tx.select().from(schema.customers);
        assert.deepEqual(rows.map(({ id }) => id), [ownCustomer]);
        assert.deepEqual(await tx.select().from(schema.customers).where(eq(schema.customers.id, otherCustomer)), []);
        assert.deepEqual(await tx.update(schema.customers).set({ name: "Denied" })
          .where(eq(schema.customers.id, otherCustomer)).returning(), []);
      });
      assert.equal((await client`SELECT id FROM customers WHERE id IN (${ownCustomer}, ${otherCustomer})`).length, 0);
    });

    await t.test("tenant, identity and permission substitution are denied", async () => {
      const fail = async () => assert.fail("Unauthorized operation ran");
      await assert.rejects(withTenant({ ...request, businessId: b }, permission, fail), TenantAccessDenied);
      await assert.rejects(withTenant({
        ...request, identity: { issuer: "another-issuer", subject },
      }, permission, fail), TenantAccessDenied);
      await assert.rejects(withTenant(request, "test:missing", fail), TenantAccessDenied);
    });

    await t.test("RLS rejects cross-tenant inserts", async () => {
      await assert.rejects(withTenant(request, permission, async ({ tx }) => {
        await tx.insert(schema.customers).values({ businessId: b });
      }), postgresError("42501"));
    });

    await t.test("foreign keys reject cross-tenant links", async () => {
      await assert.rejects(withTenant(request, permission, async ({ tx }) => {
        await tx.update(schema.memberships).set({ roleId: roles[1] })
          .where(eq(schema.memberships.userId, user));
      }), postgresError("23503", "business_memberships_role_tenant_fk"));
    });

    await t.test("a workspace cannot discover or grant another workspace's catalogue", async () => {
      await withTenant(request, permission, async ({ tx }) => {
        assert.deepEqual(await tx.select().from(schema.knowledgeDocuments).where(eq(schema.knowledgeDocuments.id, otherCatalogue)), []);
      });
      await assert.rejects(withTenant(request, permission, async ({ tx }) => {
        await tx.insert(schema.agentKnowledge).values({ businessId: a, agentId: ownAgent, documentId: otherCatalogue });
      }), postgresError("23503", "agent_knowledge_document_tenant_fk"));
    });

    await t.test("catalogue history cannot attach another workspace's snapshot source", async () => {
      await assert.rejects(withTenant(request, permission, async ({ tx, membershipId }) => {
        await tx.insert(schema.catalogueRefreshes).values({
          businessId: a, documentId: otherCatalogue, membershipId, sourceRevision: 1,
          previousItems: [], previousImport: new Date(), added: 0, changed: 1, removed: 0,
        });
      }), postgresError("23503", "catalogue_refresh_source_fk"));
    });

    await t.test("signed-delivery storage deduplicates and rolls back mixed invalid batches", async () => {
      const phone = String(randomInt(100000000, 999999999));
      const route = { businessId: a, accountId: "12345", phoneNumberId: phone };
      const event = { ...route, id: "wamid.synthetic", sender: "1234567890", body: "Hello", occurredAt: new Date() };
      await withTenant(request, permission, ({ tx }) => tx.insert(schema.channelConnections).values({
        businessId: a, provider: "whatsapp", externalAccountId: phone,
      }));
      await Promise.all([storeWhatsAppDelivery(client, [event, event], [route]), storeWhatsAppDelivery(client, [event], [route])]);
      await assert.rejects(storeWhatsAppDelivery(client, [{ ...event, id: "new" }, { ...event, accountId: "54321" }], [route]));
      await assert.rejects(storeWhatsAppWebhook(client, {
        events: [{ ...event, id: "new" }, { ...event, accountId: "54321" }],
        receipts: [],
      }, [route]), /WhatsApp channel unavailable/);
      await assert.rejects(storeWhatsAppDelivery(client, [event], [{ ...route, businessId: b }]));
      await withTenant(request, permission, async ({ tx }) => {
        const rows = await tx.select().from(schema.whatsappInboundEvents);
        assert.deepEqual(rows.map(row => row.providerMessageId), [event.id]);
      });
      const foreign = await client.begin(async tx => {
        await tx`select set_config('agentflow.business_id', ${b}, true)`;
        return tx`select id from whatsapp_inbound_events`;
      });
      assert.equal(foreign.length, 0);
      const secondRoute = { businessId: b, accountId: "54321", phoneNumberId: String(randomInt(100000000, 999999999)) };
      await client.begin(async tx => {
        await tx`select set_config('agentflow.business_id', ${b}, true)`;
        await tx`insert into channel_connections(business_id,provider,external_account_id)
          values(${b},'whatsapp',${secondRoute.phoneNumberId})`;
      });
      await storeWhatsAppDelivery(client, [{ ...event, id: "wamid.a1" }, { ...event, ...secondRoute, id: "wamid.b1" },
        { ...event, id: "wamid.a2" }], [route, secondRoute]);
      await withTenant(request, permission, async ({ tx }) => {
        const rows = await tx.select().from(schema.whatsappInboundEvents);
        assert.deepEqual(rows.map(row => row.providerMessageId).sort(), ["wamid.a1", "wamid.a2", event.id]);
      });
      await client.begin(async tx => {
        await tx`select set_config('agentflow.business_id', ${b}, true)`;
        const rows = await tx`select provider_message_id from whatsapp_inbound_events`;
        assert.deepEqual(rows.map(row => row.provider_message_id), ["wamid.b1"]);
      });
      const locked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const lock = client.begin(async tx => {
        await tx`select set_config('agentflow.business_id', ${b}, true)`;
        await tx`select id from channel_connections where business_id=${b} and external_account_id=${secondRoute.phoneNumberId} for update`;
        locked.resolve();
        await release.promise;
      });
      const delayedBatch = { events: [{ ...event, id: "wamid.lock-a" },
        { ...event, ...secondRoute, id: "wamid.lock-b" }], receipts: [] };
      try {
        await Promise.race([locked.promise, lock]);
        await assert.rejects(Promise.race([
          storeWhatsAppWebhook(client, delayedBatch, [route, secondRoute]),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Webhook lock wait exceeded test limit")), 8000).unref()),
        ]), postgresError("55P03"));
      } finally {
        release.resolve();
        await lock;
      }
      const findDelayedInbound = () => withTenant(request, permission, ({ tx }) =>
        tx.select().from(schema.whatsappInboundEvents).where(eq(schema.whatsappInboundEvents.providerMessageId, "wamid.lock-a")));
      assert.equal((await findDelayedInbound()).length, 0);
      await storeWhatsAppWebhook(client, delayedBatch, [route, secondRoute]);
      assert.equal((await findDelayedInbound()).length, 1);
    });

    await t.test("worker process recovers a missing route and exits gracefully on SIGTERM", async () => {
      const phoneNumberId = String(randomInt(100000000, 999999999));
      const worker = spawn(process.execPath, ["scripts/whatsapp-worker.mts", "--run"], {
        env: { ...process.env, AGENTFLOW_WHATSAPP_WORKER_SEND: "false", AGENTFLOW_WHATSAPP_WORKER_GENERATE: "false",
          AGENTFLOW_PURGE_EXPIRED_CUSTOMER_PREFERENCES: "false",
          AGENTFLOW_WHATSAPP_ROUTES: JSON.stringify([{ businessId: a, accountId: "12345", phoneNumberId, agentId: ownAgent }]) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const closed = once(worker, "close");
      const failed = Promise.withResolvers<void>();
      const healthy = Promise.withResolvers<void>();
      let output = "";
      let diagnostics = "";
      worker.stdout.on("data", chunk => {
        output += String(chunk);
        if (output.includes("WhatsApp worker polling healthy.")) healthy.resolve();
      });
      worker.stderr.on("data", chunk => {
        diagnostics += String(chunk);
        if (/failures: \{ polling: 1, dispatch: 0, generation: 0 \}/.test(diagnostics)) failed.resolve();
      });
      async function waitForEvent(event: Promise<void>, label: string) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            event,
            closed.then(() => { throw new Error("Worker exited before " + label); }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("Timed out waiting for " + label)), 10_000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      try {
        await waitForEvent(failed.promise, "route failure");
        await withTenant(request, permission, ({ tx }) => tx.insert(schema.channelConnections).values({
          businessId: a, provider: "whatsapp", externalAccountId: phoneNumberId,
        }));
        await waitForEvent(healthy.promise, "polling recovery");
        assert.equal(worker.kill("SIGTERM"), true);
        const [code, signal] = await once(worker, "close", { signal: AbortSignal.timeout(8000) });
        assert.equal(code, 0);
        assert.equal(signal, null);
        assert.match(output, /AgentFlow WhatsApp worker stopped/);
        assert.match(diagnostics, /WhatsApp worker cycle failed. Retrying polling./);
        assert.match(diagnostics, /delay: 2000/);
        for (const routeIdentifier of [a, ownAgent, phoneNumberId]) {
          assert.equal((output + diagnostics).includes(routeIdentifier), false);
        }
      } finally {
        if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
        await closed;
      }
    });

    await t.test("routed WhatsApp text creates one staff thread per sender across retries", async () => {
      const phone = String(randomInt(100000000, 999999999));
      const route = { businessId: a, accountId: "12345", phoneNumberId: phone, agentId: ownAgent };
      const event = { ...route, id: "wamid.thread.1", sender: "1234567890", body: "Hello", occurredAt: new Date() };
      await withTenant(request, permission, async ({ tx }) => {
        const [channel] = await tx.insert(schema.channelConnections).values({
          businessId: a, provider: "whatsapp", externalAccountId: phone,
        }).returning({ id: schema.channelConnections.id });
        await tx.insert(schema.agentChannels).values({ businessId: a, agentId: ownAgent, channelId: channel.id });
        await tx.insert(schema.agentConfigurations).values({
          businessId: a, agentId: ownAgent, version: 1, identity: "Test assistant", instructions: "Answer test questions",
        });
        await tx.update(schema.agents).set({ publishedVersion: 1, active: true }).where(eq(schema.agents.id, ownAgent));
      });
      await Promise.all([storeWhatsAppDelivery(client, [event], [route]),
        storeWhatsAppDelivery(client, [event, { ...event, id: "wamid.thread.2" }], [route])]);
      await withTenant(request, permission, async ({ tx }) => {
        const threads = await tx.select().from(schema.conversations);
        assert.equal(threads.length, 1);
        assert.equal(threads[0].agentVersion, 1);
        assert.equal(threads[0].needsHuman, true);
        assert.equal((await tx.select().from(schema.customerIdentities)).length, 1);
        const messages = await tx.select().from(schema.messages);
        assert.equal(messages.length, 2);
        assert.ok(messages.every(message => message.direction === "inbound" && message.conversationId === threads[0].id));
      });
    });

    await t.test("outbound dispatch claims once and holds ambiguous attempts or revoked credentials", async () => {
      const phone = String(randomInt(100000000, 999999999));
      const route = { businessId: a, accountId: "12345", phoneNumberId: phone, agentId: ownAgent };
      const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await withTenant(request, permission, async ({ tx, membershipId }) => {
        await tx.update(schema.roles).set({ name: "Owner" }).where(eq(schema.roles.id, roles[0]));
        const channelId = randomUUID();
        await tx.insert(schema.channelConnections).values({ id: channelId, businessId: a, provider: "whatsapp",
          externalAccountId: phone, credentialRef: `agentflow/channels/${a}/${channelId}` });
        await tx.insert(schema.agentChannels).values({ businessId: a, agentId: ownAgent, channelId });
        await tx.insert(schema.customerIdentities).values({ businessId: a, channelId, customerId: ownCustomer, externalCustomerId: "1234567890" });
        const [thread] = await tx.insert(schema.conversations).values({
          businessId: a, channelId, customerId: ownCustomer, agentId: ownAgent, agentVersion: 1, needsHuman: true,
        }).returning({ id: schema.conversations.id });
        await tx.insert(schema.conversationAssignments).values({ businessId: a, conversationId: thread.id, membershipId });
        await tx.insert(schema.messages).values({ businessId: a, channelId, conversationId: thread.id, direction: "inbound", body: "Hello" });
        for (const id of ids) {
          await tx.insert(schema.messages).values({ id, businessId: a, channelId, conversationId: thread.id,
            direction: "outbound", body: "Reply", staffMembershipId: membershipId });
          await tx.insert(schema.whatsappOutbox).values({ businessId: a, messageId: id });
        }
      });
      let calls = 0;
      const options = { graphVersion: "v23.0", resolveCredential: async () => "synthetic-token",
        send: (async (url, init) => {
          calls++;
          assert.equal(String(url), `https://graph.facebook.com/v23.0/${phone}/messages`);
          assert.equal(JSON.parse(String(init?.body)).to, "1234567890");
          if (calls === 2) throw new Error("synthetic timeout");
          return Response.json({ messages: [{ id: "wamid.synthetic-outbound" }] });
        }) as typeof fetch };
      assert.equal(await dispatchWhatsAppReply(client, { ...route, businessId: b }, ids[0], options), undefined);
      const independentReply = await withTenant(request, permission, async ({ tx, membershipId }) => {
        const [original] = await tx.select().from(schema.messages).where(eq(schema.messages.id, ids[0]));
        await tx.update(schema.whatsappOutbox).set({ createdAt: new Date("2020-01-01T00:00:00Z") })
          .where(eq(schema.whatsappOutbox.messageId, ids[0]));
        const [customer] = await tx.insert(schema.customers).values({ businessId: a }).returning();
        await tx.insert(schema.customerIdentities).values({
          businessId: a, channelId: original.channelId, customerId: customer.id, externalCustomerId: "15550099876",
        });
        const [thread] = await tx.insert(schema.conversations).values({
          businessId: a, channelId: original.channelId, customerId: customer.id, agentId: ownAgent, agentVersion: 1, needsHuman: true,
        }).returning();
        await tx.insert(schema.conversationAssignments).values({ businessId: a, conversationId: thread.id, membershipId });
        await tx.insert(schema.messages).values({
          businessId: a, channelId: original.channelId, conversationId: thread.id, direction: "inbound", body: "Hello from a second customer",
        });
        const [reply] = await tx.insert(schema.messages).values({
          businessId: a, channelId: original.channelId, conversationId: thread.id, direction: "outbound",
          body: "Independent reply", staffMembershipId: membershipId,
        }).returning();
        await tx.insert(schema.whatsappOutbox).values({ businessId: a, messageId: reply.id });
        return reply.id;
      });
      const locked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const lock = client.begin(async tx => {
        await tx`select set_config('agentflow.business_id', ${a}, true)`;
        await tx`select message_id from whatsapp_outbox where message_id=${ids[0]} for update`;
        locked.resolve();
        await release.promise;
      });
      try {
        await Promise.race([locked.promise, lock]);
        await assert.rejects(Promise.race([
          dispatchWhatsAppReply(client, route, ids[0], options),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Outbox claim exceeded test limit")), 8000).unref()),
        ]), { code: "55P03" });
        assert.equal(calls, 0);
        const recipients: string[] = [];
        const cycle = await runWhatsAppCycle(client, [route], {
          dispatch: { ...options, send: async (_url, init) => {
            recipients.push(JSON.parse(String(init?.body)).to);
            return Response.json({ messages: [{ id: "wamid.independent-dispatch" }] });
          } },
        });
        assert.equal(cycle.failedRoutes, 1);
        assert.deepEqual(cycle.failures, { polling: 0, dispatch: 1, generation: 0 });
        assert.equal(cycle.dispatchOutcomes.accepted, 1);
        assert.deepEqual(recipients, ["15550099876"]);
      } finally {
        release.resolve();
        await lock;
      }
      await withTenant(request, permission, async ({ tx }) => {
        const rows = await tx.select().from(schema.whatsappOutbox).where(inArray(schema.whatsappOutbox.messageId, [...ids, independentReply]));
        assert.equal(rows.find(row => row.messageId === independentReply)?.state, "accepted");
        assert.ok(ids.every(id => rows.find(row => row.messageId === id)?.state === "queued"));
      });
      const preference = process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES;
      delete process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES;
      try {
        const automaticRoute = { ...route, automaticReplies: true };
        const outcomes = await Promise.all([
          dispatchWhatsAppReply(client, automaticRoute, ids[0], options),
          dispatchWhatsAppReply(client, automaticRoute, ids[0], options),
        ]);
        assert.equal(outcomes.filter(outcome => outcome === "accepted").length, 1);
        assert.equal(calls, 1);
      } finally {
        if (preference !== undefined) process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES = preference;
      }
      assert.equal(await dispatchWhatsAppReply(client, route, ids[1], {
        ...options,
        send: async (url, init) => {
          assert.equal(await dispatchWhatsAppReply(client, route, ids[2], options), undefined);
          return options.send(url, init);
        },
      }), "uncertain");
      assert.equal(await dispatchWhatsAppReply(client, route, ids[1], options), undefined);
      assert.equal(await dispatchWhatsAppReply(client, route, ids[2], options), undefined);
      await withTenant(request, permission, async ({ tx }) => {
        const [waiting] = await tx.select().from(schema.whatsappOutbox).where(eq(schema.whatsappOutbox.messageId, ids[2]));
        assert.equal(waiting.state, "queued");
      });
      const receipt = { accountId: route.accountId, phoneNumberId: phone, providerMessageId: "wamid.reconciled",
        messageId: ids[1], recipient: "1234567890", state: "delivered" as const, occurredAt: new Date() };
      await storeWhatsAppReceipts(client, [{ ...receipt, recipient: "1234567891" }], [route]);
      await storeWhatsAppReceipts(client, [receipt], [{ ...route, businessId: b }]);
      await withTenant(request, permission, async ({ tx }) => {
        const [unresolved] = await tx.select().from(schema.whatsappOutbox).where(eq(schema.whatsappOutbox.messageId, ids[1]));
        assert.equal(unresolved.state, "uncertain");
      });
      await Promise.all([storeWhatsAppReceipts(client, [receipt, receipt], [route]), storeWhatsAppReceipts(client, [receipt], [route])]);
      await withTenant(request, permission, async ({ tx }) => {
        const [resolved] = await tx.select().from(schema.whatsappOutbox).where(eq(schema.whatsappOutbox.messageId, ids[1]));
        assert.equal(resolved.state, "accepted");
        const [message] = await tx.select().from(schema.messages).where(eq(schema.messages.id, ids[1]));
        assert.equal(message.externalMessageId, receipt.providerMessageId);
        const history = await tx.select().from(schema.messageDeliveryEvents).where(eq(schema.messageDeliveryEvents.messageId, ids[1]));
        assert.deepEqual(history.map(event => event.status), ["delivered"]);
      });
      assert.equal(await dispatchWhatsAppReply(client, route, ids[2], { ...options, resolveCredential: async () => undefined }), "blocked");
      const [staffReply] = await withTenant(request, permission, ({ tx }) =>
        tx.select().from(schema.messages).where(eq(schema.messages.id, ids[3])));
      assert.equal(await dispatchWhatsAppReply(client, route, ids[3], {
        ...options,
        resolveCredential: async () => {
          await withTenant(request, permission, ({ tx }) => tx.update(schema.conversationAssignments)
            .set({ endedAt: new Date() }).where(eq(schema.conversationAssignments.conversationId, staffReply.conversationId)));
          return "synthetic-token";
        },
      }), "blocked");
      await withTenant(request, permission, ({ tx }) => tx.update(schema.conversationAssignments)
        .set({ endedAt: null }).where(eq(schema.conversationAssignments.conversationId, staffReply.conversationId)));
      assert.equal(calls, 2);
      await withTenant(request, permission, async ({ tx }) => {
        const rows = await tx.select().from(schema.whatsappOutbox);
        assert.deepEqual(ids.map(id => rows.find(row => row.messageId === id)?.state), ["accepted", "accepted", "blocked", "blocked"]);
      });
      await storeWhatsAppReceipts(client, [
        { ...receipt, messageId: ids[0], providerMessageId: "wamid.synthetic-outbound", state: "failed" },
        { ...receipt, messageId: ids[0], providerMessageId: "wamid.synthetic-outbound",
          state: "failed", occurredAt: new Date(receipt.occurredAt.getTime() - 1000) },
        { ...receipt, state: "failed" },
      ], [route]);
      const interruptedId = randomUUID();
      await withTenant(request, permission, async ({ tx, membershipId }) => {
        await tx.insert(schema.messages).values({
          id: interruptedId, businessId: a, channelId: staffReply.channelId, conversationId: staffReply.conversationId,
          direction: "outbound", body: "Synthetic interrupted reply", staffMembershipId: membershipId,
        });
        await tx.insert(schema.whatsappOutbox).values({ businessId: a, messageId: interruptedId });
      });
      const finalizeLocked = Promise.withResolvers<void>();
      const releaseFinalize = Promise.withResolvers<void>();
      let finalizeLock: Promise<unknown> | undefined;
      let acceptedCalls = 0;
      const acceptedThenInterrupted = {
        ...options,
        send: (async () => {
          acceptedCalls++;
          finalizeLock = client.begin(async tx => {
            await tx`select set_config('agentflow.business_id', ${a}, true)`;
            await tx`select message_id from whatsapp_outbox where message_id=${interruptedId} for update`;
            finalizeLocked.resolve();
            await releaseFinalize.promise;
          });
          await Promise.race([finalizeLocked.promise, finalizeLock]);
          return Response.json({ messages: [{ id: "wamid.interrupted-finalization" }] });
        }) as typeof fetch,
      };
      try {
        await assert.rejects(dispatchWhatsAppReply(client, route, interruptedId, acceptedThenInterrupted), { code: "55P03" });
      } finally {
        releaseFinalize.resolve();
        await finalizeLock;
      }
      assert.equal(await dispatchWhatsAppReply(client, route, interruptedId, acceptedThenInterrupted), undefined);
      assert.equal(acceptedCalls, 1);
      await storeWhatsAppReceipts(client, [{
        ...receipt, messageId: interruptedId, providerMessageId: "wamid.interrupted-finalization", state: "delivered",
      }], [route]);
      await withTenant(request, permission, async ({ tx }) => {
        const [recovered] = await tx.select().from(schema.whatsappOutbox)
          .where(eq(schema.whatsappOutbox.messageId, interruptedId));
        const [message] = await tx.select().from(schema.messages).where(eq(schema.messages.id, interruptedId));
        assert.equal(recovered.state, "accepted");
        assert.equal(message.externalMessageId, "wamid.interrupted-finalization");
      });
      const mixed = { events: [{ ...route, id: "wamid.mixed-inbound", sender: "1234567802",
        body: "Synthetic mixed batch", occurredAt: new Date() }],
        receipts: [{ ...receipt, state: "read" as const }] };
      await assert.rejects(storeWhatsAppWebhook(client, { ...mixed, receipts: [
        ...mixed.receipts, { ...receipt, occurredAt: new Date(NaN) },
      ] }, [route]), /Invalid time value/);
      const mixedStored = () => withTenant(request, permission, async ({ tx }) => {
        const incoming = await tx.select().from(schema.whatsappInboundEvents)
          .where(eq(schema.whatsappInboundEvents.providerMessageId, mixed.events[0].id));
        const read = await tx.select().from(schema.messageDeliveryEvents)
          .where(eq(schema.messageDeliveryEvents.status, "read"));
        return [incoming.length, read.length];
      });
      assert.deepEqual(await mixedStored(), [0, 0]);
      await storeWhatsAppWebhook(client, mixed, [route]);
      await storeWhatsAppWebhook(client, mixed, [route]);
      assert.deepEqual(await mixedStored(), [1, 1]);
    });

    await t.test("opt-in Customer AI confines context and queues a single reply per source", async () => {
      const phone = String(randomInt(100000000, 999999999));
      const route = { businessId: a, accountId: "12345", phoneNumberId: phone, agentId: ownAgent, automaticReplies: true };
      const event = { ...route, id: "wamid.automation", sender: "1234567890", body: "What are your hours?", occurredAt: new Date() };
      const controls = {
        AGENTFLOW_CUSTOMER_PREFERENCE_DAYS: "30",
        AGENTFLOW_WHATSAPP_TOKEN_BINDINGS: "{}",
        AGENTFLOW_WHATSAPP_TOKEN_PREFLIGHT_FIXTURE: "synthetic-preflight-token",
        AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR: "1",
        AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS: JSON.stringify({ [a]: 1000 }),
        AGENTFLOW_WHATSAPP_AI_PRICES: JSON.stringify({
          "gpt-4.1-mini": { version: "synthetic-v1", inputRate: 1000, outputRate: 2000, inputCeiling: 16000 },
        }),
        AGENTFLOW_RELEASED_FEATURES: "whatsapp-automation",
        AGENTFLOW_WORKSPACE_ENTITLEMENTS: `${a}:whatsapp-automation`,
        AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES: `${a}:whatsapp-automation`,
      };
      const previous = Object.entries(controls).map(([key]) => [key, process.env[key]] as const);
      Object.assign(process.env, controls);
      try {
        await withTenant(request, permission, async ({ tx }) => {
          const [channel] = await tx.insert(schema.channelConnections).values({
            businessId: a, provider: "whatsapp", externalAccountId: phone,
          }).returning({ id: schema.channelConnections.id });
          await tx.insert(schema.agentChannels).values({ businessId: a, agentId: ownAgent, channelId: channel.id });
          await tx.update(schema.agentConfigurations).set({ settings: {
            ...businessTemplate, knowledge: [{ title: "Hours", text: "Open on Mondays." }],
          } }).where(eq(schema.agentConfigurations.agentId, ownAgent));
        });
        assert.deepEqual(await checkWhatsAppWorkerRoutes(client, [
          route, { ...route, businessId: b }, { ...route, phoneNumberId: "99999" },
        ]), { ready: 1, paused: 0, unmatched: 2, automationBlocked: 0, credentialsUnavailable: 0, invalidAssistantConfigurations: 0, missingModelRates: 0, budgetsBelowReservation: 0 });
        const missingCredential = await checkWhatsAppWorkerRoutes(client, [route], { checkCredentials: true });
        assert.equal(missingCredential.credentialsUnavailable, 1);
        assert.equal(missingCredential.ready, 0);
        assert.equal((await checkWhatsAppWorkerRoutes(client, [route], { checkGeneration: true })).missingModelRates, 0);
        process.env.AGENTFLOW_WHATSAPP_AI_PRICES = "{}";
        const missingRate = await checkWhatsAppWorkerRoutes(client, [route], { checkGeneration: true });
        assert.equal(missingRate.missingModelRates, 1);
        assert.equal(missingRate.ready, 0);
        process.env.AGENTFLOW_WHATSAPP_AI_PRICES = controls.AGENTFLOW_WHATSAPP_AI_PRICES;
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [a]: 17 });
        const lowBudget = await checkWhatsAppWorkerRoutes(client, [route], { checkGeneration: true });
        assert.equal(lowBudget.budgetsBelowReservation, 1);
        assert.equal(lowBudget.ready, 0);
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [a]: 18 });
        assert.equal((await checkWhatsAppWorkerRoutes(client, [route], { checkGeneration: true })).budgetsBelowReservation, 0);
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = controls.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS;
        const savedSettings = await withTenant(request, permission, async ({ tx }) => {
          const [saved] = await tx.select().from(schema.agentConfigurations)
            .where(eq(schema.agentConfigurations.agentId, ownAgent));
          await tx.update(schema.agentConfigurations).set({ settings: { model: "gpt-4.1-mini" } })
            .where(eq(schema.agentConfigurations.agentId, ownAgent));
          return saved.settings;
        });
        const invalidConfig = await checkWhatsAppWorkerRoutes(client, [route], { checkGeneration: true });
        assert.equal(invalidConfig.invalidAssistantConfigurations, 1);
        assert.equal(invalidConfig.ready, 0);
        assert.equal((await checkWhatsAppWorkerRoutes(client, [route])).invalidAssistantConfigurations, 0);
        await withTenant(request, permission, ({ tx }) => tx.update(schema.agentConfigurations).set({ settings: savedSettings })
          .where(eq(schema.agentConfigurations.agentId, ownAgent)));
        const preflightLocked = Promise.withResolvers<void>();
        const releasePreflight = Promise.withResolvers<void>();
        const preflightLock = client.begin(async tx => {
          await tx`lock table public.agent_configurations in access exclusive mode`;
          preflightLocked.resolve();
          await releasePreflight.promise;
        });
        try {
          await Promise.race([preflightLocked.promise, preflightLock]);
          await assert.rejects(Promise.race([
            checkWhatsAppWorkerRoutes(client, [route]),
            new Promise(resolve => setTimeout(resolve, 8000).unref()),
          ]), { code: "55P03" });
        } finally {
          releasePreflight.resolve();
          await preflightLock;
        }
        assert.equal((await checkWhatsAppWorkerRoutes(client, [route])).unmatched, 0);
        const locked = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const lock = client.begin(async tx => {
          await tx`lock table public.whatsapp_outbox in access exclusive mode`;
          locked.resolve();
          await release.promise;
        });
        try {
          await Promise.race([locked.promise, lock]);
          assert.equal((await runWhatsAppCycle(client, [route], {})).failedRoutes, 0);
          const result = await Promise.race([
            runWhatsAppCycle(client, [route], {
              dispatch: {
                graphVersion: "v23.0",
                resolveCredential: async () => undefined,
                send: async () => { throw new Error("Unexpected provider contact"); },
              },
            }),
            new Promise<null>(resolve => setTimeout(() => resolve(null), 8000).unref()),
          ]);
          assert.equal(result?.failedRoutes, 1);
        } finally {
          release.resolve();
          await lock;
        }
        assert.equal((await runWhatsAppCycle(client, [route], {})).failedRoutes, 0);
        await storeWhatsAppDelivery(client, [event], [route]);
        const source = await withTenant(request, permission, async ({ tx }) => {
          const [message] = await tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, event.id));
          return message;
        });
        await withTenant(request, permission, async ({ tx, membershipId }) => {
          const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, source.conversationId));
          await tx.insert(schema.whatsappCustomerPreferences).values({
            businessId: a, customerId: thread.customerId, channelId: thread.channelId, agentId: ownAgent,
            language: "ur", reviewedBy: membershipId, expiresAt: new Date(Date.now() + 60000),
          });
        });
        let requests = 0;
        const model = { key: "synthetic", send: (async (_, init) => {
          requests++;
          const payload = JSON.parse(String(init?.body));
          const context = JSON.parse(payload.messages.at(-1).content);
          assert.equal(context.customerMessage, event.body);
          assert.deepEqual(context.priorConversation, []);
          assert.equal(context.assignedKnowledge[0].text, "Open on Mondays.");
          assert.equal(context.preferredReplyLanguage, requests === 1 ? "Urdu" : undefined);
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ answer: "Open on Mondays.", handoff: false }) } }],
            usage: { prompt_tokens: 20, completion_tokens: 5 },
          });
        }) as typeof fetch };
        assert.equal(await prepareWhatsAppReply(client, { ...route, automaticReplies: false }, source.id, model), undefined);
        assert.equal(await prepareWhatsAppReply(client, { ...route, businessId: b }, source.id, model), undefined);
        for (const gate of ["AGENTFLOW_RELEASED_FEATURES", "AGENTFLOW_WORKSPACE_ENTITLEMENTS",
          "AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES", "AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR"] as const) {
          delete process.env[gate];
          try {
            assert.equal(await prepareWhatsAppReply(client, route, source.id, model), undefined, gate);
            const cycle = await runWhatsAppCycle(client, [route], { model });
            assert.equal(cycle.generation, 0, gate);
            assert.equal(cycle.failedRoutes, 0, gate);
            assert.equal((await checkWhatsAppWorkerRoutes(client, [route], { checkGeneration: true })).automationBlocked, 1, gate);
            assert.equal((await checkWhatsAppWorkerRoutes(client, [route])).automationBlocked, 0, gate);
            const preflight = spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", "--check"], {
              env: {
                ...process.env,
                AGENTFLOW_WHATSAPP_ROUTES: JSON.stringify([route]),
                AGENTFLOW_WHATSAPP_WORKER_SEND: "false",
                AGENTFLOW_WHATSAPP_WORKER_GENERATE: "true",
              },
              encoding: "utf8",
              timeout: 15000,
            });
            assert.ifError(preflight.error);
            assert.equal(preflight.status, 1, gate);
            if (gate === "AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR") {
              assert.match(preflight.stderr, /automatic replies require a valid hourly AI attempt limit/);
              assert.doesNotMatch(preflight.stdout, /WhatsApp worker route check/);
              continue;
            }
            assert.match(preflight.stdout, /automationBlocked: 1/);
            assert.match(preflight.stdout, /ready: 0/);
            assert.match(preflight.stdout, /unmatched: 0/);
            assert.match(preflight.stdout, /sendingEnabled: false/);
            assert.match(preflight.stdout, /generationEnabled: true/);
          } finally {
            process.env[gate] = controls[gate];
          }
        }
        assert.equal(requests, 0);
        await withTenant(request, permission, async ({ tx }) => {
          const attempts = await tx.select({ id: schema.whatsappAiAttempts.sourceMessageId })
            .from(schema.whatsappAiAttempts).where(eq(schema.whatsappAiAttempts.sourceMessageId, source.id));
          assert.deepEqual(attempts, []);
        });
        const reservationLocked = Promise.withResolvers<void>();
        const releaseReservation = Promise.withResolvers<void>();
        const reservationLock = client.begin(async tx => {
          await tx`select pg_advisory_xact_lock(hashtextextended(${"whatsapp-automation:" + a}, 0))`;
          reservationLocked.resolve();
          await releaseReservation.promise;
        });
        try {
          await Promise.race([reservationLocked.promise, reservationLock]);
          await assert.rejects(prepareWhatsAppReply(client, route, source.id, model), { code: "55P03" });
          assert.equal(requests, 0);
        } finally {
          releaseReservation.resolve();
          await reservationLock;
        }
        const results = await Promise.all([prepareWhatsAppReply(client, route, source.id, model),
          prepareWhatsAppReply(client, route, source.id, model)]);
        assert.equal(results.filter(result => result?.state === "queued").length, 1);
        assert.equal(requests, 1);
        await withTenant(request, permission, async ({ tx }) => {
          const [item] = await tx.select().from(schema.whatsappOutbox).where(eq(schema.whatsappOutbox.sourceMessageId, source.id));
          assert.equal(item.state, "queued");
          const [reply] = await tx.select().from(schema.messages).where(eq(schema.messages.id, item.messageId));
          const [attempt] = await tx.select().from(schema.whatsappAiAttempts).where(eq(schema.whatsappAiAttempts.sourceMessageId, source.id));
          assert.equal(attempt.priceVersion, "synthetic-v1");
          assert.equal(attempt.reservedCost, 18);
          assert.equal(attempt.estimatedCost, 1);
          assert.deepEqual(reply.usage, { model: "gpt-4.1-mini", inputTokens: 20, outputTokens: 5 });
        });
        const secondEvent = { ...event, id: "wamid.automation-limit", sender: "1234567891" };
        await storeWhatsAppDelivery(client, [secondEvent], [route]);
        const secondSource = await withTenant(request, permission, async ({ tx }) => {
          const [message] = await tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, secondEvent.id));
          return message;
        });
        assert.deepEqual(await prepareWhatsAppReply(client, route, secondSource.id, model), { state: "handoff" });
        assert.equal(requests, 1);
        const queued = results.find(result => result?.state === "queued");
        assert.ok(queued?.state === "queued");
        await withTenant(request, permission, async ({ tx }) => {
          await tx.update(schema.channelConnections).set({ credentialRef: `agentflow/channels/${a}/${source.channelId}` })
            .where(eq(schema.channelConnections.id, source.channelId));
        });
        const ref = whatsappCredentialRef(a, source.channelId);
        process.env.AGENTFLOW_WHATSAPP_TOKEN_BINDINGS = JSON.stringify({ [ref]: "AGENTFLOW_WHATSAPP_TOKEN_PREFLIGHT_FIXTURE" });
        assert.equal((await checkWhatsAppWorkerRoutes(client, [route], { checkCredentials: true })).credentialsUnavailable, 0);
        const send = (async (_, options) => {
          assert.equal(JSON.parse(String(options?.body)).text.body, "Open on Mondays.");
          return Response.json({ messages: [{ id: "wamid.automation-receipt" }] });
        }) as typeof fetch;
        assert.equal(await dispatchWhatsAppReply(client, route, queued.messageId, {
          graphVersion: "v23.0", resolveCredential: async () => "synthetic-token", send,
        }), "accepted");
        process.env.AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR = "4";
        const crash = { ...event, id: "wamid.automation-crash", sender: "1234567892" };
        await storeWhatsAppDelivery(client, [crash], [route]);
        const crashedSource = await withTenant(request, permission, async ({ tx }) => {
          const [message] = await tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, crash.id));
          await tx.insert(schema.whatsappAiAttempts).values({
            businessId: a, sourceMessageId: message.id, agentId: ownAgent, model: "gpt-4.1-mini",
            state: "running", leaseUntil: new Date(Date.now() - 1000),
          });
          return message;
        });
        const [stats, concurrent] = await Promise.all([
          runWhatsAppCycle(client, [{ ...route, businessId: "invalid-fixture-id" }, route], { model }),
          runWhatsAppCycle(client, [route], { model }),
        ]);
        assert.equal(stats.failedRoutes, 1);
        assert.equal(concurrent.failedRoutes, 0);
        assert.equal(stats.recovered + concurrent.recovered, 1);
        assert.equal(stats.generation + concurrent.generation, 0);
        assert.equal(requests, 1);
        assert.equal((await runWhatsAppCycle(client, [route], {})).recovered, 0);
        await withTenant(request, permission, async ({ tx }) => {
          const [attempt] = await tx.select().from(schema.whatsappAiAttempts).where(eq(schema.whatsappAiAttempts.sourceMessageId, crashedSource.id));
          const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, crashedSource.conversationId));
          assert.equal(attempt.state, "uncertain");
          assert.equal(thread.needsHuman, true);
          const audits = await tx.select({ id: schema.auditEvents.id }).from(schema.auditEvents).where(and(
            eq(schema.auditEvents.targetId, thread.id),
            eq(schema.auditEvents.action, "whatsapp.automation.lease_expired"),
          ));
          assert.equal(audits.length, 1);
        });
        const scheduled = { ...event, id: "wamid.automation-scheduled", sender: "1234567893" };
        await storeWhatsAppDelivery(client, [scheduled], [route]);
        const stalled = { ...event, id: "wamid.stalled-generation", sender: "15550099661", occurredAt: new Date(Date.now() - 60_000) };
        await storeWhatsAppDelivery(client, [stalled], [route]);
        const [stalledSource] = await withTenant(request, permission, ({ tx }) =>
          tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, stalled.id)));
        const generationLocked = Promise.withResolvers<void>();
        const releaseGeneration = Promise.withResolvers<void>();
        const generationLock = client.begin(async tx => {
          await tx`select set_config('agentflow.business_id', ${a}, true)`;
          await tx`select id from conversations where business_id=${a} and id=${stalledSource.conversationId} for update`;
          generationLocked.resolve();
          await releaseGeneration.promise;
        });
        try {
          await Promise.race([generationLocked.promise, generationLock]);
          const generatedCycle = await runWhatsAppCycle(client, [route], { model });
          assert.equal(generatedCycle.failedRoutes, 1);
          assert.deepEqual(generatedCycle.failures, { polling: 0, dispatch: 0, generation: 1 });
          assert.equal(generatedCycle.generation, 1);
          assert.deepEqual(generatedCycle.generationOutcomes, { queued: 1, handoff: 0 });
        } finally {
          releaseGeneration.resolve();
          await generationLock;
        }
        await withTenant(request, permission, async ({ tx }) => {
          const attempts = await tx.select().from(schema.whatsappAiAttempts)
            .where(eq(schema.whatsappAiAttempts.sourceMessageId, stalledSource.id));
          assert.equal(attempts.length, 0);
          await tx.update(schema.conversations).set({ closedAt: new Date() })
            .where(eq(schema.conversations.id, stalledSource.conversationId));
        });
        assert.equal((await runWhatsAppCycle(client, [route], { model })).generation, 0);
        assert.equal(requests, 2);
        const dispatch = { graphVersion: "v23.0", resolveCredential: async () => "synthetic-token",
          send: (async () => Response.json({ messages: [{ id: "wamid.scheduled-dispatch" }] })) as typeof fetch };
        const sentCycle = await runWhatsAppCycle(client, [route], { dispatch });
        assert.equal(sentCycle.dispatch, 1);
        assert.deepEqual(sentCycle.dispatchOutcomes, { accepted: 1, uncertain: 0, blocked: 0 });
        assert.equal((await runWhatsAppCycle(client, [route], { dispatch })).dispatch, 0);
        process.env.AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR = "10";
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [a]: 20 });
        await storeWhatsAppDelivery(client, [
          { ...event, id: "wamid.budget.1", sender: "1234567894" },
          { ...event, id: "wamid.budget.2", sender: "1234567895" },
        ], [route]);
        const sources = await withTenant(request, permission, ({ tx }) =>
          tx.select().from(schema.messages).where(inArray(schema.messages.externalMessageId, ["wamid.budget.1", "wamid.budget.2"])));
        let ambiguousCalls = 0;
        const ambiguous = { key: "synthetic", send: (async () => {
          ambiguousCalls++;
          return new Response(null, { status: 502, headers: { "x-request-id": "req_synthetic502" } });
        }) as typeof fetch };
        await Promise.all(sources.map(message => prepareWhatsAppReply(client, route, message.id, ambiguous)));
        assert.equal(ambiguousCalls, 1);
        await withTenant(request, permission, async ({ tx }) => {
          const holds = await tx.select().from(schema.whatsappAiAttempts)
            .where(inArray(schema.whatsappAiAttempts.sourceMessageId, sources.map(message => message.id)));
          assert.equal(holds.length, 1);
          assert.equal(holds[0].state, "uncertain");
          assert.equal(holds[0].reservedCost, 18);
          assert.equal(holds[0].estimatedCost, null);
          assert.equal(holds[0].providerRequestId, "req_synthetic502");
          const threadId = sources.find(message => message.id === holds[0].sourceMessageId)?.conversationId;
          assert.ok(threadId);
          const [audit] = await tx.select().from(schema.auditEvents).where(and(
            eq(schema.auditEvents.targetId, threadId), eq(schema.auditEvents.action, "whatsapp.automation.attempt"),
          ));
          assert.equal(audit.createdAt.toISOString(), holds[0].createdAt.toISOString());
        });
        const budgetDenied = { ...event, id: "wamid.budget-denied-context", sender: "15550099173" };
        await storeWhatsAppDelivery(client, [budgetDenied], [route]);
        const [deniedSource] = await withTenant(request, permission, ({ tx }) =>
          tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, budgetDenied.id)));
        const contextLocked = Promise.withResolvers<void>();
        const releaseContext = Promise.withResolvers<void>();
        const contextLock = client.begin(async tx => {
          await tx`lock table public.whatsapp_customer_preferences in access exclusive mode`;
          contextLocked.resolve();
          await releaseContext.promise;
        });
        try {
          await Promise.race([contextLocked.promise, contextLock]);
          assert.deepEqual(await prepareWhatsAppReply(client, route, deniedSource.id, ambiguous), { state: "handoff" });
          assert.equal(ambiguousCalls, 1);
        } finally {
          releaseContext.resolve();
          await contextLock;
        }
        await withTenant(request, permission, async ({ tx }) => {
          const attempts = await tx.select().from(schema.whatsappAiAttempts)
            .where(eq(schema.whatsappAiAttempts.sourceMessageId, deniedSource.id));
          assert.equal(attempts.length, 0);
        });
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [a]: 1000 });
        const gap = { ...event, id: "wamid.knowledge-gap", sender: "1234567896", body: "Do you have a verified price?" };
        await storeWhatsAppDelivery(client, [gap], [route]);
        const gapSource = await withTenant(request, permission, async ({ tx }) => {
          const [message] = await tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, gap.id));
          return message;
        });
        const gapModel = { key: "synthetic", send: (async () => Response.json({
          choices: [{ message: { content: JSON.stringify({ answer: "Staff need to confirm.", handoff: true }) } }],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        })) as typeof fetch };
        const handoffCycle = await runWhatsAppCycle(client, [route], { model: gapModel });
        assert.equal(handoffCycle.generation, 1);
        assert.deepEqual(handoffCycle.generationOutcomes, { queued: 0, handoff: 1 });
        assert.equal(await prepareWhatsAppReply(client, route, gapSource.id, gapModel), undefined);
        await withTenant(request, permission, async ({ tx }) => {
          const signals = await tx.select().from(schema.assistantLearningSignals);
          assert.equal(signals.length, 1);
          assert.equal(signals[0].sourceMessageId, gapSource.id);
          assert.equal(signals[0].review, "pending");
          assert.equal((await tx.select().from(schema.knowledgeDocuments)).length, 0);
        });
        await client.begin(async tx => {
          const priorDay = "2025-01-02";
          await tx`select set_config('agentflow.business_id', ${a}, true)`;
          await tx`update whatsapp_ai_attempts set created_at=${priorDay}::date at time zone 'UTC'
            where business_id=${a} and state='uncertain' and reserved_cost_micros is not null`;
          const summary = await readUncertainWhatsAppCosts(tx, a);
          assert.equal(summary.oldest_attempt_date, priorDay);
          assert.equal(summary.uncertain_attempts, 2);
          assert.equal(summary.reserved_micros, "18");
          assert.equal(summary.unpriced_attempts, 1);
          await tx`select set_config('agentflow.business_id', ${b}, true)`;
          assert.equal((await readUncertainWhatsAppCosts(tx, a)).uncertain_attempts, 0);
        });
        const nextDay = { ...event, id: "wamid.budget.next-day", sender: "1234567815" };
        await storeWhatsAppDelivery(client, [nextDay], [route]);
        const { sourceId, currentSpend } = await client.begin(async tx => {
          await tx`select set_config('agentflow.business_id', ${a}, true)`;
          const [source] = await tx`select id from messages where business_id=${a} and external_message_id=${nextDay.id}`;
          const [total] = await tx`select coalesce(sum(coalesce(estimated_cost_micros,reserved_cost_micros,0)),0)::int as spend
            from whatsapp_ai_attempts where business_id=${a} and created_at>=date_trunc('day',now(),'UTC')`;
          return { sourceId: source.id, currentSpend: Number(total.spend) };
        });
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [a]: currentSpend + 18 });
        let keyReads = 0;
        assert.deepEqual(await prepareWhatsAppReply(client, route, sourceId, {
          resolveKey: async () => ++keyReads === 1 ? "synthetic" : undefined,
          send: (async () => { assert.fail("Provider must remain disabled"); }) as typeof fetch,
        }), { state: "handoff" });
        assert.equal(keyReads, 2);
        await withTenant(request, permission, async ({ tx }) => {
          const [attempt] = await tx.select().from(schema.whatsappAiAttempts)
            .where(eq(schema.whatsappAiAttempts.sourceMessageId, sourceId));
          assert.equal(attempt.reservedCost, 18);
          assert.equal(attempt.estimatedCost, 0);
        });
        process.env.AGENTFLOW_WHATSAPP_AI_DAILY_BUDGETS = JSON.stringify({ [a]: 1000 });
        const foreignSignals = await client.begin(async tx => {
          await tx`select set_config('agentflow.business_id', ${b}, true)`;
          return tx`select id from assistant_learning_signals`;
        });
        assert.equal(foreignSignals.length, 0);
        await withTenant(request, permission, async ({ tx, membershipId }) => {
          const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, gapSource.conversationId));
          await tx.insert(schema.whatsappCustomerPreferences).values({
            businessId: a, customerId: thread.customerId, channelId: thread.channelId, agentId: ownAgent,
            language: "ur", reviewedBy: membershipId, expiresAt: new Date(Date.now() - 1000),
          });
          await tx.update(schema.whatsappCustomerPreferences).set({ expiresAt: new Date(Date.now() + 600000) })
            .where(eq(schema.whatsappCustomerPreferences.customerId,
              (await tx.select().from(schema.conversations).where(eq(schema.conversations.id, source.conversationId)))[0].customerId));
        });
        assert.equal(await countExpiredCustomerPreferences(client, b), 0);
        assert.equal(await countExpiredCustomerPreferences(client, a), 1);
        const missingWorkspace = randomUUID();
        assert.equal(await countExpiredCustomerPreferences(client, missingWorkspace), undefined);
        for (const args of [[], ["--dry-run"]]) {
          const missing = spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", "--purge-expired", missingWorkspace, ...args], {
            env: { ...process.env, AGENTFLOW_PURGE_EXPIRED_CUSTOMER_PREFERENCES: "true",
              AGENTFLOW_CUSTOMER_PREFERENCE_DAYS: "30" },
            encoding: "utf8",
            timeout: 10_000,
          });
          assert.ifError(missing.error);
          assert.equal(missing.status, 1);
          assert.match(missing.stderr, /Workspace unavailable for expired preference cleanup/);
          assert.doesNotMatch(missing.stdout, /purged:|expired:|remaining:/);
        }
        assert.deepEqual(await purgeExpiredCustomerPreferences(client, [b]), { purged: 0, failedWorkspaces: 0 });
        const lockedPreference = Promise.withResolvers<void>();
        const releasePreference = Promise.withResolvers<void>();
        const preferenceLock = client.begin(async tx => {
          await tx`select set_config('agentflow.business_id', ${a}, true)`;
          await tx`select id from whatsapp_customer_preferences where business_id=${a} and expires_at<=now() for update`;
          lockedPreference.resolve();
          await releasePreference.promise;
        });
        try {
          await Promise.race([lockedPreference.promise, preferenceLock]);
          const cleanup = spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", "--purge-expired", a], {
            env: { ...process.env, AGENTFLOW_PURGE_EXPIRED_CUSTOMER_PREFERENCES: "true",
              AGENTFLOW_CUSTOMER_PREFERENCE_DAYS: "30" },
            encoding: "utf8",
            timeout: 10_000,
          });
          assert.ifError(cleanup.error);
          assert.equal(cleanup.status, 0);
          assert.match(cleanup.stdout, /purged: 0/);
          assert.match(cleanup.stdout, /remaining: 1/);
        } finally {
          releasePreference.resolve();
          await preferenceLock;
        }
        const sweeps = await Promise.all([
          purgeExpiredCustomerPreferences(client, ["invalid-fixture-id", a, a]),
          purgeExpiredCustomerPreferences(client, [a]),
        ]);
        assert.equal(sweeps[0].failedWorkspaces, 1);
        assert.equal(sweeps[1].failedWorkspaces, 0);
        assert.equal(sweeps[0].purged + sweeps[1].purged, 1);
        assert.equal(await countExpiredCustomerPreferences(client, a), 0);
        await withTenant(request, permission, async ({ tx }) => {
          assert.equal((await tx.select().from(schema.whatsappCustomerPreferences)).length, 1);
          assert.equal((await tx.select().from(schema.messages).where(eq(schema.messages.id, gapSource.id))).length, 1);
          const events = await tx.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "whatsapp.preference.expired"));
          assert.equal(events.length, 1);
        });

        const revoked = { ...event, id: "wamid.preference-revoked", sender: "1234567899" };
        await storeWhatsAppDelivery(client, [revoked], [route]);
        const removedDuringGeneration = await withTenant(request, permission, async ({ tx, membershipId }) => {
          const [inbound] = await tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, revoked.id));
          const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, inbound.conversationId));
          const [preference] = await tx.insert(schema.whatsappCustomerPreferences).values({
            businessId: a, customerId: thread.customerId, channelId: thread.channelId, agentId: ownAgent,
            language: "ur", reviewedBy: membershipId, expiresAt: new Date(Date.now() + 60000),
          }).returning();
          return { inbound, preference };
        });
        const removedResult = await prepareWhatsAppReply(client, route, removedDuringGeneration.inbound.id, {
          key: "synthetic",
          send: (async (_, init) => {
            const payload = JSON.parse(String(init?.body));
            assert.equal(JSON.parse(payload.messages.at(-1).content).preferredReplyLanguage, "Urdu");
            await withTenant(request, permission, ({ tx }) => tx.delete(schema.whatsappCustomerPreferences)
              .where(eq(schema.whatsappCustomerPreferences.id, removedDuringGeneration.preference.id)));
            return Response.json({
              choices: [{ message: { content: JSON.stringify({ answer: "A synthetic answer.", handoff: false }) } }],
              usage: { prompt_tokens: 20, completion_tokens: 5 },
            });
          }) as typeof fetch,
        });
        assert.deepEqual(removedResult, { state: "handoff" });
        await withTenant(request, permission, async ({ tx }) => {
          const sourceId = removedDuringGeneration.inbound.id;
          const [attempt] = await tx.select().from(schema.whatsappAiAttempts).where(eq(schema.whatsappAiAttempts.sourceMessageId, sourceId));
          assert.equal(attempt.estimatedCost, 1);
          assert.equal((await tx.select().from(schema.whatsappOutbox)
            .where(eq(schema.whatsappOutbox.sourceMessageId, sourceId))).length, 0);
        });

        const queuedPreferenceEvent = { ...event, id: "wamid.preference-queued", sender: "1234567801" };
        await storeWhatsAppDelivery(client, [queuedPreferenceEvent], [route]);
        const queuedWithPreference = await withTenant(request, permission, async ({ tx, membershipId }) => {
          const [inbound] = await tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, queuedPreferenceEvent.id));
          const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, inbound.conversationId));
          const [preference] = await tx.insert(schema.whatsappCustomerPreferences).values({
            businessId: a, customerId: thread.customerId, channelId: thread.channelId, agentId: ownAgent,
            language: "ur", reviewedBy: membershipId, expiresAt: new Date(Date.now() + 60000),
          }).returning();
          return { inbound, preference };
        });
        const personalized = await prepareWhatsAppReply(client, route, queuedWithPreference.inbound.id, {
          key: "synthetic",
          send: (async () => Response.json({
            choices: [{ message: { content: JSON.stringify({ answer: "Personalized fixture response.", handoff: false }) } }],
            usage: { prompt_tokens: 20, completion_tokens: 5 },
          })) as typeof fetch,
        });
        assert.ok(personalized?.state === "queued");
        let dispatchCalls = 0;
        const resultAfterRemoval = await dispatchWhatsAppReply(client, route, personalized.messageId, {
          graphVersion: "v23.0",
          resolveCredential: async () => {
            await withTenant(request, permission, ({ tx }) => tx.delete(schema.whatsappCustomerPreferences)
              .where(eq(schema.whatsappCustomerPreferences.id, queuedWithPreference.preference.id)));
            return "synthetic-token";
          },
          send: async () => { dispatchCalls++; throw new Error("Unexpected provider contact"); },
        });
        assert.equal(resultAfterRemoval, "blocked");
        assert.equal(dispatchCalls, 0);
        await withTenant(request, permission, async ({ tx }) => {
          const [thread] = await tx.select().from(schema.conversations)
            .where(eq(schema.conversations.id, queuedWithPreference.inbound.conversationId));
          const [closedJob] = await tx.select().from(schema.whatsappOutbox)
            .where(eq(schema.whatsappOutbox.messageId, personalized.messageId));
          assert.equal(closedJob.preferenceId, null);
          assert.equal(closedJob.preferenceExpiresAt, null);
          assert.equal(thread.needsHuman, true);
        });

        for (const [index, interruption] of ["takeover", "new-message", "preference-disabled"].entries()) {
          const incoming = { ...event, id: `wamid.dispatch-${interruption}`, sender: `123456781${index}` };
          await storeWhatsAppDelivery(client, [incoming], [route]);
          const [source] = await withTenant(request, permission, ({ tx }) =>
            tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, incoming.id)));
          const prepared = await prepareWhatsAppReply(client, route, source.id, {
            key: "synthetic",
            send: (async () => Response.json({
              choices: [{ message: { content: JSON.stringify({ answer: "Prepared fixture answer.", handoff: false }) } }],
              usage: { prompt_tokens: 20, completion_tokens: 5 },
            })) as typeof fetch,
          });
          assert.ok(prepared?.state === "queued");
          let checked = false;
          let sends = 0;
          const outcome = await dispatchWhatsAppReply(client, route, prepared.messageId, {
            graphVersion: "v23.0",
            resolveCredential: async () => {
              if (checked) return "synthetic-token";
              checked = true;
              if (interruption === "takeover") {
                await withTenant(request, permission, ({ tx }) => tx.update(schema.conversations)
                  .set({ needsHuman: true, automationEpoch: 1 }).where(eq(schema.conversations.id, source.conversationId)));
              } else if (interruption === "new-message") {
                await storeWhatsAppDelivery(client, [{ ...incoming, id: "wamid.dispatch-newer",
                  occurredAt: new Date(incoming.occurredAt.getTime() + 1) }], [route]);
              } else {
                delete process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES;
              }
              return "synthetic-token";
            },
            send: async () => { sends++; throw new Error("Unexpected provider contact"); },
          }).finally(() => {
            process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES = controls.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES;
          });
          assert.equal(outcome, "blocked");
          assert.equal(sends, 0);
          if (interruption === "preference-disabled") {
            await withTenant(request, permission, async ({ tx }) => {
              const [thread] = await tx.select().from(schema.conversations)
                .where(eq(schema.conversations.id, source.conversationId));
              assert.equal(thread.needsHuman, true);
              const [job] = await tx.select().from(schema.whatsappOutbox)
                .where(eq(schema.whatsappOutbox.messageId, prepared.messageId));
              assert.equal(job.state, "blocked");
            });
          }
        }

        const invalidPolicy = { ...event, id: "wamid.invalid-managed-policy", sender: "1234567897" };
        await storeWhatsAppDelivery(client, [invalidPolicy], [route]);
        const [invalidSource] = await withTenant(request, permission, ({ tx }) =>
          tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, invalidPolicy.id)));
        const previousModel = process.env.AGENTFLOW_MANAGED_AI_MODEL;
        await client`insert into managed_workspace_provisions(request_id,business_id,owner_subject,admin_subject)
          values(${randomUUID()},${a},${subject},'synthetic-operator')`;
        try {
          process.env.AGENTFLOW_MANAGED_AI_MODEL = "qwen2.5:7b";
          let contacted = false;
          const result = await prepareWhatsAppReply(client, route, invalidSource.id, {
            key: "synthetic",
            send: async () => { contacted = true; throw new Error("Unexpected provider contact"); },
          });
          assert.deepEqual(result, { state: "handoff" });
          assert.equal(contacted, false);
          await withTenant(request, permission, async ({ tx }) => {
            const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, invalidSource.conversationId));
            assert.equal(thread.needsHuman, true);
            assert.equal((await tx.select().from(schema.whatsappAiAttempts)
              .where(eq(schema.whatsappAiAttempts.sourceMessageId, invalidSource.id))).length, 0);
          });
          process.env.AGENTFLOW_MANAGED_AI_MODEL = "gpt-4.1-mini";
          const missingKey = { ...event, id: "wamid.missing-key", sender: "1234567898" };
          await storeWhatsAppDelivery(client, [missingKey], [route]);
          const [missingKeySource] = await withTenant(request, permission, ({ tx }) =>
            tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, missingKey.id)));
          assert.deepEqual(await prepareWhatsAppReply(client, route, missingKeySource.id, {
            resolveKey: async () => undefined,
            send: async () => { contacted = true; throw new Error("Unexpected provider contact"); },
          }), { state: "handoff" });
          assert.equal(contacted, false);
          await withTenant(request, permission, async ({ tx }) => {
            const [thread] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, missingKeySource.conversationId));
            assert.equal(thread.needsHuman, true);
            assert.equal((await tx.select().from(schema.whatsappAiAttempts)
              .where(eq(schema.whatsappAiAttempts.sourceMessageId, missingKeySource.id))).length, 0);
          });
          process.env.AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR = "100";
          const malformed = { ...event, id: "wamid.malformed-usage", sender: "1234567830" };
          await storeWhatsAppDelivery(client, [malformed], [route]);
          const [malformedSource] = await withTenant(request, permission, ({ tx }) =>
            tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, malformed.id)));
          assert.deepEqual(await prepareWhatsAppReply(client, route, malformedSource.id, {
            key: "synthetic",
            send: async () => Response.json({
              choices: [{ message: { content: JSON.stringify({ answer: "Discard this reply.", handoff: false }) } }],
              usage: { prompt_tokens: 2_147_483_648, completion_tokens: 1 },
            }, { headers: { "x-request-id": "req_syntheticUsage" } }),
          }), { state: "handoff" });
          await withTenant(request, permission, async ({ tx }) => {
            const [attempt] = await tx.select().from(schema.whatsappAiAttempts)
              .where(eq(schema.whatsappAiAttempts.sourceMessageId, malformedSource.id));
            assert.equal(attempt.state, "uncertain");
            assert.equal(attempt.reservedCost, 18);
            assert.equal(attempt.estimatedCost, null);
            assert.equal(attempt.providerRequestId, "req_syntheticUsage");
            const queued = await tx.select().from(schema.whatsappOutbox)
              .where(eq(schema.whatsappOutbox.sourceMessageId, malformedSource.id));
            assert.deepEqual(queued, []);
          });
          const interrupted = { ...event, id: "wamid.finalization-timeout", sender: "1234567831" };
          await storeWhatsAppDelivery(client, [interrupted], [route]);
          const [interruptedSource] = await withTenant(request, permission, ({ tx }) =>
            tx.select().from(schema.messages).where(eq(schema.messages.externalMessageId, interrupted.id)));
          const finalizationLocked = Promise.withResolvers<void>();
          const releaseFinalization = Promise.withResolvers<void>();
          let finalizationLock: Promise<unknown> | undefined;
          let providerCalls = 0;
          const interruptedModel = {
            key: "synthetic",
            send: async () => {
              providerCalls++;
              finalizationLock = client.begin(async tx => {
                await tx`lock table public.whatsapp_ai_attempts in access exclusive mode`;
                finalizationLocked.resolve();
                await releaseFinalization.promise;
              });
              await Promise.race([finalizationLocked.promise, finalizationLock]);
              return Response.json({
                choices: [{ message: { content: JSON.stringify({ answer: "Interrupted reply", handoff: false }) } }],
                usage: { prompt_tokens: 20, completion_tokens: 5 },
              });
            },
          };
          try {
            await assert.rejects(prepareWhatsAppReply(client, route, interruptedSource.id, interruptedModel), { code: "55P03" });
          } finally {
            releaseFinalization.resolve();
            await finalizationLock;
          }
          await withTenant(request, permission, async ({ tx }) => {
            const [claim] = await tx.update(schema.whatsappAiAttempts).set({ leaseUntil: new Date(Date.now() - 1000) })
              .where(eq(schema.whatsappAiAttempts.sourceMessageId, interruptedSource.id)).returning();
            assert.equal(claim.state, "running");
            assert.equal(claim.reservedCost, 18);
          });
          assert.equal((await runWhatsAppCycle(client, [route], {})).recovered, 1);
          assert.equal(await prepareWhatsAppReply(client, route, interruptedSource.id, interruptedModel), undefined);
          assert.equal(providerCalls, 1);
          await withTenant(request, permission, async ({ tx }) => {
            const [attempt] = await tx.select().from(schema.whatsappAiAttempts)
              .where(eq(schema.whatsappAiAttempts.sourceMessageId, interruptedSource.id));
            const [thread] = await tx.select().from(schema.conversations)
              .where(eq(schema.conversations.id, interruptedSource.conversationId));
            assert.equal(attempt.state, "uncertain");
            assert.equal(attempt.reservedCost, 18);
            assert.equal(attempt.estimatedCost, null);
            assert.equal(thread.needsHuman, true);
            assert.deepEqual(await tx.select().from(schema.whatsappOutbox)
              .where(eq(schema.whatsappOutbox.sourceMessageId, interruptedSource.id)), []);
          });
          const pending = { ...event, id: "wamid.policy-before", sender: "1234567832" };
          await storeWhatsAppDelivery(client, [pending], [route]);
          const [originalThread] = await withTenant(request, permission, ({ tx }) =>
            tx.select({ id: schema.conversations.id, needsHuman: schema.conversations.needsHuman,
              epoch: schema.conversations.automationEpoch }).from(schema.conversations)
              .innerJoin(schema.messages, eq(schema.messages.conversationId, schema.conversations.id))
              .where(eq(schema.messages.externalMessageId, pending.id)));
          assert.equal(originalThread.needsHuman, false);
          const followUp = { ...pending, id: "wamid.policy-after" };
          delete process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES;
          try {
            await storeWhatsAppDelivery(client, [followUp, followUp, { ...pending, id: "wamid.policy-new", sender: "1234567833" }], [route]);
          } finally {
            process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES = controls.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES;
          }
          await withTenant(request, permission, async ({ tx }) => {
            const [existing] = await tx.select().from(schema.conversations).where(eq(schema.conversations.id, originalThread.id));
            assert.equal(existing.needsHuman, true);
            assert.equal(existing.automationEpoch, originalThread.epoch + 1);
            const [newThread] = await tx.select({ needsHuman: schema.conversations.needsHuman })
              .from(schema.conversations).innerJoin(schema.messages, eq(schema.messages.conversationId, schema.conversations.id))
              .where(eq(schema.messages.externalMessageId, "wamid.policy-new"));
            assert.equal(newThread.needsHuman, true);
          });
        } finally {
          if (previousModel === undefined) delete process.env.AGENTFLOW_MANAGED_AI_MODEL;
          else process.env.AGENTFLOW_MANAGED_AI_MODEL = previousModel;
          await client`delete from managed_workspace_provisions where business_id=${a}`;
        }
      } finally {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("managed service pause blocks queued work and credentials already being resolved", async () => {
      const actor = randomUUID();
      // Use the exact staff thread verified by the outbound dispatch test.
      const [bound] = await withTenant(request, permission, ({ tx }) =>
        tx.select({
          id: schema.channelConnections.id, externalAccountId: schema.channelConnections.externalAccountId,
          thread: schema.messages.conversationId,
        }).from(schema.channelConnections)
          .innerJoin(schema.messages, eq(schema.messages.channelId, schema.channelConnections.id))
          .where(eq(schema.messages.externalMessageId, "wamid.synthetic-outbound")));
      assert.ok(bound);
      const route = { businessId: a, accountId: "12345", phoneNumberId: bound.externalAccountId, agentId: ownAgent };
      const jobs = [randomUUID(), randomUUID()];
      await client`insert into "user"(id,name,email) values(${actor},'Synthetic operator',${actor + "@example.test"})`;
      try {
        await client`insert into platform_admins(user_id) values(${actor})`;
        await client`insert into managed_workspace_provisions(request_id,business_id,owner_subject,admin_subject)
          values(${randomUUID()},${a},${subject},${actor})`;
        assert.equal(await readWhatsAppOperations(client, user, [a, b]), null);
        assert.deepEqual(await readWhatsAppOperations(client, actor, []), []);
        assert.equal(await readUncertainWhatsAppAttempts(client, subject, a, false), null);
        const reportLocked = Promise.withResolvers<void>();
        const releaseReport = Promise.withResolvers<void>();
        const reportLock = client.begin(async tx => {
          await tx`lock table public.whatsapp_ai_attempts in access exclusive mode`;
          reportLocked.resolve();
          await releaseReport.promise;
        });
        try {
          await Promise.race([reportLocked.promise, reportLock]);
          assert.equal(await readUncertainWhatsAppAttempts(client, actor, a, false), undefined);
          assert.equal(await readUncertainWhatsAppAttempts(client, subject, a, false), null);
        } finally {
          releaseReport.resolve();
          await reportLock;
        }
        const costs = await readUncertainWhatsAppAttempts(client, actor, a, false);
        assert.equal(costs?.attempts.length, 4);
        assert.equal(costs?.attempts[0].occurred_at.slice(0, 10), "2025-01-02");
        assert.equal(costs?.attempts[0].reserved_micros, "18");
        assert.equal(costs?.attempts[0].provider_request_id, "req_synthetic502");
        assert.ok(costs);
        const cursor = parseWhatsAppCostCursor(`${costs.attempts[0].occurred_at}_${costs.attempts[0].reference}`);
        assert.ok(cursor);
        const nextCosts = await readUncertainWhatsAppAttempts(client, actor, a, false, cursor);
        assert.deepEqual(nextCosts?.attempts, costs.attempts.slice(1));
        assert.deepEqual(nextCosts?.summary, costs.summary);
        const reference = costs.attempts[0].reference;
        const matchedCosts = await readUncertainWhatsAppAttempts(client, actor, a, false, undefined, reference);
        assert.deepEqual(matchedCosts?.attempts, [costs.attempts[0]]);
        assert.deepEqual(matchedCosts?.summary, costs.summary);
        assert.equal(matchedCosts?.nextCursor, null);
        const providerMatch = await readUncertainWhatsAppAttempts(client, actor, a, false, undefined, "req_synthetic502");
        assert.deepEqual(providerMatch?.attempts, [costs.attempts[0]]);
        assert.deepEqual(providerMatch?.summary, costs.summary);
        assert.deepEqual((await readUncertainWhatsAppAttempts(client, actor, a, false, undefined, "req_synthetic50"))?.attempts, []);
        assert.deepEqual((await readUncertainWhatsAppAttempts(client, actor, a, false, undefined, randomUUID()))?.attempts, []);
        assert.equal(await readUncertainWhatsAppAttempts(client, subject, a, false, undefined, reference), null);
        assert.equal(costs.summary.uncertain_attempts, 4);
        assert.equal(parseWhatsAppCostCursor("invalid"), null);
        assert.equal(await readUncertainWhatsAppAttempts(client, actor, b, false), null);
        assert.equal((await readUncertainWhatsAppAttempts(client, actor, b, true))?.attempts.length, 0);
        const historyFixtures = await withTenant(request, permission, async ({ tx }) => {
          const fixtures = [
            { offset: -29, estimated: 6, reserved: 18, input: 20, output: 5 },
            { offset: -29, estimated: null, reserved: 18, input: null, output: null },
            { offset: -30, estimated: 9, reserved: 18, input: 25, output: 7 },
            { offset: 1, estimated: 12, reserved: 18, input: 30, output: 9 },
          ];
          return Promise.all(fixtures.map(async fixture => {
            const id = randomUUID();
            await tx.insert(schema.messages).values({
              id, businessId: a, channelId: bound.id, conversationId: bound.thread, direction: "inbound", body: "History fixture",
            });
            const [row] = await tx.execute<{ day: string }>(sql`
              insert into whatsapp_ai_attempts(business_id,source_message_id,agent_id,model,state,lease_until,
                created_at,estimated_cost_micros,reserved_cost_micros,input_tokens,output_tokens)
              values(${a},${id},${ownAgent},'gpt-4.1-mini',${fixture.estimated === null ? "uncertain" : "finished"},now(),
                (date_trunc('day', now() at time zone 'UTC') + ${fixture.offset}::int * interval '1 day') at time zone 'UTC',
                ${fixture.estimated},${fixture.reserved},${fixture.input},${fixture.output})
              returning to_char(created_at at time zone 'UTC','YYYY-MM-DD') as day`);
            return row.day;
          }));
        });
        const history = (await readUncertainWhatsAppAttempts(client, actor, a, false))?.dailyUsage;
        assert.deepEqual(history?.find(day => day.day === historyFixtures[0]), {
          day: historyFixtures[0], attempts: 2, estimated_micros: "6", held_micros: "18",
          input_tokens: "20", output_tokens: "5", unpriced_attempts: 0,
        });
        assert.equal(history?.some(day => historyFixtures.slice(2).includes(day.day)), false);
        assert.equal((await readUncertainWhatsAppAttempts(client, actor, b, true))?.dailyUsage.length, 0);
        const [baseline] = (await readWhatsAppOperations(client, actor, [a]))!;
        const uncertainCreatedAt = new Date("2020-01-01T00:00:00Z");
        const leaseExpiredAt = new Date("2020-02-01T00:00:00Z");
        await withTenant(request, permission, async ({ tx }) => {
          const [source] = await tx.insert(schema.messages).values({
            businessId: a, channelId: bound.id, conversationId: bound.thread, direction: "inbound", body: "Expired lease fixture",
          }).returning();
          await tx.insert(schema.whatsappAiAttempts).values({
            businessId: a, sourceMessageId: source.id, agentId: ownAgent, model: "gpt-4.1-mini",
            state: "running", leaseUntil: leaseExpiredAt,
          });
        });
        const uncertainMessage = randomUUID();
        await withTenant(request, permission, async ({ tx, membershipId }) => {
          for (const id of [...jobs, uncertainMessage]) {
            await tx.insert(schema.messages).values({ id, businessId: a, channelId: bound.id, conversationId: bound.thread,
              direction: "outbound", body: "Pause test", staffMembershipId: membershipId });
            await tx.insert(schema.whatsappOutbox).values({ businessId: a, messageId: id,
              ...(id === uncertainMessage ? { state: "uncertain", createdAt: uncertainCreatedAt } : {}) });
          }
        });
        assert.equal(await setManagedWhatsAppSuspension(client, subject, a, true), "denied");
        assert.equal(await setManagedWhatsAppSuspension(client, actor, b, true), "unavailable");
        const outboxLocked = Promise.withResolvers<void>();
        const releaseOutbox = Promise.withResolvers<void>();
        const outboxLock = client.begin(async tx => {
          await tx`lock table public.whatsapp_outbox in access exclusive mode`;
          outboxLocked.resolve();
          await releaseOutbox.promise;
        });
        try {
          await Promise.race([outboxLocked.promise, outboxLock]);
          assert.equal(await setManagedWhatsAppSuspension(client, actor, a, true), "busy");
          assert.equal(await readWhatsAppOperations(client, actor, [a]), undefined);
        } finally {
          releaseOutbox.resolve();
          await outboxLock;
        }
        const operations = (await readWhatsAppOperations(client, actor, [a, a, b]))!;
        assert.equal(operations.length, 2);
        const own = operations.find(row => row.workspace_id === a)!;
        const other = operations.find(row => row.workspace_id === b)!;
        assert.equal(own.managed, true);
        assert.equal(other.managed, false);
        assert.equal(own.whatsapp_suspended, false);
        assert.equal(own.queued, baseline.queued + 2);
        assert.equal(own.queued_behind_uncertain_delivery, baseline.queued_behind_uncertain_delivery + 2);
        assert.equal(other.queued_behind_uncertain_delivery, 0);
        assert.ok(Number.isFinite(own.oldest_queued_ms));
        assert.equal(other.queued, 0);
        assert.equal(own.uncertain_delivery, baseline.uncertain_delivery + 1);
        assert.equal(own.oldest_uncertain_created_ms, Math.min(
          baseline.oldest_uncertain_created_ms ?? Infinity, uncertainCreatedAt.getTime()));
        assert.equal(other.uncertain_delivery, 0);
        assert.equal(other.oldest_uncertain_created_ms, null);
        assert.equal(own.expired, baseline.expired + 1);
        assert.equal(own.oldest_expired_lease_ms, Math.min(baseline.oldest_expired_lease_ms ?? Infinity, leaseExpiredAt.getTime()));
        assert.equal(other.oldest_expired_lease_ms, null);
        assert.equal(own.recent_failed_deliveries, 1);
        assert.equal(other.recent_failed_deliveries, 0);
        // Clear the reporting fixture before testing suspension of a newly claimed reply.
        await withTenant(request, permission, ({ tx }) => tx.update(schema.whatsappOutbox)
          .set({ state: "accepted" }).where(eq(schema.whatsappOutbox.messageId, uncertainMessage)));
        const [reconciled] = (await readWhatsAppOperations(client, actor, [a]))!;
        assert.equal(reconciled.queued_behind_uncertain_delivery, baseline.queued_behind_uncertain_delivery);
        let calls = 0;
        const resolving = Promise.withResolvers<void>();
        const token = Promise.withResolvers<string>();
        const options = {
          graphVersion: "v23.0", resolveCredential: () => { resolving.resolve(); return token.promise; },
          send: (async () => { calls++; throw new Error("Unexpected provider contact"); }) as typeof fetch,
        };
        const dispatch = dispatchWhatsAppReply(client, route, jobs[0], options);
        try {
          await Promise.race([resolving.promise, dispatch.then(() => { throw new Error("Expected a claimed reply"); })]);
          const initialEpoch = await withTenant(request, permission, async ({ tx }) => {
            const [business] = await tx.select().from(schema.businesses).where(eq(schema.businesses.id, a));
            return business.whatsappServiceEpoch;
          });
          assert.equal(await setManagedWhatsAppSuspension(client, actor, a, true, initialEpoch), "suspended");
          const pausedPreflight = await checkWhatsAppWorkerRoutes(client, [route]);
          assert.equal(pausedPreflight.paused, 1);
          assert.equal(pausedPreflight.ready, 0);
          assert.equal(pausedPreflight.unmatched, 0);
          const runPreflight = () => spawnSync(process.execPath, ["scripts/whatsapp-worker.mts", "--check"], {
            env: {
              ...process.env,
              AGENTFLOW_WHATSAPP_ROUTES: JSON.stringify([route]),
              AGENTFLOW_WHATSAPP_WORKER_SEND: "false",
              AGENTFLOW_WHATSAPP_WORKER_GENERATE: "false",
            },
            encoding: "utf8",
            timeout: 15000,
          });
          const pausedCheck = runPreflight();
          assert.ifError(pausedCheck.error);
          assert.equal(pausedCheck.status, 1);
          assert.match(pausedCheck.stdout, /ready: 0/);
          assert.match(pausedCheck.stdout, /paused: 1/);
          assert.equal(await setManagedWhatsAppSuspension(client, actor, a, true), "unchanged");
          assert.equal(await setManagedWhatsAppSuspension(client, actor, a, false), "resumed");
          const resumedCheck = runPreflight();
          assert.ifError(resumedCheck.error);
          assert.equal(resumedCheck.status, 0);
          assert.match(resumedCheck.stdout, /ready: 1/);
          assert.equal(await setManagedWhatsAppSuspension(client, actor, a, true, initialEpoch), "service-stale");
        } finally {
          token.resolve("synthetic-token");
        }
        assert.equal(await dispatch, "blocked");
        assert.equal(await dispatchWhatsAppReply(client, route, jobs[1], options), undefined);
        assert.equal(calls, 0);
        await withTenant(request, permission, async ({ tx }) => {
          const pending = await tx.select().from(schema.whatsappOutbox).where(inArray(schema.whatsappOutbox.messageId, jobs));
          assert.ok(pending.length === 2 && pending.every(row => row.state === "blocked"));
        });
        const afterPause = (await readWhatsAppOperations(client, actor, [a, b]))!;
        assert.equal(afterPause.find(row => row.workspace_id === a)?.recent_blocked_replies,
          baseline.recent_blocked_replies + baseline.queued + 2);
        assert.equal(afterPause.find(row => row.workspace_id === b)?.recent_blocked_replies, 0);
        assert.equal(await readManagedWhatsAppAudit(client, subject, a), null);
        assert.equal(await readManagedWhatsAppAudit(client, actor, b), null);
        const audit = await readManagedWhatsAppAudit(client, actor, a);
        assert.deepEqual(audit?.events.map(event => event.action), ["resumed", "paused"]);
        assert.ok(audit?.events.every(event => event.operator === actor && event.occurred_at.endsWith("Z")));
        await client`insert into managed_workspace_service_events(business_id,actor_subject,suspended,created_at)
          select ${a},${actor},true,now() from generate_series(1,26)`;
        const auditPage = await readManagedWhatsAppAudit(client, actor, a);
        assert.equal(auditPage?.events.length, 25);
        const olderCursor = parseManagedWhatsAppAuditCursor(auditPage?.nextCursor ?? undefined);
        assert.ok(olderCursor);
        const older = await readManagedWhatsAppAudit(client, actor, a, olderCursor);
        assert.equal(older?.events.length, 3);
        assert.equal(older?.nextCursor, null);
        assert.equal(new Set([...auditPage!.events, ...older!.events].map(event => event.id)).size, 28);
        assert.equal(parseManagedWhatsAppAuditCursor("invalid"), null);
        const pauses = await readManagedWhatsAppAudit(client, actor, a, undefined, "paused");
        assert.ok(pauses?.events.every(event => event.action === "paused"));
        const pauseCursor = parseManagedWhatsAppAuditCursor(pauses?.nextCursor ?? undefined);
        assert.ok(pauseCursor);
        const olderPauses = await readManagedWhatsAppAudit(client, actor, a, pauseCursor, "paused");
        assert.deepEqual(olderPauses?.events.map(event => event.action), ["paused", "paused"]);
        const resumes = await readManagedWhatsAppAudit(client, actor, a, undefined, "resumed");
        assert.deepEqual(resumes?.events.map(event => event.action), ["resumed"]);
        assert.equal(resumes?.events[0].channel_id, null);
      } finally {
        await client`delete from managed_workspace_service_events where business_id=${a} and actor_subject=${actor}`;
        await client`delete from managed_workspace_provisions where business_id=${a} and admin_subject=${actor}`;
        await client`delete from "user" where id=${actor}`;
      }
    });

    await t.test("WhatsApp credentials bind ciphertext to its channel and revoke fallback", async () => {
      const first = randomUUID();
      const second = randomUUID();
      const ref = whatsappCredentialRef(a, first);
      const secondRef = whatsappCredentialRef(a, second);
      const config = {
        AGENTFLOW_AI_KEYRING: JSON.stringify({ test: randomBytes(32).toString("base64") }),
        AGENTFLOW_AI_ACTIVE_KEY: "test",
        AGENTFLOW_WHATSAPP_TOKEN_BINDINGS: JSON.stringify({ [ref]: "AGENTFLOW_WHATSAPP_TOKEN_FIXTURE" }),
        AGENTFLOW_WHATSAPP_TOKEN_FIXTURE: "synthetic-deployment-credential",
      };
      const previous = Object.entries(config).map(([key]) => [key, process.env[key]] as const);
      Object.assign(process.env, config);
      try {
        await withTenant(request, permission, async ({ tx }) => {
          for (const [id, credentialRef] of [[first, ref], [second, secondRef]]) {
            await tx.insert(schema.channelConnections).values({ id, businessId: a, provider: "whatsapp",
              externalAccountId: String(randomInt(100000000, 999999999)), credentialRef });
          }
        });
        assert.equal(await resolveWhatsAppCredential(client, ref), "synthetic-deployment-credential");
        process.env.AGENTFLOW_WHATSAPP_TOKEN_FIXTURE = "synthetic fixture with spaces";
        assert.equal(await resolveWhatsAppCredential(client, ref), undefined);
        process.env.AGENTFLOW_WHATSAPP_TOKEN_FIXTURE = "synthetic-deployment-credential";
        const envelope = sealCredential(ref, "synthetic-workspace-credential");
        await withTenant(request, permission, async ({ tx }) => {
          for (const channelId of [first, second]) {
            await tx.insert(schema.whatsappChannelCredentials).values({
              channelId, businessId: a, encryptedKey: envelope.encrypted, keyVersion: envelope.version,
            });
          }
        });
        assert.equal(await setPlatformOpenAIKey(client, subject, null), "denied");
        const platformLocked = Promise.withResolvers<void>();
        const releasePlatform = Promise.withResolvers<void>();
        const platformLock = client.begin(async tx => {
          await tx`lock table public.platform_ai_credentials, public.platform_admins in access exclusive mode`;
          platformLocked.resolve();
          await releasePlatform.promise;
        });
        try {
          await Promise.race([platformLocked.promise, platformLock]);
          assert.equal(await setPlatformOpenAIKey(client, subject, null), "busy");
          await assert.rejects(Promise.race([
            readPlatformOpenAIKey(client),
            new Promise(resolve => setTimeout(resolve, 8000).unref()),
          ]), { code: "55P03" });
        } finally {
          releasePlatform.resolve();
          await platformLock;
        }
        await readPlatformOpenAIKey(client);
        assert.equal(await setPlatformOpenAIKey(client, subject, null), "denied");
        const credentialLocked = Promise.withResolvers<void>();
        const releaseCredential = Promise.withResolvers<void>();
        const credentialLock = client.begin(async tx => {
          await tx`lock table public.whatsapp_channel_credentials in access exclusive mode`;
          credentialLocked.resolve();
          await releaseCredential.promise;
        });
        try {
          await Promise.race([credentialLocked.promise, credentialLock]);
          await assert.rejects(Promise.race([
            resolveWhatsAppCredential(client, ref),
            new Promise(resolve => setTimeout(resolve, 8000).unref()),
          ]), { code: "55P03" });
        } finally {
          releaseCredential.resolve();
          await credentialLock;
        }
        assert.equal(await resolveWhatsAppCredential(client, ref), "synthetic-workspace-credential");
        assert.equal(await resolveWhatsAppCredential(client, secondRef), undefined);
        assert.equal(await resolveWhatsAppCredential(client, whatsappCredentialRef(b, first)), undefined);
        await withTenant(request, permission, ({ tx }) =>
          tx.update(schema.whatsappChannelCredentials).set({ encryptedKey: null, keyVersion: null })
            .where(eq(schema.whatsappChannelCredentials.channelId, first)));
        assert.equal(await resolveWhatsAppCredential(client, ref), undefined);
      } finally {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("managed registration requires matching ownership evidence and is idempotent", async () => {
      const actor = randomUUID();
      const phoneNumberId = String(randomInt(100000000, 999999999));
      const route = { businessId: a, accountId: "12345", phoneNumberId, agentId: ownAgent };
      await client`insert into "user"(id,name,email) values(${actor},'Synthetic operator',${actor + "@example.test"})`;
      try {
        await client`insert into platform_admins(user_id) values(${actor})`;
        await client`insert into managed_workspace_provisions(request_id,business_id,owner_subject,admin_subject)
          values(${randomUUID()},${a},${subject},${actor})`;
        assert.equal(await registerManagedWhatsAppChannel(client, subject, a, [route]), "denied");
        assert.equal(await registerManagedWhatsAppChannel(client, actor, a, [route]), "route-required");
        await withTenant(request, permission, ({ tx }) => tx.update(schema.businesses)
          .set({ whatsappSetup: { accountId: route.accountId, phoneNumberId } }).where(eq(schema.businesses.id, a)));
        assert.equal(await registerManagedWhatsAppChannel(client, actor, a, [{ ...route, accountId: "54321" }]), "route-required");
        assert.equal(await registerManagedWhatsAppChannel(client, actor, a, [{ ...route, agentId: randomUUID() }]), "assistant-required");
        assert.equal(await registerManagedWhatsAppChannel(client, actor, a, [route],
          { ...route, phoneNumberId: "99999" }), "registration-stale");
        assert.equal(await registerManagedWhatsAppChannel(client, actor, a, [route],
          { ...route, agentId: randomUUID() }), "registration-stale");
        const registrationLocked = Promise.withResolvers<void>();
        const releaseRegistration = Promise.withResolvers<void>();
        const registrationLock = client.begin(async tx => {
          await tx`lock table public.managed_whatsapp_registration_events in access exclusive mode`;
          registrationLocked.resolve();
          await releaseRegistration.promise;
        });
        try {
          await Promise.race([registrationLocked.promise, registrationLock]);
          assert.equal(await registerManagedWhatsAppChannel(client, actor, a, [route]), "registration-busy");
          const channels = await withTenant(request, permission, ({ tx }) => tx.select()
            .from(schema.channelConnections).where(eq(schema.channelConnections.externalAccountId, phoneNumberId)));
          assert.deepEqual(channels, []);
        } finally {
          releaseRegistration.resolve();
          await registrationLock;
        }
        const results = await Promise.all([registerManagedWhatsAppChannel(client, actor, a, [route]),
          registerManagedWhatsAppChannel(client, actor, a, [route])]);
        assert.deepEqual(results.sort(), ["already-registered", "registered"]);
        const records = await client`select id,channel_id from managed_whatsapp_registration_events where business_id=${a} and actor_subject=${actor}`;
        assert.deepEqual((await readManagedWhatsAppAudit(client, actor, a))?.events.map(event => event.action), ["registered"]);
        assert.equal(records.length, 1);
        const registrations = await readManagedWhatsAppAudit(client, actor, a, undefined, "registered");
        assert.deepEqual(registrations?.events.map(event => event.action), ["registered"]);
        assert.equal(registrations?.events[0].channel_id, records[0].channel_id);
        assert.ok(records[0].channel_id);
        const channelAudit = await readManagedWhatsAppAudit(client, actor, a, undefined, undefined, records[0].channel_id);
        assert.deepEqual(channelAudit?.events.map(event => event.id), [records[0].id]);
        assert.deepEqual((await readManagedWhatsAppAudit(client, actor, a, undefined, undefined, randomUUID()))?.events, []);
        await withTenant(request, permission, async ({ tx }) => {
          const [channel] = await tx.select().from(schema.channelConnections)
            .where(eq(schema.channelConnections.externalAccountId, phoneNumberId));
          assert.equal(channel.credentialRef, null);
          const assignments = await tx.select().from(schema.agentChannels).where(eq(schema.agentChannels.channelId, channel.id));
          assert.deepEqual(assignments.map(row => row.agentId), [ownAgent]);
        });
      } finally {
        await client`delete from managed_whatsapp_registration_events where business_id=${a} and actor_subject=${actor}`;
        await client`delete from managed_workspace_provisions where business_id=${a} and admin_subject=${actor}`;
        await client`delete from "user" where id=${actor}`;
      }
    });

    await t.test("timezone validation rejects abbreviations", async () => {
      await assert.rejects(withTenant(request, permission, async ({ tx }) => {
        await tx.insert(schema.locations).values({ businessId: a, name: "Test location", timezone: "PST" });
      }), postgresError("23514"));
    });
  } finally {
    try {
      if (seeded) await client.begin(async (tx) => {
        for (const business of businesses) {
          await tx`SELECT set_config('agentflow.business_id', ${business}, true)`;
          await tx`DELETE FROM audit_events WHERE business_id = ${business}`;
          await tx`DELETE FROM whatsapp_inbound_events WHERE business_id = ${business}`;
          await tx`DELETE FROM assistant_learning_signals WHERE business_id = ${business}`;
          await tx`DELETE FROM whatsapp_ai_attempts WHERE business_id = ${business}`;
          await tx`DELETE FROM whatsapp_outbox WHERE business_id = ${business}`;
          await tx`DELETE FROM message_delivery_events WHERE business_id = ${business}`;
          await tx`DELETE FROM conversation_assignments WHERE business_id = ${business}`;
          await tx`DELETE FROM messages WHERE business_id = ${business}`;
          await tx`DELETE FROM conversations WHERE business_id = ${business}`;
          await tx`DELETE FROM customer_identities WHERE business_id = ${business}`;
          await tx`DELETE FROM whatsapp_customer_preferences WHERE business_id = ${business}`;
          await tx`DELETE FROM agent_channels WHERE business_id = ${business}`;
          await tx`DELETE FROM agent_configurations WHERE business_id = ${business}`;
          await tx`DELETE FROM whatsapp_channel_credentials WHERE business_id = ${business}`;
          await tx`DELETE FROM channel_connections WHERE business_id = ${business}`;
          await tx`DELETE FROM knowledge_documents WHERE id = ${otherCatalogue} AND business_id = ${business}`;
          await tx`DELETE FROM agents WHERE id = ${ownAgent} AND business_id = ${business}`;
          await tx`DELETE FROM role_permissions WHERE business_id = ${business}`;
          await tx`DELETE FROM business_memberships WHERE business_id = ${business}`;
          await tx`DELETE FROM customers WHERE business_id = ${business}`;
          await tx`DELETE FROM roles WHERE business_id = ${business}`;
          await tx`DELETE FROM businesses WHERE id = ${business}`;
        }
        await tx`SELECT set_config('agentflow.identity_issuer', ${issuer}, true),
          set_config('agentflow.identity_subject', ${subject}, true)`;
        await tx`DELETE FROM users WHERE id = ${user}`;
        await tx`DELETE FROM permissions WHERE key = ${permission}`;
      });
    } finally {
      await client.end();
    }
  }
});
