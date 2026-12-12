// Same byte budget at the Next proxy and on direct Convex requests. Reject a lying or absent
// Content-Length on actual bytes, before decoding UTF-8 or materializing the JSON tree.
export const REQUEST_BYTES = 64 * 1024;
export const REGISTER_BYTES = 4096;
export const TOKEN_BYTES = 16 * 1024;
export const RESULT_BYTES = 768 * 1024;
export const BATCH_LIMIT = 10;
export const CALLS_PER_MINUTE = 120;

export async function requestBytes(req: Request, limit: number) {
  if (Number(req.headers.get("content-length")) > limit) return null;
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes.buffer;
}
