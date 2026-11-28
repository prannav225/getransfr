import { Socket } from "socket.io-client";
import { getIceServers } from "../socket";

// WebRTC Stats interfaces for type safety
interface RTCTransportStats extends RTCStats {
  selectedCandidatePairId: string;
}

interface RTCIceCandidatePairStats extends RTCStats {
  localCandidateId: string;
  remoteCandidateId: string;
}

interface RTCIceCandidateStats extends RTCStats {
  candidateType: string;
}

class RTCConnectionManager {
  private peerConnections: Map<string, RTCPeerConnection> = new Map();
  private pendingCandidates: Map<string, RTCIceCandidateInit[]> = new Map();
  /**
   * Connections whose initial offer the caller sends explicitly. Creating the
   * data channel also fires `negotiationneeded`; answering that too produced a
   * second, conflicting offer ("order of m-lines ... doesn't match").
   */
  private explicitOffers = new WeakSet<RTCPeerConnection>();
  private socket: Socket;

  constructor(socket: Socket) {
    this.socket = socket;
  }

  createPeerConnection(peerId: string): RTCPeerConnection {
    // Only close if it's a completely new session request, but for renegotiation we might want to check existence?
    // Actually, createPeerConnection is usually called when we initiate a FRESH session.
    // For re-use, we should use getPeerConnection.
    // But if the caller insists on create, we close old.
    this.closePeerConnection(peerId);

    const peerConnection = new RTCPeerConnection({
      iceServers: getIceServers(),
      iceCandidatePoolSize: 10,
    });

    this.setupPeerConnectionListeners(peerConnection, peerId);
    this.peerConnections.set(peerId, peerConnection);
    return peerConnection;
  }

  private setupPeerConnectionListeners(pc: RTCPeerConnection, peerId: string) {
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        // console.log('Sending ICE candidate to:', peerId);
        this.socket.emit("rtc-ice-candidate", {
          to: peerId,
          candidate: event.candidate,
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      console.log(`[RTC] ICE State (${peerId}):`, pc.iceConnectionState);
      if (
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed"
      ) {
        this.detectConnectionType(peerId);
      }
      if (
        pc.iceConnectionState === "failed" ||
        pc.iceConnectionState === "disconnected"
      ) {
        console.warn(
          `[RTC] Connection ${pc.iceConnectionState}, triggering Smart Retry...`
        );
        // Debounce restart
        setTimeout(() => {
          if (
            pc.iceConnectionState === "failed" ||
            pc.iceConnectionState === "disconnected"
          ) {
            this.triggerIceRestart(peerId);
          }
        }, 2000);
      }
    };

    pc.onnegotiationneeded = async () => {
      console.log(`[RTC] Negotiation needed for ${peerId} (signalingState: ${pc.signalingState})`);
      if (this.explicitOffers.has(pc) || pc.signalingState !== "stable") return;
      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this.socket.emit("rtc-offer", { to: peerId, offer });
      } catch (err) {
        console.error("[RTC] Negotiation failed:", err);
      }
    };
  }

  private connectionTypes: Map<string, "direct" | "relay"> = new Map();

  private async detectConnectionType(peerId: string) {
    const pc = this.peerConnections.get(peerId);
    if (!pc) return;

    try {
      const stats = await pc.getStats();
      let selectedPairId: string | null = null;

      stats.forEach((report) => {
        if (
          report.type === "transport" &&
          "selectedCandidatePairId" in report
        ) {
          selectedPairId =
            (report as RTCTransportStats).selectedCandidatePairId || null;
        }
      });

      if (selectedPairId) {
        const selectedPair = stats.get(selectedPairId);
        if (selectedPair && "localCandidateId" in selectedPair) {
          const pairStats = selectedPair as RTCIceCandidatePairStats;
          const localCandidateId = pairStats.localCandidateId;
          const remoteCandidateId = pairStats.remoteCandidateId;

          const localCandidate = localCandidateId
            ? stats.get(localCandidateId)
            : null;
          const remoteCandidate = remoteCandidateId
            ? stats.get(remoteCandidateId)
            : null;

          const isRelay =
            (localCandidate as RTCIceCandidateStats)?.candidateType ===
              "relay" ||
            (remoteCandidate as RTCIceCandidateStats)?.candidateType ===
              "relay";

          console.log(
            `[RTC] Connection type for ${peerId}: ${
              isRelay ? "RELAY" : "DIRECT"
            }`
          );

          this.connectionTypes.set(peerId, isRelay ? "relay" : "direct");
        }
      }
    } catch (err) {
      console.warn("[RTC] Failed to detect connection type:", err);
    }
  }

  public getConnectionType(peerId: string): "direct" | "relay" | "unknown" {
    return this.connectionTypes.get(peerId) || "unknown";
  }

  public async triggerIceRestart(peerId: string): Promise<void> {
    const pc = this.peerConnections.get(peerId);
    if (!pc) return;

    console.log(`[RTC] Initiating ICE Restart for ${peerId}`);
    try {
      // Force restart
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      this.socket.emit("rtc-offer", { to: peerId, offer });
    } catch (error) {
      console.error("[RTC] ICE Restart failed:", error);
    }
  }

  async addIceCandidate(peerId: string, candidate: RTCIceCandidateInit): Promise<void> {
    const pc = this.peerConnections.get(peerId);
    if (pc && pc.remoteDescription && pc.remoteDescription.type) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.error(`[RTC] Error adding ICE candidate for ${peerId}:`, err);
      }
    } else {
      if (!this.pendingCandidates.has(peerId)) {
        this.pendingCandidates.set(peerId, []);
      }
      this.pendingCandidates.get(peerId)!.push(candidate);
      console.log(`[RTC] Buffered ICE candidate for ${peerId} (queue length: ${this.pendingCandidates.get(peerId)!.length})`);
    }
  }

  async drainPendingIceCandidates(peerId: string): Promise<void> {
    const pc = this.peerConnections.get(peerId);
    const candidates = this.pendingCandidates.get(peerId);
    if (pc && candidates && candidates.length > 0) {
      this.pendingCandidates.delete(peerId);
      console.log(`[RTC] Draining ${candidates.length} buffered ICE candidates for ${peerId}`);
      for (const candidate of candidates) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.error(`[RTC] Error applying buffered ICE candidate for ${peerId}:`, err);
        }
      }
    }
  }

  /** The caller will create and send the offer itself (see explicitOffers). */
  markExplicitOffer(pc: RTCPeerConnection): void {
    this.explicitOffers.add(pc);
  }

  getPeerConnection(peerId: string): RTCPeerConnection | undefined {
    return this.peerConnections.get(peerId);
  }

  closePeerConnection(peerId: string): void {
    const peerConnection = this.peerConnections.get(peerId);
    if (peerConnection) {
      console.log("Closing peer connection for:", peerId);
      peerConnection.close();
      this.peerConnections.delete(peerId);
      this.connectionTypes.delete(peerId);
      this.pendingCandidates.delete(peerId);
    }
  }
}

export default RTCConnectionManager;
