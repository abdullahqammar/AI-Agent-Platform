import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createConnection } from "../src/db/connection.ts";

const url = new URL("http://localhost:3000/api/webhooks/whatsapp");
const verifyToken = "synthetic-webhook-verify-token";
const signingSecret = "synthetic-webhook-signing-secret";
const challengeUrl = new URL(url);
challengeUrl.search = new URLSearchParams({
  "hub.mode": "subscribe", "hub.verify_token": verifyToken, "hub.challenge": "012345",
}).toString();

async function expectResponse(response: Response, status: number, body = "") {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), body);
}

function sign(body: string) {
  return "sha256=" + createHmac("sha256", signingSecret).update(body).digest("hex");
}

async function post(body: string, signature?: string) {
  return fetch(url, {
    method: "POST", body,
    headers: signature ? { "x-hub-signature-256": signature } : {},
    signal: AbortSignal.timeout(8000),
  });
}

await expectResponse(await fetch(challengeUrl, { signal: AbortSignal.timeout(8000) }), 200, "012345");
challengeUrl.searchParams.set("hub.verify_token", "invalid");
await expectResponse(await fetch(challengeUrl, { signal: AbortSignal.timeout(8000) }), 403);

const emptyDelivery = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
await expectResponse(await post(emptyDelivery), 401);
await expectResponse(await post(emptyDelivery + " ", sign(emptyDelivery)), 401);
await expectResponse(await post(emptyDelivery, sign(emptyDelivery)), 200);
await expectResponse(await post("{", sign("{")), 400);

const oversizedBody = "x".repeat(1024 * 1024 + 1);
await expectResponse(await post(oversizedBody, sign(oversizedBody)), 413);
const businessId = "ad309f57-d8b2-4084-acc6-04212e6b6192";
const accountId = "123450987";
const phoneNumberId = "987650123";
const messageId = "wamid.smoke-" + randomUUID();
const payload = (id: string) => JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{ id: accountId, changes: [{ field: "messages", value: {
    metadata: { phone_number_id: id },
    messages: [{ type: "text", id: messageId, from: "15550001234",
      timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "Synthetic test message" } }],
  } }] }],
});

process.loadEnvFile(".env.local");
const db = createConnection();
let seeded = false;
try {
  await db.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    await tx`insert into businesses(id,name,timezone) values(${businessId},'Webhook smoke fixture','UTC')`;
    await tx`insert into channel_connections(business_id,provider,external_account_id)
      values(${businessId},'whatsapp',${phoneNumberId})`;
  });
  seeded = true;
  const unknown = payload("999990123");
  await expectResponse(await post(unknown, sign(unknown)), 503);
  const delivery = payload(phoneNumberId);
  const signature = sign(delivery);
  await db.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const channels = await tx`select id from channel_connections
      where business_id=${businessId} and external_account_id=${phoneNumberId} for update`;
    assert.equal(channels.length, 1);
    await expectResponse(await post(delivery, signature), 503);
    const rows = await tx`select id from whatsapp_inbound_events where provider_message_id=${messageId}`;
    assert.equal(rows.length, 0);
  });
  const results = await Promise.all([post(delivery, signature), post(delivery, signature)]);
  for (const response of results) await expectResponse(response, 200);

  await db.begin(async tx => {
    const rows = () => tx`select body from whatsapp_inbound_events where provider_message_id=${messageId}`;
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    assert.deepEqual(Array.from(await rows()), [{ body: "Synthetic test message" }]);
    await tx`select set_config('agentflow.business_id', ${randomUUID()}, true)`;
    assert.equal((await rows()).length, 0);
  });
  console.log("WhatsApp webhook HTTP smoke checks passed.");
} finally {
  try {
    if (seeded) await db.begin(async tx => {
      await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
      await tx`delete from whatsapp_inbound_events where business_id=${businessId}`;
      await tx`delete from channel_connections where business_id=${businessId}`;
      await tx`delete from businesses where id=${businessId}`;
    });
  } finally {
    await db.end();
  }
}
