// X (Twitter) posts and threads, via the free fxtwitter API: x.com needs a login, and Jina Reader is blocked there.
// A thread is every post by the author in the conversation: replies to the first post (a "fan" thread)
// and replies to replies (a chain), so each of the author's replies is fetched in turn to find its own replies.

const API = "https://api.fxtwitter.com/2/conversation/";
const HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "mobile.x.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com"]);
// Each fetch is a Worker subrequest (50 on the free plan), and long threads rarely pass this many replies-of-replies.
const MAX_FETCHES = 20;
// fxtwitter answers 401 without a User-Agent, and a Worker's fetch sends none.
const USER_AGENT = "tts-telegram-bot/1.0";

type Post = { id: string; text: string; author: { screen_name: string } };
type Conversation = { status?: Post; thread?: Post[]; replies?: Post[] };

export function xPostId(url: string): string | null {
  const u = URL.parse(url);
  if (!u || !HOSTS.has(u.hostname.replace(/^www\./, ""))) return null;
  return /^\/[^/]+\/status(?:es)?\/(\d+)/.exec(u.pathname)?.[1] ?? null;
}

async function conversation(id: string): Promise<Conversation | null> {
  try {
    const res = await fetch(API + id, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(20_000) });
    return res.ok ? ((await res.json()) as Conversation) : null;
  } catch {
    return null;
  }
}

// Null when the post can't be read, so the caller falls back to Jina.
export async function readX(url: string): Promise<{ title: string; markdown: string } | null> {
  const id = xPostId(url);
  if (!id) return null;
  const first = await conversation(id);
  const author = first?.status?.author.screen_name;
  if (!first || !author) return null;
  const posts = new Map<string, Post>();
  const queue: string[] = [];
  const add = (c: Conversation) => {
    for (const p of [...(c.thread ?? []), c.status, ...(c.replies ?? [])]) {
      if (p?.author.screen_name !== author || posts.has(p.id)) continue;
      posts.set(p.id, p);
      queue.push(p.id);
    }
  };
  add(first);
  const seen = new Set([id]);
  for (let fetches = 1; fetches < MAX_FETCHES && queue.length; ) {
    const next = queue.shift()!;
    if (seen.has(next)) continue;
    seen.add(next);
    fetches++;
    const c = await conversation(next);
    if (c) add(c);
  }
  // Post ids grow with time, so sorting by id gives the order they were written.
  const ordered = [...posts.values()].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  const markdown = ordered
    .map((p) => p.text.replace(/https?:\/\/\S+/g, "").trim())
    .filter(Boolean)
    .join("\n\n");
  return markdown ? { title: "", markdown } : null;
}
