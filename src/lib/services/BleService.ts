import { writable } from 'svelte/store';
import { BLE_GATT_UUIDS, BlePacketProtocol, type HardwareDisplayDescriptor, HARDWARE_DISPLAY_TYPES } from '../engine/BlePacketProtocol';

// Web Bluetooth Type Definitions
export interface BluetoothRemoteGATTCharacteristic {
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  readValue?(): Promise<DataView>;
}

export interface BluetoothRemoteGATTService {
  getCharacteristic(characteristic: string | number): Promise<BluetoothRemoteGATTCharacteristic>;
}

export interface BluetoothRemoteGATTServer {
  connected: boolean;
  connect(): Promise<BluetoothRemoteGATTServer>;
  disconnect(): void;
  getPrimaryService(service: string | number): Promise<BluetoothRemoteGATTService>;
}

export interface BluetoothDevice extends EventTarget {
  id: string;
  name?: string;
  gatt?: BluetoothRemoteGATTServer;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
}

export interface RequestDeviceOptions {
  filters?: Array<{ name?: string; namePrefix?: string; services?: Array<string | number> }>;
  optionalServices?: Array<string | number>;
  acceptAllDevices?: boolean;
}

export type BleStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'unsupported'
  | 'error';

export interface BleDeviceInfo {
  id?: string;
  name: string;
  batteryLevel?: number;
  hardware?: HardwareDisplayDescriptor;
}

export interface BleMetrics {
  status: BleStatus;
  device: BleDeviceInfo | null;
  packetsSent: number;
  bytesSent: number;
  lastPacketTime: number | null;
  lastError: string | null;
}

const initialMetrics: BleMetrics = {
  status: 'disconnected',
  device: null,
  packetsSent: 0,
  bytesSent: 0,
  lastPacketTime: null,
  lastError: null
};

interface NavigatorWithBluetooth {
  bluetooth?: {
    requestDevice(options: RequestDeviceOptions): Promise<BluetoothDevice>;
  };
}

export class BleService {
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
  private service: BluetoothRemoteGATTService | null = null;

  // Characteristics
  private combinedChar: BluetoothRemoteGATTCharacteristic | null = null;
  private vectorChar: BluetoothRemoteGATTCharacteristic | null = null;
  private intersectionChar: BluetoothRemoteGATTCharacteristic | null = null;
  private tbtChar: BluetoothRemoteGATTCharacteristic | null = null;
  private controlChar: BluetoothRemoteGATTCharacteristic | null = null;

  private isIntentionalDisconnect = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectTimer: any = null;

  // Concurrency guard + 20Hz BLE TX pacing (prevents Windows BLE kernel TX queue backlog)
  private isWriting = false;
  private pendingCombinedFrame: Uint8Array | null = null;
  private lastBleTxTime = 0;
  private bleTxTimer: ReturnType<typeof setTimeout> | null = null;
  private minTxIntervalMs = 50;

  setRefreshHz(hz: number): void {
    const clamped = Math.min(30, Math.max(5, Number.isFinite(hz) ? hz : 20));
    this.minTxIntervalMs = Math.round(1000 / clamped);
  }

  public metrics = writable<BleMetrics>(initialMetrics);

  constructor() {
    if (typeof navigator !== 'undefined' && !('bluetooth' in navigator)) {
      this.updateMetrics({ status: 'unsupported' });
    }
  }

  private get navBluetooth() {
    return typeof navigator !== 'undefined'
      ? (navigator as unknown as NavigatorWithBluetooth).bluetooth
      : undefined;
  }

