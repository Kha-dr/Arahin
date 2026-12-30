import { writable, get } from 'svelte/store';
import {
  BLE_GATT_UUIDS,
  BlePacketProtocol,
  HARDWARE_DISPLAY_TYPES,
  OTA_STATUS,
  type HardwareDisplayDescriptor,
  type KilasTripSummary,
  type MapSyncResponse,
  type OtaResponse
} from '../engine/BlePacketProtocol';
import type { BoardCapabilities } from '../engine/types';
import { recordBleCoalesced, recordBleWrite } from './LabMetricsStore';
import { offlineStorageService } from './OfflineStorageService';

// Web Bluetooth Type Definitions
export interface BluetoothRemoteGATTCharacteristic {
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  readValue?(): Promise<DataView>;
  startNotifications?(): Promise<BluetoothRemoteGATTCharacteristic>;
  addEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener?(type: string, listener: EventListenerOrEventListenerObject): void;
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
  watchAdvertisements?(options?: { signal?: AbortSignal }): Promise<void>;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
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
  supportsCombined?: boolean;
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

export type OtaFirmwareSource = 'github' | 'local';

export type OtaPhase =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'flashing'
  | 'verifying'
  | 'rebooting'
  | 'done'
  | 'error';

export interface OtaState {
  supported: boolean;
  phase: OtaPhase;
  percent: number;
  bytesSent: number;
  totalBytes: number;
  speedKbps: number;
  currentVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  boardName: string | null;
  downloadUrl: string | null;
  source: OtaFirmwareSource;
  error: string | null;
}

interface OtaManifestEntry {
  hardware_type_id: number;
  version?: string;
  ota_bin: string;
  sha256?: string;
  ota_sha256?: string;
  name?: string;
  board_name?: string;
  board?: string;
}

const LAST_BLE_DEVICE_ID_KEY = 'arahin_last_ble_device_id';
const GITHUB_RELEASES_API = 'https://api.github.com/repos/Kha-dr/Arahin/releases';

function isDevBuild(): boolean {
  return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
}

const initialOtaState: OtaState = {
  supported: false,
  phase: 'idle',
  percent: 0,
  bytesSent: 0,
  totalBytes: 0,
  speedKbps: 0,
  currentVersion: null,
  latestVersion: null,
  updateAvailable: false,
  boardName: null,
  downloadUrl: null,
  source: isDevBuild() ? 'local' : 'github',
  error: null
};

const OTA_STATUS_LABELS: Record<number, string> = {
  [OTA_STATUS.OK]: 'OK',
  [OTA_STATUS.ERR_STATE]: 'ERR_STATE',
  [OTA_STATUS.ERR_SIZE]: 'ERR_SIZE',
  [OTA_STATUS.ERR_SEQ]: 'ERR_SEQ',
  [OTA_STATUS.ERR_FLASH]: 'ERR_FLASH',
  [OTA_STATUS.ERR_SHA256]: 'ERR_SHA256',
  [OTA_STATUS.ERR_FINALIZE]: 'ERR_FINALIZE'
};

export type KilasMapBackend = 'none' | 'sd' | 'flash';

export interface KilasMapStoreState {
  supported: boolean;      // true if MAP_SYNC_CHAR discovered OR hw cap supportsMapStore
  ready: boolean;          // true if backend !== 'none'
  backend: KilasMapBackend;
  cachedTiles: number;
  freeKb: number;
  totalKb: number;
  tripCount: number;
  tripUsedKb: number;
  hasGps: boolean;
  tripRecordEnabled: boolean;
  tripRecordingActive: boolean;
}

const initialMapStoreState: KilasMapStoreState = {
  supported: false,
  ready: false,
  backend: 'none',
  cachedTiles: 0,
  freeKb: 0,
  totalKb: 0,
  tripCount: 0,
  tripUsedKb: 0,
  hasGps: false,
  tripRecordEnabled: false,
  tripRecordingActive: false
};

interface MapSyncWaiter<T extends MapSyncResponse> {
  resolve: (rsp: T) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface NavigatorWithBluetooth {
  bluetooth?: {
    requestDevice(options: RequestDeviceOptions): Promise<BluetoothDevice>;
    getDevices?(): Promise<BluetoothDevice[]>;
  };
}

export class BleService {
  private device: BluetoothDevice | null = null;
  private server: BluetoothRemoteGATTServer | null = null;
  private service: BluetoothRemoteGATTService | null = null;

  // Characteristics
  private combinedChar: BluetoothRemoteGATTCharacteristic | null = null;
  private controlChar: BluetoothRemoteGATTCharacteristic | null = null;
  private otaChar: BluetoothRemoteGATTCharacteristic | null = null;
  private mapSyncChar: BluetoothRemoteGATTCharacteristic | null = null;

  // Map Sync state & serialized command mutex
  private mapSyncQueue: Promise<unknown> = Promise.resolve();
  private mapSyncWaiters = new Map<MapSyncResponse['type'], MapSyncWaiter<MapSyncResponse>>();
  private boundMapSyncNotificationListener = (event: Event) => {
    const value = (event.target as unknown as { value?: DataView })?.value;
    if (value) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      this.handleMapSyncNotification(bytes);
    }
  };

  // Wireless BLE OTA state
  private isOtaActive = false;
  private otaAborted = false;
  private matchedManifestEntry: OtaManifestEntry | null = null;
  private otaWaiter: {
    expectedType: OtaResponse['type'];
    resolve: (rsp: OtaResponse) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private boundOtaNotificationListener = (event: Event) => {
    const value = (event.target as unknown as { value?: DataView })?.value;
    if (value) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      this.handleOtaNotification(bytes);
    }
  };

  private isIntentionalDisconnect = false;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 5;
  private reconnectTimer: any = null;
  private boundGattDisconnectedListener = () => {
    void this.handleGattDisconnected();
  };

  // Shared device-level GATT write queue + 20Hz BLE TX pacing
  private gattWriteQueue: Promise<unknown> = Promise.resolve();
  private isWriting = false;
  private pendingCombinedFrame: Uint8Array | null = null;
  private lastBleTxTime = 0;
  private bleTxTimer: ReturnType<typeof setTimeout> | null = null;
  private minTxIntervalMs = 50;

  // Throttled metrics publication (exact internal counters, ~250ms store publish)
  private internalPacketsSent = 0;
  private internalBytesSent = 0;
  private internalLastPacketTime: number | null = null;
  private lastMetricsPublishTime = 0;
  private metricsPublishTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly METRICS_THROTTLE_MS = 250;

  private enqueueGattWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.gattWriteQueue.then(fn, fn);
    this.gattWriteQueue = run.catch(() => {});
    return run;
  }

  setRefreshHz(hz: number): void {
    const clamped = Math.min(30, Math.max(5, Number.isFinite(hz) ? hz : 20));
    this.minTxIntervalMs = Math.round(1000 / clamped);
  }

  public metrics = writable<BleMetrics>(initialMetrics);
  public otaState = writable<OtaState>(initialOtaState);
  public readonly mapStoreState = writable<KilasMapStoreState>({ ...initialMapStoreState });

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

  /**
   * Returns whether a GATT server connection is currently active.
   */
  isConnected(): boolean {
    return Boolean(this.server?.connected);
  }

  private updateMetrics(partial: Partial<BleMetrics>): void {
    this.metrics.update((m) => ({ ...m, ...partial }));
  }

