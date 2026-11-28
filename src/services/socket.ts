import { io, Socket } from "socket.io-client";
import { forgetPair, pairTokens, savePair } from "@/services/pairStore";

let SOCKET_URL = import.meta.env.VITE_SERVER_URL;

// Deep-link fix for mobile: If we're on a network IP but URL is localhost, swap it
if (
  SOCKET_URL?.includes("localhost") &&
  window.location.hostname !== "localhost"
) {
  SOCKET_URL = SOCKET_URL.replace("localhost", window.location.hostname);
  console.log(
    "[Socket] Detected network access, adjusting server URL to:",
    SOCKET_URL
  );
}

const stored = (key: string) => {
  const v = localStorage.getItem(key);
  return v && v !== "undefined" ? v : undefined;
};

const socket = io(SOCKET_URL, {
  transports: ["polling", "websocket"], // Start with polling for better reliability behind proxies/Render
  reconnectionAttempts: 15, // Slightly more attempts
  reconnectionDelay: 1000,
  reconnectionDelayMax: 5000,
  timeout: 30000, // Increased timeout for waking up Render instances
  autoConnect: true,
  path: "/socket.io",
  // Evaluated on every (re)connect, so it always carries the latest identity.
  // clientSecret proves we own clientId (the server issues it on first connect).
  auth: (cb) =>
    cb({
      clientId: stored("deviceId"),
      clientSecret: stored("deviceSecret"),
      deviceName: stored("deviceName"),
      // Lets paired devices on other networks see us
      pairTokens: pairTokens(),
    }),
}) as Socket;

// Keep our identity in sync with what the server assigned. The server only
// sends `secret` when it issues a new one (first connect, or when the stored
// id/secret pair was rejected and we got a fresh identity).
socket.on("deviceInfo", (info: { id?: string; secret?: string }) => {
  if (!info?.id) return;
  const storedId = localStorage.getItem("deviceId");
  if (info.secret) {
    localStorage.setItem("deviceSecret", info.secret);
  } else if (storedId && storedId !== info.id) {
    // Our old id was rejected and no new secret came with the new one
    localStorage.removeItem("deviceSecret");
  }
  localStorage.setItem("deviceId", info.id);
});

// Someone entered the pairing code this device showed
socket.on("paired", (p: { peerId?: string; peerName?: string; token?: string }) => {
  if (p?.peerId && p.token) savePair(p.peerId, p.peerName, p.token);
});

// A paired device unpaired us; drop its token too
socket.on("unpaired", (p: { peerId?: string }) => {
  if (!p?.peerId) return;
  forgetPair(p.peerId);
  socket.emit("pair-sync", pairTokens());
});

// ICE servers (STUN + optional short-lived TURN) are provided by the server.
const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];
let iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
socket.on("iceServers", (servers: RTCIceServer[]) => {
  if (Array.isArray(servers) && servers.length > 0) iceServers = servers;
});
export const getIceServers = (): RTCIceServer[] => iceServers;

const reconnectPayload = () => ({
  deviceId: localStorage.getItem("deviceId"),
  secret: localStorage.getItem("deviceSecret"),
});

let reconnectAttempts = 0;

// Handle connection
socket.on("connect", () => {
  console.log("Connected to signaling server with ID:", socket.id);
  reconnectAttempts = 0;

  if (localStorage.getItem("deviceId")) {
    console.log(
      "Reconnecting with existing device ID:",
      localStorage.getItem("deviceId")
    );
    socket.emit("deviceReconnect", reconnectPayload());
  } else {
    console.log("Announcing as new device");
    socket.emit("deviceAnnounce");
  }

  // Request device list immediately after connection
  socket.emit("requestDevices");
});

// Handle reconnection
socket.on("reconnect", () => {
  console.log("Reconnected to server");
  if (localStorage.getItem("deviceId")) {
    socket.emit("deviceReconnect", reconnectPayload());
  } else {
    socket.emit("deviceAnnounce");
  }

  // Request device list immediately after reconnection
  socket.emit("requestDevices");
});

// Handle connection errors
socket.on("connect_error", (error) => {
  console.error("Signaling server connection error:", error.message);
  reconnectAttempts++;

  if (reconnectAttempts >= 10) {
    console.error("Max reconnection attempts reached, disconnecting");
    socket.disconnect();
  }
});

// Handle disconnection
socket.on("disconnect", (reason) => {
  console.log("Disconnected from signaling server. Reason:", reason);

  // If the server explicitly disconnected us, we must manually reconnect.
  // For other reasons (like transport loss), Socket.io handles it automatically.
  if (reason === "io server disconnect") {
    console.log("Server disconnected us, attempting manual reconnect in 2s...");
    setTimeout(() => {
      socket.connect();
    }, 2000);
  }
});

// Handle page visibility changes
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    console.log("Page became visible, checking connection");
    if (!socket.connected) {
      console.log("Reconnecting on visibility change");
      socket.connect();
    }

    // Request fresh device list
    socket.emit("requestDevices");
  }
});

// Handle page unload
window.addEventListener("beforeunload", () => {
  console.log("Page unloading, notifying server");
  socket.emit("deviceDisconnecting", localStorage.getItem("deviceId"));
});

export { socket };
