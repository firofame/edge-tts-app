import { readSite } from "./sites";

// Readable article text from a URL, via the Jina Reader service (strips navigation, headers and footers).
const READER_URL = "https://r.jina.ai/";
export const MAX_ARTICLE_CHARS = 40_000;
const CONTENT_MARKER = "Markdown Content:\n";
const SENTENCE_END = /[.!?।]\s|\n/g;

export class ArticleError extends Error {}

// A message with one link and at most a short caption (e.g. a shared "Title\nURL") is an article request.
// Longer text that merely contains a link is read as text.
const MAX_CAPTION_CHARS = 300;
export function articleUrl(text: string): string | null {
  const urls = text.match(/https?:\/\/\S+/g);
  if (urls?.length !== 1) return null;
  if (text.replace(urls[0], "").trim().length > MAX_CAPTION_CHARS) return null;
  // Sentence punctuation after a link ("see https://x.com/post.") is not part of it; ")" only when unbalanced.
  let url = urls[0].replace(/[.,;:!?'"]+$/, "");
  if (url.endsWith(")") && !url.includes("(")) url = url.slice(0, -1).replace(/[.,;:!?'"]+$/, "");
  return url;
}

export function parse(body: string): { title: string; markdown: string } {
  const at = body.indexOf(CONTENT_MARKER);
  if (at === -1) return { title: "", markdown: body };
  const title = /^Title: (.*)$/m.exec(body.slice(0, at))?.[1]?.trim() ?? "";
  return { title, markdown: body.slice(at + CONTENT_MARKER.length) };
}

// Markdown to plain prose suitable for speech.
export function stripMarkdown(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ") // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links keep their text
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "") // headings
    .replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, " ") // horizontal rules
    .replace(/`{1,3}/g, " ")
    .replace(/\*+|_+/g, " ")
    .replace(/^[ \t]*>[ \t]?/gm, "") // blockquotes
    .replace(/^[ \t]*[-*+][ \t]+/gm, "") // list bullets
    .replace(/[ \t]+/g, " ")
    .replace(/^[ \t]+|[ \t]+$/gm, "") // spaces at line ends, e.g. left by removed marks
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Cut to MAX_ARTICLE_CHARS, ending on a sentence boundary when one is nearby.
export function truncate(text: string): string {
  const window = text.slice(0, MAX_ARTICLE_CHARS);
  let cut = -1;
  for (const m of window.matchAll(SENTENCE_END)) cut = m.index + 1;
  return (cut > MAX_ARTICLE_CHARS / 2 ? window.slice(0, cut) : window).trimEnd();
}

// Less than this is often a bot-check page or just the headline, not the article.
const MIN_ARTICLE_CHARS = 300;

export async function extract(url: string, apiKey?: string): Promise<{ title: string; content: string; truncated: boolean }> {
  const site = await readSite(url);
  if (site) {
    const content = stripMarkdown(site.markdown);
    if (content && (site.complete || content.length >= MIN_ARTICLE_CHARS)) return finish(site.title, content);
  }
  const article = await read(url, apiKey, false);
  if (article.content.length >= MIN_ARTICLE_CHARS) return article;
  // Retry past Jina's cache with a full browser, which gets through bot checks such as Cloudflare's.
  // Keep the longer result, so a genuinely short article is still read.
  console.warn("short article, retrying with browser", new URL(url).host, article.content.length);
  const retry = await read(url, apiKey, true).catch(() => article);
  return retry.content.length > article.content.length ? retry : article;
}

async function read(url: string, apiKey: string | undefined, browser: boolean) {
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  if (browser) Object.assign(headers, { "X-No-Cache": "true", "X-Engine": "browser" });
  let res!: Response;
  try {
    // Without a key Jina limits by IP, which Workers share, so a 429 often clears within seconds.
    for (const wait of [3, 10, 20, 0]) {
      res = await fetch(READER_URL + url, { headers, signal: AbortSignal.timeout(60_000) });
      if (res.status !== 429 || !wait) break;
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  } catch {
    throw new ArticleError("Could not reach the article service. Please try again later.");
  }
  if (res.status === 429) throw new ArticleError("Article service rate limit reached. Please try again later.");
  if ([401, 403, 451].includes(res.status)) throw new ArticleError("Could not read this page. It may be paywalled, private, or blocked.");
  if (!res.ok) throw new ArticleError("Could not read this page. It may be unavailable or unsupported.");
  const body = await res.text();
  if (!body.trim()) throw new ArticleError("The article service returned an empty page.");
  const { title, markdown } = parse(body);
  const content = stripMarkdown(markdown);
  if (!content) throw new ArticleError("No readable article text found on this page.");
  return finish(title, content);
}

function finish(title: string, content: string) {
  const truncated = content.length > MAX_ARTICLE_CHARS;
  return { title, content: truncated ? truncate(content) : content, truncated };
}
