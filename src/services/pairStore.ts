/**
 * Devices this browser is paired with (e.g. family in another city).
 *
 * Each entry holds the token the server issued when the two devices paired.
 * It's sent back on every connect so the server lets the paired devices see
 * each other from any network. Kept in localStorage; no socket imports here so
 * socket.ts can read it for the handshake.
 */
export interface PairedDevice {
  peerId: string;
  peerName: string;
  token: string;
  pairedAt: number;
}

const KEY = "pairedDevices";
const listeners = new Set<() => void>();

function isPair(p: unknown): p is PairedDevice {
  const x = p as PairedDevice;
  return !!x && typeof x.peerId === "string" && typeof x.token === "string";
}

export function getPairs(): PairedDevice[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(raw)
      ? raw.filter(isPair).map((p) => ({ ...p, peerName: p.peerName || "Paired device" }))
      : [];
  } catch {
    return [];
  }
}

function save(pairs: PairedDevice[]) {
  localStorage.setItem(KEY, JSON.stringify(pairs));
  listeners.forEach((l) => l());
}

export function savePair(peerId: string, peerName: string | undefined, token: string) {
  const rest = getPairs().filter((p) => p.peerId !== peerId);
  save([...rest, { peerId, peerName: peerName || "Paired device", token, pairedAt: Date.now() }]);
}

export function forgetPair(peerId: string) {
  save(getPairs().filter((p) => p.peerId !== peerId));
}

/** Keeps the saved name in step with what the peer currently calls itself. */
export function renamePair(peerId: string, name: string) {
  const pairs = getPairs();
  const p = pairs.find((x) => x.peerId === peerId);
  if (p && name && p.peerName !== name) {
    p.peerName = name;
    save(pairs);
  }
}

/** What the server needs: `[{ peerId, token }]`. */
export function pairTokens() {
  return getPairs().map(({ peerId, token }) => ({ peerId, token }));
}

export function onPairsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
