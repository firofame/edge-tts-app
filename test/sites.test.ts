import { afterEach, describe, expect, it, vi } from "vitest";
import { extract } from "../worker/article";
import { readSite, siteReader } from "../worker/sites";

const story = "ഒരു വാക്യം. ".repeat(40);
const page = `<html><h1 class="entry-title" itemprop="headline">Part &#8211; 6</h1>
<div class="entry-content" itemprop="text"><section id="story-parts"><header><h3>This story is part of a series</h3></header></section>
<p>${story}</p><p>&#8220;Hi&#8221; &amp; bye<br />next</p><p>Mail <a href="/cdn-cgi/l/email-protection" class="__cf_email__">[email&#160;protected]</a> me</p>
<!-- mf-ads:after_content_banner --><iframe src="ad"></iframe><div class='yarpp yarpp-related'><ol><li><p>Related</p></li></ol></div></div></html>`;
const url = "https://www.kambimalayalamkathakal.com/a/b/";

afterEach(() => vi.unstubAllGlobals());

describe("site readers", () => {
  it("reads only the story paragraphs of a known site", () => {
    const r = siteReader(url)!(page)!;
    expect(r.title).toBe("Part – 6");
    expect(r.markdown).toContain("“Hi” & bye\nnext");
    expect(r.markdown).toContain("Mail  me");
    expect(r.markdown).not.toMatch(/series|Related|protected/);
  });

  it("ignores unknown sites", async () => {
    expect(siteReader("https://example.com/p")).toBeUndefined();
    expect(await readSite("https://example.com/p")).toBeNull();
    expect(siteReader("https://[bad")).toBeUndefined();
  });

  it("skips non-<p> tags like <path> and reads to the end when no end marker", () => {
    const html = `<div class="entry-content"><svg><path d="M0"/></svg><p>One</p><p class="x">Two</p></div>`;
    expect(siteReader(url)!(html)!.markdown).toBe("One\n\nTwo");
  });

  it("extract skips Jina for a known site", async () => {
    const fetch = vi.fn(async () => new Response(page));
    vi.stubGlobal("fetch", fetch);
    const a = await extract(url);
    expect(a.title).toBe("Part – 6");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toBe(url);
  });

  it("falls back to Jina when the site refuses", async () => {
    const fetch = vi.fn(async (u: string) => (u === url ? new Response("no", { status: 403 }) : new Response(`Title: T\n\nMarkdown Content:\n${story}`)));
    vi.stubGlobal("fetch", fetch);
    const a = await extract(url);
    expect(a.title).toBe("T");
    expect(String(fetch.mock.calls[1][0])).toBe("https://r.jina.ai/" + url);
  });
});
