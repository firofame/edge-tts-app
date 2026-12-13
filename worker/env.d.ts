interface Env {
  // Secret: npx wrangler secret put GEMINI_API_KEY
  GEMINI_API_KEY?: string;
  GEMINI_LIMITER: RateLimit;

  // Telegram bot (secrets). Without the token and webhook secret, /api/telegram answers 503.
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  // Comma-separated chat ids allowed to use the bot; unset means anyone.
  ALLOWED_CHAT_IDS?: string;
  // Optional, raises Jina Reader's rate limit for article links.
  JINA_API_KEY?: string;
  BOT_QUEUE: Queue<import("./bot").Job>;
  CHAT_LIMITER: RateLimit;
}
