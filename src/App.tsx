import { useEffect, useMemo, useRef, useState } from "react";
import { LANGUAGES, chunk, cleanText, splitByLanguage, type Lang } from "../shared/segment";
import { errorText, friendlyFailure, joinWav, post, runAll } from "./audio";

type Voice = { ShortName: string; FriendlyName: string; Locale: string; Gender: string };

const DEFAULT_VOICES: Record<Lang, string> = {
  "ar-SA": "ar-SA-HamedNeural",
  "ml-IN": "ml-IN-MidhunNeural",
  "en-US": "en-US-AvaMultilingualNeural",
};
const VOICE_BY_LOCALE_KEY = "edge-tts:voice-by-locale";
// Gemini reads mixed Arabic/Malayalam in one voice, so it gets whole paragraphs, not per-language runs.
const GEMINI_MAX_CHARS = 1500;

function loadVoiceByLocale(): Partial<Record<Lang, string>> {
  try {
    return JSON.parse(localStorage.getItem(VOICE_BY_LOCALE_KEY) || "{}");
  } catch {
    return {};
  }
}

// Text shared into the installed app from another app (Android share menu).
function takeSharedText(): string {
  const params = new URLSearchParams(location.search);
  const shared = [params.get("title"), params.get("text"), params.get("url")].filter(Boolean).join("\n");
  if (shared) history.replaceState(null, "", location.pathname);
  return shared;
}

type Status = "idle" | "loading" | "playing";

