import { getConnection } from "@/db/connection";
import { storeWhatsAppDelivery } from "@/db/whatsapp-inbound";
import { configuredRoutes, decodeDelivery } from "@/lib/whatsapp/delivery";
import { readWhatsappWebhookBody, whatsappChallenge, whatsappSignatureValid } from "@/lib/whatsapp/webhook";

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
  const body = await readWhatsappWebhookBody(request);
  if (body === null) return new Response(null, { status: 413, headers });
  if (!whatsappSignatureValid(body, request.headers.get("x-hub-signature-256"), secret)) {
    return new Response(null, { status: 401, headers });
  }
  const events = decodeDelivery(body);
  if (!events) return new Response(null, { status: 400, headers });
  if (events.length === 0) return new Response(null, { status: 200, headers });
  try {
    await storeWhatsAppDelivery(getConnection(), events, configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES));
    return new Response(null, { status: 200, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
