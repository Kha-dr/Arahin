import { writable, derived, get } from 'svelte/store';
import type { HudConfig, TelemetryData, RouteInfo, SpatialResult, LatLng, TbtGuidanceState } from '../engine/types';
import { SpatialTransformationEngine } from '../engine/SpatialTransformationEngine';
import { TelemetryService } from '../services/TelemetryService';
import { RoutesService } from '../services/RoutesService';
import { UrlResolver } from '../engine/UrlResolver';
import { AutoRerouteEngine } from '../engine/AutoRerouteEngine';
import { wakeLockService } from '../services/WakeLockService';
import { guidanceEngine } from '../engine/NavigationGuidanceEngine';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';
import { BlePacketProtocol } from '../engine/BlePacketProtocol';

// Engine singletons
export const mathEngine = new SpatialTransformationEngine();
export const telemetryService = new TelemetryService();
export const routesService = new RoutesService();
export const urlResolver = new UrlResolver();
export const autoRerouteEngine = new AutoRerouteEngine();
export const isRerouting = writable<boolean>(false);
export { wakeLockService, guidanceEngine, NAVIGATION_CONFIG, BlePacketProtocol };

// Default HUD Configuration
const defaultHudConfig: HudConfig = {
  shape: 'circle',
  width: 240,
  height: 240,
  diameter: 240,
  scaleFactor: 2.0,
  roadWidthMeters: 5.0, // 5.0 meters real physical road width
  arrowSize: 14, // 14px default vehicle chevron size
  showGhostRoads: true,
  showTurnByTurn: true // Show Google-style TBT & Lane Guidance below HUD
};

// Load persistent HUD Configuration from localStorage if available
function loadSavedHudConfig(): HudConfig {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('arahin_hud_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          ...defaultHudConfig,
          ...parsed
        };
      }
    } catch (err) {
      console.warn('Could not parse saved hud config from localStorage:', err);
    }
  }
  return defaultHudConfig;
}

export const hudConfig = writable<HudConfig>(loadSavedHudConfig());

// Persist HUD Configuration to localStorage on change
hudConfig.subscribe((val) => {
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem('arahin_hud_config', JSON.stringify(val));
    } catch (err) {
      console.warn('Could not save hud config to localStorage:', err);
    }
  }
});

// Telemetry state: Default location is null until acquired from real device GPS
export const telemetry = writable<TelemetryData>({
  currentLocation: null,
  heading: 0,
  speed: null,
  accuracy: null,
  isTracking: false,
  isSimulating: false,
  simulationSpeed: 45,
  simulationProgress: 0
});

// Subscribe telemetry service to update the Svelte store
telemetryService.subscribe((data) => {
  telemetry.set(data);
});

// Active Route
export const currentRoute = writable<RouteInfo | null>(null);
export const isLoadingRoute = writable<boolean>(false);
export const routeError = writable<string | null>(null);

// Derived Spatial Result: Automatically recalculates when location, heading, route, or HUD config changes
export const spatialResult = derived(
  [telemetry, currentRoute, hudConfig],
  ([$telemetry, $currentRoute, $hudConfig]): SpatialResult => {
    if (!$telemetry.currentLocation || !$currentRoute || $currentRoute.points.length === 0) {
      return {
        binaryData: new Uint8Array(0),
        visiblePointsCount: 0,
        totalRoutePoints: $currentRoute ? $currentRoute.points.length : 0,
        nearestNodeIndex: -1,
        distanceToDestinationMeters: 0,
        crossTrackDistanceMeters: 0,
        isOffRoute: false,
        ghostSegments: [],
        ghostBranches: []
      };
    }

    return mathEngine.transform(
      $telemetry.currentLocation,
      $currentRoute.points,
      $telemetry.heading,
      $hudConfig,
      $currentRoute.intersections
    );
  }
);

// Derived Turn-by-Turn & Lane Guidance State
export const activeTbtGuidance = derived(
  [telemetry, currentRoute, spatialResult],
  ([$telemetry, $currentRoute, $spatialResult]): TbtGuidanceState => {
    return guidanceEngine.calculateGuidance(
      $telemetry.currentLocation,
      $currentRoute,
      $spatialResult.nearestNodeIndex
    );
  }
);

