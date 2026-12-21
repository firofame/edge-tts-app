// Readers for sites whose template we know, fetched directly instead of through Jina Reader.
// Jina's free tier limits by IP, and Workers share IPs, so it often answers 429; a direct fetch has no such limit.

import { readX } from "./x";

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// WordPress: the story is the <p> elements directly inside div.entry-content, so the series box,
// ads and related-stories list (other tags) are skipped.
function wordpress(html: string): { title: string; markdown: string } | null {
  const start = html.indexOf('<div class="entry-content"');
  if (start === -1) return null;
  // End at the ads marker, else the related list; with neither (indexOf -1) read to the end of the page.
  let end = html.indexOf("<!-- mf-ads:after_content_banner", start);
  if (end === -1) end = html.indexOf("yarpp-related", start);
  const body = html.slice(start, end === -1 ? undefined : end);
  const paras = [...body.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)].map((m) => text(m[1])).filter(Boolean);
  const title = text(/<h1[^>]*class="entry-title"[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "");
  return paras.length ? { title, markdown: paras.join("\n\n") } : null;
}

const SITES: Record<string, (html: string) => { title: string; markdown: string } | null> = {
  "kambimalayalamkathakal.com": wordpress,
};

export function siteReader(url: string) {
  const host = URL.parse(url)?.hostname.replace(/^www\./, "");
  return host ? SITES[host] : undefined;
}

// Returns null when the site is unknown or the page can't be read, so the caller falls back to Jina.
// `complete` marks a reader whose result is the whole text however short (a single post), so it isn't retried via Jina.
export async function readSite(url: string): Promise<{ title: string; markdown: string; complete?: boolean } | null> {
  const x = await readX(url);
  if (x) return { ...x, complete: true };
  const parse = siteReader(url);
  if (!parse) return null;
  try {
    const res = await fetch(url, { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    return parse(await res.text());
  } catch {
    return null;
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function text(html: string): string {
  return html
    .replace(/<a[^>]*__cf_email__[\s\S]*?<\/a>/g, "") // Cloudflare's hidden email placeholder
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
    .replace(/&(\w+);/g, (m, n) => NAMED[n] ?? m)
    .trim();
}
