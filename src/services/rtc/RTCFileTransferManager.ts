import {
  FileProgress,
  FileMetadata,
  FileSystemHandle,
  FileSystemFileHandle,
} from "../../types/transfer";
import { eventBus, EVENTS } from "../../utils/events";
import {
  createUniqueFile,
  safeDirSegments,
  safeFileName,
} from "../../utils/fileNames";

// Define browser types for File System Access API if not in global
interface FileSystemWritableFileStream extends WritableStream {
  write(data: Uint8Array | Blob | string): Promise<void>;
  seek(position: number): Promise<void>;
  truncate(size: number): Promise<void>;
}

/**
 * SequentialTaskQueue
 * Ensures that file writes and closures happen in the exact order the messages arrived.
 * Uses an array-based queue to avoid massive Promise chains in memory.
 */
class SequentialTaskQueue {
  private queue: (() => Promise<void>)[] = [];
  private isProcessing = false;

  async push(task: () => Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      this.queue.push(async () => {
        try {
          await task();
          resolve();
        } catch (e) {
          reject(e);
        }
      });
      this.process();
    });
  }

  private async process() {
    if (this.isProcessing) return;
    this.isProcessing = true;
    while (this.queue.length > 0) {
      const task = this.queue.shift();
      if (task) await task();
    }
    this.isProcessing = false;
  }
}

class RTCFileTransferManager {
  private metadata: Map<string, FileMetadata[]> = new Map();
  private totalSizes: Map<string, number> = new Map();
  private sentSizes: Map<string, number> = new Map(); // Cumulative batch sent bytes
  private startTime: Map<string, number> = new Map();
  private callbacks: Map<string, FileProgress> = new Map();

  // Receiver-specific
  private chunks: Map<string, Map<string, Uint8Array[]>> = new Map();
  private fileStreams: Map<string, FileSystemWritableFileStream> = new Map();
  private dirHandles: Map<string, FileSystemHandle> = new Map();
  private currentFileIndices: Map<string, number> = new Map();
  private taskQueues: Map<string, SequentialTaskQueue> = new Map();
  /** Wakes a paused sender when acknowledgements arrive. */
  private ackWakers: Map<string, () => void> = new Map();
  private totalAcked: Map<string, number> = new Map();
  private lastReceiverUiUpdate: Map<string, number> = new Map();
  /** Aborts the in-progress send for a peer (cancel / disconnect). */
  private activeSends: Map<string, (err: Error) => void> = new Map();

  private static CHUNK_SIZE = 256 * 1024; // largest message every browser / libwebrtc accepts
  private static READ_BLOCK = 8 * 1024 * 1024; // read ahead in big blocks
  private static HIGH_WATER = 8 * 1024 * 1024; // pause above this much queued in the channel
  private static LOW_WATER = 2 * 1024 * 1024; // (Chrome closes the channel past 16 MB)
  private static MAX_UNACKED = 32 * 1024 * 1024; // don't run further ahead of the receiver

  public handleAck(peerId: string, byteLength: number): void {
    const currentAcked = (this.totalAcked.get(peerId) || 0) + byteLength;
    this.totalAcked.set(peerId, currentAcked);

    this.ackWakers.get(peerId)?.();
  }

  public initializeSender(
    peerId: string,
    files: File[],
    callbacks: FileProgress
  ): void {
    const totalSize = files.reduce((acc, f) => acc + f.size, 0);
    this.totalSizes.set(peerId, totalSize);
    this.sentSizes.set(peerId, 0);
    this.totalAcked.set(peerId, 0);
    this.callbacks.set(peerId, callbacks);
    this.startTime.set(peerId, Date.now());
    console.log(
      `[RTC] Sender initialized for peer ${peerId}. Total batch: ${totalSize} bytes`
    );
  }

