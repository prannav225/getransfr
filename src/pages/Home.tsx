import { Header } from "@/components/layout/Header";
import { useDevices } from "@/hooks/useDevices";
import { useFileTransfer } from "@/hooks/useFileTransfer";
import { TransferProgress } from "../components/files/TransferProgress";
import { FileTransferModal } from "@/components/modals/FileTransferModal";
import { SettingsModal } from "@/components/modals/SettingsModal";
import {
  TransferHistoryModal,
  TransferHistoryItem,
} from "@/components/modals/TransferHistoryModal";
import { lazy, Suspense, useEffect, useState, useRef } from "react";
import {
  FileMetadata,
  FileSystemHandle,
  FileSystemFileHandle,
  FileSystemDirectoryHandle,
} from "@/types/transfer";
const AnimatedBackground = lazy(() =>
  import("@/components/layout/AnimatedBackground").then((m) => ({
    default: m.AnimatedBackground,
  }))
);
import toast from "react-hot-toast";
import { motion, AnimatePresence } from "framer-motion";
const SendView = lazy(() =>
  import("@/components/views/SendView").then((m) => ({ default: m.SendView }))
);
const ReceiveView = lazy(() =>
  import("@/components/views/ReceiveView").then((m) => ({
    default: m.ReceiveView,
  }))
);
import { BottomNav } from "@/components/navigation/BottomNav";
import { useClipboard } from "@/hooks/useClipboard";
import { TextTransferModal } from "@/components/modals/TextTransferModal";
import { useHaptics } from "@/hooks/useHaptics";
import { useWakeLock } from "@/hooks/useWakeLock";
import { eventBus, EVENTS } from "@/utils/events";
import { addToHistory } from "@/utils/history";
import { takeSharedFiles } from "@/services/sharedFiles";

declare global {
  interface Window {
    showSaveFilePicker?: (options?: unknown) => Promise<FileSystemFileHandle>;
    showDirectoryPicker?: (
      options?: unknown
    ) => Promise<FileSystemDirectoryHandle>;
    launchQueue?: {
      setConsumer: (
        callback: (launchParams: { files: FileSystemFileHandle[] }) => void
      ) => void;
    };
  }
}

interface IncomingFileRequest {
  peerId?: string;
  files: FileMetadata[];
  handleAccept: (handle?: FileSystemHandle | null) => void;
  handleDecline: () => void;
}

/** Above this size, received files are streamed to a user-chosen folder. */
const STREAM_TO_DISK_THRESHOLD = 100 * 1024 * 1024;

