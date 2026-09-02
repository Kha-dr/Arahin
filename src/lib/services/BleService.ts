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

  // Concurrency guard to prevent overlapping GATT writes
  private isWriting = false;
  private pendingCombinedFrame: Uint8Array | null = null;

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
      const server = await this.device.gatt.connect();
      this.server = server;

      // Acquire Primary HUD Service
      let service: BluetoothRemoteGATTService;
      try {
        service = await server.getPrimaryService(BLE_GATT_UUIDS.SERVICE);
        this.service = service;
      } catch {
        throw new Error(`Device "${this.device.name || 'Unknown'}" is not a Kilas Arahin ESP32 HUD.`);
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
    this.isWriting = false;
    this.pendingCombinedFrame = null;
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

  /**
   * Transmits a 1x Unified Combined Frame to the ESP32 HUD.
   * Utilizes a drop-oldest concurrency queue so the HUD never lags behind GPS.
   */
  async sendCombinedFrame(frame: Uint8Array): Promise<boolean> {
    if (!this.server?.connected || !this.combinedChar) {
      return false;
    }

    if (this.isWriting) {
      this.pendingCombinedFrame = frame;
      return true;
    }

    this.isWriting = true;
    try {
      const ok = await this.writeCharacteristicFast(this.combinedChar, frame);
      if (ok) {
        this.recordTransmissionMetrics(frame.length);
      }

      // If a newer frame arrived while writing, immediately dispatch the newest one
      if (this.pendingCombinedFrame) {
        const next = this.pendingCombinedFrame;
        this.pendingCombinedFrame = null;
        this.isWriting = false;
        return await this.sendCombinedFrame(next);
      }

      this.isWriting = false;
      return ok;
    } catch {
      this.isWriting = false;
      return false;
    }
  }

  /**
   * Transmits across 3 separate GATT characteristics (Vector, Intersections, TBT).
   */
  async sendSeparatePackets(
    vectorBytes: Uint8Array,
    intersectionBytes: Uint8Array,
    tbtBytes: Uint8Array
  ): Promise<boolean> {
    if (!this.server?.connected) {
      return false;
    }

    let totalBytes = 0;

    if (vectorBytes && vectorBytes.length > 0 && this.vectorChar) {
      const ok = await this.writeCharacteristicFast(this.vectorChar, vectorBytes);
      if (ok) totalBytes += vectorBytes.length;
    }

    if (intersectionBytes && intersectionBytes.length > 0 && this.intersectionChar) {
      const ok = await this.writeCharacteristicFast(this.intersectionChar, intersectionBytes);
      if (ok) totalBytes += intersectionBytes.length;
    }

    if (tbtBytes && tbtBytes.length > 0 && this.tbtChar) {
      const ok = await this.writeCharacteristicFast(this.tbtChar, tbtBytes);
      if (ok) totalBytes += tbtBytes.length;
    }

    if (totalBytes > 0) {
      this.recordTransmissionMetrics(totalBytes);
      return true;
    }

    return false;
  }

  /**
   * Transmits a Hardware Control command (Theme, Brightness, Road Width) to the ESP32 display.
   */
  async sendControlCommand(command: Uint8Array): Promise<boolean> {
    if (!this.server?.connected || !this.controlChar) {
      return false;
    }
    return await this.writeCharacteristicFast(this.controlChar, command);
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
