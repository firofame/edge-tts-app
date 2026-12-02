import { useEffect, useMemo, useRef, useState } from "react";

type Voice = { ShortName: string; FriendlyName: string; Locale: string; Gender: string };

const DEFAULT_VOICE = "ar-SA-HamedNeural";
const LOCALES: Record<string, string> = {
  "ar-SA": "Arabic (Saudi Arabia)",
  "en-US": "English (US)",
  "ml-IN": "Malayalam",
};
const VOICE_KEY = "edge-tts:voice";

function loadVoicePref() {
  try {
    return localStorage.getItem(VOICE_KEY) || DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

export default function App() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [locale, setLocale] = useState("");
  const [voice, setVoice] = useState(loadVoicePref);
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
    try {
      localStorage.setItem(VOICE_KEY, voice);
    } catch {
      /* ignore */
    }
  }, [voice]);

  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

  const locales = useMemo(() => Object.keys(LOCALES).filter((l) => voices.some((v) => v.Locale === l)), [voices]);
  const localeVoices = useMemo(() => voices.filter((v) => v.Locale === locale), [voices, locale]);

  function pickLocale(l: string) {
    setLocale(l);
    const first = voices.find((v) => v.Locale === l);
    if (first) setVoice(first.ShortName);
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
          Language
          <select value={locale} onChange={(e) => pickLocale(e.target.value)} disabled={!voices.length}>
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
