// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToHistory } from "@/utils/history";

/** Minimal Storage; Node's own global `localStorage` can shadow the DOM one. */
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => Array.from(data.keys())[i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

describe("transfer history", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
  });

  it("prepends entries and notifies listeners", () => {
    const listener = vi.fn();
    window.addEventListener("transfer_history_updated", listener);

    addToHistory({ fileName: "a.txt", fileSize: 1, peerName: "P", isSent: true });
    addToHistory({ fileName: "b.txt", fileSize: 2, peerName: "P", isSent: false });

    const saved = JSON.parse(localStorage.getItem("transfer_history")!);
    expect(saved.map((i: { fileName: string }) => i.fileName)).toEqual(["b.txt", "a.txt"]);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
