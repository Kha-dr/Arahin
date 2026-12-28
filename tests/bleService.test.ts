import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import { BleService, type BleMetrics } from '../src/lib/services/BleService';
import { BlePacketProtocol } from '../src/lib/engine/BlePacketProtocol';
import { bleService, clearRoute, hudConfig } from '../src/lib/stores/spatialStore';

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
    vectorChar: ReturnType<typeof makeChar>;
    intersectionChar: ReturnType<typeof makeChar>;
    tbtChar: ReturnType<typeof makeChar>;
    minTxIntervalMs: number;
  };

  internal.server = { connected: true };
  internal.combinedChar = makeChar('combined');
  internal.vectorChar = makeChar('vector');
  internal.intersectionChar = makeChar('intersection');
  internal.tbtChar = makeChar('tbt');
  internal.minTxIntervalMs = 25;

  return { service, writes };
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

    const separateResult = await service.sendSeparatePackets(dummyFrame, dummyFrame, dummyFrame);
    assert.equal(separateResult, false);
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
      const initialVec = new Uint8Array([0x01, 0x02]);
      const structuralTbt = new Uint8Array([0x89, 0x03, 0x64, 0x00, 0x04, 0x54, 0x65, 0x73, 0x74]);
      const initialFrame = BlePacketProtocol.encodeCombinedFrame(initialVec, new Uint8Array(0), initialTbt(structuralTbt));
      const queuedStructuralFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array([0x03, 0x04]),
        new Uint8Array(0),
        structuralTbt
      );
      const clearFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array(0),
        new Uint8Array(0),
        new Uint8Array([0x00])
      );

      // 1. Send initial frame immediately so minTxIntervalMs throttle becomes active
      assert.equal(await service.sendCombinedFrame(initialFrame), true);
      assert.equal(writes.length, 1);

      // 2. Queue a structural frame while throttled
      assert.equal(await service.sendCombinedFrame(queuedStructuralFrame), true);
      // 3. Queue a route-clear frame (even without force) — must NOT inherit stale structural TBT
      assert.equal(await service.sendCombinedFrame(clearFrame), true);

      await wait(45);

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
        new Uint8Array(0),
        new Uint8Array([0x00])
      );
      const structuralFrame = BlePacketProtocol.encodeCombinedFrame(
        new Uint8Array([0x05, 0x06]),
        new Uint8Array(0),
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
        BlePacketProtocol.encodeCombinedFrame(new Uint8Array([0x07, 0x08]), new Uint8Array(0), new Uint8Array([0x81, 0x02]))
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

  test('separate mode: [0x00] clear-route TBT is never overwritten by a pending structural TBT packet and force=true clears dedup', async () => {
    const { service, writes } = createMockConnectedBleService();
    try {
      const vec = new Uint8Array([0x01, 0x02]);
      const inter = new Uint8Array([0x0A, 0x0B]);
      const structuralTbt = new Uint8Array([0x89, 0x03, 0x64, 0x00]);
      const clearTbt = new Uint8Array([0x00]);

      // 1. Initial immediate transmission populates lastSentVector / lastSentIntersections
      assert.equal(await service.sendSeparatePackets(vec, inter, structuralTbt), true);
      const initialWritesCount = writes.length;
      assert.equal(initialWritesCount, 3);

      // 2. While throttled, queue a structural TBT, then queue clearTbt [0x00]
      assert.equal(await service.sendSeparatePackets(new Uint8Array([0x09]), inter, structuralTbt), true);
      assert.equal(await service.sendSeparatePackets(new Uint8Array(0), new Uint8Array(0), clearTbt, true), true);

      await wait(45);

      const tbtWrites = writes.slice(initialWritesCount).filter((w) => w.char === 'tbt');
      assert.equal(tbtWrites.length, 1);
      assert.deepEqual(Array.from(tbtWrites[0].data), [0x00]);

      // 3. Subsequent forced send with identical vec/inter still transmits (dedup cache was cleared)
      await wait(35);
      const beforeForced = writes.length;
      assert.equal(await service.sendSeparatePackets(vec, inter, clearTbt, true), true);
      const afterForced = writes.slice(beforeForced);
      assert.deepEqual(
        afterForced.map((w) => w.char),
        ['vector', 'intersection', 'tbt']
      );
      assert.deepEqual(Array.from(afterForced[2].data), [0x00]);
    } finally {
      await service.disconnect();
    }
  });

  test('spatialStore.clearRoute() passes force=true when connected in combined or separate mode', async () => {
    const origSendCombined = bleService.sendCombinedFrame.bind(bleService);
    const origSendSeparate = bleService.sendSeparatePackets.bind(bleService);
    const prevMode = get(hudConfig).bleMode;
    const prevMetrics = get(bleService.metrics);

    const combinedCalls: { frame: Uint8Array; force: boolean | undefined }[] = [];
    const separateCalls: { v: Uint8Array; i: Uint8Array; t: Uint8Array; force: boolean | undefined }[] = [];

    bleService.sendCombinedFrame = async (frame: Uint8Array, force?: boolean) => {
      combinedCalls.push({ frame, force });
      return true;
    };
    bleService.sendSeparatePackets = async (v: Uint8Array, i: Uint8Array, t: Uint8Array, force?: boolean) => {
      separateCalls.push({ v, i, t, force });
      return true;
    };
    bleService.metrics.set({ ...prevMetrics, status: 'connected' });

    try {
      hudConfig.update((c) => ({ ...c, bleMode: 'combined' }));
      clearRoute();
      assert.equal(combinedCalls.length, 1);
      assert.equal(combinedCalls[0].force, true);
      assert.deepEqual(Array.from(combinedCalls[0].frame), [0x00, 0x00, 0x01, 0x00]);

      hudConfig.update((c) => ({ ...c, bleMode: 'separate' }));
      clearRoute();
      assert.equal(separateCalls.length, 1);
      assert.equal(separateCalls[0].force, true);
      assert.equal(separateCalls[0].v.length, 0);
      assert.equal(separateCalls[0].i.length, 0);
      assert.deepEqual(Array.from(separateCalls[0].t), [0x00]);
    } finally {
      bleService.sendCombinedFrame = origSendCombined;
      bleService.sendSeparatePackets = origSendSeparate;
      bleService.metrics.set(prevMetrics);
      hudConfig.update((c) => ({ ...c, bleMode: prevMode }));
    }
  });
});

function initialTbt(tbt: Uint8Array): Uint8Array {
  return new Uint8Array(tbt);
}
