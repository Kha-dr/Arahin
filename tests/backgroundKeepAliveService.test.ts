import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BackgroundKeepAliveService } from '../src/lib/services/BackgroundKeepAliveService';
import type { RouteStep } from '../src/lib/engine/types';

describe('BackgroundKeepAliveService Tests', () => {
  test('should initialize with isActive = false', () => {
    const service = new BackgroundKeepAliveService();
    let active = true;
    const unsub = service.isActive.subscribe((val) => (active = val));
    unsub();
    assert.equal(active, false);
  });

  test('should gracefully handle non-browser/node environment on start and stop', async () => {
    const service = new BackgroundKeepAliveService();
    const result = await service.start();
    assert.equal(result, false); // Node environment has no window/audio
    service.stop();
  });

  test('should format guidance notification without error in headless environments', () => {
    const service = new BackgroundKeepAliveService();
    const dummyStep: RouteStep = {
      maneuver: 'TURN_LEFT',
      instruction: 'Belok kiri ke Jl. Kesehatan',
      distanceMeters: 140,
      location: { lat: 0, lng: 0 },
      streetName: 'Jl. Kesehatan'
    };

    // Should not throw even when navigator.mediaSession is undefined in Node
    assert.doesNotThrow(() => {
      service.updateGuidanceNotification(dummyStep, 140, false);
      service.updateGuidanceNotification(null, 0, false);
    });
  });
});
