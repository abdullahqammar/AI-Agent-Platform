import { getConnection } from "@/db/connection";

export async function GET(_request: Request, context: RouteContext<"/identity-images/[digest]">) {
  const { digest } = await context.params;
  if (!/^[a-f0-9]{64}$/.test(digest)) return new Response(null, { status: 404 });
  const [row] = await getConnection()`select png from site_identity_images where digest=${digest}`;
  if (!row) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(Buffer.from(row.png, "base64")), { headers: {
    "Content-Type": "image/png",
    "Cache-Control": "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  } });
}
