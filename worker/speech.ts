// Whole-message synthesis for the Telegram bot: Gemini first, Edge voices if any Gemini part fails.
// Same rule as the web app (src/App.tsx), done on the server because the bot has no browser.
import { chunk, cleanText, splitByLanguage, type Lang } from "../shared/segment";
import { synthesize as edge } from "./edge-tts";
import * as gemini from "./gemini-tts";

export const EDGE_VOICES: Record<Lang, string> = {
  "ar-SA": "ar-SA-HamedNeural",
  "ml-IN": "ml-IN-MidhunNeural",
  "en-US": "en-US-AvaMultilingualNeural",
};

const GEMINI_PART_CHARS = 1500;
// Gemini's WAV runs about 0.75 MB a second (~15 characters). Telegram bots may send up to 50 MB,
// so longer text (long articles) goes straight to Edge's much smaller MP3.
const GEMINI_MAX_CHARS = 12_000;
// Bigger than the app's Edge parts: a free-plan Worker may make only 50 outbound requests per run.
const EDGE_PART_CHARS = 3000;

export type Speech = { audio: Blob; engine: "gemini" | "edge"; geminiError?: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function speak(text: string, opts: { gemini?: Fetcher; useGemini: boolean }): Promise<Speech> {
  const clean = cleanText(text);
  if (!clean) throw new Error("Nothing to read after removing links, emoji and symbols.");

  let geminiError: string | undefined;
  if (opts.useGemini && opts.gemini && clean.length <= GEMINI_MAX_CHARS) {
    try {
      const parts = await Promise.all(chunk(clean, GEMINI_PART_CHARS).map((t) => gemini.synthesizePcm(t, opts.gemini!)));
      return { audio: gemini.wav(parts.flatMap((p) => p.pcm), parts[0].rate), engine: "gemini" };
    } catch (e) {
      geminiError = message(e);
      console.warn("gemini failed, using edge", geminiError);
    }
  }

  const segments = splitByLanguage(text, EDGE_PART_CHARS);
  if (!segments.length) throw new Error("Nothing to read after removing links, emoji and symbols.");
  const mp3: Blob[] = [];
  // One at a time: Edge closes connections when too many arrive at once.
  for (const seg of segments) mp3.push(await edge(seg.text, EDGE_VOICES[seg.lang]));
  // Every Edge part is MP3 in the same format, so the files can simply be joined.
  return { audio: new Blob(mp3, { type: "audio/mpeg" }), engine: "edge", geminiError };
}
