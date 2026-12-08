// API under /api/*; everything else is the React app, served as static assets.
import { DEFAULT_VOICE, listVoices, synthesize } from "./edge-tts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const error = (status: number, msg: string) => Response.json({ error: { message: msg } }, { status });

async function tts(request: Request) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; voice?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  const voice = typeof body?.voice === "string" && body.voice.trim() ? body.voice.trim() : DEFAULT_VOICE;
  if (!text) return error(400, "text is required");
  try {
    return new Response(await synthesize(text, voice), { headers: { "Content-Type": "audio/mpeg" } });
  } catch (e) {
    console.error("tts failed", e);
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

// Runs a real synthesis; point uptime checks here.
async function ttsHealth() {
  const started = Date.now();
  const headers = { "Cache-Control": "no-store" };
  try {
    const audio = await synthesize("health check", DEFAULT_VOICE);
    return Response.json({ ok: true, bytes: audio.size, durationMs: Date.now() - started }, { headers });
  } catch (e) {
    console.error("tts health check failed", e);
    return Response.json({ ok: false, error: message(e), durationMs: Date.now() - started }, { status: 503, headers });
  }
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    switch (`${request.method} ${pathname}`) {
      case "POST /api/tts":
        return tts(request);
      case "GET /api/voices":
        return voices();
      case "GET /api/health":
        return Response.json({ ok: true });
      case "GET /api/health/tts":
        return ttsHealth();
      default:
        return error(404, "not found");
    }
  },
} satisfies ExportedHandler<Env>;
