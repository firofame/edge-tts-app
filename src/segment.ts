export const LANGUAGES = {
  "ar-SA": "Arabic",
  "ml-IN": "Malayalam",
  "en-US": "English",
} as const;

export type Lang = keyof typeof LANGUAGES;
export type Segment = { lang: Lang; text: string };

// Edge voices only read their own script, so text is split into runs by script
// and each run is spoken by a voice for that language.
const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;
const MALAYALAM = /[ഀ-ൿ]/;
const LATIN = /[A-Za-zÀ-ɏ]/;

// Emoji, keycaps, flags and WhatsApp formatting marks (*bold*, _italic_, ~strike~, ```mono```).
const NOISE = /[\p{Extended_Pictographic}\u{FE0F}\u{20E3}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}*_~`]/gu;

// Long runs are split so each request stays well under the upstream size limit.
const MAX_CHARS = 1000;

function langOf(ch: string): Lang | null {
  if (ARABIC.test(ch)) return "ar-SA";
  if (MALAYALAM.test(ch)) return "ml-IN";
  if (LATIN.test(ch)) return "en-US";
  return null;
}

function hasLetters(s: string) {
  return /[\p{L}]/u.test(s);
}

function chunk(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > MAX_CHARS) {
    const window = rest.slice(0, MAX_CHARS);
    // Prefer a line break, then sentence end, then a space.
    let cut = Math.max(window.lastIndexOf("\n"), 0);
    if (cut < MAX_CHARS / 2) cut = Math.max(...[".", "!", "?", "؟", "।", "۔"].map((p) => window.lastIndexOf(p))) + 1;
    if (cut < MAX_CHARS / 2) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = MAX_CHARS;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out.map((s) => s.trim()).filter(Boolean);
}

export function splitByLanguage(input: string): Segment[] {
  const text = input.replace(NOISE, " ");
  const runs: Segment[] = [];
  let pending = ""; // neutral characters before the first letter

  for (const ch of text) {
    const lang = langOf(ch);
    const last = runs[runs.length - 1];
    if (lang && (!last || last.lang !== lang)) {
      runs.push({ lang, text: pending + ch });
      pending = "";
    } else if (last) {
      last.text += ch; // same script, or neutral (spaces, punctuation, digits, ZWJ)
    } else {
      pending += ch;
    }
  }

  return runs
    .map((r) => ({ lang: r.lang, text: r.text.replace(/[ \t]+/g, " ").replace(/^[\s:;,.\-–—|]+/, "").replace(/[\s:;|\-–—]+$/, "").trim() }))
    .filter((r) => hasLetters(r.text))
    .flatMap((r) => chunk(r.text).map((t) => ({ lang: r.lang, text: t })));
}
