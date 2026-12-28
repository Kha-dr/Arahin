import { writable, derived, get } from 'svelte/store';
import type { HudConfig, TelemetryData, RouteInfo, SpatialResult, LatLng, TbtGuidanceState, TripStats } from '../engine/types';
import { SpatialTransformationEngine } from '../engine/SpatialTransformationEngine';
import { TelemetryService } from '../services/TelemetryService';
import { RoutesService } from '../services/RoutesService';
import { UrlResolver } from '../engine/UrlResolver';
import { AutoRerouteEngine } from '../engine/AutoRerouteEngine';
import { wakeLockService } from '../services/WakeLockService';
import { guidanceEngine } from '../engine/NavigationGuidanceEngine';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';
import { BlePacketProtocol } from '../engine/BlePacketProtocol';
import { GeoMath } from '../engine/GeoMath';
import { GpxParser } from '../engine/GpxParser';
import { offlineStorageService } from '../services/OfflineStorageService';
import { recordGpsTick, recordSpatialCalc } from '../services/LabMetricsStore';

// Engine singletons
export const mathEngine = new SpatialTransformationEngine();
export const telemetryService = new TelemetryService();
export const routesService = new RoutesService();
export const urlResolver = new UrlResolver();
export const autoRerouteEngine = new AutoRerouteEngine();
export const isRerouting = writable<boolean>(false);
export const isRecordingGpx = writable<boolean>(false);
export { wakeLockService, guidanceEngine, NAVIGATION_CONFIG, BlePacketProtocol, GpxParser, offlineStorageService };

const defaultHudConfig: HudConfig = {
  shape: 'circle',
  width: 240,
  height: 240,
  diameter: 240,
  scaleFactor: 2.0,
  roadWidthMeters: 5.0, // 5.0 meters real physical road width
  arrowSize: 14, // 14px default vehicle chevron size
  colorTheme: 'white', // 'white' | 'cyan' | 'amber' | 'emerald' | 'monochrome'
  brightness: 100, // 10..100%
  showGhostRoads: true,
  showTurnByTurn: true, // Show Google-style TBT & Lane Guidance inside HUD
  tbtHeightPercent: 22, // TBT Docked height proportion: 15..35% (default 22%)
  tbtFontSize: 10, // Road name text size in px: 8..14px (default 10px)
  tbtOpacity: 0.95, // TBT background opacity: 0.5..1.0 (default 0.95)
  routingProvider: 'google', // 'google' vs 'osrm'
  travelMode: 'TWO_WHEELER', // 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'
  bleMode: 'combined', // 'combined' single frame (falls back to 'separate' if combinedChar unavailable)
  bleRefreshHz: 20, // Default 20 Hz BLE TX refresh rate
  displayRotation: 0, // Default 0 deg display orientation
  bleCompression: false, // Ultra Compression: Relative nibbles, 1B adaptive distance, prefix tokens
  bleDeadband: false, // Spatial Deadband Throttling: Suppress redundant radio ticks when stationary
  spatialTilt: true, // 2.5D Spatial Perspective: Tilted forward for depth perception & horizon vanishing look
  tiltAngle: 45, // Default 45° perspective pitch
  ghostRoadStyle: 'solid' // 'solid' | 'outline' | 'dashed'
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

const STORAGE_DEBOUNCE_MS = 2500;
let pendingHudConfigToSave: HudConfig | null = null;
let hudConfigSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTripStatsToSave: TripStats | null = null;
let tripStatsSaveTimer: ReturnType<typeof setTimeout> | null = null;

function flushPendingStorage(): void {
  if (typeof window === 'undefined') return;
  if (hudConfigSaveTimer) {
    clearTimeout(hudConfigSaveTimer);
    hudConfigSaveTimer = null;
  }
  if (pendingHudConfigToSave) {
    const val = pendingHudConfigToSave;
    pendingHudConfigToSave = null;
    try {
      localStorage.setItem('arahin_hud_config', JSON.stringify(val));
    } catch (err) {
      console.warn('Could not save hud config to localStorage:', err);
    }
  }

  if (tripStatsSaveTimer) {
    clearTimeout(tripStatsSaveTimer);
    tripStatsSaveTimer = null;
  }
  if (pendingTripStatsToSave) {
    const st = pendingTripStatsToSave;
    pendingTripStatsToSave = null;
    try {
      localStorage.setItem('arahin_trip_stats', JSON.stringify(st));
    } catch {}
  }
}

function scheduleHudConfigSave(val: HudConfig): void {
  if (typeof window === 'undefined') return;
  pendingHudConfigToSave = val;
  if (hudConfigSaveTimer) clearTimeout(hudConfigSaveTimer);
  hudConfigSaveTimer = setTimeout(() => {
    hudConfigSaveTimer = null;
    if (!pendingHudConfigToSave) return;
    const toSave = pendingHudConfigToSave;
    pendingHudConfigToSave = null;
    try {
      localStorage.setItem('arahin_hud_config', JSON.stringify(toSave));
    } catch (err) {
      console.warn('Could not save hud config to localStorage:', err);
    }
  }, STORAGE_DEBOUNCE_MS);
}

function scheduleTripStatsSave(st: TripStats): void {
  if (typeof window === 'undefined') return;
  pendingTripStatsToSave = st;
  if (tripStatsSaveTimer) clearTimeout(tripStatsSaveTimer);
  tripStatsSaveTimer = setTimeout(() => {
    tripStatsSaveTimer = null;
    if (!pendingTripStatsToSave) return;
    const toSave = pendingTripStatsToSave;
    pendingTripStatsToSave = null;
    try {
      localStorage.setItem('arahin_trip_stats', JSON.stringify(toSave));
    } catch {}
  }, STORAGE_DEBOUNCE_MS);
}

// Persist HUD Configuration to localStorage on change (debounced; skip initial hydration echo)
let hudConfigHydrated = false;
hudConfig.subscribe((val) => {
  if (!hudConfigHydrated) {
    hudConfigHydrated = true;
    return;
  }
  scheduleHudConfigSave(val);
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
let isInitialTelemetryEmit = true;
telemetryService.subscribe((data) => {
  telemetry.set(data);
  if (isInitialTelemetryEmit) {
    isInitialTelemetryEmit = false;
    return;
  }
  if (data.currentLocation) {
    recordGpsTick();
  }
});

// Active Route
export const currentRoute = writable<RouteInfo | null>(null);
export const isLoadingRoute = writable<boolean>(false);
export const routeError = writable<string | null>(null);

// Look-Ahead Route Preview State (Pure Auto Scale-Aware Viewport Scrubbing)
export const lookAheadOffset = writable<number>(0);
export const isLookAheadMode = writable<boolean>(false);
let lookAheadTimeout: any = null;
let lookAheadAnimId: number | null = null;
let targetLookAheadMeters = 0;

export function stepLookAhead(forward: boolean, pixelDelta?: number, screenHeightPx?: number) {
  const config = get(hudConfig);
  if (config.navigationMode === 'compass' || config.dashboardMode === 'bike_computer') {
    return;
  }
  const radiusPx = (config.shape === 'cube' ? (config.width || 240) : (config.diameter || 240)) / 2;
  const scale = Math.max(0.5, config.scaleFactor || 2.0);
  const isProportionalDrag = typeof pixelDelta === 'number' && pixelDelta > 0;
  let dynamicStepMeters: number;
  if (isProportionalDrag) {
    // 1:1 finger-to-map proportional scrubbing normalized to 240px virtual space
    const normPx = screenHeightPx && screenHeightPx > 0 ? (pixelDelta * 240) / screenHeightPx : pixelDelta;
    dynamicStepMeters = Math.max(1, Math.round(normPx / scale));
  } else {
    // Discrete step fallback (buttons / keyboard / tests): 25% of visible viewport radius
    dynamicStepMeters = Math.max(10, Math.round((radiusPx / scale) * 0.25));
  }

  targetLookAheadMeters = forward
    ? Math.min(2500, targetLookAheadMeters + dynamicStepMeters)
    : Math.max(0, targetLookAheadMeters - dynamicStepMeters);

  isLookAheadMode.set(true);
  if (lookAheadTimeout) {
    clearTimeout(lookAheadTimeout);
    lookAheadTimeout = null;
  }
  lookAheadTimeout = setTimeout(() => {
    resetLookAhead();
  }, 8000);

  if (typeof requestAnimationFrame !== 'function') {
    lookAheadOffset.set(targetLookAheadMeters);
    return;
  }

  if (lookAheadAnimId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(lookAheadAnimId);
    lookAheadAnimId = null;
  }

  const startVal = get(lookAheadOffset);
  const endVal = targetLookAheadMeters;
  if (startVal === endVal) {
    lookAheadOffset.set(endVal);
    return;
  }

  // Match 75ms upstream drag cadence for smooth 20fps interpolation without BLE contention
  const durationMs = isProportionalDrag ? 70 : 150;
  const nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const startTime = nowFn();

  const tick = () => {
    const elapsed = nowFn() - startTime;
    const t = Math.min(1, Math.max(0, elapsed / durationMs));
    const eased = 1 - Math.pow(1 - t, 3);
    lookAheadOffset.set(Math.round(startVal + (endVal - startVal) * eased));
    if (t < 1) {
      lookAheadAnimId = requestAnimationFrame(tick);
    } else {
      lookAheadOffset.set(endVal);
      lookAheadAnimId = null;
    }
  };

  lookAheadAnimId = requestAnimationFrame(tick);
}

export function toggleLookAheadMode() {
  const config = get(hudConfig);
  if (config.dashboardMode === 'bike_computer' || config.navigationMode === 'compass') {
    return; // Ignore look-ahead activation in Bike Computer or Off-Road Compass mode
  }
  const current = get(isLookAheadMode);
  if (current) {
    resetLookAhead();
  } else {
    isLookAheadMode.set(true);
    if (lookAheadTimeout) clearTimeout(lookAheadTimeout);
    lookAheadTimeout = setTimeout(() => {
      resetLookAhead();
    }, 8000);
  }
}

export function resetLookAhead() {
  if (lookAheadTimeout) {
    clearTimeout(lookAheadTimeout);
    lookAheadTimeout = null;
  }
  if (lookAheadAnimId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(lookAheadAnimId);
    lookAheadAnimId = null;
  }
  targetLookAheadMeters = 0;
  lookAheadOffset.set(0);
  isLookAheadMode.set(false);
}

// Live GPS Breadcrumbs History for Trail / Off-Road Navigation
export const breadcrumbs = writable<Array<{ lat: number; lng: number }>>([]);
let lastRecordedLoc: { lat: number; lng: number } | null = null;

// Trip Computer & Odometer Store
function loadTripStats(): TripStats {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('arahin_trip_stats');
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          totalDistanceMeters: Number(parsed.totalDistanceMeters) || 0,
          elapsedTimeSeconds: Number(parsed.elapsedTimeSeconds) || 0,
          maxSpeedKmh: Number(parsed.maxSpeedKmh) || 0,
          isMoving: false,
          startTime: Date.now()
        };
      }
    } catch {
      // fallback
    }
  }
  return {
    totalDistanceMeters: 0,
    elapsedTimeSeconds: 0,
    maxSpeedKmh: 0,
    isMoving: false,
    startTime: typeof window !== 'undefined' ? Date.now() : 0
  };
}

