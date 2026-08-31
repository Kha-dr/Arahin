import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { WakeLockService } from '../src/lib/services/WakeLockService';

describe('WakeLockService Tests', () => {
  test('should initialize with isActive = false', () => {
    const service = new WakeLockService();
    let active = true;
    const unsub = service.isActive.subscribe((val) => (active = val));
    unsub();
    assert.equal(active, false);
  });

  test('should handle unsupported environment gracefully without crashing', async () => {
    const service = new WakeLockService();
    assert.equal(service.isSupported(), false); // Node environment has no navigator.wakeLock
    const result = await service.request();
    assert.equal(result, false);
    await service.release();
    assert.equal(service.isSupported(), false);
  });
});
