import { configuredRoutes, decodeWhatsAppWebhook, readDeploymentWhatsAppRoutes, readWhatsAppRouteConfiguration } from "../src/lib/whatsapp/delivery.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { hasWhatsAppSignature, readWhatsappWebhookBody, whatsappChallenge, whatsappSignatureValid } from "../src/lib/whatsapp/webhook.ts";

test("subscription handshake returns the exact challenge only for matching configuration", () => {
  const query = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.verify_token": "synthetic-token",
    "hub.challenge": "012345",
  });
  assert.equal(whatsappChallenge(query, "synthetic-token"), "012345");
  assert.equal(whatsappChallenge(query, "invalid"), null);
  assert.equal(whatsappChallenge(query, undefined), null);
  query.set("hub.mode", "other");
  assert.equal(whatsappChallenge(query, "synthetic-token"), null);
});

test("delivery signatures authenticate the exact raw bytes", () => {
  const secret = "synthetic-app-secret";
  const payload = Buffer.from('{ "object": "whatsapp_business_account" }');
  const signature = "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
  assert.equal(hasWhatsAppSignature(signature), true);
  assert.equal(hasWhatsAppSignature(null), false);
  assert.equal(hasWhatsAppSignature("sha256=xyz"), false);
  assert.equal(whatsappSignatureValid(payload, signature, secret), true);
  assert.equal(whatsappSignatureValid(Buffer.from(payload.toString().trim().replaceAll(" ", "")), signature, secret), false);
  assert.equal(whatsappSignatureValid(payload, "sha256=xyz", secret), false);
  assert.equal(whatsappSignatureValid(payload, signature, undefined), false);
});

test("delivery bodies enforce byte limits with or without a content-length header", async () => {
  const url = "https://example.test/api/webhooks/whatsapp";
  assert.deepEqual(await readWhatsappWebhookBody(new Request(url, { method: "POST", body: "abc" }), 3), Buffer.from("abc"));
  assert.equal(await readWhatsappWebhookBody(new Request(url, { method: "POST", body: "éé" }), 3), null);
  assert.equal(await readWhatsappWebhookBody(new Request(url, { method: "POST", headers: { "content-length": "4" }, body: "abc" }), 3), null);
});


test("aborting a stalled webhook body cancels its reader", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const options: RequestInit & { duplex: "half" } = {
    method: "POST",
    duplex: "half",
    body: new ReadableStream({ cancel: () => { cancelled = true; } }),
  };
  const request = new Request("https://example.test/api/webhooks/whatsapp", options);
  const pending = readWhatsappWebhookBody(request, undefined, controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled, true);
  assert.equal(request.body?.locked, false);
});

test("delivery decoding keeps text messages and rejects malformed payloads", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{ id: "12345", changes: [{ field: "messages", value: {
      metadata: { phone_number_id: "98765" },
      messages: [{ type: "image" }, { type: "text", id: "wamid.test", from: "1234567890",
        timestamp: "1700000000", text: { body: "Hello" } }],
    } }] }],
  };
  assert.deepEqual(decodeWhatsAppWebhook(Buffer.from(JSON.stringify(payload)))?.events, [{
    accountId: "12345", phoneNumberId: "98765", id: "wamid.test", sender: "1234567890",
    body: "Hello", occurredAt: new Date(1700000000000),
  }]);
  assert.equal(decodeWhatsAppWebhook(Buffer.from("{}")), null);
  assert.deepEqual(decodeWhatsAppWebhook(Buffer.from(JSON.stringify({ ...payload, entry: [] })))?.events, []);
  const route = { accountId: "12345", phoneNumberId: "98765", businessId: "73179cd5-eaf8-4cea-8f22-5cfa1742d201" };
  assert.deepEqual(configuredRoutes(JSON.stringify([route])), [route]);
  assert.deepEqual(configuredRoutes(JSON.stringify([route, route])), []);
  assert.equal(readWhatsAppRouteConfiguration(JSON.stringify([route, route])), null);
  assert.equal(readWhatsAppRouteConfiguration("{"), null);
  assert.deepEqual(readWhatsAppRouteConfiguration(undefined), []);
  assert.deepEqual(readWhatsAppRouteConfiguration("[]"), []);
});


test("receipt decoding supports optional opaque correlation without requiring it", () => {
  const status = { id: "wamid.outbound", status: "read", recipient_id: "1234567890", timestamp: "1700000000" };
  const wrapped = (value: unknown) => Buffer.from(JSON.stringify({
    object: "whatsapp_business_account", entry: [{ id: "12345", changes: [{ field: "messages",
      value: { metadata: { phone_number_id: "98765" }, statuses: [value] } }] }],
  }));
  assert.equal(decodeWhatsAppWebhook(wrapped(status))?.receipts[0].messageId, undefined);
  assert.equal(decodeWhatsAppWebhook(wrapped(status))?.receipts[0].state, "read");
  const messageId = "73179cd5-eaf8-4ce0-8f22-5cfa1742d201";
  assert.equal(decodeWhatsAppWebhook(wrapped({ ...status, biz_opaque_callback_data: messageId }))?.receipts[0].messageId, messageId);
  assert.deepEqual(decodeWhatsAppWebhook(wrapped({ ...status, status: "future-status" }))?.receipts, []);
});

test("a mixed webhook returns messages and receipts together and rejects invalid route metadata", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{ id: "12345", changes: [{ field: "messages", value: {
      metadata: { phone_number_id: "98765" },
      messages: [{ type: "text", id: "wamid.inbound", from: "1234567890", timestamp: "1700000000", text: { body: "Hello" } }],
      statuses: [{ id: "wamid.outbound", status: "delivered", recipient_id: "1234567890", timestamp: "1700000000" }],
    } }] }],
  };
  const decoded = decodeWhatsAppWebhook(Buffer.from(JSON.stringify(payload)));
  assert.equal(decoded?.events[0].id, "wamid.inbound");
  assert.equal(decoded?.receipts[0].providerMessageId, "wamid.outbound");
  payload.entry[0].changes[0].value.metadata.phone_number_id = "invalid";
  assert.equal(decodeWhatsAppWebhook(Buffer.from(JSON.stringify(payload))), null);
});

test("webhook routing reuses only the current validated configuration", () => {
  const old = process.env.AGENTFLOW_WHATSAPP_ROUTES;
  try {
    process.env.AGENTFLOW_WHATSAPP_ROUTES = JSON.stringify([{
      businessId: "73179cd5-eaf8-4cea-8f22-5cfa1742d201", accountId: "12345", phoneNumberId: "98765",
    }]);
    const active = readDeploymentWhatsAppRoutes();
    assert.equal(active?.[0].phoneNumberId, "98765");
    assert.equal(readDeploymentWhatsAppRoutes(), active);
    assert.ok(Object.isFrozen(active?.[0]));
    process.env.AGENTFLOW_WHATSAPP_ROUTES = "{";
    assert.equal(readDeploymentWhatsAppRoutes(), null);
    delete process.env.AGENTFLOW_WHATSAPP_ROUTES;
    assert.deepEqual(readDeploymentWhatsAppRoutes(), []);
  } finally {
    if (old === undefined) delete process.env.AGENTFLOW_WHATSAPP_ROUTES;
    else process.env.AGENTFLOW_WHATSAPP_ROUTES = old;
  }
});
