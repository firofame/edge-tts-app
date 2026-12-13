// Gemini text-to-speech. One voice reads Arabic, Malayalam and English in the same request.
export const GEMINI_MODEL = "gemini-3.8-flash-lite-tts";
export const GEMINI_VOICE = "Arlo";

const URL_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const TIMEOUT_MS = 60_000;
const SAMPLE_RATE = 24_000; // Gemini TTS returns 16-bit mono PCM at 24 kHz

type Part = { inlineData?: { mimeType?: string; data?: string } };
type Answer = {
  candidates?: { finishReason?: string; content?: { parts?: Part[] } }[];
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
};

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 44-byte WAV header for 16-bit mono PCM.
function wav(pcm: Uint8Array[], rate: number): Blob {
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

// Returns a WAV. Throws on any failure (busy, blocked, cut short, no audio) so the caller can fall back.
export async function synthesize(text: string, apiKey: string): Promise<Blob> {
  const res = await fetch(`${URL_BASE}/${GEMINI_MODEL}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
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
  if (candidate.finishReason === "MAX_TOKENS") throw new Error(`${GEMINI_MODEL}: audio cut short`);

  let rate = SAMPLE_RATE;
  const pcm: Uint8Array[] = [];
  for (const part of candidate.content?.parts ?? []) {
    if (!part.inlineData?.data) continue;
    const m = /rate=(\d+)/.exec(part.inlineData.mimeType ?? "");
    if (m) rate = Number(m[1]);
    pcm.push(fromBase64(part.inlineData.data));
  }
  if (!pcm.length) throw new Error(`${GEMINI_MODEL}: no audio (${candidate.finishReason ?? "unknown"})`);
  return wav(pcm, rate);
}
