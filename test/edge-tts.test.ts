// Edge TTS over a fake WebSocket (no network).
import { afterEach, describe, expect, it, vi } from "vitest";
import { synthesize } from "../worker/edge-tts";

function fakeSocket() {
  const listeners: Record<string, ((event: { data?: unknown }) => void)[]> = {};
  const ws = {
    accept() {},
    close() {},
    send: vi.fn(),
    addEventListener(type: string, fn: (event: { data?: unknown }) => void) {
      (listeners[type] ??= []).push(fn);
    },
    emit(type: string, data?: unknown) {
      for (const fn of listeners[type] ?? []) fn({ data });
    },
  };
  return ws;
}

function audioFrame(bytes: number[]): ArrayBuffer {
  const header = new TextEncoder().encode("Path:audio\r\n");
  const frame = new Uint8Array(2 + header.length + bytes.length);
  frame[0] = header.length >> 8;
  frame[1] = header.length & 0xff;
  frame.set(header, 2);
  frame.set(bytes, 2 + header.length);
  return frame.buffer;
}

function mockUpgrade(ws: ReturnType<typeof fakeSocket>) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 101, webSocket: ws })));
}

afterEach(() => vi.unstubAllGlobals());

describe("edge synthesize", () => {
  it("returns the audio once the turn ends", async () => {
    const ws = fakeSocket();
    mockUpgrade(ws);
    const result = synthesize("hi", "en-US-AriaNeural");
    await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
    ws.emit("message", audioFrame([1, 2, 3]));
    ws.emit("message", "Path:turn.end\r\n\r\n");
    ws.emit("close");
    expect((await result).size).toBe(3);
  });

  it("fails when the socket closes before the turn ends", async () => {
    const ws = fakeSocket();
    mockUpgrade(ws);
    const result = synthesize("hi", "en-US-AriaNeural");
    await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
    ws.emit("message", audioFrame([1, 2, 3]));
    ws.emit("close");
    await expect(result).rejects.toThrow(/closed before/);
  });
});
