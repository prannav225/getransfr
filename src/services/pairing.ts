import { socket } from "@/services/socket";
import { forgetPair, pairTokens, savePair } from "@/services/pairStore";

type Ack = { ok: boolean; error?: string; [k: string]: unknown };

const ERRORS: Record<string, string> = {
  "invalid-code": "That code is wrong or has expired",
  "own-code": "That's this device's own code",
  "rate-limited": "Too many tries. Wait a minute and try again",
  "too-many-pairs": "Too many paired devices",
  "not-connected": "Not connected to the server yet",
  timeout: "The server didn't answer. Check your connection",
};

export const pairErrorMessage = (code?: string) => ERRORS[code || ""] || "Pairing failed";

function ask(event: string, payload?: unknown): Promise<Ack> {
  return new Promise((resolve) => {
    if (!socket.connected) return resolve({ ok: false, error: "not-connected" });
    const timer = setTimeout(() => resolve({ ok: false, error: "timeout" }), 10_000);
    const done = (res: Ack) => {
      clearTimeout(timer);
      resolve(res || { ok: false });
    };
    if (payload === undefined) socket.emit(event, done);
    else socket.emit(event, payload, done);
  });
}

/** Asks the server for a 6-digit code to show to the other person. */
export async function createPairCode(): Promise<{ code: string; expiresAt: number }> {
  const res = await ask("pair-create");
  if (!res.ok) throw new Error(pairErrorMessage(res.error));
  return { code: res.code as string, expiresAt: res.expiresAt as number };
}

export function cancelPairCode() {
  if (socket.connected) socket.emit("pair-cancel");
}

/** Enters a code shown on the other device. Resolves with the peer's name. */
export async function joinPair(code: string): Promise<string> {
  const res = await ask("pair-join", { code: code.replace(/\D/g, "") });
  if (!res.ok) throw new Error(pairErrorMessage(res.error));
  savePair(res.peerId as string, res.peerName as string, res.token as string);
  return (res.peerName as string) || "device";
}

export function unpair(peerId: string) {
  forgetPair(peerId);
  if (socket.connected) {
    socket.emit("unpair", { peerId });
    socket.emit("pair-sync", pairTokens());
  }
}
