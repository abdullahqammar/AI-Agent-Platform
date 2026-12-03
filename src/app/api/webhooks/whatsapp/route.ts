import { getConnection } from "@/db/connection";
import { storeWhatsAppWebhook } from "@/db/whatsapp-webhook";
import { decodeWhatsAppWebhook, readWhatsAppRouteConfiguration } from "@/lib/whatsapp/delivery";
import { hasWhatsAppSignature, readWhatsappWebhookBody, whatsappChallenge, whatsappSignatureValid } from "@/lib/whatsapp/webhook";

const headers = { "Cache-Control": "no-store" };

export function GET(request: Request) {
  const challenge = whatsappChallenge(new URL(request.url).searchParams, process.env.AGENTFLOW_WHATSAPP_VERIFY_TOKEN);
  return challenge === null
    ? new Response(null, { status: 403, headers })
    : new Response(challenge, { headers });
}

export async function POST(request: Request) {
  const secret = process.env.AGENTFLOW_WHATSAPP_APP_SECRET;
  if (!secret) return new Response(null, { status: 503, headers });
  const signature = request.headers.get("x-hub-signature-256");
  if (!hasWhatsAppSignature(signature)) return new Response(null, { status: 401, headers });
  let body: Uint8Array | null;
  try {
    body = await readWhatsappWebhookBody(request, undefined, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]));
  } catch {
    return new Response(null, { status: 400, headers });
  }
  if (body === null) return new Response(null, { status: 413, headers });
  if (!whatsappSignatureValid(body, signature, secret)) {
    return new Response(null, { status: 401, headers });
  }
  const delivery = decodeWhatsAppWebhook(body);
  if (!delivery) return new Response(null, { status: 400, headers });
  const { events, receipts } = delivery;
  if (events.length === 0 && receipts.length === 0) return new Response(null, { status: 200, headers });
  const routes = readWhatsAppRouteConfiguration(process.env.AGENTFLOW_WHATSAPP_ROUTES);
  if (!routes?.length) return new Response(null, { status: 503, headers });
  try {
    await storeWhatsAppWebhook(getConnection(), delivery, routes);
    return new Response(null, { status: 200, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
