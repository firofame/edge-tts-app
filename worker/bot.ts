// Telegram bot: reads text and blog posts aloud. The webhook only checks and queues the update;
// the queue consumer does the slow work (article fetch, speech, upload) with no request waiting on it.
import { ArticleError, MAX_ARTICLE_CHARS, extract, articleUrl } from "./article";
import { speak } from "./speech";
import { Telegram, type Message, type Update } from "./telegram";

export type Job = { chatId: number; messageId: number; text: string; commandLength?: number };

const MAX_TEXT_CHARS = 4000;

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function sameSecret(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}

function allowed(env: Env, chatId: number): boolean {
  const list = env.ALLOWED_CHAT_IDS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  // Deny by default: with no list configured, nobody can use the bot.
  return list.includes(String(chatId));
}

// POST /api/telegram. Telegram retries anything that isn't a 2xx, so bad input still gets 200 once authenticated.
export async function webhook(request: Request, env: Env): Promise<Response> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return new Response("bot not configured", { status: 503 });
  const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!sameSecret(secret, env.TELEGRAM_WEBHOOK_SECRET)) return new Response("unauthorized", { status: 401 });

  const update = (await request.json().catch(() => null)) as Update | null;
  const msg: Message | undefined = update?.message;
  if (!msg || typeof msg.text !== "string" || typeof msg.chat?.id !== "number") return Response.json({ ok: true });

  if (!allowed(env, msg.chat.id)) {
    console.log("refused chat", msg.chat.id);
    // Answer in the webhook response itself: no outbound request needed.
    return Response.json({ method: "sendMessage", chat_id: msg.chat.id, text: "Sorry, this bot is private." });
  }

  console.log("telegram update from chat", msg.chat.id);
  const command = msg.entities?.find((e) => e.type === "bot_command" && e.offset === 0);
  const job: Job = { chatId: msg.chat.id, messageId: msg.message_id, text: msg.text, commandLength: command?.length };
  await env.BOT_QUEUE.send(job);
  return Response.json({ ok: true });
}

export function parseCommand(job: Pick<Job, "text" | "commandLength">): { command: string | null; args: string } {
  const { text, commandLength } = job;
  if (commandLength) return { command: text.slice(0, commandLength).split("@")[0], args: text.slice(commandLength).trim() };
  if (text.startsWith("/")) {
    // The command ends at the first space or line break ("/tts\nline one" keeps "line one").
    const end = text.search(/\s/);
    const first = end === -1 ? text : text.slice(0, end);
    return { command: first.split("@")[0], args: end === -1 ? "" : text.slice(end).trim() };
  }
  return { command: null, args: text.trim() };
}

const HELP =
  "<b>👋 Welcome to Malayalam TTS Bot!</b>\n\n" +
  "<b>How to use:</b>\n" +
  "• Send any text: I'll read it aloud\n" +
  "• Send a link: I'll read the article\n" +
  "• <code>/tts text</code>: read text aloud\n" +
  "• <code>/url https://example.com/post</code>: read a blog post\n\n" +
  "Text is read with the Gemini voice, or Edge voices if Gemini is unavailable.";

// One queued update. `firstTry` is false when the queue redelivers after the last run died (for example
// on the free plan's CPU limit); that run skips Gemini and goes straight to the lighter Edge voices.
export async function handle(job: Job, env: Env, firstTry: boolean): Promise<void> {
  const tg = new Telegram(env.TELEGRAM_BOT_TOKEN!);
  const reply = (text: string) => tg.sendMessage(job.chatId, text, { replyTo: job.messageId, html: true });
  const { command, args } = parseCommand(job);

  if (command === "/start" || command === "/help") return void (await reply(HELP));

  let url: string | null = null;
  if (command === "/url") {
    url = articleUrl(args);
    if (!url) return void (await reply("<b>Usage:</b> <code>/url https://example.com/post</code>"));
  } else if (command === null || command === "/tts") {
    if (!args) return void (await reply("<b>Usage:</b> <code>/tts text to read</code>"));
    url = articleUrl(args);
    if (!url && args.length > MAX_TEXT_CHARS)
      return void (await reply(`<b>⚠️ Text too long.</b> Maximum ${MAX_TEXT_CHARS.toLocaleString("en")} characters.`));
  } else {
    return void (await reply("<b>Unknown command.</b> Try /start"));
  }

  if (firstTry && !(await env.CHAT_LIMITER.limit({ key: String(job.chatId) })).success)
    return void (await reply("<b>⏳ Please wait</b> a little before sending another request."));

  const progress = await reply(url ? "📰 Reading article..." : "🎙️ Generating audio...");
  const status = (text: string) => tg.editMessage(job.chatId, progress.message_id, text, { html: true }).catch(() => {});
  try {
    let text = args;
    let note = "";
    if (url) {
      const article = await extract(url, env.JINA_API_KEY);
      text = article.content;
      if (article.truncated) note = `\n⚠️ Only the first ${MAX_ARTICLE_CHARS.toLocaleString("en")} characters were read.`;
      await status("🎙️ Generating audio...");
    }
    await tg.sendChatAction(job.chatId, "record_voice").catch(() => {});
    const speech = await speak(text, { gemini: env.GEMINI, useGemini: firstTry });
    await tg.sendAudio(job.chatId, speech.audio, job.messageId);
    await status((speech.engine === "gemini" ? "✅ Done!" : "✅ Done (read with the backup voice).") + note);
  } catch (e) {
    console.error("bot job failed", e);
    const friendly = e instanceof ArticleError ? e.message : `Couldn't read it: ${message(e)}`;
    await status(`<b>❌ Error:</b> ${escapeHtml(friendly)}`);
  }
}

export async function consume(batch: MessageBatch<Job>, env: Env): Promise<void> {
  for (const msg of batch.messages) {
    try {
      await handle(msg.body, env, msg.attempts === 1);
    } catch (e) {
      // Telegram itself failed (e.g. replying). Retrying would only repeat it.
      console.error("bot job crashed", e);
    }
    msg.ack();
  }
}