export const tripStats = writable<TripStats>(loadTripStats());

export function resetTripStats() {
  const fresh: TripStats = {
    totalDistanceMeters: 0,
    elapsedTimeSeconds: 0,
    maxSpeedKmh: 0,
    isMoving: false,
    startTime: Date.now()
  };
  tripStats.set(fresh);
  if (tripStatsSaveTimer) {
    clearTimeout(tripStatsSaveTimer);
    tripStatsSaveTimer = null;
  }
  pendingTripStatsToSave = null;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem('arahin_trip_stats', JSON.stringify(fresh));
    } catch {}
  }
}

// Device Battery Store (Phone Web Battery API)
export const deviceBattery = writable<{ level: number; charging: boolean }>({ level: 100, charging: false });

// Optional Motorcycle Accu Voltmeter reading (in Volts e.g. 14.2)
export const activeAccuVoltage = writable<number | null>(null);

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushPendingStorage);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingStorage();
      }
    });
  }

  // Initialize Web Battery API if available in browser
  if ('getBattery' in navigator) {
    (navigator as any).getBattery().then((battery: any) => {
      const updateBattery = () => {
        deviceBattery.set({
          level: Math.round(battery.level * 100),
          charging: battery.charging
        });
      };
      updateBattery();
      battery.addEventListener('levelchange', updateBattery);
      battery.addEventListener('chargingchange', updateBattery);
    }).catch(() => {});
  }

  // Update Breadcrumbs (Compass mode only) & Trip Distance as Telemetry updates
  telemetry.subscribe((t) => {
    if (t.currentLocation) {
      const cur = t.currentLocation;
      const conf = get(hudConfig);

      if (!lastRecordedLoc) {
        lastRecordedLoc = cur;
        if (conf.navigationMode === 'compass' || get(isRecordingGpx)) {
          breadcrumbs.update((b) => [...b, cur]);
        }
      } else {
        const dist = GeoMath.calculateDistance(lastRecordedLoc, cur);
        if (dist >= 5) { // 5m threshold
          lastRecordedLoc = cur;

          // Record trail in Compass / Off-Road mode or when explicit GPX recording is enabled
          if (conf.navigationMode === 'compass' || get(isRecordingGpx)) {
            breadcrumbs.update((b) => {
              const next = [...b, cur];
              return next.length > 2000 ? next.slice(next.length - 2000) : next;
            });
          }

          // Accumulate trip distance for Bike Computer
          tripStats.update((st) => {
            const nextDist = st.totalDistanceMeters + dist;
            const currentSpeed = t.speed || 0;
            const maxSpd = Math.max(st.maxSpeedKmh, currentSpeed);
            const isMov = currentSpeed >= 3;
            const updated: TripStats = {
              ...st,
              totalDistanceMeters: Math.round(nextDist),
              maxSpeedKmh: Math.round(maxSpd),
              isMoving: isMov
            };
            scheduleTripStatsSave(updated);
            return updated;
          });
        }
      }
    }
  });

  // Increment trip elapsed time timer every 1s when riding
  setInterval(() => {
    const t = get(telemetry);
    const isMoving = (t.speed || 0) >= 3 || t.isSimulating;
    if (!isMoving && !t.isTracking && !get(tripStats).isMoving) {
      return;
    }
    tripStats.update((st) => {
      if (isMoving || t.isTracking) {
        const updated = {
          ...st,
          elapsedTimeSeconds: st.elapsedTimeSeconds + 1,
          isMoving
        };
        scheduleTripStatsSave(updated);
        return updated;
      }
      if (!st.isMoving) {
        return st;
      }
      return { ...st, isMoving: false };
    });
  }, 1000);
}

