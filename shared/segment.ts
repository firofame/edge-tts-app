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

// Emoji, keycaps, flags, bullets, box drawing, WhatsApp formatting marks (*bold*, _italic_, ~strike~, ```mono```)
// and symbols that TTS reads out loud or stumbles on (/ \ # | ^ = + < > [ ] { } @).
// Explicit ranges instead of \p{Extended_Pictographic}, which old Android browsers can't parse.
const NOISE =
  /[\u{1F000}-\u{1FAFF}\u{E0020}-\u{E007F}\u{2190}-\u{21FF}\u{2300}-\u{23FF}\u{2460}-\u{24FF}\u{2500}-\u{27BF}\u{2900}-\u{297F}\u{2B00}-\u{2BFF}\u{2022}\u{2023}\u{2043}\u{3030}\u{303D}\u{3297}\u{3299}\u{00A9}\u{00AE}\u{203C}\u{2049}\u{2122}\u{2139}\u{FE0E}\u{FE0F}\u{20E3}*_~`/\\#|^=+<>[\]{}@]/gu;
// ZWJ/ZWNJ are kept only after a Malayalam letter (chillu letters need them); emoji sequences leave stray ones.
const JOINER = /([\s\S]?)[\u200C\u200D]/g;
const MALAYALAM_BEFORE_JOINER = /[\u0D00-\u0D7F]/;
// Links with a scheme or www., and domains followed by a path such as bit.ly/x.
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/\S*/gi;
// Bare domains without a path; lowercase TLDs only, so run-on sentences like "time.In the" are kept.
const BARE_DOMAIN = /\b(?:[A-Za-z0-9-]+\.)+(?:com|org|net|info|in|io|co|me|app|dev|ly|gl|gov|edu|sa|ae|uk|us)\b/g;

// Text as it should be spoken: no links, emoji or symbols, tidy spacing.
export function cleanText(input: string): string {
  return input
    .replace(LINK, " ")
    .replace(BARE_DOMAIN, " ")
    .replace(NOISE, " ")
    .replace(JOINER, (m, before: string) => (MALAYALAM_BEFORE_JOINER.test(before) ? m : before))
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Long runs are split so each request stays well under the upstream size limit.
const MAX_CHARS = 1000;

function langOf(ch: string): Lang | null {
  if (ARABIC.test(ch)) return "ar-SA";
  if (MALAYALAM.test(ch)) return "ml-IN";
  if (LATIN.test(ch)) return "en-US";
  return null;
}

function hasLetters(s: string) {
  for (const ch of s) if (langOf(ch)) return true;
  return false;
}

export function chunk(text: string, max = MAX_CHARS): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max);
    // Prefer a line break, then sentence end, then a space.
    let cut = Math.max(window.lastIndexOf("\n"), 0);
    if (cut < max / 2) cut = Math.max(...[".", "!", "?", "؟", "।", "۔"].map((p) => window.lastIndexOf(p))) + 1;
    if (cut < max / 2) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out.map((s) => s.trim()).filter(Boolean);
}

export function splitByLanguage(input: string, max = MAX_CHARS): Segment[] {
  const text = cleanText(input);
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
    .flatMap((r) => chunk(r.text, max).map((t) => ({ lang: r.lang, text: t })));
}
