import { useEffect, useMemo, useRef, useState } from "react";
import { LANGUAGES, splitByLanguage, type Lang } from "./segment";

type Voice = { ShortName: string; FriendlyName: string; Locale: string; Gender: string };

const DEFAULT_VOICES: Record<Lang, string> = {
  "ar-SA": "ar-SA-HamedNeural",
  "ml-IN": "ml-IN-MidhunNeural",
  "en-US": "en-US-AvaMultilingualNeural",
};
const VOICE_BY_LOCALE_KEY = "edge-tts:voice-by-locale";
const CONCURRENCY = 3;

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

async function synthesize(text: string, voice: string): Promise<Blob> {
  const res = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  }
  return res.blob();
}

type Status = "idle" | "loading" | "playing";

export default function App() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [picked, setPicked] = useState(loadVoiceByLocale);
  const [text, setText] = useState(takeSharedText);
  const [audio, setAudio] = useState<{ url: string; blob: Blob; key: string } | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<{ friendly: string; detail?: string } | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    fetch("/api/voices")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`voices: HTTP ${r.status}`))))
      .then((d: { voices: Voice[] }) =>
        setVoices(d.voices.filter((v) => v.Locale in LANGUAGES).sort((a, b) => a.ShortName.localeCompare(b.ShortName)))
      )
      .catch((e) =>
        setError({ friendly: "Couldn't connect. Please check the internet connection.", detail: String(e.message ?? e) })
      );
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
  // Audio is reused while the text and voices stay the same.
  const audioKey = useMemo(
    () => JSON.stringify(segments.map((s) => [voiceFor(s.lang), s.text])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [segments, picked, voices]
  );

  // New text or voice: stop the old audio so the big button means "Listen" again.
  useEffect(() => {
    const el = audioRef.current;
    if (el && !el.paused) el.pause();
  }, [audioKey]);

  async function generate(): Promise<string | null> {
    if (audio?.key === audioKey) return audio.url;
    setStatus("loading");
    setProgress({ done: 0, total: segments.length });
    const parts: Blob[] = new Array(segments.length);
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < segments.length) {
        const i = next++;
        const seg = segments[i];
        try {
          parts[i] = await synthesize(seg.text, voiceFor(seg.lang));
        } catch (e) {
          throw new Error(`part ${i + 1} (${LANGUAGES[seg.lang]}): ${e instanceof Error ? e.message : e}`);
        }
        setProgress({ done: ++done, total: segments.length });
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, segments.length) }, worker));
    } catch (e) {
      setStatus("idle");
      setError({
        friendly: "Couldn't read it. Please try again.",
        detail: e instanceof Error ? e.message : String(e),
      });
      return null;
    }
    // Every part is MP3 in the same format, so the files can simply be joined.
    const blob = new Blob(parts, { type: "audio/mpeg" });
    const url = URL.createObjectURL(blob);
    setAudio({ url, blob, key: audioKey });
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
    } catch {
      setStatus("idle");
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
        setText(clip);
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
    setText("");
    setError(null);
  }

  async function share() {
    if (!audio) return;
    const url = audio.url;
    const file = new File([audio.blob], "audio.mp3", { type: "audio/mpeg" });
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
    a.download = "audio.mp3";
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
          📋 Paste
        </button>
        <button className="secondary" onClick={clear} disabled={!text}>
          ✖ Clear
        </button>
      </div>

      <textarea
        ref={textRef}
        dir="auto"
        rows={8}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste the WhatsApp message here…"
      />

      <button className="primary" onClick={listen} disabled={!hasText || loading || !voices.length}>
        {loading
          ? `⏳ Preparing… ${progress.total > 1 ? `${progress.done}/${progress.total}` : ""}`
          : status === "playing"
            ? "⏹ Stop"
            : "▶ Listen"}
      </button>

      {ready && !loading && (
        <button className="secondary wide" onClick={share}>
          📤 Send audio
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

      <details>
        <summary>⚙ Change voice</summary>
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
