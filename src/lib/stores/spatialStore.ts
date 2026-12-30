import { writable, derived, get } from 'svelte/store';
import type { HudConfig, HudColorTheme, TelemetryData, RouteInfo, SpatialResult, LatLng, TbtGuidanceState, TripStats, RoadElevation } from '../engine/types';
import type { DecodedAktTile } from '../engine/KilasTileBaker';
import { latLngToTile } from '../engine/KilasTileBaker';
import { encodeAkrRoute } from '../engine/KilasRouteCodec';
import { kilasMapSyncService } from '../services/KilasMapSyncService';
import { pushPwaLog } from '../services/LabMetricsStore';
import { SpatialTransformationEngine, computeHudRiderYRatio } from '../engine/SpatialTransformationEngine';
import { TelemetryService } from '../services/TelemetryService';
import { RoutesService } from '../services/RoutesService';
import { UrlResolver } from '../engine/UrlResolver';
import { AutoRerouteEngine } from '../engine/AutoRerouteEngine';
import { wakeLockService } from '../services/WakeLockService';
import { guidanceEngine } from '../engine/NavigationGuidanceEngine';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';
import { BlePacketProtocol, KilasSignal } from '../engine/BlePacketProtocol';
import { GeoMath } from '../engine/GeoMath';
import { GpxParser } from '../engine/GpxParser';
import { offlineStorageService, type CachedRouteRecord } from '../services/OfflineStorageService';
import { recordGpsTick, recordSpatialCalc } from '../services/LabMetricsStore';

// Engine singletons
export const mathEngine = new SpatialTransformationEngine();
export const telemetryService = new TelemetryService();
export const routesService = new RoutesService();
export const urlResolver = new UrlResolver();
export const autoRerouteEngine = new AutoRerouteEngine();
export const isRerouting = writable<boolean>(false);
export const isRecordingGpx = writable<boolean>(false);

const AUTO_REROUTE_STORAGE_KEY = 'arahin_auto_reroute';
function loadInitialAutoReroute(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(AUTO_REROUTE_STORAGE_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // ignore storage errors
  }
  return false;
}

export const autoRerouteEnabled = writable<boolean>(loadInitialAutoReroute());
export const offRouteManualState = writable<{ active: boolean; distMeters: number }>({
  active: false,
  distMeters: 0
});
export { wakeLockService, guidanceEngine, NAVIGATION_CONFIG, BlePacketProtocol, GpxParser, offlineStorageService };

const defaultHudConfig: HudConfig = {
  shape: 'circle',
  width: 240,
  height: 240,
  diameter: 240,
  scaleFactor: 2.0,
  autoZoom: true,
  roadWidthMeters: 8.5, // 8.5 meters real physical road width (1.0x baseline)
  arrowSize: 14, // 14px default vehicle chevron size
  colorTheme: 'white', // 'white' | 'cyan' | 'amber' | 'emerald' | 'monochrome' | 'gta6_pink'
  brightness: 100, // 10..100%
  showGhostRoads: true,
  showTurnByTurn: true, // Show Google-style TBT & Lane Guidance inside HUD
  tbtHeightPercent: 22, // TBT Docked height proportion: 15..35% (default 22%)
  tbtFontSize: 10, // Road name text size in px: 8..14px (default 10px)
  tbtOpacity: 0.95, // TBT background opacity: 0.5..1.0 (default 0.95)
  routingProvider: 'google', // 'google' vs 'osrm'
  travelMode: 'TWO_WHEELER', // 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'
  bleRefreshHz: 20, // Default 20 Hz BLE TX refresh rate
  displayRotation: 0, // Default 0 deg display orientation
  bleDeadband: false, // Spatial Deadband Throttling: Suppress redundant radio ticks when stationary
  spatialTilt: true, // 2.5D Spatial Perspective: Tilted forward for depth perception & horizon vanishing look
  tiltAngle: 45, // Default 45° perspective pitch
  autoResetTripOnStart: false,
  mapEngineMode: 'flat_map'
};

function clampScaleFactor(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.min(4.5, Math.max(0.6, n)) : defaultHudConfig.scaleFactor;
}

// Load persistent HUD Configuration from localStorage if available
function loadSavedHudConfig(): HudConfig {
  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem('arahin_hud_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        const {
          bleMode: _legacyBleMode,
          bleCompression: _legacyBleCompression,
          mapRoadScale: _legacyMapRoadScale,
          ...rest
        } = parsed ?? {};
        const merged = {
          ...defaultHudConfig,
          ...rest
        };
        return {
          ...merged,
          showGhostRoads: true,
          scaleFactor: clampScaleFactor(merged.scaleFactor)
        };
      }
    } catch (err) {
      console.warn('Could not parse saved hud config from localStorage:', err);
    }
  }
  return defaultHudConfig;
}

export const hudConfig = writable<HudConfig>(loadSavedHudConfig());

const MAX_FLAT_MAP_TILES = 400;
export const flatMapTiles = writable<Map<string, DecodedAktTile>>(new Map());

export function mergeFlatMapTiles(tiles: DecodedAktTile[]): void {
  if (!tiles || tiles.length === 0) return;
  flatMapTiles.update((prev) => {
    const next = new Map(prev);
    for (const t of tiles) {
      const key = `${t.tx},${t.ty}`;
      next.set(key, t);
      while (next.size > MAX_FLAT_MAP_TILES) {
        const oldestKey = next.keys().next().value;
        if (oldestKey === undefined) break;
        next.delete(oldestKey);
      }
    }
    return next;
  });
}

export function clearFlatMapTiles(): void {
  flatMapTiles.set(new Map());
}

export function getEffectiveHudConfig(cfg: HudConfig): HudConfig {
  if (cfg.mapEngineMode === 'flat_map') {
    return { ...cfg, showGhostRoads: false };
  }
  return cfg;
}

export type AutoZoomBand = 'slow' | 'city' | 'fast' | 'highway';

const AUTO_ZOOM_BAND_MULTIPLIERS: Record<AutoZoomBand, number> = {
  slow: 1.20,
  city: 1.00,
  fast: 0.75,
  highway: 0.58
};

/**
 * Computes effective zoom scale (px/m) from base scale, speed, and next turn distance
 * using 5 km/h hysteresis bands and a turn-proximity boost within 120 m.
 */
export function computeAutoZoomScale(
  baseScale: number,
  speedKmh: number,
  nextTurnDistMeters: number | null,
  prevBand: AutoZoomBand = 'city'
): { scale: number; band: AutoZoomBand } {
  const spd = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  let band: AutoZoomBand = prevBand;

  // Step up with hysteresis
  if (band === 'slow' && spd >= 28) band = 'city';
  if (band === 'city' && spd >= 58) band = 'fast';
  if (band === 'fast' && spd >= 83) band = 'highway';

  // Step down with hysteresis
  if (band === 'highway' && spd <= 77) band = 'fast';
  if (band === 'fast' && spd <= 52) band = 'city';
  if (band === 'city' && spd <= 22) band = 'slow';

  let mult = AUTO_ZOOM_BAND_MULTIPLIERS[band];

  if (
    nextTurnDistMeters !== null &&
    Number.isFinite(nextTurnDistMeters) &&
    nextTurnDistMeters <= 120
  ) {
    const turnFactor = Math.max(0, Math.min(1, (120 - nextTurnDistMeters) / 90));
    mult = mult + (1.20 - mult) * turnFactor;
  }

  const safeBase = Number.isFinite(baseScale) && baseScale > 0 ? baseScale : 2.0;
  const raw = safeBase * mult;
  const rounded = Number((Math.round(raw * 20) / 20).toFixed(2));
  const scale = Math.min(4.5, Math.max(0.6, rounded));
  return { scale, band };
}

let currentAutoZoomBand: AutoZoomBand = 'city';
let lastAutoZoomEmittedScale: number | null = null;
let cachedNextTurnDistMeters: number | null = null;

/**
 * Returns the active scale factor (px/m) without mutating the user's base scaleFactor slider.
 * Applies output hysteresis (0.15 px/m) to prevent redundant BLE pose packets.
 */
export function getActiveScaleFactor(cfg: HudConfig): number {
  const baseScale = cfg.scaleFactor || 2.0;
  if (!cfg.autoZoom || (!get(isJourneyActive) && !get(telemetry).isSimulating)) {
    lastAutoZoomEmittedScale = null;
    currentAutoZoomBand = 'city';
    return baseScale;
  }

  const t = get(telemetry);
  const res = computeAutoZoomScale(
    baseScale,
    t.speed || 0,
    cachedNextTurnDistMeters,
    currentAutoZoomBand
  );
  currentAutoZoomBand = res.band;

  if (
    lastAutoZoomEmittedScale === null ||
    Math.abs(res.scale - lastAutoZoomEmittedScale) >= 0.15
  ) {
    lastAutoZoomEmittedScale = res.scale;
  }
  return lastAutoZoomEmittedScale;
}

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

