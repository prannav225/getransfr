import { useEffect, useState } from "react";
import { X, Loader2, Link2, KeyRound } from "lucide-react";
import toast from "react-hot-toast";
import { socket } from "@/services/socket";
import { cancelPairCode, createPairCode, joinPair } from "@/services/pairing";

interface PairDeviceModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type Mode = "show" | "enter";

/**
 * Pairs this device with one on another network (e.g. family far away).
 * One side shows a 6-digit code, the other types it in. After that the two
 * devices see each other whenever both are online.
 */
export function PairDeviceModal({ isOpen, onClose }: PairDeviceModalProps) {
  const [mode, setMode] = useState<Mode>("show");
  const [code, setCode] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Get a code when showing one
  useEffect(() => {
    if (!isOpen || mode !== "show") return;
    let cancelled = false;
    setCode(null);
    setError(null);
    createPairCode()
      .then((res) => {
        if (cancelled) return;
        setCode(res.code);
        setExpiresAt(res.expiresAt);
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
      cancelPairCode();
    };
  }, [isOpen, mode, attempt]);

  // Countdown
  useEffect(() => {
    if (!code) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [code]);

  // The other person entered our code
  useEffect(() => {
    if (!isOpen) return;
    const onPaired = (p: { peerName?: string }) => {
      toast.success(`Paired with ${p?.peerName || "device"}`);
      onClose();
    };
    socket.on("paired", onPaired);
    return () => {
      socket.off("paired", onPaired);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) {
      setInput("");
      setError(null);
      setMode("show");
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const secondsLeft = Math.max(0, Math.round((expiresAt - now) / 1000));
  const expired = !!code && secondsLeft === 0;

  const submit = async () => {
    if (input.replace(/\D/g, "").length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const name = await joinPair(input);
      toast.success(`Paired with ${name}`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const tab = (m: Mode, label: string) => (
    <button
      onClick={() => setMode(m)}
      className={`flex-1 py-2 rounded-xl text-xs font-bold transition-colors ${
        mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-card border border-border/50 rounded-3xl shadow-2xl overflow-hidden cursor-default"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-border/30">
          <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
            <Link2 className="w-5 h-5 text-primary" /> Pair a device
          </h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <p className="text-xs text-muted-foreground">
            Pair once with someone on another network, like family in another city. After that you'll
            see each other whenever you're both online, and can send files from anywhere.
          </p>

          <div className="flex gap-1 p-1 rounded-2xl bg-secondary/60 border border-border/30">
            {tab("show", "Show my code")}
            {tab("enter", "Enter a code")}
          </div>

          {mode === "show" ? (
            <div className="flex flex-col items-center gap-3 py-2">
              {error ? (
                <p className="text-sm text-destructive text-center">{error}</p>
              ) : !code ? (
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
              ) : (
                <>
                  <div
                    data-testid="pair-code"
                    className={`text-4xl font-mono font-bold tracking-[0.3em] text-foreground ${expired ? "opacity-30 line-through" : ""}`}
                  >
                    {code}
                  </div>
                  {expired ? (
                    <button onClick={() => setAttempt((a) => a + 1)} className="text-xs text-primary font-semibold hover:underline">
                      Code expired. Get a new one
                    </button>
                  ) : (
                    <p className="text-xs text-muted-foreground text-center">
                      Type this code on the other device under <strong>Pair a device → Enter a code</strong>.
                      Expires in {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, "0")}.
                    </p>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="relative">
                <KeyRound className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  value={input}
                  onChange={(e) => setInput(e.target.value.replace(/[^\d ]/g, ""))}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                  placeholder="6-digit code"
                  aria-label="Pairing code"
                  autoFocus
                  className="w-full pl-9 pr-3 py-3 rounded-xl bg-secondary border border-border/40 text-lg font-mono tracking-widest text-foreground focus:outline-none focus:border-primary"
                />
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <button
                onClick={submit}
                disabled={busy || input.replace(/\D/g, "").length !== 6}
                className="w-full py-3 rounded-xl bg-primary text-primary-foreground font-bold text-sm disabled:opacity-40 flex items-center justify-center gap-2"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />} Pair
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