// Derived Spatial Result: Automatically recalculates when location, heading, route, HUD config, or look-ahead changes
export const spatialResult = derived(
  [telemetry, currentRoute, hudConfig, lookAheadOffset],
  ([$telemetry, $currentRoute, $hudConfig, $lookAheadOffset]): SpatialResult => {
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

    let effectiveLocation = $telemetry.currentLocation;
    let effectiveHeading = $telemetry.heading;
    const calcStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    if ($lookAheadOffset > 0) {
      let nearestIdx = 0;
      let minD = Infinity;
      for (let i = 0; i < $currentRoute.points.length; i++) {
        const d = GeoMath.calculateDistance($telemetry.currentLocation, $currentRoute.points[i]);
        if (d < minD) {
          minD = d;
          nearestIdx = i;
        }
      }

      const lookAhead = GeoMath.findLookAheadPosition($currentRoute.points, nearestIdx, $lookAheadOffset);
      if (lookAhead) {
        effectiveLocation = lookAhead.location;
        effectiveHeading = lookAhead.bearing;
      }
    }

    const result = mathEngine.transform(
      effectiveLocation,
      $currentRoute.points,
      effectiveHeading,
      $hudConfig,
      $currentRoute.intersections
    );
    recordSpatialCalc((typeof performance !== 'undefined' ? performance.now() : Date.now()) - calcStartMs);
    return result;
  }
);

import { backgroundKeepAliveService } from '../services/BackgroundKeepAliveService';

// Derived Turn-by-Turn & Lane Guidance State
export const activeTbtGuidance = derived(
  [telemetry, currentRoute, spatialResult],
  ([$telemetry, $currentRoute, $spatialResult]): TbtGuidanceState => {
    const guidance = guidanceEngine.calculateGuidance(
      $telemetry.currentLocation,
      $currentRoute,
      $spatialResult.nearestNodeIndex
    );
    if (typeof window !== 'undefined') {
      backgroundKeepAliveService.updateGuidanceNotification(
        guidance.currentStep,
        guidance.distanceToManeuverMeters,
        guidance.distanceToManeuverMeters <= NAVIGATION_CONFIG.TBT_MANEUVER_TRIGGER_METERS,
        guidance.stepIndex
      );
    }
    return guidance;
  }
);

import type { CachedTbtState, DeltaPacketResult } from '../engine/BlePacketProtocol';

let lastSentTbtState: CachedTbtState | null = null;

// Derived Road Vector Packet (supports relative nibble delta compression when enabled)
export const bleVectorPacket = derived(
  [spatialResult, hudConfig, breadcrumbs, telemetry],
  ([$spatialResult, $hudConfig, $breadcrumbs, $telemetry]): Uint8Array => {
    if ($hudConfig.navigationMode === 'compass') {
      if (!$telemetry.currentLocation || !$breadcrumbs || $breadcrumbs.length < 2) {
        return new Uint8Array(0);
      }
      const recentTrail = $breadcrumbs.slice(-60);
      const trailRes = mathEngine.transform(
        $telemetry.currentLocation,
        recentTrail,
        $telemetry.heading,
        $hudConfig
      );
      if (!trailRes.binaryData || trailRes.binaryData.length === 0) {
        return new Uint8Array(0);
      }
      if ($hudConfig.bleCompression === true) {
        return BlePacketProtocol.encodeRelativeVector(trailRes.binaryData);
      }
      return trailRes.binaryData;
    }
    if (!$spatialResult.binaryData || $spatialResult.binaryData.length === 0) {
      return new Uint8Array(0);
    }
    if ($hudConfig.bleCompression === true) {
      return BlePacketProtocol.encodeRelativeVector($spatialResult.binaryData);
    }
    return $spatialResult.binaryData;
  }
);

// Derived Delta Compressed Turn-by-Turn Packet (transmits ONLY modified fields)
export const bleTbtDelta = derived(
  [activeTbtGuidance, hudConfig],
  ([$activeTbtGuidance, $hudConfig]): DeltaPacketResult => {
    if ($hudConfig.navigationMode === 'compass') {
      lastSentTbtState = null;
      return {
        packet: new Uint8Array(0),
        newState: null,
        flags: 0,
        changedFields: ['COMPASS']
      };
    }
    if ($hudConfig.showTurnByTurn === false) {
      lastSentTbtState = null;
      return {
        packet: new Uint8Array(0),
        newState: null,
        flags: 0,
        changedFields: ['DISABLED']
      };
    }
    const result = BlePacketProtocol.encodeTbtDeltaPacket(
      $activeTbtGuidance,
      lastSentTbtState,
      false,
      $hudConfig.bleCompression === true,
      true
    );
    lastSentTbtState = result.newState;
    return result;
  }
);

// Derived Minimal BLE Turn-by-Turn Delta Stream (2-3 bytes for distance ticks, ~15B for new turns)
export const bleTbtPacket = derived(
  [bleTbtDelta],
  ([$bleTbtDelta]): Uint8Array => {
    return $bleTbtDelta.packet;
  }
);