  /**
   * Checks if the Web Bluetooth API is supported by the current browser environment.
   */
  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'bluetooth' in navigator && typeof this.navBluetooth?.requestDevice === 'function';
  }

  private updateMetrics(partial: Partial<BleMetrics>): void {
    this.metrics.update((m) => ({ ...m, ...partial }));
  }

  /**
   * Prompts the user with the native Web Bluetooth device picker and connects to the GATT server.
   */
  async connect(): Promise<boolean> {
    if (!this.isSupported() || !this.navBluetooth) {
      this.updateMetrics({
        status: 'unsupported',
        lastError: 'Web Bluetooth is not supported in this browser. Use Chrome/Edge on Android/PC or Bluefy on iOS.'
      });
      return false;
    }

    this.isIntentionalDisconnect = false;
    this.updateMetrics({ status: 'connecting', lastError: null });

    try {
      // Filter for Kilas Arahin HUD devices and ESP32 boards
      const device = await this.navBluetooth.requestDevice({
        filters: [
          { namePrefix: 'Kilas Arahin' },
          { namePrefix: 'Arahin Kilas' },
          { namePrefix: 'Kilas' },
          { namePrefix: 'Arahin' },
          { namePrefix: 'ESP32' },
          { services: [BLE_GATT_UUIDS.SERVICE] }
        ],
        optionalServices: [BLE_GATT_UUIDS.SERVICE, 'battery_service']
      });

      this.device = device;
      this.device.addEventListener('gattserverdisconnected', this.handleGattDisconnected.bind(this));

      return await this.setupGattConnection();
    } catch (err: any) {
      if (err.name === 'NotFoundError') {
        // User cancelled the device picker
        this.updateMetrics({ status: 'disconnected', lastError: null });
      } else {
        console.warn('[BLE] Connection error:', err);
        this.updateMetrics({
          status: 'error',
          lastError: err.message || 'Failed to pair with Bluetooth device'
        });
      }
      return false;
    }
  }

  /**
   * Sets up GATT services and characteristics on the paired Bluetooth device.
   */
  private async setupGattConnection(): Promise<boolean> {
    if (!this.device || !this.device.gatt) {
      return false;
    }

    try {
      let server = await this.device.gatt.connect();
      this.server = server;

      // Acquire Primary HUD Service with brief retries (Windows BLE often finishes GATT discovery
      // or connection-param update 100-400ms after gatt.connect() resolves)
      let service: BluetoothRemoteGATTService | null = null;
      let lastServiceErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (!server.connected && this.device.gatt) {
            server = await this.device.gatt.connect();
            this.server = server;
          }
          service = await server.getPrimaryService(BLE_GATT_UUIDS.SERVICE);
          this.service = service;
          break;
        } catch (err) {
          lastServiceErr = err;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
          }
        }
      }
      if (!service) {
        const detail = lastServiceErr instanceof Error ? lastServiceErr.message : '';
        throw new Error(
          detail
            ? `GATT service discovery failed for "${this.device.name || 'Unknown'}" (${detail}).`
            : `Device "${this.device.name || 'Unknown'}" is not a Kilas Arahin ESP32 HUD.`
        );
      }

      // Acquire Characteristics (gracefully handling missing optional characteristics)
      try {
        this.combinedChar = await service.getCharacteristic(BLE_GATT_UUIDS.COMBINED_CHAR);
      } catch {
        this.combinedChar = null;
      }

      try {
        this.vectorChar = await service.getCharacteristic(BLE_GATT_UUIDS.VECTOR_CHAR);
      } catch {
        this.vectorChar = null;
      }

      try {
        this.intersectionChar = await service.getCharacteristic(BLE_GATT_UUIDS.INTERSECTION_CHAR);
      } catch {
        this.intersectionChar = null;
      }

      try {
        this.tbtChar = await service.getCharacteristic(BLE_GATT_UUIDS.TBT_CHAR);
      } catch {
        this.tbtChar = null;
      }

      let hardwareDesc: HardwareDisplayDescriptor = HARDWARE_DISPLAY_TYPES[0x00]; // Default: 1.28" Round GC9A01
      try {
        this.controlChar = await service.getCharacteristic(BLE_GATT_UUIDS.CONTROL_CHAR);
        if (this.controlChar && this.controlChar.readValue) {
          const raw = await this.controlChar.readValue();
          const bytes = new Uint8Array(raw.buffer);
          const decoded = BlePacketProtocol.decodeHardwareDescriptor(bytes);
          if (decoded) {
            hardwareDesc = decoded;
          }
        }

        if (this.controlChar && (this.controlChar as any).startNotifications) {
          try {
            await (this.controlChar as any).startNotifications();
            (this.controlChar as any).addEventListener('characteristicvaluechanged', (event: any) => {
              const value = event.target?.value;
              if (value) {
                const bytes = new Uint8Array(value.buffer || value);
                this.handleControlNotification(bytes);
              }
            });
          } catch (notifErr) {
            console.warn('[BLE] Could not start control notifications:', notifErr);
          }
        }
      } catch {
        this.controlChar = null;
      }

      this.lastSentCombined = null;
      this.lastSentVector = null;
      this.lastSentIntersections = null;
      this.reconnectAttempts = 0;
      this.updateMetrics({
        status: 'connected',
        device: {
          id: this.device.id,
          name: this.device.name || 'Kilas Arahin',
          hardware: hardwareDesc
        },
        lastError: null
      });

      return true;
    } catch (err: any) {
      console.warn('[BLE] GATT setup error:', err);
      this.updateMetrics({
        status: 'error',
        lastError: `GATT Connection failed: ${err.message}`
      });
      return false;
    }
  }

  /**
   * Handles unexpected GATT server disconnections and triggers automatic reconnect.
   */
  private async handleGattDisconnected(): Promise<void> {
    if (this.isIntentionalDisconnect) {
      this.cleanup();
      this.updateMetrics({ status: 'disconnected', device: null });
      return;
    }

    console.warn('[BLE] Device disconnected unexpectedly. Attempting reconnection...');
    this.updateMetrics({ status: 'reconnecting' });

    if (this.reconnectAttempts < this.maxReconnectAttempts && this.device) {
      this.reconnectAttempts++;
      const delay = Math.min(1000 * Math.pow(1.5, this.reconnectAttempts), 8000);

      this.reconnectTimer = setTimeout(async () => {
        const success = await this.setupGattConnection();
        if (!success && !this.isIntentionalDisconnect) {
          this.handleGattDisconnected();
        }
      }, delay);
    } else {
      this.cleanup();
      this.updateMetrics({
        status: 'disconnected',
        device: null,
        lastError: 'Device disconnected. Max auto-reconnect attempts reached.'
      });
    }
  }

  /**
   * Cleanly disconnects the active Bluetooth connection.
   */
  async disconnect(): Promise<void> {
    this.isIntentionalDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.device && this.device.gatt?.connected) {
      try {
        this.device.gatt.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }

    this.cleanup();
    this.updateMetrics({
      status: 'disconnected',
      device: null,
      lastError: null
    });
  }

  private cleanup(): void {
    this.server = null;
    this.service = null;
    this.combinedChar = null;
    this.vectorChar = null;
    this.intersectionChar = null;
    this.tbtChar = null;
    this.controlChar = null;
    if (this.bleTxTimer) {
      clearTimeout(this.bleTxTimer);
      this.bleTxTimer = null;
    }
    this.isWriting = false;
    this.pendingCombinedFrame = null;
    this.pendingSeparate = null;
    this.lastSentCombined = null;
    this.lastSentVector = null;
    this.lastSentIntersections = null;
  }

  private static bytesEqual(a: Uint8Array | null, b: Uint8Array): boolean {
    if (a === null || a.length !== b.length) return false;
    for (let i = 0; i < b.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  /**
   * Writes bytes using fast writeValueWithoutResponse if supported, with writeValue fallback.
   */
  private async writeCharacteristicFast(
    char: BluetoothRemoteGATTCharacteristic | null,
    data: Uint8Array
  ): Promise<boolean> {
    if (!char || !data || data.length === 0) return false;

    try {
      if ('writeValueWithoutResponse' in char && typeof char.writeValueWithoutResponse === 'function') {
        await char.writeValueWithoutResponse(data as unknown as BufferSource);
      } else {
        await char.writeValue(data as unknown as BufferSource);
      }
      return true;
    } catch (err: any) {
      console.warn('[BLE] Fast write failed:', err);
      return false;
    }
  }

  private static readonly TBT_STRUCTURAL_MASK = 0x8D; // FULL_SYNC | HAS_ROAD_NAME | HAS_LANES | HAS_OPCODE

  private static mergePendingTbt(prevTbt: Uint8Array | undefined, nextTbt: Uint8Array): Uint8Array {
    if (!prevTbt || prevTbt.length === 0) return nextTbt;
    if (!nextTbt || nextTbt.length === 0) return prevTbt;
    const prevHasStructural = (prevTbt[0] & BleService.TBT_STRUCTURAL_MASK) !== 0;
    const nextHasStructural = (nextTbt[0] & BleService.TBT_STRUCTURAL_MASK) !== 0;
    if (prevHasStructural && !nextHasStructural) {
      return prevTbt;
    }
    return nextTbt;
  }

  private static preserveStructuralTbtInCombined(prevFrame: Uint8Array | null, nextFrame: Uint8Array): Uint8Array {
    if (!prevFrame || prevFrame.length < 3 || nextFrame.length < 3) return nextFrame;
    const prevLenA = prevFrame[0];
    const prevLenB = prevFrame[1];
    const prevLenC = prevFrame[2];
    if (prevLenC === 0 || 3 + prevLenA + prevLenB + prevLenC > prevFrame.length) return nextFrame;
    const prevTbt = prevFrame.subarray(3 + prevLenA + prevLenB, 3 + prevLenA + prevLenB + prevLenC);
    if ((prevTbt[0] & BleService.TBT_STRUCTURAL_MASK) === 0) return nextFrame;

    const nextLenA = nextFrame[0];
    const nextLenB = nextFrame[1];
    const nextLenC = nextFrame[2];
    const nextTbt = (nextLenC > 0 && 3 + nextLenA + nextLenB + nextLenC <= nextFrame.length)
      ? nextFrame.subarray(3 + nextLenA + nextLenB, 3 + nextLenA + nextLenB + nextLenC)
      : new Uint8Array(0);
    if (nextTbt.length > 0 && (nextTbt[0] & BleService.TBT_STRUCTURAL_MASK) !== 0) {
      return nextFrame;
    }

    // Splice prevTbt into nextFrame so opcode/road_name/lanes are never dropped by 50ms throttling
    const merged = new Uint8Array(3 + nextLenA + nextLenB + prevLenC);
    merged[0] = nextLenA;
    merged[1] = nextLenB;
    merged[2] = prevLenC;
    merged.set(nextFrame.subarray(3, 3 + nextLenA + nextLenB), 3);
    merged.set(prevTbt, 3 + nextLenA + nextLenB);
    return merged;
  }

  private lastSentCombined: Uint8Array | null = null;

  /**
   * Transmits a 1x Unified Combined Frame to the ESP32 HUD.
   * Utilizes a drop-oldest concurrency queue and byte-level deduplication so stationary/stopped state sends 0 packets.
   */
  async sendCombinedFrame(frame: Uint8Array): Promise<boolean> {
    if (!this.server?.connected || !this.combinedChar) {
      return false;
    }
    if (BleService.bytesEqual(this.lastSentCombined, frame)) {
      return false;
    }

    const now = Date.now();
    const elapsed = now - this.lastBleTxTime;
    if (this.isWriting || elapsed < this.minTxIntervalMs) {
      this.pendingCombinedFrame = BleService.preserveStructuralTbtInCombined(this.pendingCombinedFrame, frame);
      if (!this.isWriting && !this.bleTxTimer) {
        const waitMs = Math.max(10, this.minTxIntervalMs - elapsed);
        this.bleTxTimer = setTimeout(() => {
          this.bleTxTimer = null;
          const next = this.pendingCombinedFrame;
          this.pendingCombinedFrame = null;
          if (next) this.sendCombinedFrame(next).catch(() => {});
        }, waitMs);
      }
      return true;
    }

    this.isWriting = true;
    this.lastBleTxTime = now;
    try {
      const ok = await this.writeCharacteristicFast(this.combinedChar, frame);
      if (ok) {
        this.lastSentCombined = new Uint8Array(frame);
        this.recordTransmissionMetrics(frame.length);
      }
      this.isWriting = false;

      if (this.pendingCombinedFrame && !this.bleTxTimer) {
        const waitMs = Math.max(10, this.minTxIntervalMs - (Date.now() - this.lastBleTxTime));
        this.bleTxTimer = setTimeout(() => {
          this.bleTxTimer = null;
          const next = this.pendingCombinedFrame;
          this.pendingCombinedFrame = null;
          if (next) this.sendCombinedFrame(next).catch(() => {});
        }, waitMs);
      }
      return ok;
    } catch {
      this.isWriting = false;
      return false;
    }
  }

  private pendingSeparate: { v: Uint8Array; i: Uint8Array; t: Uint8Array } | null = null;
  private lastSentVector: Uint8Array | null = null;
  private lastSentIntersections: Uint8Array | null = null;

  /**
   * Transmits across 3 separate GATT characteristics (Vector, Intersections, TBT).
   * Uses a drop-oldest concurrency guard so overlapping writes never drop TBT packets.
   */
  async sendSeparatePackets(
    vectorBytes: Uint8Array,
    intersectionBytes: Uint8Array,
    tbtBytes: Uint8Array
  ): Promise<boolean> {
    if (!this.server?.connected) {
      return false;
    }

    const now = Date.now();
    const elapsed = now - this.lastBleTxTime;
    if (this.isWriting || elapsed < this.minTxIntervalMs) {
      // Preserve structural TBT delta (opcode / road name / lanes / full sync) across throttled ticks
      const mergedTbt = BleService.mergePendingTbt(this.pendingSeparate?.t, tbtBytes);
      this.pendingSeparate = { v: vectorBytes, i: intersectionBytes, t: mergedTbt };
      if (!this.isWriting && !this.bleTxTimer) {
        const waitMs = Math.max(10, this.minTxIntervalMs - elapsed);
        this.bleTxTimer = setTimeout(() => {
          this.bleTxTimer = null;
          const next = this.pendingSeparate;
          this.pendingSeparate = null;
          if (next) this.sendSeparatePackets(next.v, next.i, next.t).catch(() => {});
        }, waitMs);
      }
      return true;
    }

    this.isWriting = true;
    this.lastBleTxTime = now;
    let totalBytes = 0;
    try {
      if (vectorBytes && vectorBytes.length > 0 && this.vectorChar && !BleService.bytesEqual(this.lastSentVector, vectorBytes)) {
        const ok = await this.writeCharacteristicFast(this.vectorChar, vectorBytes);
        if (ok) {
          totalBytes += vectorBytes.length;
          this.lastSentVector = new Uint8Array(vectorBytes);
        }
      }

      if (this.intersectionChar) {
        const nextInter = intersectionBytes || new Uint8Array(0);
        if (!BleService.bytesEqual(this.lastSentIntersections, nextInter)) {
          const ok = await this.writeCharacteristicFast(this.intersectionChar, nextInter);
          if (ok) {
            totalBytes += nextInter.length;
            this.lastSentIntersections = new Uint8Array(nextInter);
          }
        }
      }

      if (tbtBytes && tbtBytes.length > 0 && this.tbtChar) {
        const ok = await this.writeCharacteristicFast(this.tbtChar, tbtBytes);
        if (ok) totalBytes += tbtBytes.length;
      }

      if (totalBytes > 0) {
        this.recordTransmissionMetrics(totalBytes);
      }
      this.isWriting = false;

      if (this.pendingSeparate && !this.bleTxTimer) {
        const waitMs = Math.max(10, this.minTxIntervalMs - (Date.now() - this.lastBleTxTime));
        this.bleTxTimer = setTimeout(() => {
          this.bleTxTimer = null;
          const next = this.pendingSeparate;
          this.pendingSeparate = null;
          if (next) this.sendSeparatePackets(next.v, next.i, next.t).catch(() => {});
        }, waitMs);
      }

      return totalBytes > 0;
    } catch {
      this.isWriting = false;
      return false;
    }
  }

  private controlQueue: Promise<boolean> = Promise.resolve(true);

  /**
   * Transmits a Hardware Control command (Theme, Brightness, Road Width, HUD View) sequentially
   * so rapid bursts on connect never collide with Chrome's Web Bluetooth GATT operation lock.
   */
  async sendControlCommand(command: Uint8Array): Promise<boolean> {
    if (!this.server?.connected || !this.controlChar) {
      return false;
    }
    const run = this.controlQueue.then(async () => {
      if (!this.server?.connected || !this.controlChar) {
        return false;
      }
      return await this.writeCharacteristicFast(this.controlChar, command);
    });
    this.controlQueue = run.catch(() => false);
    return await run;
  }

  /**
   * Transmits live Telemetry & Battery state to the ESP32 display.
   */
  async sendTelemetrySync(data: Parameters<typeof BlePacketProtocol.encodeTelemetrySync>[0]): Promise<boolean> {
    const packet = BlePacketProtocol.encodeTelemetrySync(data);
    return await this.sendControlCommand(packet);
  }

  /**
   * Streams a route polyline to the ESP32 SPI Flash `/tracks/` directory over BLE for standalone phone-free riding.
   */
  async uploadTrack(
    route: { name?: string; summary?: string; points: Array<{ lat: number; lng: number }>; distanceMeters?: number },
    onProgress?: (pct: number) => void
  ): Promise<boolean> {
    if (!this.server?.connected || !this.controlChar || !route.points || route.points.length === 0) {
      return false;
    }

    const routeName = (route.name || route.summary || 'Standalone Track').slice(0, 31);
    const routeId = Math.floor(Math.random() * 60000) + 1;
    const totalDist = route.distanceMeters || 0;
    const totalPts = route.points.length;

    // 1. Send Track Header (0xFD 0x01)
    const headerPacket = BlePacketProtocol.encodeTrackUploadHeader(routeId, routeName, totalDist, totalPts);
    const headerOk = await this.sendControlCommand(headerPacket);
    if (!headerOk) return false;

    if (onProgress) onProgress(5);

    // 2. Send Point Chunks in bursts of 16 points (~135 bytes per packet)
    const CHUNK_SIZE = 16;
    const totalChunks = Math.ceil(totalPts / CHUNK_SIZE);

    for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
      const start = chunkIdx * CHUNK_SIZE;
      const chunkPoints = route.points.slice(start, start + CHUNK_SIZE);
      const chunkPacket = BlePacketProtocol.encodeTrackPointChunk(routeId, chunkIdx, chunkPoints);

      const chunkOk = await this.sendControlCommand(chunkPacket);
      if (!chunkOk) {
        console.warn(`[BLE] Failed to write track chunk ${chunkIdx}/${totalChunks}`);
      }

      if (onProgress) {
        const pct = Math.round(5 + ((chunkIdx + 1) / totalChunks) * 90);
        onProgress(Math.min(95, pct));
      }
    }

    // 3. Send Finalize Packet (0xFD 0x03)
    const finalizePacket = BlePacketProtocol.encodeTrackUploadFinalize(routeId);
    await this.sendControlCommand(finalizePacket);

    if (onProgress) onProgress(100);
    return true;
  }

  /**
   * Requests the list of available recorded ride logs stored on the ESP32 Flash.
   */
  async fetchAvailableLogs(): Promise<Array<{
    filename: string;
    startTimestamp: number;
    pointCount: number;
    totalDistanceMeters: number;
    isSynced: boolean;
  }>> {
    if (!this.server?.connected || !this.controlChar) {
      return [];
    }

    const req = BlePacketProtocol.encodeQueryLogsRequest();
    await this.sendControlCommand(req);

    // If readValue is supported on controlChar, read immediate response buffer
    if (this.controlChar.readValue) {
      try {
        const val = await this.controlChar.readValue();
        const bytes = new Uint8Array(val.buffer);
        if (bytes[0] === 0xFE && bytes[1] === 0x01) {
          return BlePacketProtocol.decodeQueryLogsResponse(bytes);
        }
      } catch {
        // notification handler fallback
      }
    }

    return [];
  }

  /**
   * Marks a ride log as synced in the ESP32 LittleFS flash header.
   */
  async markLogSynced(filename: string): Promise<boolean> {
    if (!this.server?.connected || !this.controlChar) return false;
    const req = BlePacketProtocol.encodeMarkLogSyncedRequest(filename);
    return await this.sendControlCommand(req);
  }

  /**
   * Wipes all recorded ride logs on the ESP32.
   */
  async wipeAllLogs(): Promise<boolean> {
    if (!this.server?.connected || !this.controlChar) return false;
    const req = BlePacketProtocol.encodeWipeLogsRequest();
    return await this.sendControlCommand(req);
  }

  /**
   * Registers a callback for incoming hardware input signal events (Handlebar Buttons, Dials, Touch).
   */
  setOnSignal(handler: (signal: number, param1: number, param2: number) => void): void {
    this.onSignalHandler = handler;
  }

  /**
   * Compatibility alias for touch gesture events.
   */
  setOnTouchGesture(handler: (signal: number, param1: number, param2: number) => void): void {
    this.setOnSignal(handler);
  }

  private onSignalHandler: ((signal: number, param1: number, param2: number) => void) | null = null;
  private onLogQueryHandler: ((logs: any[]) => void) | null = null;

  private handleControlNotification(bytes: Uint8Array): void {
    if (bytes.length === 0) return;

    // 0xAA: Hardware Display Descriptor
    if (bytes[0] === 0xAA) {
      const decoded = BlePacketProtocol.decodeHardwareDescriptor(bytes);
      if (decoded) {
        this.metrics.update((m) => ({
          ...m,
          device: m.device
            ? { ...m.device, hardware: decoded }
            : { id: 'kilas_hw', name: 'Kilas Arahin', hardware: decoded }
        }));
      }
    }
    // 0xBB: Input Signal / Touch Event Packet
    else if (bytes[0] === 0xBB) {
      const packet = BlePacketProtocol.decodeSignalPacket(bytes);
      if (packet && this.onSignalHandler) {
        this.onSignalHandler(packet.signal, packet.param1, packet.param2);
      }
    }
    // 0xFE: Ride Log Sync Response
    else if (bytes[0] === 0xFE && bytes[1] === 0x01) {
      const logs = BlePacketProtocol.decodeQueryLogsResponse(bytes);
      if (this.onLogQueryHandler) {
        this.onLogQueryHandler(logs);
      }
    }
  }

  private recordTransmissionMetrics(bytes: number): void {
    this.metrics.update((m) => ({
      ...m,
      packetsSent: m.packetsSent + 1,
      bytesSent: m.bytesSent + bytes,
      lastPacketTime: Date.now()
    }));
  }
}

export const bleService = new BleService();
