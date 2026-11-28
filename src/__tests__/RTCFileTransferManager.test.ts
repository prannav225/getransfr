// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import RTCFileTransferManager from "@/services/rtc/RTCFileTransferManager";

/** Captures the names of files the manager "downloads" via <a download>. */
function captureDownloads() {
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  return names;
}

describe("RTCFileTransferManager (receiver, in-memory path)", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("saves folder files whose metadata name includes the path", async () => {
    const downloads = captureDownloads();
    const mgr = new RTCFileTransferManager();
    await mgr.initializeReceiver("peer", [
      { name: "photos/a.jpg", size: 3, type: "image/jpeg" },
    ]);
    await mgr.addChunk("peer", new Uint8Array([1, 2, 3]).buffer);
    await mgr.saveFile("peer", "photos/a.jpg");
    expect(downloads).toEqual(["a.jpg"]);
  });

  it("still saves when an older sender reports only the base name", async () => {
    const downloads = captureDownloads();
    const mgr = new RTCFileTransferManager();
    await mgr.initializeReceiver("peer", [{ name: "docs/b.txt", size: 1, type: "text/plain" }]);
    await mgr.addChunk("peer", new Uint8Array([1]).buffer);
    await mgr.saveFile("peer", "b.txt");
    expect(downloads).toEqual(["b.txt"]);
  });

  it("downloads empty files too", async () => {
    const downloads = captureDownloads();
    const mgr = new RTCFileTransferManager();
    await mgr.initializeReceiver("peer", [{ name: "empty.txt", size: 0, type: "text/plain" }]);
    // No chunks arrive for an empty file; the manager needs a queue to exist
    await mgr.addChunk("peer", new ArrayBuffer(0));
    await mgr.saveFile("peer", "empty.txt");
    expect(downloads).toEqual(["empty.txt"]);
  });
});

describe("RTCFileTransferManager (sender)", () => {
  it("rejects an in-flight send when the transfer is cleaned up", async () => {
    // A worker that never answers, so the send would otherwise hang forever
    class SilentWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      postMessage() {}
      terminate = vi.fn();
    }
    vi.stubGlobal("Worker", SilentWorker);

    const channel = {
      readyState: "open",
      bufferedAmount: 0,
      bufferedAmountLowThreshold: 0,
      onbufferedamountlow: null,
      send: vi.fn(),
    } as unknown as RTCDataChannel;

    const mgr = new RTCFileTransferManager();
    const file = new File([new Uint8Array(10)], "x.bin");
    mgr.initializeSender("peer", [file], {
      onProgress: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
      onCancel: vi.fn(),
    });

    const sending = mgr.sendFile("peer", file, channel);
    mgr.cleanup("peer");
    await expect(sending).rejects.toThrow("Transfer cancelled");
    vi.unstubAllGlobals();
  });
});
