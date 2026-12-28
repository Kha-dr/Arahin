import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  computeBbox,
  enumerateTilesForBbox,
  estimateOfflineTiles,
  OFFLINE_TILES_CACHE_NAME,
  OpfsPmtilesSource,
  OfflineMapPackService,
  offlineMapPackService,
  type RoutingMode
} from '../src/lib/services/OfflineMapPackService';

describe('OfflineMapPackService', () => {
  describe('computeBbox', () => {
    it('computes ~1 degree delta for 111.32 km radius at the equator', () => {
      const [south, west, north, east] = computeBbox({ lat: 0, lng: 0 }, 111.32);
      assert.ok(Math.abs(south - -1) < 1e-6);
      assert.ok(Math.abs(north - 1) < 1e-6);
      assert.ok(Math.abs(west - -1) < 1e-6);
      assert.ok(Math.abs(east - 1) < 1e-6);
    });

    it('widens longitude span at higher latitudes', () => {
      const [south, west, north, east] = computeBbox({ lat: 60, lng: 10 }, 10);
      const latSpan = north - south;
      const lngSpan = east - west;
      assert.ok(south < 60 && north > 60);
      assert.ok(west < 10 && east > 10);
      // At 60 deg latitude, cos(60) = 0.5 so lngSpan should be ~2x latSpan
      assert.ok(Math.abs(lngSpan / latSpan - 2) < 0.01);
    });

    it('clamps bounds to valid geographic limits', () => {
      const [south, west, north, east] = computeBbox({ lat: 89.5, lng: 179.5 }, 500);
      assert.ok(south >= -90 && north <= 90);
      assert.ok(west >= -180 && east <= 180);
      assert.equal(north, 90);
      assert.equal(east, 180);
    });
  });

  describe('OpfsPmtilesSource', () => {
    it('slices exact byte ranges from a Blob/File without loading the full archive', async () => {
      const payload = new Uint8Array([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
      const blob = new Blob([payload], { type: 'application/octet-stream' });
      const source = new OpfsPmtilesSource(blob, 'opfs://test-region.pmtiles');

      assert.equal(source.getKey(), 'opfs://test-region.pmtiles');

      const res1 = await source.getBytes(2, 4);
      assert.deepEqual(Array.from(new Uint8Array(res1.data)), [20, 30, 40, 50]);

      const res2 = await source.getBytes(7, 3);
      assert.deepEqual(Array.from(new Uint8Array(res2.data)), [70, 80, 90]);
    });

    it('derives default key from File name when no explicit key is passed', async () => {
      const bytes = new Uint8Array([1, 2, 3, 4, 5]);
      const file = new File([bytes], 'jakarta.pmtiles');
      const source = new OpfsPmtilesSource(file);

      assert.equal(source.getKey(), 'opfs://jakarta.pmtiles');
      const res = await source.getBytes(1, 2);
      assert.deepEqual(Array.from(new Uint8Array(res.data)), [2, 3]);
    });
  });

  describe('state & Node/SSR resilience', () => {
    it('updates routingMode reactively via setRoutingMode', () => {
      const service = new OfflineMapPackService();
      const modes: RoutingMode[] = ['offline', 'auto'];

      for (const mode of modes) {
        service.setRoutingMode(mode);
        assert.equal(service.getRoutingMode(), mode);
        assert.equal(get(service.state).routingMode, mode);
      }
    });

    it('maps legacy persisted "opensource" and "google" routing modes to "auto" on init()', async () => {
      const origStorage = globalThis.localStorage;
      const store = new Map<string, string>();
      globalThis.localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
        key: () => null,
        length: 0
      } as Storage;

      try {
        for (const legacy of ['opensource', 'google']) {
          store.set('arahin_offline_map_packs_v1', JSON.stringify({ routingMode: legacy }));
          const service = new OfflineMapPackService();
          await service.init();
          assert.equal(service.getRoutingMode(), 'auto');
        }

        store.set('arahin_offline_map_packs_v1', JSON.stringify({ routingMode: 'offline' }));
        const offlineService = new OfflineMapPackService();
        await offlineService.init();
        assert.equal(offlineService.getRoutingMode(), 'offline');
      } finally {
        globalThis.localStorage = origStorage;
      }
    });

    it('handles init() gracefully in Node/SSR without OPFS or localStorage', async () => {
      const service = new OfflineMapPackService();
      await assert.doesNotReject(async () => {
        await service.init();
      });

      const snap = get(service.state);
      assert.equal(snap.opfsSupported, false);
      assert.equal(snap.storagePersisted, false);
      assert.equal(snap.routingMode, 'auto');
      assert.deepEqual(snap.pmtilesPacks, []);
      assert.deepEqual(snap.graphPacks, []);
      assert.equal(snap.activePmtilesId, null);
      assert.equal(snap.lastError, null);
    });

    it('exports a working singleton instance', () => {
      assert.ok(offlineMapPackService instanceof OfflineMapPackService);
      assert.equal(typeof get(offlineMapPackService.state).routingMode, 'string');
    });
  });

  describe('enumerateTilesForBbox & estimateOfflineTiles', () => {
    it('exports the expected offline tile cache name', () => {
      assert.equal(OFFLINE_TILES_CACHE_NAME, 'arahin-offline-tiles-v1');
    });

    it('enumerates valid Web Mercator slippy-map tiles for a small bbox across z11-z15', () => {
      const bbox = computeBbox({ lat: -6.2088, lng: 106.8456 }, 2);
      const tiles = enumerateTilesForBbox(bbox, 11, 15);
      assert.ok(tiles.length > 0 && tiles.length <= 600);
      assert.ok(tiles.some((t) => t.z === 11));
      assert.ok(tiles.some((t) => t.z === 15));
      for (const tile of tiles) {
        const maxIndex = 2 ** tile.z - 1;
        assert.ok(tile.x >= 0 && tile.x <= maxIndex);
        assert.ok(tile.y >= 0 && tile.y <= maxIndex);
      }
    });

    it('steps down maxZoom to stay within the 600-tile cap for larger areas', () => {
      const largeBbox = computeBbox({ lat: -6.2088, lng: 106.8456 }, 15);
      const tiles = enumerateTilesForBbox(largeBbox, 11, 15);
      const estimate = estimateOfflineTiles(largeBbox, 11, 15);

      assert.ok(tiles.length > 0 && tiles.length <= 600);
      assert.equal(estimate.tileCount, tiles.length);
      assert.ok(estimate.maxZoomUsed < 15);
      assert.ok(estimate.maxZoomUsed >= 11);
      assert.equal(
        estimate.estMb,
        Math.round(((estimate.tileCount * 25) / 1024) * 100) / 100
      );
    });

    it('returns empty tiles and zero estimate for inverted bbox', () => {
      const tiles = enumerateTilesForBbox([10, 20, 5, 15], 11, 15);
      assert.deepEqual(tiles, []);
      assert.deepEqual(estimateOfflineTiles([10, 20, 5, 15], 11, 15), {
        tileCount: 0,
        estMb: 0,
        maxZoomUsed: 11
      });
    });
  });
});
