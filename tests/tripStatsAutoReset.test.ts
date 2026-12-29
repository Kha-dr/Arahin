import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  hudConfig,
  tripStats,
  startJourney,
  stopJourney,
  currentRoute,
  telemetry
} from '../src/lib/stores/spatialStore';

describe('tripStats auto-reset on startJourney', () => {
  beforeEach(() => {
    stopJourney(false);
    currentRoute.set(null);
    telemetry.set({
      currentLocation: { lat: -6.175, lng: 106.827 },
      heading: 0,
      speed: 0,
      accuracy: 5,
      isTracking: false,
      isSimulating: false,
      simulationSpeed: 45,
      simulationProgress: 0
    });
    tripStats.set({
      totalDistanceMeters: 12345,
      elapsedTimeSeconds: 678,
      maxSpeedKmh: 84,
      isMoving: true,
      startTime: 1000
    });
  });

  afterEach(() => {
    stopJourney(false);
    hudConfig.update((c) => ({ ...c, autoResetTripOnStart: false }));
  });

  it('defaults autoResetTripOnStart to false', () => {
    assert.equal(get(hudConfig).autoResetTripOnStart, false);
  });

  it('preserves tripStats when autoResetTripOnStart is false', () => {
    hudConfig.update((c) => ({ ...c, autoResetTripOnStart: false }));
    startJourney();

    const stats = get(tripStats);
    assert.equal(stats.totalDistanceMeters, 12345);
    assert.equal(stats.elapsedTimeSeconds, 678);
    assert.equal(stats.maxSpeedKmh, 84);
  });

  it('resets tripStats when autoResetTripOnStart is true', () => {
    hudConfig.update((c) => ({ ...c, autoResetTripOnStart: true }));
    startJourney();

    const stats = get(tripStats);
    assert.equal(stats.totalDistanceMeters, 0);
    assert.equal(stats.elapsedTimeSeconds, 0);
    assert.equal(stats.maxSpeedKmh, 0);
    assert.equal(stats.isMoving, false);
  });
});
