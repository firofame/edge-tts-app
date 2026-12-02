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

const SAMPLE = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ\nപരമകാരുണികനും കരുണാനിധിയുമായ അല്ലാഹുവിന്റെ നാമത്തിൽ.";

function loadVoiceByLocale(): Partial<Record<Lang, string>> {
  try {
    return JSON.parse(localStorage.getItem(VOICE_BY_LOCALE_KEY) || "{}");
  } catch {
    return {};
  }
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

export default function App() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [picked, setPicked] = useState(loadVoiceByLocale);
  const [text, setText] = useState(SAMPLE);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    fetch("/api/voices")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`voices: HTTP ${r.status}`))))
      .then((d: { voices: Voice[] }) =>
        setVoices(d.voices.filter((v) => v.Locale in LANGUAGES).sort((a, b) => a.ShortName.localeCompare(b.ShortName)))
      )
      .catch((e) => setError(String(e.message ?? e)));
  }, []);

  useEffect(() => () => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
  }, [audioUrl]);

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
  const detected = useMemo(() => [...new Set(segments.map((s) => s.lang))], [segments]);

  async function speak() {
    if (!segments.length) return;
    setError(null);
    setProgress({ done: 0, total: segments.length });
    const parts: Blob[] = new Array(segments.length);
    let next = 0;
    let done = 0;
    try {
      const worker = async () => {
        while (next < segments.length) {
          const i = next++;
          const seg = segments[i];
          try {
            parts[i] = await synthesize(seg.text, voiceFor(seg.lang));
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new Error(`Part ${i + 1} (${LANGUAGES[seg.lang]}): ${msg}`);
          }
          setProgress({ done: ++done, total: segments.length });
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, segments.length) }, worker));
      // Every part is MP3 in the same format, so the files can simply be joined.
      setAudioUrl(URL.createObjectURL(new Blob(parts, { type: "audio/mpeg" })));
      requestAnimationFrame(() => audioRef.current?.play());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProgress(null);
    }
  }

  const busy = progress !== null;

  return (
    <main>
      <h1>Edge TTS</h1>

      <div className="row">
        {langs.map((lang) => (
          <label key={lang} className={detected.includes(lang) ? "active" : undefined}>
            {LANGUAGES[lang]} voice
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
      </div>

      <textarea
        dir="auto"
        rows={10}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) speak();
        }}
        placeholder="Type or paste text in Arabic, Malayalam or English…"
      />

      <p className="muted">
        {segments.length
          ? `Detected ${detected.map((l) => LANGUAGES[l]).join(" + ")} · ${segments.length} part${segments.length > 1 ? "s" : ""}`
          : "No Arabic, Malayalam or English text found"}
      </p>

      <div className="row">
        <button onClick={speak} disabled={busy || !segments.length || !voices.length}>
          {busy ? `Generating ${progress?.done}/${progress?.total}…` : "Speak"}
        </button>
        {audioUrl && !busy && (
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
