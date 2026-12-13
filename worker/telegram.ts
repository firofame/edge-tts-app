// Minimal Telegram Bot API client.
export type Message = {
  message_id: number;
  chat: { id: number };
  text?: string;
  entities?: { type: string; offset: number; length: number }[];
};
export type Update = { update_id: number; message?: Message };

export class TelegramError extends Error {}

export class Telegram {
  constructor(private token: string) {}

  private async call<T = unknown>(method: string, body: FormData | object): Promise<T> {
    const init: RequestInit =
      body instanceof FormData
        ? { method: "POST", body }
        : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    let res: Response;
    try {
      res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, { ...init, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      // Never include the URL: it holds the bot token.
      throw new TelegramError(`Telegram ${method}: connection failed`);
    }
    const data = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!data?.ok) throw new TelegramError(`Telegram ${method}: ${data?.description ?? `HTTP ${res.status}`}`);
    return data.result as T;
  }

  sendMessage(chatId: number, text: string, opts: { replyTo?: number; html?: boolean } = {}) {
    return this.call<Message>("sendMessage", {
      chat_id: chatId,
      text,
      ...(opts.html && { parse_mode: "HTML" }),
      ...(opts.replyTo && { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } }),
      link_preview_options: { is_disabled: true },
    });
  }

  editMessage(chatId: number, messageId: number, text: string, opts: { html?: boolean } = {}) {
    return this.call("editMessageText", { chat_id: chatId, message_id: messageId, text, ...(opts.html && { parse_mode: "HTML" }) });
  }

  sendChatAction(chatId: number, action: string) {
    return this.call("sendChatAction", { chat_id: chatId, action });
  }

  // MP3 goes as a voice note; anything else (Gemini's WAV) as an audio file.
  sendAudio(chatId: number, audio: Blob, caption: string, replyTo?: number) {
    const voice = audio.type === "audio/mpeg";
    const form = new FormData();
    form.set("chat_id", String(chatId));
    form.set("caption", caption.slice(0, 1024));
    if (replyTo) form.set("reply_parameters", JSON.stringify({ message_id: replyTo, allow_sending_without_reply: true }));
    if (voice) {
      form.set("voice", audio, "speech.mp3");
    } else {
      form.set("audio", audio, "speech.wav");
      form.set("title", "Speech");
    }
    return this.call(voice ? "sendVoice" : "sendAudio", form);
  }
}
