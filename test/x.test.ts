import { afterEach, describe, expect, it, vi } from "vitest";
import { extract } from "../worker/article";
import { readX, xPostId } from "../worker/x";

const post = (id: string, text: string, by = "me") => ({ id, text, author: { screen_name: by } });
afterEach(() => vi.unstubAllGlobals());

describe("x threads", () => {
  it("finds the post id on X hosts only", () => {
    expect(xPostId("https://x.com/a/status/123?s=19")).toBe("123");
    expect(xPostId("https://mobile.twitter.com/a/status/9/photo/1")).toBe("9");
    expect(xPostId("https://x.com/a")).toBeNull();
    expect(xPostId("https://example.com/a/status/1")).toBeNull();
  });

  it("collects the author's fan and chained replies in order, skipping others", async () => {
    const convs: Record<string, object> = {
      "10": { status: post("10", "one https://t.co/x"), thread: [post("10", "one")], replies: [post("30", "three"), post("11", "spam", "other"), post("20", "two")] },
      "20": { status: post("20", "two"), replies: [post("40", "four")] },
      "30": { status: post("30", "three"), replies: [] },
      "40": { status: post("40", "four"), replies: [] },
    };
    const fetch = vi.fn(async (u: string) => Response.json(convs[u.split("/").pop()!]));
    vi.stubGlobal("fetch", fetch);
    expect((await readX("https://x.com/me/status/10"))!.markdown).toBe("one\n\ntwo\n\nthree\n\nfour");
    expect(fetch).toHaveBeenCalledTimes(4);
    expect((fetch.mock.calls[0] as unknown[])[1]).toMatchObject({ headers: { "User-Agent": expect.any(String) } });
  });

  it("reads a single short post without falling back to Jina", async () => {
    const fetch = vi.fn(async () => Response.json({ status: post("5", "short") }));
    vi.stubGlobal("fetch", fetch);
    expect((await extract("https://x.com/me/status/5")).content).toBe("short");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("returns null when the API fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    expect(await readX("https://x.com/me/status/5")).toBeNull();
  });
});