export type RecoveryMode =
  | 'none'
  | 'to_start_road'
  | 'to_start_compass'
  | 'gpx_rejoin_road'
  | 'gpx_rejoin_compass'
  | 'off_route_compass';

export interface RecoveryState {
  mode: RecoveryMode;
  targetPoint: LatLng | null;
  targetLabel: string;
  distanceMeters: number;
  approachRoute: RouteInfo | null;
}

export const recoveryState = writable<RecoveryState>({
  mode: 'none',
  targetPoint: null,
  targetLabel: '',
  distanceMeters: 0,
  approachRoute: null
});

export function isCompassRecoveryActive(rec: { mode: RecoveryMode }): boolean {
  return (
    rec.mode === 'to_start_compass' ||
    rec.mode === 'gpx_rejoin_compass' ||
    rec.mode === 'off_route_compass'
  );
}

interface RecoveryRouteState {
  mode: RecoveryMode;
  approachRoute: RouteInfo | null;
}

let lastRecoveryRouteMode: RecoveryMode = 'none';
let lastRecoveryApproachRoute: RouteInfo | null = null;

// Decouples frequent distanceMeters/targetPoint updates from the spatial + BLE derived pipeline
const recoveryRouteState = derived<typeof recoveryState, RecoveryRouteState>(
  recoveryState,
  ($rec, set) => {
    if ($rec.mode !== lastRecoveryRouteMode || $rec.approachRoute !== lastRecoveryApproachRoute) {
      lastRecoveryRouteMode = $rec.mode;
      lastRecoveryApproachRoute = $rec.approachRoute;
      set({ mode: $rec.mode, approachRoute: $rec.approachRoute });
    }
  },
  { mode: 'none' as RecoveryMode, approachRoute: null as RouteInfo | null }
);

export function findNearestPointOnRoute(
  loc: LatLng,
  route: RouteInfo
): { point: LatLng; distanceMeters: number; index: number } {
  const points = route?.points;
  if (!points || points.length === 0) {
    const fallback = route?.origin ?? loc;
    return {
      point: fallback,
      distanceMeters: GeoMath.calculateDistance(loc, fallback),
      index: 0
    };
  }

  let minDistSq = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (!pt || isNaN(pt.lat) || isNaN(pt.lng)) continue;
    const dSq = GeoMath.calculateDistanceFastSq(loc, pt);
    if (dSq < minDistSq) {
      minDistSq = dSq;
      bestIdx = i;
    }
  }

  const bestPt = points[bestIdx] ?? route.origin;
  return {
    point: bestPt,
    distanceMeters: GeoMath.calculateDistance(loc, bestPt),
    index: bestIdx
  };
}

let activeTripTravelMode: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE' | null = null;

let lastHandoffCheckMs = 0;
let lastHandoffMode: RecoveryMode = 'none';
const HANDOFF_CHECK_INTERVAL_MS = 250;
const HANDOFF_ARRIVAL_SQ = 40 * 40;

function clearRecoveryState(): void {
  lastHandoffCheckMs = 0;
  lastHandoffMode = 'none';
  recoveryState.set({
    mode: 'none',
    targetPoint: null,
    targetLabel: '',
    distanceMeters: 0,
    approachRoute: null
  });
}

function setRecoveryState(next: RecoveryState): void {
  lastHandoffCheckMs = 0;
  recoveryState.set(next);
}

