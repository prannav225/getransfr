// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetPair, getPairs, onPairsChange, pairTokens, renamePair, savePair } from "@/services/pairStore";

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

describe("pair store", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));

  it("saves, replaces, renames and forgets pairs", () => {
    const seen = vi.fn();
    const off = onPairsChange(seen);
    savePair("peer-1", "Sis", "t1");
    savePair("peer-1", "Sis phone", "t2");
    savePair("peer-2", undefined, "t3");
    expect(pairTokens()).toEqual([
      { peerId: "peer-1", token: "t2" },
      { peerId: "peer-2", token: "t3" },
    ]);
    expect(getPairs()[1].peerName).toBe("Paired device");

    renamePair("peer-1", "Sister");
    expect(getPairs()[0].peerName).toBe("Sister");

    forgetPair("peer-1");
    expect(getPairs().map((p) => p.peerId)).toEqual(["peer-2"]);
    expect(seen).toHaveBeenCalledTimes(5);
    off();
  });

  it("ignores corrupt storage", () => {
    localStorage.setItem("pairedDevices", "{not json");
    expect(getPairs()).toEqual([]);
    localStorage.setItem("pairedDevices", JSON.stringify([{ peerId: 1 }, null, { peerId: "a", token: "b" }]));
    expect(pairTokens()).toEqual([{ peerId: "a", token: "b" }]);
  });
});
