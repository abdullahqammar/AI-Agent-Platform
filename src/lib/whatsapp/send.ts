import { z } from "zod";
import { readBoundedBody } from "../bounded-body.ts";

const maxConfirmationBytes = 64 * 1024;
const confirmation = z.object({ messages: z.tuple([z.object({ id: z.string().min(1).max(255) })]) });

export type WhatsAppSendResult =
  | { state: "accepted"; providerMessageId: string }
  | { state: "blocked" | "uncertain" };

export async function sendWhatsAppText(
  input: { phoneNumberId: string; recipient: string; body: string; messageId?: string; token: string; graphVersion: string },
  send: typeof fetch = fetch,
): Promise<WhatsAppSendResult> {
  if (!/^v\d{1,3}\.\d{1,2}$/.test(input.graphVersion) || !/^\d{5,32}$/.test(input.phoneNumberId) ||
      !/^\d{5,20}$/.test(input.recipient) || !input.token || !input.body || input.body.length > 3000) return { state: "blocked" };
  try {
    const signal = AbortSignal.timeout(10000);
    const response = await send(`https://graph.facebook.com/${input.graphVersion}/${input.phoneNumberId}/messages`, {
      method: "POST",
      redirect: "error",
      signal,
      headers: { Authorization: `Bearer ${input.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual", to: input.recipient,
        type: "text", text: { body: input.body }, biz_opaque_callback_data: input.messageId,
      }),
    });
    if (!response.ok) {
      // Delivery classification only needs the status. Release the unused response stream.
      void response.body?.cancel().catch(() => undefined);
      return { state: [400, 401, 403, 404, 429].includes(response.status) ? "blocked" : "uncertain" };
    }
    const body = await readBoundedBody(response, maxConfirmationBytes, signal);
    if (!body) return { state: "uncertain" };
    const receipt = confirmation.safeParse(JSON.parse(new TextDecoder().decode(body)));
    return receipt.success ? { state: "accepted", providerMessageId: receipt.data.messages[0].id } : { state: "uncertain" };
  } catch {
    return { state: "uncertain" };
  }
}
