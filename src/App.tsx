import { useEffect, useMemo, useRef, useState } from "react";

type Voice = { ShortName: string; FriendlyName: string; Locale: string; Gender: string };

const DEFAULT_VOICE = "ar-SA-HamedNeural";
const LOCALES: Record<string, string> = {
  "ar-SA": "Arabic (Saudi Arabia)",
  "en-US": "English (US)",
  "ml-IN": "Malayalam",
};
const VOICE_KEY = "edge-tts:voice";
const VOICE_BY_LOCALE_KEY = "edge-tts:voice-by-locale";

function loadVoicePref() {
  try {
    return localStorage.getItem(VOICE_KEY) || DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

function loadVoiceByLocale(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(VOICE_BY_LOCALE_KEY) || "{}");
  } catch {
    return {};
  }
}

// Guess the language from the script most of the letters are written in.
// Edge voices only read their own script, so this keeps text and voice matched.
const SCRIPTS: [string, RegExp][] = [
  ["ar-SA", /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g],
  ["ml-IN", /[\u0D00-\u0D7F]/g],
  ["en-US", /[A-Za-z]/g],
];

function detectLocale(text: string): string | null {
  let best: string | null = null;
  let bestCount = 0;
  for (const [locale, re] of SCRIPTS) {
    const count = text.match(re)?.length ?? 0;
    if (count > bestCount) {
      best = locale;
      bestCount = count;
    }
  }
  return best;
}

export default function App() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [locale, setLocale] = useState("");
  const [voice, setVoice] = useState(loadVoicePref);
  const [voiceByLocale, setVoiceByLocale] = useState(loadVoiceByLocale);
  const [autoSwitched, setAutoSwitched] = useState(false);
  const [text, setText] = useState("بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ");
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    fetch("/api/voices")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`voices: HTTP ${r.status}`))))
      .then((d: { voices: Voice[] }) => {
        const list = d.voices.filter((v) => v.Locale in LOCALES).sort((a, b) => a.ShortName.localeCompare(b.ShortName));
        setVoices(list);
        const current = list.find((v) => v.ShortName === voice) ?? list.find((v) => v.ShortName === DEFAULT_VOICE);
        if (current) {
          setVoice(current.ShortName);
          setLocale(current.Locale);
        }
      })
      .catch((e) => setError(String(e.message ?? e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!locale || !voice.startsWith(`${locale}-`)) return;
    const next = { ...voiceByLocale, [locale]: voice };
    setVoiceByLocale(next);
    try {
      localStorage.setItem(VOICE_KEY, voice);
      localStorage.setItem(VOICE_BY_LOCALE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voice, locale]);

  // Follow the text: switch language when the script changes. Runs only when the
  // text (or voice list) changes, so a manual language pick isn't overridden.
  useEffect(() => {
    if (!voices.length) return;
    const detected = detectLocale(text);
    if (detected && detected !== locale && voices.some((v) => v.Locale === detected)) {
      pickLocale(detected);
      setAutoSwitched(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, voices]);

  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const locales = useMemo(() => Object.keys(LOCALES).filter((l) => voices.some((v) => v.Locale === l)), [voices]);
  const localeVoices = useMemo(() => voices.filter((v) => v.Locale === locale), [voices, locale]);

  function pickLocale(l: string) {
    setLocale(l);
    const saved = voiceByLocale[l];
    const pick =
      voices.find((v) => v.ShortName === saved) ??
      voices.find((v) => v.Locale === l && v.ShortName === DEFAULT_VOICE) ??
      voices.find((v) => v.Locale === l);
    if (pick) setVoice(pick.ShortName);
  }

  async function speak() {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
      }
      const url = URL.createObjectURL(await res.blob());
      setAudioUrl(url);
      requestAnimationFrame(() => audioRef.current?.play());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Edge TTS</h1>

      <div className="row">
        <label>
          <span>
            Language{autoSwitched && <em className="hint"> · detected from text</em>}
          </span>
          <select
            value={locale}
            onChange={(e) => {
              pickLocale(e.target.value);
              setAutoSwitched(false);
            }}
            disabled={!voices.length}
          >
            {locales.map((l) => (
              <option key={l} value={l}>
                {LOCALES[l]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Voice
          <select value={voice} onChange={(e) => setVoice(e.target.value)} disabled={!voices.length}>
            {localeVoices.map((v) => (
              <option key={v.ShortName} value={v.ShortName}>
                {v.ShortName.replace(`${v.Locale}-`, "").replace(/Neural$/, "")} ({v.Gender})
              </option>
            ))}
          </select>
        </label>
      </div>

      <textarea
        dir="auto"
        rows={8}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) speak();
        }}
        placeholder="Type text to speak…"
      />

      <div className="row">
        <button onClick={speak} disabled={busy || !text.trim()}>
          {busy ? "Generating…" : "Speak"}
        </button>
        {audioUrl && (
          <a href={audioUrl} download="speech.mp3">
            Download MP3
          </a>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      {audioUrl && <audio ref={audioRef} src={audioUrl} controls />}
    </main>
  );
}
