import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import {
  recoveryState,
  isCompassRecoveryActive,
  findNearestPointOnRoute,
  startJourney,
  stopJourney,
  clearRoute,
  currentRoute,
  telemetry,
  hudConfig,
  spatialResult,
  activeTbtGuidance,
  isJourneyActive,
  isRerouting,
  routesService,
  offlineStorageService,
  autoRerouteEngine,
  autoRerouteEnabled,
  bleService,
  sendFullHudSettings,
  bleTbtDelta,
  bleCombinedFrame,
  bleIntersectionPacket,
  projectRerouteOrigin
} from '../src/lib/stores/spatialStore';
import type { LatLng, RouteInfo } from '../src/lib/engine/types';
import { GeoMath } from '../src/lib/engine/GeoMath';

const originalGetRoute = routesService.getRoute.bind(routesService);
const originalGetAllRoutes = offlineStorageService.getAllRoutes.bind(offlineStorageService);
const originalSaveRoute = offlineStorageService.saveRoute.bind(offlineStorageService);
const originalSendControlCommand = bleService.sendControlCommand.bind(bleService);

function makeRoute(
  origin: LatLng,
  destination: LatLng,
  source: RouteInfo['source'] = 'google',
  streetName = 'Main Route Road'
): RouteInfo {
  const mid = GeoMath.interpolate(origin, destination, 0.5);
  return {
    origin,
    destination,
    originName: 'Start',
    destinationName: 'Dest',
    summary: 'Test Route',
    source,
    points: [origin, mid, destination],
    distanceMeters: Math.round(GeoMath.calculateDistance(origin, destination)),
    durationSeconds: 60,
    steps: [
      {
        maneuver: 'DEPART',
        instruction: `Head on ${streetName}`,
        streetName,
        location: origin,
        distanceMeters: 200
      },
      {
        maneuver: 'DESTINATION',
        instruction: 'Arrive',
        streetName: 'Dest',
        location: destination,
        distanceMeters: 0
      }
    ]
  };
}

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

const originPt: LatLng = { lat: -6.175, lng: 106.827 };
const destPt: LatLng = GeoMath.offsetCoordinate(originPt, 1000, 90); // 1km East

beforeEach(() => {
  stopJourney(false);
  autoRerouteEngine.reset();
  autoRerouteEngine.cooldownMs = 0;
  isRerouting.set(false);
  hudConfig.update((c) => ({
    ...c,
    navigationMode: 'route',
    dashboardMode: 'hud',
    travelMode: 'TWO_WHEELER',
    routingProvider: 'google'
  }));
  telemetry.set({
    currentLocation: originPt,
    heading: 90,
    speed: 30,
    accuracy: 5,
    isTracking: false,
    isSimulating: false,
    simulationSpeed: 45,
    simulationProgress: 0
  });

  offlineStorageService.getAllRoutes = async () => [];
  offlineStorageService.saveRoute = async () => null;
});

afterEach(() => {
  stopJourney(false);
  routesService.getRoute = originalGetRoute;
  offlineStorageService.getAllRoutes = originalGetAllRoutes;
  offlineStorageService.saveRoute = originalSaveRoute;
  bleService.sendControlCommand = originalSendControlCommand;
  autoRerouteEngine.cooldownMs = 6000;
});