export function Home() {
  const { currentDevice, connectedDevices, updateDeviceName, randomizeAvatar, refreshDevices, isRefreshing } = useDevices();
  const connectedDevicesRef = useRef(connectedDevices);
  useEffect(() => {
    connectedDevicesRef.current = connectedDevices;
  }, [connectedDevices]);

  const { shareText, retrieveClipboard } = useClipboard();
  const {
    selectedFiles,
    isLoadingFiles,
    handleFileSelect,
    handleSendFiles,
    isSending,
    isPreparing,
    progress,
    cancelTransfer,
    setSelectedFiles,
  } = useFileTransfer();
  const { triggerHaptic } = useHaptics();
  const {
    requestWakeLock: requestReceiverWakeLock,
    releaseWakeLock: releaseReceiverWakeLock,
  } = useWakeLock();

  const [activeTab, setActiveTab] = useState<"receive" | "send">("receive");
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [transferHistory, setTransferHistory] = useState<TransferHistoryItem[]>(() => {
    try {
      const saved = localStorage.getItem("transfer_history");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [textModal, setTextModal] = useState<{
    isOpen: boolean;
    mode: "send" | "receive";
    text: string;
    deviceName: string;
    targetSocketId?: string;
  }>({
    isOpen: false,
    mode: "send",
    text: "",
    deviceName: "",
  });

  const [fileTransferRequest, setFileTransferRequest] =
    useState<IncomingFileRequest | null>(null);
  // Mirrors fileTransferRequest so event handlers can see whether a prompt is open
  const pendingRequestRef = useRef<IncomingFileRequest | null>(null);
  const closeFileRequest = () => {
    pendingRequestRef.current = null;
    setFileTransferRequest(null);
  };

  const acceptFileRequest = (request: IncomingFileRequest) => {
    const total = request.files.reduce((acc, f) => acc + f.size, 0);
    closeFileRequest();
    // Big transfers are streamed straight to a folder the user picks, so they
    // don't have to fit in memory. Must run inside the click (user gesture).
    if (total >= STREAM_TO_DISK_THRESHOLD && window.showDirectoryPicker) {
      window
        .showDirectoryPicker({ mode: "readwrite", id: "getransfr-downloads", startIn: "downloads" })
        .then((dir) => request.handleAccept(dir as unknown as FileSystemHandle))
        .catch((err: unknown) => {
          // Picker dismissed or blocked: fall back to regular downloads
          if ((err as DOMException)?.name !== "AbortError") {
            console.warn("[Receive] Folder picker failed, using downloads", err);
          }
          request.handleAccept(null);
        });
      return;
    }
    request.handleAccept(null);
  };

  const handleClearHistory = () => {
    setTransferHistory([]);
    localStorage.removeItem("transfer_history");
  };

  const handleTabChange = (tab: "receive" | "send") => {
    setActiveTab(tab);
    triggerHaptic("light");
    if (tab === "receive") {
      requestReceiverWakeLock();
    } else {
      releaseReceiverWakeLock();
    }
  };

  const handleFileRemove = (index: number) => {
    triggerHaptic("medium");
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleClipboardClick = async (to: string) => {
    const data = await retrieveClipboard();
    const device = connectedDevices.find((d) => d.socketId === to);

    if (!data || (data.type === "text" && typeof data.content === "string")) {
      setTextModal({
        isOpen: true,
        mode: "send",
        text: typeof data?.content === "string" ? data.content : "",
        deviceName: device?.name || "Unknown Device",
        targetSocketId: to,
      });
    }
  };

  // Event Listeners for Transfer Events
  useEffect(() => {
    const handleTransferRequest = (data: IncomingFileRequest) => {
      // One prompt at a time: politely decline anything that arrives meanwhile
      if (pendingRequestRef.current) {
        data.handleDecline();
        toast("Declined a second transfer request while one was open");
        return;
      }
      pendingRequestRef.current = data;
      setFileTransferRequest(data);
    };

    const handleTextReceived = (data: { from: string; fromName?: string; text: string }) => {
      const sender =
        data.fromName ||
        connectedDevicesRef.current.find((d) => d.socketId === data.from)?.name ||
        "Nearby device";
      setTextModal({
        isOpen: true,
        mode: "receive",
        text: data.text,
        deviceName: sender,
      });
    };

    const handleTransferComplete = (data: { peerId: string; files: FileMetadata[] }) => {
      const peer = connectedDevicesRef.current.find((d) => d.socketId === data.peerId);
      const peerName = peer?.name || "Unknown Device";
      if (data.files && Array.isArray(data.files)) {
        data.files.forEach((file) => {
          addToHistory({
            fileName: file.name,
            fileSize: file.size,
            peerName,
            isSent: false,
            mimeType: file.type
          });
        });
      }
    };

    const unsub1 = eventBus.on(EVENTS.FILE_TRANSFER_REQUEST, handleTransferRequest);
    const unsub2 = eventBus.on(EVENTS.TEXT_TRANSFER_REQUEST, handleTextReceived);
    const unsub3 = eventBus.on(EVENTS.FILE_TRANSFER_COMPLETE, handleTransferComplete);

    return () => {
      unsub1();
      unsub2();
      unsub3();
    };
  }, []);

  // Files arriving from the OS share sheet (Web Share Target) or from
  // "Open with Getransfr" (File Handling API) go straight to the Send tab.
  useEffect(() => {
    const loadIntoSend = (files: File[]) => {
      if (files.length === 0) return;
      setSelectedFiles(files);
      setActiveTab("send");
      toast.success(
        `${files.length} file${files.length > 1 ? "s" : ""} ready to send`
      );
    };

    const params = new URLSearchParams(window.location.search);
    if (params.has("share-target") || params.has("share-error")) {
      if (params.has("share-error")) {
        toast.error("Couldn't receive the shared files");
      } else {
        takeSharedFiles()
          .then(loadIntoSend)
          .catch((err) => console.error("[Share] Failed to read shared files", err));
      }
      // Drop the marker so a reload doesn't re-trigger it
      params.delete("share-target");
      params.delete("share-error");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        window.location.pathname + (query ? `?${query}` : "") + window.location.hash
      );
    }

    window.launchQueue?.setConsumer(async ({ files: handles }) => {
      if (!handles?.length) return;
      try {
        const files = await Promise.all(handles.map((h) => h.getFile()));
        loadIntoSend(files);
      } catch (err) {
        console.error("[FileHandler] Failed to open launched files", err);
      }
    });
  }, [setSelectedFiles]);

  useEffect(() => {
    const handleHistoryUpdate = () => {
      try {
        const saved = localStorage.getItem("transfer_history");
        if (saved) setTransferHistory(JSON.parse(saved));
      } catch {
        // Corrupt history in storage; keep what's on screen
      }
    };
    window.addEventListener("transfer_history_updated", handleHistoryUpdate);
    return () => window.removeEventListener("transfer_history_updated", handleHistoryUpdate);
  }, []);

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-background text-foreground flex flex-col font-sans select-none">
      <Suspense fallback={null}>
        <AnimatedBackground />
      </Suspense>

      {/* Modals & Sheets */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        currentDevice={currentDevice}
        onUpdateDeviceName={updateDeviceName}
        onRandomizeAvatar={randomizeAvatar}
      />

      <TransferHistoryModal
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        history={transferHistory}
        onClearHistory={handleClearHistory}
      />

      <AnimatePresence>
        {fileTransferRequest && (
          <FileTransferModal
            files={fileTransferRequest.files}
            onConfirm={() => acceptFileRequest(fileTransferRequest)}
            onCancel={() => {
              fileTransferRequest.handleDecline();
              closeFileRequest();
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {textModal.isOpen && (
          <div className="fixed inset-0 z-[101]">
            <TextTransferModal
              mode={textModal.mode}
              deviceName={textModal.deviceName}
              initialText={textModal.text}
              onAction={(text) => {
                if (
                  textModal.mode === "send" &&
                  textModal.targetSocketId &&
                  text
                ) {
                  shareText(textModal.targetSocketId, text);
                }
              }}
              onClose={() =>
                setTextModal((prev) => ({ ...prev, isOpen: false }))
              }
            />
          </div>
        )}
      </AnimatePresence>

      {/* Main Layout Container */}
      <div className="relative z-10 h-full w-full">
        {/* Scrollable Content Layer — extends full height, behind header */}
        <div className="h-full overflow-y-auto custom-scrollbar bg-background">
          <div className="min-h-full flex flex-col pt-14 pb-28 w-full max-w-4xl mx-auto">
            {/* View Container */}
            <div className="flex-1 relative w-full">
              <Suspense
                fallback={
                  <div className="w-full h-48 bg-card/50 rounded-2xl animate-pulse" />
                }
              >
                <AnimatePresence mode="wait">
                  <motion.div
                    key={activeTab}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -10 }}
                    transition={{ duration: 0.2 }}
                    className="w-full h-full"
                  >
                    {activeTab === "send" ? (
                      <SendView
                        currentDevice={currentDevice}
                        connectedDevices={connectedDevices}
                        handleSendFiles={handleSendFiles}
                        onClipboardClick={handleClipboardClick}
                        selectedFiles={selectedFiles}
                        isLoadingFiles={isLoadingFiles}
                        handleFileSelect={handleFileSelect}
                        handleFileRemove={handleFileRemove}
                        onClearAll={() => {
                          triggerHaptic("medium");
                          setSelectedFiles([]);
                          toast.success("Selection cleared");
                        }}
                        isSending={isSending}
                        onRefreshDevices={refreshDevices}
                        isRefreshing={isRefreshing}
                      />
                    ) : (
                      <ReceiveView currentDevice={currentDevice} />
                    )}
                  </motion.div>
                </AnimatePresence>
              </Suspense>
            </div>
          </div>
        </div>
      </div>

      {/* Header — fixed overlay, floats above scrollable content */}
      <Header
        activeTab={activeTab}
        onOpenHistory={() => setIsHistoryOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
      />

      {/* Floating Bottom Navigation */}
      <BottomNav activeTab={activeTab} onTabChange={handleTabChange} />

      <TransferProgress
        progress={progress}
        isSending={isSending}
        isPreparing={isPreparing}
        onCancel={cancelTransfer || undefined}
      />
    </div>
  );
}
