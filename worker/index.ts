// API under /api/*; everything else is the React app, served as static assets.
import { DEFAULT_VOICE, listVoices, synthesize } from "./edge-tts";
import * as gemini from "./gemini-tts";
import * as bot from "./bot";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const error = (status: number, msg: string) => Response.json({ error: { message: msg } }, { status });

// The app sends at most 1,000 characters per Edge request; refuse anything much bigger.
const EDGE_MAX_CHARS = 5000;

const limited = async (limiter: RateLimit, request: Request) =>
  !(await limiter.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" })).success;

async function tts(request: Request, env: Env) {
  if (await limited(env.EDGE_LIMITER, request)) return error(429, "too many requests");
  const body = (await request.json().catch(() => null)) as { text?: unknown; voice?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  const voice = typeof body?.voice === "string" && body.voice.trim() ? body.voice.trim() : DEFAULT_VOICE;
  if (!text) return error(400, "text is required");
  if (text.length > EDGE_MAX_CHARS) return error(413, `text is longer than ${EDGE_MAX_CHARS} characters`);
  try {
    return new Response(await synthesize(text, voice), { headers: { "Content-Type": "audio/mpeg" } });
  } catch (e) {
    console.error("tts failed", e);
    return error(502, `failed to synthesize audio: ${message(e)}`);
  }
}

// The app sends at most 1,500 characters per request; refuse anything much bigger.
const GEMINI_MAX_CHARS = 2000;

// Main voice. The app falls back to Edge (/api/tts) when this fails, including when it is refused here.
async function geminiTts(request: Request, env: Env) {
  if (await limited(env.GEMINI_LIMITER, request)) return error(429, "too many requests");
  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return error(400, "text is required");
  if (text.length > GEMINI_MAX_CHARS) return error(413, `text is longer than ${GEMINI_MAX_CHARS} characters`);
  try {
    return new Response(await gemini.synthesize(text, env.GEMINI), { headers: { "Content-Type": "audio/wav" } });
  } catch (e) {
    console.error("gemini tts failed", e);
    return error(502, `failed to synthesize audio: ${message(e)}`);
  }
}

async function voices() {
  try {
    return Response.json({ voices: await listVoices() });
  } catch (e) {
    console.error("voice list failed", e);
    return error(502, `failed to fetch voices: ${message(e)}`);
  }
}

// Runs a real synthesis; point uptime checks here. ?engine=gemini checks the Gemini voice.
// Both engines share the per-IP limits of their TTS routes, since each check spends real synthesis.
async function ttsHealth(request: Request, url: URL, env: Env) {
  const started = Date.now();
  const headers = { "Cache-Control": "no-store" };
  const isGemini = url.searchParams.get("engine") === "gemini";
  if (await limited(isGemini ? env.GEMINI_LIMITER : env.EDGE_LIMITER, request)) {
    return Response.json({ ok: false, error: "too many requests" }, { status: 429, headers });
  }
  try {
    const audio =
      isGemini
        ? await gemini.synthesize("health check", env.GEMINI)
        : await synthesize("health check", DEFAULT_VOICE);
    return Response.json({ ok: true, bytes: audio.size, durationMs: Date.now() - started }, { headers });
  } catch (e) {
    console.error("tts health check failed", e);
    return Response.json({ ok: false, error: message(e), durationMs: Date.now() - started }, { status: 503, headers });
  }
}

const ROUTES = new Set(["/api/tts", "/api/tts/gemini", "/api/voices", "/api/health", "/api/health/tts", "/api/telegram"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    switch (`${request.method} ${pathname}`) {
      case "POST /api/tts":
        return tts(request, env);
      case "POST /api/tts/gemini":
        return geminiTts(request, env);
      case "GET /api/voices":
        return voices();
      case "GET /api/health":
        return Response.json({ ok: true });
      case "GET /api/health/tts":
        return ttsHealth(request, url, env);
      case "POST /api/telegram":
        return bot.webhook(request, env);
      default:
        return ROUTES.has(pathname) ? error(405, "method not allowed") : error(404, "not found");
    }
  },
  queue: bot.consume,
} satisfies ExportedHandler<Env, bot.Job>;
