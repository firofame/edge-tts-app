// Routes of worker/index.ts and the Telegram webhook, with fake bindings (no network).
import { describe, expect, it, vi } from "vitest";
import worker from "../worker/index";
import { parseCommand } from "../worker/bot";

// workerd has crypto.subtle.timingSafeEqual; Node does not.
const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean };
subtle.timingSafeEqual ??= (a, b) => Buffer.compare(Buffer.from(a.buffer), Buffer.from(b.buffer)) === 0;

function makeEnv(overrides: Partial<Env> = {}) {
  const send = vi.fn(async () => {});
  const env = {
    GEMINI: { fetch: vi.fn(async () => Response.json({ error: { message: "should not be called" } }, { status: 500 })) },
    GEMINI_LIMITER: { limit: async () => ({ success: true }) },
    EDGE_LIMITER: { limit: async () => ({ success: true }) },
    CHAT_LIMITER: { limit: async () => ({ success: true }) },
    BOT_QUEUE: { send },
    ...overrides,
  } as unknown as Env;
  return { env, send };
}

const call = (env: Env, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  worker.fetch!(
    new Request(`https://tts.test${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }) as Request<unknown, IncomingRequestCfProperties>,
    env,
    {} as ExecutionContext
  );

describe("routes", () => {
  const { env } = makeEnv();

  it("answers health checks", async () => {
    const res = await call(env, "GET", "/api/health");
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 404 for unknown paths and 405 for the wrong method", async () => {
    expect((await call(env, "GET", "/api/nope")).status).toBe(404);
    const res = await call(env, "GET", "/api/tts");
    expect(res.status).toBe(405);
    expect(await res.json()).toEqual({ error: { message: "method not allowed" } });
  });

  it("validates Edge requests before calling out", async () => {
    expect((await call(env, "POST", "/api/tts", "not json")).status).toBe(400);
    expect((await call(env, "POST", "/api/tts", { text: "   " })).status).toBe(400);
    expect((await call(env, "POST", "/api/tts", { text: "a".repeat(5001) })).status).toBe(413);
  });

  it("validates and rate-limits Gemini requests", async () => {
    expect((await call(env, "POST", "/api/tts/gemini", {})).status).toBe(400);
    expect((await call(env, "POST", "/api/tts/gemini", { text: "a".repeat(2001) })).status).toBe(413);
    const limited = makeEnv({ GEMINI_LIMITER: { limit: async () => ({ success: false }) } as unknown as RateLimit });
    expect((await call(limited.env, "POST", "/api/tts/gemini", { text: "hi" })).status).toBe(429);
  });

  it("rate-limits Edge requests", async () => {
    const limited = makeEnv({ EDGE_LIMITER: { limit: async () => ({ success: false }) } as unknown as RateLimit });
    expect((await call(limited.env, "POST", "/api/tts", { text: "hi" })).status).toBe(429);
  });

  it("rate-limits the Gemini health check before synthesizing", async () => {
    const limited = makeEnv({ GEMINI_LIMITER: { limit: async () => ({ success: false }) } as unknown as RateLimit });
    const res = await call(limited.env, "GET", "/api/health/tts?engine=gemini");
    expect(res.status).toBe(429);
    expect((limited.env.GEMINI as unknown as { fetch: ReturnType<typeof vi.fn> }).fetch).not.toHaveBeenCalled();
  });

  it("passes Gemini audio through as WAV, and errors as 502", async () => {
    const pcm = Buffer.from([1, 2, 3, 4]).toString("base64");
    const ok = makeEnv({
      GEMINI: {
        fetch: async () =>
          Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;rate=24000", data: pcm } }] } }] }),
      } as unknown as Fetcher,
    });
    const res = await call(ok.env, "POST", "/api/tts/gemini", { text: "hi" });
    expect(res.headers.get("Content-Type")).toBe("audio/wav");
    expect((await res.arrayBuffer()).byteLength).toBe(48 + 24000); // plus trailing silence

    const bad = await call(env, "POST", "/api/tts/gemini", { text: "hi" });
    expect(bad.status).toBe(502);
  });
});

describe("telegram webhook", () => {
  const secret = "s3cret";
  const update = (text: string, chatId = 42) => ({
    update_id: 1,
    message: { message_id: 7, chat: { id: chatId }, text, entities: text.startsWith("/tts") ? [{ type: "bot_command", offset: 0, length: 4 }] : [] },
  });
  const bot = (extra: Partial<Env> = {}) => makeEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_WEBHOOK_SECRET: secret, ...extra });
  const hook = (env: Env, body: unknown, s = secret) => call(env, "POST", "/api/telegram", body, { "X-Telegram-Bot-Api-Secret-Token": s });

  it("is off until configured", async () => {
    expect((await hook(makeEnv().env, update("hi"))).status).toBe(503);
  });

  it("refuses a wrong secret", async () => {
    const { env, send } = bot();
    expect((await hook(env, update("hi"), "wrong")).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("queues messages from allowed chats", async () => {
    const { env, send } = bot({ ALLOWED_CHAT_IDS: "1, 42" });
    expect((await hook(env, update("/tts hi"))).status).toBe(200);
    expect(send).toHaveBeenCalledWith({ chatId: 42, messageId: 7, text: "/tts hi", commandLength: 4 });
  });

  it("answers other chats inline without queueing", async () => {
    const { env, send } = bot({ ALLOWED_CHAT_IDS: "1" });
    const res = await hook(env, update("hi", 99));
    expect(await res.json()).toMatchObject({ method: "sendMessage", chat_id: 99 });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses everyone when no chats are allowed", async () => {
    for (const ALLOWED_CHAT_IDS of [undefined, "", " , "]) {
      const { env, send } = bot({ ALLOWED_CHAT_IDS });
      const res = await hook(env, update("hi", 42));
      expect(await res.json()).toMatchObject({ method: "sendMessage", chat_id: 42 });
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("acknowledges updates it can't use, so Telegram doesn't retry", async () => {
    const { env, send } = bot();
    expect((await hook(env, "garbage")).status).toBe(200);
    expect((await hook(env, { update_id: 1, message: { message_id: 1, chat: { id: 1 } } })).status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("parseCommand", () => {
  it("uses Telegram's command entity", () => {
    expect(parseCommand({ text: "/tts@MyBot hello", commandLength: 10 })).toEqual({ command: "/tts", args: "hello" });
  });
  it("splits a command from text on any whitespace", () => {
    expect(parseCommand({ text: "/tts\nline one\nline two" })).toEqual({ command: "/tts", args: "line one\nline two" });
    expect(parseCommand({ text: "/start" })).toEqual({ command: "/start", args: "" });
  });
  it("treats other text as plain text", () => {
    expect(parseCommand({ text: "  hello  " })).toEqual({ command: null, args: "hello" });
  });
});
