// Gemini text-to-speech. One voice reads Arabic, Malayalam and English in the same request.
export const GEMINI_MODEL = "gemini-3.8-flash-tts";
export const GEMINI_VOICE = "Arlo";

// Requests go through the gemini-gateway service binding, which adds the API key.
const URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const TIMEOUT_MS = 60_000;
const SAMPLE_RATE = 24_000; // Gemini TTS audio is 16-bit mono at 24 kHz
// Gemini often stops right on the last syllable, and players that drop the final moment then clip the last word.
const TAIL_SILENCE_S = 0.5;

type Part = { inlineData?: { mimeType?: string; data?: string } };
type Answer = {
  candidates?: { finishReason?: string; content?: { parts?: Part[] } }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
};

// Uint8Array.fromBase64 is native and much cheaper on CPU; atob is the fallback for older runtimes.
function fromBase64(b64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
  if (native) return native(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Gemini sends a complete WAV, or raw PCM with the rate in the MIME type. Returns the samples and their rate.
export function samples(bytes: Uint8Array, mimeType: string): { pcm: Uint8Array; rate: number | null } {
  const ascii = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.length < 12 || ascii(0) !== "RIFF" || ascii(8) !== "WAVE") {
    const m = /rate=(\d+)/.exec(mimeType);
    return { pcm: bytes, rate: m ? Number(m[1]) : null };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let rate: number | null = null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    if (ascii(at) === "fmt ") rate = view.getUint32(at + 12, true);
    if (ascii(at) === "data") return { pcm: bytes.subarray(at + 8, Math.min(at + 8 + size, bytes.length)), rate };
    at += 8 + size + (size % 2);
  }
  throw new Error("WAV without a data chunk");
}

// 44-byte WAV header for 16-bit mono PCM.
export function wav(pcm: Uint8Array[], rate: number): Blob {
  const size = pcm.reduce((n, p) => n + p.length, 0);
  const h = new DataView(new ArrayBuffer(44));
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => h.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  h.setUint32(4, 36 + size, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  h.setUint32(16, 16, true);
  h.setUint16(20, 1, true); // PCM
  h.setUint16(22, 1, true); // mono
  h.setUint32(24, rate, true);
  h.setUint32(28, rate * 2, true);
  h.setUint16(32, 2, true);
  h.setUint16(34, 16, true);
  ascii(36, "data");
  h.setUint32(40, size, true);
  return new Blob([h.buffer, ...pcm], { type: "audio/wav" });
}

export type Pcm = { pcm: Uint8Array[]; rate: number };

// Returns a WAV. Throws on any failure (busy, blocked, cut short, no audio) so the caller can fall back.
export async function synthesize(text: string, gateway: Fetcher): Promise<Blob> {
  const { pcm, rate } = await synthesizePcm(text, gateway);
  return wav(pcm, rate);
}

// The raw 16-bit mono samples, so several parts can be joined under one WAV header.
export async function synthesizePcm(text: string, gateway: Fetcher): Promise<Pcm> {
  const res = await gateway.fetch(`${URL_BASE}/${GEMINI_MODEL}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    body: JSON.stringify({
      contents: [{ parts: [{ text: "## Transcript:\n" + text }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: GEMINI_VOICE } } },
      },
    }),
  });
  const answer = (await res.json().catch(() => ({}))) as Answer;
  if (!res.ok) throw new Error(`${GEMINI_MODEL}: HTTP ${res.status} ${answer.error?.message ?? ""}`.trim());

  const candidate = answer.candidates?.[0];
  if (!candidate) throw new Error(`${GEMINI_MODEL}: no answer (${answer.promptFeedback?.blockReason ?? "unknown"})`);
  // Any other reason (MAX_TOKENS, SAFETY, OTHER...) can still come with part of the audio.
  if (candidate.finishReason && candidate.finishReason !== "STOP")
    throw new Error(`${GEMINI_MODEL}: audio cut short (${candidate.finishReason})`);

  let rate = SAMPLE_RATE;
  const pcm: Uint8Array[] = [];
  for (const part of candidate.content?.parts ?? []) {
    if (!part.inlineData?.data) continue;
    const s = samples(fromBase64(part.inlineData.data), part.inlineData.mimeType ?? "");
    if (s.rate) rate = s.rate;
    pcm.push(s.pcm);
  }
  if (!pcm.length) throw new Error(`${GEMINI_MODEL}: no audio (${candidate.finishReason ?? "unknown"})`);
  pcm.push(new Uint8Array(Math.round(rate * TAIL_SILENCE_S) * 2));
  return { pcm, rate };
}
