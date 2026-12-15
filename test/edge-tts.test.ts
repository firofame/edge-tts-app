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

  // Edge sends audio at a few times real time: a long part streams for longer than the timeout.
  it("keeps waiting while audio is still arriving", async () => {
    vi.useFakeTimers();
    try {
      const ws = fakeSocket();
      mockUpgrade(ws);
      const result = synthesize("long text", "en-US-AriaNeural");
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      for (let i = 0; i < 6; i++) {
        await vi.advanceTimersByTimeAsync(10_000);
        ws.emit("message", audioFrame([i]));
      }
      ws.emit("message", "Path:turn.end\r\n\r\n");
      expect((await result).size).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out when the service goes quiet", async () => {
    vi.useFakeTimers();
    try {
      const ws = fakeSocket();
      mockUpgrade(ws);
      const result = synthesize("hi", "en-US-AriaNeural");
      const failed = expect(result).rejects.toThrow(/no data/);
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      ws.emit("message", audioFrame([1]));
      await vi.advanceTimersByTimeAsync(20_001);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a part that never finishes, even while data keeps arriving", async () => {
    vi.useFakeTimers();
    try {
      const ws = fakeSocket();
      mockUpgrade(ws);
      const result = synthesize("hi", "en-US-AriaNeural");
      const failed = expect(result).rejects.toThrow(/took longer/);
      await vi.waitFor(() => expect(ws.send).toHaveBeenCalledTimes(2));
      for (let i = 0; i < 31; i++) {
        ws.emit("message", audioFrame([i]));
        await vi.advanceTimersByTimeAsync(10_000);
      }
      await failed;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
