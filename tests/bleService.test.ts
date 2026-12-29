import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { BleService, type BleMetrics } from '../src/lib/services/BleService';
import {
  BLE_GATT_UUIDS,
  BlePacketProtocol,
  HARDWARE_DISPLAY_TYPES,
  MAP_SYNC_OP_QUERY,
  MAP_SYNC_OP_ROUTE_CLEAR,
  MAP_SYNC_OP_ROUTE_PUT_CHUNK,
  MAP_SYNC_OP_ROUTE_PUT_COMMIT,
  MAP_SYNC_OP_ROUTE_PUT_SINGLE,
  MAP_SYNC_OP_ROUTE_PUT_START,
  MAP_SYNC_RSP_QUERY,
  MAP_SYNC_RSP_ROUTE_ACK
} from '../src/lib/engine/BlePacketProtocol';
import {
  bleService,
  clearRoute,
  currentRoute,
  hudConfig,
  offlineStorageService,
  saveCurrentRoute,
  sendFullHudSettings
} from '../src/lib/stores/spatialStore';

function createMockConnectedBleService() {
  const service = new BleService();
  const writes: { char: string; data: Uint8Array }[] = [];

    const makeChar = (name: string) => ({
    writeValueWithoutResponse: async (data: BufferSource) => {
      const view = data instanceof Uint8Array
        ? new Uint8Array(data)
        : new Uint8Array(data as ArrayBuffer);
      writes.push({ char: name, data: view });
    }
  });

  const internal = service as unknown as {
    server: { connected: boolean };
    combinedChar: ReturnType<typeof makeChar>;
    mapSyncChar: ReturnType<typeof makeChar>;
    minTxIntervalMs: number;
    handleMapSyncNotification: (bytes: Uint8Array) => void;
  };

  internal.server = { connected: true };
  internal.combinedChar = makeChar('combined');
  internal.mapSyncChar = makeChar('mapSync');
  internal.minTxIntervalMs = 25;

  const emitRouteAck = (status: number, routeId: number, pointCount: number) => {
    const ack = new Uint8Array(6);
    const view = new DataView(ack.buffer);
    ack[0] = MAP_SYNC_RSP_ROUTE_ACK;
    ack[1] = status;
    view.setUint16(2, routeId, true);
    view.setUint16(4, pointCount, true);
    internal.handleMapSyncNotification(ack);
  };

  return { service, writes, emitRouteAck };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('BleService Tests', () => {
  test('should initialize with disconnected status and initial metrics', () => {
    const service = new BleService();
    let currentMetrics!: BleMetrics;
    const unsub = service.metrics.subscribe((m) => (currentMetrics = m));
    unsub();

    assert.ok(currentMetrics);
    assert.equal(currentMetrics.packetsSent, 0);
    assert.equal(currentMetrics.bytesSent, 0);
    assert.equal(currentMetrics.device, null);
  });

  test('should report isSupported = false in Node environment', () => {
    const service = new BleService();
    assert.equal(service.isSupported(), false);
  });

  test('should handle connect() in unsupported environment gracefully without crashing', async () => {
    const service = new BleService();
    const result = await service.connect();
    assert.equal(result, false);

    let status = '';
    const unsub = service.metrics.subscribe((m) => (status = m.status));
    unsub();
    assert.equal(status, 'unsupported');
  });

  test('should return false cleanly when sending frames while disconnected', async () => {
    const service = new BleService();
    const dummyFrame = new Uint8Array([0x01, 0x02, 0x03]);

    const combinedResult = await service.sendCombinedFrame(dummyFrame);
    assert.equal(combinedResult, false);
  });

  test('should cleanly handle disconnect() call when not connected', async () => {
    const service = new BleService();
    await service.disconnect();

    let status = '';
    const unsub = service.metrics.subscribe((m) => (status = m.status));
    unsub();
    assert.equal(status, 'disconnected');
  });

  test('combined mode: [0x00] clear-route TBT is never overwritten by a pending structural TBT frame', async () => {
    const { service, writes } = createMockConnectedBleService();
    try {
      const initialInter = new Uint8Array([0x01, 0x02]);
      const structuralTbt = new Uint8Array([0x89, 0x03, 0x64, 0x00, 0x04, 0x54, 0x65, 0x73, 0x74]);
      const initialFrame = BlePacketProtocol.encodeCombinedFrame(initialInter, initialTbt(structuralTbt));
      const queuedStructuralFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array([0x03, 0x04]),
        structuralTbt
      );
      const clearFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array(0),
        new Uint8Array([0x00])
      );

      service.setRefreshHz(10); // 100ms throttle window for deterministic coalescing under CPU load
      // 1. Send initial frame immediately so minTxIntervalMs throttle becomes active
      assert.equal(await service.sendCombinedFrame(initialFrame), true);
      assert.equal(writes.length, 1);

      // 2. Queue a structural frame while throttled
      assert.equal(await service.sendCombinedFrame(queuedStructuralFrame), true);
      // 3. Queue a route-clear frame (even without force) — must NOT inherit stale structural TBT
      assert.equal(await service.sendCombinedFrame(clearFrame), true);

      await wait(130);

      assert.equal(writes.length, 2);
      assert.deepEqual(Array.from(writes[1].data), Array.from(clearFrame));
    } finally {
      await service.disconnect();
    }
  });

  test('combined mode: sendCombinedFrame(frame, true) bypasses deduplication and discards stale pending frame during in-flight write', async () => {
    const { service, writes } = createMockConnectedBleService();
    try {
      let releaseInFlight!: () => void;
      const inFlightGate = new Promise<void>((resolve) => {
        releaseInFlight = resolve;
      });

      const clearFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array(0),
        new Uint8Array([0x00])
      );
      const structuralFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array([0x05, 0x06]),
        new Uint8Array([0x89, 0x03, 0x64, 0x00])
      );

      // Seed lastSentCombined = clearFrame so non-forced clearFrame would be deduplicated
      assert.equal(await service.sendCombinedFrame(clearFrame), true);
      assert.equal(writes.length, 1);
      assert.equal(await service.sendCombinedFrame(clearFrame), false);

      // Force an in-flight write by blocking writeValueWithoutResponse
      const internal = service as unknown as {
        combinedChar: { writeValueWithoutResponse: (d: BufferSource) => Promise<void> };
        lastBleTxTime: number;
      };
      const origWrite = internal.combinedChar.writeValueWithoutResponse;
      internal.combinedChar.writeValueWithoutResponse = async (data: BufferSource) => {
        await inFlightGate;
        await origWrite(data);
      };
      internal.lastBleTxTime = 0;

      const inFlightPromise = service.sendCombinedFrame(structuralFrame);
      // Queue another structural frame while in-flight, then force-send clearFrame
      await service.sendCombinedFrame(
        BlePacketProtocol.encodeCombinedFrame(new Uint8Array([0x07, 0x08]), new Uint8Array([0x81, 0x02]))
      );
      assert.equal(await service.sendCombinedFrame(clearFrame, true), true);

      releaseInFlight();
      await inFlightPromise;
      await wait(45);

      assert.equal(writes.length, 3);
      assert.deepEqual(Array.from(writes[2].data), Array.from(clearFrame));
    } finally {
      await service.disconnect();
    }
  });

  test('spatialStore.clearRoute() passes force=true when connected', async () => {
    const origSendCombined = bleService.sendCombinedFrame.bind(bleService);
    const prevMetrics = get(bleService.metrics);

    const combinedCalls: { frame: Uint8Array; force: boolean | undefined }[] = [];

    bleService.sendCombinedFrame = async (frame: Uint8Array, force?: boolean) => {
      combinedCalls.push({ frame, force });
      return true;
    };
    bleService.metrics.set({ ...prevMetrics, status: 'connected' });

    try {
      clearRoute();
      assert.equal(combinedCalls.length, 1);
      assert.equal(combinedCalls[0].force, true);
      assert.deepEqual(Array.from(combinedCalls[0].frame), [0x00, 0x01, 0x00]);
    } finally {
      bleService.sendCombinedFrame = origSendCombined;
      bleService.metrics.set(prevMetrics);
    }
  });

  test('getBoardCapabilities() maps disconnected, TFT/AMOLED, and monochrome OLED boards correctly', () => {
    const service = new BleService();
    assert.deepEqual(service.getBoardCapabilities(null), {
      supportsBrightness: true,
      supportsColorTheme: true,
      supportsRotation: true,
      supportsMapStore: false
    });
    assert.deepEqual(service.getBoardCapabilities(HARDWARE_DISPLAY_TYPES[0x00]), {
      supportsBrightness: true,
      supportsColorTheme: true,
      supportsRotation: true,
      supportsMapStore: false
    });
    assert.deepEqual(service.getBoardCapabilities(HARDWARE_DISPLAY_TYPES[0x04]), {
      supportsBrightness: true,
      supportsColorTheme: true,
      supportsRotation: true,
      supportsMapStore: false
    });
    assert.deepEqual(service.getBoardCapabilities(HARDWARE_DISPLAY_TYPES[0x01]), {
      supportsBrightness: false,
      supportsColorTheme: false,
      supportsRotation: true,
      supportsMapStore: false
    });
  });

  test('decodeHardwareDescriptor() decodes 11-byte 0xAA capability flags and overrides displayType heuristic', () => {
    const service = new BleService();
    // 11-byte packet with hw_type = 0x04 (WAVESHARE_AMOLED_175), 466x466, proto 1, fw 1.2.3, capFlags = 0x04 (rotation only)
    const raw11 = new Uint8Array([0xAA, 0x04, 0x01, 0xD2, 0x01, 0xD2, 0x01, 0x01, 0x02, 0x03, 0x04]);
    const desc = BlePacketProtocol.decodeHardwareDescriptor(raw11);
    assert.ok(desc);
    assert.equal(desc.displayType, 'WAVESHARE_AMOLED_175');
    assert.equal(desc.capFlags, 0x04);
    assert.deepEqual(desc.capabilities, {
      supportsColorTheme: false,
      supportsBrightness: false,
      supportsRotation: true,
      supportsMapStore: false
    });
    assert.deepEqual(service.getBoardCapabilities(desc), {
      supportsColorTheme: false,
      supportsBrightness: false,
      supportsRotation: true,
      supportsMapStore: false
    });
  });

  test('decodeHardwareDescriptor() keeps 10-byte legacy 0xAA packet without capabilities and uses displayType fallback', () => {
    const service = new BleService();
    const raw10 = new Uint8Array([0xAA, 0x04, 0x01, 0xD2, 0x01, 0xD2, 0x01, 0x01, 0x02, 0x03]);
    const desc = BlePacketProtocol.decodeHardwareDescriptor(raw10);
    assert.ok(desc);
    assert.equal(desc.displayType, 'WAVESHARE_AMOLED_175');
    assert.equal(desc.capFlags, undefined);
    assert.equal(desc.capabilities, undefined);
    assert.deepEqual(service.getBoardCapabilities(desc), {
      supportsBrightness: true,
      supportsColorTheme: true,
      supportsRotation: true,
      supportsMapStore: false
    });
  });

  test('tryAutoReconnect() returns false without error banner when getDevices is unavailable or connect fails', async () => {
    const service = new BleService();
    assert.equal(await service.tryAutoReconnect(), false);

    const origNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        bluetooth: {
          requestDevice: async () => {
            throw new Error('not used');
          },
          getDevices: async () => [
            {
              id: 'dev-kilas-1',
              name: 'Kilas Arahin HUD',
              gatt: {
                connected: false,
                connect: async () => {
                  throw new Error('Out of range');
                },
                disconnect: () => {},
                getPrimaryService: async () => {
                  throw new Error('unused');
                }
              },
              addEventListener: () => {},
              removeEventListener: () => {}
            }
          ]
        }
      }
    });

    try {
      const ok = await service.tryAutoReconnect();
      assert.equal(ok, false);
      const m = get(service.metrics);
      assert.equal(m.status, 'disconnected');
      assert.equal(m.lastError, null);
    } finally {
      if (origNavDescriptor) {
        Object.defineProperty(globalThis, 'navigator', origNavDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).navigator;
      }
    }
  });

  test('checkOtaUpdate("github") matches board asset, parses semver tag, and stores downloadUrl', async () => {
    const service = new BleService();
    const internal = service as unknown as {
      server: { connected: boolean };
      otaChar: object;
    };
    internal.server = { connected: true };
    internal.otaChar = {};
    service.metrics.set({
      status: 'connected',
      device: {
        id: 'dev-ws',
        name: 'Kilas Arahin',
        supportsCombined: true,
        hardware: {
          ...HARDWARE_DISPLAY_TYPES[0x04],
          firmwareVersion: '1.1.2'
        }
      },
      packetsSent: 0,
      bytesSent: 0,
      lastPacketTime: null,
      lastError: null
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: 'v1.1.4',
        assets: [
          {
            name: 'arahin_other_board_ota.bin',
            browser_download_url: 'https://github.com/Kha-dr/Arahin/releases/download/v1.1.4/arahin_other_board_ota.bin'
          },
          {
            name: 'arahin_waveshare_s3_amoled_175_ota.bin',
            browser_download_url: 'https://github.com/Kha-dr/Arahin/releases/download/v1.1.4/arahin_waveshare_s3_amoled_175_ota.bin'
          }
        ]
      })
    })) as unknown as typeof fetch;

    try {
      const hasUpdate = await service.checkOtaUpdate('github');
      assert.equal(hasUpdate, true);
      const ota = get(service.otaState);
      assert.equal(ota.latestVersion, '1.1.4');
      assert.equal(
        ota.downloadUrl,
        'https://github.com/Kha-dr/Arahin/releases/download/v1.1.4/arahin_waveshare_s3_amoled_175_ota.bin'
      );
      assert.equal(ota.source, 'github');
    } finally {
      globalThis.fetch = origFetch;
      await service.disconnect();
    }
  });

  test('sendFullHudSettings() omits brightness, colorTheme, displayRotation, and locked hardware geometry on connect', async () => {
    const origSendCmd = bleService.sendControlCommand.bind(bleService);
    const prevMetrics = get(bleService.metrics);
    const sent: Uint8Array[] = [];
    bleService.sendControlCommand = async (cmd: Uint8Array) => {
      sent.push(new Uint8Array(cmd));
      return true;
    };
    bleService.metrics.set({
      ...prevMetrics,
      status: 'connected',
      device: {
        id: 'dev-1',
        name: 'Kilas Arahin',
        supportsCombined: true,
        hardware: HARDWARE_DISPLAY_TYPES[0x04]
      }
    });

    try {
      const cfg = { ...get(hudConfig), colorTheme: 'cyan' as const, brightness: 40, displayRotation: 180 as const };
      await sendFullHudSettings(cfg, 90);
      const opcodes = sent.map((pkt) => pkt[1]);
      assert.equal(opcodes.includes(0x01), false); // colorTheme not sent
      assert.equal(opcodes.includes(0x02), false); // brightness not sent
      assert.equal(opcodes.includes(0x05), false); // geometry locked by hardware
      assert.equal(opcodes.includes(0x03), true); // road width sent
      assert.equal(opcodes.includes(0x06), true); // HUD view sent
      assert.equal(opcodes.includes(0x07), true); // mode state sent
      const hudViewPkt = sent.find((p) => p[1] === 0x06)!;
      assert.equal((hudViewPkt[4] >> 6) & 0x03, 0); // displayRotation omitted on connect
      assert.equal(hudViewPkt[4] & 0x01, 0); // legacy bleCompression bit always 0
    } finally {
      bleService.sendControlCommand = origSendCmd;
      bleService.metrics.set(prevMetrics);
    }
  });

  test('putRoute() sends single-write frame for <=480B payloads and resolves on 0x84 route_ack', async () => {
    const { service, writes, emitRouteAck } = createMockConnectedBleService();
    try {
      const payload = new Uint8Array(64).fill(0x55);
      const internal = service as unknown as {
        mapSyncChar: { writeValueWithoutResponse: (d: BufferSource) => Promise<void> };
      };
      const origWrite = internal.mapSyncChar.writeValueWithoutResponse;
      internal.mapSyncChar.writeValueWithoutResponse = async (data: BufferSource) => {
        await origWrite(data);
        queueMicrotask(() => emitRouteAck(0, 7, 13));
      };

      const ok = await service.putRoute(7, payload);
      assert.equal(ok, true);
      assert.equal(writes.length, 1);
      assert.equal(writes[0].char, 'mapSync');
      assert.equal(writes[0].data[0], MAP_SYNC_OP_ROUTE_PUT_SINGLE);
      const view = new DataView(writes[0].data.buffer);
      assert.equal(view.getUint16(1, true), 7);
      assert.equal(view.getUint16(3, true), payload.length);
      assert.equal(writes[0].data.length, 5 + payload.length);

      // Invalid payload bounds (< 16 or > 8204) return false without writing
      assert.equal(await service.putRoute(7, new Uint8Array(15)), false);
      assert.equal(await service.putRoute(7, new Uint8Array(8205)), false);
      assert.equal(writes.length, 1);
    } finally {
      await service.disconnect();
    }
  });

  test('putRoute() sends start, 460B chunks, and commit for >480B payloads and handles 0x84 route_ack', async () => {
    const { service, writes, emitRouteAck } = createMockConnectedBleService();
    try {
      const payload = new Uint8Array(1000);
      for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;

      const internal = service as unknown as {
        mapSyncChar: { writeValueWithoutResponse: (d: BufferSource) => Promise<void> };
      };
      const origWrite = internal.mapSyncChar.writeValueWithoutResponse;
      internal.mapSyncChar.writeValueWithoutResponse = async (data: BufferSource) => {
        await origWrite(data);
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
        if (bytes[0] === MAP_SYNC_OP_ROUTE_PUT_COMMIT) {
          queueMicrotask(() => emitRouteAck(0, 99, 247));
        }
      };

      const ok = await service.putRoute(99, payload);
      assert.equal(ok, true);
      // 1 start + 3 chunks (460 + 460 + 80) + 1 commit = 5 writes
      assert.equal(writes.length, 5);
      assert.equal(writes[0].data[0], MAP_SYNC_OP_ROUTE_PUT_START);
      assert.equal(new DataView(writes[0].data.buffer).getUint16(1, true), 99);
      assert.equal(new DataView(writes[0].data.buffer).getUint16(3, true), 1000);

      assert.equal(writes[1].data[0], MAP_SYNC_OP_ROUTE_PUT_CHUNK);
      assert.equal(new DataView(writes[1].data.buffer).getUint16(1, true), 0);
      assert.equal(writes[1].data.length, 3 + 460);

      assert.equal(writes[2].data[0], MAP_SYNC_OP_ROUTE_PUT_CHUNK);
      assert.equal(new DataView(writes[2].data.buffer).getUint16(1, true), 460);
      assert.equal(writes[2].data.length, 3 + 460);

      assert.equal(writes[3].data[0], MAP_SYNC_OP_ROUTE_PUT_CHUNK);
      assert.equal(new DataView(writes[3].data.buffer).getUint16(1, true), 920);
      assert.equal(writes[3].data.length, 3 + 80);

      assert.equal(writes[4].data[0], MAP_SYNC_OP_ROUTE_PUT_COMMIT);
      assert.equal(new DataView(writes[4].data.buffer).getUint16(1, true), 99);
    } finally {
      await service.disconnect();
    }
  });

  test('clearRoute() sends 0x14 and returns true on status=0 0x84 route_ack (and false on error status)', async () => {
    const { service, writes, emitRouteAck } = createMockConnectedBleService();
    try {
      let ackStatus = 0;
      const internal = service as unknown as {
        mapSyncChar: { writeValueWithoutResponse: (d: BufferSource) => Promise<void> };
      };
      const origWrite = internal.mapSyncChar.writeValueWithoutResponse;
      internal.mapSyncChar.writeValueWithoutResponse = async (data: BufferSource) => {
        await origWrite(data);
        queueMicrotask(() => emitRouteAck(ackStatus, 0, 0));
      };

      assert.equal(await service.clearRoute(), true);
      assert.equal(writes.length, 1);
      assert.deepEqual(Array.from(writes[0].data), [MAP_SYNC_OP_ROUTE_CLEAR]);

      ackStatus = 1;
      assert.equal(await service.clearRoute(), false);
    } finally {
      await service.disconnect();
    }
  });

  test('queryMapTiles() batches by 40 tiles with 10-byte {tx, ty, crc16} entries and aggregates missingIndices', async () => {
    const { service, writes } = createMockConnectedBleService();
    try {
      const internal = service as unknown as {
        mapSyncChar: { writeValueWithoutResponse: (d: BufferSource) => Promise<void> };
        handleMapSyncNotification: (bytes: Uint8Array) => void;
      };
      const origWrite = internal.mapSyncChar.writeValueWithoutResponse;
      internal.mapSyncChar.writeValueWithoutResponse = async (data: BufferSource) => {
        await origWrite(data);
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
        if (bytes[0] === MAP_SYNC_OP_QUERY) {
          const count = bytes[1];
          const bitmaskBytes = Math.ceil(count / 8);
          const rsp = new Uint8Array(11 + bitmaskBytes);
          const rspView = new DataView(rsp.buffer);
          rsp[0] = MAP_SYNC_RSP_QUERY;
          rsp[1] = count;
          // Mark bit 0 cached in each batch (others missing)
          rsp[2] = 0x01;
          rsp[2 + bitmaskBytes] = 1; // SD
          rspView.setUint32(3 + bitmaskBytes, 10, true);
          rspView.setUint32(7 + bitmaskBytes, 2048, true);
          queueMicrotask(() => internal.handleMapSyncNotification(rsp));
        }
      };

      const tiles = Array.from({ length: 42 }, (_, i) => ({
        tx: i,
        ty: -i,
        crc16: (0x1000 + i) & 0xffff
      }));
      const res = await service.queryMapTiles(tiles);
      assert.ok(res);
      assert.equal(writes.length, 2);
      assert.equal(writes[0].data.length, 2 + 40 * 10);
      assert.equal(writes[0].data[1], 40);
      assert.equal(writes[1].data.length, 2 + 2 * 10);
      assert.equal(writes[1].data[1], 2);
      assert.equal(new DataView(writes[1].data.buffer).getUint16(2 + 10 + 8, true), 0x1000 + 41);
      // Tile 0 (batch 0 bit 0) and tile 40 (batch 1 bit 0) are cached; remaining 40 are missing
      assert.equal(res.missingIndices.length, 40);
      assert.equal(res.missingIndices[0], 1);
      assert.equal(res.missingIndices[res.missingIndices.length - 1], 41);
    } finally {
      await service.disconnect();
    }
  });

  test('saveCurrentRoute() explicitly saves active route and returns false when empty', async () => {
    const origSave = offlineStorageService.saveRoute.bind(offlineStorageService);
    const savedCalls: unknown[] = [];
    offlineStorageService.saveRoute = (async (route: unknown) => {
      savedCalls.push(route);
      return null;
    }) as unknown as typeof offlineStorageService.saveRoute;

    try {
      currentRoute.set(null);
      assert.equal(await saveCurrentRoute(), false);
      assert.equal(savedCalls.length, 0);

      currentRoute.set({
        points: [
          { lat: -6.175, lng: 106.827 },
          { lat: -6.176, lng: 106.828 }
        ],
        origin: { lat: -6.175, lng: 106.827 },
        destination: { lat: -6.176, lng: 106.828 },
        originName: 'A',
        destinationName: 'B',
        distanceMeters: 150,
        durationSeconds: 30,
        summary: 'A -> B',
        source: 'offline'
      });
      await saveCurrentRoute(true);
      assert.equal(savedCalls.length, 1);
    } finally {
      currentRoute.set(null);
      offlineStorageService.saveRoute = origSave;
    }
  });
});

function initialTbt(tbt: Uint8Array): Uint8Array {
  return new Uint8Array(tbt);
}
