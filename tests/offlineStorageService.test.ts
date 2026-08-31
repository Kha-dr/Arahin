import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { OfflineStorageService, type CachedRouteRecord } from '../src/lib/services/OfflineStorageService';
import type { RouteInfo } from '../src/lib/engine/types';

describe('OfflineStorageService Tests', () => {
  let service: OfflineStorageService;

  beforeEach(() => {
    // Setup dummy in-memory localStorage for Node test runner
    const storage: Record<string, string> = {};
    (globalThis as any).localStorage = {
      getItem: (key: string) => storage[key] || null,
      setItem: (key: string, val: string) => { storage[key] = val; },
      removeItem: (key: string) => { delete storage[key]; },
      clear: () => {
        for (const k in storage) delete storage[k];
      }
    };

    service = new OfflineStorageService();
  });

  const dummyRouteA: RouteInfo = {
    origin: { lat: -6.1754, lng: 106.8272 },
    destination: { lat: -6.2185, lng: 106.8026 },
    originName: 'Monas',
    destinationName: 'GBK Stadium',
    distanceMeters: 6500,
    durationSeconds: 900,
    summary: 'Monas to GBK via Sudirman',
    source: 'google',
    points: [
      { lat: -6.1754, lng: 106.8272 },
      { lat: -6.2000, lng: 106.8150 },
      { lat: -6.2185, lng: 106.8026 }
    ],
    steps: [
      {
        instruction: 'Head south on Jl. Medan Merdeka Barat',
        streetName: 'Jl. Medan Merdeka Barat',
        maneuver: 'STRAIGHT',
        location: { lat: -6.1754, lng: 106.8272 },
        distanceMeters: 1200
      }
    ]
  };

  const dummyRouteB: RouteInfo = {
    origin: { lat: 48.8584, lng: 2.2945 },
    destination: { lat: 48.8606, lng: 2.3376 },
    originName: 'Eiffel Tower',
    destinationName: 'Louvre Museum',
    distanceMeters: 3800,
    durationSeconds: 600,
    summary: 'Eiffel to Louvre',
    source: 'osrm',
    points: [
      { lat: 48.8584, lng: 2.2945 },
      { lat: 48.8606, lng: 2.3376 }
    ]
  };

  test('should generate deterministic route IDs based on coordinates', () => {
    const id1 = service.generateRouteId(dummyRouteA);
    const id2 = service.generateRouteId(dummyRouteA);
    assert.equal(id1, id2);
    assert.ok(id1.includes('route_-6.1754_106.8272_to_-6.2185_106.8026'));
  });

  test('should save and retrieve routes from offline cache', async () => {
    const saved = await service.saveRoute(dummyRouteA);
    assert.ok(saved);
    assert.equal(saved.name, dummyRouteA.summary);
    assert.equal(saved.distanceMeters, 6500);

    const retrieved = await service.getRoute(saved.id);
    assert.ok(retrieved);
    assert.equal(retrieved.originName, 'Monas');
    assert.equal(retrieved.destinationName, 'GBK Stadium');
    assert.equal(retrieved.points.length, 3);
  });

  test('should list all saved routes sorted with favorites first', async () => {
    await service.saveRoute(dummyRouteA, false);
    await service.saveRoute(dummyRouteB, true); // Route B is marked favorite

    const all = await service.getAllRoutes();
    assert.equal(all.length, 2);
    // Route B (favorite) should appear before Route A
    assert.equal(all[0].destinationName, 'Louvre Museum');
    assert.equal(all[1].destinationName, 'GBK Stadium');
  });

  test('should toggle favorite status of a cached route', async () => {
    const saved = await service.saveRoute(dummyRouteA, false);
    assert.ok(saved);

    const isFavNow = await service.toggleFavorite(saved.id);
    assert.equal(isFavNow, true);

    const isFavAgain = await service.toggleFavorite(saved.id);
    assert.equal(isFavAgain, false);
  });

  test('should delete an individual cached route', async () => {
    const savedA = await service.saveRoute(dummyRouteA);
    const savedB = await service.saveRoute(dummyRouteB);
    assert.ok(savedA && savedB);

    await service.deleteRoute(savedA.id);

    const remaining = await service.getAllRoutes();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, savedB.id);
  });
});
