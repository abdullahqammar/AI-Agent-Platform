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
const recipient = "15550001234";
const outboundId = randomUUID();
const providerId = "wamid.smoke-outbound-" + randomUUID();
const payload = (id: string) => JSON.stringify({
  object: "whatsapp_business_account",
  entry: [{ id: accountId, changes: [{ field: "messages", value: {
    metadata: { phone_number_id: id },
    messages: [{ type: "text", id: messageId, from: recipient,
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
    const [channel] = await tx`insert into channel_connections(business_id,provider,external_account_id)
      values(${businessId},'whatsapp',${phoneNumberId}) returning id`;
    const [customer] = await tx`insert into customers(business_id) values(${businessId}) returning id`;
    await tx`insert into customer_identities(business_id,channel_id,customer_id,external_customer_id)
      values(${businessId},${channel.id},${customer.id},${recipient})`;
    const [thread] = await tx`insert into conversations(business_id,channel_id,customer_id)
      values(${businessId},${channel.id},${customer.id}) returning id`;
    await tx`insert into messages(id,business_id,channel_id,conversation_id,direction,body)
      values(${outboundId},${businessId},${channel.id},${thread.id},'outbound','Synthetic reply')`;
    await tx`insert into whatsapp_outbox(business_id,message_id,state)
      values(${businessId},${outboundId},'uncertain')`;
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
  const mixedMessageId = "wamid.smoke-mixed-" + randomUUID();
  const receipt = (recipientId: string, includeInbound = false) => JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: accountId, changes: [{ field: "messages", value: {
      metadata: { phone_number_id: phoneNumberId },
      ...(includeInbound ? { messages: [{ type: "text", id: mixedMessageId, from: recipient,
        timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "Synthetic mixed delivery" } }] } : {}),
      statuses: [{ id: providerId, recipient_id: recipientId, status: "delivered",
        timestamp: String(Math.floor(Date.now() / 1000)), biz_opaque_callback_data: outboundId }],
    } }] }],
  });
  const wrongRecipient = receipt("15550001235");
  await expectResponse(await post(wrongRecipient, sign(wrongRecipient)), 200);
  await db.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const [outbox] = await tx`select state from whatsapp_outbox where message_id=${outboundId}`;
    assert.equal(outbox.state, "uncertain");
  });

  const validReceipt = receipt(recipient, true);
  const receiptSignature = sign(validReceipt);
  await db.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const jobs = await tx`select message_id from whatsapp_outbox where message_id=${outboundId} for update`;
    assert.equal(jobs.length, 1);
    await expectResponse(await post(validReceipt, receiptSignature), 503);
    const inbound = await tx`select id from whatsapp_inbound_events where provider_message_id=${mixedMessageId}`;
    assert.equal(inbound.length, 0);
  });
  const receipts = await Promise.all([post(validReceipt, receiptSignature), post(validReceipt, receiptSignature)]);
  for (const response of receipts) await expectResponse(response, 200);
  await db.begin(async tx => {
    await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
    const [outbox] = await tx`select o.state,m.external_message_id from whatsapp_outbox o
      join messages m on m.business_id=o.business_id and m.id=o.message_id where o.message_id=${outboundId}`;
    assert.deepEqual(outbox, { state: "accepted", external_message_id: providerId });
    const events = await tx`select status from message_delivery_events where message_id=${outboundId}`;
    assert.deepEqual(Array.from(events), [{ status: "delivered" }]);
    const inbound = await tx`select body from whatsapp_inbound_events where provider_message_id=${mixedMessageId}`;
    assert.deepEqual(Array.from(inbound), [{ body: "Synthetic mixed delivery" }]);
  });
  console.log("WhatsApp webhook HTTP smoke checks passed.");
} finally {
  try {
    if (seeded) await db.begin(async tx => {
      await tx`select set_config('agentflow.business_id', ${businessId}, true)`;
      await tx`delete from whatsapp_inbound_events where business_id=${businessId}`;
      await tx`delete from message_delivery_events where business_id=${businessId}`;
      await tx`delete from whatsapp_outbox where business_id=${businessId}`;
      await tx`delete from messages where business_id=${businessId}`;
      await tx`delete from conversations where business_id=${businessId}`;
      await tx`delete from customer_identities where business_id=${businessId}`;
      await tx`delete from customers where business_id=${businessId}`;
      await tx`delete from channel_connections where business_id=${businessId}`;
      await tx`delete from businesses where id=${businessId}`;
    });
  } finally {
    await db.end();
  }
}
