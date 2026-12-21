# Handover

Why things are the way they are. The README covers what the app does and how to run it.

| Decision | Why |
|---|---|
| Gemini voice is `gemini-3.8-flash-tts`, not `gemini-3.8-flash-lite-tts` (2026-12-16) | The user prefers it. In one test on 1,950 characters it took 19 s against 9 s for lite, well inside the 60 s timeout |
| If Gemini fails, Edge reads the whole message; no step down to the lite model | Unchanged by the model switch. Trying lite first is an option if Flash's quota proves too small |
| Known sites (`worker/sites.ts`) are fetched directly and parsed by template, before Jina (2026-12-20) | Unkeyed Jina limits per IP and Workers share IPs, so links failed with "rate limit reached" even after days unused (probe: 1 of 3 calls got 200, rest "Per IP rate limit exceeded"). The user's Jina key has no balance (402), so a key wasn't an option. The site 403s plain fetches but allows a browser User-Agent from a Worker. Jina stays the fallback and the reader for every other site. Rejected: a generic WordPress parser for all sites (per-site is what was asked and is safer) |
| X/Twitter links are read through the free fxtwitter API (`worker/x.ts`), not Jina (2026-12-21) | Jina blocks anonymous x.com requests ("AbuseAlleviationError"), and x.com itself needs a login. fxtwitter's `/2/conversation/{id}` returns the post plus replies; a thread is every post by the same author, fetched recursively (replies of replies) up to 20 calls to stay under the free plan's 50 subrequests, and sorted by id. Rejected: `/2/thread/{id}` (returned only 2 of 4 posts of a fan-shaped thread), the syndication API (one post only), Nitter (instances unreliable). A single short post is accepted as-is (`complete`), since the Jina fallback can't read X anyway |
| fxtwitter requests send a User-Agent (2026-12-21) | fxtwitter returns 401 without one and Workers send none, so the first deploy fell back to Jina and failed. Local tests passed because Node sends a default User-Agent; the test now checks the header |
| The Telegram bot (@MalayalamTTS_bot) moved into this Worker (2026-12-13); the old MalayalamTTS_bot repo and its Azure resources were deleted | The Azure subscription was disabled, and the user wanted one app: Gemini TTS with Edge as the fallback |
| Gemini replies go out as WAV files, Edge replies as MP3 voice notes | The free Workers plan can't encode MP3/Opus in the Worker |
| The bot only answers allowlisted chats (`ALLOWED_CHAT_IDS` secret) | It's private to the user |
