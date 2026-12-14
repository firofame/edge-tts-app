import { describe, expect, it } from "vitest";
import { HttpError, friendlyFailure, joinWav, post, runAll } from "../src/audio";
import { wav } from "../worker/gemini-tts";

describe("runAll", () => {
  it("keeps results in order and limits concurrency", async () => {
    let running = 0;
    let peak = 0;
    let done = 0;
    const out = await runAll(
      [30, 10, 20, 5, 1],
      async (ms, i) => {
        peak = Math.max(peak, ++running);
        await new Promise((r) => setTimeout(r, ms));
        running--;
        return i;
      },
      () => done++,
      2
    );
    expect(out).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
    expect(done).toBe(5);
  });

  it("rejects on the first failure and starts nothing after it", async () => {
    const started: number[] = [];
    await expect(
      runAll(
        [0, 1, 2, 3, 4],
        async (i) => {
          started.push(i);
          if (i === 1) throw new Error("boom");
          return i;
        },
        undefined,
        1
      )
    ).rejects.toThrow("boom");
    expect(started).toEqual([0, 1]);
  });

  it("handles an empty list", async () => {
    expect(await runAll([], async () => 1)).toEqual([]);
  });
});

describe("joinWav", () => {
  it("joins samples under one header with the right sizes", async () => {
    const a = wav([new Uint8Array([1, 2, 3, 4])], 24000);
    const b = wav([new Uint8Array([5, 6])], 24000);
    const joined = new Uint8Array(await (await joinWav([a, b])).arrayBuffer());
    const view = new DataView(joined.buffer);
    expect(joined.length).toBe(44 + 6);
    expect(view.getUint32(4, true)).toBe(36 + 6);
    expect(view.getUint32(40, true)).toBe(6);
    expect([...joined.subarray(44)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("returns a single part unchanged", async () => {
    const a = wav([new Uint8Array([1, 2])], 24000);
    expect(await joinWav([a])).toBe(a);
  });
});

describe("post", () => {
  const fake = (res: Response) => (async () => res) as unknown as typeof fetch;

  it("returns the audio", async () => {
    const blob = await post("/x", {}, fake(new Response(new Uint8Array([1, 2]), { headers: { "Content-Type": "audio/mpeg" } })));
    expect(blob.size).toBe(2);
  });

  it("throws the server's message with the status", async () => {
    const err = await post("/x", {}, fake(Response.json({ error: { message: "too many requests" } }, { status: 429 }))).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.message).toBe("too many requests");
    expect(err.status).toBe(429);
  });

  it("falls back to the status when the body isn't JSON", async () => {
    await expect(post("/x", {}, fake(new Response("oops", { status: 500 })))).rejects.toThrow("HTTP 500");
  });

  it("refuses an empty answer", async () => {
    await expect(post("/x", {}, fake(new Response(new Uint8Array())))).rejects.toThrow("empty audio");
  });
});

describe("friendlyFailure", () => {
  it("says when the phone is offline", () => {
    expect(friendlyFailure(new Error("x"), false)).toMatch(/offline/);
  });
  it("spots network errors, also when wrapped", () => {
    expect(friendlyFailure(new Error("part 1", { cause: new TypeError("Failed to fetch") }))).toMatch(/connect/);
  });
  it("spots rate limits", () => {
    expect(friendlyFailure(new HttpError("too many requests", 429))).toMatch(/wait a minute/);
  });
  it("falls back to a generic message", () => {
    expect(friendlyFailure(new HttpError("bad", 502))).toBe("Couldn't read it. Please try again.");
  });
});
