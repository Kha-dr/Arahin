import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  RoutesService,
  getGoogleRoutesApiKey,
  setGoogleRoutesApiKey
} from '../src/lib/services/RoutesService';
import { offlineMapPackService } from '../src/lib/services/OfflineMapPackService';
import { GeoMath } from '../src/lib/engine/GeoMath';
import { routeOffline, type OfflineRoadGraph } from '../src/lib/engine/OfflineGraphRouter';
import type { LatLng } from '../src/lib/engine/types';

const originalFetch = globalThis.fetch;
const originalLocalStorage = globalThis.localStorage;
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

function installMockLocalStorage(): Map<string, string> {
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
  return store;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  globalThis.localStorage = originalLocalStorage;
  offlineMapPackService.findGraphForPoint = originalFindGraph;
  offlineMapPackService.setRoutingMode('auto');
});

describe('RoutesService BYOK, direct geocoding, offline & fallback routing', () => {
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

  it('bypasses Google Routes API and uses OSRM directly when waypoints.length > 25', async () => {
    offlineMapPackService.setRoutingMode('auto');
    const store = installMockLocalStorage();
    setGoogleRoutesApiKey('AIzaSyTestKey12345');
    assert.equal(store.get('arahin_google_routes_api_key'), 'AIzaSyTestKey12345');

    const requestedUrls: string[] = [];
    // Simple encoded polyline for two points: (-6.175, 106.827) -> (-6.176, 106.828)
    const mockEncodedPolyline = 'v~gd@q|qjS~E_F';

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('/api/') || url.includes('routes.googleapis.com')) {
        throw new Error(`Should not call ${url} when waypoints > 25`);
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
    assert.ok(requestedUrls.every((u) => !u.startsWith('/api/') && !u.includes('routes.googleapis.com')));
    assert.ok(requestedUrls.some((u) => u.startsWith('https://router.project-osrm.org/route/v1/driving/')));

    // Verify all 30 coordinates (origin + 28 waypoints + destination) were sent to OSRM
    const osrmUrl = requestedUrls.find((u) => u.includes('router.project-osrm.org'))!;
    const coordsPart = osrmUrl.split('/driving/')[1].split('?')[0];
    assert.equal(coordsPart.split(';').length, 30);
  });

  it('falls back from OSRM to BRouter when OSRM fails in auto mode without BYOK key', async () => {
    offlineMapPackService.setRoutingMode('auto');
    installMockLocalStorage();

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
    assert.ok(requestedUrls.every((u) => !u.startsWith('/api/')));
  });

  it('uses BYOK Google Routes API directly when key is set, and falls back to OSRM on error', async () => {
    offlineMapPackService.setRoutingMode('auto');
    installMockLocalStorage();

    assert.equal(getGoogleRoutesApiKey(), '');
    setGoogleRoutesApiKey('  AIzaSyByokDemoKey  ');
    assert.equal(getGoogleRoutesApiKey(), 'AIzaSyByokDemoKey');

    const seenHeaders: Array<string | null> = [];
    const requestedUrls: string[] = [];
    const mockEncodedPolyline = 'v~gd@q|qjS~E_F';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes('routes.googleapis.com/directions/v2:computeRoutes')) {
        const headers = new Headers(init?.headers);
        seenHeaders.push(headers.get('X-Goog-Api-Key'));
        return new Response(
          JSON.stringify({
            routes: [
              {
                distanceMeters: 1234,
                duration: '120s',
                description: 'Jl. Test BYOK',
                polyline: { encodedPolyline: mockEncodedPolyline },
                legs: []
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.includes('router.project-osrm.org')) {
        return new Response(
          JSON.stringify({
            code: 'Ok',
            routes: [
              {
                geometry: mockEncodedPolyline,
                distance: 1500,
                duration: 150,
                legs: [{ summary: 'OSRM Fallback', steps: [] }]
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const service = new RoutesService();
    const googleRoute = await service.getRoute(
      { lat: -6.175, lng: 106.827 },
      { lat: -6.176, lng: 106.828 },
      'Start',
      'End'
    );
    assert.equal(googleRoute.source, 'google');
    assert.equal(googleRoute.distanceMeters, 1234);
    assert.deepEqual(seenHeaders, ['AIzaSyByokDemoKey']);

    // Now simulate Google Routes API 403 -> should fall back smoothly to OSRM
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('routes.googleapis.com')) {
        return new Response('Forbidden', { status: 403 });
      }
      if (url.includes('router.project-osrm.org')) {
        return new Response(
          JSON.stringify({
            code: 'Ok',
            routes: [
              {
                geometry: mockEncodedPolyline,
                distance: 1500,
                duration: 150,
                legs: [{ summary: 'OSRM Fallback', steps: [] }]
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const fallbackRoute = await service.getRoute(
      { lat: -6.175, lng: 106.827 },
      { lat: -6.176, lng: 106.828 },
      'Start',
      'End'
    );
    assert.equal(fallbackRoute.source, 'osrm');

    setGoogleRoutesApiKey('');
    assert.equal(getGoogleRoutesApiKey(), '');
  });

  it('geocodes and reverse-geocodes directly via Nominatim/Photon with zero /api/ calls', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      assert.ok(!url.startsWith('/api/'), `Unexpected server API call: ${url}`);

      if (url.includes('nominatim.openstreetmap.org/search')) {
        return new Response('Rate limited', { status: 429 });
      }
      if (url.includes('photon.komoot.io/api/')) {
        return new Response(
          JSON.stringify({
            features: [{ geometry: { coordinates: [106.827153, -6.175392] } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('nominatim.openstreetmap.org/reverse')) {
        return new Response(
          JSON.stringify({
            address: { road: 'Jl. Medan Merdeka', city: 'Jakarta' }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const service = new RoutesService();
    const coords = await service.geocode('Monas Jakarta');
    assert.deepEqual(coords, { lat: -6.175392, lng: 106.827153 });

    const place = await service.reverseGeocode({ lat: -6.1754, lng: 106.8272 });
    assert.equal(place, 'Jl. Medan Merdeka, Jakarta');
    assert.ok(requestedUrls.every((u) => !u.startsWith('/api/')));
  });

  it('searchPlaces returns [] with 0 fetches in offline mode', async () => {
    offlineMapPackService.setRoutingMode('offline');

    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls++;
      throw new Error('Unexpected fetch in offline mode');
    }) as typeof fetch;

    const service = new RoutesService();
    const results = await service.searchPlaces('Monas', { lat: -6.175, lng: 106.827 });

    assert.deepEqual(results, []);
    assert.equal(fetchCalls, 0);
  });

  it('searchPlaces sends GPS-biased lat/lon to Photon and computes distanceMeters in auto mode', async () => {
    offlineMapPackService.setRoutingMode('auto');

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      return new Response(
        JSON.stringify({
          features: [
            {
              geometry: { coordinates: [106.827153, -6.175392] },
              properties: {
                name: 'Monumen Nasional',
                street: 'Jl. Medan Merdeka',
                district: 'Gambir',
                city: 'Jakarta Pusat',
                state: 'DKI Jakarta',
                country: 'Indonesia'
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const service = new RoutesService();
    const nearLocation: LatLng = { lat: -6.18, lng: 106.827 };
    const results = await service.searchPlaces('Monas', nearLocation, 5);

    assert.equal(requestedUrls.length, 1);
    assert.ok(requestedUrls[0].startsWith('https://photon.komoot.io/api/?q=Monas&limit=5'));
    assert.ok(requestedUrls[0].includes('lat=-6.18&lon=106.827'));

    assert.equal(results.length, 1);
    assert.equal(results[0].name, 'Monumen Nasional');
    assert.equal(results[0].subtitle, 'Jl. Medan Merdeka, Gambir, Jakarta Pusat');
    assert.deepEqual(results[0].latLng, { lat: -6.175392, lng: 106.827153 });
    assert.equal(typeof results[0].distanceMeters, 'number');
    assert.ok(results[0].distanceMeters! > 400 && results[0].distanceMeters! < 700);
  });

  it('searchPlaces falls back to Nominatim when Photon fails', async () => {
    offlineMapPackService.setRoutingMode('auto');

    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes('photon.komoot.io')) {
        return new Response('Bad Gateway', { status: 502 });
      }
      if (url.includes('nominatim.openstreetmap.org/search')) {
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('User-Agent'), 'KilasArahin/1.0');
        return new Response(
          JSON.stringify([
            {
              display_name: 'Grand Indonesia, Jalan M.H. Thamrin, Menteng, Central Jakarta, Indonesia',
              lat: '-6.195055',
              lon: '106.821923'
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const service = new RoutesService();
    const results = await service.searchPlaces('Grand Indonesia', { lat: -6.175, lng: 106.827 }, 5);

    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[0].includes('photon.komoot.io/api/'));
    assert.ok(requestedUrls[1].includes('nominatim.openstreetmap.org/search?format=json&addressdetails=1'));

    assert.equal(results.length, 1);
    assert.equal(results[0].name, 'Grand Indonesia');
    assert.equal(results[0].subtitle, 'Jalan M.H. Thamrin, Menteng, Central Jakarta');
    assert.deepEqual(results[0].latLng, { lat: -6.195055, lng: 106.821923 });
    assert.equal(typeof results[0].distanceMeters, 'number');
    assert.ok(results[0].distanceMeters! > 2000 && results[0].distanceMeters! < 2600);
  });

  it('fetchOsrmRoute sends bearings & continue_straight=true when heading is provided and retries without bearings on NoSegment', async () => {
    const requestedUrls: string[] = [];
    const mockEncodedPolyline = 'v~gd@q|qjS~E_F';

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes('bearings=')) {
        return new Response(
          JSON.stringify({ code: 'NoSegment', message: 'Could not find a matching segment' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          code: 'Ok',
          routes: [
            {
              geometry: mockEncodedPolyline,
              distance: 850,
              duration: 90,
              legs: [{ summary: 'Retry Success', steps: [] }]
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const service = new RoutesService();
    const route = await service.fetchOsrmRoute(
      { lat: -6.175, lng: 106.827 },
      { lat: -6.176, lng: 106.828 },
      'Start',
      'End',
      'DRIVE',
      undefined,
      90
    );

    assert.equal(route.source, 'osrm');
    assert.equal(route.distanceMeters, 850);
    assert.equal(requestedUrls.length, 2);
    assert.ok(requestedUrls[0].includes('bearings=90,45;'));
    assert.ok(requestedUrls[0].includes('continue_straight=true'));
    assert.ok(!requestedUrls[1].includes('bearings='));
    assert.ok(requestedUrls[1].includes('continue_straight=true'));
  });

  it('routeOffline prefers the forward path over an immediate 180-degree reverse edge when heading is provided', () => {
    const p0: LatLng = { lat: -6.175, lng: 106.827 };
    const p1 = GeoMath.offsetCoordinate(p0, 100, 270); // West (180 deg behind heading=90)
    const p2 = GeoMath.offsetCoordinate(p0, 150, 90);  // East (0 deg ahead of heading=90)
    const p3 = GeoMath.offsetCoordinate(p0, 150, 0);   // North destination

    const diamondGraph: OfflineRoadGraph = {
      version: 1,
      id: 'test_diamond_heading',
      name: 'Diamond Heading Graph',
      createdAt: Date.now(),
      bounds: [-6.177, 106.825, -6.173, 106.830],
      nodes: [
        p0.lat, p0.lng,
        p1.lat, p1.lng,
        p2.lat, p2.lng,
        p3.lat, p3.lng
      ],
      edges: [
        [0, 1, 100, 36, 0, 0], // 10s
        [1, 3, 100, 36, 0, 0], // 10s -> raw total 20s
        [0, 2, 150, 36, 1, 0], // 15s
        [2, 3, 150, 36, 1, 0]  // 15s -> raw total 30s
      ],
      names: ['Jl. Reverse', 'Jl. Forward']
    };

    const withoutHeading = routeOffline(diamondGraph, p0, p3);
    assert.ok(withoutHeading);
    assert.ok(withoutHeading.points.some((pt) => pt.lng < p0.lng - 0.0005));

    const withHeading = routeOffline(diamondGraph, p0, p3, undefined, 90);
    assert.ok(withHeading);
    assert.ok(withHeading.points.some((pt) => pt.lng > p0.lng + 0.0005));
    assert.ok(withHeading.points.every((pt) => pt.lng >= p0.lng - 1e-6));
    assert.equal(Math.round(withHeading.durationSeconds), 30);
  });
});