// Derived Minimal BLE Real Road Intersections Packet (0 bytes if disabled, 4 bytes per visible branch)
export const bleIntersectionPacket = derived(
  [spatialResult, hudConfig],
  ([$spatialResult, $hudConfig]): Uint8Array => {
    if ($hudConfig.navigationMode === 'compass') {
      return new Uint8Array(0);
    }
    if ($hudConfig.showGhostRoads === false || !$spatialResult.ghostSegments || $spatialResult.ghostSegments.length === 0) {
      return new Uint8Array(0);
    }
    return BlePacketProtocol.encodeIntersectionsPacket($spatialResult.ghostSegments);
  }
);

// Derived Single Combined BLE Frame [LenA, LenB, LenC, SecA..., SecB..., SecC...]
export const bleCombinedFrame = derived(
  [bleVectorPacket, bleIntersectionPacket, bleTbtPacket],
  ([$bleVectorPacket, $bleIntersectionPacket, $bleTbtPacket]): Uint8Array => {
    return BlePacketProtocol.encodeCombinedFrame(
      $bleVectorPacket,
      $bleIntersectionPacket,
      $bleTbtPacket
    );
  }
);

import { bleService } from '../services/BleService';
export { bleService };

function buildHudViewPacket(cfg: HudConfig, headingDeg: number): Uint8Array {
  const is3D = cfg.spatialTilt !== false;
  const tiltDeg = is3D ? Math.min(65, Math.max(0, Number(cfg.tiltAngle ?? 45))) : 0;
  const riderY240 = is3D && tiltDeg > 0 ? Math.round(120 + 48 * Math.sin((tiltDeg * Math.PI) / 180)) : 120;
  return BlePacketProtocol.encodeControlHudView({
    riderY240,
    arrowSizePx: cfg.arrowSize ?? 14,
    bleCompression: cfg.bleCompression === true,
    showTurnByTurn: cfg.showTurnByTurn !== false,
    showGhostRoads: cfg.showGhostRoads !== false,
    is3D,
    headingDeg,
    ghostRoadStyle: cfg.ghostRoadStyle || 'solid',
    displayRotation: cfg.displayRotation ?? 0,
    tiltAngle: cfg.tiltAngle ?? 45
  });
}

function buildModeStatePacket(cfg: HudConfig): Uint8Array {
  const loc = get(telemetry).currentLocation;
  const route = get(currentRoute);
  const dest = route?.destination;
  const destBearingDeg = loc && dest ? GeoMath.calculateBearing(loc, dest) : 0;
  const destDistMeters = loc && dest ? GeoMath.calculateDistance(loc, dest) : 0;
  return BlePacketProtocol.encodeControlModeState({
    dashboardMode: cfg.dashboardMode,
    navigationMode: cfg.navigationMode,
    destBearingDeg,
    destDistMeters,
    destName: route?.destinationName || ''
  });
}

export async function sendFullHudSettings(cfg: HudConfig, headingDeg: number): Promise<void> {
  await bleService.sendControlCommand(BlePacketProtocol.encodeControlTheme(cfg.colorTheme || 'white')).catch(() => {});
  await bleService.sendControlCommand(BlePacketProtocol.encodeControlBrightness(cfg.brightness ?? 100)).catch(() => {});
  const roadWidthPx = Math.round((cfg.roadWidthMeters || 5.0) * (cfg.scaleFactor || 2.0));
  await bleService.sendControlCommand(BlePacketProtocol.encodeControlRoadWidth(roadWidthPx)).catch(() => {});
  await bleService.sendControlCommand(buildHudViewPacket(cfg, headingDeg)).catch(() => {});
  await bleService.sendControlCommand(buildModeStatePacket(cfg)).catch(() => {});
}

let suppressHardwareEcho = false;
let lastBleTxLoc: LatLng | null = null;
let lastBleTxHeading = 0;
let lastBleTxContextKey = '';

function shouldUseCombinedMode(cfg: HudConfig): boolean {
  return cfg.bleMode === 'combined' && get(bleService.metrics).device?.supportsCombined !== false;
}

function shouldSkipForDeadband(cfg: HudConfig): boolean {
  if (!cfg.bleDeadband) return false;
  const t = get(telemetry);
  if (!t.currentLocation) return false;
  const route = get(currentRoute);
  const contextKey = `${route?.summary ?? ''}|${route?.points.length ?? 0}|${get(lookAheadOffset)}|${cfg.bleMode}|${cfg.bleCompression}|${cfg.scaleFactor}|${cfg.showGhostRoads}|${cfg.showTurnByTurn}|${cfg.navigationMode}|${cfg.spatialTilt}|${cfg.tiltAngle}`;
  if (contextKey !== lastBleTxContextKey || !lastBleTxLoc) {
    lastBleTxContextKey = contextKey;
    lastBleTxLoc = t.currentLocation;
    lastBleTxHeading = t.heading;
    return false;
  }
  if (
    BlePacketProtocol.isSpatialDeadband(
      lastBleTxLoc,
      t.currentLocation,
      lastBleTxHeading,
      t.heading
    )
  ) {
    return true;
  }
  lastBleTxLoc = t.currentLocation;
  lastBleTxHeading = t.heading;
  return false;
}

