import assert from "node:assert/strict";
import { test } from "node:test";
import { sendWhatsAppText } from "../src/lib/whatsapp/send.ts";

test("WhatsApp releases unused error bodies and preserves delivery classifications", async () => {
  for (const [status, state] of [[429, "blocked"], [503, "uncertain"]] as const) {
    let cancellations = 0;
    const body = new ReadableStream<Uint8Array>({
      cancel() { cancellations++; },
    });
    const result = await sendWhatsAppText({
      graphVersion: "v23.0", phoneNumberId: "12345", recipient: "1234567890",
      token: "synthetic", body: "Synthetic reply",
    }, async () => new Response(body, { status }));
    assert.deepEqual(result, { state });
    assert.equal(cancellations, 1);
  }
});

test("WhatsApp accepts a valid confirmation and holds oversized confirmations as uncertain", async () => {
  const input = {
    graphVersion: "v23.0", phoneNumberId: "12345", recipient: "1234567890",
    token: "synthetic", body: "Synthetic reply",
  };
  assert.deepEqual(
    await sendWhatsAppText(input, async () => Response.json({ messages: [{ id: "wamid.synthetic" }] })),
    { state: "accepted", providerMessageId: "wamid.synthetic" },
  );
  let cancelled = false;
  const oversizedBody = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(64 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  assert.deepEqual(await sendWhatsAppText(input, async () => new Response(oversizedBody)), { state: "uncertain" });
  assert.equal(cancelled, true);
});