// Active Route
export const currentRoute = writable<RouteInfo | null>(null);
export const customOrigin = writable<{ location: LatLng; name: string } | null>(null);
export const activeFavoritePlan = writable<{ id: string; name: string } | null>(null);
export const isJourneyActive = writable<boolean>(false);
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
  const activeRoute = get(recoveryRouteState).approachRoute ?? get(currentRoute);
  if (!activeRoute || activeRoute.points.length < 2) {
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
    const activeRoute = get(recoveryRouteState).approachRoute ?? get(currentRoute);
    if (!activeRoute || activeRoute.points.length < 2) {
      return;
    }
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

          // Accumulate trip distance for Bike Computer only during active journey or simulation
          if (get(isJourneyActive) || t.isSimulating) {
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
    }
  });

  // Increment trip elapsed time timer every 1s when riding in an active journey or simulation
  setInterval(() => {
    const t = get(telemetry);
    if (!get(isJourneyActive) && !t.isSimulating) {
      if (get(tripStats).isMoving) {
        tripStats.update((st) => ({ ...st, isMoving: false }));
      }
      return;
    }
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

// Derived Spatial Result: Automatically recalculates when location, heading, route, HUD config, look-ahead, journey state, or recovery state changes
export const spatialResult = derived(
  [telemetry, currentRoute, hudConfig, lookAheadOffset, isJourneyActive, recoveryRouteState],
  ([$telemetry, $currentRoute, $hudConfig, $lookAheadOffset, $isJourneyActive, $recoveryRouteState]): SpatialResult => {
    const activeRoute = $recoveryRouteState.approachRoute ?? $currentRoute;
    if (
      (!$isJourneyActive && !$telemetry.isSimulating) ||
      !$telemetry.currentLocation ||
      !activeRoute ||
      activeRoute.points.length === 0
    ) {
      return {
        binaryData: new Uint8Array(0),
        visiblePointsCount: 0,
        totalRoutePoints: activeRoute ? activeRoute.points.length : 0,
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
      for (let i = 0; i < activeRoute.points.length; i++) {
        const d = GeoMath.calculateDistance($telemetry.currentLocation, activeRoute.points[i]);
        if (d < minD) {
          minD = d;
          nearestIdx = i;
        }
      }

      const lookAhead = GeoMath.findLookAheadPosition(activeRoute.points, nearestIdx, $lookAheadOffset);
      if (lookAhead) {
        effectiveLocation = lookAhead.location;
        effectiveHeading = lookAhead.bearing;
      }
    }

    const baseEffectiveCfg = getEffectiveHudConfig($hudConfig);
    const activeScale = getActiveScaleFactor($hudConfig);
    const effectiveCfg =
      activeScale !== baseEffectiveCfg.scaleFactor
        ? { ...baseEffectiveCfg, scaleFactor: activeScale }
        : baseEffectiveCfg;
    const result = mathEngine.transform(
      effectiveLocation,
      activeRoute.points,
      effectiveHeading,
      effectiveCfg,
      activeRoute.intersections,
      activeRoute.segmentElevations
    );
    recordSpatialCalc((typeof performance !== 'undefined' ? performance.now() : Date.now()) - calcStartMs);
    return result;
  }
);

import { backgroundKeepAliveService } from '../services/BackgroundKeepAliveService';

// Derived Turn-by-Turn & Lane Guidance State
export const activeTbtGuidance = derived(
  [telemetry, currentRoute, spatialResult, isJourneyActive, recoveryRouteState, isRerouting],
  ([$telemetry, $currentRoute, $spatialResult, $isJourneyActive, $recoveryRouteState, $isRerouting]): TbtGuidanceState => {
    const effectiveRoute = $recoveryRouteState.approachRoute ?? $currentRoute;
    const activeRoute = ($isJourneyActive || $telemetry.isSimulating) ? effectiveRoute : null;
    let guidance = guidanceEngine.calculateGuidance(
      $telemetry.currentLocation,
      activeRoute,
      $spatialResult.nearestNodeIndex
    );
    cachedNextTurnDistMeters =
      guidance && guidance.currentStep ? guidance.distanceToManeuverMeters : null;

    if ($isRerouting && !isCompassRecoveryActive($recoveryRouteState) && ($isJourneyActive || $telemetry.isSimulating)) {
      if (guidance.currentStep) {
        guidance = {
          ...guidance,
          currentStep: {
            ...guidance.currentStep,
            streetName: 'REROUTING...'
          }
        };
      } else if (activeRoute) {
        guidance = {
          ...guidance,
          currentStep: {
            instruction: 'Rerouting...',
            streetName: 'REROUTING...',
            maneuver: 'STRAIGHT',
            location: $telemetry.currentLocation || activeRoute.destination,
            distanceMeters: 0
          }
        };
      }
    }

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

// Derived Delta Compressed Turn-by-Turn Packet (transmits ONLY modified fields, locked compression + opcode)
export const bleTbtDelta = derived(
  [activeTbtGuidance, hudConfig, recoveryRouteState],
  ([$activeTbtGuidance, $hudConfig, $recoveryRouteState]): DeltaPacketResult => {
    if ($hudConfig.navigationMode === 'compass' || isCompassRecoveryActive($recoveryRouteState)) {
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
      true,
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
  [spatialResult, hudConfig, recoveryRouteState],
  ([$spatialResult, $hudConfig, $recoveryRouteState]): Uint8Array => {
    if ($hudConfig.navigationMode === 'compass' || isCompassRecoveryActive($recoveryRouteState)) {
      return new Uint8Array(0);
    }
    if ($hudConfig.showGhostRoads === false || !$spatialResult.ghostSegments || $spatialResult.ghostSegments.length === 0) {
      return new Uint8Array(0);
    }
    return BlePacketProtocol.encodeIntersectionsPacket($spatialResult.ghostSegments);
  }
);

// Derived Single Combined BLE Frame [LenB, LenC, SecB..., SecC...]
export const bleCombinedFrame = derived(
  [bleIntersectionPacket, bleTbtPacket],
  ([$bleIntersectionPacket, $bleTbtPacket]): Uint8Array => {
    return BlePacketProtocol.encodeCombinedFrame(
      $bleIntersectionPacket,
      $bleTbtPacket
    );
  }
);

import { bleService } from '../services/BleService';
export { bleService };

function buildHudViewPacket(cfg: HudConfig, headingDeg: number, includeDisplayRotation = true): Uint8Array {
  const effectiveCfg = getEffectiveHudConfig(cfg);
  const is3D = effectiveCfg.spatialTilt !== false;
  const tiltDeg = is3D ? Math.min(65, Math.max(0, Number(effectiveCfg.tiltAngle ?? 45))) : 0;
  const showTbt = effectiveCfg.showTurnByTurn !== false;
  const riderY240 = Math.round(240 * computeHudRiderYRatio(is3D, tiltDeg, showTbt, effectiveCfg.tbtHeightPercent));
  return BlePacketProtocol.encodeControlHudView({
    riderY240,
    arrowSizePx: effectiveCfg.arrowSize ?? 14,
    showTurnByTurn: effectiveCfg.showTurnByTurn !== false,
    showGhostRoads: effectiveCfg.showGhostRoads !== false,
    is3D,
    headingDeg,
    ...(includeDisplayRotation ? { displayRotation: effectiveCfg.displayRotation ?? 0 } : {}),
    tiltAngle: effectiveCfg.tiltAngle ?? 45,
    tbtHeightPercent: effectiveCfg.tbtHeightPercent ?? 22
  });
}

function buildModeStatePacket(cfg: HudConfig): Uint8Array {
  const loc = get(telemetry).currentLocation;
  const rec = get(recoveryState);
  if (isCompassRecoveryActive(rec) && rec.targetPoint && loc) {
    return BlePacketProtocol.encodeControlModeState({
      dashboardMode: cfg.dashboardMode,
      navigationMode: 'compass',
      destBearingDeg: GeoMath.calculateBearing(loc, rec.targetPoint),
      destDistMeters: GeoMath.calculateDistance(loc, rec.targetPoint),
      destName: rec.targetLabel
    });
  }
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
  // Board is source of truth on initial connect for brightness, colorTheme, displayRotation, and hardware geometry.
  const hasHardware = Boolean(get(bleService.metrics).device?.hardware);
  if (!hasHardware) {
    await bleService
      .sendControlCommand(
        BlePacketProtocol.encodeControlScreenGeometry(
          cfg.shape,
          cfg.width || 240,
          cfg.height || 240,
          cfg.diameter || 240
        )
      )
      .catch(() => {});
  }
  const roadWidthPx = Math.round((cfg.roadWidthMeters || 8.5) * (cfg.scaleFactor || 2.0));
  await bleService.sendControlCommand(BlePacketProtocol.encodeControlRoadWidth(roadWidthPx)).catch(() => {});
  await bleService.sendControlCommand(buildHudViewPacket(cfg, headingDeg, false)).catch(() => {});
  await bleService.sendControlCommand(buildModeStatePacket(cfg)).catch(() => {});
}

let suppressHardwareEcho = false;
let lastBleTxLoc: LatLng | null = null;
let lastBleTxHeading = 0;
let lastBleTxContextKey = '';

function shouldSkipForDeadband(cfg: HudConfig): boolean {
  if (!cfg.bleDeadband) return false;
  const t = get(telemetry);
  if (!t.currentLocation) return false;
  const route = get(currentRoute);
  const rec = get(recoveryState);
  const contextKey = `${route?.summary ?? ''}|${route?.points.length ?? 0}|${get(lookAheadOffset)}|${cfg.scaleFactor}|${cfg.showGhostRoads}|${cfg.showTurnByTurn}|${cfg.navigationMode}|${cfg.spatialTilt}|${cfg.tiltAngle}|${rec.mode}|${rec.approachRoute?.points.length ?? 0}`;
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

let lastSyncedRouteKey = '';
let nextAkrRouteId = 1;
let lastBreadcrumbSyncAt = 0;

function computeRouteSyncKey(prefix: string, pts: LatLng[], suffix = ''): string {
  const first = pts[0];
  const mid = pts[Math.floor(pts.length / 2)];
  const last = pts[pts.length - 1];
  return `${prefix}:${pts.length}:${first.lat.toFixed(5)},${first.lng.toFixed(5)}:${mid.lat.toFixed(5)},${mid.lng.toFixed(5)}:${last.lat.toFixed(5)},${last.lng.toFixed(5)}:${suffix}`;
}

function clearBoardAkrRouteIfSynced(): void {
  if (lastSyncedRouteKey !== '') {
    lastSyncedRouteKey = '';
    bleService.clearRoute().catch(() => {});
  }
}

export function syncActiveRouteToKilas(force = false): void {
  if (get(bleService.metrics).status !== 'connected') return;

  if (!get(isJourneyActive) && !get(telemetry).isSimulating) {
    clearBoardAkrRouteIfSynced();
    return;
  }

  const rec = get(recoveryRouteState);
  const cfg = get(hudConfig);

  if (isCompassRecoveryActive(rec)) {
    clearBoardAkrRouteIfSynced();
    return;
  }

  if (cfg.navigationMode === 'compass') {
    const recent = get(breadcrumbs).slice(-60);
    if (recent.length < 2) {
      clearBoardAkrRouteIfSynced();
      return;
    }
    const now = Date.now();
    if (!force && now - lastBreadcrumbSyncAt < 3000) return;

    const key = computeRouteSyncKey('bc', recent);
    if (!force && key === lastSyncedRouteKey) return;

    const encoded = encodeAkrRoute(recent, { maxPoints: 128, isBreadcrumb: true });
    if (encoded.bytes.length < 16) return;

    const routeId = (nextAkrRouteId++ & 0xffff) || 1;
    lastSyncedRouteKey = key;
    lastBreadcrumbSyncAt = now;
    bleService
      .putRoute(routeId, encoded.bytes)
      .then((ok) => {
        if (!ok && lastSyncedRouteKey === key) lastSyncedRouteKey = '';
      })
      .catch(() => {
        if (lastSyncedRouteKey === key) lastSyncedRouteKey = '';
      });
    return;
  }

  const effectiveRoute = rec.approachRoute ?? get(currentRoute);
  if (!effectiveRoute || effectiveRoute.points.length < 2) {
    clearBoardAkrRouteIfSynced();
    return;
  }

  const isApproachLeadIn = Boolean(rec.approachRoute);
  const segElevs = effectiveRoute.segmentElevations;
  let elevTag = '';
  if (segElevs && segElevs.length === effectiveRoute.points.length - 1) {
    let hash = 0;
    for (let i = 0; i < segElevs.length; i++) {
      if (segElevs[i] !== 1) {
        hash = ((hash * 31) ^ (i + 1) ^ (segElevs[i] << 4)) | 0;
      }
    }
    if (hash !== 0) elevTag = `:e${hash}`;
  }
  const wps = isApproachLeadIn ? undefined : effectiveRoute.waypoints;
  const wpTag = wps?.length ? `:w${wps.length}:${wps.map((w) => `${w.lat.toFixed(4)},${w.lng.toFixed(4)}`).join(';')}` : '';
  const key = computeRouteSyncKey(
    isApproachLeadIn ? 'approach' : 'route',
    effectiveRoute.points,
    `${effectiveRoute.summary ?? ''}${elevTag}${wpTag}`
  );
  if (!force && key === lastSyncedRouteKey) return;

  const encoded = encodeAkrRoute(effectiveRoute.points, {
    isApproachLeadIn,
    segmentElevations: segElevs,
    waypoints: wps
  });
  if (encoded.bytes.length < 16) return;

  const routeId = (nextAkrRouteId++ & 0xffff) || 1;
  lastSyncedRouteKey = key;
  bleService
    .putRoute(routeId, encoded.bytes)
    .then((ok) => {
      if (!ok && lastSyncedRouteKey === key) lastSyncedRouteKey = '';
    })
    .catch(() => {
      if (lastSyncedRouteKey === key) lastSyncedRouteKey = '';
    });
}

let lastPoseSentAt = 0;
let lastLatE7 = 0;
let lastLngE7 = 0;
let lastHeading = 0;
let lastScale100 = 0;
let lastFlags = -1;

function maybeSendMapPose(force = false): void {
  if (get(bleService.metrics).status !== 'connected') return;

  const t = get(telemetry);
  if (!t.currentLocation) return;

  const cfg = get(hudConfig);
  const route = get(currentRoute);
  const laOffset = get(lookAheadOffset);

  let lat = t.currentLocation.lat;
  let lng = t.currentLocation.lng;
  let heading = Number.isFinite(t.heading) ? t.heading : 0;

  if (laOffset > 0 && route && route.points.length >= 2) {
    const nearest = findNearestPointOnRoute(t.currentLocation, route);
    const lookAhead = GeoMath.findLookAheadPosition(route.points, nearest.index, laOffset);
    if (lookAhead) {
      lat = lookAhead.location.lat;
      lng = lookAhead.location.lng;
      heading = lookAhead.bearing;
    }
  }

  const flatMap = cfg.mapEngineMode === 'flat_map';
  const flags = flatMap ? 1 : 0;
  const scalePxPerMeter = getActiveScaleFactor(cfg);
  const scale100 = Math.round(scalePxPerMeter * 100);
  const latE7 = Math.round(lat * 1e7);
  const lngE7 = Math.round(lng * 1e7);
  const headingDiff = Math.abs((((heading - lastHeading) % 360) + 540) % 360 - 180);

  const minPoseIntervalMs = Math.max(33, Math.round(1000 / Math.max(1, Math.min(30, cfg.bleRefreshHz ?? 20))));
  const now = Date.now();
  if (!force) {
    if (
      now - lastPoseSentAt < minPoseIntervalMs ||
      (flags === lastFlags &&
        scale100 === lastScale100 &&
        Math.abs(latE7 - lastLatE7) < 100 &&
        Math.abs(lngE7 - lastLngE7) < 100 &&
        headingDiff < 1.5)
    ) {
      return;
    }
  }

  lastPoseSentAt = now;
  lastLatE7 = latE7;
  lastLngE7 = lngE7;
  lastHeading = heading;
  lastScale100 = scale100;
  lastFlags = flags;

  bleService
    .sendMapPose(lat, lng, heading, scalePxPerMeter, { flatMap })
    .catch(() => {});
}

// Auto-dispatch BLE combined frame packets to connected ESP32 HUD
if (typeof window !== 'undefined') {
  bleCombinedFrame.subscribe(($frame) => {
    if (!get(isJourneyActive) && !get(telemetry).isSimulating) return;
    const config = get(hudConfig);
    if ($frame && $frame.length > 2) {
      const hasTbt = $frame[1] > 0;
      if (!hasTbt && shouldSkipForDeadband(config)) return;
      bleService.sendCombinedFrame($frame).catch(() => {});
    }
  });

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
    const hw = get(bleService.metrics).device?.hardware;
    const caps = bleService.getBoardCapabilities(hw);

    const refreshHz = $cfg.bleRefreshHz ?? 20;
    if (refreshHz !== lastRefreshHz) {
      lastRefreshHz = refreshHz;
      bleService.setRefreshHz(refreshHz);
    }
    if ($cfg.colorTheme && $cfg.colorTheme !== lastTheme) {
      lastTheme = $cfg.colorTheme;
      if (!suppressHardwareEcho && caps.supportsColorTheme) {
        const cmd = BlePacketProtocol.encodeControlTheme($cfg.colorTheme);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    if ($cfg.brightness !== undefined && $cfg.brightness !== lastBrightness) {
      lastBrightness = $cfg.brightness;
      if (!suppressHardwareEcho && caps.supportsBrightness) {
        const cmd = BlePacketProtocol.encodeControlBrightness($cfg.brightness);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const roadWidthKey = `${$cfg.roadWidthMeters ?? 8.5}_${$cfg.scaleFactor ?? 2.0}`;
    if (roadWidthKey !== lastRoadWidthKey) {
      lastRoadWidthKey = roadWidthKey;
      if (!suppressHardwareEcho) {
        const px = Math.round(($cfg.roadWidthMeters || 8.5) * ($cfg.scaleFactor || 2.0));
        const cmd = BlePacketProtocol.encodeControlRoadWidth(px);
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const geoKey = `${$cfg.shape}_${$cfg.width}_${$cfg.height}_${$cfg.diameter}`;
    if (geoKey !== lastGeometryKey) {
      lastGeometryKey = geoKey;
      if (!suppressHardwareEcho && !hw) {
        const cmd = BlePacketProtocol.encodeControlScreenGeometry(
          $cfg.shape,
          $cfg.width || 240,
          $cfg.height || 240,
          $cfg.diameter || 240
        );
        bleService.sendControlCommand(cmd).catch(() => {});
      }
    }

    const effectiveCfg = getEffectiveHudConfig($cfg);
    const effectiveRotation = caps.supportsRotation ? (effectiveCfg.displayRotation ?? 0) : 0;
    const hudViewKey = `${effectiveCfg.spatialTilt !== false}_${effectiveCfg.tiltAngle ?? 45}_${effectiveCfg.arrowSize ?? 14}_${effectiveCfg.showTurnByTurn !== false}_${effectiveCfg.tbtHeightPercent ?? 22}_${effectiveCfg.showGhostRoads !== false}_${effectiveRotation}`;
    if (hudViewKey !== lastHudViewKey) {
      lastHudViewKey = hudViewKey;
      if (!suppressHardwareEcho) {
        const cmd = buildHudViewPacket($cfg, get(telemetry).heading || 0, caps.supportsRotation);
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
    if (cfg.navigationMode === 'compass' || isCompassRecoveryActive(get(recoveryState))) {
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
  let lastRecoveryMode: RecoveryMode = get(recoveryState).mode;

  recoveryState.subscribe(($rec) => {
    const modeChanged = $rec.mode !== lastRecoveryMode;
    if (modeChanged) {
      lastRecoveryMode = $rec.mode;
      lastSentModePacketKey = '';
      if (get(bleService.metrics).status === 'connected') {
        if (sendModeStatePacketIfChanged(get(hudConfig))) {
          lastModeSyncTime = Date.now();
        }
      }
    }
  });

  telemetry.subscribe(($t) => {
    if (get(bleService.metrics).status !== 'connected') return;

    const cfg = get(hudConfig);
    const isCompass = cfg.navigationMode === 'compass' || isCompassRecoveryActive(get(recoveryState));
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
          const latestCompass =
            latestCfg.navigationMode === 'compass' || isCompassRecoveryActive(get(recoveryState));
          if (!latestCompass) return;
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
    if (isNowConnected && $m.device?.hardware) {
      const hw = $m.device.hardware;
      const caps = bleService.getBoardCapabilities(hw);
      const forceMinimal = !caps.supportsMapStore;
      let forcedMinimalOnConnected = false;
      suppressHardwareEcho = true;
      try {
        hudConfig.update((cfg) => {
          const needsGeometry =
            cfg.shape !== hw.shape ||
            cfg.width !== hw.width ||
            cfg.height !== hw.height ||
            cfg.diameter !== hw.diameter;
          const needsMinimal = forceMinimal && (cfg.mapEngineMode ?? 'minimal') !== 'minimal';
          if (needsGeometry || needsMinimal) {
            if (needsMinimal && wasBleConnected) {
              forcedMinimalOnConnected = true;
            }
            return {
              ...cfg,
              shape: hw.shape,
              width: hw.width,
              height: hw.height,
              diameter: hw.diameter,
              ...(needsMinimal ? { mapEngineMode: 'minimal' as const } : {})
            };
          }
          return cfg;
        });
      } finally {
        suppressHardwareEcho = false;
      }
      if (forcedMinimalOnConnected) {
        bleService
          .sendControlCommand(buildHudViewPacket(get(hudConfig), get(telemetry).heading || 0, caps.supportsRotation))
          .catch(() => {});
        maybeSendMapPose(true);
      }
    }

    if (isNowConnected && !wasBleConnected) {
      lastSentTbtState = null;
      lastBleTxLoc = null;
      lastSentModePacketKey = '';
      lastSyncedRouteKey = '';
      const cfg = get(hudConfig);
      const initialHeading = get(telemetry).heading || 0;
      lastSentHeading = initialHeading;
      lastHeadingSendTime = Date.now();
      // Serialize settings first (ensuring riderY lands before initial nav frame)
      sendFullHudSettings(cfg, initialHeading).then(() => {
        maybeSendMapPose(true);
        if (!get(isJourneyActive) && !get(telemetry).isSimulating) {
          return;
        }
        syncActiveRouteToKilas(true);
        const tbtState = get(activeTbtGuidance);
        const inter = get(bleIntersectionPacket);
        const fullTbt = BlePacketProtocol.encodeTbtDeltaPacket(
          tbtState,
          null,
          true,
          true,
          true
        );
        lastSentTbtState = fullTbt.newState;
        const frame = BlePacketProtocol.encodeCombinedFrame(inter, fullTbt.packet);
        if (frame.length > 2) {
          bleService.sendCombinedFrame(frame).catch(() => {});
        }
      }).catch(() => {});
    } else if (!isNowConnected && wasBleConnected) {
      lastSyncedRouteKey = '';
    }
    wasBleConnected = isNowConnected;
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
 * Projects a reroute origin forward along the rider's current heading and speed
 * so reroutes avoid proposing immediate uncatchable turns or routing behind them.
 */
export function projectRerouteOrigin(
  origin: LatLng,
  heading: number | undefined,
  speedKmh: number | null | undefined,
  destination?: LatLng
): { origin: LatLng; heading?: number } {
  const hasHeading = heading !== undefined && Number.isFinite(heading);
  if (!hasHeading || speedKmh === null || speedKmh === undefined || !Number.isFinite(speedKmh) || speedKmh < 8) {
    return { origin, heading: undefined };
  }
  const speedMps = speedKmh / 3.6;
  let lookaheadMeters = speedKmh < 10 ? 0 : Math.min(120, Math.max(15, speedMps * 3.0));
  if (lookaheadMeters > 0 && destination) {
    const distToDest = GeoMath.calculateDistance(origin, destination);
    if (distToDest <= lookaheadMeters * 1.5) {
      lookaheadMeters = 0;
    }
  }
  const projected = lookaheadMeters > 0 ? GeoMath.offsetCoordinate(origin, lookaheadMeters, heading!) : origin;
  return { origin: projected, heading };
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
  waypoints?: LatLng[],
  travelModeOverride?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'
): Promise<boolean> {
  if (isSilentReroute) {
    isRerouting.set(true);
  } else {
    isLoadingRoute.set(true);
    routeError.set(null);
  }

  try {
    const provider = get(hudConfig).routingProvider || 'google';
    const travelMode = travelModeOverride ?? get(hudConfig).travelMode ?? 'TWO_WHEELER';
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

    if (!isSilentReroute && !get(telemetry).isSimulating) {
      isJourneyActive.set(false);
    }
    if (!isSilentReroute) {
      clearRecoveryState();
    }
    currentRoute.set(route);
    autoRerouteEngine.reset();

    if (isSilentReroute) {
      isRerouting.set(false);
      pushPwaLog('info', `[Reroute] Route updated (${route.points.length} pts, ${Math.round(route.distanceMeters)}m)`);
    } else {
      isLoadingRoute.set(false);
      pushPwaLog('info', `[Route] Loaded "${route.originName || 'Start'} → ${route.destinationName || 'Dest'}" (${route.points.length} pts)`);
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
      if (!isSilentReroute && !get(telemetry).isSimulating) {
        isJourneyActive.set(false);
      }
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
 * Set a custom route origin point (overriding live GPS start for new routes).
 */
export function setCustomOrigin(point: LatLng, name?: string): void {
  const label = name || `Start (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)})`;
  customOrigin.set({ location: point, name: label });
}

/**
 * Clear any custom route origin override.
 */
export function clearCustomOrigin(): void {
  customOrigin.set(null);
}

/**
 * Swap the active route's origin and destination, reversing any intermediate waypoints.
 */
export async function swapRouteOriginDestination(
  travelModeOverride?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'
): Promise<boolean> {
  const route = get(currentRoute);
  if (!route) {
    return false;
  }

  const revWaypoints = route.waypoints?.length ? [...route.waypoints].reverse() : undefined;
  return await loadRoute(
    route.destination,
    route.origin,
    route.destinationName,
    route.originName,
    undefined,
    false,
    revWaypoints,
    travelModeOverride
  );
}

/**
 * Reorder any point (origin, intermediate stops, or destination) in the active route.
 */
export async function reorderRoutePoints(
  fromIndex: number,
  toIndex: number,
  travelModeOverride?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'
): Promise<boolean> {
  const route = get(currentRoute);
  if (!route) {
    return false;
  }

  const list: Array<{ point: LatLng; name: string }> = [
    { point: route.origin, name: route.originName || 'Start' },
    ...(route.waypoints || []).map((w, i) => ({ point: w, name: `Stop ${i + 1}` })),
    { point: route.destination, name: route.destinationName || 'Destination' }
  ];

  if (
    fromIndex < 0 ||
    fromIndex >= list.length ||
    toIndex < 0 ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return false;
  }

  const [moved] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, moved);

  const nextOrigin = list[0];
  const nextDest = list[list.length - 1];
  const nextWaypoints = list.length > 2 ? list.slice(1, -1).map((x) => x.point) : undefined;

  return await loadRoute(
    nextOrigin.point,
    nextDest.point,
    nextOrigin.name,
    nextDest.name,
    undefined,
    false,
    nextWaypoints,
    travelModeOverride
  );
}

/**
 * Remove an intermediate waypoint by index and recalculate the route.
 */
export async function removeRouteStop(
  waypointIndex: number,
  travelModeOverride?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'
): Promise<boolean> {
  const cur = get(currentRoute);
  const curTel = get(telemetry);

  if (!cur || !cur.waypoints || waypointIndex < 0 || waypointIndex >= cur.waypoints.length) {
    return false;
  }

  const remaining = cur.waypoints.filter((_, i) => i !== waypointIndex);
  const origin = curTel.isTracking && curTel.currentLocation ? curTel.currentLocation : cur.origin;
  return await loadRoute(
    origin,
    cur.destination,
    cur.originName,
    cur.destinationName,
    curTel.heading,
    false,
    remaining.length > 0 ? remaining : undefined,
    travelModeOverride
  );
}

function sendClearRouteFrameToBle(): void {
  lastSyncedRouteKey = '';
  if (get(bleService.metrics).status !== 'connected') return;
  const emptyInter = new Uint8Array(0);
  const emptyTbt = new Uint8Array([0x00]); // Explicit TBT CLEARED byte per BlePacketProtocol.encodeTbtDeltaPacket
  const emptyFrame = BlePacketProtocol.encodeCombinedFrame(emptyInter, emptyTbt);
  bleService.sendCombinedFrame(emptyFrame, true).catch(() => {});
  bleService.clearRoute().catch(() => {});
}

/**
 * Transitions from Pre-Journey preview into Active Journey navigation,
 * starting GPS tracking if idle, evaluating lead-in to start, and flushing the initial BLE HUD frame.
 */
export function startJourney(travelModeOverride?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'): void {
  if (get(hudConfig).autoResetTripOnStart) {
    resetTripStats();
  }
  activeTripTravelMode = travelModeOverride ?? null;
  clearRecoveryState();
  lastSentTbtState = null;
  lastBleTxLoc = null;
  autoRerouteEngine.reset();
  isJourneyActive.set(true);
  pushPwaLog('info', `[Journey] Started (${travelModeOverride ?? get(hudConfig).travelMode ?? 'TWO_WHEELER'})`);

  const tel = get(telemetry);
  if (!tel.isTracking && !tel.isSimulating && typeof window !== 'undefined' && navigator.geolocation) {
    telemetryService.startTracking();
  }

  const route = get(currentRoute);
  const loc = get(telemetry).currentLocation;
  const cfg = get(hudConfig);

  if (route && loc && cfg.navigationMode !== 'compass') {
    const distToStart = GeoMath.calculateDistance(loc, route.origin);
    const nearest = findNearestPointOnRoute(loc, route);

    if (distToStart > 45 && nearest.distanceMeters > 45) {
      setRecoveryState({
        mode: 'to_start_compass',
        targetPoint: route.origin,
        targetLabel: 'TO START',
        distanceMeters: Math.round(distToStart),
        approachRoute: null
      });

      const provider = cfg.routingProvider || 'google';
      const travelMode = activeTripTravelMode ?? cfg.travelMode ?? 'TWO_WHEELER';
      const projected = projectRerouteOrigin(loc, tel.heading, tel.speed, route.origin);
      routesService
        .getRoute(
          projected.origin,
          route.origin,
          'My Location',
          route.originName || 'Start',
          projected.heading,
          provider,
          travelMode
        )
        .then((leadIn) => {
          const curRec = get(recoveryState);
          if (
            get(isJourneyActive) &&
            get(currentRoute) === route &&
            (curRec.mode === 'to_start_compass' || curRec.mode === 'to_start_road')
          ) {
            setRecoveryState({
              mode: 'to_start_road',
              targetPoint: route.origin,
              targetLabel: 'TO START',
              distanceMeters: Math.round(leadIn.distanceMeters),
              approachRoute: leadIn
            });
          }
        })
        .catch(() => {
          // Stay gracefully in to_start_compass (100% local GPS bearing to Start)
        });
    }
  }

  if (get(bleService.metrics).status === 'connected') {
    bleService.sendControlCommand(buildModeStatePacket(get(hudConfig))).catch(() => {});
    syncActiveRouteToKilas(true);
    maybeSendMapPose(true);
    const frame = get(bleCombinedFrame);
    if (frame && frame.length > 2) {
      bleService.sendCombinedFrame(frame, true).catch(() => {});
    }
  }
}

/**
 * Ends the active journey, optionally preserving the route preview on the map
 * while returning the ESP32 HUD to standby.
 */
export function stopJourney(keepPreview: boolean = true): void {
  activeTripTravelMode = null;
  clearRecoveryState();
  autoRerouteEngine.reset();
  offRouteManualState.set({ active: false, distMeters: 0 });
  isJourneyActive.set(false);
  pushPwaLog('info', `[Journey] Stopped (keepPreview=${keepPreview})`);
  if (!keepPreview) {
    clearRoute();
    return;
  }
  lastSentTbtState = null;
  lastBleTxLoc = null;
  sendClearRouteFrameToBle();
  maybeSendMapPose(true);
  pushPwaLog('info', '[Route] Cleared active route');
}

/**
 * Clears the active route, stops any running simulation, resets navigation state,
 * and immediately sends an empty/standby frame to a connected ESP32 HUD.
 */
export function clearRoute(): void {
  activeTripTravelMode = null;
  clearRecoveryState();
  autoRerouteEngine.reset();
  offRouteManualState.set({ active: false, distMeters: 0 });
  if (get(telemetry).isSimulating) {
    telemetryService.stopSimulation();
  }
  isJourneyActive.set(false);
  resetLookAhead();
  currentRoute.set(null);
  customOrigin.set(null);
  activeFavoritePlan.set(null);
  routeError.set(null);
  lastSentTbtState = null;
  lastBleTxLoc = null;
  breadcrumbs.set([]);

  const cfg = get(hudConfig);
  if (cfg.navigationMode === 'compass') {
    hudConfig.update((c) => ({ ...c, navigationMode: 'route' }));
  }

  sendClearRouteFrameToBle();
  maybeSendMapPose(true);
  pushPwaLog('info', '[Route] Cleared active route');
}

/**
 * Explicitly saves the currently active route to offline IndexedDB storage.
 */
export async function saveCurrentRoute(isFavorite: boolean = false): Promise<boolean> {
  const route = get(currentRoute);
  if (!route || !route.points || route.points.length === 0) {
    return false;
  }
  const saved = await offlineStorageService.saveRoute(route, isFavorite);
  return saved !== null;
}

/**
 * Loads a saved route plan into the active route planner state for navigation or modification.
 */
export function loadSavedRoutePlan(record: CachedRouteRecord): void {
  currentRoute.set({
    ...record,
    waypoints: record.waypoints ? [...record.waypoints] : undefined
  });
  customOrigin.set(record.customOrigin ? { ...record.customOrigin } : null);
  if (record.travelMode) {
    activeTripTravelMode = record.travelMode;
  }
  activeFavoritePlan.set(record.isFavorite ? { id: record.id, name: record.name } : null);
  autoRerouteEngine.reset();

  const tel = get(telemetry);
  if (!tel.isTracking && !tel.currentLocation && record.points && record.points.length > 0) {
    telemetryService.setLocation(record.points[0]);
  }
}

/**
 * Saves or updates the active route plan as a named favorite in offline storage.
 */
export async function saveFavoriteRoutePlan(
  name: string,
  mode: 'create' | 'update' = 'create'
): Promise<CachedRouteRecord | null> {
  const route = get(currentRoute);
  if (!route) return null;

  const originOverride = get(customOrigin);
  const activeFav = get(activeFavoritePlan);
  const modeVal = activeTripTravelMode || get(hudConfig).travelMode || 'TWO_WHEELER';

  const saved = await offlineStorageService.saveFavoritePlan(route, {
    name,
    existingId: mode === 'update' ? activeFav?.id : undefined,
    waypoints: route.waypoints,
    customOrigin: originOverride,
    travelMode: modeVal
  });

  if (saved) {
    activeFavoritePlan.set({ id: saved.id, name: saved.name });
  }
  return saved;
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
 * Export the currently loaded route polyline as a downloadable GPX 1.1 file.
 */
export function exportActiveRouteGpx(): boolean {
  const route = get(currentRoute);
  if (!route || !route.points || route.points.length === 0) {
    return false;
  }
  const trackName = route.destinationName || route.summary || 'Arahin Route';
  const gpxXml = GpxParser.serialize(route.points, trackName);
  const safeFileName =
    trackName
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'Arahin_Route';
  downloadGpxFile(gpxXml, `${safeFileName}.gpx`);
  return true;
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
    const customStart = get(customOrigin);
    const currentT = get(telemetry);
    const heading = currentT.heading;

    const resolved = await urlResolver.resolve(urlOrText);
    if (!resolved) {
      routeError.set('Could not parse destination from URL or input.');
      isLoadingRoute.set(false);
      return false;
    }

    const hasExplicitUrlOrigin = resolved.type === 'coordinates' && !!resolved.originLatLng;
    let originNameHint: string | undefined = undefined;
    let effectiveOrigin: LatLng;
    if (customStart && !hasExplicitUrlOrigin) {
      effectiveOrigin = customStart.location;
      originNameHint = customStart.name;
    } else {
      // Acquire real GPS position for origin if not explicitly provided
      effectiveOrigin = fallbackOrigin || (await getDeviceGpsLocation());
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
      const route = await routesService.getRoute(
        effectiveOrigin,
        resolved.placeId,
        originNameHint,
        undefined,
        heading,
        provider,
        travelMode
      );
      if (!get(telemetry).isSimulating) {
        isJourneyActive.set(false);
      }
      currentRoute.set(route);
      isLoadingRoute.set(false);
      return true;
    }

    if (!destinationLatLng) {
      throw new Error('Destination location could not be determined.');
    }

    return await loadRoute(
      effectiveOrigin,
      destinationLatLng,
      originNameHint,
      destNameHint,
      heading,
      false,
      waypoints
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    routeError.set(msg);
    isLoadingRoute.set(false);
    return false;
  }
}

// Auto-Handoff Monitor: updates live distance/target during recovery and hands off back to main route on arrival
telemetry.subscribe(($t) => {
  const rec = get(recoveryState);
  if (rec.mode === 'none') return;

  if (!get(isJourneyActive) && !$t.isSimulating) return;
  const loc = $t.currentLocation;
  const route = get(currentRoute);
  if (!loc || !route || route.points.length === 0) return;

  const isToStart = rec.mode === 'to_start_road' || rec.mode === 'to_start_compass';
  if (isToStart) {
    if (GeoMath.calculateDistanceFastSq(loc, route.origin) <= HANDOFF_ARRIVAL_SQ) {
      clearRecoveryState();
      autoRerouteEngine.reset();
      return;
    }
  } else if (rec.targetPoint) {
    if (GeoMath.calculateDistanceFastSq(loc, rec.targetPoint) <= HANDOFF_ARRIVAL_SQ) {
      clearRecoveryState();
      autoRerouteEngine.reset();
      return;
    }
  }

  const now = Date.now();
  if (rec.mode === lastHandoffMode && now - lastHandoffCheckMs < HANDOFF_CHECK_INTERVAL_MS) {
    return;
  }
  lastHandoffCheckMs = now;
  lastHandoffMode = rec.mode;

  const nearest = findNearestPointOnRoute(loc, route);

  if (isToStart) {
    if (nearest.distanceMeters <= 35) {
      clearRecoveryState();
      autoRerouteEngine.reset();
    } else {
      const distToStart = GeoMath.calculateDistance(loc, route.origin);
      const nextDist = Math.round(distToStart);
      if (rec.distanceMeters !== nextDist) {
        recoveryState.update((r) => ({ ...r, distanceMeters: nextDist }));
      }
    }
    return;
  }

  if (
    rec.mode === 'gpx_rejoin_road' ||
    rec.mode === 'gpx_rejoin_compass' ||
    rec.mode === 'off_route_compass'
  ) {
    if (nearest.distanceMeters <= 40) {
      clearRecoveryState();
      autoRerouteEngine.reset();
    } else {
      const nextDist = Math.round(nearest.distanceMeters);
      if (
        rec.distanceMeters !== nextDist ||
        rec.targetPoint?.lat !== nearest.point.lat ||
        rec.targetPoint?.lng !== nearest.point.lng
      ) {
        recoveryState.update((r) => ({
          ...r,
          targetPoint: nearest.point,
          distanceMeters: nextDist
        }));
      }
    }
  }
});

async function executeRerouteForRoute(
  origin: LatLng,
  currentR: RouteInfo,
  heading: number | undefined,
  speed: number | undefined,
  nearestNodeIndex: number = -1
): Promise<boolean> {
  const config = get(hudConfig);
  if (currentR.source === 'custom') {
    const provider = config.routingProvider || 'google';
    const travelMode = activeTripTravelMode ?? config.travelMode ?? 'TWO_WHEELER';
    if (get(currentRoute) !== currentR) return false;
    const projected = projectRerouteOrigin(origin, heading, speed);
    const targetNearest = findNearestPointOnRoute(projected.origin, currentR);
    isRerouting.set(true);
    try {
      const rejoinRoute = await routesService.getRoute(
        projected.origin,
        targetNearest.point,
        'My Location',
        'Rejoin Trail',
        projected.heading,
        provider,
        travelMode
      );
      if (
        (!get(isJourneyActive) && !get(telemetry).isSimulating) ||
        get(currentRoute) !== currentR
      ) {
        return false;
      }
      const latestLoc = get(telemetry).currentLocation || origin;
      const latestNearest = findNearestPointOnRoute(latestLoc, currentR);
      if (latestNearest.distanceMeters <= 40) {
        clearRecoveryState();
        return true;
      }
      setRecoveryState({
        mode: 'gpx_rejoin_road',
        targetPoint: targetNearest.point,
        targetLabel: 'REJOIN TRAIL',
        distanceMeters: Math.round(rejoinRoute.distanceMeters),
        approachRoute: rejoinRoute
      });
      return true;
    } catch {
      if (
        (!get(isJourneyActive) && !get(telemetry).isSimulating) ||
        get(currentRoute) !== currentR
      ) {
        return false;
      }
      const latestLoc = get(telemetry).currentLocation || origin;
      const latestNearest = findNearestPointOnRoute(latestLoc, currentR);
      if (latestNearest.distanceMeters <= 40) {
        clearRecoveryState();
        return true;
      }
      setRecoveryState({
        mode: 'gpx_rejoin_compass',
        targetPoint: latestNearest.point,
        targetLabel: 'REJOIN TRAIL',
        distanceMeters: Math.round(latestNearest.distanceMeters),
        approachRoute: null
      });
      return false;
    } finally {
      isRerouting.set(false);
    }
  }

  const dest = currentR.destination;
  const projected = projectRerouteOrigin(origin, heading, speed, dest);
  let remainingWaypoints: LatLng[] | undefined = undefined;
  if (currentR.waypoints && currentR.waypoints.length > 0 && currentR.points.length > 0) {
    const vehiclePolyIdx =
      projected.origin !== origin
        ? findNearestPointOnRoute(projected.origin, currentR).index
        : nearestNodeIndex >= 0
          ? nearestNodeIndex
          : findNearestPointOnRoute(origin, currentR).index;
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

  const ok = await loadRoute(
    projected.origin,
    dest,
    currentR?.originName,
    currentR?.destinationName,
    projected.heading,
    true, // silent background reroute
    remainingWaypoints,
    activeTripTravelMode ?? undefined
  );
  if (ok) {
    clearRecoveryState();
    return true;
  }
  if (
    (!get(isJourneyActive) && !get(telemetry).isSimulating) ||
    get(currentRoute) !== currentR
  ) {
    return false;
  }
  const latestLoc = get(telemetry).currentLocation || origin;
  const latestNearest = findNearestPointOnRoute(latestLoc, currentR);
  if (latestNearest.distanceMeters <= 40) {
    clearRecoveryState();
    return true;
  }
  setRecoveryState({
    mode: 'off_route_compass',
    targetPoint: latestNearest.point,
    targetLabel: 'OFF ROUTE',
    distanceMeters: Math.round(latestNearest.distanceMeters),
    approachRoute: null
  });
  return false;
}

export function triggerManualReroute(): void {
  offRouteManualState.set({ active: false, distMeters: 0 });
  const currentT = get(telemetry);
  const currentR = get(currentRoute);
  if (!currentT.currentLocation || !currentR || currentR.points.length === 0) return;
  const res = get(spatialResult);
  pushPwaLog('info', `[Reroute] Manual reroute triggered (${Math.round(res?.crossTrackDistanceMeters ?? 0)}m off-route)`);
  autoRerouteEngine.reset();
  void executeRerouteForRoute(
    currentT.currentLocation,
    currentR,
    currentT.heading,
    currentT.speed ?? undefined,
    res?.nearestNodeIndex ?? -1
  );
}

// Automatic Off-Route Reroute Monitor:
// Continuously evaluates distance to route when driving or simulating in Route Mode
spatialResult.subscribe((res) => {
  const config = get(hudConfig);
  if ((!get(isJourneyActive) && !get(telemetry).isSimulating) || config.navigationMode === 'compass') {
    if (get(offRouteManualState).active) {
      offRouteManualState.set({ active: false, distMeters: 0 });
    }
    return;
  }

  const rec = get(recoveryState);
  if (rec.mode === 'to_start_road' || rec.mode === 'to_start_compass') {
    return; // Let to_start handoff handle reaching the route start
  }

  if (res) {
    const currentT = get(telemetry);
    const currentR = get(currentRoute);

    let effectiveThreshold: number = NAVIGATION_CONFIG.OFF_ROUTE_THRESHOLD_METERS;
    if (
      res.routeBearingDeg !== undefined &&
      Number.isFinite(res.routeBearingDeg) &&
      Number.isFinite(currentT.heading) &&
      (currentT.speed ?? 0) >= NAVIGATION_CONFIG.OFF_ROUTE_FORK_MIN_SPEED_KMH
    ) {
      let angleDiff = Math.abs(currentT.heading - res.routeBearingDeg) % 360;
      if (angleDiff > 180) angleDiff = 360 - angleDiff;
      if (angleDiff >= NAVIGATION_CONFIG.OFF_ROUTE_HEADING_DIVERGENCE_DEG) {
        effectiveThreshold = NAVIGATION_CONFIG.OFF_ROUTE_FORK_THRESHOLD_METERS;
      }
    }

    const isEffectivelyOffRoute = res.isOffRoute || res.crossTrackDistanceMeters > effectiveThreshold;

    if (isEffectivelyOffRoute) {
      if (currentT.currentLocation && currentR && currentR.points.length > 0) {
        if (!get(autoRerouteEnabled)) {
          const nextDist = Math.round(res.crossTrackDistanceMeters);
          const prev = get(offRouteManualState);
          if (!prev.active) {
            pushPwaLog('info', `[Nav] Off-route (${nextDist}m) — waiting for manual reroute`);
          }
          if (!prev.active || prev.distMeters !== nextDist) {
            offRouteManualState.set({ active: true, distMeters: nextDist });
          }
          return;
        }

        if (get(offRouteManualState).active) {
          offRouteManualState.set({ active: false, distMeters: 0 });
        }

        autoRerouteEngine.process(
          currentT.currentLocation,
          currentT.heading,
          currentR,
          res.crossTrackDistanceMeters,
          (origin, _dest, heading) => {
            pushPwaLog('info', `[Reroute] Auto-reroute triggered (${Math.round(res.crossTrackDistanceMeters)}m off-route)`);
            return executeRerouteForRoute(origin, currentR, heading, currentT.speed ?? undefined, res.nearestNodeIndex);
          },
          { routeBearingDeg: res.routeBearingDeg, speedKmh: currentT.speed ?? 0 }
        );
      }
    } else if (res.crossTrackDistanceMeters <= 30 && get(offRouteManualState).active) {
      offRouteManualState.set({ active: false, distMeters: 0 });
      pushPwaLog('info', '[Nav] Back on-route');
    }
  }
});

// Automatic Off-Route Reroute Monitor & Hardware Event Listeners
if (typeof window !== 'undefined') {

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
    } else if (signal === 0x08) { // CYCLE_THEME: Sync exact board theme (param1=1..6) or cycle 6 optical themes
      const themes: HudColorTheme[] = [
        'white', 'cyan', 'amber', 'emerald', 'monochrome', 'gta6_pink'
      ];
      updateFromHardware((c) => {
        if (param1 >= 1 && param1 <= themes.length) {
          return { ...c, colorTheme: themes[param1 - 1] };
        }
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
    } else if (signal === KilasSignal.TOGGLE_REC) { // TOGGLE_REC (0x0A): Toggle manual GPX ride recording
      toggleGpxRecording();
    } else if (signal === 0x0D) { // DISCONNECT: Intentional hardware disconnect (no auto-reconnect)
      bleService.disconnect().catch(() => {});
    } else if (signal === KilasSignal.SET_ZOOM) { // SET_ZOOM (0x0E): Board->PWA zoom sync (param1 = scale_px_per_100m)
      if (param1 >= 50 && param1 <= 1000) {
        const nextScale = Math.round(param1) / 100;
        updateFromHardware((c) => ({ ...c, scaleFactor: nextScale, autoZoom: false }));
      }
    } else if (signal === KilasSignal.REROUTE_REQ) { // REROUTE_REQ (0x10): Board->PWA request immediate reroute
      triggerManualReroute();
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

  // Live BLE 0xFF 0x08 Map Pose streaming, .akr Route Sync & Automatic Flat Map 0.005° Standby / Route-Corridor Sync
  function maybeTriggerAutoMapSync(): void {
    const cfg = get(hudConfig);
    if (cfg.mapEngineMode !== 'flat_map') return;

    const t = get(telemetry);
    const route = get(currentRoute);
    const ble = get(bleService.metrics);
    const storeState = get(bleService.mapStoreState);
    const uploadToKilas = ble.status === 'connected' && storeState.ready;

    if (route && route.points.length >= 2) {
      kilasMapSyncService.syncRouteCorridor(route.points, uploadToKilas).catch(() => {});
    } else if (t.currentLocation) {
      kilasMapSyncService.syncStandbyPosition(t.currentLocation, uploadToKilas).catch(() => {});
    }
  }

  let lastPoseCfgKey = '';
  let lastRouteSyncNavMode = '';
  let autoSyncHudInit = false;
  let wasFlatMapMode = false;

  hudConfig.subscribe(($cfg) => {
    const poseCfgKey = `${$cfg.mapEngineMode || 'minimal'}_${$cfg.scaleFactor ?? 2.0}_${Boolean($cfg.autoZoom)}`;
    if (poseCfgKey !== lastPoseCfgKey) {
      const hadPrev = lastPoseCfgKey !== '';
      lastPoseCfgKey = poseCfgKey;
      if (hadPrev) {
        maybeSendMapPose(true);
      }
    }

    const navMode = $cfg.navigationMode || 'route';
    if (navMode !== lastRouteSyncNavMode) {
      const hadPrevNav = lastRouteSyncNavMode !== '';
      lastRouteSyncNavMode = navMode;
      if (hadPrevNav) {
        syncActiveRouteToKilas();
        if (navMode === 'route') {
          maybeSendMapPose(true);
          maybeTriggerAutoMapSync();
        }
      }
    }

    const isFlatMap = $cfg.mapEngineMode === 'flat_map';
    if (!autoSyncHudInit) {
      autoSyncHudInit = true;
      wasFlatMapMode = isFlatMap;
      if (isFlatMap) {
        queueMicrotask(() => maybeTriggerAutoMapSync());
      }
    } else {
      if (isFlatMap && !wasFlatMapMode) {
        maybeTriggerAutoMapSync();
      }
      wasFlatMapMode = isFlatMap;
    }
  });

  let autoSyncRouteInit = false;
  currentRoute.subscribe(() => {
    if (!autoSyncRouteInit) {
      autoSyncRouteInit = true;
      return;
    }
    syncActiveRouteToKilas();
    maybeTriggerAutoMapSync();
  });

  recoveryRouteState.subscribe(() => {
    syncActiveRouteToKilas();
  });

  isJourneyActive.subscribe(() => {
    syncActiveRouteToKilas();
  });

  breadcrumbs.subscribe(() => {
    if (get(hudConfig).navigationMode === 'compass') {
      syncActiveRouteToKilas();
    }
  });

  let wasLookAheadActive = false;
  lookAheadOffset.subscribe(($la) => {
    if ($la > 0 || wasLookAheadActive) {
      wasLookAheadActive = $la > 0;
      maybeSendMapPose(false);
    }
  });

  let lastSyncCellKey: string | null = null;
  let wasSimulatingForRouteSync = false;
  telemetry.subscribe(($t) => {
    if ($t.isSimulating !== wasSimulatingForRouteSync) {
      wasSimulatingForRouteSync = $t.isSimulating;
      syncActiveRouteToKilas();
    }
    maybeSendMapPose(false);
    if ($t.currentLocation) {
      const cell = latLngToTile($t.currentLocation.lat, $t.currentLocation.lng);
      const cellKey = `${cell.tx},${cell.ty}`;
      if (cellKey !== lastSyncCellKey) {
        lastSyncCellKey = cellKey;
        maybeTriggerAutoMapSync();
      }
    }
  });

  let wasMapStoreReady = false;
  bleService.mapStoreState.subscribe(($storeState) => {
    if ($storeState.ready && !wasMapStoreReady) {
      kilasMapSyncService.resetSyncMemory();
      maybeTriggerAutoMapSync();
    }
    wasMapStoreReady = $storeState.ready;
  });

  let initialAutoRerouteSyncSkipped = false;
  autoRerouteEnabled.subscribe((enabled) => {
    try {
      window.localStorage.setItem(AUTO_REROUTE_STORAGE_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    if (!initialAutoRerouteSyncSkipped) {
      initialAutoRerouteSyncSkipped = true;
      return;
    }
    if (get(bleService.metrics).status === 'connected') {
      bleService.sendAutoReroute(enabled).catch(() => {});
    }
  });

  let wasPoseBleConnected = false;
  bleService.metrics.subscribe(($m) => {
    const isNowConnected = $m.status === 'connected';
    if (isNowConnected && !wasPoseBleConnected) {
      pushPwaLog('info', `[BLE] Connected (${$m.device?.name || 'Kilas'})`);
      maybeSendMapPose(true);
      bleService.sendAutoReroute(get(autoRerouteEnabled)).catch(() => {});
    } else if (!isNowConnected && wasPoseBleConnected) {
      pushPwaLog('info', '[BLE] Disconnected');
      kilasMapSyncService.resetSyncMemory();
    }
    wasPoseBleConnected = isNowConnected;
  });
}

function isSameRoutePoints(a: LatLng[], b: LatLng[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length || a.length < 2) return false;
  const last = a.length - 1;
  return (
    Math.abs(a[0].lat - b[0].lat) < 1e-6 &&
    Math.abs(a[0].lng - b[0].lng) < 1e-6 &&
    Math.abs(a[last].lat - b[last].lat) < 1e-6 &&
    Math.abs(a[last].lng - b[last].lng) < 1e-6
  );
}

function hasSameElevations(a: RoadElevation[] | undefined, b: RoadElevation[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

kilasMapSyncService.setRouteElevationHandler((pts, elevs) => {
  const cur = get(currentRoute);
  if (!cur || !isSameRoutePoints(cur.points, pts)) return;
  if (elevs.length !== cur.points.length - 1) return;
  if (hasSameElevations(cur.segmentElevations, elevs)) return;

  const prevKey = lastSyncedRouteKey;
  currentRoute.set({ ...cur, segmentElevations: elevs });
  if (lastSyncedRouteKey === prevKey) {
    syncActiveRouteToKilas(true);
  }
});
