interface Env {
  // Service binding to the gemini-gateway Worker: the Gemini API without a key.
  GEMINI: Fetcher;
  GEMINI_LIMITER: RateLimit;
  // Caps Edge TTS requests (/api/tts) per visitor IP.
  EDGE_LIMITER: RateLimit;

  // Telegram bot (secrets). Without the token and webhook secret, /api/telegram answers 503.
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  // Comma-separated chat ids allowed to use the bot; unset or empty means nobody.
  ALLOWED_CHAT_IDS?: string;
  // Optional, raises Jina Reader's rate limit for article links.
  JINA_API_KEY?: string;
  BOT_QUEUE: Queue<import("./bot").Job>;
  CHAT_LIMITER: RateLimit;
}
