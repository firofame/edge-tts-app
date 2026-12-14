import { afterEach, describe, expect, it, vi } from "vitest";
import { ArticleError, MAX_ARTICLE_CHARS, articleUrl, extract, parse, stripMarkdown, truncate } from "../worker/article";

describe("articleUrl", () => {
  it("finds a single link with a short caption", () => {
    expect(articleUrl("Great post\nhttps://example.com/post")).toBe("https://example.com/post");
  });
  it("drops trailing punctuation and unbalanced brackets", () => {
    expect(articleUrl("see https://example.com/post.")).toBe("https://example.com/post");
    expect(articleUrl("(https://example.com/post)")).toBe("https://example.com/post");
    expect(articleUrl("https://en.wikipedia.org/wiki/Foo_(bar)")).toBe("https://en.wikipedia.org/wiki/Foo_(bar)");
  });
  it("ignores text with no link, several links, or a long caption", () => {
    expect(articleUrl("hello")).toBeNull();
    expect(articleUrl("https://a.com https://b.com")).toBeNull();
    expect(articleUrl("x".repeat(301) + " https://a.com/p")).toBeNull();
  });
});

describe("parse and stripMarkdown", () => {
  it("reads Jina's title and content", () => {
    expect(parse("Title: Hi\nURL Source: x\n\nMarkdown Content:\n# Body")).toEqual({ title: "Hi", markdown: "# Body" });
    expect(parse("plain")).toEqual({ title: "", markdown: "plain" });
  });
  it("turns markdown into plain prose", () => {
    const md = "# Title\n\n![img](a.png)\nSome **bold** and [a link](http://x).\n\n- item\n> quote\n\n---\n`code`";
    expect(stripMarkdown(md)).toBe("Title\n\nSome bold and a link.\n\nitem\nquote\n\ncode");
  });
});

describe("truncate", () => {
  it("ends on a sentence boundary near the limit", () => {
    const text = "Sentence. ".repeat(MAX_ARTICLE_CHARS / 5);
    const out = truncate(text);
    expect(out.length).toBeLessThanOrEqual(MAX_ARTICLE_CHARS);
    expect(out.endsWith(".")).toBe(true);
  });
});

describe("extract", () => {
  afterEach(() => vi.unstubAllGlobals());
  const long = "Words here. ".repeat(50);

  it("returns the article", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`Title: T\nMarkdown Content:\n${long}`)));
    const a = await extract("https://example.com/p");
    expect(a.title).toBe("T");
    expect(a.truncated).toBe(false);
    expect(a.content).toBe(long.trim());
  });

  it("retries short pages with the browser engine and keeps the longer one", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) =>
      new Response((init.headers as Record<string, string>)["X-Engine"] ? long : "Just a moment...")
    );
    vi.stubGlobal("fetch", fetch);
    const a = await extract("https://example.com/p", "key");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((fetch.mock.calls[0][1].headers as Record<string, string>).Authorization).toBe("Bearer key");
    expect(a.content).toBe(long.trim());
  });

  it("explains blocked pages", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 403 })));
    const err = await extract("https://example.com/p").catch((e) => e);
    expect(err).toBeInstanceOf(ArticleError);
    expect(err.message).toMatch(/paywalled/);
  });

  it("explains network failures", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("boom"))));
    await expect(extract("https://example.com/p")).rejects.toThrow(/Could not reach/);
  });
});