  public async initializeReceiver(
    peerId: string,
    files: FileMetadata[],
    fileSystemHandle?: FileSystemHandle
  ): Promise<void> {
    const totalSize = files.reduce((acc, f) => acc + f.size, 0);
    this.totalSizes.set(peerId, totalSize);
    this.sentSizes.set(peerId, 0);
    this.metadata.set(peerId, files);
    this.currentFileIndices.set(peerId, 0);
    this.chunks.set(peerId, new Map());
    this.startTime.set(peerId, Date.now());
    this.lastReceiverUiUpdate.set(peerId, 0);

    if (fileSystemHandle) {
      try {
        if (fileSystemHandle.kind === "directory") {
          this.dirHandles.set(peerId, fileSystemHandle);
        } else if (fileSystemHandle.kind === "file" && files.length === 1) {
          this.fileStreams.set(
            peerId,
            (await (
              fileSystemHandle as unknown as FileSystemFileHandle
            ).createWritable()) as FileSystemWritableFileStream
          );
        }
      } catch (err) {
        console.error("[RTC] FS API Init Error:", err);
      }
    }
    eventBus.emit(EVENTS.FILE_TRANSFER_START, { peerId, totalSize });
    console.log(
      `[RTC] Receiver initialized for ${peerId}. Expecting ${files.length} files.`
    );
  }

  /**
   * Streams one file over the data channel as fast as the link allows.
   *
   * - Reads 8 MB blocks ahead (reading the next block while the current one
   *   is being sent), then sends them as 256 KB messages.
   * - Paces itself on the channel's own send buffer (bufferedAmount), which
   *   tracks the real network rate, and caps unacknowledged data so a slow
   *   receiver (disk, phone) isn't flooded.
   * - "file-complete" goes out right after the data: the channel is ordered,
   *   so it always arrives after the last chunk.
   */
  public sendFile(
    peerId: string,
    file: File,
    dataChannel: RTCDataChannel
  ): Promise<void> {
    const CHUNK = RTCFileTransferManager.CHUNK_SIZE;
    const READ_BLOCK = RTCFileTransferManager.READ_BLOCK;
    const HIGH_WATER = RTCFileTransferManager.HIGH_WATER;
    const MAX_UNACKED = RTCFileTransferManager.MAX_UNACKED;

    return new Promise<void>((resolveSend, rejectSend) => {
      let settled = false;
      const wakers = new Set<() => void>();
      const wakeAll = () => wakers.forEach((w) => w());

      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        this.activeSends.delete(peerId);
        this.ackWakers.delete(peerId);
        dataChannel.onbufferedamountlow = null;
        wakeAll();
        if (err) rejectSend(err);
        else resolveSend();
      };
      this.activeSends.set(peerId, (err) => finish(err));
      this.ackWakers.set(peerId, wakeAll);

      dataChannel.bufferedAmountLowThreshold = RTCFileTransferManager.LOW_WATER;
      dataChannel.onbufferedamountlow = wakeAll;

      /** Resolves once [ready] holds (re-checked on every buffer drain / ack). */
      const waitUntil = (ready: () => boolean) =>
        new Promise<void>((res) => {
          const check = () => {
            if (settled || ready()) {
              wakers.delete(check);
              res();
            }
          };
          wakers.add(check);
          check();
        });

      const batchBase = this.sentSizes.get(peerId) || 0;
      const unacked = () => batchBase + sentOffset - (this.totalAcked.get(peerId) || 0);
      let sentOffset = 0;
      let lastUiUpdate = 0;

      const readBlock = (start: number): Promise<ArrayBuffer | null> =>
        start < file.size
          ? file.slice(start, Math.min(start + READ_BLOCK, file.size)).arrayBuffer()
          : Promise.resolve(null);

      const reportProgress = (force = false) => {
        const now = Date.now();
        if (!force && now - lastUiUpdate <= 200) return;
        lastUiUpdate = now;
        const batchTotal = this.totalSizes.get(peerId) || file.size;
        const totalSent = batchBase + sentOffset;
        const progress = Math.min(100, Math.round((totalSent / batchTotal) * 100));
        const speed = totalSent / ((now - (this.startTime.get(peerId) || now)) / 1000 || 0.001);
        this.callbacks.get(peerId)?.onProgress(progress);
        eventBus.emit(EVENTS.TRANSFER_STATS_UPDATE, {
          peerId,
          speed,
          progress,
          totalSize: batchTotal,
          sentSize: totalSent,
        });
      };

      (async () => {
        let next = readBlock(0);
        while (sentOffset < file.size) {
          const block = await next;
          if (settled) return;
          if (!block || block.byteLength === 0) throw new Error("Couldn't read the file");
          const blockStart = sentOffset;
          next = readBlock(blockStart + block.byteLength); // read ahead

          for (let p = 0; p < block.byteLength; p += CHUNK) {
            if (
              dataChannel.bufferedAmount > HIGH_WATER ||
              unacked() > MAX_UNACKED
            ) {
              await waitUntil(
                () =>
                  dataChannel.readyState !== "open" ||
                  (dataChannel.bufferedAmount <= HIGH_WATER / 2 && unacked() <= MAX_UNACKED / 2)
              );
            }
            if (settled) return;
            if (dataChannel.readyState !== "open") throw new Error("Connection lost");
            const len = Math.min(CHUNK, block.byteLength - p);
            dataChannel.send(new Uint8Array(block, p, len));
            sentOffset += len;
            reportProgress();
          }
        }
        if (settled) return;
        reportProgress(true);
        dataChannel.send(
          JSON.stringify({
            type: "file-complete",
            // Must match the name sent in the metadata message,
            // which uses the relative path for folder uploads.
            name:
              (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
              file.name,
          })
        );
        this.sentSizes.set(peerId, batchBase + file.size);
        finish();
      })().catch(finish);
    });
  }

