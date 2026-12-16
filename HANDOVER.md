# Handover

Why things are the way they are. The README covers what the app does and how to run it.

| Decision | Why |
|---|---|
| Gemini voice is `gemini-3.8-flash-tts`, not `gemini-3.8-flash-lite-tts` (2026-12-16) | The user prefers it. In one test on 1,950 characters it took 19 s against 9 s for lite, well inside the 60 s timeout |
| If Gemini fails, Edge reads the whole message; no step down to the lite model | Unchanged by the model switch. Trying lite first is an option if Flash's quota proves too small |
