import { describe, expect, it } from "vitest";
import { chunk, cleanText, splitByLanguage } from "../shared/segment";

describe("cleanText", () => {
  it("removes links, bare domains, emoji and formatting marks", () => {
    expect(cleanText("*Hello* _world_ 👋 https://example.com/x see bit.ly/abc and example.com")).toBe(
      "Hello world see and"
    );
  });

  it("keeps run-on sentences that only look like domains", () => {
    expect(cleanText("It was time.In the end")).toBe("It was time.In the end");
  });

  it("keeps ZWJ after Malayalam letters but drops it inside emoji sequences", () => {
    expect(cleanText("അവന്‍")).toBe("അവന്‍");
    expect(cleanText("hi 👨‍👩‍👧 there")).toBe("hi there");
  });

  it("tidies spaces and blank lines", () => {
    expect(cleanText("  a  \n\n\n\n  b  ")).toBe("a\n\nb");
  });
});

describe("chunk", () => {
  it("returns short text as one part", () => {
    expect(chunk("short", 10)).toEqual(["short"]);
  });

  it("prefers sentence ends, then spaces, and never exceeds the limit", () => {
    const text = "One two three. Four five six seven eight nine ten.";
    const parts = chunk(text, 20);
    expect(parts.every((p) => p.length <= 20)).toBe(true);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(text);
    expect(parts[0]).toBe("One two three.");
  });

  it("hard-cuts text with no break points", () => {
    expect(chunk("a".repeat(25), 10)).toEqual(["a".repeat(10), "a".repeat(10), "a".repeat(5)]);
  });
});

describe("splitByLanguage", () => {
  it("splits mixed Arabic, Malayalam and English into runs", () => {
    expect(splitByLanguage("السلام عليكم. നമസ്കാരം. Hello!")).toEqual([
      { lang: "ar-SA", text: "السلام عليكم." },
      { lang: "ml-IN", text: "നമസ്കാരം." },
      { lang: "en-US", text: "Hello!" },
    ]);
  });

  it("returns nothing for text with no letters", () => {
    expect(splitByLanguage("👍 123 https://x.com/y")).toEqual([]);
  });

  it("keeps leading digits with the first run", () => {
    expect(splitByLanguage("3 apples")).toEqual([{ lang: "en-US", text: "3 apples" }]);
  });

  it("chunks long runs", () => {
    const parts = splitByLanguage("word ".repeat(100), 50);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.lang === "en-US" && p.text.length <= 50)).toBe(true);
  });
});