  public async addChunk(peerId: string, data: ArrayBuffer): Promise<void> {
    let queue = this.taskQueues.get(peerId);
    if (!queue) {
      queue = new SequentialTaskQueue();
      this.taskQueues.set(peerId, queue);
    }

    const chunkData = new Uint8Array(data);

    // Await the push so we can signal ACK back only after it's in the queue pipeline
    await queue.push(async () => {
      const metadata = this.metadata.get(peerId);
      const currentIdx = this.currentFileIndices.get(peerId) || 0;
      const currentFile = metadata?.[currentIdx];
      if (!currentFile) return;

      let stream = this.fileStreams.get(peerId);

      if (!stream && this.dirHandles.has(peerId)) {
        try {
          const dirHandle = this.dirHandles.get(
            peerId
          ) as unknown as FileSystemDirectoryHandle;
          if (dirHandle) {
            const handle = await this.createTargetFile(
              dirHandle,
              currentFile.name
            );
            stream =
              (await handle.createWritable()) as FileSystemWritableFileStream;
            if (stream) {
              this.fileStreams.set(peerId, stream);
            }
          }
        } catch (e) {
          console.error("[RTC] Stream open fail (nested):", e);
        }
      }

      if (stream) {
        try {
          await stream.write(chunkData);
        } catch (err) {
          console.error("[RTC] Write fail:", err);
        }
      } else {
        const peerMap = this.chunks.get(peerId);
        if (peerMap) {
          let fileChunks = peerMap.get(currentFile.name);
          if (!fileChunks) {
            fileChunks = [];
            peerMap.set(
              currentFile.name,
              fileChunks as unknown as Uint8Array[]
            );
          }
          // Memory Safety: Store as a Blob immediately.
          // Browsers can swap Blobs to disk more efficiently than Uint8Arrays.
          (fileChunks as unknown as Blob[]).push(new Blob([chunkData]));
        }
      }

      const totalBatch = this.totalSizes.get(peerId) || 1;
      const receivedNow =
        (this.sentSizes.get(peerId) || 0) + chunkData.byteLength;
      this.sentSizes.set(peerId, receivedNow);

      const progress = Math.min(
        100,
        Math.round((receivedNow / totalBatch) * 100)
      );
      const now = Date.now();
      const elapsed = (now - (this.startTime.get(peerId) || now)) / 1000;
      const speed = receivedNow / (elapsed || 0.001);

      const lastUpdate = this.lastReceiverUiUpdate.get(peerId) || 0;
      if (now - lastUpdate > 100 || progress === 100) {
        eventBus.emit(EVENTS.FILE_TRANSFER_PROGRESS, {
          peerId,
          progress,
          speed,
          receivedSize: receivedNow,
          totalSize: totalBatch,
        });
        this.lastReceiverUiUpdate.set(peerId, now);
      }
    });
  }

