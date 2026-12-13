# edge-tts-app

A minimal text-to-speech web app on Cloudflare Workers: a Vite + React frontend served as static assets, plus a Worker API.

The main voice is Gemini (`gemini-3.8-flash-lite-tts`, voice Arlo), which reads mixed Arabic and Malayalam in one voice.
If Gemini fails for any part of a message, the whole message is read with Microsoft Edge TTS voices instead
(one voice per language), and the app shows "Read with the backup voice". Before speaking, links, emoji and symbols
such as `* _ ~ / # |` and `✍️` are removed (`cleanText` in `src/segment.ts`).

- `POST /api/tts/gemini` with `{"text": "..."}`: returns `audio/wav` (needs the `GEMINI_API_KEY` secret).
  Refuses text over 2,000 characters, and more than 20 requests a minute per IP (the `GEMINI_LIMITER` binding
  in `wrangler.jsonc`); the app then uses Edge.
- `GET /api/voices`: list available Edge voices
- `POST /api/tts` with `{"text": "...", "voice": "ar-SA-HamedNeural"}`: Edge, returns `audio/mpeg`
- `GET /api/health`: checks that the Worker is up
- `GET /api/health/tts`: runs a real Edge synthesis (use this for uptime checks); add `?engine=gemini` to check Gemini

- `worker/index.ts`: the `/api` routes
- `worker/gemini-tts.ts`: the Gemini voice (returns WAV)
- `worker/edge-tts.ts`: talks to the Edge read-aloud service (voice list and synthesis)
- `worker/sec-ms-gec.ts`: the access token the service requires, from
  [DIYgod/cloudflare-edge-tts](https://github.com/DIYgod/cloudflare-edge-tts) (ported from rany2/edge-tts)

## Develop

```bash
npm install
echo 'GEMINI_API_KEY=...' > .dev.vars   # optional; without it the app always uses Edge
npm run dev        # Vite dev server; the Worker runs in workerd via @cloudflare/vite-plugin
```

## Deploy

```bash
npx wrangler login
npx wrangler secret put GEMINI_API_KEY   # once
npm run deploy     # vite build && wrangler deploy
```

Or connect this repo in the Cloudflare dashboard (Workers & Pages → Create → Import a repository).
Use build command `npm run build` and deploy command `npx wrangler deploy`. Each push to `main` then deploys automatically.

## Caveats

- The `/api` endpoints have no authentication, so anyone with the URL can use your Worker's quota. The Gemini
  route is rate-limited per IP, but a per-key quota or budget alert in Google AI Studio is still a good backstop.
- This uses Microsoft's unofficial Edge Read Aloud endpoint, which can change without notice. If synthesis
  starts failing, check upstream for fixes (e.g. to `worker/sec-ms-gec.ts`).
