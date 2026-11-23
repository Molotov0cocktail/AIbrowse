/** Reads only successful, bounded UTF-8 JSON replies. */
export async function readJsonResponse(response: Response): Promise<unknown> {
  const maxBytes = 1024 * 1024;
  if (
    !response.ok ||
    !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
    Number(response.headers.get('content-length')) > maxBytes ||
    !response.body
  ) {
    await response.body?.cancel();
    return null;
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reader = response.body.getReader();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return JSON.parse(text + decoder.decode()) as unknown;
      bytes += next.value.byteLength;
      if (bytes > maxBytes) return null;
      text += decoder.decode(next.value, { stream: true });
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
