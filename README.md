# edge-tts-app

A minimal text-to-speech web app on Cloudflare Workers: a Vite + React frontend served as static assets, plus a Worker API that proxies Microsoft Edge TTS.

- `GET /api/voices`: list available voices
- `POST /api/tts` with `{"text": "...", "voice": "ar-SA-HamedNeural"}`: returns `audio/mpeg`
- `GET /api/health`: checks that the Worker is up
- `GET /api/health/tts`: runs a real synthesis (use this for uptime checks)

- `worker/index.ts`: the `/api` routes
- `worker/edge-tts.ts`: talks to the Edge read-aloud service (voice list and synthesis)
- `worker/sec-ms-gec.ts`: the access token the service requires, from
  [DIYgod/cloudflare-edge-tts](https://github.com/DIYgod/cloudflare-edge-tts) (ported from rany2/edge-tts)

## Develop

```bash
npm install
npm run dev        # Vite dev server; the Worker runs in workerd via @cloudflare/vite-plugin
```

## Deploy

```bash
npx wrangler login
npm run deploy     # vite build && wrangler deploy
```

Or connect this repo in the Cloudflare dashboard (Workers & Pages → Create → Import a repository).
Use build command `npm run build` and deploy command `npx wrangler deploy`. Each push to `main` then deploys automatically.

## Caveats

- The `/api` endpoints have no authentication, so anyone with the URL can use your Worker's quota.
- This uses Microsoft's unofficial Edge Read Aloud endpoint, which can change without notice. If synthesis
  starts failing, check upstream for fixes (e.g. to `worker/sec-ms-gec.ts`).