describe('spatialStore smart rerouting & recovery', () => {
  it('findNearestPointOnRoute returns closest vertex and distance', () => {
    const route = makeRoute(originPt, destPt);
    const nearMid = GeoMath.offsetCoordinate(GeoMath.interpolate(originPt, destPt, 0.5), 15, 0);
    const nearest = findNearestPointOnRoute(nearMid, route);
    assert.equal(nearest.index, 1);
    assert.ok(nearest.distanceMeters >= 14 && nearest.distanceMeters <= 16);
  });

  it('startJourney enters to_start_compass immediately when far from start, then upgrades to to_start_road using travelModeOverride', async () => {
    const route = makeRoute(originPt, destPt, 'google', 'Main Highway');
    currentRoute.set(route);

    const farStart = GeoMath.offsetCoordinate(originPt, 200, 180); // 200m South of start
    telemetry.update((t) => ({ ...t, currentLocation: farStart }));

    let capturedTravelMode: string | undefined;
    let resolveLeadIn!: (r: RouteInfo) => void;
    routesService.getRoute = (
      _o,
      _d,
      _on,
      _dn,
      _h,
      _prov,
      travelMode
    ) => {
      capturedTravelMode = travelMode;
      return new Promise<RouteInfo>((res) => {
        resolveLeadIn = res;
      });
    };

    startJourney('BICYCLE');

    const immediateRec = get(recoveryState);
    assert.equal(immediateRec.mode, 'to_start_compass');
    assert.equal(immediateRec.targetLabel, 'TO START');
    assert.deepEqual(immediateRec.targetPoint, originPt);
    assert.equal(immediateRec.approachRoute, null);
    assert.equal(isCompassRecoveryActive(immediateRec), true);
    assert.equal(capturedTravelMode, 'BICYCLE');

    // Resolve async lead-in route
    const leadIn = makeRoute(farStart, originPt, 'google', 'Jl. Lead In');
    resolveLeadIn(leadIn);
    await flushPromises();

    const roadRec = get(recoveryState);
    assert.equal(roadRec.mode, 'to_start_road');
    assert.equal(roadRec.targetLabel, 'TO START');
    assert.equal(roadRec.approachRoute, leadIn);
    assert.equal(isCompassRecoveryActive(roadRec), false);

    // Effective HUD stores guide along approachRoute while currentRoute stays untouched
    assert.equal(get(currentRoute), route);
    assert.equal(get(activeTbtGuidance).currentStep?.streetName, 'Dest');
    assert.equal(get(spatialResult).totalRoutePoints, leadIn.points.length);

    // Telemetry handoff clears recoveryState once within 40m of start
    const nearStart = GeoMath.offsetCoordinate(originPt, 25, 180);
    telemetry.update((t) => ({ ...t, currentLocation: nearStart }));
    assert.equal(get(recoveryState).mode, 'none');
    assert.equal(get(spatialResult).totalRoutePoints, route.points.length);
  });

  it('startJourney stays in to_start_compass when road lead-in lookup fails', async () => {
    const route = makeRoute(originPt, destPt);
    currentRoute.set(route);
    const farStart = GeoMath.offsetCoordinate(originPt, 180, 270);
    telemetry.update((t) => ({ ...t, currentLocation: farStart }));

    routesService.getRoute = async () => {
      throw new Error('Offline');
    };

    startJourney();
    await flushPromises();

    const rec = get(recoveryState);
    assert.equal(rec.mode, 'to_start_compass');
    assert.equal(rec.targetLabel, 'TO START');
    assert.equal(isCompassRecoveryActive(rec), true);
    assert.equal(get(hudConfig).navigationMode, 'route');
  });

  it('GPX trail off-route generates gpx_rejoin_road without overwriting currentRoute, and falls back to gpx_rejoin_compass when offline', async () => {
    const gpxRoute = makeRoute(originPt, destPt, 'custom', 'Mountain Trail');
    currentRoute.set(gpxRoute);
    autoRerouteEnabled.set(true);

    // Keep subscription active so derived spatialResult triggers off-route monitor
    const unsub = spatialResult.subscribe(() => {});
    try {
      let shouldFail = false;
      routesService.getRoute = async (origin, destination) => {
        if (shouldFail) throw new Error('Offline');
        return makeRoute(origin, destination as LatLng, 'google', 'Rejoin Street');
      };

      startJourney('DRIVE');
      assert.equal(get(recoveryState).mode, 'none');

      // 3 consecutive off-route ticks (>45m away from trail)
      const offPt1 = GeoMath.offsetCoordinate(GeoMath.interpolate(originPt, destPt, 0.5), 120, 0);
      telemetry.update((t) => ({ ...t, currentLocation: offPt1 }));
      telemetry.update((t) => ({ ...t, currentLocation: GeoMath.offsetCoordinate(offPt1, 2, 0) }));
      telemetry.update((t) => ({ ...t, currentLocation: GeoMath.offsetCoordinate(offPt1, 4, 0) }));
      await flushPromises();

      const recRoad = get(recoveryState);
      assert.equal(recRoad.mode, 'gpx_rejoin_road');
      assert.equal(recRoad.targetLabel, 'REJOIN TRAIL');
      assert.ok(recRoad.approachRoute);
      assert.equal(get(currentRoute), gpxRoute); // GPX trail untouched!

      // Return within 40m -> auto-handoff clears recoveryState
      const backOnTrail = GeoMath.offsetCoordinate(GeoMath.interpolate(originPt, destPt, 0.5), 20, 0);
      telemetry.update((t) => ({ ...t, currentLocation: backOnTrail }));
      assert.equal(get(recoveryState).mode, 'none');

      // Now simulate offline failure on GPX off-route -> gpx_rejoin_compass
      shouldFail = true;
      telemetry.update((t) => ({ ...t, currentLocation: offPt1 }));
      telemetry.update((t) => ({ ...t, currentLocation: GeoMath.offsetCoordinate(offPt1, 2, 0) }));
      telemetry.update((t) => ({ ...t, currentLocation: GeoMath.offsetCoordinate(offPt1, 4, 0) }));
      await flushPromises();

      const recCompass = get(recoveryState);
      assert.equal(recCompass.mode, 'gpx_rejoin_compass');
      assert.equal(recCompass.targetLabel, 'REJOIN TRAIL');
      assert.equal(isCompassRecoveryActive(recCompass), true);
      assert.equal(get(currentRoute), gpxRoute);
    } finally {
      unsub();
    }
  });

  it('normal road route off-route enters off_route_compass when offline, shows REROUTING... while fetching, and auto-recovers on rejoin', async () => {
    const roadRoute = makeRoute(originPt, destPt, 'google', 'Main St');
    currentRoute.set(roadRoute);
    autoRerouteEnabled.set(true);
    const unsub = spatialResult.subscribe(() => {});

    try {
      let rejectReroute!: (e: Error) => void;
      routesService.getRoute = () =>
        new Promise<RouteInfo>((_res, rej) => {
          rejectReroute = rej;
        });

      startJourney('TWO_WHEELER');

      const offPt = GeoMath.offsetCoordinate(GeoMath.interpolate(originPt, destPt, 0.5), 140, 0);
      telemetry.update((t) => ({ ...t, currentLocation: offPt }));
      telemetry.update((t) => ({ ...t, currentLocation: GeoMath.offsetCoordinate(offPt, 2, 0) }));
      telemetry.update((t) => ({ ...t, currentLocation: GeoMath.offsetCoordinate(offPt, 4, 0) }));

      // While reroute is in flight, isRerouting is true and activeTbtGuidance shows REROUTING...
      assert.equal(get(isRerouting), true);
      assert.equal(get(activeTbtGuidance).currentStep?.streetName, 'REROUTING...');

      // Fail reroute -> off_route_compass
      rejectReroute(new Error('Network offline'));
      await flushPromises();

      assert.equal(get(isRerouting), false);
      const rec = get(recoveryState);
      assert.equal(rec.mode, 'off_route_compass');
      assert.equal(rec.targetLabel, 'OFF ROUTE');
      assert.equal(isCompassRecoveryActive(rec), true);
      assert.equal(get(currentRoute), roadRoute);
      const combined = get(bleCombinedFrame);
      assert.equal(combined[0], 0);
      assert.equal(combined[1], 0);
      assert.equal(get(bleIntersectionPacket).length, 0);
      assert.equal(get(bleTbtDelta).changedFields[0], 'COMPASS');

      // Verify buildModeStatePacket via sendFullHudSettings emits navigationMode=compass (0x01) + OFF ROUTE label without mutating hudConfig
      const sentCmds: Uint8Array[] = [];
      bleService.sendControlCommand = async (cmd) => {
        sentCmds.push(cmd);
        return true;
      };
      await sendFullHudSettings(get(hudConfig), 90);
      const modePkt = sentCmds.find((p) => p[0] === 0xff && p[1] === 0x07);
      assert.ok(modePkt);
      assert.equal(modePkt[3], 1); // compass mode
      const nameLen = modePkt[8];
      const decodedLabel = new TextDecoder().decode(modePkt.slice(9, 9 + nameLen));
      assert.equal(decodedLabel, 'OFF ROUTE');
      assert.equal(get(hudConfig).navigationMode, 'route');

      // Move back within 40m of route -> auto-handoff clears recoveryState
      const onRoutePt = GeoMath.offsetCoordinate(GeoMath.interpolate(originPt, destPt, 0.5), 15, 0);
      telemetry.update((t) => ({ ...t, currentLocation: onRoutePt }));
      assert.equal(get(recoveryState).mode, 'none');
    } finally {
      unsub();
    }
  });

  it('stopJourney and clearRoute reset recoveryState and activeTripTravelMode', async () => {
    const route = makeRoute(originPt, destPt);
    currentRoute.set(route);
    const farStart = GeoMath.offsetCoordinate(originPt, 200, 180);
    telemetry.update((t) => ({ ...t, currentLocation: farStart }));
    routesService.getRoute = async () => {
      throw new Error('offline');
    };

    startJourney('DRIVE');
    assert.equal(get(recoveryState).mode, 'to_start_compass');

    stopJourney(true);
    assert.equal(get(recoveryState).mode, 'none');
    assert.equal(get(isJourneyActive), false);

    startJourney('DRIVE');
    assert.equal(get(recoveryState).mode, 'to_start_compass');
    clearRoute();
    assert.equal(get(recoveryState).mode, 'none');
    assert.equal(get(currentRoute), null);
  });

  it('projectRerouteOrigin handles stationary, moving lookahead, 120m cap, and destination overshoot guard', () => {
    // Stationary (0 km/h) -> exact origin & heading undefined
    const stationary = projectRerouteOrigin(originPt, 90, 0);
    assert.deepEqual(stationary.origin, originPt);
    assert.equal(stationary.heading, undefined);

    // Moving at 60 km/h heading 90 deg -> ~50m east & heading 90
    const med = projectRerouteOrigin(originPt, 90, 60);
    assert.equal(med.heading, 90);
    const medDist = GeoMath.calculateDistance(originPt, med.origin);
    assert.ok(Math.abs(medDist - 50) < 0.5, `expected ~50m, got ${medDist}`);
    assert.ok(med.origin.lng > originPt.lng);

    // Moving at 90 km/h heading 0 deg -> ~75m north
    const fast = projectRerouteOrigin(originPt, 0, 90);
    assert.equal(fast.heading, 0);
    const fastDist = GeoMath.calculateDistance(originPt, fast.origin);
    assert.ok(Math.abs(fastDist - 75) < 0.5, `expected ~75m, got ${fastDist}`);
    assert.ok(fast.origin.lat > originPt.lat);

    // Capped at 120m at 200 km/h
    const veryFast = projectRerouteOrigin(originPt, 0, 200);
    assert.equal(veryFast.heading, 0);
    const capDist = GeoMath.calculateDistance(originPt, veryFast.origin);
    assert.ok(Math.abs(capDist - 120) < 0.5, `expected 120m cap, got ${capDist}`);

    // Destination within 1.5 * lookaheadMeters (at 60 km/h -> lookahead 50m, threshold 75m) -> no overshoot
    const closeDest = GeoMath.offsetCoordinate(originPt, 60, 90);
    const noOvershoot = projectRerouteOrigin(originPt, 90, 60, closeDest);
    assert.deepEqual(noOvershoot.origin, originPt);
    assert.equal(noOvershoot.heading, 90);
  });
});