  /**
   * Returns board display/control capabilities for the active or previewed hardware.
   */
  getBoardCapabilities(hw?: HardwareDisplayDescriptor | null): BoardCapabilities {
    if (hw?.capabilities) {
      return {
        ...hw.capabilities,
        supportsMapStore: hw.capabilities.supportsMapStore ?? false
      };
    }

    if (!hw) {
      return {
        supportsBrightness: true,
        supportsColorTheme: true,
        supportsRotation: true,
        supportsMapStore: false
      };
    }

    const displayType = (hw.displayType || '').toLowerCase();
    if (
      !displayType.includes('amoled') &&
      (displayType.includes('oled') || displayType.includes('mono') || displayType.includes('ssd1306'))
    ) {
      return {
        supportsBrightness: false,
        supportsColorTheme: false,
        supportsRotation: true,
        supportsMapStore: false
      };
    }

    // Waveshare AMOLED, GC9A01 round TFT, ST7789, and disconnected/universal preview
    return {
      supportsBrightness: true,
      supportsColorTheme: true,
      supportsRotation: true,
      supportsMapStore: false
    };
  }

  private saveLastConnectedDeviceId(deviceId: string | undefined): void {
    if (!deviceId || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(LAST_BLE_DEVICE_ID_KEY, deviceId);
    } catch {
      // Ignore storage failures
    }
  }

  private loadLastConnectedDeviceId(): string | null {
    if (typeof localStorage === 'undefined') return null;
    try {
      return localStorage.getItem(LAST_BLE_DEVICE_ID_KEY);
    } catch {
      return null;
    }
  }