  public async saveFile(peerId: string, fileName: string): Promise<void> {
    const queue = this.taskQueues.get(peerId);
    if (!queue) return;

    await queue.push(async () => {
      console.log(`[RTC] Finalizing: ${fileName}`);
      const stream = this.fileStreams.get(peerId);
      const metadata = this.metadata.get(peerId);
      if (!metadata) return;

      const peerMap = this.chunks.get(peerId);
      // Chunks are keyed by the metadata entry being received; prefer it
      // over the sender-supplied name so older senders still work.
      const currentMeta = metadata[this.currentFileIndices.get(peerId) || 0];
      const key = peerMap?.has(fileName) ? fileName : currentMeta?.name;
      const fileChunks = key ? peerMap?.get(key) : undefined;
      const dirHandle = this.dirHandles.get(peerId) as unknown as
        | FileSystemDirectoryHandle
        | undefined;

      if (stream) {
        try {
          await stream.close();
        } catch (err) {
          console.error("[RTC] Save close fail:", err);
        }
        this.fileStreams.delete(peerId);
      } else if (fileChunks?.length || (!dirHandle && currentMeta?.size === 0)) {
        // In-memory path (no folder chosen, or writing to it failed)
        const blob = new Blob((fileChunks || []) as unknown as BlobPart[], {
          type: currentMeta?.type || "application/octet-stream",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = safeFileName(key || fileName);
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        // Give the browser a moment to start the download before revoking
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        if (key) peerMap?.delete(key);
      } else if (dirHandle && currentMeta) {
        // Empty file: no chunk ever opened a stream, so create it here
        try {
          const handle = await this.createTargetFile(dirHandle, currentMeta.name);
          const empty = await handle.createWritable();
          await empty.close();
        } catch (err) {
          console.error("[RTC] Failed to create empty file:", err);
        }
      }
      const nextIdx = (this.currentFileIndices.get(peerId) || 0) + 1;
      this.currentFileIndices.set(peerId, nextIdx);

      if (metadata && nextIdx >= metadata.length) {
        console.log(
          `[RTC] All ${metadata.length} files received for ${peerId}`
        );
        eventBus.emit(EVENTS.FILE_TRANSFER_COMPLETE, { peerId, files: metadata });
      }
    });
  }

  /** Creates (sub)folders for a relative path and a non-clobbering file. */
  private async createTargetFile(
    dirHandle: FileSystemDirectoryHandle,
    relativePath: string
  ): ReturnType<typeof createUniqueFile> {
    let currentDir = dirHandle;
    for (const part of safeDirSegments(relativePath)) {
      currentDir = await currentDir.getDirectoryHandle(part, { create: true });
    }
    return createUniqueFile(currentDir, safeFileName(relativePath));
  }

  public cleanup(peerId: string): void {
    this.activeSends.get(peerId)?.(new Error("Transfer cancelled"));
    this.activeSends.delete(peerId);
    const stream = this.fileStreams.get(peerId);
    if (stream) {
      stream.close().catch(() => {});
      this.fileStreams.delete(peerId);
    }
    this.chunks.delete(peerId);
    this.metadata.delete(peerId);
    this.sentSizes.delete(peerId);
    this.totalSizes.delete(peerId);
    this.taskQueues.delete(peerId);
    this.currentFileIndices.delete(peerId);
    this.dirHandles.delete(peerId);
    this.ackWakers.delete(peerId);
    this.totalAcked.delete(peerId);
    this.startTime.delete(peerId);
    this.lastReceiverUiUpdate.delete(peerId);
  }
}

export default RTCFileTransferManager;
