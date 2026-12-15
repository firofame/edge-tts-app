// Client for Microsoft Edge's read-aloud service (the voices behind Edge's "Read aloud").
import { generateSecMsGec } from "./sec-ms-gec";

export const DEFAULT_VOICE = "en-US-AvaMultilingualNeural";

// Public client id built into Edge (also in every edge-tts library), not a secret.
const TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"; // ggignore
const BASE = "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud";
const EDGE_VERSION = "143.0.3650.75";
const EDGE_MAJOR = EDGE_VERSION.split(".")[0];
const HEADERS = {
  "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_MAJOR}.0.0.0`,
  "Accept-Language": "en-US,en;q=0.9",
};
// Edge streams audio at roughly real time (3,000 characters took 30 s to 3 min), so the timeout is on
// silence, not the whole request: it restarts whenever a frame arrives.
const TIMEOUT_MS = 20_000;
// Still cap the whole part, so a service that keeps trickling data can't hold a bot job (15 min) forever.
const MAX_MS = 5 * 60_000;

export type Voice = { ShortName: string; FriendlyName: string; Locale: string; Gender: string };

const auth = () => `Sec-MS-GEC=${generateSecMsGec(TOKEN)}&Sec-MS-GEC-Version=2-${EDGE_VERSION}`;
const randomId = () => crypto.randomUUID().replace(/-/g, "");
const escapeXml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, " ")
    .replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const timestamp = () => new Date().toISOString().replace(/[-:.]/g, "").slice(0, -1);

// "en-US-AvaNeural" → "Microsoft Server Speech Text to Speech Voice (en-US, AvaNeural)"
function fullVoiceName(voice: string) {
  const m = /^([a-z]{2,}-[A-Z]{2,}(?:-[^-]+)?)-([^-]+Neural)$/.exec(voice);
  return m ? `Microsoft Server Speech Text to Speech Voice (${m[1]}, ${m[2]})` : voice;
}

export async function listVoices(): Promise<Voice[]> {
  const res = await fetch(`${BASE}/voices/list?trustedclienttoken=${TOKEN}&${auth()}`, { headers: HEADERS });
  if (!res.ok) throw new Error(`voice list: HTTP ${res.status}`);
  return res.json();
}

// Returns the whole MP3. Throws if the service sends no audio or goes quiet for too long.
export async function synthesize(text: string, voice: string): Promise<Blob> {
  const res = await fetch(`${BASE}/edge/v1?TrustedClientToken=${TOKEN}&${auth()}&ConnectionId=${randomId()}`, {
    headers: {
      ...HEADERS,
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      Pragma: "no-cache",
      "Cache-Control": "no-cache",
      Cookie: `muid=${randomId().toUpperCase()};`,
    },
  });
  const ws = res.webSocket;
  if (res.status !== 101 || !ws) throw new Error(`WebSocket upgrade failed: HTTP ${res.status}`);
  ws.accept();

  // Binary frames may arrive as ArrayBuffer or Blob; keep them in order and decode at the end.
  const frames = await new Promise<(ArrayBuffer | Blob)[]>((resolve, reject) => {
    const frames: (ArrayBuffer | Blob)[] = [];
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(cap);
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      if (error) reject(error);
      else resolve(frames);
    };
    const timeout = () => setTimeout(() => finish(new Error(`no data for ${TIMEOUT_MS} ms`)), TIMEOUT_MS);
    let timer = timeout();
    const cap = setTimeout(() => finish(new Error(`took longer than ${MAX_MS} ms`)), MAX_MS);

    ws.addEventListener("message", ({ data }) => {
      if (done) return;
      clearTimeout(timer);
      timer = timeout();
      if (typeof data !== "string") frames.push(data);
      else if (data.includes("Path:turn.end")) finish();
    });
    // A close before turn.end means the audio is cut short: fail rather than return part of it.
    ws.addEventListener("close", () => finish(new Error("WebSocket closed before the audio was complete")));
    ws.addEventListener("error", () => finish(new Error("WebSocket error")));

    ws.send(
      `X-Timestamp:${timestamp()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
    );
    ws.send(
      `X-RequestId:${randomId()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp()}Z\r\nPath:ssml\r\n\r\n` +
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
        `<voice name='${escapeXml(fullVoiceName(voice))}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`
    );
  });

  // Each frame: 2-byte header length, text headers, then MP3 bytes.
  const chunks: Uint8Array[] = [];
  for (const frame of frames) {
    const bytes = new Uint8Array(frame instanceof Blob ? await frame.arrayBuffer() : frame);
    const headerEnd = 2 + ((bytes[0] << 8) | bytes[1]);
    const headers = new TextDecoder().decode(bytes.subarray(2, headerEnd));
    if (headers.includes("Path:audio") && bytes.length > headerEnd) chunks.push(bytes.subarray(headerEnd));
  }
  if (!chunks.length) throw new Error("no audio received");
  return new Blob(chunks, { type: "audio/mpeg" });
}
