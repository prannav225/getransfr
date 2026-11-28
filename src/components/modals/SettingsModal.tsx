import { useState } from "react";
import { X, Shield, Coffee, RefreshCw, Smartphone, Bell, Link2 } from "lucide-react";
import { usePairs } from "@/hooks/usePairs";
import { unpair } from "@/services/pairing";
import { PairDeviceModal } from "@/components/modals/PairDeviceModal";
import { Device } from "@/types/device";
import toast from "react-hot-toast";
import { Link } from "wouter";

declare const __APP_VERSION__: string;

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentDevice: Device | null;
  onUpdateDeviceName?: (newName: string) => void;
  onRandomizeAvatar?: () => void;
}

export function SettingsModal({
  isOpen,
  onClose,
  currentDevice,
  onUpdateDeviceName,
  onRandomizeAvatar,
}: SettingsModalProps) {
  const [isEditingName, setIsEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(currentDevice?.name || "Titanium Eclipse");
  const pairs = usePairs();
  const [pairOpen, setPairOpen] = useState(false);
  const notificationsSupported = typeof Notification !== "undefined";
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | "unsupported"
  >(notificationsSupported ? Notification.permission : "unsupported");

  const enableNotifications = async () => {
    if (!notificationsSupported) return;
    try {
      const result = await Notification.requestPermission();
      setNotificationPermission(result);
      if (result === "granted") toast.success("Snippet notifications enabled");
      else if (result === "denied") toast.error("Notifications are blocked in your browser settings");
    } catch {
      toast.error("Couldn't enable notifications");
    }
  };

  if (!isOpen) return null;

  const deviceName = currentDevice?.name || "Titanium Eclipse";
  const deviceId = currentDevice?.id || "4f92ff75";
  const avatarUrl =
    currentDevice?.avatar ||
    `https://api.dicebear.com/7.x/bottts/svg?seed=${deviceName}`;

  const handleSaveName = () => {
    if (nameInput.trim() && onUpdateDeviceName) {
      onUpdateDeviceName(nameInput.trim());
      toast.success("Device name updated!");
    }
    setIsEditingName(false);
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200 cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md bg-card border border-border/50 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh] cursor-default"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border/30">
          <h2 className="text-lg font-bold text-foreground">Settings & Profile</h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar">
          {/* YOUR DEVICE IDENTITY */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Your Device Identity
            </h3>
            <div className="p-4 rounded-2xl bg-secondary/60 border border-border/30 flex items-center gap-4">
              <div className="relative shrink-0 group">
                <img
                  src={avatarUrl}
                  alt={deviceName}
                  className="w-16 h-16 rounded-2xl object-cover bg-card border border-border/40 shadow-sm"
                />
                <button
                  onClick={onRandomizeAvatar}
                  className="absolute -bottom-1 -right-1 p-1.5 rounded-full bg-[#D97757] text-white shadow-md hover:scale-110 active:scale-90 transition-all border-2 border-background"
                  title="Randomize & Change Avatar"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex-1 min-w-0">
                {isEditingName ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleSaveName()}
                      className="w-full px-2 py-1 rounded-lg bg-card border border-primary text-sm font-bold text-foreground focus:outline-none"
                      autoFocus
                    />
                    <button
                      onClick={handleSaveName}
                      className="px-2 py-1 bg-primary text-primary-foreground text-xs font-bold rounded-lg"
                    >
                      Save
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <h4 className="text-base font-bold text-foreground truncate">
                      {deviceName}
                    </h4>
                    <button
                      onClick={() => setIsEditingName(true)}
                      className="text-xs text-primary hover:underline font-semibold"
                    >
                      Edit
                    </button>
                  </div>
                )}
                <p className="text-xs text-muted-foreground">
                  ID: {deviceId.substring(0, 8)}
                </p>
              </div>
            </div>
          </div>

          {/* PAIRED DEVICES */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Paired Devices
              </h3>
              <button onClick={() => setPairOpen(true)} className="text-xs text-primary font-semibold hover:underline">
                + Pair a device
              </button>
            </div>
            <div className="rounded-2xl bg-secondary/60 border border-border/30 divide-y divide-border/20 overflow-hidden">
              {pairs.length === 0 ? (
                <div className="p-4 flex items-center gap-3">
                  <Link2 className="w-5 h-5 text-primary shrink-0" />
                  <p className="text-xs text-muted-foreground">
                    Nearby devices show up automatically. Pair with a device on another network to send to it
                    from anywhere.
                  </p>
                </div>
              ) : (
                pairs.map((p) => (
                  <div key={p.peerId} className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold text-foreground truncate">{p.peerName}</h4>
                      <p className="text-xs text-muted-foreground">
                        Paired {new Date(p.pairedAt).toLocaleDateString()}
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        if (window.confirm(`Unpair ${p.peerName}? You'll stop seeing each other when you're on different networks.`)) {
                          unpair(p.peerId);
                          toast.success(`Unpaired ${p.peerName}`);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg border border-border/40 text-xs font-bold text-muted-foreground hover:text-destructive hover:border-destructive/40 transition-colors"
                    >
                      Unpair
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* NOTIFICATIONS */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Notifications
            </h3>
            <div className="rounded-2xl bg-secondary/60 border border-border/30 p-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Bell className="w-5 h-5 text-primary" />
                <div>
                  <h4 className="text-sm font-bold text-foreground">Snippet alerts</h4>
                  <p className="text-xs text-muted-foreground">
                    {notificationPermission === "granted"
                      ? "On: you'll be notified when this tab is in the background"
                      : notificationPermission === "denied"
                      ? "Blocked in browser settings"
                      : notificationPermission === "unsupported"
                      ? "Not supported in this browser"
                      : "Get notified about snippets while the tab is hidden"}
                  </p>
                </div>
              </div>
              {notificationPermission === "default" && (
                <button
                  onClick={enableNotifications}
                  className="px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition-opacity"
                >
                  Enable
                </button>
              )}
            </div>
          </div>

          {/* LEGAL & COMPLIANCE */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Legal & Compliance
            </h3>
            <div className="rounded-2xl bg-secondary/60 border border-border/30 divide-y divide-border/20 overflow-hidden">
              <Link href="/privacy" onClick={onClose}>
                <div className="p-4 flex items-center justify-between hover:bg-secondary transition-colors cursor-pointer">
                  <div className="flex items-center gap-3">
                    <Shield className="w-5 h-5 text-primary" />
                    <div>
                      <h4 className="text-sm font-bold text-foreground">Privacy Policy</h4>
                      <p className="text-xs text-muted-foreground">
                        Local-first & WebRTC zero-knowledge
                      </p>
                    </div>
                  </div>
                </div>
              </Link>
            </div>
          </div>

          {/* SUPPORT & ABOUT */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Support & About
            </h3>
            <div className="rounded-2xl bg-secondary/60 border border-border/30 p-4 space-y-4">
              {/* Buy Me a Coffee Button */}
              <Link href="/support" onClick={onClose}>
                <div className="p-3.5 rounded-xl bg-primary text-primary-foreground flex items-center justify-between font-bold text-sm shadow-sm hover:opacity-90 transition-all cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <Coffee className="w-5 h-5" />
                    <span>Support Development</span>
                  </div>
                  <span className="text-xs font-normal opacity-90">Buy me a coffee ☕</span>
                </div>
              </Link>

              <div className="border-t border-border/20 pt-3 flex items-center justify-between text-xs text-muted-foreground">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-primary" />
                  <span>Getransfr Web & Mobile</span>
                </div>
                <span>Version {__APP_VERSION__.split('+')[0]} (Production)</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <PairDeviceModal isOpen={pairOpen} onClose={() => setPairOpen(false)} />
    </div>
  );
}
