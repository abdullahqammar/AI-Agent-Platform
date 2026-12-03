export async function readBoundedBody(
  source: Request | Response,
  limit: number,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
  signal.throwIfAborted();
  if (Number(source.headers.get("content-length")) > limit) {
    void source.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = source.body?.getReader();
  if (!reader) return new Uint8Array();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        cancel();
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