// Derived Minimal BLE Turn-by-Turn Packet (5 to 29 bytes for ultra-low latency hardware transmission)
export const bleTbtPacket = derived(
  [activeTbtGuidance],
  ([$activeTbtGuidance]): Uint8Array => {
    return BlePacketProtocol.encodeTbtPacket($activeTbtGuidance);
  }
);

/**
 * Acquire current real device GPS location with high precision.
 */
export async function getDeviceGpsLocation(): Promise<LatLng> {
  try {
    return await telemetryService.getCurrentGpsLocation();
  } catch (err) {
    console.warn('Could not acquire live GPS location, using fallback:', err);
    return { lat: -6.175392, lng: 106.827153 };
  }
}

/**
 * Fetch and set route from an origin and destination directly.
 */
export async function loadRoute(
  origin: LatLng,
  destination: LatLng,
  originNameHint?: string,
  destNameHint?: string,
  heading?: number,
  isSilentReroute: boolean = false
): Promise<boolean> {
  if (isSilentReroute) {
    isRerouting.set(true);
  } else {
    isLoadingRoute.set(true);
    routeError.set(null);
  }

  try {
    const route = await routesService.getRoute(origin, destination, originNameHint, destNameHint, heading);
    currentRoute.set(route);
    autoRerouteEngine.reset();

    // If not tracking live GPS, update origin as initial location
    telemetry.update((t) => {
      if (!t.isTracking && !t.currentLocation) {
        return { ...t, currentLocation: origin };
      }
      return t;
    });

    if (isSilentReroute) {
      isRerouting.set(false);
    } else {
      isLoadingRoute.set(false);
    }
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!isSilentReroute) {
      routeError.set(msg);
      isLoadingRoute.set(false);
    } else {
      console.warn('[AutoReroute] Failed to recalculate route in background:', msg);
      isRerouting.set(false);
    }
    return false;
  }
}

/**
 * Resolves shared URL or query text and fetches route using the real GPS location as origin.
 */
export async function resolveAndLoadRoute(
  urlOrText: string,
  fallbackOrigin?: LatLng | null
): Promise<boolean> {
  isLoadingRoute.set(true);
  routeError.set(null);

  try {
    // Acquire real GPS position for origin if not explicitly provided
    let effectiveOrigin = fallbackOrigin || (await getDeviceGpsLocation());

    const currentT = get(telemetry);
    const heading = currentT.heading;

    const resolved = await urlResolver.resolve(urlOrText);
    if (!resolved) {
      routeError.set('Could not parse destination from URL or input.');
      isLoadingRoute.set(false);
      return false;
    }

    let destinationLatLng: LatLng | null = null;
    let destNameHint: string | undefined = undefined;

    if (resolved.type === 'coordinates') {
      destinationLatLng = resolved.latLng;
      if (resolved.originLatLng) {
        effectiveOrigin = resolved.originLatLng;
      }
    } else if (resolved.type === 'query') {
      destNameHint = resolved.query;
      destinationLatLng = await routesService.geocode(resolved.query);
      if (!destinationLatLng) {
        throw new Error(`Could not find coordinates for: "${resolved.query}"`);
      }
    } else if (resolved.type === 'placeId') {
      const route = await routesService.getRoute(effectiveOrigin, resolved.placeId, undefined, undefined, heading);
      currentRoute.set(route);
      isLoadingRoute.set(false);
      return true;
    }

    if (!destinationLatLng) {
      throw new Error('Destination location could not be determined.');
    }

    return await loadRoute(effectiveOrigin, destinationLatLng, undefined, destNameHint, heading);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    routeError.set(msg);
    isLoadingRoute.set(false);
    return false;
  }
}

// Automatic Off-Route Reroute Monitor:
// Continuously evaluates distance to route when driving or simulating
if (typeof window !== 'undefined') {
  spatialResult.subscribe((res) => {
    if (res && res.isOffRoute) {
      const currentT = get(telemetry);
      const currentR = get(currentRoute);

      if (currentT.currentLocation && currentR && currentR.points.length > 0) {
        autoRerouteEngine.process(
          currentT.currentLocation,
          currentT.heading,
          currentR,
          res.crossTrackDistanceMeters,
          async (origin, dest, heading) => {
            return await loadRoute(
              origin,
              dest,
              currentR?.originName,
              currentR?.destinationName,
              heading,
              true // silent background reroute
            );
          }
        );
      }
    }
  });
}
