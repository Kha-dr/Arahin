import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { AutoRerouteEngine } from '../src/lib/engine/AutoRerouteEngine';
import type { LatLng, RouteInfo } from '../src/lib/engine/types';

describe('AutoRerouteEngine Tests', () => {
  const dummyRoute: RouteInfo = {
    points: [
      { lat: -6.2088, lng: 106.8456 },
      { lat: -6.2000, lng: 106.8456 }
    ],
    origin: { lat: -6.2088, lng: 106.8456 },
    destination: { lat: -6.2000, lng: 106.8456 },
    originName: 'Start',
    destinationName: 'End',
    distanceMeters: 1000,
    durationSeconds: 120,
    summary: 'Route',
    source: 'osrm'
  };

  test('should not trigger reroute when on route (crossTrack <= 45m)', async () => {
    const engine = new AutoRerouteEngine({ offRouteThresholdMeters: 45, consecutiveTicksRequired: 3 });
    let triggered = false;

    const res = await engine.process(
      { lat: -6.2088, lng: 106.8456 },
      90,
      dummyRoute,
      10, // 10m off route
      async () => {
        triggered = true;
        return true;
      }
    );

    assert.equal(res, false);
    assert.equal(triggered, false);
    assert.equal(engine.getOffRouteTicks(), 0);
  });

  test('should require 3 consecutive off-route ticks before triggering reroute', async () => {
    const engine = new AutoRerouteEngine({ offRouteThresholdMeters: 45, consecutiveTicksRequired: 3, cooldownMs: 5000 });
    let rerouteCallCount = 0;
    let receivedHeading = -1;

    const onReroute = async (origin: LatLng, dest: LatLng, heading?: number) => {
      rerouteCallCount++;
      receivedHeading = heading ?? -1;
      return true;
    };

    // Tick 1 (> 45m off-route)
    let res1 = await engine.process({ lat: -6.2088, lng: 106.8500 }, 45, dummyRoute, 60, onReroute);
    assert.equal(res1, false);
    assert.equal(engine.getOffRouteTicks(), 1);
    assert.equal(rerouteCallCount, 0);

    // Tick 2
    let res2 = await engine.process({ lat: -6.2088, lng: 106.8500 }, 45, dummyRoute, 65, onReroute);
    assert.equal(res2, false);
    assert.equal(engine.getOffRouteTicks(), 2);
    assert.equal(rerouteCallCount, 0);

    // Tick 3: Should trigger!
    let res3 = await engine.process({ lat: -6.2088, lng: 106.8500 }, 45, dummyRoute, 70, onReroute);
    assert.equal(res3, true);
    assert.equal(rerouteCallCount, 1);
    assert.equal(receivedHeading, 45);
    assert.equal(engine.getOffRouteTicks(), 0);
  });

  test('should respect cooldown and not trigger immediate second reroute', async () => {
    const engine = new AutoRerouteEngine({ offRouteThresholdMeters: 45, consecutiveTicksRequired: 1, cooldownMs: 5000 });
    let count = 0;
    const onReroute = async () => {
      count++;
      return true;
    };

    // First trigger
    await engine.process({ lat: -6.2088, lng: 106.8500 }, 0, dummyRoute, 80, onReroute);
    assert.equal(count, 1);

    // Immediate next off-route tick (within 5s cooldown)
    const res2 = await engine.process({ lat: -6.2088, lng: 106.8500 }, 0, dummyRoute, 80, onReroute);
    assert.equal(res2, false);
    assert.equal(count, 1); // Still 1, cooldown active
  });

  test('should reset counter when returning back onto route', async () => {
    const engine = new AutoRerouteEngine({ offRouteThresholdMeters: 45, consecutiveTicksRequired: 3 });
    const onReroute = async () => true;

    // 2 ticks off route
    await engine.process({ lat: -6.2088, lng: 106.8500 }, 0, dummyRoute, 60, onReroute);
    await engine.process({ lat: -6.2088, lng: 106.8500 }, 0, dummyRoute, 60, onReroute);
    assert.equal(engine.getOffRouteTicks(), 2);

    // 1 tick back on route (<= 45m)
    await engine.process({ lat: -6.2088, lng: 106.8456 }, 0, dummyRoute, 15, onReroute);
    assert.equal(engine.getOffRouteTicks(), 0);
  });

  test('should default to 35m off-route threshold', async () => {
    const engine = new AutoRerouteEngine({ consecutiveTicksRequired: 1, cooldownMs: 0 });
    let count = 0;
    const onReroute = async () => {
      count++;
      return true;
    };

    const onRoute = await engine.process({ lat: -6.2088, lng: 106.8456 }, 0, dummyRoute, 35, onReroute);
    assert.equal(onRoute, false);
    assert.equal(count, 0);

    const offRoute = await engine.process({ lat: -6.2088, lng: 106.8456 }, 0, dummyRoute, 36, onReroute);
    assert.equal(offRoute, true);
    assert.equal(count, 1);
  });

  test('should use 20m fork threshold when heading diverges >= 25deg at >= 10 km/h', async () => {
    const engine = new AutoRerouteEngine({ consecutiveTicksRequired: 1, cooldownMs: 0 });
    let count = 0;
    const onReroute = async () => {
      count++;
      return true;
    };

    // Low speed (< 10 km/h): stays on 35m threshold even with large heading divergence
    const slow = await engine.process(
      { lat: -6.2088, lng: 106.8456 },
      45,
      dummyRoute,
      25,
      onReroute,
      { routeBearingDeg: 0, speedKmh: 5 }
    );
    assert.equal(slow, false);
    assert.equal(count, 0);

    // Small angle (< 25deg) at driving speed: stays on 35m threshold
    const aligned = await engine.process(
      { lat: -6.2088, lng: 106.8456 },
      20,
      dummyRoute,
      25,
      onReroute,
      { routeBearingDeg: 0, speedKmh: 30 }
    );
    assert.equal(aligned, false);
    assert.equal(count, 0);

    // Divergent heading (>= 25deg wraparound 350 vs 20 = 30deg) at >= 10 km/h: triggers at > 20m
    const forkSplit = await engine.process(
      { lat: -6.2088, lng: 106.8456 },
      350,
      dummyRoute,
      22,
      onReroute,
      { routeBearingDeg: 20, speedKmh: 25 }
    );
    assert.equal(forkSplit, true);
    assert.equal(count, 1);
  });
});
