interface Env {
  // Secret: npx wrangler secret put GEMINI_API_KEY
  GEMINI_API_KEY?: string;
  GEMINI_LIMITER: RateLimit;
}
