import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BleService, type BleMetrics } from '../src/lib/services/BleService';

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
});
