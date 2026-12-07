/**
 * Ciało żądania z twardym limitem bajtów. Nagłówek `Content-Length` służy tylko
 * do wczesnej odmowy: liczy się suma bajtów odczytanych ze strumienia, bo
 * nagłówek może kłamać albo go nie być (np. transfer chunked). Po przekroczeniu
 * limitu strumień jest anulowany, a reszta ciała nie trafia do pamięci.
 */

/** Bajty ciała, najwyżej `maxBytes`; dłuższe ciało → `null`. */
export async function readBodyBytesWithLimit(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