  private async connectGattWithTimeout(
    device: BluetoothDevice,
    timeoutMs: number
  ): Promise<BluetoothRemoteGATTServer | null> {
    if (!device.gatt) return null;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const server = await Promise.race([
        device.gatt.connect().then((srv) => {
          if (timedOut) {
            try {
              srv.disconnect();
            } catch {
              // Ignore late disconnect errors
            }
          }
          return srv;
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve(null);
          }, timeoutMs);
        })
      ]);
      return server;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async waitForDeviceAdvertisement(
    device: BluetoothDevice,
    timeoutMs: number
  ): Promise<boolean> {
    const watchAdvertisements = device.watchAdvertisements;
    if (typeof watchAdvertisements !== 'function' || timeoutMs <= 0) {
      return false;
    }

    const abortController = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let resolved = false;

    return await new Promise<boolean>((resolve) => {
      const finish = (ok: boolean) => {
        if (resolved) return;
        resolved = true;
        if (timer) clearTimeout(timer);
        if (typeof device.removeEventListener === 'function') {
          device.removeEventListener('advertisementreceived', onAdv);
        }
        if (abortController && !abortController.signal.aborted) {
          abortController.abort();
        }
        resolve(ok);
      };

      const onAdv = () => finish(true);

      device.addEventListener('advertisementreceived', onAdv, { once: true });
      timer = setTimeout(() => finish(false), timeoutMs);

      try {
        const watchPromise = abortController
          ? watchAdvertisements.call(device, { signal: abortController.signal })
          : watchAdvertisements.call(device);
        watchPromise.catch(() => finish(false));
      } catch {
        finish(false);
      }
    });
  }

  /**
   * Attempts silent 1-click reconnection to a previously permitted Kilas/Arahin device via `navigator.bluetooth.getDevices()`.
   * Resets status cleanly to `'disconnected'` with no error banner on failure or timeout.
   */
  async tryAutoReconnect(): Promise<boolean> {
    if (this.server?.connected) {
      return true;
    }
    const navBt = this.navBluetooth;
    if (typeof navigator === 'undefined' || !navBt || typeof navBt.getDevices !== 'function') {
      return false;
    }

    let devices: BluetoothDevice[] = [];
    try {
      devices = await navBt.getDevices();
    } catch {
      return false;
    }
    if (!Array.isArray(devices) || devices.length === 0) {
      return false;
    }

    const savedId = this.loadLastConnectedDeviceId();
    const targetDevice =
      (savedId ? devices.find((d) => d.id === savedId) : undefined) ??
      devices.find((d) => /(kilas|arahin)/i.test(d.name || ''));

    if (!targetDevice || !targetDevice.gatt) {
      return false;
    }

    const prevDevice = this.device;
    if (prevDevice && prevDevice !== targetDevice && typeof prevDevice.removeEventListener === 'function') {
      prevDevice.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
    }

    this.isIntentionalDisconnect = false;
    this.device = targetDevice;
    if (typeof targetDevice.removeEventListener === 'function') {
      targetDevice.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
    }
    targetDevice.addEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
    this.updateMetrics({ status: 'connecting', lastError: null });

    const TIMEOUT_MS = 4000;
    const deadline = Date.now() + TIMEOUT_MS;

    try {
      let server = await this.connectGattWithTimeout(targetDevice, TIMEOUT_MS);
      if (!server && typeof targetDevice.watchAdvertisements === 'function') {
        const remaining = deadline - Date.now();
        if (remaining > 200) {
          const seen = await this.waitForDeviceAdvertisement(targetDevice, remaining);
          if (seen) {
            const connectBudget = Math.max(500, deadline - Date.now());
            server = await this.connectGattWithTimeout(targetDevice, connectBudget);
          }
        }
      }

      if (!server || !server.connected) {
        if (typeof targetDevice.removeEventListener === 'function') {
          targetDevice.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
        }
        this.device = null;
        this.cleanup();
        this.updateMetrics({ status: 'disconnected', device: null, lastError: null });
        return false;
      }

      this.server = server;
      const ok = await this.setupGattConnection(true);
      if (!ok) {
        try {
          if (targetDevice.gatt?.connected) targetDevice.gatt.disconnect();
        } catch {
          // Ignore disconnect cleanup errors
        }
        if (typeof targetDevice.removeEventListener === 'function') {
          targetDevice.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
        }
        this.device = null;
        this.cleanup();
        this.updateMetrics({ status: 'disconnected', device: null, lastError: null });
        return false;
      }
      return true;
    } catch {
      if (typeof targetDevice.removeEventListener === 'function') {
        targetDevice.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
      }
      this.device = null;
      this.cleanup();
      this.updateMetrics({ status: 'disconnected', device: null, lastError: null });
      return false;
    }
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

      if (this.device && this.device !== device) {
        this.device.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
      }
      this.device = device;
      this.device.removeEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);
      this.device.addEventListener('gattserverdisconnected', this.boundGattDisconnectedListener);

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
  private async setupGattConnection(silent = false): Promise<boolean> {
    if (!this.device || !this.device.gatt) {
      return false;
    }

    try {
      let server = this.server?.connected ? this.server : await this.device.gatt.connect();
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

      // Acquire Unified Combined Frame Characteristic
      try {
        this.combinedChar = await service.getCharacteristic(BLE_GATT_UUIDS.COMBINED_CHAR);
      } catch {
        this.combinedChar = null;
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

      // Optional Wireless OTA Characteristic (absent on older firmware)
      let otaSupported = false;
      try {
        this.otaChar = await service.getCharacteristic(BLE_GATT_UUIDS.OTA_CHAR);
        if (this.otaChar) {
          if (this.otaChar.startNotifications) {
            await this.otaChar.startNotifications();
          }
          if (this.otaChar.addEventListener) {
            this.otaChar.addEventListener('characteristicvaluechanged', this.boundOtaNotificationListener);
          }
          otaSupported = true;
        }
      } catch {
        this.otaChar = null;
        otaSupported = false;
      }

      // Optional Map Sync Characteristic (absent on older firmware)
      if (this.mapSyncChar && this.mapSyncChar.removeEventListener) {
        try {
          this.mapSyncChar.removeEventListener('characteristicvaluechanged', this.boundMapSyncNotificationListener);
        } catch {
          // ignore listener cleanup errors
        }
      }
      this.mapSyncChar = null;
      let mapSyncSupported = false;
      try {
        this.mapSyncChar = await service.getCharacteristic(BLE_GATT_UUIDS.MAP_SYNC_CHAR);
        if (this.mapSyncChar) {
          if (this.mapSyncChar.startNotifications) {
            await this.mapSyncChar.startNotifications();
          }
          if (this.mapSyncChar.addEventListener) {
            this.mapSyncChar.addEventListener('characteristicvaluechanged', this.boundMapSyncNotificationListener);
          }
          mapSyncSupported = true;
        }
      } catch {
        this.mapSyncChar = null;
        mapSyncSupported = false;
      }

      this.lastSentCombined = null;
      this.reconnectAttempts = 0;
      this.saveLastConnectedDeviceId(this.device.id);
      this.updateMetrics({
        status: 'connected',
        device: {
          id: this.device.id,
          name: this.device.name || 'Kilas Arahin',
          hardware: hardwareDesc,
          supportsCombined: true
        },
        lastError: null
      });

      this.matchedManifestEntry = null;
      this.updateOtaState({
        ...initialOtaState,
        supported: otaSupported,
        currentVersion: hardwareDesc.firmwareVersion ?? null,
        boardName: hardwareDesc.displayName ?? null
      });

      const hwSupportsMapStore = Boolean(hardwareDesc?.capabilities?.supportsMapStore);
      this.mapStoreState.set({
        ...initialMapStoreState,
        supported: mapSyncSupported || hwSupportsMapStore,
        ready: mapSyncSupported && hwSupportsMapStore
      });

      if (otaSupported) {
        void this.checkOtaUpdate();
      }
      if (mapSyncSupported) {
        void this.refreshMapStats().catch(() => {});
      }

      return true;
    } catch (err: any) {
      if (!silent) {
        console.warn('[BLE] GATT setup error:', err);
        this.updateMetrics({
          status: 'error',
          lastError: `GATT Connection failed: ${err.message}`
        });
      }
      return false;
    }
  }

  /**
   * Handles unexpected GATT server disconnections and triggers automatic reconnect.
   */
  private async handleGattDisconnected(): Promise<void> {
    if (get(this.otaState).phase === 'rebooting') {
      this.updateOtaState({ phase: 'done', updateAvailable: false });
    }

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

      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectTimer = setTimeout(async () => {
        this.reconnectTimer = null;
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
    if (this.otaChar && this.otaChar.removeEventListener) {
      try {
        this.otaChar.removeEventListener('characteristicvaluechanged', this.boundOtaNotificationListener);
      } catch {
        // ignore listener cleanup errors
      }
    }
    this.rejectOtaWaiter(new Error('BLE device disconnected during OTA'));
    if (this.mapSyncChar && this.mapSyncChar.removeEventListener) {
      try {
        this.mapSyncChar.removeEventListener('characteristicvaluechanged', this.boundMapSyncNotificationListener);
      } catch {
        // ignore listener cleanup errors
      }
    }
    this.rejectAllMapSyncWaiters(new Error('BLE device disconnected during map sync'));
    this.server = null;
    this.service = null;
    this.combinedChar = null;
    this.controlChar = null;
    this.otaChar = null;
    this.mapSyncChar = null;
    this.mapStoreState.set({ ...initialMapStoreState });
    this.isOtaActive = false;
    this.otaAborted = false;
    this.matchedManifestEntry = null;
    const prevPhase = get(this.otaState).phase;
    this.otaState.set(
      prevPhase === 'done' || prevPhase === 'rebooting'
        ? { ...initialOtaState, phase: 'done', percent: 100 }
        : { ...initialOtaState }
    );
    if (this.metricsPublishTimer) {
      this.flushTransmissionMetrics();
    }
    if (this.bleTxTimer) {
      clearTimeout(this.bleTxTimer);
      this.bleTxTimer = null;
    }
    this.isWriting = false;
    this.pendingCombinedFrame = null;
    this.pendingCombinedForce = false;
    this.lastSentCombined = null;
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

  private static isTbtClear(tbt: Uint8Array): boolean {
    return tbt.length === 1 && tbt[0] === 0x00;
  }

  private static isClearOrEmptyCombinedFrame(frame: Uint8Array): boolean {
    return (
      frame.length >= 2 &&
      frame[0] === 0 &&
      (frame[1] === 0 || (frame[1] === 1 && frame[2] === 0x00))
    );
  }

  private static preserveStructuralTbtInCombined(prevFrame: Uint8Array | null, nextFrame: Uint8Array): Uint8Array {
    if (!prevFrame || prevFrame.length < 2 || nextFrame.length < 2) return nextFrame;
    if (BleService.isClearOrEmptyCombinedFrame(nextFrame)) {
      return nextFrame;
    }

    const nextLenB = nextFrame[0];
    const nextLenC = nextFrame[1];
    const nextTbt = (nextLenC > 0 && 2 + nextLenB + nextLenC <= nextFrame.length)
      ? nextFrame.subarray(2 + nextLenB, 2 + nextLenB + nextLenC)
      : new Uint8Array(0);
    if (BleService.isTbtClear(nextTbt)) {
      return nextFrame;
    }

    const prevLenB = prevFrame[0];
    const prevLenC = prevFrame[1];
    if (prevLenC === 0 || 2 + prevLenB + prevLenC > prevFrame.length) return nextFrame;
    const prevTbt = prevFrame.subarray(2 + prevLenB, 2 + prevLenB + prevLenC);
    const prevStruct = prevTbt[0] & BleService.TBT_STRUCTURAL_MASK;
    if (prevStruct === 0) return nextFrame;

    if (nextTbt.length > 0) {
      const nextStruct = nextTbt[0] & BleService.TBT_STRUCTURAL_MASK;
      if ((nextTbt[0] & 0x80) !== 0 || (prevStruct & ~nextStruct) === 0) {
        return nextFrame;
      }
    }

    // Splice prevTbt into nextFrame so opcode/road_name/lanes are never dropped by 50ms throttling
    const merged = new Uint8Array(2 + nextLenB + prevLenC);
    merged[0] = nextLenB;
    merged[1] = prevLenC;
    merged.set(nextFrame.subarray(2, 2 + nextLenB), 2);
    merged.set(prevTbt, 2 + nextLenB);
    return merged;
  }

  private lastSentCombined: Uint8Array | null = null;
  private pendingCombinedForce = false;

  /**
   * Transmits a 1x Unified Combined Frame to the ESP32 HUD.
   * Utilizes a drop-oldest concurrency queue and byte-level deduplication so stationary/stopped state sends 0 packets.
   */
  async sendCombinedFrame(frame: Uint8Array, force = false): Promise<boolean> {
    if (this.isOtaActive || !this.server?.connected || !this.combinedChar) {
      return false;
    }
    if (force) {
      this.lastSentCombined = null;
      this.pendingCombinedFrame = null;
      this.pendingCombinedForce = false;
    } else if (BleService.bytesEqual(this.lastSentCombined, frame)) {
      return false;
    }

    const now = Date.now();
    const elapsed = now - this.lastBleTxTime;
    if (this.isWriting || elapsed < this.minTxIntervalMs) {
      if (this.pendingCombinedFrame !== null) {
        recordBleCoalesced();
      }
      this.pendingCombinedFrame = BleService.preserveStructuralTbtInCombined(this.pendingCombinedFrame, frame);
      this.pendingCombinedForce = this.pendingCombinedForce || force;
      if (!this.isWriting && !this.bleTxTimer) {
        const waitMs = Math.max(10, this.minTxIntervalMs - elapsed);
        this.bleTxTimer = setTimeout(() => {
          this.bleTxTimer = null;
          const next = this.pendingCombinedFrame;
          const nextForce = this.pendingCombinedForce;
          this.pendingCombinedFrame = null;
          this.pendingCombinedForce = false;
          if (next) this.sendCombinedFrame(next, nextForce).catch(() => {});
        }, waitMs);
      }
      return true;
    }

    this.isWriting = true;
    this.lastBleTxTime = now;
    try {
      const writeStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const ok = await this.enqueueGattWrite(async () => {
        if (this.isOtaActive || !this.server?.connected || !this.combinedChar) {
          return false;
        }
        return await this.writeCharacteristicFast(this.combinedChar, frame);
      });
      if (ok) {
        const writeMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - writeStart;
        this.lastSentCombined = new Uint8Array(frame);
        this.recordTransmissionMetrics(frame.length);
        recordBleWrite(writeMs, frame.length);
      }
      this.isWriting = false;

      if (this.pendingCombinedFrame && !this.bleTxTimer) {
        const waitMs = Math.max(10, this.minTxIntervalMs - (Date.now() - this.lastBleTxTime));
        this.bleTxTimer = setTimeout(() => {
          this.bleTxTimer = null;
          const next = this.pendingCombinedFrame;
          const nextForce = this.pendingCombinedForce;
          this.pendingCombinedFrame = null;
          this.pendingCombinedForce = false;
          if (next) this.sendCombinedFrame(next, nextForce).catch(() => {});
        }, waitMs);
      }
      return ok;
    } catch {
      this.isWriting = false;
      return false;
    }
  }

  /**
   * Transmits a Hardware Control command (Theme, Brightness, Road Width, HUD View) sequentially
   * through the shared device-level GATT write queue so control commands never collide with nav writes.
   */
  async sendControlCommand(command: Uint8Array): Promise<boolean> {
    if (this.isOtaActive || !this.server?.connected || !this.controlChar) {
      return false;
    }
    return await this.enqueueGattWrite(async () => {
      if (this.isOtaActive || !this.server?.connected || !this.controlChar) {
        return false;
      }
      return await this.writeCharacteristicFast(this.controlChar, command);
    });
  }

  /**
   * Transmits live Telemetry & Battery state to the ESP32 display.
   */
  async sendTelemetrySync(data: Parameters<typeof BlePacketProtocol.encodeTelemetrySync>[0]): Promise<boolean> {
    if (this.isOtaActive) {
      return false;
    }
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

  // ==================== FLAT MAP POSE & TILE SYNC ====================

  private static decodeMapBackend(code: number): KilasMapBackend {
    if (code === 1) return 'sd';
    if (code === 2) return 'flash';
    return 'none';
  }

  private runMapSyncExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.mapSyncQueue.then(fn, fn);
    this.mapSyncQueue = run.catch(() => {});
    return run;
  }

  private rejectMapSyncWaiter(type: MapSyncResponse['type'], err: Error): void {
    const waiter = this.mapSyncWaiters.get(type);
    if (!waiter) return;
    this.mapSyncWaiters.delete(type);
    clearTimeout(waiter.timer);
    waiter.reject(err);
  }

  private rejectAllMapSyncWaiters(err: Error): void {
    for (const waiter of this.mapSyncWaiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
    this.mapSyncWaiters.clear();
  }

  private waitForMapSyncResponse<K extends MapSyncResponse['type']>(
    type: K,
    timeoutMs: number
  ): Promise<Extract<MapSyncResponse, { type: K }>> {
    this.rejectMapSyncWaiter(type, new Error(`Superseded by new MAP_SYNC waiter (${type})`));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const active = this.mapSyncWaiters.get(type);
        if (active && active.reject === reject) {
          this.mapSyncWaiters.delete(type);
          reject(new Error(`MAP_SYNC timeout waiting for ${type}`));
        }
      }, timeoutMs);
      this.mapSyncWaiters.set(type, {
        resolve: resolve as (rsp: MapSyncResponse) => void,
        reject,
        timer
      });
    });
  }

  private handleMapSyncNotification(bytes: Uint8Array): void {
    const rsp = BlePacketProtocol.decodeMapSyncResponse(bytes);
    if (!rsp) return;

    if (rsp.type === 'stats') {
      const backend = BleService.decodeMapBackend(rsp.backend);
      const ready = rsp.backend !== 0;
      this.mapStoreState.update((s) => ({
        ...s,
        supported: true,
        ready,
        backend,
        cachedTiles: rsp.cachedTiles,
        freeKb: rsp.freeKb,
        totalKb: rsp.totalKb,
        ...(typeof rsp.tripCount === 'number' ? { tripCount: rsp.tripCount } : {}),
        ...(typeof rsp.tripUsedKb === 'number' ? { tripUsedKb: rsp.tripUsedKb } : {}),
        ...(typeof rsp.hasGps === 'boolean' ? { hasGps: rsp.hasGps } : {}),
        ...(typeof rsp.tripRecordEnabled === 'boolean' ? { tripRecordEnabled: rsp.tripRecordEnabled } : {}),
        ...(typeof rsp.tripRecordingActive === 'boolean' ? { tripRecordingActive: rsp.tripRecordingActive } : {})
      }));
    } else if (rsp.type === 'query_result' || rsp.type === 'tile_ack') {
      const backend = BleService.decodeMapBackend(rsp.backend);
      const ready = rsp.backend !== 0;
      this.mapStoreState.update((s) => ({
        ...s,
        supported: true,
        ready,
        backend,
        cachedTiles: rsp.cachedTiles,
        freeKb: rsp.freeKb
      }));
    }

    const waiter = this.mapSyncWaiters.get(rsp.type);
    if (waiter) {
      this.mapSyncWaiters.delete(rsp.type);
      clearTimeout(waiter.timer);
      waiter.resolve(rsp);
    }
  }

  private async writeMapSyncPacket(packet: Uint8Array): Promise<boolean> {
    if (this.isOtaActive || !this.isConnected() || !this.mapSyncChar) {
      return false;
    }
    return await this.enqueueGattWrite(async () => {
      if (this.isOtaActive || !this.isConnected() || !this.mapSyncChar) {
        return false;
      }
      return await this.writeCharacteristicFast(this.mapSyncChar, packet);
    });
  }

  /**
   * Transmits live Flat Map pose (Opcode 0xFF 0x08) over `CONTROL_CHAR`.
   */
  async sendMapPose(
    lat: number,
    lng: number,
    headingDeg: number,
    scalePxPerMeter: number,
    opts: { flatMap: boolean }
  ): Promise<boolean> {
    if (this.isOtaActive) return false;
    const packet = BlePacketProtocol.encodeMapPoseCommand(lat, lng, headingDeg, scalePxPerMeter, opts);
    return await this.sendControlCommand(packet);
  }

  /**
   * Transmits Auto-Reroute toggle (Opcode 0xFF 0x09) over `CONTROL_CHAR`.
   */
  async sendAutoReroute(enabled: boolean): Promise<boolean> {
    if (this.isOtaActive) return false;
    return await this.sendControlCommand(BlePacketProtocol.encodeAutoRerouteCommand(enabled));
  }

  /**
   * Queries which tiles in `tiles` are missing from the Kilas onboard map store (`0x01` -> `0x81`).
   */
  async queryMapTiles(
    tiles: Array<{ tx: number; ty: number; crc16?: number }>
  ): Promise<{ missingIndices: number[]; cachedTiles: number; freeKb: number; backend: KilasMapBackend } | null> {
    if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
      return null;
    }
    if (tiles.length === 0) {
      const cur = get(this.mapStoreState);
      return {
        missingIndices: [],
        cachedTiles: cur.cachedTiles,
        freeKb: cur.freeKb,
        backend: cur.backend
      };
    }

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return null;
      }

      const missingIndices: number[] = [];
      let cachedTiles = get(this.mapStoreState).cachedTiles;
      let freeKb = get(this.mapStoreState).freeKb;
      let backend = get(this.mapStoreState).backend;

      try {
        for (let base = 0; base < tiles.length; base += 40) {
          if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
            return null;
          }
          const batch = tiles.slice(base, base + 40);
          const packet = BlePacketProtocol.encodeMapQueryTiles(batch);
          const rspPromise = this.waitForMapSyncResponse('query_result', 4000);
          const wrote = await this.writeMapSyncPacket(packet);
          if (!wrote) {
            this.rejectMapSyncWaiter('query_result', new Error('Failed to write MAP_SYNC query'));
            await rspPromise.catch(() => {});
            return null;
          }

          const rsp = await rspPromise;
          cachedTiles = rsp.cachedTiles;
          freeKb = rsp.freeKb;
          backend = BleService.decodeMapBackend(rsp.backend);

          for (let i = 0; i < batch.length; i++) {
            const byte = rsp.cachedBitmask[i >> 3] ?? 0;
            if ((byte & (1 << (i & 7))) === 0) {
              missingIndices.push(base + i);
            }
          }
        }

        return { missingIndices, cachedTiles, freeKb, backend };
      } catch {
        return null;
      }
    });
  }

  /**
   * Uploads a single vector map tile (`12..4096` bytes) to the Kilas onboard map store.
   */
  async putMapTile(tx: number, ty: number, payload: Uint8Array): Promise<boolean> {
    if (
      !this.mapSyncChar ||
      !this.isConnected() ||
      this.isOtaActive ||
      payload.length < 12 ||
      payload.length > 4096
    ) {
      return false;
    }

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return false;
      }

      try {
        if (payload.length <= 480) {
          const rspPromise = this.waitForMapSyncResponse('tile_ack', 5000);
          const wrote = await this.writeMapSyncPacket(
            BlePacketProtocol.encodeMapPutSingle(tx, ty, payload)
          );
          if (!wrote) {
            this.rejectMapSyncWaiter('tile_ack', new Error('Failed to write MAP_SYNC put single'));
            await rspPromise.catch(() => {});
            return false;
          }
          const rsp = await rspPromise;
          return rsp.status === 0;
        }

        const startOk = await this.writeMapSyncPacket(
          BlePacketProtocol.encodeMapPutStart(tx, ty, payload.length)
        );
        if (!startOk) return false;

        let chunkCount = 0;
        for (let offset = 0; offset < payload.length; offset += 460) {
          if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
            return false;
          }
          const end = Math.min(offset + 460, payload.length);
          const chunkOk = await this.writeMapSyncPacket(
            BlePacketProtocol.encodeMapPutChunk(offset, payload.subarray(offset, end))
          );
          if (!chunkOk) return false;
          chunkCount++;
          if (chunkCount % 4 === 0 && end < payload.length) {
            await new Promise((r) => setTimeout(r, 6));
          }
        }

        const rspPromise = this.waitForMapSyncResponse('tile_ack', 6000);
        const commitOk = await this.writeMapSyncPacket(
          BlePacketProtocol.encodeMapPutCommit(tx, ty)
        );
        if (!commitOk) {
          this.rejectMapSyncWaiter('tile_ack', new Error('Failed to write MAP_SYNC put commit'));
          await rspPromise.catch(() => {});
          return false;
        }
        const rsp = await rspPromise;
        return rsp.status === 0;
      } catch {
        return false;
      }
    });
  }

  private async sendMapSyncStatsCommand(
    packet: Uint8Array,
    timeoutMs: number
  ): Promise<KilasMapStoreState | null> {
    if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
      return null;
    }

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return null;
      }

      try {
        const rspPromise = this.waitForMapSyncResponse('stats', timeoutMs);
        const wrote = await this.writeMapSyncPacket(packet);
        if (!wrote) {
          this.rejectMapSyncWaiter('stats', new Error('Failed to write MAP_SYNC stats command'));
          await rspPromise.catch(() => {});
          return null;
        }
        await rspPromise;
        return get(this.mapStoreState);
      } catch {
        return null;
      }
    });
  }

  /**
   * Refreshes Kilas onboard map store statistics (`0x06` -> `0x83`).
   */
  async refreshMapStats(): Promise<KilasMapStoreState | null> {
    return await this.sendMapSyncStatsCommand(BlePacketProtocol.encodeMapGetStats(), 3000);
  }

  /**
   * Clears all cached map tiles on the connected Kilas device (`0x07` -> `0x83`).
   */
  async clearKilasMaps(): Promise<boolean> {
    const state = await this.sendMapSyncStatsCommand(BlePacketProtocol.encodeMapClear(), 8000);
    return state !== null;
  }

  private async sendRouteAckCommand(packet: Uint8Array, timeoutMs: number, label: string): Promise<boolean> {
    const rspPromise = this.waitForMapSyncResponse('route_ack', timeoutMs);
    const wrote = await this.writeMapSyncPacket(packet);
    if (!wrote) {
      this.rejectMapSyncWaiter('route_ack', new Error(`Failed to write MAP_SYNC ${label}`));
      await rspPromise.catch(() => {});
      return false;
    }
    const rsp = await rspPromise;
    return rsp.status === 0;
  }

  /**
   * Uploads a compact polyline route (`16..8204` bytes) into board RAM over `MAP_SYNC_CHAR` (`0x10..0x13` -> `0x84`).
   */
  async putRoute(routeId: number, payload: Uint8Array): Promise<boolean> {
    if (
      !this.mapSyncChar ||
      !this.isConnected() ||
      this.isOtaActive ||
      payload.length < 16 ||
      payload.length > 8204
    ) {
      return false;
    }

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return false;
      }

      try {
        if (payload.length <= 480) {
          return await this.sendRouteAckCommand(
            BlePacketProtocol.encodeRoutePutSingle(routeId, payload),
            5000,
            'route put single'
          );
        }

        const startOk = await this.writeMapSyncPacket(
          BlePacketProtocol.encodeRoutePutStart(routeId, payload.length)
        );
        if (!startOk) return false;

        let chunkCount = 0;
        for (let offset = 0; offset < payload.length; offset += 460) {
          if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
            return false;
          }
          const end = Math.min(offset + 460, payload.length);
          const chunkOk = await this.writeMapSyncPacket(
            BlePacketProtocol.encodeRoutePutChunk(offset, payload.subarray(offset, end))
          );
          if (!chunkOk) return false;
          chunkCount++;
          if (chunkCount % 4 === 0 && end < payload.length) {
            await new Promise((r) => setTimeout(r, 6));
          }
        }

        return await this.sendRouteAckCommand(
          BlePacketProtocol.encodeRoutePutCommit(routeId),
          6000,
          'route put commit'
        );
      } catch {
        return false;
      }
    });
  }

  /**
   * Clears the active RAM route on the connected Kilas device over `MAP_SYNC_CHAR` (`0x14` -> `0x84`).
   */
  async clearRoute(): Promise<boolean> {
    if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
      return false;
    }

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return false;
      }

      try {
        return await this.sendRouteAckCommand(
          BlePacketProtocol.encodeRouteClear(),
          4000,
          'route clear'
        );
      } catch {
        return false;
      }
    });
  }

  /**
   * Lists recorded `.atp` trips stored on the connected Kilas device (`0x20` -> `0x85`).
   */
  async listKilasTrips(): Promise<KilasTripSummary[]> {
    if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
      return [];
    }

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return [];
      }

      try {
        const rspPromise = this.waitForMapSyncResponse('trip_list', 4000);
        const wrote = await this.writeMapSyncPacket(BlePacketProtocol.encodeTripListRequest());
        if (!wrote) {
          this.rejectMapSyncWaiter('trip_list', new Error('Failed to write MAP_SYNC trip list request'));
          await rspPromise.catch(() => {});
          return [];
        }
        const rsp = await rspPromise;
        return rsp.trips;
      } catch {
        return [];
      }
    });
  }

  /**
   * Downloads a `.atp` trip binary from the connected Kilas device by looping `0x21` chunks until `offset >= totalSize` (capped at 64 KB).
   */
  async downloadKilasTrip(tripId: number): Promise<Uint8Array | null> {
    if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
      return null;
    }

    const MAX_TRIP_BYTES = 64 * 1024;
    const expectedTripId = tripId >>> 0;

    return await this.runMapSyncExclusive(async () => {
      if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
        return null;
      }

      try {
        let offset = 0;
        let totalSize = 0;
        let buffer: Uint8Array | null = null;

        while (true) {
          if (!this.mapSyncChar || !this.isConnected() || this.isOtaActive) {
            return null;
          }
          const rspPromise = this.waitForMapSyncResponse('trip_chunk', 5000);
          const wrote = await this.writeMapSyncPacket(
            BlePacketProtocol.encodeTripReadChunk(expectedTripId, offset)
          );
          if (!wrote) {
            this.rejectMapSyncWaiter('trip_chunk', new Error('Failed to write MAP_SYNC trip read chunk'));
            await rspPromise.catch(() => {});
            return null;
          }

          const rsp = await rspPromise;
          if (rsp.status !== 0 || rsp.tripId !== expectedTripId) {
            return null;
          }

          if (buffer === null) {
            totalSize = rsp.totalSize;
            if (totalSize === 0 || totalSize > MAX_TRIP_BYTES) {
              return null;
            }
            buffer = new Uint8Array(totalSize);
          }

          if (rsp.offset !== offset || rsp.data.length === 0) {
            return null;
          }

          const copyLen = Math.min(rsp.data.length, totalSize - offset);
          buffer.set(rsp.data.subarray(0, copyLen), offset);
          offset += copyLen;

          if (offset >= totalSize) {
            return buffer;
          }
        }
      } catch {
        return null;
      }
    });
  }

  /**
   * Lists onboard Kilas trips, skips already-saved `kilas_<tripId>` records, and downloads + saves missing ones locally.
   */
  async syncAllKilasTripsToLocal(): Promise<{ synced: number; skipped: number; failed: number }> {
    const result = { synced: 0, skipped: 0, failed: 0 };
    const trips = await this.listKilasTrips();
    if (trips.length === 0) {
      return result;
    }

    const existingLogs = await offlineStorageService.getAllRideLogs();
    const existingIds = new Set(existingLogs.map((l) => l.id));

    for (const trip of trips) {
      const localId = `kilas_${trip.tripId}`;
      if (existingIds.has(localId)) {
        result.skipped++;
        continue;
      }

      const raw = await this.downloadKilasTrip(trip.tripId);
      if (!raw) {
        result.failed++;
        continue;
      }

      const record = BlePacketProtocol.decodeAtpTripBinary(raw);
      if (!record) {
        result.failed++;
        continue;
      }

      const saved = await offlineStorageService.saveRideLog(record);
      if (saved) {
        existingIds.add(record.id);
        result.synced++;
      } else {
        result.failed++;
      }
    }

    return result;
  }

  /**
   * Clears all stored trips on the connected Kilas device (`0x23` -> `0x83`).
   */
  async clearKilasTrips(): Promise<boolean> {
    const state = await this.sendMapSyncStatsCommand(BlePacketProtocol.encodeTripClearAll(), 8000);
    return state !== null;
  }

  /**
   * Enables or disables onboard trip recording on the connected Kilas device (`0x24` -> `0x83`).
   */
  async setKilasTripRecording(enabled: boolean): Promise<boolean> {
    const state = await this.sendMapSyncStatsCommand(
      BlePacketProtocol.encodeTripSetRecording(enabled),
      4000
    );
    return state !== null;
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

  private flushTransmissionMetrics(): void {
    if (this.metricsPublishTimer) {
      clearTimeout(this.metricsPublishTimer);
      this.metricsPublishTimer = null;
    }
    this.lastMetricsPublishTime = Date.now();
    const packetsSent = this.internalPacketsSent;
    const bytesSent = this.internalBytesSent;
    const lastPacketTime = this.internalLastPacketTime;
    this.metrics.update((m) => ({
      ...m,
      packetsSent,
      bytesSent,
      lastPacketTime
    }));
  }

  private recordTransmissionMetrics(bytes: number): void {
    this.internalPacketsSent += 1;
    this.internalBytesSent += bytes;
    const now = Date.now();
    this.internalLastPacketTime = now;

    const elapsed = now - this.lastMetricsPublishTime;
    if (elapsed >= BleService.METRICS_THROTTLE_MS) {
      this.flushTransmissionMetrics();
    } else if (!this.metricsPublishTimer) {
      this.metricsPublishTimer = setTimeout(() => {
        this.flushTransmissionMetrics();
      }, BleService.METRICS_THROTTLE_MS - elapsed);
    }
  }

  // ==================== WIRELESS BLE OTA ====================

  private updateOtaState(partial: Partial<OtaState>): void {
    this.otaState.update((s) => ({ ...s, ...partial }));
  }

  private resolveHardwareTypeId(hw: HardwareDisplayDescriptor | undefined): number | null {
    if (!hw) return null;
    if (typeof hw.hardwareTypeId === 'number') return hw.hardwareTypeId;
    for (const [idStr, desc] of Object.entries(HARDWARE_DISPLAY_TYPES)) {
      if (desc.displayType === hw.displayType) {
        return Number(idStr);
      }
    }
    return null;
  }

  private rejectOtaWaiter(err: Error): void {
    if (this.otaWaiter) {
      const waiter = this.otaWaiter;
      this.otaWaiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(err);
    }
  }

  private handleOtaNotification(bytes: Uint8Array): void {
    const rsp = BlePacketProtocol.decodeOtaResponse(bytes);
    if (!rsp || !this.otaWaiter) return;

    if (rsp.type === this.otaWaiter.expectedType || rsp.status !== OTA_STATUS.OK) {
      const waiter = this.otaWaiter;
      this.otaWaiter = null;
      clearTimeout(waiter.timer);
      waiter.resolve(rsp);
    }
  }

  private waitForOtaResponse(expectedType: OtaResponse['type'], timeoutMs = 10000): Promise<OtaResponse> {
    this.rejectOtaWaiter(new Error('Superseded by new OTA waiter'));
    return new Promise<OtaResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.otaWaiter && this.otaWaiter.resolve === resolve) {
          this.otaWaiter = null;
          reject(new Error(`OTA timeout waiting for ${expectedType}`));
        }
      }, timeoutMs);
      this.otaWaiter = { expectedType, resolve, reject, timer };
    });
  }

  private async writeOtaWithResponse(data: Uint8Array): Promise<void> {
    if (!this.otaChar) throw new Error('OTA characteristic unavailable');
    if (typeof this.otaChar.writeValueWithResponse === 'function') {
      await this.otaChar.writeValueWithResponse(data as unknown as BufferSource);
    } else {
      await this.otaChar.writeValue(data as unknown as BufferSource);
    }
  }

  private async writeOtaWithoutResponse(data: Uint8Array): Promise<void> {
    if (!this.otaChar) throw new Error('OTA characteristic unavailable');
    if (typeof this.otaChar.writeValueWithoutResponse === 'function') {
      await this.otaChar.writeValueWithoutResponse(data as unknown as BufferSource);
    } else {
      await this.writeOtaWithResponse(data);
    }
  }

  private static toHex(bytes: Uint8Array): string {
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  private resolveOtaSource(source?: OtaFirmwareSource): OtaFirmwareSource {
    if (!isDevBuild()) return 'github';
    return source === 'github' || source === 'local' ? source : 'local';
  }

  private resolveBoardId(hw: HardwareDisplayDescriptor | undefined): string | null {
    if (!hw) return null;
    const dt = (hw.displayType || '').toLowerCase();
    if (dt.includes('waveshare') || dt.includes('amoled')) {
      return 'waveshare_s3_amoled_175';
    }
    if (dt.includes('oled') || dt.includes('ssd1306') || dt.includes('mono')) {
      return 'ssd1306_oled';
    }
    const hwTypeId = this.resolveHardwareTypeId(hw);
    if (hwTypeId === 4 || hwTypeId === 1) {
      return 'waveshare_s3_amoled_175';
    }
    return null;
  }

  private static parseReleaseSemver(tagName: string | undefined | null): string | null {
    if (typeof tagName !== 'string') return null;
    const trimmed = tagName.trim();
    if (!trimmed) return null;
    const match = trimmed.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);
    return match ? match[1] : trimmed.replace(/^v/i, '') || null;
  }

  /**
   * Checks for OTA firmware updates from GitHub Releases (`'github'`) or local dev manifest (`'local'`).
   * In production builds, `'github'` is always enforced.
   */
  async checkOtaUpdate(source?: OtaFirmwareSource): Promise<boolean> {
    const resolvedSource = this.resolveOtaSource(source);

    if (!this.server?.connected || !this.otaChar) {
      this.updateOtaState({
        supported: false,
        updateAvailable: false,
        downloadUrl: null,
        source: resolvedSource
      });
      return false;
    }

    const hw = get(this.metrics).device?.hardware;
    const hwTypeId = this.resolveHardwareTypeId(hw);
    const currentVersion = hw?.firmwareVersion ?? null;

    this.updateOtaState({
      supported: true,
      phase: 'checking',
      currentVersion,
      boardName: hw?.displayName ?? null,
      downloadUrl: null,
      source: resolvedSource,
      error: null
    });

    try {
      if (resolvedSource === 'github') {
        this.matchedManifestEntry = null;
        const boardId = this.resolveBoardId(hw);
        const expectedAssetName = boardId ? `arahin_${boardId}_ota.bin` : null;

        let release: { tag_name?: string; draft?: boolean; assets?: Array<{ name?: string; browser_download_url?: string }> } | null = null;
        const latestRes = await fetch(`${GITHUB_RELEASES_API}/latest`, {
          cache: 'no-store',
          headers: { Accept: 'application/vnd.github+json' }
        });
        if (latestRes.ok) {
          release = await latestRes.json();
        } else if (latestRes.status === 404) {
          const listRes = await fetch(GITHUB_RELEASES_API, {
            cache: 'no-store',
            headers: { Accept: 'application/vnd.github+json' }
          });
          if (!listRes.ok) {
            throw new Error(`GitHub Releases fetch failed (HTTP ${listRes.status})`);
          }
          const releases = await listRes.json();
          if (Array.isArray(releases)) {
            release = releases.find((r) => !r?.draft) ?? null;
          }
        } else {
          throw new Error(`GitHub Releases fetch failed (HTTP ${latestRes.status})`);
        }

        const assets = Array.isArray(release?.assets) ? release.assets : [];
        const matchedAsset = expectedAssetName
          ? assets.find((a) => a?.name === expectedAssetName && typeof a?.browser_download_url === 'string') ?? null
          : null;
        const downloadUrl = matchedAsset?.browser_download_url ?? null;
        const latestVersion = BleService.parseReleaseSemver(release?.tag_name);
        const updateAvailable =
          Boolean(downloadUrl && latestVersion && currentVersion) &&
          BlePacketProtocol.compareSemver(currentVersion!, latestVersion!) < 0;

        this.updateOtaState({
          phase: 'idle',
          currentVersion,
          latestVersion,
          updateAvailable,
          boardName: hw?.displayName ?? boardId ?? null,
          downloadUrl,
          source: 'github',
          error: null
        });

        return updateAvailable;
      }

      const res = await fetch('/firmware/ota_manifest.json', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Manifest fetch failed (HTTP ${res.status})`);
      }
      const manifest = await res.json();
      const rawEntries: OtaManifestEntry[] = Array.isArray(manifest)
        ? manifest
        : Array.isArray(manifest?.boards)
          ? manifest.boards
          : manifest?.boards && typeof manifest.boards === 'object'
            ? (Object.values(manifest.boards) as OtaManifestEntry[])
            : Array.isArray(manifest?.targets)
              ? manifest.targets
              : Array.isArray(manifest?.entries)
                ? manifest.entries
                : Array.isArray(manifest?.firmware)
                  ? manifest.firmware
                  : [];

      const entry =
        hwTypeId !== null
          ? rawEntries.find((e) => Number(e.hardware_type_id) === hwTypeId) ?? null
          : null;

      this.matchedManifestEntry = entry;
      const latestVersion = entry?.version ?? (typeof manifest?.version === 'string' ? manifest.version : null);
      const downloadUrl = entry?.ota_bin ? `/firmware/${entry.ota_bin}` : null;
      const updateAvailable =
        Boolean(entry && latestVersion && currentVersion) &&
        BlePacketProtocol.compareSemver(currentVersion!, latestVersion!) < 0;

      this.updateOtaState({
        phase: 'idle',
        currentVersion,
        latestVersion,
        updateAvailable,
        boardName: entry?.board_name || entry?.name || entry?.board || hw?.displayName || null,
        downloadUrl,
        source: 'local',
        error: null
      });

      return updateAvailable;
    } catch (err: any) {
      this.updateOtaState({
        phase: 'idle',
        downloadUrl: null,
        error: err?.message || 'Failed to check OTA update'
      });
      return false;
    }
  }

  /**
   * Flashes firmware wirelessly over BLE (`OTA_CHAR`).
   * Downloads the matched board binary from GitHub Releases (`'github'`) or `/firmware/<ota_bin>` (`'local'` in dev).
   */
  async startOtaUpdate(source?: OtaFirmwareSource): Promise<boolean> {
    if (!this.server?.connected || !this.otaChar) {
      this.updateOtaState({ phase: 'error', error: 'OTA characteristic is not available on this device' });
      return false;
    }
    if (this.isOtaActive) {
      return false;
    }

    const resolvedSource = this.resolveOtaSource(source);
    this.isOtaActive = true;
    this.otaAborted = false;

    // Pause and clear any pending navigation BLE frames
    if (this.metricsPublishTimer) {
      this.flushTransmissionMetrics();
    }
    if (this.bleTxTimer) {
      clearTimeout(this.bleTxTimer);
      this.bleTxTimer = null;
    }
    this.pendingCombinedFrame = null;
    this.pendingCombinedForce = false;

    try {
      this.updateOtaState({
        phase: 'downloading',
        percent: 0,
        bytesSent: 0,
        totalBytes: 0,
        speedKbps: 0,
        source: resolvedSource,
        error: null
      });

      let firmwareBuffer: ArrayBuffer;
      let expectedSha256Hex: string | null = null;

      if (resolvedSource === 'github') {
        const currentOta = get(this.otaState);
        if (!currentOta.downloadUrl || currentOta.source !== 'github') {
          await this.checkOtaUpdate('github');
        }
        const downloadUrl = get(this.otaState).downloadUrl;
        if (!downloadUrl) {
          throw new Error('No matching OTA firmware asset found in GitHub Releases for this hardware');
        }
        const res = await fetch(downloadUrl, { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`Firmware download failed (HTTP ${res.status})`);
        }
        firmwareBuffer = await res.arrayBuffer();
      } else {
        if (!this.matchedManifestEntry || get(this.otaState).source !== 'local') {
          await this.checkOtaUpdate('local');
        }
        const entry = this.matchedManifestEntry;
        if (!entry || !entry.ota_bin) {
          throw new Error('No matching OTA firmware found in manifest for this hardware');
        }
        const res = await fetch(`/firmware/${entry.ota_bin}`, { cache: 'no-store' });
        if (!res.ok) {
          throw new Error(`Firmware download failed (HTTP ${res.status})`);
        }
        firmwareBuffer = await res.arrayBuffer();
        expectedSha256Hex = (entry.sha256 || entry.ota_sha256 || '').trim().toLowerCase() || null;
      }

      if (this.otaAborted) return false;

      const firmwareBytes = new Uint8Array(firmwareBuffer);
      const totalBytes = firmwareBytes.length;
      if (totalBytes === 0) {
        throw new Error('Firmware binary is empty');
      }

      // Compute SHA-256 digest
      const digestBuf = await crypto.subtle.digest('SHA-256', firmwareBuffer);
      const sha256Bytes = new Uint8Array(digestBuf);
      if (expectedSha256Hex) {
        const actualHex = BleService.toHex(sha256Bytes);
        if (actualHex !== expectedSha256Hex) {
          throw new Error('Firmware SHA-256 checksum mismatch against manifest');
        }
      }

      if (this.otaAborted) return false;

      this.updateOtaState({
        phase: 'flashing',
        totalBytes,
        bytesSent: 0,
        percent: 0,
        speedKbps: 0
      });

      // 1. Send BEGIN and wait for BEGIN_ACK
      const REQUESTED_CHUNK = 480;
      const beginAckPromise = this.waitForOtaResponse('begin_ack', 10000);
      await this.writeOtaWithResponse(
        BlePacketProtocol.encodeOtaBegin(totalBytes, REQUESTED_CHUNK, sha256Bytes)
      );
      const beginAck = await beginAckPromise;
      if (beginAck.type !== 'begin_ack' || beginAck.status !== OTA_STATUS.OK) {
        const code = OTA_STATUS_LABELS[beginAck.status] ?? `0x${beginAck.status.toString(16)}`;
        throw new Error(`OTA BEGIN rejected (${code})`);
      }

      const chunkSize = Math.max(20, Math.min(480, beginAck.maxChunk || 240));
      const WINDOW_SIZE = 16;
      const startTimeMs = Date.now();

      // 2. Stream DATA chunks in windows of 16
      let offset = 0;
      let seq = 0;
      while (offset < totalBytes) {
        if (this.otaAborted) return false;

        const end = Math.min(offset + chunkSize, totalBytes);
        const payload = firmwareBytes.subarray(offset, end);
        const packet = BlePacketProtocol.encodeOtaData(seq, payload);

        const isLastChunk = end >= totalBytes;
        const isWindowEnd = (seq % WINDOW_SIZE) === (WINDOW_SIZE - 1) || isLastChunk;

        if (isWindowEnd) {
          const progressPromise = this.waitForOtaResponse('progress_ack', 10000);
          await this.writeOtaWithResponse(packet);
          const progressAck = await progressPromise;
          if (progressAck.type !== 'progress_ack' || progressAck.status !== OTA_STATUS.OK) {
            const code = OTA_STATUS_LABELS[progressAck.status] ?? `0x${progressAck.status.toString(16)}`;
            throw new Error(`OTA chunk error at seq ${seq} (${code})`);
          }
        } else {
          await this.writeOtaWithoutResponse(packet);
        }

        offset = end;
        seq = (seq + 1) & 0xFFFF;

        const elapsedSec = Math.max(0.05, (Date.now() - startTimeMs) / 1000);
        const speedKbps = Number(((offset / 1024) / elapsedSec).toFixed(1));
        const percent = Math.min(99, Math.round((offset / totalBytes) * 100));

        this.updateOtaState({
          bytesSent: offset,
          percent,
          speedKbps
        });
      }

      if (this.otaAborted) return false;

      // 3. Send END and wait for END_ACK
      this.updateOtaState({ phase: 'verifying', percent: 99 });
      const endAckPromise = this.waitForOtaResponse('end_ack', 15000);
      await this.writeOtaWithResponse(BlePacketProtocol.encodeOtaEnd());
      const endAck = await endAckPromise;
      if (endAck.type !== 'end_ack' || endAck.status !== OTA_STATUS.OK) {
        const code = OTA_STATUS_LABELS[endAck.status] ?? `0x${endAck.status.toString(16)}`;
        throw new Error(`OTA verification failed (${code})`);
      }

      // 4. Device will reboot into new partition; let auto-reconnect pick it up
      this.updateOtaState({
        phase: 'rebooting',
        percent: 100,
        bytesSent: totalBytes,
        updateAvailable: false
      });

      setTimeout(() => {
        if (get(this.otaState).phase === 'rebooting') {
          this.updateOtaState({ phase: 'done' });
        }
      }, 2500);

      return true;
    } catch (err: any) {
      if (this.otaAborted) {
        return false;
      }
      if (this.server?.connected && this.otaChar) {
        try {
          await this.writeOtaWithResponse(BlePacketProtocol.encodeOtaAbort());
        } catch {
          // ignore abort write error
        }
      }
      this.updateOtaState({
        phase: 'error',
        error: err?.message || 'Wireless OTA update failed'
      });
      return false;
    } finally {
      this.isOtaActive = false;
    }
  }

  /**
   * Aborts an in-progress wireless BLE OTA transfer and resets OTA state.
   */
  async abortOtaUpdate(): Promise<void> {
    this.otaAborted = true;
    this.rejectOtaWaiter(new Error('OTA aborted by user'));

    if (this.server?.connected && this.otaChar) {
      try {
        await this.writeOtaWithResponse(BlePacketProtocol.encodeOtaAbort());
      } catch {
        // ignore abort error
      }
    }

    this.isOtaActive = false;
    this.updateOtaState({
      phase: 'idle',
      percent: 0,
      bytesSent: 0,
      totalBytes: 0,
      speedKbps: 0,
      error: null
    });
  }
}

export const bleService = new BleService();
export const kilasMapStoreState = bleService.mapStoreState;
