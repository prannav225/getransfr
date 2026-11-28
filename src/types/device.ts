export interface Device {
  id: string;
  name: string;
  avatar: string;
  socketId: string;
  ip?: string;
  /** On the same network as this device */
  nearby?: boolean;
  /** Paired with this device (reachable from any network) */
  paired?: boolean;
}