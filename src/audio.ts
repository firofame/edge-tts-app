// Browser-side helpers for fetching and joining audio parts. Kept apart from App.tsx so they can be tested.

export const CONCURRENCY = 3;

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export async function post(path: string, body: object, fetcher: typeof fetch = fetch): Promise<Blob> {
  const res = await fetcher(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new HttpError(data?.error?.message ?? `HTTP ${res.status}`, res.status);
  }
  const blob = await res.blob();
  if (!blob.size) throw new Error("empty audio");
  return blob;
}

// Runs fn over every item, a few at a time, keeping results in order.
// Rejects on the first failure, and no new items are started after it.
export async function runAll<T, R>(
  items: T[],
  fn: (item: T, i: number) => Promise<R>,
  onDone: () => void = () => {},
  concurrency = CONCURRENCY
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        failed = true;
        throw e;
      }
      onDone();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

const WAV_HEADER = 44;

// Gemini parts are 16-bit mono WAVs with the same 44-byte header; join their samples under one header.
export async function joinWav(parts: Blob[]): Promise<Blob> {
  if (parts.length === 1) return parts[0];
  const buffers = await Promise.all(parts.map((p) => p.arrayBuffer()));
  const header = new DataView(buffers[0].slice(0, WAV_HEADER));
  const size = buffers.reduce((n, b) => n + b.byteLength - WAV_HEADER, 0);
  header.setUint32(4, 36 + size, true);
  header.setUint32(40, size, true);
  return new Blob([header.buffer, ...buffers.map((b) => b.slice(WAV_HEADER))], { type: "audio/wav" });
}

// A short message for people, from the backup voice's error (the last thing tried).
export function friendlyFailure(error: unknown, online = true): string {
  const root = error instanceof Error && error.cause !== undefined ? error.cause : error;
  if (!online) return "You're offline. Please connect to the internet and try again.";
  // fetch rejects with a TypeError when the request never reached the server.
  if (root instanceof TypeError) return "Couldn't connect. Please check the internet connection.";
  if (root instanceof HttpError && root.status === 429) return "Too many requests. Please wait a minute and try again.";
  return "Couldn't read it. Please try again.";
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
