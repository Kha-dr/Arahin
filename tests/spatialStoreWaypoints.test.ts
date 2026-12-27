import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  appendRouteStop,
  addViaRouteStop,
  removeRouteStop,
  currentRoute,
  telemetry,
  hudConfig,
  routesService,
  offlineStorageService
} from '../src/lib/stores/spatialStore';
import type { LatLng, RouteInfo } from '../src/lib/engine/types';

const originalGetRoute = routesService.getRoute.bind(routesService);
const originalSaveRoute = offlineStorageService.saveRoute.bind(offlineStorageService);
const originalGetAllRoutes = offlineStorageService.getAllRoutes.bind(offlineStorageService);

interface GetRouteCall {
  origin: LatLng;
  destination: LatLng;
  originNameHint?: string;
  destNameHint?: string;
  heading?: number;
  waypoints?: LatLng[];
}

function makeRoute(
  origin: LatLng,
  destination: LatLng,
  waypoints?: LatLng[],
  originName = 'Origin',
  destinationName = 'Dest'
): RouteInfo {
  const pts = [origin, ...(waypoints ?? []), destination];
  return {
    origin,
    destination,
    waypoints,
    originName,
    destinationName,
    summary: 'Mock Route',
    source: 'google',
    points: pts,
    distanceMeters: 1200,
    durationSeconds: 180,
    steps: []
  };
}

let getRouteCalls: GetRouteCall[] = [];

beforeEach(() => {
  getRouteCalls = [];
  currentRoute.set(null);
  telemetry.set({
    currentLocation: { lat: -6.175, lng: 106.827 },
    heading: 90,
    speed: 0,
    accuracy: 5,
    isTracking: false,
    isSimulating: false,
    simulationSpeed: 45,
    simulationProgress: 0
  });
  hudConfig.update((c) => ({ ...c, navigationMode: 'route' }));

  routesService.getRoute = async (
    origin,
    destination,
    originNameHint,
    destNameHint,
    heading,
    _provider,
    _travelMode,
    waypoints
  ) => {
    assert.equal(typeof origin, 'object');
    assert.equal(typeof destination, 'object');
    const o = origin as LatLng;
    const d = destination as LatLng;
    getRouteCalls.push({
      origin: o,
      destination: d,
      originNameHint,
      destNameHint,
      heading,
      waypoints
    });
    return makeRoute(o, d, waypoints, originNameHint, destNameHint);
  };

  offlineStorageService.saveRoute = async () => null;
  offlineStorageService.getAllRoutes = async () => [];
});

afterEach(() => {
  routesService.getRoute = originalGetRoute;
  offlineStorageService.saveRoute = originalSaveRoute;
  offlineStorageService.getAllRoutes = originalGetAllRoutes;
  currentRoute.set(null);
});

describe('spatialStore multi-point waypoint helpers', () => {
  it('appendRouteStop creates a single A->B route when no route exists', async () => {
    const dest: LatLng = { lat: -6.2, lng: 106.85 };
    const ok = await appendRouteStop(dest, 'Stop Alpha');

    assert.equal(ok, true);
    assert.equal(getRouteCalls.length, 1);
    assert.deepEqual(getRouteCalls[0].origin, { lat: -6.175, lng: 106.827 });
    assert.deepEqual(getRouteCalls[0].destination, dest);
    assert.equal(getRouteCalls[0].originNameHint, 'My Location');
    assert.equal(getRouteCalls[0].destNameHint, 'Stop Alpha');
    assert.equal(getRouteCalls[0].waypoints, undefined);

    const active = get(currentRoute);
    assert.ok(active);
    assert.deepEqual(active.destination, dest);
  });

  it('appendRouteStop promotes previous destination to waypoint and sets new point as destination', async () => {
    const origin: LatLng = { lat: -6.175, lng: 106.827 };
    const firstDest: LatLng = { lat: -6.185, lng: 106.835 };
    const secondDest: LatLng = { lat: -6.195, lng: 106.845 };

    currentRoute.set(makeRoute(origin, firstDest, undefined, 'Start', 'First Stop'));

    const ok = await appendRouteStop(secondDest, 'Final Stop');

    assert.equal(ok, true);
    assert.equal(getRouteCalls.length, 1);
    assert.deepEqual(getRouteCalls[0].origin, origin);
    assert.deepEqual(getRouteCalls[0].destination, secondDest);
    assert.equal(getRouteCalls[0].originNameHint, 'Start');
    assert.equal(getRouteCalls[0].destNameHint, 'Final Stop');
    assert.deepEqual(getRouteCalls[0].waypoints, [firstDest]);

    const active = get(currentRoute);
    assert.ok(active);
    assert.deepEqual(active.waypoints, [firstDest]);
    assert.deepEqual(active.destination, secondDest);
  });

  it('addViaRouteStop inserts an intermediate stop before current destination', async () => {
    const origin: LatLng = { lat: -6.175, lng: 106.827 };
    const dest: LatLng = { lat: -6.2, lng: 106.85 };
    const via1: LatLng = { lat: -6.18, lng: 106.83 };
    const via2: LatLng = { lat: -6.19, lng: 106.84 };

    currentRoute.set(makeRoute(origin, dest, [via1], 'Origin', 'Main Dest'));

    const ok = await addViaRouteStop(via2);

    assert.equal(ok, true);
    assert.equal(getRouteCalls.length, 1);
    assert.deepEqual(getRouteCalls[0].origin, origin);
    assert.deepEqual(getRouteCalls[0].destination, dest);
    assert.equal(getRouteCalls[0].originNameHint, 'Origin');
    assert.equal(getRouteCalls[0].destNameHint, 'Main Dest');
    assert.deepEqual(getRouteCalls[0].waypoints, [via1, via2]);
  });

  it('removeRouteStop removes targeted waypoint and passes undefined when last waypoint is removed', async () => {
    const origin: LatLng = { lat: -6.175, lng: 106.827 };
    const dest: LatLng = { lat: -6.2, lng: 106.85 };
    const wp0: LatLng = { lat: -6.18, lng: 106.83 };
    const wp1: LatLng = { lat: -6.19, lng: 106.84 };

    // Out-of-bounds / missing waypoints guard
    assert.equal(await removeRouteStop(0), false);

    currentRoute.set(makeRoute(origin, dest, [wp0, wp1], 'Origin', 'Main Dest'));

    assert.equal(await removeRouteStop(-1), false);
    assert.equal(await removeRouteStop(2), false);

    // Remove first waypoint -> wp1 remains
    const okFirst = await removeRouteStop(0);
    assert.equal(okFirst, true);
    assert.equal(getRouteCalls.length, 1);
    assert.deepEqual(getRouteCalls[0].waypoints, [wp1]);

    // Remove the last remaining waypoint -> passes undefined
    const okLast = await removeRouteStop(0);
    assert.equal(okLast, true);
    assert.equal(getRouteCalls.length, 2);
    assert.equal(getRouteCalls[1].waypoints, undefined);
  });
});