export default function App() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [picked, setPicked] = useState(loadVoiceByLocale);
  const [text, setText] = useState(takeSharedText);
  const [audio, setAudio] = useState<{ url: string; blob: Blob; key: string; backup: boolean } | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<{ friendly: string; detail?: string } | null>(null);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Goes up when the text changes, so audio still being made for the old text is dropped, not played.
  const run = useRef(0);

  useEffect(() => {
    fetch("/api/voices")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`voices: HTTP ${r.status}`))))
      .then((d: { voices: Voice[] }) =>
        setVoices(d.voices.filter((v) => v.Locale in LANGUAGES).sort((a, b) => a.ShortName.localeCompare(b.ShortName)))
      )
      // Only the backup voice picker needs this list; reading still works with the default voices.
      .catch((e) => setVoicesError(errorText(e)));
  }, []);

  useEffect(() => () => {
    if (audio) URL.revokeObjectURL(audio.url);
  }, [audio]);

  const langs = useMemo(
    () => (Object.keys(LANGUAGES) as Lang[]).filter((l) => voices.some((v) => v.Locale === l)),
    [voices]
  );

  function voiceFor(lang: Lang): string {
    const available = voices.filter((v) => v.Locale === lang);
    return (
      available.find((v) => v.ShortName === picked[lang])?.ShortName ??
      available.find((v) => v.ShortName === DEFAULT_VOICES[lang])?.ShortName ??
      available[0]?.ShortName ??
      DEFAULT_VOICES[lang]
    );
  }

  function pickVoice(lang: Lang, voice: string) {
    const next = { ...picked, [lang]: voice };
    setPicked(next);
    try {
      localStorage.setItem(VOICE_BY_LOCALE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  const segments = useMemo(() => splitByLanguage(text), [text]);
  const geminiParts = useMemo(() => (segments.length ? chunk(cleanText(text), GEMINI_MAX_CHARS) : []), [text, segments]);
  // Audio is reused while what it was made from stays the same: the text for Gemini audio,
  // the text and backup voices for Edge audio (so changing a backup voice keeps Gemini audio).
  const geminiKey = useMemo(() => "gemini:" + JSON.stringify(geminiParts), [geminiParts]);
  const edgeKey = useMemo(
    () => "edge:" + JSON.stringify(segments.map((s) => [voiceFor(s.lang), s.text])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [segments, picked, voices]
  );
  const audioKey = audio?.backup ? edgeKey : geminiKey;

  // New text or voice: stop the old audio so the big button means "Listen" again.
  useEffect(() => {
    // The first backup audio changes the key too, but it belongs to the current text: let it play.
    if (audio?.key === audioKey) return;
    const el = audioRef.current;
    if (el && !el.paused) el.pause();
  }, [audio, audioKey]);

  function changeText(next: string) {
    run.current++;
    setStatus((s) => (s === "loading" ? "idle" : s));
    setText(next);
  }

  // Gemini first; if any part fails, the whole message is read with the Edge voices instead.
  async function generate(): Promise<string | null> {
    if (audio?.key === audioKey) return audio.url;
    setStatus("loading");
    const mine = ++run.current;
    const stale = () => mine !== run.current;
    // Parts not yet requested when the text changes are never sent, to save quota.
    const send = (...args: Parameters<typeof post>) =>
      stale() ? Promise.reject(new Error("The text changed")) : post(...args);
    const report = (done: number, total: number) => {
      if (!stale()) setProgress({ done, total });
    };
    let blob: Blob;
    let backup = false;
    try {
      let done = 0;
      report(done, geminiParts.length);
      const parts = await runAll(geminiParts, (t) => send("/api/tts/gemini", { text: t }), () =>
        report(++done, geminiParts.length)
      );
      blob = await joinWav(parts);
    } catch (geminiError) {
      if (stale()) return null;
      console.warn("Gemini failed, using Edge voices", geminiError);
      backup = true;
      let done = 0;
      report(done, segments.length);
      try {
        const parts = await runAll(
          segments,
          (seg, i) =>
            send("/api/tts", { text: seg.text, voice: voiceFor(seg.lang) }).catch((e) => {
              throw new Error(`part ${i + 1} (${LANGUAGES[seg.lang]}): ${errorText(e)}`, { cause: e });
            }),
          () => report(++done, segments.length)
        );
        // Every Edge part is MP3 in the same format, so the files can simply be joined.
        blob = new Blob(parts, { type: "audio/mpeg" });
      } catch (e) {
        if (stale()) return null;
        setStatus("idle");
        setError({
          friendly: friendlyFailure(e, navigator.onLine),
          detail: `Gemini: ${errorText(geminiError)}; Edge: ${errorText(e)}`,
        });
        return null;
      }
    }
    if (stale()) return null;
    const url = URL.createObjectURL(blob);
    setAudio({ url, blob, key: backup ? edgeKey : geminiKey, backup });
    return url;
  }

  async function listen() {
    const el = audioRef.current;
    if (!el) return;
    if (status === "playing") {
      el.pause();
      el.currentTime = 0;
      setStatus("idle");
      return;
    }
    setError(null);
    const url = await generate();
    if (!url) return;
    if (el.src !== url) el.src = url;
    try {
      await el.play();
      setStatus("playing");
    } catch (e) {
      // Some phones block playback that starts long after the tap; the audio is ready, so one more tap plays it.
      setStatus("idle");
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setError({ friendly: "The audio is ready. Tap ▶ Listen to play it.", detail: errorText(e) });
    }
  }

  // Put the cursor in the text box so a long-press there gives the phone's own Paste.
  function focusBox() {
    const box = textRef.current;
    if (!box) return;
    box.focus();
    box.select();
  }

  async function paste() {
    setError(null);
    if (!navigator.clipboard?.readText) {
      focusBox();
      setError({ friendly: "Long-press inside the box and tap Paste." });
      return;
    }
    try {
      const clip = await navigator.clipboard.readText();
      if (clip.trim()) {
        changeText(clip);
      } else {
        setError({ friendly: "Nothing has been copied yet. In WhatsApp, long-press the message and tap Copy." });
      }
    } catch (e) {
      focusBox();
      let state = "";
      try {
        state = (await navigator.permissions.query({ name: "clipboard-read" as PermissionName })).state;
      } catch {
        /* not supported */
      }
      setError({
        friendly:
          state === "denied"
            ? "Paste is blocked for this app. Long-press inside the box and tap Paste instead. (To fix the button: in Chrome tap ⋮ → ⓘ → Permissions → Clipboard → Allow.)"
            : "Long-press inside the box and tap Paste.",
        detail: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
      });
    }
  }

  function clear() {
    audioRef.current?.pause();
    setStatus("idle");
    changeText("");
    setError(null);
  }

  async function share() {
    if (!audio) return;
    const url = audio.url;
    const name = audio.blob.type === "audio/wav" ? "audio.wav" : "audio.mp3";
    const file = new File([audio.blob], name, { type: audio.blob.type });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
  }

  const loading = status === "loading";
  const hasText = segments.length > 0;
  const ready = audio?.key === audioKey;

  return (
    <main>
      <header>
        <h1>Read Aloud</h1>
      </header>

      <div className="actions">
        <button className="secondary" onClick={paste}>
          <span aria-hidden="true">📋</span> Paste
        </button>
        <button className="secondary" onClick={clear} disabled={!text}>
          <span aria-hidden="true">✖</span> Clear
        </button>
      </div>

      <textarea
        ref={textRef}
        dir="auto"
        rows={8}
        value={text}
        onChange={(e) => changeText(e.target.value)}
        placeholder="Paste the WhatsApp message here…"
        aria-label="Text to read aloud"
      />

      {text && !hasText && (
        <small className="note" role="status">
          Nothing to read: links, emoji and symbols are skipped.
        </small>
      )}

      <button className="primary" onClick={listen} disabled={!hasText || loading} aria-busy={loading}>
        <span aria-live="polite">
          {loading ? (
            <>
              <span aria-hidden="true">⏳</span> Preparing…{progress.total > 1 && ` ${progress.done}/${progress.total}`}
            </>
          ) : status === "playing" ? (
            <>
              <span aria-hidden="true">⏹</span> Stop
            </>
          ) : (
            <>
              <span aria-hidden="true">▶</span> Listen
            </>
          )}
        </span>
      </button>

      {ready && !loading && (
        <button className="secondary wide" onClick={share}>
          <span aria-hidden="true">📤</span> Send audio
        </button>
      )}

      {error && (
        <div className="error" role="alert">
          <p>{error.friendly}</p>
          {error.detail && <small>{error.detail}</small>}
        </div>
      )}

      <audio
        ref={audioRef}
        controls={ready}
        hidden={!ready}
        onPlay={() => setStatus("playing")}
        onPause={() => setStatus((s) => (s === "loading" ? s : "idle"))}
        onEnded={() => setStatus("idle")}
      />

      {ready && audio?.backup && !loading && <small className="note">Read with the backup voice.</small>}

      <details>
        <summary>
          <span aria-hidden="true">⚙</span> Change backup voice
        </summary>
        {voicesError && (
          <p className="note">
            Couldn't load the voice list, so the default voices are used. <small>({voicesError})</small>
          </p>
        )}
        {langs.map((lang) => (
          <label key={lang}>
            {LANGUAGES[lang]}
            <select value={voiceFor(lang)} onChange={(e) => pickVoice(lang, e.target.value)}>
              {voices
                .filter((v) => v.Locale === lang)
                .map((v) => (
                  <option key={v.ShortName} value={v.ShortName}>
                    {v.ShortName.replace(`${v.Locale}-`, "").replace(/Neural$/, "")} ({v.Gender})
                  </option>
                ))}
            </select>
          </label>
        ))}
      </details>
    </main>
  );
}
