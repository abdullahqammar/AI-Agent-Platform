import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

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
console.log("WhatsApp webhook HTTP smoke checks passed.");