// Auto-dispatch BLE packets to connected ESP32 HUD
if (typeof window !== 'undefined') {
  bleCombinedFrame.subscribe(($frame) => {
    const config = get(hudConfig);
    if (shouldUseCombinedMode(config) && $frame && $frame.length > 3) {
      const hasTbt = $frame[2] > 0;
      if (!hasTbt && shouldSkipForDeadband(config)) return;
      bleService.sendCombinedFrame($frame).catch(() => {});
    }
  });

  derived([bleVectorPacket, bleIntersectionPacket, bleTbtPacket, hudConfig], (vals) => vals).subscribe(
    ([$vector, $intersections, $tbt, $config]) => {
      if (!shouldUseCombinedMode($config)) {
        const hasTbt = $tbt.length > 0;
        if (!hasTbt && shouldSkipForDeadband($config)) return;
        bleService.sendSeparatePackets($vector, $intersections, $tbt).catch(() => {});
      }
    }
  );

  // Auto-dispatch Hardware Control commands (Theme, Brightness, Road Width, Geometry, HUD View) on the fly
  let lastTheme: string | undefined = undefined;
  let lastBrightness: number | undefined = undefined;
  let lastRefreshHz: number | undefined = undefined;
  let lastRoadWidthKey: string = '';
  let lastGeometryKey: string = '';
  let lastHudViewKey: string = '';
  let lastModeKey: string = '';
  let lastSentModePacketKey: string = '';

  const sendModeStatePacketIfChanged = (cfg: HudConfig): boolean => {
    const pkt = buildModeStatePacket(cfg);
    const key = Array.from(pkt).join(',');
    if (key === lastSentModePacketKey) return false;
    lastSentModePacketKey = key;
    bleService.sendControlCommand(pkt).catch(() => {});
    return true;
  };

  hudConfig.subscribe(($cfg) => {
    const refreshHz = $cfg.bleRefreshHz ?? 20;
    if (refreshHz !== lastRefreshHz) {
      lastRefreshHz = refreshHz;
      bleService.setRefreshHz(refreshHz);
    }
    if ($cfg.colorTheme && $cfg.colorTheme !== lastTheme) {
      lastTheme = $cfg.colorTheme;
      if (!suppressHardwareEcho) {
        const cmd = BlePacketProtocol.encodeControlTheme($cfg.colorTheme);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    if ($cfg.brightness !== undefined && $cfg.brightness !== lastBrightness) {
      lastBrightness = $cfg.brightness;
      if (!suppressHardwareEcho) {
        const cmd = BlePacketProtocol.encodeControlBrightness($cfg.brightness);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const roadWidthKey = `${$cfg.roadWidthMeters ?? 5.0}_${$cfg.scaleFactor ?? 2.0}`;
    if (roadWidthKey !== lastRoadWidthKey) {
      lastRoadWidthKey = roadWidthKey;
      if (!suppressHardwareEcho) {
        const px = Math.round(($cfg.roadWidthMeters || 5.0) * ($cfg.scaleFactor || 2.0));
        const cmd = BlePacketProtocol.encodeControlRoadWidth(px);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const geoKey = `${$cfg.shape}_${$cfg.width}_${$cfg.height}_${$cfg.diameter}`;
    if (geoKey !== lastGeometryKey) {
      lastGeometryKey = geoKey;
      if (!suppressHardwareEcho) {
        const cmd = BlePacketProtocol.encodeControlScreenGeometry(
          $cfg.shape,
          $cfg.width || 240,
          $cfg.height || 240,
          $cfg.diameter || 240
        );
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const hudViewKey = `${$cfg.spatialTilt !== false}_${$cfg.tiltAngle ?? 45}_${$cfg.arrowSize ?? 14}_${$cfg.bleCompression === true}_${$cfg.showTurnByTurn !== false}_${$cfg.showGhostRoads !== false}_${$cfg.ghostRoadStyle || 'solid'}_${$cfg.displayRotation ?? 0}`;
    if (hudViewKey !== lastHudViewKey) {
      lastHudViewKey = hudViewKey;
      if (!suppressHardwareEcho) {
        const cmd = buildHudViewPacket($cfg, get(telemetry).heading || 0);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const modeKey = `${$cfg.dashboardMode || 'hud'}_${$cfg.navigationMode || 'route'}`;
    if (modeKey !== lastModeKey) {
      lastModeKey = modeKey;
      lastSentModePacketKey = '';
      if (!suppressHardwareEcho) {
        const pkt = buildModeStatePacket($cfg);
        if (get(bleService.metrics).status === 'connected') {
          lastSentModePacketKey = Array.from(pkt).join(',');
        }
        bleService.sendControlCommand(pkt).catch(() => {});
      }
    }
  });

  currentRoute.subscribe(() => {
    lastSentModePacketKey = '';
    if (get(bleService.metrics).status !== 'connected') return;
    const cfg = get(hudConfig);
    if (cfg.navigationMode === 'compass') {
      sendModeStatePacketIfChanged(cfg);
    }
  });

  // Sync HUD View heading when telemetry.heading changes (1 deg / 75ms in Compass Mode,
  // 6 deg / 300ms in Route Mode) so compass updates stay responsive without contending with route vectors.
  let lastSentHeading = 0;
  let lastHeadingSendTime = 0;
  let headingThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  let lastModeSyncTime = 0;
  let modeSyncThrottleTimer: ReturnType<typeof setTimeout> | null = null;

  telemetry.subscribe(($t) => {
    if (get(bleService.metrics).status !== 'connected') return;

    const cfg = get(hudConfig);
    const isCompass = cfg.navigationMode === 'compass';
    if (isCompass) {
      const nowMode = Date.now();
      const modeElapsed = nowMode - lastModeSyncTime;
      if (modeElapsed >= 500) {
        if (modeSyncThrottleTimer) {
          clearTimeout(modeSyncThrottleTimer);
          modeSyncThrottleTimer = null;
        }
        if (sendModeStatePacketIfChanged(cfg)) {
          lastModeSyncTime = nowMode;
        }
      } else if (!modeSyncThrottleTimer) {
        modeSyncThrottleTimer = setTimeout(() => {
          modeSyncThrottleTimer = null;
          if (get(bleService.metrics).status !== 'connected') return;
          const latestCfg = get(hudConfig);
          if (latestCfg.navigationMode !== 'compass') return;
          if (sendModeStatePacketIfChanged(latestCfg)) {
            lastModeSyncTime = Date.now();
          }
        }, 500 - modeElapsed);
      }
    }

    const minHeadingDiff = isCompass ? 1 : 6;
    const headingIntervalMs = isCompass ? 75 : 300;
    const heading = Number.isFinite($t.heading) ? $t.heading : 0;
    const diff = Math.abs((((heading - lastSentHeading) % 360) + 540) % 360 - 180);
    if (diff < minHeadingDiff) return;

    const now = Date.now();
    const elapsed = now - lastHeadingSendTime;
    if (elapsed >= headingIntervalMs) {
      if (headingThrottleTimer) {
        clearTimeout(headingThrottleTimer);
        headingThrottleTimer = null;
      }
      lastSentHeading = heading;
      lastHeadingSendTime = now;
      bleService.sendControlCommand(buildHudViewPacket(cfg, heading)).catch(() => {});
    } else if (!headingThrottleTimer) {
      headingThrottleTimer = setTimeout(() => {
        headingThrottleTimer = null;
        if (get(bleService.metrics).status !== 'connected') return;
        const latestCfg = get(hudConfig);
        const latestMinHeadingDiff = latestCfg.navigationMode === 'compass' ? 1 : 6;
        const latestHeading = Number.isFinite(get(telemetry).heading) ? get(telemetry).heading : 0;
        const latestDiff = Math.abs((((latestHeading - lastSentHeading) % 360) + 540) % 360 - 180);
        if (latestDiff >= latestMinHeadingDiff) {
          lastSentHeading = latestHeading;
          lastHeadingSendTime = Date.now();
          bleService.sendControlCommand(buildHudViewPacket(latestCfg, latestHeading)).catch(() => {});
        }
      }, headingIntervalMs - elapsed);
    }
  });

  // Auto-lock hudConfig & force FULL_SYNC TBT when physical hardware connects
  let wasBleConnected = false;
  bleService.metrics.subscribe(($m) => {
    const isNowConnected = $m.status === 'connected';
    if (isNowConnected && !wasBleConnected) {
      lastSentTbtState = null;
      lastBleTxLoc = null;
      lastSentModePacketKey = '';
      const cfg = get(hudConfig);
      const initialHeading = get(telemetry).heading || 0;
      lastSentHeading = initialHeading;
      lastHeadingSendTime = Date.now();
      // Serialize settings first (ensuring bleCompression / riderY land before initial nav frame)
      sendFullHudSettings(cfg, initialHeading).then(() => {
        const latestCfg = get(hudConfig);
        const tbtState = get(activeTbtGuidance);
        const vec = get(bleVectorPacket);
        const inter = get(bleIntersectionPacket);
        const fullTbt = BlePacketProtocol.encodeTbtDeltaPacket(
          tbtState,
          null,
          true,
          latestCfg.bleCompression === true
        );
        lastSentTbtState = fullTbt.newState;
        if (shouldUseCombinedMode(latestCfg)) {
          const frame = BlePacketProtocol.encodeCombinedFrame(vec, inter, fullTbt.packet);
          if (frame.length > 3) {
            bleService.sendCombinedFrame(frame).catch(() => {});
          }
        } else {
          bleService.sendSeparatePackets(vec, inter, fullTbt.packet).catch(() => {});
        }
      }).catch(() => {});
    }
    wasBleConnected = isNowConnected;

    if (isNowConnected && $m.device?.hardware) {
      const hw = $m.device.hardware;
      hudConfig.update((cfg) => {
        if (
          cfg.shape !== hw.shape ||
          cfg.width !== hw.width ||
          cfg.height !== hw.height ||
          cfg.diameter !== hw.diameter
        ) {
          return {
            ...cfg,
            shape: hw.shape,
            width: hw.width,
            height: hw.height,
            diameter: hw.diameter
          };
        }
        return cfg;
      });
    }
  });
}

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
  isSilentReroute: boolean = false,
  waypoints?: LatLng[]
): Promise<boolean> {
  if (isSilentReroute) {
    isRerouting.set(true);
  } else {
    isLoadingRoute.set(true);
    routeError.set(null);
  }

  try {
    const provider = get(hudConfig).routingProvider || 'google';
    const travelMode = get(hudConfig).travelMode || 'TWO_WHEELER';
    const route = await routesService.getRoute(origin, destination, originNameHint, destNameHint, heading, provider, travelMode, waypoints);
    // When idle (not live-tracking or simulating), snap TelemetryService origin & heading BEFORE currentRoute.set
    // so the very first derived spatial/BLE frame has the exact start location and bearing.
    const curTel = get(telemetry);
    if (!curTel.isTracking && !curTel.isSimulating && route.points.length >= 2) {
      const startBearing = Math.round(GeoMath.calculateBearing(route.points[0], route.points[1]));
      telemetryService.setLocation(route.points[0]);
      telemetryService.setHeading(startBearing);
    } else if (!curTel.isTracking && !curTel.currentLocation) {
      telemetryService.setLocation(origin);
    }

    currentRoute.set(route);
    autoRerouteEngine.reset();

    // Auto-save route to offline IndexedDB storage
    offlineStorageService.saveRoute(route).catch((err) => {
      console.warn('[OfflineStorage] Auto-save route failed:', err);
    });

    if (isSilentReroute) {
      isRerouting.set(false);
    } else {
      isLoadingRoute.set(false);
    }
    return true;
  } catch (err: unknown) {
    // Check if offline route exists in cache for these coordinates
    const cachedRoutes = await offlineStorageService.getAllRoutes();
    const match = cachedRoutes.find((r) => {
      const oDist = Math.hypot(r.origin.lat - origin.lat, r.origin.lng - origin.lng);
      const dDist = Math.hypot(r.destination.lat - destination.lat, r.destination.lng - destination.lng);
      return oDist < 0.005 && dDist < 0.005;
    });

    if (match) {
      currentRoute.set(match);
      autoRerouteEngine.reset();
      if (!isSilentReroute) {
        isLoadingRoute.set(false);
      } else {
        isRerouting.set(false);
      }
      return true;
    }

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

const DEFAULT_WAYPOINT_FALLBACK: LatLng = { lat: -6.175392, lng: 106.827153 };

function formatCoordLabel(point: LatLng): string {
  return `Destination (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)})`;
}

/**
 * Append a new destination stop at the end of the active route, promoting the
 * previous destination to an intermediate waypoint.
 */
export async function appendRouteStop(point: LatLng, label?: string): Promise<boolean> {
  const cur = get(currentRoute);
  const curTel = get(telemetry);
  const cfg = get(hudConfig);
  const destLabel = label || formatCoordLabel(point);

  if (!cur || cfg.navigationMode === 'compass' || !cur.points?.length) {
    return await loadRoute(
      curTel.currentLocation || DEFAULT_WAYPOINT_FALLBACK,
      point,
      'My Location',
      destLabel,
      curTel.heading
    );
  }

  const nextWaypoints = [...(cur.waypoints ?? []), cur.destination];
  const origin = curTel.isTracking && curTel.currentLocation ? curTel.currentLocation : cur.origin;
  return await loadRoute(origin, point, cur.originName, destLabel, curTel.heading, false, nextWaypoints);
}

/**
 * Insert an intermediate stop (via waypoint) before the current destination.
 */
export async function addViaRouteStop(point: LatLng): Promise<boolean> {
  const cur = get(currentRoute);
  const curTel = get(telemetry);
  const cfg = get(hudConfig);

  if (!cur || cfg.navigationMode === 'compass' || !cur.points?.length) {
    return await loadRoute(
      curTel.currentLocation || DEFAULT_WAYPOINT_FALLBACK,
      point,
      'My Location',
      formatCoordLabel(point),
      curTel.heading
    );
  }

  const nextWaypoints = [...(cur.waypoints ?? []), point];
  const origin = curTel.isTracking && curTel.currentLocation ? curTel.currentLocation : cur.origin;
  return await loadRoute(origin, cur.destination, cur.originName, cur.destinationName, curTel.heading, false, nextWaypoints);
}

/**
 * Remove an intermediate waypoint by index and recalculate the route.
 */
export async function removeRouteStop(index: number): Promise<boolean> {
  const cur = get(currentRoute);
  const curTel = get(telemetry);

  if (!cur || !cur.waypoints || index < 0 || index >= cur.waypoints.length) {
    return false;
  }

  const remaining = cur.waypoints.filter((_, i) => i !== index);
  const origin = curTel.isTracking && curTel.currentLocation ? curTel.currentLocation : cur.origin;
  return await loadRoute(
    origin,
    cur.destination,
    cur.originName,
    cur.destinationName,
    curTel.heading,
    false,
    remaining.length > 0 ? remaining : undefined
  );
}

/**
 * Clears the active route, stops any running simulation, resets navigation state,
 * and immediately sends an empty/standby frame to a connected ESP32 HUD.
 */
export function clearRoute(): void {
  if (get(telemetry).isSimulating) {
    telemetryService.stopSimulation();
  }
  resetLookAhead();
  currentRoute.set(null);
  routeError.set(null);
  lastSentTbtState = null;
  lastBleTxLoc = null;
  breadcrumbs.set([]);

  const cfg = get(hudConfig);
  if (cfg.navigationMode === 'compass') {
    hudConfig.update((c) => ({ ...c, navigationMode: 'route' }));
  }

  if (get(bleService.metrics).status === 'connected') {
    const emptyVec = new Uint8Array(0);
    const emptyInter = new Uint8Array(0);
    const emptyTbt = new Uint8Array([0x00]); // Explicit TBT CLEARED byte per BlePacketProtocol.encodeTbtDeltaPacket
    if (shouldUseCombinedMode(get(hudConfig))) {
      const emptyFrame = BlePacketProtocol.encodeCombinedFrame(emptyVec, emptyInter, emptyTbt);
      bleService.sendCombinedFrame(emptyFrame, true).catch(() => {});
    } else {
      bleService.sendSeparatePackets(emptyVec, emptyInter, emptyTbt, true).catch(() => {});
    }
  }
}

/**
 * Set a direct target waypoint for Compass / Off-Road navigation without querying routing APIs.
 */
export function setCompassWaypoint(destination: LatLng, name = 'Target Waypoint') {
  const t = get(telemetry);
  const origin = t.currentLocation || { lat: -6.175392, lng: 106.827153 };
  const dist = GeoMath.calculateDistance(origin, destination);

  const route: RouteInfo = {
    origin,
    destination,
    originName: 'Current Position',
    destinationName: name,
    summary: 'Off-Road Compass Waypoint',
    source: 'osrm',
    points: [origin, destination],
    distanceMeters: Math.round(dist),
    durationSeconds: Math.round(dist / 10),
    steps: [
      {
        maneuver: 'STRAIGHT',
        instruction: `Compass Waypoint (${Math.round(dist)}m)`,
        distanceMeters: Math.round(dist),
        location: destination,
        streetName: name
      }
    ]
  };

  currentRoute.set(route);
  hudConfig.update((c) => ({ ...c, navigationMode: 'compass', dashboardMode: 'hud' }));
}

/**
 * Toggle user-controlled manual GPX ride track recording.
 */
export function toggleGpxRecording(forceState?: boolean): boolean {
  const next = forceState !== undefined ? forceState : !get(isRecordingGpx);
  isRecordingGpx.set(next);
  if (next && get(breadcrumbs).length === 0) {
    const cur = get(telemetry).currentLocation;
    if (cur) {
      breadcrumbs.set([cur]);
    }
  }
  return next;
}

/**
 * Load and display a raw GPX file XML text directly onto the 3D HUD.
 */
export function loadGpxRoute(gpxText: string, fileName = 'Imported Trail'): boolean {
  try {
    isLoadingRoute.set(true);
    routeError.set(null);

    const route = GpxParser.parse(gpxText, fileName);
    currentRoute.set(route);
    autoRerouteEngine.reset();
    hudConfig.update((c) => ({ ...c, navigationMode: 'route', dashboardMode: 'hud' }));

    offlineStorageService.saveRoute(route).catch((err) => {
      console.warn('[OfflineStorage] Auto-save GPX route failed:', err);
    });

    isLoadingRoute.set(false);
    return true;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    routeError.set(msg);
    isLoadingRoute.set(false);
    return false;
  }
}

/**
 * Reverses the active recorded trail breadcrumbs and starts a Backtrack route guiding the rider home.
 */
export function backtrackTrail(): boolean {
  const points = get(breadcrumbs);
  if (!points || points.length < 2) {
    routeError.set('Not enough breadcrumb points recorded to backtrack.');
    return false;
  }

  const reversed = [...points].reverse();
  const origin = reversed[0];
  const destination = reversed[reversed.length - 1];
  const densified = GeoMath.densifyPolyline(reversed, 7.5);

  let distMeters = 0;
  for (let i = 0; i < reversed.length - 1; i++) {
    distMeters += GeoMath.calculateDistance(reversed[i], reversed[i + 1]);
  }
  distMeters = Math.round(distMeters);

  const backtrackRoute: RouteInfo = {
    origin,
    destination,
    originName: 'Current Trail Point',
    destinationName: 'Trail Origin (Start Point)',
    summary: `Backtrack Trail (${(distMeters / 1000).toFixed(1)} km)`,
    source: 'custom',
    points: densified,
    distanceMeters: distMeters,
    durationSeconds: Math.round(distMeters / 7),
    steps: [
      {
        instruction: 'Follow Backtrack Trail in reverse',
        streetName: 'Recorded Trail Line',
        maneuver: 'DEPART',
        location: origin,
        distanceMeters: distMeters
      },
      {
        instruction: 'Arrive at Trail Origin',
        streetName: 'Trail Origin',
        maneuver: 'DESTINATION',
        location: destination,
        distanceMeters: 0
      }
    ]
  };

  currentRoute.set(backtrackRoute);
  hudConfig.update((c) => ({ ...c, navigationMode: 'route', dashboardMode: 'hud' }));
  return true;
}

/**
 * Export current recorded breadcrumbs or active route as standard GPX 1.1 XML string.
 */
export function exportCurrentGpx(trackName = 'Arahin Ride Track'): string {
  const trail = get(breadcrumbs);
  const route = get(currentRoute);
  const pointsToExport = trail.length >= 2 ? trail : route ? route.points : [];

  if (pointsToExport.length === 0) {
    throw new Error('No GPS track or active route points available to export.');
  }

  return GpxParser.serialize(pointsToExport, trackName);
}

/**
 * Triggers a browser file download of the GPX string.
 */
export function downloadGpxFile(gpxXml: string, fileName = 'Arahin_Track.gpx') {
  if (typeof window === 'undefined') return;
  const blob = new Blob([gpxXml], { type: 'application/gpx+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.gpx') ? fileName : `${fileName}.gpx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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
    let waypoints: LatLng[] | undefined = undefined;

    if (resolved.type === 'coordinates') {
      destinationLatLng = resolved.latLng;
      destNameHint = resolved.destinationName;
      const parsedWaypoints = resolved.waypoints ? [...resolved.waypoints] : [];

      if (resolved.originLatLng) {
        const distToSharedOrigin = GeoMath.calculateDistance(effectiveOrigin, resolved.originLatLng);
        if (distToSharedOrigin > NAVIGATION_CONFIG.SHARED_ORIGIN_TOLERANCE_METERS) {
          // Vehicle GPS is away from shared start point (> 100m)
          // Insert the shared start point as Stop 1 (Waypoint)
          parsedWaypoints.unshift(resolved.originLatLng);
        }
        // If distToSharedOrigin <= tolerance, vehicle is already at the start point -> start directly from live GPS
      }

      waypoints = parsedWaypoints.length > 0 ? parsedWaypoints : undefined;
    } else if (resolved.type === 'query') {
      destNameHint = resolved.query;
      destinationLatLng = await routesService.geocode(resolved.query);
      if (!destinationLatLng) {
        throw new Error(`Could not find coordinates for: "${resolved.query}"`);
      }
    } else if (resolved.type === 'placeId') {
      const provider = get(hudConfig).routingProvider || 'google';
      const travelMode = get(hudConfig).travelMode || 'TWO_WHEELER';
      const route = await routesService.getRoute(effectiveOrigin, resolved.placeId, undefined, undefined, heading, provider, travelMode);
      currentRoute.set(route);
      isLoadingRoute.set(false);
      return true;
    }

    if (!destinationLatLng) {
      throw new Error('Destination location could not be determined.');
    }

    return await loadRoute(effectiveOrigin, destinationLatLng, undefined, destNameHint, heading, false, waypoints);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    routeError.set(msg);
    isLoadingRoute.set(false);
    return false;
  }
}

// Automatic Off-Route Reroute Monitor:
// Continuously evaluates distance to route when driving or simulating in Route Mode
if (typeof window !== 'undefined') {
  spatialResult.subscribe((res) => {
    const config = get(hudConfig);
    if (config.navigationMode === 'compass') {
      return; // Never trigger auto-reroute in Off-Road Compass mode
    }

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
            // Filter remaining waypoints that have not yet been passed by vehicle
            let remainingWaypoints: LatLng[] | undefined = undefined;
            if (currentR.waypoints && currentR.waypoints.length > 0 && currentR.points.length > 0) {
              const vehiclePolyIdx = res.nearestNodeIndex;
              remainingWaypoints = currentR.waypoints.filter((wp) => {
                let minD = Infinity;
                let wpPolyIdx = 0;
                for (let i = 0; i < currentR.points.length; i++) {
                  const d = GeoMath.calculateDistance(wp, currentR.points[i]);
                  if (d < minD) {
                    minD = d;
                    wpPolyIdx = i;
                  }
                }
                return vehiclePolyIdx < wpPolyIdx - 2;
              });
              if (remainingWaypoints.length === 0) remainingWaypoints = undefined;
            }

            return await loadRoute(
              origin,
              dest,
              currentR?.originName,
              currentR?.destinationName,
              heading,
              true, // silent background reroute
              remainingWaypoints
            );
          }
        );
      }
    }
  });

  // Global Hardware Input Signal Dispatch Listener from Physical Display / Handlebar Controls
  bleService.setOnTouchGesture((signal, param1, param2) => {
    const updateFromHardware = (fn: (c: HudConfig) => HudConfig) => {
      suppressHardwareEcho = true;
      try {
        hudConfig.update(fn);
      } finally {
        suppressHardwareEcho = false;
      }
    };

    if (signal === 0x01) { // TOGGLE_TBT: Toggle TBT / Lane card
      updateFromHardware((c) => ({ ...c, showTurnByTurn: !(c.showTurnByTurn ?? true) }));
    } else if (signal === 0x02) { // RECENTER_GPS: Double Tap to toggle Look-Ahead mode
      toggleLookAheadMode();
    } else if (signal === 0x03) { // SWITCH_DASHBOARD: Advance Carousel (HUD -> Dash -> Options)
      updateFromHardware((c) => {
        let next: 'hud' | 'bike_computer' | 'options' = 'hud';
        if (c.dashboardMode === 'hud' || !c.dashboardMode) next = 'bike_computer';
        else if (c.dashboardMode === 'bike_computer') next = 'options';
        else if (c.dashboardMode === 'options') next = 'hud';
        return { ...c, dashboardMode: next };
      });
    } else if (signal === 0x04) { // PREV_SCREEN: Reverse Carousel (Options -> Dash -> HUD)
      updateFromHardware((c) => {
        let next: 'hud' | 'bike_computer' | 'options' = 'hud';
        if (c.dashboardMode === 'options') next = 'bike_computer';
        else if (c.dashboardMode === 'bike_computer') next = 'hud';
        else if (c.dashboardMode === 'hud' || !c.dashboardMode) next = 'options';
        return { ...c, dashboardMode: next };
      });
    } else if (signal === 0x05) { // LOOK_AHEAD_FORWARD: 1:1 Proportional Forward Scrub
      stepLookAhead(true, param1, param2);
    } else if (signal === 0x06) { // LOOK_AHEAD_BACK: 1:1 Proportional Pan Back
      stepLookAhead(false, param1, param2);
    } else if (signal === 0x08) { // CYCLE_THEME: Cycle 5 optical color themes
      const themes: ('white' | 'cyan' | 'amber' | 'emerald' | 'monochrome')[] = [
        'white', 'cyan', 'amber', 'emerald', 'monochrome'
      ];
      updateFromHardware((c) => {
        const currentIdx = themes.indexOf(c.colorTheme || 'white');
        const nextTheme = themes[(currentIdx + 1) % themes.length];
        return { ...c, colorTheme: nextTheme };
      });
    } else if (signal === 0x09) { // STEP_BRIGHTNESS: Step or set screen brightness
      if (param1 > 0 && param1 <= 100) {
        updateFromHardware((c) => ({ ...c, brightness: param1 }));
      } else {
        updateFromHardware((c) => {
          const current = c.brightness || 100;
          const next = current <= 25 ? 100 : (current <= 50 ? 25 : (current <= 75 ? 50 : 75));
          return { ...c, brightness: next };
        });
      }
    } else if (signal === 0x0D) { // DISCONNECT: Intentional hardware disconnect (no auto-reconnect)
      bleService.disconnect().catch(() => {});
    }
  });

  // Periodic Telemetry & Battery Synchronization to ESP32 HUD (every 1.5s when connected)
  setInterval(() => {
    const t = get(telemetry);
    const trip = get(tripStats);
    const bat = get(deviceBattery);
    const accu = get(activeAccuVoltage);
    const metrics = get(bleService.metrics);

    if (metrics.status === 'connected') {
      const spd = t.speed || 0;
      bleService.sendTelemetrySync({
        phoneBattery: bat.level,
        hudBattery: metrics.device?.batteryLevel ?? 100,
        speedKmh: spd,
        tripDistMeters: trip.totalDistanceMeters,
        elapsedSeconds: trip.elapsedTimeSeconds,
        accuVolts: accu ?? undefined,
        clockHour: new Date().getHours(),
        clockMinute: new Date().getMinutes()
      }).catch(() => {});
    }
  }, 1500);
}
