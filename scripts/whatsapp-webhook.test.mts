import { configuredRoutes, decodeDelivery, decodeReceipts } from "../src/lib/whatsapp/delivery.ts";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { readWhatsappWebhookBody, whatsappChallenge, whatsappSignatureValid } from "../src/lib/whatsapp/webhook.ts";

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


test("delivery decoding keeps text messages and rejects malformed payloads", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{ id: "12345", changes: [{ field: "messages", value: {
      metadata: { phone_number_id: "98765" },
      messages: [{ type: "image" }, { type: "text", id: "wamid.test", from: "1234567890",
        timestamp: "1700000000", text: { body: "Hello" } }],
    } }] }],
  };
  assert.deepEqual(decodeDelivery(Buffer.from(JSON.stringify(payload))), [{
    accountId: "12345", phoneNumberId: "98765", id: "wamid.test", sender: "1234567890",
    body: "Hello", occurredAt: new Date(1700000000000),
  }]);
  assert.equal(decodeDelivery(Buffer.from("{}")), null);
  assert.deepEqual(decodeDelivery(Buffer.from(JSON.stringify({ ...payload, entry: [] }))), []);
  const route = { accountId: "12345", phoneNumberId: "98765", businessId: "73179cd5-eaf8-4cea-8f22-5cfa1742d201" };
  assert.deepEqual(configuredRoutes(JSON.stringify([route])), [route]);
  assert.deepEqual(configuredRoutes(JSON.stringify([route, route])), []);
});


test("receipt decoding supports optional opaque correlation without requiring it", () => {
  const status = { id: "wamid.outbound", status: "read", recipient_id: "1234567890", timestamp: "1700000000" };
  const wrapped = (value: unknown) => Buffer.from(JSON.stringify({
    object: "whatsapp_business_account", entry: [{ id: "12345", changes: [{ field: "messages",
      value: { metadata: { phone_number_id: "98765" }, statuses: [value] } }] }],
  }));
  assert.equal(decodeReceipts(wrapped(status))?.[0].messageId, undefined);
  assert.equal(decodeReceipts(wrapped(status))?.[0].state, "read");
  const messageId = "73179cd5-eaf8-4ce0-8f22-5cfa1742d201";
  assert.equal(decodeReceipts(wrapped({ ...status, biz_opaque_callback_data: messageId }))?.[0].messageId, messageId);
  assert.deepEqual(decodeReceipts(wrapped({ ...status, status: "future-status" })), []);
});
