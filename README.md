# edge-tts-app

A minimal text-to-speech web app on Cloudflare Workers: a Vite + React frontend served as static assets, plus a Worker API.

The main voice is Gemini (`gemini-3.8-flash-lite-tts`, voice Arlo), which reads mixed Arabic and Malayalam in one voice.
If Gemini fails for any part of a message, the whole message is read with Microsoft Edge TTS voices instead
(one voice per language), and the app shows "Read with the backup voice". Before speaking, links, emoji and symbols
such as `* _ ~ / # |` and `✍️` are removed (`cleanText` in `src/segment.ts`).

- `POST /api/tts/gemini` with `{"text": "..."}`: returns `audio/wav`. The Gemini key is not in this Worker:
  requests go through the `GEMINI` service binding to the private `gemini-gateway` Worker, which holds the shared keys.
  Refuses text over 2,000 characters (Edge's `/api/tts` over 5,000), and more than 20 requests a minute per IP (the `GEMINI_LIMITER` binding
  in `wrangler.jsonc`); the app then uses Edge.
- `GET /api/voices`: list available Edge voices
- `POST /api/tts` with `{"text": "...", "voice": "ar-SA-HamedNeural"}`: Edge, returns `audio/mpeg`
- `GET /api/health`: checks that the Worker is up
- `GET /api/health/tts`: runs a real Edge synthesis (use this for uptime checks); add `?engine=gemini` to check Gemini

- `POST /api/telegram`: webhook for the Telegram bot (see below)

- `worker/index.ts`: the `/api` routes
- `worker/gemini-tts.ts`: the Gemini voice (returns WAV)
- `worker/edge-tts.ts`: talks to the Edge read-aloud service (voice list and synthesis)
- `worker/bot.ts`, `worker/telegram.ts`, `worker/article.ts`, `worker/speech.ts`: the Telegram bot
- `shared/segment.ts`: text cleaning and language splitting, used by both the app and the bot
- `worker/sec-ms-gec.ts`: the access token the service requires, from
  [DIYgod/cloudflare-edge-tts](https://github.com/DIYgod/cloudflare-edge-tts) (ported from rany2/edge-tts)

## Telegram bot

The same Worker runs [@MalayalamTTS_bot](https://t.me/MalayalamTTS_bot), a private bot (only chats listed in
`ALLOWED_CHAT_IDS`). Send it text, `/tts text`, or a blog-post link (`/url link`), and it replies with audio.

- The webhook (`POST /api/telegram`) checks Telegram's secret header and puts the message on the `tts-telegram` queue;
  the queue consumer does the slow work, so Telegram never waits.
- Text (up to 4,000 characters) is read by Gemini and arrives as an audio file (WAV). If Gemini fails, Edge voices read
  it and it arrives as a voice note (MP3). WAV is sent as is because converting it to MP3 needs more CPU than the free
  Workers plan allows. If a run dies anyway (for example on the CPU limit), the queue retries it once with Edge only.
- Article links are fetched through Jina Reader (up to 40,000 characters). Gemini reads them first, with Edge as
  the fallback; articles over 12,000 characters go straight to Edge, since Gemini's WAV would pass Telegram's 50 MB limit.
- At most 2 requests a minute per chat (`CHAT_LIMITER`).

Setup (once):

```bash
npx wrangler queues create tts-telegram
npx wrangler secret put TELEGRAM_BOT_TOKEN        # from @BotFather
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET   # any random string, e.g. openssl rand -hex 32
npx wrangler secret put ALLOWED_CHAT_IDS          # required: comma-separated chat ids; unset = nobody
npx wrangler secret put JINA_API_KEY              # optional: higher Jina Reader limits
curl "https://api.telegram.org/bot$TOKEN/setWebhook" \
  -d url=https://tts.firofame.workers.dev/api/telegram -d secret_token=$SECRET \
  -d 'allowed_updates=["message"]'
```

## Develop

```bash
npm install
npm run dev        # Vite dev server; the Worker runs in workerd via @cloudflare/vite-plugin
                   # Gemini calls use the deployed gemini-gateway (needs `npx wrangler login`)
npm test           # unit tests (Vitest, plain Node, no network): text cleaning, audio joining, routes, bot webhook
npm run typecheck  # app and Worker
```

CI (`.github/workflows/ci.yml`) runs the type check, tests and a build on every pull request.

## Deploy

```bash
npx wrangler login
npm run deploy     # vite build && wrangler deploy
```

Or connect this repo in the Cloudflare dashboard (Workers & Pages → Create → Import a repository).
Use build command `npm run build` and deploy command `npx wrangler deploy`. Each push to `main` then deploys automatically.

## Caveats

- The `/api` endpoints have no authentication, so anyone with the URL can use your Worker's quota. The Gemini
  route is rate-limited per IP, but a per-key quota or budget alert in Google AI Studio is still a good backstop.
- This uses Microsoft's unofficial Edge Read Aloud endpoint, which can change without notice. If synthesis
  starts failing, check upstream for fixes (e.g. to `worker/sec-ms-gec.ts`).


