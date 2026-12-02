import api from "./api";

// Serve the TTS API under /api/* (e.g. /api/tts, /api/voices); everything else
// is handled by static assets (the React app).
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      url.pathname = url.pathname.slice(4) || "/";
      return api.fetch(new Request(url, request), env, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
