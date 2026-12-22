import { describe, expect, it } from "vitest";
import { samples, synthesize, synthesizePcm, wav } from "../worker/gemini-tts";

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const gateway = (status: number, body: unknown) =>
  ({ fetch: async () => Response.json(body, { status }) }) as unknown as Fetcher;
const audio = (data: Uint8Array, mimeType = "audio/L16;codec=pcm;rate=24000") => ({
  candidates: [{ finishReason: "STOP", content: { parts: [{ inlineData: { mimeType, data: b64(data) } }] } }],
});

describe("wav and samples", () => {
  it("writes a 16-bit mono header that samples() reads back", async () => {
    const pcm = new Uint8Array([1, 2, 3, 4]);
    const bytes = new Uint8Array(await wav([pcm], 16000).arrayBuffer());
    expect(bytes.length).toBe(48);
    const s = samples(bytes, "audio/wav");
    expect(s.rate).toBe(16000);
    expect([...s.pcm]).toEqual([1, 2, 3, 4]);
  });

  it("reads the rate of raw PCM from the MIME type", () => {
    expect(samples(new Uint8Array([9, 9]), "audio/L16;rate=22050")).toEqual({ pcm: new Uint8Array([9, 9]), rate: 22050 });
    expect(samples(new Uint8Array([9, 9]), "audio/L16").rate).toBeNull();
  });
});

describe("synthesizePcm", () => {
  it("decodes the audio parts", async () => {
    const out = await synthesizePcm("hi", gateway(200, audio(new Uint8Array([1, 2, 3, 4]), "audio/L16;rate=16000")));
    expect(out.rate).toBe(16000);
    expect([...out.pcm[0]]).toEqual([1, 2, 3, 4]);
  });

  it("ends with half a second of silence so players don't clip the last word", async () => {
    const out = await synthesizePcm("hi", gateway(200, audio(new Uint8Array([1, 2]), "audio/L16;rate=16000")));
    const tail = out.pcm.at(-1)!;
    expect(tail.length).toBe(16000); // 8,000 samples of 2 bytes
    expect(tail.every((b) => b === 0)).toBe(true);
  });

  it("returns a WAV", async () => {
    const blob = await synthesize("hi", gateway(200, audio(new Uint8Array([1, 2]))));
    expect(blob.type).toBe("audio/wav");
    expect(blob.size).toBe(46 + 24000); // header, samples, trailing silence
  });

  it("throws on HTTP errors, blocks, cut-off audio and missing audio", async () => {
    await expect(synthesizePcm("hi", gateway(503, { error: { message: "overloaded" } }))).rejects.toThrow(/HTTP 503 overloaded/);
    await expect(synthesizePcm("hi", gateway(200, { promptFeedback: { blockReason: "OTHER" } }))).rejects.toThrow(/no answer \(OTHER\)/);
    await expect(synthesizePcm("hi", gateway(200, { candidates: [{ finishReason: "MAX_TOKENS" }] }))).rejects.toThrow(/cut short/);
    const partial = audio(new Uint8Array([1, 2]));
    partial.candidates[0].finishReason = "OTHER"; // stopped early, with part of the audio
    await expect(synthesizePcm("hi", gateway(200, partial))).rejects.toThrow(/cut short \(OTHER\)/);
    await expect(synthesizePcm("hi", gateway(200, { candidates: [{ finishReason: "STOP", content: { parts: [] } }] }))).rejects.toThrow(
      /no audio \(STOP\)/
    );
  });
});
