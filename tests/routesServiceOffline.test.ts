import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { RoutesService } from '../src/lib/services/RoutesService';
import { offlineMapPackService } from '../src/lib/services/OfflineMapPackService';
import type { OfflineRoadGraph } from '../src/lib/engine/OfflineGraphRouter';
import type { LatLng } from '../src/lib/engine/types';

const originalFetch = globalThis.fetch;
const originalFindGraph = offlineMapPackService.findGraphForPoint.bind(offlineMapPackService);

/**
 * Simple 4-node T-intersection graph:
 *   0 (-6.1750, 106.8270) -- 1 (-6.1750, 106.8280) -- 2 (-6.1750, 106.8290)
 *                                   |
 *                            3 (-6.1760, 106.8280)
 */
function createSampleGraph(): OfflineRoadGraph {
  return {
    version: 1,
    id: 'test_graph_jakarta',
    name: 'Jakarta Test Graph',
    createdAt: Date.now(),
    bounds: [-6.177, 106.826, -6.174, 106.83],
    nodes: [
      -6.175, 106.827,
      -6.175, 106.828,
      -6.175, 106.829,
      -6.176, 106.828
    ],
    edges: [
      [0, 1, 111, 40, 0, 0],
      [1, 2, 111, 40, 0, 0],
      [1, 3, 111, 30, 1, 0]
    ],
    names: ['Jl. Medan Merdeka', 'Jl. Thamrin']
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  offlineMapPackService.findGraphForPoint = originalFindGraph;
  offlineMapPackService.setRoutingMode('auto');
});

describe('RoutesService offline & unlimited-waypoint open-source routing', () => {
  it('routes 100% offline with zero fetch calls when routingMode is "offline"', async () => {
    const graph = createSampleGraph();
    offlineMapPackService.setRoutingMode('offline');
    offlineMapPackService.findGraphForPoint = async () => graph;

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error('Unexpected network fetch in offline mode');
    }) as typeof fetch;

    const service = new RoutesService();
    const origin: LatLng = { lat: -6.175, lng: 106.827 };
    const destination: LatLng = { lat: -6.175, lng: 106.829 };

    const route = await service.getRoute(origin, destination, 'Monas West', 'Monas East');

    assert.equal(fetchCalls, 0);
    assert.equal(route.source, 'offline');
    assert.equal(route.originName, 'Monas West');
    assert.equal(route.destinationName, 'Monas East');
    assert.ok(route.points.length >= 2);
    assert.ok(route.distanceMeters > 0);
    assert.ok(Array.isArray(route.steps) && route.steps.length >= 2);
    assert.ok(Array.isArray(route.intersections) && route.intersections.length >= 1);
  });

  it('throws clear error in offline mode when no graph covers the origin, with zero fetch calls', async () => {
    offlineMapPackService.setRoutingMode('offline');
    offlineMapPackService.findGraphForPoint = async () => null;

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error('Unexpected network fetch');
    }) as typeof fetch;

    const service = new RoutesService();
    await assert.rejects(
      () => service.getRoute({ lat: -6.175, lng: 106.827 }, { lat: -6.175, lng: 106.829 }),
      /No offline road graph downloaded for this area\. Open Offline Maps to download one\./
    );
    assert.equal(fetchCalls, 0);
  });

  it('extracts road intersections offline with zero fetch calls when routingMode is "offline"', async () => {
    const graph = createSampleGraph();
    offlineMapPackService.setRoutingMode('offline');
    offlineMapPackService.findGraphForPoint = async () => graph;

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error('Unexpected network fetch');
    }) as typeof fetch;

    const service = new RoutesService();
    const intersections = await service.fetchRoadIntersectionsFromPoints([
      { lat: -6.175, lng: 106.827 },
      { lat: -6.175, lng: 106.828 },
      { lat: -6.175, lng: 106.829 }
    ]);

    assert.equal(fetchCalls, 0);
    assert.equal(intersections.length, 1);
    assert.ok(intersections[0].nonRouteBearings.length >= 1);
  });

  it('bypasses Google /api/route and uses OSRM directly when waypoints.length > 25', async () => {
    offlineMapPackService.setRoutingMode('auto');

    const requestedUrls: string[] = [];
    // Simple encoded polyline for two points: (-6.175, 106.827) -> (-6.176, 106.828)
    const mockEncodedPolyline = 'v~gd@q|qjS~E_F';

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('/api/route')) {
        throw new Error('Should not call /api/route when waypoints > 25');
      }
      return new Response(
        JSON.stringify({
          code: 'Ok',
          routes: [
            {
              geometry: mockEncodedPolyline,
              distance: 3200,
              duration: 360,
              legs: [{ summary: 'Multi-stop OSRM', steps: [] }]
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const origin: LatLng = { lat: -6.175, lng: 106.827 };
    const destination: LatLng = { lat: -6.205, lng: 106.857 };
    const waypoints: LatLng[] = Array.from({ length: 28 }, (_, i) => ({
      lat: -6.176 - i * 0.001,
      lng: 106.828 + i * 0.001
    }));

    const service = new RoutesService();
    const route = await service.getRoute(
      origin,
      destination,
      'Start',
      'End',
      undefined,
      'google',
      'TWO_WHEELER',
      waypoints
    );

    assert.equal(route.source, 'osrm');
    assert.equal(route.waypoints?.length, 28);
    assert.ok(requestedUrls.every((u) => !u.includes('/api/route')));
    assert.ok(requestedUrls.some((u) => u.startsWith('https://router.project-osrm.org/route/v1/driving/')));

    // Verify all 30 coordinates (origin + 28 waypoints + destination) were sent to OSRM
    const osrmUrl = requestedUrls.find((u) => u.includes('router.project-osrm.org'))!;
    const coordsPart = osrmUrl.split('/driving/')[1].split('?')[0];
    assert.equal(coordsPart.split(';').length, 30);
  });

  it('falls back from OSRM to BRouter when OSRM fails for >25 waypoints', async () => {
    offlineMapPackService.setRoutingMode('opensource');

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes('router.project-osrm.org')) {
        return new Response('Service Unavailable', { status: 503 });
      }

      if (url.includes('brouter.de/brouter')) {
        return new Response(
          JSON.stringify({
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: { 'track-length': '1500', 'total-time': '180' },
                geometry: {
                  type: 'LineString',
                  coordinates: [
                    [106.827, -6.175, 10],
                    [106.828, -6.175, 10],
                    [106.828, -6.176, 10]
                  ]
                }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const service = new RoutesService();
    const route = await service.getRoute(
      { lat: -6.175, lng: 106.827 },
      { lat: -6.176, lng: 106.828 },
      'Start',
      'End',
      undefined,
      'google',
      'TWO_WHEELER'
    );

    assert.equal(route.source, 'brouter');
    assert.equal(route.distanceMeters, 1500);
    assert.equal(route.durationSeconds, 180);
    assert.ok(route.points.length >= 2);
    assert.ok(Array.isArray(route.steps) && route.steps.length >= 2);
    assert.ok(requestedUrls.some((u) => u.includes('brouter.de/brouter')));
  });
});
