<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { get } from 'svelte/store';
  import {
    spatialResult,
    hudConfig,
    telemetry,
    currentRoute,
    activeTbtGuidance,
    lookAheadOffset,
    isLookAheadMode,
    stepLookAhead,
    resetLookAhead,
    toggleLookAheadMode,
    tripStats,
    resetTripStats,
    deviceBattery,
    activeAccuVoltage,
    breadcrumbs,
    recoveryState,
    isCompassRecoveryActive,
    flatMapTiles,
    getEffectiveHudConfig,
    getActiveScaleFactor,
    isJourneyActive
  } from '../stores/spatialStore';
  import { latLngToTile, tileBounds, tileKey, type DecodedAktTile } from '../engine/KilasTileBaker';
  import { NAVIGATION_CONFIG } from '../config/navigationConfig';
  import {
    HUD_COLOR_PALETTES,
    ROAD_ELEV_BRIDGE,
    ROAD_ELEV_GROUND,
    ROAD_ELEV_TUNNEL,
    ROAD_ELEV_UPPER,
    type HudColorTheme,
    type ManeuverType,
    type RoadElevation,
    type RouteStep
  } from '../engine/types';
  import { GeoMath } from '../engine/GeoMath';
  import { computeHudRiderYRatio } from '../engine/SpatialTransformationEngine';
  import { t } from '../stores/localeStore';
  import { recordCanvasDraw } from '../services/LabMetricsStore';
  import { bleService } from '../services/BleService';
  import ManeuverGlyph from './ManeuverGlyph.svelte';

  const HUD_FONT = "'Barlow Condensed', 'Roboto Condensed', sans-serif";

  export let isDummyPreview: boolean = false;
  export let compact: boolean = false;
  export let maxSize: number = 280;
  export let paused: boolean = false;

  // Reusable flat segment coordinate buckets for 3D .akt basemap batching (zero per-frame alloc)
  const akt3DBuckets: number[][] = [];
  const akt3DActiveKeys: number[] = [];

  interface DemoBasemapPoly {
    points: Array<{ xm: number; ym: number }>;
    elev?: RoadElevation;
  }

  const DEMO_BASEMAP_TIER2: DemoBasemapPoly[] = [
    { points: [{ xm: -18, ym: -10 }, { xm: -18, ym: 22 }] },
    { points: [{ xm: 14, ym: -10 }, { xm: 14, ym: 58 }] },
    { points: [{ xm: 46, ym: -10 }, { xm: 46, ym: 58 }] },
    { points: [{ xm: -54, ym: 22 }, { xm: -54, ym: 76 }] },
    { points: [{ xm: -35, ym: 6 }, { xm: 46, ym: 6 }] },
    { points: [{ xm: -54, ym: 31 }, { xm: 46, ym: 31 }] },
    { points: [{ xm: -35, ym: 49 }, { xm: 28, ym: 49 }] },
    { points: [{ xm: -35, ym: -26 }, { xm: 46, ym: -26 }] }
  ];

  const DEMO_BASEMAP_TIER1: DemoBasemapPoly[] = [
    { points: [{ xm: -35, ym: -75 }, { xm: -35, ym: 95 }] },
    { points: [{ xm: 28, ym: -75 }, { xm: 28, ym: 95 }] },
    { points: [{ xm: -90, ym: -10 }, { xm: 90, ym: -10 }] },
    { points: [{ xm: -90, ym: 40 }, { xm: 90, ym: 40 }] },
    { points: [{ xm: -90, ym: 76 }, { xm: 90, ym: 76 }] }
  ];

  const DEMO_BASEMAP_TIER0: DemoBasemapPoly[] = [
    {
      points: [
        { xm: 0, ym: -65 },
        { xm: 0, ym: -25 },
        { xm: 0, ym: -12 },
        { xm: 0, ym: 0 },
        { xm: -0.5, ym: 8 },
        { xm: -2.0, ym: 18 },
        { xm: -5.5, ym: 28 },
        { xm: -11.0, ym: 40 },
        { xm: -19.0, ym: 54 },
        { xm: -30.0, ym: 68 },
        { xm: -44.0, ym: 82 },
        { xm: -60.0, ym: 96 },
        { xm: -76.0, ym: 110 }
      ]
    },
    { points: [{ xm: -90, ym: 21 }, { xm: -3.5, ym: 22 }, { xm: 28, ym: 22 }, { xm: 90, ym: 23 }] },
    {
      points: [{ xm: -90, ym: 57 }, { xm: -22, ym: 58 }, { xm: 28, ym: 58 }, { xm: 90, ym: 59 }],
      elev: ROAD_ELEV_BRIDGE
    }
  ];

  const bleMetrics = bleService.metrics;
  $: isBoardConnected = $bleMetrics.status === 'connected';

  let touchStartY = 0;
  let touchStartX = 0;
  let lastTapTime = 0;

  function handleTouchStart(e: TouchEvent) {
    if (isBoardConnected || isDummyPreview) return;
    if (e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }
  }

  function handleTouchEnd(e: TouchEvent) {
    if (isBoardConnected || isDummyPreview) return;
    if (e.changedTouches.length === 1) {
      const deltaX = e.changedTouches[0].clientX - touchStartX;
      const deltaY = e.changedTouches[0].clientY - touchStartY;
      const now = Date.now();

      if (Math.abs(deltaY) < 15 && Math.abs(deltaX) < 15) {
        if (now - lastTapTime < 300) {
          toggleLookAheadMode();
          lastTapTime = 0;
          return;
        }
        lastTapTime = now;
      } else if (Math.abs(deltaY) > 30 && Math.abs(deltaY) > Math.abs(deltaX)) {
        const isSwipeUp = deltaY < 0;
        if ($isLookAheadMode || $lookAheadOffset > 0) {
          stepLookAhead(isSwipeUp);
        } else {
          hudConfig.update((c) => {
            let nextMode: 'hud' | 'bike_computer' | 'options' = c.dashboardMode || 'hud';
            if (isSwipeUp) {
              if (nextMode === 'hud') nextMode = 'bike_computer';
              else if (nextMode === 'bike_computer') nextMode = 'options';
            } else {
              if (nextMode === 'options') nextMode = 'bike_computer';
              else if (nextMode === 'bike_computer') nextMode = 'hud';
            }
            return { ...c, dashboardMode: nextMode };
          });
        }
      }
    }
  }

  function formatElapsed(seconds: number): string {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) {
      return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }

  function getClockTime(withSeconds = false): string {
    const d = new Date();
    const hh = d.getHours().toString().padStart(2, '0');
    const mm = d.getMinutes().toString().padStart(2, '0');
    if (withSeconds) {
      const ss = d.getSeconds().toString().padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    }
    return `${hh}:${mm}`;
  }

  // ============================================================================
  // HUD DISPLAY & POLYLINE VISUAL CONSTANTS (EASILY CUSTOMIZABLE)
  // ============================================================================
  export const HUD_THEME = {
    // Surface
    BG_COLOR: '#080a0f',
    BEZEL_STROKE_COLOR: '#475569',
    BEZEL_STROKE_WIDTH: 1.5,
    RANGE_RINGS_COLOR: '#1e293b',
    RANGE_RINGS_DASH: [4, 4],

    // Main Route Polyline
    ROUTE_COLOR_SOLID: '#ffffff',                        // Pure solid white near rider
    ROUTE_COLOR_FADE: 'rgba(255, 255, 255, 0.70)',       // Near horizon fade
    ROUTE_COLOR_TRANSPARENT: 'rgba(255, 255, 255, 0.0)', // 0% opacity at horizon tip
    ROUTE_LINE_CAP: 'round' as CanvasLineCap,
    ROUTE_LINE_JOIN: 'round' as CanvasLineJoin,
    ROUTE_FADE_INNER_STOP: 0.70,                         // 100% solid up to 70% of radius
    ROUTE_FADE_OUTER_STOP: 0.90,                         // Taper between 90% and 100%

    // Ghost Roads / Crossroads (Cross Streets)
    GHOST_ROAD_COLOR_JUNCTION: 'rgba(148, 163, 184, 0.85)', // Slate gray at junction anchor
    GHOST_ROAD_COLOR_MID: 'rgba(148, 163, 184, 0.40)',      // Midpoint fade
    GHOST_ROAD_COLOR_TIP: 'rgba(148, 163, 184, 0.00)',      // 0% opacity at outer tip
    GHOST_ROAD_WIDTH_RATIO: 0.75,                          // Relative to main road width
    GHOST_ROAD_MIN_WIDTH_PX: 2.5,

    // Compass Ticks & Outer Markers
    COMPASS_TICKS_COLOR: '#64748b',
    COMPASS_TICKS_WIDTH: 1.2,

    // Vehicle Chevron (Rider Indicator)
    VEHICLE_FILL_COLOR: '#ffffff',
    VEHICLE_STROKE_COLOR: '#000000'
  };

  const dummyTbtStep: RouteStep = {
    maneuver: 'TURN_LEFT',
    instruction: 'Belok kiri ke Jl. Sudirman',
    distanceMeters: 140,
    location: { lat: 0, lng: 0 },
    streetName: 'Jl. Sudirman',
    lanes: [
      { directions: ['LEFT'], isRecommended: true },
      { directions: ['STRAIGHT'], isRecommended: false },
      { directions: ['RIGHT'], isRecommended: false }
    ]
  };

  function getLaneIcon(dir: string): string {
    switch (dir) {
      case 'LEFT': return 'turn_left';
      case 'RIGHT': return 'turn_right';
      case 'SLIGHT_LEFT': return 'turn_slight_left';
      case 'SLIGHT_RIGHT': return 'turn_slight_right';
      case 'UTURN': return 'u_turn_left';
      case 'STRAIGHT':
      default:
        return 'straight';
    }
  }

  function formatTbtDistance(meters: number): string {
    const rounded = Math.round(Number(meters) || 0);
    if (rounded <= NAVIGATION_CONFIG.TBT_MANEUVER_TRIGGER_METERS) {
      return 'NOW';
    }
    if (rounded >= 1000) {
      return `${(rounded / 1000).toFixed(1)}km`;
    }
    return `${rounded}m`;
  }

  function getCleanRoadName(streetName: string | undefined): string {
    if (!streetName || streetName === 'Unnamed Road') return '';
    return streetName
      .replace(/^(Head|Turn left onto|Turn right onto|Belok kiri ke|Belok kanan ke|Belok kiri|Belok kanan|Belok sedikit ke kiri|Belok sedikit ke kanan|Putar balik|Masuk ke|Ambil jalur ke|Tiba di|Continue onto|Take the ramp onto|Arrive at destination|Head towards destination|ke arah|menuju ke|menuju|ke|Ke)\s+/i, '')
      .trim();
  }

  function sampleQuadCurve(p0: { x: number; y: number }, p1: { x: number; y: number }, p2: { x: number; y: number }, count = 10) {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= count; i++) {
      const t = i / count;
      const mt = 1 - t;
      const x = mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x;
      const y = mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y;
      pts.push({ x, y });
    }
    return pts;
  }

  function getDualEdgePolylines(points: { x: number; y: number }[], width: number) {
    if (points.length < 2) return null;
    const left: { x: number; y: number }[] = [];
    const right: { x: number; y: number }[] = [];
    const halfW = width / 2;

    for (let i = 0; i < points.length; i++) {
      let nx = 0;
      let ny = 0;

      if (i === 0) {
        const dx = points[1].x - points[0].x;
        const dy = points[1].y - points[0].y;
        const len = Math.hypot(dx, dy) || 1;
        nx = -dy / len;
        ny = dx / len;
      } else if (i === points.length - 1) {
        const dx = points[i].x - points[i - 1].x;
        const dy = points[i].y - points[i - 1].y;
        const len = Math.hypot(dx, dy) || 1;
        nx = -dy / len;
        ny = dx / len;
      } else {
        const dx1 = points[i].x - points[i - 1].x;
        const dy1 = points[i].y - points[i - 1].y;
        const len1 = Math.hypot(dx1, dy1) || 1;

        const dx2 = points[i + 1].x - points[i].x;
        const dy2 = points[i + 1].y - points[i].y;
        const len2 = Math.hypot(dx2, dy2) || 1;

        const ax = -dy1 / len1 + -dy2 / len2;
        const ay = dx1 / len1 + dx2 / len2;
        const alen = Math.hypot(ax, ay) || 1;
        nx = ax / alen;
        ny = ay / alen;
      }

      left.push({ x: points[i].x + nx * halfW, y: points[i].y + ny * halfW });
      right.push({ x: points[i].x - nx * halfW, y: points[i].y - ny * halfW });
    }

    return { left, right };
  }

  function traceRoundedRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ) {
    const cr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + cr, y);
    ctx.arcTo(x + w, y, x + w, y + h, cr);
    ctx.arcTo(x + w, y + h, x, y + h, cr);
    ctx.arcTo(x, y + h, x, y, cr);
    ctx.arcTo(x, y, x + w, y, cr);
    ctx.closePath();
  }

  function beginPureBlackBezelFrame(
    ctx: CanvasRenderingContext2D,
    isCube: boolean,
    centerX: number,
    centerY: number,
    radius: number,
    displayW: number,
    displayH: number,
    wireScale: number,
    accentColor: string
  ) {
    ctx.save();
    if (!isCube) {
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
      ctx.fillStyle = '#000000';
      ctx.fill();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(centerX, centerY, Math.max(1, radius - 1), 0, Math.PI * 2);
      ctx.clip();
    } else {
      const outerR = Math.max(4, Math.round(6 * wireScale));
      traceRoundedRect(ctx, 4, 4, displayW - 8, displayH - 8, outerR);
      ctx.fillStyle = '#000000';
      ctx.fill();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
      ctx.stroke();

      traceRoundedRect(
        ctx,
        5,
        5,
        Math.max(1, displayW - 10),
        Math.max(1, displayH - 10),
        Math.max(3, outerR - 1)
      );
      ctx.clip();
    }
  }

  let canvasEl: HTMLCanvasElement;
  let containerEl: HTMLDivElement;
  let cachedCtx: CanvasRenderingContext2D | null = null;
  let cachedCtxCanvas: HTMLCanvasElement | null = null;
  let routeLayerCanvas: HTMLCanvasElement | null = null;
  let routeLayerCtx: CanvasRenderingContext2D | null = null;
  let rafId: number | null = null;
  let smoothedBankRad = 0;
  let prevHeadingDeg: number | null = null;

  interface HudGradientCache {
    key: string;
    innerRingGrad: CanvasGradient | null;
    outerRingGrad: CanvasGradient | null;
    routeGradMain: CanvasGradient | null;
    routeGradOffscreen: CanvasGradient | null;
    horizonFadeGrad: CanvasGradient | null;
    tailFadeGrad: CanvasGradient | null;
  }
  let gradientCache: HudGradientCache | null = null;

  function scheduleRender() {
    if (paused || typeof window === 'undefined' || rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      renderHud();
    });
  }

  $: effectiveTbtStep = isDummyPreview ? dummyTbtStep : $activeTbtGuidance.currentStep;
  $: effectiveDistance = isDummyPreview ? 140 : $activeTbtGuidance.distanceToManeuverMeters;
  $: effectiveShowLanes = isDummyPreview ? true : $activeTbtGuidance.showLanes;
  $: effectiveIsTurnNow = isDummyPreview ? false : ($activeTbtGuidance.distanceToManeuverMeters <= NAVIGATION_CONFIG.TBT_MANEUVER_TRIGGER_METERS);
  $: showTbt = ($hudConfig.showTurnByTurn ?? true) && (isDummyPreview || (!($isLookAheadMode || $lookAheadOffset > 0) && Boolean($currentRoute && effectiveTbtStep)));
  $: isMicroHud = (() => {
    const isCube = $hudConfig.shape === 'cube';
    const isQuarterTurn = isCube && ($hudConfig.displayRotation === 90 || $hudConfig.displayRotation === 270);
    const rawW = isCube ? $hudConfig.width : $hudConfig.diameter;
    const rawH = isCube ? $hudConfig.height : $hudConfig.diameter;
    const cfgW = isQuarterTurn ? rawH : rawW;
    const cfgH = isQuarterTurn ? rawW : rawH;
    const dispH = cfgW >= cfgH ? Math.max(64, Math.round(maxSize * (cfgH / Math.max(1, cfgW)))) : maxSize;
    return Math.min(cfgW, cfgH) <= 100 || dispH <= 165;
  })();
  $: rampLevelCue = ((): 'flyover' | 'underpass' | null => {
    if (isDummyPreview || !showTbt || isMicroHud) return null;
    const route = $currentRoute;
    const elevs = route?.segmentElevations;
    const pts = route?.points;
    const idx = $spatialResult.nearestNodeIndex;
    if (!pts || !elevs || idx < 0 || pts.length < 2 || elevs.length !== pts.length - 1) return null;
    const currentElev = elevs[Math.min(idx, elevs.length - 1)] ?? ROAD_ELEV_GROUND;
    if (currentElev !== ROAD_ELEV_GROUND) return null;
    const maxLookahead = NAVIGATION_CONFIG.RAMP_LEVEL_CUE_LOOKAHEAD_METERS;
    let dist = 0;
    for (let i = idx + 1; i < elevs.length; i++) {
      dist += GeoMath.calculateDistance(pts[i - 1], pts[i]);
      if (dist > maxLookahead) break;
      const e = elevs[i] ?? ROAD_ELEV_GROUND;
      if (e === ROAD_ELEV_BRIDGE || e === ROAD_ELEV_UPPER) return 'flyover';
      if (e === ROAD_ELEV_TUNNEL) return 'underpass';
    }
    return null;
  })();

  function renderHud() {
    if (paused) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return; // Suspend 2D canvas draw calls when screen is off / phone in pocket
    }
    if (!canvasEl) return;
    if (!cachedCtx || cachedCtxCanvas !== canvasEl) {
      cachedCtx = canvasEl.getContext('2d');
      cachedCtxCanvas = canvasEl;
      gradientCache = null;
    }
    const ctx = cachedCtx;
    if (!ctx) return;

    const drawStartMs = performance.now();
    try {
    const dpr = window.devicePixelRatio || 1;
    const config = $hudConfig;
    const spatial = $spatialResult;
    const bytes = spatial.binaryData;
    const ghostBranches = spatial.ghostBranches || [];

    // Dynamically retrieve dimensions from Display Settings
    const isCube = config.shape === 'cube';
    const isQuarterTurn = isCube && (config.displayRotation === 90 || config.displayRotation === 270);
    const rawW = Math.max(32, Number(isCube ? config.width : config.diameter) || 240);
    const rawH = Math.max(32, Number(isCube ? config.height : config.diameter) || 240);
    const configW = isQuarterTurn ? rawH : rawW;
    const configH = isQuarterTurn ? rawW : rawH;

    // Calculate responsive preview display box respecting real aspect ratio
    const maxBoxSize = Math.max(120, Number(maxSize) || 280);
    let displayW = maxBoxSize;
    let displayH = maxBoxSize;

    if (configW >= configH) {
      displayW = maxBoxSize;
      displayH = Math.max(64, Math.round(maxBoxSize * (configH / configW)));
    } else {
      displayH = maxBoxSize;
      displayW = Math.max(64, Math.round(maxBoxSize * (configW / configH)));
    }

    if (canvasEl.width !== displayW * dpr || canvasEl.height !== displayH * dpr) {
      canvasEl.width = displayW * dpr;
      canvasEl.height = displayH * dpr;
      canvasEl.style.width = `${displayW}px`;
      canvasEl.style.height = `${displayH}px`;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Clear canvas
    ctx.clearRect(0, 0, displayW, displayH);

    const scale = displayW / configW;
    const centerX = displayW / 2;
    const centerY = displayH / 2;
    const radius = Math.min(displayW, displayH) / 2 - 4;
    const effectiveCfg = getEffectiveHudConfig(config);
    const isFlatMap = config.mapEngineMode === 'flat_map';
    const is3D = effectiveCfg.spatialTilt !== false && config.dashboardMode !== 'bike_computer';
    const tiltDeg = is3D ? Math.min(65, Math.max(0, Number(effectiveCfg.tiltAngle ?? 45))) : 0;
    const isPerspective3D = is3D && tiltDeg > 0;
    const tiltRad = (tiltDeg * Math.PI) / 180;
    const sinTilt = Math.sin(tiltRad);
    const cosTilt = Math.cos(tiltRad);
    const cosTiltHalf = Math.cos(tiltRad * 0.5);
    const uiScale = Math.min(displayW, displayH) / 240;
    const isMicroScreen = Math.min(configW, configH) <= 100 || displayH <= 165;
    const isCompassBannerVisible =
      config.navigationMode === 'compass' ||
      (isCompassRecoveryActive($recoveryState) && Boolean($recoveryState.targetPoint));
    const isBottomBannerVisible =
      config.dashboardMode !== 'bike_computer' &&
      config.dashboardMode !== 'options' &&
      (
        isCompassBannerVisible ||
        ((config.showTurnByTurn ?? true) && (isDummyPreview || !($isLookAheadMode || $lookAheadOffset > 0)))
      );
    const tbtFrac = isBottomBannerVisible
      ? Math.min(0.40, Math.max(0.12, (Number(config.tbtHeightPercent) || 22) / 100))
      : 0;
    const usableH = displayH * (1 - tbtFrac);
    const riderY = displayH * computeHudRiderYRatio(isPerspective3D, tiltDeg, isBottomBannerVisible, config.tbtHeightPercent);
    const horizonY = isPerspective3D
      ? Math.round(usableH * Math.min(0.30, Math.max(0.14, 0.12 + 0.18 * sinTilt)))
      : 0;

    // Real-world scale-aware road width in canvas pixels (normalized to shortest display dimension)
    const roadWidthMeters = Number(config.roadWidthMeters) || 8.5;
    const scaleFactor = Math.max(0.1, Number(config.scaleFactor) || 2.0);
    const baseRoadWidthPx = Math.max(2.5, roadWidthMeters * scaleFactor * uiScale);
    const roadWidthPx = isFlatMap ? Math.max(2.5, baseRoadWidthPx * 0.85) : baseRoadWidthPx;

    // =========================================================================
    // BIKE COMPUTER DASHBOARD MODE
    // =========================================================================
    if (config.dashboardMode === 'bike_computer') {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;
      const bleSnap = get(bleMetrics);

      beginPureBlackBezelFrame(
        ctx,
        isCube,
        centerX,
        centerY,
        radius,
        displayW,
        displayH,
        uiScale,
        palette.accent
      );

      // Static 12-hour ticks on circle bezel (matches hud_screen_dash.c)
      if (!isCube && radius > 0) {
        ctx.save();
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = Math.max(1, uiScale);
        ctx.lineCap = 'round';
        const rOut = radius - 1;
        for (let deg = 0; deg < 360; deg += 30) {
          const rad = (deg * Math.PI) / 180;
          const tickLen = (deg % 90 === 0 ? 8 : 4) * uiScale;
          const rIn = rOut - tickLen;
          ctx.beginPath();
          ctx.moveTo(centerX + Math.sin(rad) * rIn, centerY - Math.cos(rad) * rIn);
          ctx.lineTo(centerX + Math.sin(rad) * rOut, centerY - Math.cos(rad) * rOut);
          ctx.stroke();
        }
        ctx.restore();
      }

      const clockStr = getClockTime(false);
      const speedVal = $telemetry.speed || 0;
      const isMoving = speedVal >= 3.0;
      const tripKm = ($tripStats.totalDistanceMeters / 1000).toFixed(1);
      const timeStr = formatElapsed($tripStats.elapsedTimeSeconds);
      const hasAccu = $activeAccuVoltage !== null;
      const powerText = hasAccu ? `${$activeAccuVoltage!.toFixed(1)}V` : `${$deviceBattery.level}%`;
      const powerColor = hasAccu
        ? ($activeAccuVoltage! >= 12.4 && $activeAccuVoltage! <= 14.8
            ? '#00e676'
            : ($activeAccuVoltage! < 11.8 || $activeAccuVoltage! > 15.0 ? '#ef4444' : '#f59e0b'))
        : palette.accent;

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';

      if (isMicroScreen) {
        const minDisplay = Math.min(displayW, displayH);
        const isPortrait = displayH > displayW;
        const headerPx = Math.max(8, Math.round(minDisplay * 0.085));
        const heroPx = Math.max(18, Math.round(minDisplay * (isPortrait ? 0.28 : 0.26)));
        const subPx = Math.max(8, Math.round(minDisplay * 0.075));
        const footPx = Math.max(8, Math.round(minDisplay * 0.078));

        const headerY = displayH * (isPortrait ? 0.11 : 0.17);
        const headerFont = `700 ${headerPx}px ${HUD_FONT}`;
        ctx.font = headerFont;
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(clockStr, displayW * (isPortrait ? 0.24 : 0.22), headerY);

        ctx.beginPath();
        ctx.arc(centerX, headerY, Math.max(2.5, 3 * uiScale), 0, Math.PI * 2);
        ctx.fillStyle = bleSnap.status === 'connected' ? '#00e676' : '#334155';
        ctx.fill();

        ctx.font = headerFont;
        ctx.fillStyle = powerColor;
        ctx.fillText(powerText, displayW * (isPortrait ? 0.76 : 0.78), headerY);

        const heroY = displayH * (isPortrait ? 0.42 : 0.50);
        const subY = displayH * (isPortrait ? 0.54 : 0.67);
        ctx.font = `900 ${heroPx}px ${HUD_FONT}`;
        ctx.fillStyle = palette.routeSolid;
        ctx.fillText(isMoving ? `${Math.round(speedVal)}` : clockStr, centerX, heroY);

        ctx.font = `700 ${subPx}px ${HUD_FONT}`;
        ctx.fillStyle = isMoving ? palette.accent : '#64748b';
        ctx.fillText(isMoving ? 'KM/H' : 'STANDBY', centerX, subY);

        ctx.font = `700 ${footPx}px ${HUD_FONT}`;
        ctx.fillStyle = '#cbd5e1';
        if (isPortrait) {
          ctx.fillText(`TRIP ${tripKm}KM`, centerX, displayH * 0.76);
          ctx.fillText(`${timeStr}`, centerX, displayH * 0.86);
        } else {
          ctx.fillText(`TRIP ${tripKm}KM · ${timeStr}`, centerX, displayH * 0.85);
        }
      } else {
        // Top Header at 18% height: Clock (Left), BLE Dot (Center), Power (Right)
        const headerY = displayH * 0.18;
        const headerOffsetX = Math.min(44 * uiScale, displayW * 0.30);
        const headerFont = `700 ${Math.max(10, Math.round(13 * uiScale))}px ${HUD_FONT}`;

        ctx.font = headerFont;
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(clockStr, centerX - headerOffsetX, headerY);

        ctx.beginPath();
        ctx.arc(centerX, headerY, Math.max(3, 3 * uiScale), 0, Math.PI * 2);
        ctx.fillStyle = bleSnap.status === 'connected' ? '#00e676' : '#334155';
        ctx.fill();

        ctx.font = headerFont;
        ctx.fillStyle = powerColor;
        ctx.fillText(powerText, centerX + headerOffsetX, headerY);

        // Center Hero: Speed (Moving >= 3.0 km/h) vs Standby Clock (Parked)
        if (isMoving) {
          ctx.fillStyle = palette.routeSolid;
          ctx.font = `900 ${Math.max(36, Math.round(58 * uiScale))}px ${HUD_FONT}`;
          ctx.fillText(`${Math.round(speedVal)}`, centerX, centerY - 12 * uiScale);

          ctx.font = `700 ${Math.max(10, Math.round(13 * uiScale))}px ${HUD_FONT}`;
          ctx.fillStyle = palette.accent;
          ctx.fillText('KM/H', centerX, centerY + 28 * uiScale);
        } else {
          ctx.fillStyle = palette.routeSolid;
          ctx.font = `900 ${Math.max(28, Math.round(42 * uiScale))}px ${HUD_FONT}`;
          ctx.fillText(clockStr, centerX, centerY - 12 * uiScale);

          ctx.font = `700 ${Math.max(9, Math.round(12 * uiScale))}px ${HUD_FONT}`;
          ctx.fillStyle = '#64748b';
          ctx.fillText('STANDBY - PARKED', centerX, centerY + 28 * uiScale);
        }

        // Bottom Metrics & Swipe Hint
        const metricFont = `700 ${Math.max(10, Math.round(13 * uiScale))}px ${HUD_FONT}`;
        ctx.font = metricFont;
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(`TRIP: ${tripKm} KM`, centerX, displayH * 0.70);
        ctx.fillText(`TIME: ${timeStr}`, centerX, displayH * 0.80);

        ctx.font = `600 ${Math.max(8, Math.round(10 * uiScale))}px ${HUD_FONT}`;
        ctx.fillStyle = '#64748b';
        ctx.fillText('SWIPE: HUD / OPT', centerX, displayH * 0.90);
      }

      ctx.restore();
      ctx.restore();
      return;
    }

    // =========================================================================
    // OPTIONS SCREEN MODE (ESP32 MIRRORING)
    // =========================================================================
    if (config.dashboardMode === 'options') {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;
      const bleSnap = get(bleMetrics);
      const isConnected = bleSnap.status === 'connected';

      beginPureBlackBezelFrame(
        ctx,
        isCube,
        centerX,
        centerY,
        radius,
        displayW,
        displayH,
        uiScale,
        palette.accent
      );

      const minDisplay = Math.min(displayW, displayH);
      const isPortrait = displayH > displayW;

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';

      const rows: Array<{ title: string; value: string; valColor: string }> = [
        { title: 'TBT', value: (config.showTurnByTurn ?? true) ? 'ON' : 'OFF', valColor: palette.accent },
        {
          title: isMicroScreen ? 'STY' : 'STYLE',
          value: config.mapEngineMode === 'flat_map'
            ? (isMicroScreen ? 'MAP' : 'ROAD MAP')
            : (isMicroScreen ? 'MIN' : 'MINIMAL'),
          valColor: palette.accent
        },
        { title: 'ZOOM', value: `${(config.scaleFactor || 2.0).toFixed(1)}x`, valColor: palette.accent },
        { title: isMicroScreen ? 'BRT' : 'BRIGHTNESS', value: `${config.brightness || 100}%`, valColor: palette.accent },
        { title: isMicroScreen ? 'THM' : 'THEME', value: palette.name.toUpperCase(), valColor: palette.accent },
        { title: isMicroScreen ? 'ROT' : 'ROTATION', value: `${config.displayRotation ?? 0}°`, valColor: palette.accent },
        {
          title: 'BLE',
          value: isConnected ? (isMicroScreen ? 'DISC' : 'DISCONN') : 'IDLE',
          valColor: isConnected ? '#ffb703' : '#94a3b8'
        }
      ];

      let visibleRows = rows.slice(0, 6);
      let areaTop = displayH * 0.18;
      let areaBot = displayH * 0.77;
      let rowW = isCube ? displayW * 0.82 : displayW * 0.70;
      let rowGap = Math.max(2, Math.round(3.5 * uiScale));
      let rowR = Math.max(3, 4.5 * uiScale);
      let padH = Math.max(5, Math.round(7 * uiScale));
      let titleFont = `800 ${Math.max(10, Math.round(14 * uiScale))}px ${HUD_FONT}`;
      let titleY = displayH * 0.10;
      let rowFont = `700 ${Math.max(9, Math.round(11 * uiScale))}px ${HUD_FONT}`;
      let footFont = `600 ${Math.max(8, Math.round(9.5 * uiScale))}px ${HUD_FONT}`;
      let footY = displayH * 0.93;

      if (isMicroScreen) {
        const titlePx = Math.max(9, Math.round(minDisplay * 0.088));
        const rowPx = Math.max(8, Math.round(minDisplay * 0.072));
        const visibleCount = isPortrait ? 5 : 3;
        visibleRows = rows.slice(0, visibleCount);
        areaTop = displayH * (isPortrait ? 0.18 : 0.24);
        areaBot = displayH * (isPortrait ? 0.86 : 0.84);
        rowW = displayW * 0.88;
        rowGap = 3;
        rowR = 3;
        padH = 5;
        titleFont = `800 ${titlePx}px ${HUD_FONT}`;
        titleY = displayH * (isPortrait ? 0.10 : 0.13);
        rowFont = `700 ${rowPx}px ${HUD_FONT}`;
        footFont = `600 ${Math.max(7, Math.round(minDisplay * 0.068))}px ${HUD_FONT}`;
        footY = displayH * 0.93;
      }

      ctx.font = titleFont;
      ctx.fillStyle = palette.accent;
      ctx.fillText('OPTIONS', centerX, titleY);

      const rowX = (displayW - rowW) / 2;
      const rowH = ((areaBot - areaTop) - (visibleRows.length - 1) * rowGap) / visibleRows.length;

      ctx.font = rowFont;
      for (let i = 0; i < visibleRows.length; i++) {
        const rowY = areaTop + i * (rowH + rowGap);
        const textY = rowY + rowH / 2;
        const isSelected = i === 0;

        traceRoundedRect(ctx, rowX, rowY, rowW, rowH, rowR);
        if (isSelected) {
          ctx.fillStyle = '#0f172a';
          ctx.fill();
          ctx.strokeStyle = palette.accent;
          ctx.lineWidth = 1.5;
        } else {
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 1;
        }
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(visibleRows[i].title, rowX + padH, textY);

        ctx.textAlign = 'right';
        ctx.fillStyle = visibleRows[i].valColor;
        ctx.fillText(visibleRows[i].value, rowX + rowW - padH, textY);
      }

      if (visibleRows.length < rows.length && !isMicroScreen) {
        const chevW = Math.max(8, Math.round(9 * uiScale));
        const chevH = Math.max(3.5, Math.round(4 * uiScale));
        const chevY = areaBot + Math.max(4, Math.round(5 * uiScale));
        ctx.beginPath();
        ctx.moveTo(centerX - chevW / 2, chevY);
        ctx.lineTo(centerX, chevY + chevH);
        ctx.lineTo(centerX + chevW / 2, chevY);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = Math.max(1.5, 2 * uiScale);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      }

      const fwVersion = bleSnap.device?.hardware?.firmwareVersion || '1.1.3';
      ctx.font = footFont;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#64748b';
      ctx.fillText(
        isMicroScreen ? `1/${rows.length} · v${fwVersion}` : `v${fwVersion}`,
        centerX,
        footY
      );

      ctx.restore();
      ctx.restore();
      return;
    }

    const isLookAheadActive = !isDummyPreview && ($isLookAheadMode || $lookAheadOffset > 0);
    const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
    const activeThemePalette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;

    const gradCacheKey = `${displayW}|${displayH}|${activeThemeKey}|${riderY}|${horizonY}|${isPerspective3D}`;
    if (!gradientCache || gradientCache.key !== gradCacheKey) {
      gradientCache = {
        key: gradCacheKey,
        innerRingGrad: null,
        outerRingGrad: null,
        routeGradMain: null,
        routeGradOffscreen: null,
        horizonFadeGrad: null,
        tailFadeGrad: null
      };
    }

    // 1. Draw Clean Monochrome HUD Bezel & Boundary
    ctx.save();
    if (!isCube) {
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
      ctx.fillStyle = HUD_THEME.BG_COLOR;
      ctx.fill();
      ctx.strokeStyle = isLookAheadActive ? activeThemePalette.lookAheadColor : HUD_THEME.BEZEL_STROKE_COLOR;
      ctx.lineWidth = isLookAheadActive ? HUD_THEME.BEZEL_STROKE_WIDTH + 1 : HUD_THEME.BEZEL_STROKE_WIDTH;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(centerX, centerY, Math.max(1, radius - 1), 0, Math.PI * 2);
      ctx.clip();
    } else {
      ctx.beginPath();
      ctx.rect(4, 4, displayW - 8, displayH - 8);
      ctx.fillStyle = HUD_THEME.BG_COLOR;
      ctx.fill();
      ctx.strokeStyle = isLookAheadActive ? activeThemePalette.lookAheadColor : HUD_THEME.BEZEL_STROKE_COLOR;
      ctx.lineWidth = isLookAheadActive ? HUD_THEME.BEZEL_STROKE_WIDTH + 1 : HUD_THEME.BEZEL_STROKE_WIDTH;
      ctx.stroke();

      ctx.beginPath();
      ctx.rect(5, 5, Math.max(1, displayW - 10), Math.max(1, displayH - 10));
      ctx.clip();
    }

    // 2. Range Rings & Distance Markers (Ground-plane elliptical in 3D, circular in 2D)
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash(HUD_THEME.RANGE_RINGS_DASH);

    const ringCenterY = riderY;
    const innerRx = radius * 0.33;
    const outerRx = radius * 0.66;
    const ringSquash = isPerspective3D ? Math.max(0.38, cosTilt) : 1.0;
    const innerRy = innerRx * ringSquash;
    const outerRy = outerRx * ringSquash;
    const innerCy = isPerspective3D ? riderY - innerRx * 0.08 * sinTilt : riderY;
    const outerCy = isPerspective3D ? riderY - outerRx * 0.08 * sinTilt : riderY;

    const strokeRangeRing = (cy: number, rx: number, ry: number) => {
      ctx.beginPath();
      if (isPerspective3D) {
        ctx.ellipse(centerX, cy, rx, ry, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(centerX, cy, rx, 0, Math.PI * 2);
      }
      ctx.stroke();
    };

    if (!isCube) {
      // Inner Ring (Closer distance - higher clarity)
      if (!gradientCache.innerRingGrad) {
        const g = ctx.createLinearGradient(0, innerCy - innerRy * 1.05, 0, innerCy + innerRy * 1.05);
        g.addColorStop(0.0, isPerspective3D ? 'rgba(30, 41, 59, 0.40)' : HUD_THEME.RANGE_RINGS_COLOR);
        g.addColorStop(0.5, HUD_THEME.RANGE_RINGS_COLOR);
        g.addColorStop(1.0, HUD_THEME.RANGE_RINGS_COLOR);
        gradientCache.innerRingGrad = g;
      }

      ctx.strokeStyle = gradientCache.innerRingGrad;
      strokeRangeRing(innerCy, innerRx, innerRy);

      // Outer / Further Ring (Distant perimeter - smooth alpha fade out)
      if (!gradientCache.outerRingGrad) {
        const g = ctx.createLinearGradient(0, outerCy - outerRy * 1.05, 0, outerCy + outerRy * 1.05);
        g.addColorStop(0.0, isPerspective3D ? 'rgba(30, 41, 59, 0.00)' : 'rgba(30, 41, 59, 0.20)');
        g.addColorStop(0.35, isPerspective3D ? 'rgba(30, 41, 59, 0.20)' : 'rgba(30, 41, 59, 0.40)');
        g.addColorStop(1.0, 'rgba(30, 41, 59, 0.60)');
        gradientCache.outerRingGrad = g;
      }

      ctx.strokeStyle = gradientCache.outerRingGrad;
      strokeRangeRing(outerCy, outerRx, outerRy);
    } else {
      ctx.strokeStyle = HUD_THEME.RANGE_RINGS_COLOR;
      ctx.beginPath();
      ctx.moveTo(centerX, isPerspective3D ? horizonY : 0);
      ctx.lineTo(centerX, displayH);
      ctx.moveTo(0, ringCenterY);
      ctx.lineTo(displayW, ringCenterY);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(30, 41, 59, 0.70)';
      strokeRangeRing(innerCy, innerRx, innerRy);

      // Outer further ring faded out
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.30)';
      strokeRangeRing(outerCy, outerRx, outerRy);
    }
    ctx.setLineDash([]);
    ctx.restore();

    // Metric-to-Pixel projector (supports 2.5D spatial forward tilt)
    const projectMeters = (dx: number, dy: number, pxPerM: number) => {
      if (isPerspective3D) {
        if (dy >= 0) {
          const depth = 1.0 + (dy / 40.0) * sinTilt;
          return {
            x: centerX + (dx * pxPerM) / depth,
            y: riderY - (dy * pxPerM * cosTiltHalf) / depth
          };
        }
        return {
          x: centerX + dx * pxPerM,
          y: riderY - dy * pxPerM * (1.0 - 0.25 * sinTilt)
        };
      }
      return {
        x: centerX + dx * pxPerM,
        y: riderY - dy * pxPerM
      };
    };

    const meterToPx = (xm: number, ym: number) => projectMeters(xm, ym, scaleFactor * uiScale);

    // Helper to build the main route points directly from binary byte stream or dummy preview
    const buildRoutePoints = (): { x: number; y: number }[] => {
      const pts: { x: number; y: number }[] = [];
      if (isDummyPreview) {
        // Metric points in real meters relative to vehicle center (0m, 0m)
        const dummyMetricPoints = [
          { xm: 0, ym: -25 },
          { xm: 0, ym: -12 },
          { xm: 0, ym: 0 },
          { xm: -0.5, ym: 8 },
          { xm: -2.0, ym: 18 },
          { xm: -5.5, ym: 28 },
          { xm: -11.0, ym: 40 },
          { xm: -19.0, ym: 54 },
          { xm: -30.0, ym: 68 },
          { xm: -44.0, ym: 82 },
          { xm: -60.0, ym: 96 }
        ];

        for (let i = 0; i < dummyMetricPoints.length; i++) {
          pts.push(meterToPx(dummyMetricPoints[i].xm, dummyMetricPoints[i].ym));
        }
        return pts;
      }

      if (bytes && bytes.length >= 4) {
        const wireScaleX = configW > 255 ? displayW / 240 : displayW / configW;
        const wireScaleY = configH > 255 ? displayH / 240 : displayH / configH;
        for (let i = 0; i < bytes.length; i += 2) {
          const sx = bytes[i] * wireScaleX;
          const sy = bytes[i + 1] * wireScaleY;
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
          pts.push({ x: sx, y: sy });
        }
      }
      return pts;
    };

    const routePoints = buildRoutePoints();
    const hasRoute = routePoints.length >= 2;
    const rec = $recoveryState;
    const isCompassRecovery = !isDummyPreview && isCompassRecoveryActive(rec) && Boolean(rec.targetPoint);
    const isCompassView = config.navigationMode === 'compass' || isCompassRecovery;
    const compassTarget = isCompassRecovery ? rec.targetPoint : $currentRoute?.destination;
    const horizonFadeBand = Math.max(1, (displayH - horizonY) * 0.16);
    const tailStart = riderY + displayH * 0.12;
    const tailEnd = Math.min(displayH, riderY + displayH * 0.30);
    const getPerspectiveFadeAlpha = (y: number): number => {
      if (!isPerspective3D) return 1;
      if (y <= horizonY || y >= tailEnd) return 0;
      const tFade = y > tailStart ? (tailEnd - y) / Math.max(1, tailEnd - tailStart) : 1;
      return Math.max(0, Math.min(1, tFade));
    };

    // 2.5. Interleaved 4-Level Elevation Setup (Basemap .akt & Active Route)
    const casingPad = displayW >= 360 ? 4 : 2;
    const dashScale = Math.max(0.85, displayW / 240);

    let anyTileCached = false;
    let basemapElevMask = 0;
    let drawBasemapElev: (elev: RoadElevation) => void = () => {};
    let drawLandLayer: () => void = () => {};

    if (isFlatMap && !isCompassView) {
      const activeScaleFactor =
        !isDummyPreview && config.autoZoom && ($isJourneyActive || $telemetry.isSimulating)
          ? Math.max(0.1, getActiveScaleFactor(config))
          : scaleFactor;
      const activeRoadWidthPx = Math.max(3, roadWidthMeters * activeScaleFactor * uiScale);
      const flatTier0Width = Math.max(displayW >= 360 ? 7 : 4.5, Math.min(displayW >= 360 ? 34 : 22, activeRoadWidthPx * 0.85));
      const flatTier1Width = Math.max(displayW >= 360 ? 5.5 : 3.5, Math.min(displayW >= 360 ? 26 : 16, activeRoadWidthPx * 0.65));
      const flatTier2Width = Math.max(displayW >= 360 ? 3.5 : 2.2, Math.min(displayW >= 360 ? 18 : 12, activeRoadWidthPx * 0.45));
      const isMonoTheme = activeThemeKey === 'monochrome';
      const tier2Color = isMonoTheme ? 'rgb(64, 64, 64)' : 'rgb(32, 38, 46)';
      const tier1Color = isMonoTheme ? 'rgb(104, 104, 104)' : 'rgb(50, 60, 74)';
      const tier0Color = isMonoTheme ? 'rgb(148, 148, 148)' : 'rgb(72, 86, 104)';
      const showMinorRoads = activeScaleFactor >= 0.9;
      const denom = Math.max(1, riderY - horizonY);

      if (isDummyPreview) {
        anyTileCached = true;
        const dummyPxPerM = scaleFactor * uiScale;
        let demoElevMask = 0;
        if (showMinorRoads) {
          for (let i = 0; i < DEMO_BASEMAP_TIER2.length; i++) {
            demoElevMask |= 1 << (DEMO_BASEMAP_TIER2[i].elev ?? ROAD_ELEV_GROUND);
          }
        }
        for (let i = 0; i < DEMO_BASEMAP_TIER1.length; i++) {
          demoElevMask |= 1 << (DEMO_BASEMAP_TIER1[i].elev ?? ROAD_ELEV_GROUND);
        }
        for (let i = 0; i < DEMO_BASEMAP_TIER0.length; i++) {
          demoElevMask |= 1 << (DEMO_BASEMAP_TIER0[i].elev ?? ROAD_ELEV_GROUND);
        }
        basemapElevMask = demoElevMask;

        const drawDemoPolylines = (
          polylines: DemoBasemapPoly[],
          targetElev: RoadElevation,
          strokeStyle: string,
          baseWidth: number,
          maxDyCull: number,
          isCasing: boolean,
          alphaMult: number
        ) => {
          ctx.strokeStyle = isCasing ? '#000000' : strokeStyle;
          if (!isPerspective3D) {
            ctx.lineWidth = isCasing ? baseWidth + casingPad : baseWidth;
            ctx.globalAlpha = alphaMult;
            ctx.beginPath();
            let hasSegment = false;
            for (let pIdx = 0; pIdx < polylines.length; pIdx++) {
              const poly = polylines[pIdx];
              if ((poly.elev ?? ROAD_ELEV_GROUND) !== targetElev) continue;
              const pts = poly.points;
              if (pts.length < 2) continue;
              for (let i = 0; i < pts.length; i++) {
                const px = centerX + pts[i].xm * dummyPxPerM;
                const py = riderY - pts[i].ym * dummyPxPerM;
                if (i === 0) {
                  ctx.moveTo(px, py);
                } else {
                  ctx.lineTo(px, py);
                  hasSegment = true;
                }
              }
            }
            if (hasSegment) ctx.stroke();
            return;
          }

          for (let pIdx = 0; pIdx < polylines.length; pIdx++) {
            const poly = polylines[pIdx];
            if ((poly.elev ?? ROAD_ELEV_GROUND) !== targetElev) continue;
            const pts = poly.points;
            if (pts.length < 2) continue;
            let prev = pts[0];
            let prevProj = projectMeters(prev.xm, prev.ym, dummyPxPerM);
            for (let i = 1; i < pts.length; i++) {
              const curr = pts[i];
              const currProj = projectMeters(curr.xm, curr.ym, dummyPxPerM);

              const skipForCull = maxDyCull > 0 && (prev.ym + curr.ym) * 0.5 > maxDyCull;
              const aboveHorizon = prevProj.y <= horizonY && currProj.y <= horizonY;
              const belowTail = prevProj.y >= tailEnd && currProj.y >= tailEnd;

              if (!skipForCull && !aboveHorizon && !belowTail) {
                const visY0 = Math.max(horizonY, Math.min(tailEnd, prevProj.y));
                const visY1 = Math.max(horizonY, Math.min(tailEnd, currProj.y));
                const midY = (visY0 + visY1) * 0.5;
                const fade = getPerspectiveFadeAlpha(midY);
                if (fade > 0.01) {
                  const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
                  const taper = 0.45 + 0.55 * t;
                  const segW = Math.max(0.75, baseWidth * taper);
                  const segPad = isCasing ? Math.max(1.5, casingPad * taper) : 0;
                  ctx.globalAlpha = fade * alphaMult;
                  ctx.lineWidth = segW + segPad;
                  ctx.beginPath();
                  ctx.moveTo(prevProj.x, prevProj.y);
                  ctx.lineTo(currProj.x, currProj.y);
                  ctx.stroke();
                }
              }

              prev = curr;
              prevProj = currProj;
            }
          }
        };

        drawBasemapElev = (elev: RoadElevation) => {
          if ((demoElevMask & (1 << elev)) === 0) return;
          const isCasingElev = elev === ROAD_ELEV_BRIDGE || elev === ROAD_ELEV_UPPER;
          const isTunnelElev = elev === ROAD_ELEV_TUNNEL;
          const alphaMult = isTunnelElev ? 0.55 : 1;

          ctx.save();
          if (isPerspective3D) {
            ctx.beginPath();
            ctx.rect(0, horizonY, displayW, Math.max(0, tailEnd - horizonY));
            ctx.clip();
          }

          const runPass = (isCasing: boolean) => {
            ctx.lineCap = isCasing ? 'butt' : 'round';
            ctx.lineJoin = 'round';
            ctx.setLineDash(!isCasing && isTunnelElev ? [6 * dashScale, 4 * dashScale] : []);
            if (showMinorRoads) {
              drawDemoPolylines(DEMO_BASEMAP_TIER2, elev, tier2Color, flatTier2Width, 150, isCasing, alphaMult);
            }
            drawDemoPolylines(DEMO_BASEMAP_TIER1, elev, tier1Color, flatTier1Width, 0, isCasing, alphaMult);
            drawDemoPolylines(DEMO_BASEMAP_TIER0, elev, tier0Color, flatTier0Width, 0, isCasing, alphaMult);
          };

          if (isCasingElev) {
            runPass(true);
            runPass(false);
          } else {
            runPass(false);
          }
          ctx.restore();
        };
      } else if ($telemetry.currentLocation) {
        let center = $telemetry.currentLocation;
        let mapHeadingDeg = $telemetry.heading || 0;
        if ($lookAheadOffset > 0) {
          const activeRoute = $recoveryState.approachRoute ?? $currentRoute;
          if (activeRoute && activeRoute.points.length > 0) {
            const cur = $telemetry.currentLocation;
            const cosLatLook = Math.cos((cur.lat * Math.PI) / 180);
            const pts = activeRoute.points;
            let nearestIdx = 0;
            let minDSq = Infinity;
            for (let i = 0; i < pts.length; i++) {
              const pt = pts[i];
              const dLat = pt.lat - cur.lat;
              const dLng = (pt.lng - cur.lng) * cosLatLook;
              const dSq = dLat * dLat + dLng * dLng;
              if (dSq < minDSq) {
                minDSq = dSq;
                nearestIdx = i;
              }
            }
            const lookAhead = GeoMath.findLookAheadPosition(activeRoute.points, nearestIdx, $lookAheadOffset);
            if (lookAhead) {
              center = lookAhead.location;
              mapHeadingDeg = lookAhead.bearing;
            }
          }
        }

        const centerTile = latLngToTile(center.lat, center.lng);
        const tileMap = $flatMapTiles;
        const cachedTiles: DecodedAktTile[] = [];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const tile = tileMap.get(tileKey(centerTile.tx + dx, centerTile.ty + dy));
            if (tile !== undefined) {
              cachedTiles.push(tile);
            }
          }
        }

        if (cachedTiles.length > 0) {
          anyTileCached = true;
          let liveElevMask = 0;
          for (let tIdx = 0; tIdx < cachedTiles.length; tIdx++) {
            const tile = cachedTiles[tIdx];
            for (let p = 0; p < tile.tier0.length; p++) {
              liveElevMask |= 1 << (tile.tier0[p].elev ?? ROAD_ELEV_GROUND);
            }
            for (let p = 0; p < tile.tier1.length; p++) {
              liveElevMask |= 1 << (tile.tier1[p].elev ?? ROAD_ELEV_GROUND);
            }
            if (showMinorRoads) {
              for (let p = 0; p < tile.tier2.length; p++) {
                liveElevMask |= 1 << (tile.tier2[p].elev ?? ROAD_ELEV_GROUND);
              }
            }
          }
          basemapElevMask = liveElevMask;

          const mapHeadingRad = (mapHeadingDeg * Math.PI) / 180;
          const cosH = Math.cos(mapHeadingRad);
          const sinH = Math.sin(mapHeadingRad);
          const cosLat = Math.max(0.01, Math.cos((center.lat * Math.PI) / 180));
          const metersPerDegLat = 111320;
          const metersPerDegLng = 111320 * cosLat;
          const pxPerMeter = activeScaleFactor * uiScale;
          const centerLat = center.lat;
          const centerLng = center.lng;
          const behindYScale = 1.0 - 0.25 * sinTilt;
          const cachedBounds = cachedTiles.map((tile) => tileBounds(tile.tx, tile.ty));

          const drawLiveTier = (
            tierNum: 0 | 1 | 2,
            targetElev: RoadElevation,
            strokeStyle: string,
            baseWidth: number,
            maxDyCull: number,
            withCasing: boolean,
            alphaMult: number,
            passMode: 'both' | 'casing' | 'fill' = 'both'
          ) => {
            const drawCasingPass = withCasing && (passMode === 'both' || passMode === 'casing');
            const drawFillPass = passMode === 'both' || passMode === 'fill';
            if (!isPerspective3D) {
              ctx.globalAlpha = alphaMult;
              ctx.beginPath();
              let hasSegment = false;

              for (let tIdx = 0; tIdx < cachedTiles.length; tIdx++) {
                const tile = cachedTiles[tIdx];
                const polys = tierNum === 2 ? tile.tier2 : tierNum === 1 ? tile.tier1 : tile.tier0;
                if (polys.length === 0) continue;

                const bounds = cachedBounds[tIdx];
                const baseEastM = (bounds.minLng - centerLng) * metersPerDegLng;
                const baseNorthM = (bounds.minLat - centerLat) * metersPerDegLat;
                const stepEastM = ((bounds.maxLng - bounds.minLng) / 65535) * metersPerDegLng;
                const stepNorthM = ((bounds.maxLat - bounds.minLat) / 65535) * metersPerDegLat;

                for (let pIdx = 0; pIdx < polys.length; pIdx++) {
                  const poly = polys[pIdx];
                  if ((poly.elev ?? ROAD_ELEV_GROUND) !== targetElev) continue;
                  const pts = poly.points;
                  const count = pts.length;
                  if (count < 2) continue;

                  for (let i = 0; i < count; i++) {
                    const pt = pts[i];
                    const eastM = baseEastM + pt[0] * stepEastM;
                    const northM = baseNorthM + pt[1] * stepNorthM;
                    const dx = eastM * cosH - northM * sinH;
                    const dy = eastM * sinH + northM * cosH;
                    const px = centerX + dx * pxPerMeter;
                    const py = riderY - dy * pxPerMeter;
                    if (i === 0) {
                      ctx.moveTo(px, py);
                    } else {
                      ctx.lineTo(px, py);
                      hasSegment = true;
                    }
                  }
                }
              }

              if (hasSegment) {
                if (drawCasingPass) {
                  ctx.strokeStyle = '#000000';
                  ctx.lineCap = 'butt';
                  ctx.lineWidth = baseWidth + casingPad;
                  ctx.stroke();
                }
                if (drawFillPass) {
                  ctx.strokeStyle = strokeStyle;
                  ctx.lineCap = 'round';
                  ctx.lineWidth = baseWidth;
                  ctx.stroke();
                }
              }
              return;
            }

            akt3DActiveKeys.length = 0;
            for (let tIdx = 0; tIdx < cachedTiles.length; tIdx++) {
              const tile = cachedTiles[tIdx];
              const polys = tierNum === 2 ? tile.tier2 : tierNum === 1 ? tile.tier1 : tile.tier0;
              if (polys.length === 0) continue;

              const bounds = cachedBounds[tIdx];
              const baseEastM = (bounds.minLng - centerLng) * metersPerDegLng;
              const baseNorthM = (bounds.minLat - centerLat) * metersPerDegLat;
              const stepEastM = ((bounds.maxLng - bounds.minLng) / 65535) * metersPerDegLng;
              const stepNorthM = ((bounds.maxLat - bounds.minLat) / 65535) * metersPerDegLat;

              for (let pIdx = 0; pIdx < polys.length; pIdx++) {
                const poly = polys[pIdx];
                if ((poly.elev ?? ROAD_ELEV_GROUND) !== targetElev) continue;
                const pts = poly.points;
                const count = pts.length;
                if (count < 2) continue;

                const pt0 = pts[0];
                const eastM0 = baseEastM + pt0[0] * stepEastM;
                const northM0 = baseNorthM + pt0[1] * stepNorthM;
                let prevDx = eastM0 * cosH - northM0 * sinH;
                let prevDy = eastM0 * sinH + northM0 * cosH;
                let prevPx = 0;
                let prevPy = 0;
                if (prevDy >= 0) {
                  const depth = 1.0 + (prevDy / 40.0) * sinTilt;
                  prevPx = centerX + (prevDx * pxPerMeter) / depth;
                  prevPy = riderY - (prevDy * pxPerMeter * cosTiltHalf) / depth;
                } else {
                  prevPx = centerX + prevDx * pxPerMeter;
                  prevPy = riderY - prevDy * pxPerMeter * behindYScale;
                }

                for (let i = 1; i < count; i++) {
                  const pt = pts[i];
                  const eastM = baseEastM + pt[0] * stepEastM;
                  const northM = baseNorthM + pt[1] * stepNorthM;
                  const currDx = eastM * cosH - northM * sinH;
                  const currDy = eastM * sinH + northM * cosH;
                  let currPx = 0;
                  let currPy = 0;
                  if (currDy >= 0) {
                    const depth = 1.0 + (currDy / 40.0) * sinTilt;
                    currPx = centerX + (currDx * pxPerMeter) / depth;
                    currPy = riderY - (currDy * pxPerMeter * cosTiltHalf) / depth;
                  } else {
                    currPx = centerX + currDx * pxPerMeter;
                    currPy = riderY - currDy * pxPerMeter * behindYScale;
                  }

                  const skipForCull = maxDyCull > 0 && (prevDy + currDy) * 0.5 > maxDyCull;
                  const aboveHorizon = prevPy <= horizonY && currPy <= horizonY;
                  const belowTail = prevPy >= tailEnd && currPy >= tailEnd;

                  if (!skipForCull && !aboveHorizon && !belowTail) {
                    const visY0 = prevPy < horizonY ? horizonY : prevPy > tailEnd ? tailEnd : prevPy;
                    const visY1 = currPy < horizonY ? horizonY : currPy > tailEnd ? tailEnd : currPy;
                    const midY = (visY0 + visY1) * 0.5;
                    const fade = getPerspectiveFadeAlpha(midY);
                    if (fade > 0.01) {
                      const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
                      const segW = Math.max(0.75, baseWidth * (0.45 + 0.55 * t));
                      const qAlpha = Math.max(1, Math.min(8, Math.round(fade * 8)));
                      const qWidth = Math.min(255, Math.max(3, Math.round(segW * 4)));
                      const key = (qAlpha << 8) | qWidth;

                      let buf = akt3DBuckets[key];
                      if (buf === undefined) {
                        buf = [];
                        akt3DBuckets[key] = buf;
                      }
                      if (buf.length === 0) {
                        akt3DActiveKeys.push(key);
                      }
                      buf.push(prevPx, prevPy, currPx, currPy);
                    }
                  }

                  prevDx = currDx;
                  prevDy = currDy;
                  prevPx = currPx;
                  prevPy = currPy;
                }
              }
            }

            if (akt3DActiveKeys.length > 0) {
              akt3DActiveKeys.sort((a, b) => a - b);
              const invBaseW = 1 / Math.max(1, baseWidth);
              for (let k = 0; k < akt3DActiveKeys.length; k++) {
                const key = akt3DActiveKeys[k];
                const buf = akt3DBuckets[key];
                const fillW = (key & 255) * 0.25;
                ctx.globalAlpha = (key >> 8) * 0.125 * alphaMult;
                ctx.beginPath();
                let lastX = NaN;
                let lastY = NaN;
                for (let j = 0; j < buf.length; j += 4) {
                  const x0 = buf[j];
                  const y0 = buf[j + 1];
                  const x1 = buf[j + 2];
                  const y1 = buf[j + 3];
                  if (x0 !== lastX || y0 !== lastY) {
                    ctx.moveTo(x0, y0);
                  }
                  ctx.lineTo(x1, y1);
                  lastX = x1;
                  lastY = y1;
                }
                if (drawCasingPass) {
                  const depthRatio = Math.min(1, Math.max(0.45, fillW * invBaseW));
                  ctx.strokeStyle = '#000000';
                  ctx.lineCap = 'butt';
                  ctx.lineWidth = fillW + Math.max(1.5, casingPad * depthRatio);
                  ctx.stroke();
                }
                if (drawFillPass) {
                  ctx.strokeStyle = strokeStyle;
                  ctx.lineCap = 'round';
                  ctx.lineWidth = fillW;
                  ctx.stroke();
                }
                buf.length = 0;
              }
              akt3DActiveKeys.length = 0;
            }
          };

          drawBasemapElev = (elev: RoadElevation) => {
            if ((liveElevMask & (1 << elev)) === 0) return;
            const isCasingElev = elev === ROAD_ELEV_BRIDGE || elev === ROAD_ELEV_UPPER;
            const isTunnelElev = elev === ROAD_ELEV_TUNNEL;
            const alphaMult = isTunnelElev ? 0.55 : 1;

            ctx.save();
            if (isPerspective3D) {
              ctx.beginPath();
              ctx.rect(0, horizonY, displayW, Math.max(0, tailEnd - horizonY));
              ctx.clip();
            }

            ctx.lineJoin = 'round';
            ctx.setLineDash(isTunnelElev ? [6 * dashScale, 4 * dashScale] : []);
            if (isCasingElev) {
              if (showMinorRoads) {
                drawLiveTier(2, elev, tier2Color, flatTier2Width, 150, true, alphaMult, 'casing');
              }
              drawLiveTier(1, elev, tier1Color, flatTier1Width, 0, true, alphaMult, 'casing');
              drawLiveTier(0, elev, tier0Color, flatTier0Width, 0, true, alphaMult, 'casing');
              if (showMinorRoads) {
                drawLiveTier(2, elev, tier2Color, flatTier2Width, 150, true, alphaMult, 'fill');
              }
              drawLiveTier(1, elev, tier1Color, flatTier1Width, 0, true, alphaMult, 'fill');
              drawLiveTier(0, elev, tier0Color, flatTier0Width, 0, true, alphaMult, 'fill');
            } else {
              if (showMinorRoads) {
                drawLiveTier(2, elev, tier2Color, flatTier2Width, 150, false, alphaMult);
              }
              drawLiveTier(1, elev, tier1Color, flatTier1Width, 0, false, alphaMult);
              drawLiveTier(0, elev, tier0Color, flatTier0Width, 0, false, alphaMult);
            }
            ctx.restore();
          };

          drawLandLayer = () => {
            const isMonoTheme = activeThemeKey === 'monochrome';
            const waterColor = isMonoTheme ? 'rgb(20, 20, 20)' : '#0D1F2D';
            const parkColor = isMonoTheme ? 'rgb(14, 14, 14)' : '#0F1D14';
            const railColor = isMonoTheme ? 'rgb(52, 52, 52)' : '#262B33';
            const behindYScale = 1.0 - 0.25 * sinTilt;

            const projectTilePt = (baseE: number, baseN: number, stepE: number, stepN: number, qx: number, qy: number): [number, number] => {
              const eastM = baseE + qx * stepE;
              const northM = baseN + qy * stepN;
              const dx = eastM * cosH - northM * sinH;
              const dy = eastM * sinH + northM * cosH;
              if (isPerspective3D && dy >= 0) {
                const depth = 1.0 + (dy / 40.0) * sinTilt;
                return [centerX + (dx * pxPerMeter) / depth, riderY - (dy * pxPerMeter * cosTiltHalf) / depth];
              }
              return [centerX + dx * pxPerMeter, riderY - dy * pxPerMeter * (isPerspective3D ? behindYScale : 1)];
            };

            ctx.save();
            if (isPerspective3D) {
              ctx.beginPath();
              ctx.rect(0, horizonY, displayW, Math.max(0, tailEnd - horizonY));
              ctx.clip();
            }

            // Pass 0: water fills, Pass 1: park fills, Pass 2: rail dashed lines
            for (const kind of [0, 1, 2]) {
              let started = false;
              ctx.beginPath();
              for (let tIdx = 0; tIdx < cachedTiles.length; tIdx++) {
                const land = cachedTiles[tIdx].land;
                if (!land || land.length === 0) continue;
                const bounds = cachedBounds[tIdx];
                const baseE = (bounds.minLng - centerLng) * metersPerDegLng;
                const baseN = (bounds.minLat - centerLat) * metersPerDegLat;
                const stepE = ((bounds.maxLng - bounds.minLng) / 65535) * metersPerDegLng;
                const stepN = ((bounds.maxLat - bounds.minLat) / 65535) * metersPerDegLat;
                for (let f = 0; f < land.length; f++) {
                  const feat = land[f];
                  if (feat.kind !== kind || feat.points.length < (kind === 2 ? 2 : 3)) continue;
                  const [x0, y0] = projectTilePt(baseE, baseN, stepE, stepN, feat.points[0][0], feat.points[0][1]);
                  ctx.moveTo(x0, y0);
                  for (let p = 1; p < feat.points.length; p++) {
                    const [xp, yp] = projectTilePt(baseE, baseN, stepE, stepN, feat.points[p][0], feat.points[p][1]);
                    ctx.lineTo(xp, yp);
                  }
                  if (kind !== 2) ctx.closePath();
                  started = true;
                }
              }
              if (!started) continue;
              if (kind === 0) {
                ctx.fillStyle = waterColor;
                ctx.fill();
              } else if (kind === 1) {
                ctx.fillStyle = parkColor;
                ctx.fill();
              } else {
                ctx.strokeStyle = railColor;
                ctx.lineWidth = Math.max(1.2, 1.8 * uiScale);
                ctx.setLineDash([4 * dashScale, 4 * dashScale]);
                ctx.stroke();
                ctx.setLineDash([]);
              }
            }
            ctx.restore();
          };
        }
      }
    }

    // Active Route Elevation Setup
    const rawRouteElevs = !isDummyPreview ? spatial.routeSegmentElevations : undefined;
    const routeSegCount = Math.max(0, routePoints.length - 1);
    const hasValidRouteElevs = Boolean(rawRouteElevs && rawRouteElevs.length === routeSegCount);
    let routeElevMask = 0;
    let isAllGroundRoute = true;
    if (!isCompassView && hasRoute && routeSegCount > 0) {
      if (hasValidRouteElevs && rawRouteElevs) {
        for (let i = 0; i < routeSegCount; i++) {
          const e = rawRouteElevs[i] ?? ROAD_ELEV_GROUND;
          routeElevMask |= 1 << e;
          if (e !== ROAD_ELEV_GROUND) isAllGroundRoute = false;
        }
      } else {
        routeElevMask = 1 << ROAD_ELEV_GROUND;
      }
    }

    const gradCenterY = isPerspective3D ? riderY : centerY;
    const gradRadius = Math.max(10, radius * 0.95);
    const getRouteGradient = (targetCtx: CanvasRenderingContext2D, isOffscreen: boolean) => {
      const cached = isOffscreen ? gradientCache!.routeGradOffscreen : gradientCache!.routeGradMain;
      if (cached) return cached;
      const grad = targetCtx.createRadialGradient(centerX, gradCenterY, 4, centerX, gradCenterY, gradRadius);
      grad.addColorStop(0.0, activeThemePalette.routeSolid);
      grad.addColorStop(0.40, activeThemePalette.routeSolid);
      grad.addColorStop(0.70, activeThemePalette.routeFade);
      grad.addColorStop(0.88, 'rgba(255, 255, 255, 0.20)');
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      if (isOffscreen) {
        gradientCache!.routeGradOffscreen = grad;
      } else {
        gradientCache!.routeGradMain = grad;
      }
      return grad;
    };

    const applyRouteOffscreenFade = (rCtx: CanvasRenderingContext2D) => {
      rCtx.globalCompositeOperation = 'destination-out';
      if (tailEnd > tailStart) {
        if (!gradientCache!.tailFadeGrad) {
          const g = rCtx.createLinearGradient(0, tailStart, 0, tailEnd);
          g.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
          g.addColorStop(0.45, 'rgba(0, 0, 0, 0.35)');
          g.addColorStop(1.0, 'rgba(0, 0, 0, 1.0)');
          gradientCache!.tailFadeGrad = g;
        }
        rCtx.fillStyle = gradientCache!.tailFadeGrad;
        rCtx.fillRect(0, tailStart, displayW, tailEnd - tailStart);
      }
      if (displayH > tailEnd) {
        rCtx.fillStyle = 'rgba(0, 0, 0, 1.0)';
        rCtx.fillRect(0, tailEnd, displayW, displayH - tailEnd);
      }
    };

    const drawRouteElev = (elev: RoadElevation, xrayAlpha?: number) => {
      if (isCompassView || !hasRoute || !Number.isFinite(radius) || radius <= 0) return;
      if ((routeElevMask & (1 << elev)) === 0) return;
      const isXray = xrayAlpha !== undefined;
      const xrayScale = isXray ? xrayAlpha : 1;

      // Fast path: all-ground route preserves exact offscreen 3D fade & 2D single-path rendering
      if (isAllGroundRoute && elev === ROAD_ELEV_GROUND) {
        if (isPerspective3D) {
          if (!routeLayerCanvas && typeof document !== 'undefined') {
            routeLayerCanvas = document.createElement('canvas');
            routeLayerCtx = routeLayerCanvas.getContext('2d');
          }
          const rCtx = routeLayerCtx;
          const denom = Math.max(1, riderY - horizonY);
          const fadeBand = horizonFadeBand;

          if (rCtx && routeLayerCanvas) {
            if (routeLayerCanvas.width !== canvasEl.width || routeLayerCanvas.height !== canvasEl.height) {
              routeLayerCanvas.width = canvasEl.width;
              routeLayerCanvas.height = canvasEl.height;
            }
            rCtx.setTransform(1, 0, 0, 1, 0, 0);
            rCtx.clearRect(0, 0, routeLayerCanvas.width, routeLayerCanvas.height);
            rCtx.save();
            rCtx.scale(dpr, dpr);

            rCtx.beginPath();
            rCtx.rect(0, horizonY, displayW, Math.max(0, displayH - horizonY));
            rCtx.clip();

            rCtx.strokeStyle = getRouteGradient(rCtx, true);
            rCtx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
            rCtx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;

            let activeQW = -1;
            let hasPath = false;
            let lastEndX = NaN;
            let lastEndY = NaN;
            for (let i = 0; i < routePoints.length - 1; i++) {
              const p0 = routePoints[i];
              const p1 = routePoints[i + 1];
              if (p0.y < horizonY && p1.y < horizonY) continue;
              const midY = (p0.y + p1.y) * 0.5;
              const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
              const segW = roadWidthPx * (0.45 + 0.55 * t);
              const qW = Math.max(1, Math.round(segW * 2));
              if (qW !== activeQW) {
                if (hasPath) rCtx.stroke();
                activeQW = qW;
                rCtx.lineWidth = qW * 0.5;
                rCtx.beginPath();
                hasPath = false;
                lastEndX = NaN;
              }
              if (!hasPath || p0.x !== lastEndX || p0.y !== lastEndY) {
                rCtx.moveTo(p0.x, p0.y);
              }
              rCtx.lineTo(p1.x, p1.y);
              lastEndX = p1.x;
              lastEndY = p1.y;
              hasPath = true;
            }
            if (hasPath) rCtx.stroke();

            applyRouteOffscreenFade(rCtx);
            rCtx.restore();

            ctx.save();
            if (xrayScale < 1) ctx.globalAlpha = xrayScale;
            ctx.drawImage(routeLayerCanvas, 0, 0, displayW, displayH);
            ctx.restore();
          } else {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, horizonY, displayW, Math.max(0, displayH - horizonY));
            ctx.clip();
            ctx.strokeStyle = getRouteGradient(ctx, false);
            ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
            ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;
            for (let i = 0; i < routePoints.length - 1; i++) {
              const p0 = routePoints[i];
              const p1 = routePoints[i + 1];
              if (p0.y < horizonY && p1.y < horizonY) continue;
              const midY = (p0.y + p1.y) * 0.5;
              const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
              const tailFadeT = tailEnd <= tailStart
                ? (midY >= tailStart ? 0 : 1)
                : Math.min(1, Math.max(0, (tailEnd - midY) / (tailEnd - tailStart)));
              ctx.globalAlpha = tailFadeT * xrayScale;
              ctx.lineWidth = roadWidthPx * (0.45 + 0.55 * t);
              ctx.beginPath();
              ctx.moveTo(p0.x, p0.y);
              ctx.lineTo(p1.x, p1.y);
              ctx.stroke();
            }
            ctx.restore();
          }
        } else {
          ctx.save();
          if (xrayScale < 1) ctx.globalAlpha = xrayScale;
          ctx.strokeStyle = getRouteGradient(ctx, false);
          ctx.lineWidth = roadWidthPx;
          ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
          ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;
          ctx.beginPath();
          ctx.moveTo(routePoints[0].x, routePoints[0].y);
          for (let i = 1; i < routePoints.length; i++) {
            ctx.lineTo(routePoints[i].x, routePoints[i].y);
          }
          ctx.stroke();
          ctx.restore();
        }
        return;
      }

      // Mixed / Non-ground elevation route rendering
      const isCasingElev = !isXray && (elev === ROAD_ELEV_BRIDGE || elev === ROAD_ELEV_UPPER);
      const isTunnelElev = elev === ROAD_ELEV_TUNNEL;
      const alphaMult = (isTunnelElev ? 0.55 : 1) * xrayScale;
      const tunnelDash = [8 * dashScale, 6 * dashScale];

      if (isPerspective3D) {
        if (!routeLayerCanvas && typeof document !== 'undefined') {
          routeLayerCanvas = document.createElement('canvas');
          routeLayerCtx = routeLayerCanvas.getContext('2d');
        }
        const rCtx = routeLayerCtx;
        const denom = Math.max(1, riderY - horizonY);
        const fadeBand = horizonFadeBand;

        const stroke3DElevSegs = (
          targetCtx: CanvasRenderingContext2D,
          isOffscreen: boolean,
          isCasing: boolean,
          applyAlphaFade: boolean
        ) => {
          targetCtx.strokeStyle = isCasing ? '#000000' : getRouteGradient(targetCtx, isOffscreen);
          targetCtx.lineCap = isCasing ? 'butt' : HUD_THEME.ROUTE_LINE_CAP;
          targetCtx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;
          targetCtx.setLineDash(!isCasing && isTunnelElev ? tunnelDash : []);

          let dashAcc = 0;
          for (let i = 0; i < routeSegCount; i++) {
            const segElev = (hasValidRouteElevs && rawRouteElevs ? rawRouteElevs[i] : ROAD_ELEV_GROUND) ?? ROAD_ELEV_GROUND;
            if (segElev !== elev) {
              dashAcc = 0;
              continue;
            }
            const p0 = routePoints[i];
            const p1 = routePoints[i + 1];
            const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            if (p0.y < horizonY && p1.y < horizonY) {
              dashAcc += segLen;
              continue;
            }
            const midY = (p0.y + p1.y) * 0.5;
            const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
            const segW = roadWidthPx * (0.45 + 0.55 * t);
            const segPad = isCasing ? Math.max(1.5, casingPad * (0.42 + 0.58 * t)) : 0;
            if (applyAlphaFade) {
              const tailFadeT = tailEnd <= tailStart
                ? (midY >= tailStart ? 0 : 1)
                : Math.min(1, Math.max(0, (tailEnd - midY) / (tailEnd - tailStart)));
              targetCtx.globalAlpha = tailFadeT * alphaMult;
            }
            if (!isCasing && isTunnelElev) {
              targetCtx.lineDashOffset = -dashAcc;
            }
            targetCtx.lineWidth = segW + segPad;
            targetCtx.beginPath();
            targetCtx.moveTo(p0.x, p0.y);
            targetCtx.lineTo(p1.x, p1.y);
            targetCtx.stroke();
            dashAcc += segLen;
          }
          targetCtx.lineDashOffset = 0;
          targetCtx.setLineDash([]);
        };

        if (rCtx && routeLayerCanvas) {
          if (routeLayerCanvas.width !== canvasEl.width || routeLayerCanvas.height !== canvasEl.height) {
            routeLayerCanvas.width = canvasEl.width;
            routeLayerCanvas.height = canvasEl.height;
          }
          rCtx.setTransform(1, 0, 0, 1, 0, 0);
          rCtx.clearRect(0, 0, routeLayerCanvas.width, routeLayerCanvas.height);
          rCtx.save();
          rCtx.scale(dpr, dpr);

          rCtx.beginPath();
          rCtx.rect(0, horizonY, displayW, Math.max(0, displayH - horizonY));
          rCtx.clip();

          if (isCasingElev) {
            stroke3DElevSegs(rCtx, true, true, false);
          }
          stroke3DElevSegs(rCtx, true, false, false);

          applyRouteOffscreenFade(rCtx);
          rCtx.restore();

          ctx.save();
          if (alphaMult < 1) ctx.globalAlpha = alphaMult;
          ctx.drawImage(routeLayerCanvas, 0, 0, displayW, displayH);
          ctx.restore();
        } else {
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, horizonY, displayW, Math.max(0, displayH - horizonY));
          ctx.clip();
          if (isCasingElev) {
            stroke3DElevSegs(ctx, false, true, true);
          }
          stroke3DElevSegs(ctx, false, false, true);
          ctx.restore();
        }
      } else {
        const stroke2DElevRuns = (
          strokeStyle: string | CanvasGradient,
          lineWidth: number,
          lineCap: CanvasLineCap,
          dashPattern: number[],
          alpha: number
        ) => {
          ctx.save();
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = lineWidth;
          ctx.lineCap = lineCap;
          ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;
          ctx.setLineDash(dashPattern);
          if (alpha < 1) ctx.globalAlpha = alpha;
          ctx.beginPath();
          let inRun = false;
          let hasSegment = false;
          for (let i = 0; i < routeSegCount; i++) {
            const segElev = (hasValidRouteElevs && rawRouteElevs ? rawRouteElevs[i] : ROAD_ELEV_GROUND) ?? ROAD_ELEV_GROUND;
            if (segElev === elev) {
              if (!inRun) {
                ctx.moveTo(routePoints[i].x, routePoints[i].y);
                inRun = true;
              }
              ctx.lineTo(routePoints[i + 1].x, routePoints[i + 1].y);
              hasSegment = true;
            } else {
              inRun = false;
            }
          }
          if (hasSegment) ctx.stroke();
          ctx.restore();
        };

        if (isCasingElev) {
          stroke2DElevRuns('#000000', roadWidthPx + casingPad, 'butt', [], 1);
          stroke2DElevRuns(getRouteGradient(ctx, false), roadWidthPx, HUD_THEME.ROUTE_LINE_CAP, [], alphaMult);
        } else if (isTunnelElev) {
          stroke2DElevRuns(getRouteGradient(ctx, false), roadWidthPx, HUD_THEME.ROUTE_LINE_CAP, tunnelDash, alphaMult);
        } else {
          stroke2DElevRuns(getRouteGradient(ctx, false), roadWidthPx, HUD_THEME.ROUTE_LINE_CAP, [], alphaMult);
        }
      }
    };

    // Interleaved Layer 0-3: Land (water/parks/rail), Tunnel Basemap (0), Tunnel Route (0), Ground Basemap (1)
    if (!isCompassView) {
      drawLandLayer();
      drawBasemapElev(ROAD_ELEV_TUNNEL);
      drawRouteElev(ROAD_ELEV_TUNNEL);
      drawBasemapElev(ROAD_ELEV_GROUND);
    }

    // 3. Ghost Road Branches: Crossroads (Outline)
    if (!isCompassView && config.showGhostRoads !== false && !(isFlatMap && anyTileCached)) {
      if (isDummyPreview) {
        ctx.save();
        ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
        ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;

        // Dummy branch 1: right side street branching from (-2.0m, 18.0m) to (32m, 22m)
        const b1Start = meterToPx(-2.0, 18.0);
        const b1Mid = meterToPx(14.0, 20.0);
        const b1End = meterToPx(32.0, 22.0);

        {
          const curvePts = sampleQuadCurve(b1Start, b1Mid, b1End, 12);
          const edgeWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
          const edges = getDualEdgePolylines(curvePts, edgeWidth);

          if (edges) {
            // Pass 1: Semi-transparent solid road fill
            ctx.setLineDash([]);
            const bodyGrad = ctx.createLinearGradient(b1Start.x, b1Start.y, b1End.x, b1End.y);
            bodyGrad.addColorStop(0.0, 'rgba(148, 163, 184, 0.22)');
            bodyGrad.addColorStop(0.5, 'rgba(148, 163, 184, 0.08)');
            bodyGrad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');

            ctx.beginPath();
            ctx.moveTo(edges.left[0].x, edges.left[0].y);
            for (let i = 1; i < edges.left.length; i++) ctx.lineTo(edges.left[i].x, edges.left[i].y);
            for (let i = edges.right.length - 1; i >= 0; i--) ctx.lineTo(edges.right[i].x, edges.right[i].y);
            ctx.closePath();
            ctx.fillStyle = bodyGrad;
            ctx.fill();

            // Pass 2: Left outer curb outline
            const outlineGrad = ctx.createLinearGradient(b1Start.x, b1Start.y, b1End.x, b1End.y);
            outlineGrad.addColorStop(0.0, 'rgba(148, 163, 184, 0.85)');
            outlineGrad.addColorStop(0.45, 'rgba(148, 163, 184, 0.40)');
            outlineGrad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');

            ctx.lineWidth = 1.2;
            ctx.strokeStyle = outlineGrad;

            ctx.beginPath();
            ctx.moveTo(edges.left[0].x, edges.left[0].y);
            for (let i = 1; i < edges.left.length; i++) ctx.lineTo(edges.left[i].x, edges.left[i].y);
            ctx.stroke();

            // Pass 3: Right outer curb outline
            ctx.beginPath();
            ctx.moveTo(edges.right[0].x, edges.right[0].y);
            for (let i = 1; i < edges.right.length; i++) ctx.lineTo(edges.right[i].x, edges.right[i].y);
            ctx.stroke();
          }
        }

        // Dummy branch 2: left side street branching from (-11.0m, 40.0m) to (-42m, 44m)
        const b2Start = meterToPx(-11.0, 40.0);
        const b2Mid = meterToPx(-26.0, 42.0);
        const b2End = meterToPx(-42.0, 44.0);

        {
          const curvePts = sampleQuadCurve(b2Start, b2Mid, b2End, 12);
          const edgeWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
          const edges = getDualEdgePolylines(curvePts, edgeWidth);

          if (edges) {
            // Pass 1: Semi-transparent solid road fill
            ctx.setLineDash([]);
            const bodyGrad = ctx.createLinearGradient(b2Start.x, b2Start.y, b2End.x, b2End.y);
            bodyGrad.addColorStop(0.0, 'rgba(148, 163, 184, 0.22)');
            bodyGrad.addColorStop(0.5, 'rgba(148, 163, 184, 0.08)');
            bodyGrad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');

            ctx.beginPath();
            ctx.moveTo(edges.left[0].x, edges.left[0].y);
            for (let i = 1; i < edges.left.length; i++) ctx.lineTo(edges.left[i].x, edges.left[i].y);
            for (let i = edges.right.length - 1; i >= 0; i--) ctx.lineTo(edges.right[i].x, edges.right[i].y);
            ctx.closePath();
            ctx.fillStyle = bodyGrad;
            ctx.fill();

            // Pass 2: Left outer curb outline
            const outlineGrad = ctx.createLinearGradient(b2Start.x, b2Start.y, b2End.x, b2End.y);
            outlineGrad.addColorStop(0.0, 'rgba(148, 163, 184, 0.85)');
            outlineGrad.addColorStop(0.45, 'rgba(148, 163, 184, 0.40)');
            outlineGrad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');

            ctx.lineWidth = 1.2;
            ctx.strokeStyle = outlineGrad;

            ctx.beginPath();
            ctx.moveTo(edges.left[0].x, edges.left[0].y);
            for (let i = 1; i < edges.left.length; i++) ctx.lineTo(edges.left[i].x, edges.left[i].y);
            ctx.stroke();

            // Pass 3: Right outer curb outline
            ctx.beginPath();
            ctx.moveTo(edges.right[0].x, edges.right[0].y);
            for (let i = 1; i < edges.right.length; i++) ctx.lineTo(edges.right[i].x, edges.right[i].y);
            ctx.stroke();
          }
        }

        ctx.restore();
      } else if (ghostBranches.length > 0) {
        ctx.save();
        if (isPerspective3D) {
          ctx.beginPath();
          ctx.rect(0, horizonY, displayW, Math.max(0, tailEnd - horizonY));
          ctx.clip();
        }
        ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
        ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;

        for (const branch of ghostBranches) {
          const pts = branch.points;
          if (!pts || pts.length < 2) continue;

          const startX = pts[0].x * scale;
          const startY = pts[0].y * scale;
          let endX = pts[pts.length - 1].x * scale;
          let endY = pts[pts.length - 1].y * scale;

          if (!Number.isFinite(startX) || !Number.isFinite(startY) || !Number.isFinite(endX) || !Number.isFinite(endY)) {
            continue;
          }

          // Lock ghost branch fade to its junction anchor on the main route so it never floats orphaned
          const anchorAlpha = getPerspectiveFadeAlpha(startY);
          if (anchorAlpha < 0.04) continue;
          const endAlpha = getPerspectiveFadeAlpha(endY);
          ctx.globalAlpha = Math.min(anchorAlpha, Math.max(anchorAlpha * 0.25, (anchorAlpha + endAlpha) * 0.5));

          if (Math.abs(startX - endX) < 0.001 && Math.abs(startY - endY) < 0.001) {
            endX += 0.01;
          }

          {
            const canvasPts = pts.map((p) => ({ x: p.x * scale, y: p.y * scale }));
            const edgeWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
            const edges = getDualEdgePolylines(canvasPts, edgeWidth);

            if (edges) {
              // Pass 1: Semi-transparent solid road fill
              ctx.setLineDash([]);
              const bodyGrad = ctx.createLinearGradient(startX, startY, endX, endY);
              bodyGrad.addColorStop(0.0, 'rgba(148, 163, 184, 0.22)');
              bodyGrad.addColorStop(0.5, 'rgba(148, 163, 184, 0.08)');
              bodyGrad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');

              ctx.beginPath();
              ctx.moveTo(edges.left[0].x, edges.left[0].y);
              for (let i = 1; i < edges.left.length; i++) ctx.lineTo(edges.left[i].x, edges.left[i].y);
              for (let i = edges.right.length - 1; i >= 0; i--) ctx.lineTo(edges.right[i].x, edges.right[i].y);
              ctx.closePath();
              ctx.fillStyle = bodyGrad;
              ctx.fill();

              // Pass 2: Left outer curb outline
              const outlineGrad = ctx.createLinearGradient(startX, startY, endX, endY);
              outlineGrad.addColorStop(0.0, 'rgba(148, 163, 184, 0.85)');
              outlineGrad.addColorStop(0.45, 'rgba(148, 163, 184, 0.40)');
              outlineGrad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');

              ctx.lineWidth = 1.2;
              ctx.strokeStyle = outlineGrad;

              ctx.beginPath();
              ctx.moveTo(edges.left[0].x, edges.left[0].y);
              for (let i = 1; i < edges.left.length; i++) ctx.lineTo(edges.left[i].x, edges.left[i].y);
              ctx.stroke();

              // Pass 3: Right outer curb outline
              ctx.beginPath();
              ctx.moveTo(edges.right[0].x, edges.right[0].y);
              for (let i = 1; i < edges.right.length; i++) ctx.lineTo(edges.right[i].x, edges.right[i].y);
              ctx.stroke();
            }
          }
        }
        ctx.restore();
      }
    }

    // 3.5. Live Breadcrumbs Trail (Recorded Path History - ONLY in Compass / Off-Road Mode)
    if (config.navigationMode === 'compass' && $breadcrumbs && $breadcrumbs.length > 1 && $telemetry.currentLocation) {
      const curLoc = $telemetry.currentLocation;
      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
      ctx.lineWidth = Math.max(1.8, roadWidthPx * 0.45);
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < $breadcrumbs.length; i++) {
        const bPt = $breadcrumbs[i];
        if (Math.abs(bPt.lat - curLoc.lat) > 0.002 || Math.abs(bPt.lng - curLoc.lng) > 0.002) {
          continue;
        }
        const dist = GeoMath.calculateDistance(curLoc, bPt);
        if (dist > 150) continue;
        const bearing = GeoMath.calculateBearing(curLoc, bPt);
        const relAngle = ((bearing - ($telemetry.heading || 0) + 360) % 360) * Math.PI / 180;
        const dx = dist * Math.sin(relAngle);
        const dy = dist * Math.cos(relAngle);
        let bx: number;
        let by: number;
        if (is3D && tiltDeg > 0) {
          if (dy >= 0) {
            const depth = 1.0 + (dy / 40.0) * sinTilt;
            bx = centerX + (dx * scaleFactor * uiScale) / depth;
            by = riderY - (dy * scaleFactor * uiScale * cosTiltHalf) / depth;
          } else {
            bx = centerX + dx * scaleFactor * uiScale;
            by = riderY - dy * scaleFactor * uiScale * (1.0 - 0.25 * sinTilt);
          }
        } else {
          bx = centerX + dx * scaleFactor * uiScale;
          by = centerY - dy * scaleFactor * uiScale;
        }
        if (!started) {
          ctx.moveTo(bx, by);
          started = true;
        } else {
          ctx.lineTo(bx, by);
        }
      }
      if (started) ctx.stroke();
      ctx.restore();
    }

    // 3.8. Off-Road Direct Waypoint Line of Sight Vector (Compass Mode & Compass Recovery)
    if (isCompassView && compassTarget && $telemetry.currentLocation) {
      const dest = compassTarget;
      if (dest.lat !== 0) {
        const targetBearing = GeoMath.calculateBearing($telemetry.currentLocation, dest);
        const targetDistM = GeoMath.calculateDistance($telemetry.currentLocation, dest);
        const relDeg = (targetBearing - ($telemetry.heading || 0) + 360) % 360;
        const rad = (relDeg * Math.PI) / 180;

        if (targetDistM > 2 && isPerspective3D && horizonY > 0) {
          const relSigned = ((relDeg + 180) % 360) - 180;
          const absRel = Math.abs(relSigned);

          // Exact bearing point on the 3D curved horizon skyline (matches section 5)
          const nx = Math.max(-1, Math.min(1, relSigned / 65));
          const hx = centerX + nx * (displayW * 0.37);
          const hy = horizonY + (displayH * 0.04) * nx * nx;

          // Outer bezel pointer base point
          const ptrR = radius - 4;
          const bx = centerX + Math.sin(rad) * ptrR;
          const by = centerY - Math.cos(rad) * ptrR;

          // Smoothly blend far endpoint from horizon skyline to outer bezel across 58°..72°
          let wBezel = 0;
          if (absRel >= 72) {
            wBezel = 1;
          } else if (absRel > 58) {
            const s = (absRel - 58) / 14;
            wBezel = s * s * (3 - 2 * s);
          }
          const farX = hx + (bx - hx) * wBezel;
          const farY = hy + (by - hy) * wBezel;

          // Projective distance range uStart..uEnd using D0 = 40 / max(0.25, sinTilt)
          const maxRayM = Math.min(380, targetDistM);
          const d0 = 40 / Math.max(0.25, sinTilt);
          const uStart = Math.min(0.14, 6 / (6 + d0));
          const uEnd = maxRayM / (maxRayM + d0);

          const steps = 8;
          const rayPts: { x: number; y: number }[] = [];
          for (let i = 0; i <= steps; i++) {
            const frac = i / steps;
            const u = uStart + (uEnd - uStart) * (1 - Math.pow(1 - frac, 1.35));
            const sx = centerX + (farX - centerX) * u;
            const sy = riderY + (farY - riderY) * u;
            rayPts.push({ x: sx, y: sy });
          }

          ctx.save();
          ctx.beginPath();
          ctx.rect(0, horizonY, displayW, Math.max(0, tailEnd - horizonY));
          ctx.clip();
          ctx.lineCap = 'round';
          ctx.setLineDash([]);

          const denom = Math.max(1, riderY - horizonY);
          for (let i = 0; i < rayPts.length - 1; i++) {
            const p0 = rayPts[i];
            const p1 = rayPts[i + 1];
            const midY = (p0.y + p1.y) * 0.5;
            const fade = getPerspectiveFadeAlpha(midY);
            if (fade <= 0) continue;

            const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
            ctx.lineWidth = Math.max(1.0, 2.6 * (0.38 + 0.62 * t));
            ctx.strokeStyle = `rgba(0, 230, 118, ${(0.76 * fade * fade).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p0.x + (p1.x - p0.x) * 0.72, p0.y + (p1.y - p0.y) * 0.72);
            ctx.stroke();
          }

          // Draw green target pin dot when destination is within visible range
          if (targetDistM <= 380 && rayPts.length > 0) {
            const endPt = rayPts[rayPts.length - 1];
            const endFade = getPerspectiveFadeAlpha(endPt.y);
            if (endFade > 0.08) {
              const tEnd = Math.min(1, Math.max(0, (endPt.y - horizonY) / denom));
              const dotR = Math.max(2.5, 5.0 * (0.45 + 0.55 * tEnd));
              ctx.fillStyle = `rgba(0, 230, 118, ${(0.95 * endFade).toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(endPt.x, endPt.y, dotR, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        } else if (targetDistM > 2) {
          const startY = is3D ? riderY : centerY;
          const ptrX = centerX + Math.sin(rad) * (radius - 4);
          const ptrY = centerY - Math.cos(rad) * (radius - 4);
          const vx = ptrX - centerX;
          const vy = ptrY - startY;
          const maxLen = Math.hypot(vx, vy);
          const worldPx = targetDistM * scaleFactor * scale;
          const drawLen = Math.min(maxLen - 8, worldPx);

          if (drawLen > 14 && maxLen > 18) {
            const t0 = 12 / maxLen;
            const t1 = drawLen / maxLen;
            const x0 = centerX + vx * t0;
            const y0 = startY + vy * t0;
            const x1 = centerX + vx * t1;
            const y1 = startY + vy * t1;

            ctx.save();
            const rayGrad = ctx.createLinearGradient(x0, y0, x1, y1);
            rayGrad.addColorStop(0, 'rgba(0, 230, 118, 0.22)');
            rayGrad.addColorStop(1, 'rgba(0, 230, 118, 0.78)');
            ctx.strokeStyle = rayGrad;
            ctx.lineWidth = 2;
            ctx.lineCap = 'round';
            ctx.setLineDash([5, 5]);
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();
            if (worldPx < maxLen - 8) {
              ctx.fillStyle = '#00e676';
              ctx.beginPath();
              ctx.arc(x1, y1, 4, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }
        }
      }
    }

    // 4. Interleaved Layers 5-9: Ground Route (1), Bridge Basemap/X-Ray/Route (2), Upper Flyover Basemap/X-Ray/Route (3)
    if (!isCompassView) {
      const hasBridgeBasemap = (basemapElevMask & (1 << ROAD_ELEV_BRIDGE)) !== 0;
      const hasUpperBasemap = (basemapElevMask & (1 << ROAD_ELEV_UPPER)) !== 0;

      drawRouteElev(ROAD_ELEV_GROUND);
      drawBasemapElev(ROAD_ELEV_BRIDGE);
      if (hasBridgeBasemap) {
        drawRouteElev(ROAD_ELEV_TUNNEL, 0.45);
        drawRouteElev(ROAD_ELEV_GROUND, 0.45);
      }
      drawRouteElev(ROAD_ELEV_BRIDGE);
      drawBasemapElev(ROAD_ELEV_UPPER);
      if (hasUpperBasemap) {
        drawRouteElev(ROAD_ELEV_TUNNEL, 0.45);
        drawRouteElev(ROAD_ELEV_GROUND, 0.45);
        drawRouteElev(ROAD_ELEV_BRIDGE, 0.45);
      }
      drawRouteElev(ROAD_ELEV_UPPER);

      // Subtle mid-waypoint (hollow ring) & destination (double-ring bullseye) markers within ~450 m
      const navRoute = $recoveryState.approachRoute ? null : $currentRoute;
      if (navRoute && $telemetry.currentLocation) {
        let refLoc = $telemetry.currentLocation;
        let refHeadingDeg = $telemetry.heading || 0;
        if ($lookAheadOffset > 0 && navRoute.points.length >= 2) {
          const cur = $telemetry.currentLocation;
          const cosLatLook = Math.cos((cur.lat * Math.PI) / 180);
          let laNearest = 0;
          let minDSq = Infinity;
          for (let i = 0; i < navRoute.points.length; i++) {
            const pt = navRoute.points[i];
            const dLat = pt.lat - cur.lat;
            const dLng = (pt.lng - cur.lng) * cosLatLook;
            const dSq = dLat * dLat + dLng * dLng;
            if (dSq < minDSq) {
              minDSq = dSq;
              laNearest = i;
            }
          }
          const laPos = GeoMath.findLookAheadPosition(navRoute.points, laNearest, $lookAheadOffset);
          if (laPos) {
            refLoc = laPos.location;
            refHeadingDeg = laPos.bearing;
          }
        }
        const projMarker = (pt: { lat: number; lng: number }): { x: number; y: number; dist: number } | null => {
          const dist = GeoMath.calculateDistance(refLoc, pt);
          if (!Number.isFinite(dist) || dist > 450) return null;
          const relRad = ((GeoMath.calculateBearing(refLoc, pt) - refHeadingDeg) * Math.PI) / 180;
          const dx = dist * Math.sin(relRad);
          const dy = dist * Math.cos(relRad);
          let mx: number;
          let my: number;
          if (isPerspective3D && tiltDeg > 0) {
            if (dy >= 0) {
              const depth = 1.0 + (dy / 40.0) * sinTilt;
              mx = centerX + (dx * scaleFactor * uiScale) / depth;
              my = riderY - (dy * scaleFactor * uiScale * cosTiltHalf) / depth;
            } else {
              mx = centerX + dx * scaleFactor * uiScale;
              my = riderY - dy * scaleFactor * uiScale * (1.0 - 0.25 * sinTilt);
            }
          } else {
            mx = centerX + dx * scaleFactor * uiScale;
            my = riderY - dy * scaleFactor * uiScale;
          }
          if (isPerspective3D && horizonY > 0 && my < horizonY + 2) return null;
          if (mx < -16 || mx > displayW + 16 || my < -16 || my > displayH + 16) return null;
          return { x: mx, y: my, dist };
        };

        const rScale = Math.max(0.7, Math.min(1.5, Math.min(displayW, displayH) / 240));
        const liftThemeHex = (hex: string, amount: number): string => {
          const clean = hex.replace('#', '');
          if (clean.length !== 6) return hex;
          const r = parseInt(clean.slice(0, 2), 16);
          const g = parseInt(clean.slice(2, 4), 16);
          const b = parseInt(clean.slice(4, 6), 16);
          const lr = Math.min(255, Math.round(r + (255 - r) * amount));
          const lg = Math.min(255, Math.round(g + (255 - g) * amount));
          const lb = Math.min(255, Math.round(b + (255 - b) * amount));
          return `rgb(${lr}, ${lg}, ${lb})`;
        };
        const wpStroke = liftThemeHex(activeThemePalette.routeSolid, 0.28);
        const destCore = liftThemeHex(activeThemePalette.routeSolid, 0.38);

        if (navRoute.waypoints?.length) {
          for (const wp of navRoute.waypoints) {
            const m = projMarker(wp);
            if (!m) continue;
            ctx.beginPath();
            ctx.arc(m.x, m.y, 5.5 * rScale, 0, Math.PI * 2);
            ctx.fillStyle = '#000000';
            ctx.fill();
            ctx.lineWidth = Math.max(2, 2.2 * rScale);
            ctx.strokeStyle = wpStroke;
            ctx.stroke();
          }
        }
        if (navRoute.destination) {
          const dm = projMarker(navRoute.destination);
          if (dm) {
            ctx.beginPath();
            ctx.arc(dm.x, dm.y, 7 * rScale, 0, Math.PI * 2);
            ctx.fillStyle = '#000000';
            ctx.fill();
            ctx.lineWidth = Math.max(2.2, 2.6 * rScale);
            ctx.strokeStyle = activeThemePalette.routeSolid;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(dm.x, dm.y, 3 * rScale, 0, Math.PI * 2);
            ctx.fillStyle = destCore;
            ctx.fill();
          }
        }
      }
    }

    if (!isCompassView && isPerspective3D && horizonY > 0) {
      const maskHeight = Math.max(10, Math.round(displayH * 0.06));
      const maskGrad = ctx.createLinearGradient(0, horizonY - 2, 0, horizonY + maskHeight);
      maskGrad.addColorStop(0, 'rgba(0, 0, 0, 1)');
      maskGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = maskGrad;
      ctx.fillRect(0, horizonY - 2, displayW, maskHeight + 2);
    }

    ctx.restore(); // Restore clip

    // 5. Outer Bezel Compass Marks (2D) & Curved 3D Horizon Skyline Compass
    // Hidden during Look-Ahead so live vehicle heading doesn't mismatch the future road preview
    if (!isLookAheadActive && Number.isFinite(radius) && radius > 0) {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;
      const headingDeg = $telemetry.heading || 0;
      const headingRad = (headingDeg * Math.PI) / 180;
      const minDim = Math.min(displayW, displayH);
      const northPx = isCube ? Math.max(8, Math.min(11, Math.round(minDim * 0.065))) : 11;
      const cardPx = isCube ? Math.max(7, Math.min(9, Math.round(minDim * 0.05))) : 8;
      const cardinals: Array<{ deg: number; label: string }> = [
        { deg: 0, label: 'N' },
        { deg: 90, label: 'E' },
        { deg: 180, label: 'S' },
        { deg: 270, label: 'W' }
      ];

      ctx.save();
      if (isPerspective3D && horizonY > 0) {
        const halfSpan = isCube ? Math.max(20, Math.min(displayW * 0.44, displayW / 2 - 8)) : displayW * 0.37;
        const curveDrop = displayH * 0.04;
        const fovHalf = 65;

        // 28-segment faint curved horizon baseline
        const segments = 28;
        ctx.strokeStyle = palette.compassTicks;
        ctx.lineWidth = 1;
        for (let s = 0; s < segments; s++) {
          const nx0 = -1 + (2 * s) / segments;
          const nx1 = -1 + (2 * (s + 1)) / segments;
          const nxMid = (nx0 + nx1) * 0.5;
          ctx.globalAlpha = 0.22 * (1 - nxMid * nxMid);
          ctx.beginPath();
          ctx.moveTo(centerX + nx0 * halfSpan, horizonY + curveDrop * nx0 * nx0);
          ctx.lineTo(centerX + nx1 * halfSpan, horizonY + curveDrop * nx1 * nx1);
          ctx.stroke();
        }

        // Scrolling 15° vertical ticks within ±65°
        for (let deg = 0; deg < 360; deg += 15) {
          const rel = ((deg - headingDeg + 540) % 360) - 180;
          if (Math.abs(rel) > fovHalf) continue;
          const nx = rel / fovHalf;
          const tx = centerX + nx * halfSpan;
          const ty = horizonY + curveDrop * nx * nx;
          const tickLen = deg % 90 === 0 ? 7 : deg % 30 === 0 ? 5 : 3;

          ctx.strokeStyle = deg === 0 ? palette.accent : palette.compassTicks;
          ctx.lineWidth = deg % 90 === 0 ? 1.5 : 1;
          ctx.globalAlpha = Math.max(0, 1 - nx * nx);
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(tx, ty - tickLen);
          ctx.stroke();
        }

        // All 4 cardinals (N, E, S, W) with hybrid horizon/bezel placement
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const compassTargetBearing =
          isCompassView && compassTarget && compassTarget.lat !== 0 && $telemetry.currentLocation
            ? GeoMath.calculateBearing($telemetry.currentLocation, compassTarget)
            : null;

        for (const { deg, label } of cardinals) {
          const isNorth = deg === 0;
          const rel = ((deg - headingDeg + 540) % 360) - 180;
          ctx.font = isNorth ? `900 ${northPx}px ${HUD_FONT}` : `800 ${cardPx}px ${HUD_FONT}`;
          ctx.fillStyle = isNorth ? palette.accent : '#94a3b8';

          if (Math.abs(rel) <= 60) {
            const nx = rel / fovHalf;
            const lx = centerX + nx * halfSpan;
            const ly = horizonY + curveDrop * nx * nx - 12;
            ctx.globalAlpha = 0.62 + 0.38 * (1 - nx * nx);
            ctx.fillText(label, lx, ly);
          } else if (!isCube) {
            const rad = (deg * Math.PI) / 180 - headingRad;
            const nearPtr = compassTargetBearing !== null && Math.abs(((deg - compassTargetBearing + 540) % 360) - 180) <= 14;
            const rLabel = radius - (nearPtr ? 18 : 10);
            const lx = centerX + Math.sin(rad) * rLabel;
            const ly = centerY - Math.cos(rad) * rLabel;
            ctx.globalAlpha = nearPtr ? 0.45 : 0.60;
            ctx.fillText(label, lx, ly);
          }
        }
      } else if (isCube) {
        // 2D Rectangular: Top Linear Compass Tape inside the top bezel
        const tapeY = Math.max(9, Math.min(13, Math.round(displayH * 0.055)));
        const halfSpan = Math.max(20, Math.min(displayW * 0.44, displayW / 2 - 8));
        const fovHalf = 65;

        const segments = 20;
        ctx.strokeStyle = palette.compassTicks;
        ctx.lineWidth = 1;
        for (let s = 0; s < segments; s++) {
          const nx0 = -1 + (2 * s) / segments;
          const nx1 = -1 + (2 * (s + 1)) / segments;
          const nxMid = (nx0 + nx1) * 0.5;
          ctx.globalAlpha = 0.22 * (1 - nxMid * nxMid);
          ctx.beginPath();
          ctx.moveTo(centerX + nx0 * halfSpan, tapeY);
          ctx.lineTo(centerX + nx1 * halfSpan, tapeY);
          ctx.stroke();
        }

        // Center heading reference tick/caret
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(centerX, tapeY - 3);
        ctx.lineTo(centerX, tapeY + 1);
        ctx.stroke();

        // Scrolling 15° vertical ticks downward from tapeY within ±65°
        for (let deg = 0; deg < 360; deg += 15) {
          const rel = ((deg - headingDeg + 540) % 360) - 180;
          if (Math.abs(rel) > fovHalf) continue;
          const nx = rel / fovHalf;
          const tx = centerX + nx * halfSpan;
          const tickLen = deg % 90 === 0 ? 6 : deg % 30 === 0 ? 4 : 2.5;

          ctx.strokeStyle = deg === 0 ? palette.accent : palette.compassTicks;
          ctx.lineWidth = deg % 90 === 0 ? 1.5 : 1;
          ctx.globalAlpha = Math.max(0, 1 - nx * nx);
          ctx.beginPath();
          ctx.moveTo(tx, tapeY);
          ctx.lineTo(tx, tapeY + tickLen);
          ctx.stroke();
        }

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const labelY = tapeY + (minDim < 150 ? 10 : 12);
        for (const { deg, label } of cardinals) {
          const rel = ((deg - headingDeg + 540) % 360) - 180;
          if (Math.abs(rel) > 60) continue;
          const isNorth = deg === 0;
          const nx = rel / fovHalf;
          ctx.font = isNorth ? `900 ${northPx}px ${HUD_FONT}` : `800 ${cardPx}px ${HUD_FONT}`;
          ctx.fillStyle = isNorth ? palette.accent : '#94a3b8';
          ctx.globalAlpha = 0.62 + 0.38 * (1 - nx * nx);
          ctx.fillText(label, centerX + nx * halfSpan, labelY);
        }
      } else {
        const compassTargetBearing =
          isCompassView && compassTarget && compassTarget.lat !== 0 && $telemetry.currentLocation
            ? GeoMath.calculateBearing($telemetry.currentLocation, compassTarget)
            : null;
        const cardinalLabels: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let deg = 0; deg < 360; deg += 30) {
          const rad = (deg * Math.PI) / 180 - headingRad;
          const label = cardinalLabels[deg];

          if (label) {
            const isNorth = deg === 0;
            const nearPtr = compassTargetBearing !== null && Math.abs(((deg - compassTargetBearing + 540) % 360) - 180) <= 14;
            const rLabel = radius - (nearPtr ? 18 : 9);
            const lx = centerX + Math.sin(rad) * rLabel;
            const ly = centerY - Math.cos(rad) * rLabel;
            ctx.font = isNorth ? `900 11px ${HUD_FONT}` : `800 8px ${HUD_FONT}`;
            ctx.fillStyle = isNorth ? palette.accent : '#94a3b8';
            ctx.globalAlpha = nearPtr ? 0.50 : (isNorth ? 0.95 : 0.72);
            ctx.fillText(label, lx, ly);
          } else {
            ctx.strokeStyle = palette.compassTicks;
            ctx.lineWidth = HUD_THEME.COMPASS_TICKS_WIDTH;
            ctx.globalAlpha = 0.55;
            const x1 = centerX + Math.sin(rad) * (radius - 1);
            const y1 = centerY - Math.cos(rad) * (radius - 1);
            const x2 = centerX + Math.sin(rad) * (radius - 5);
            const y2 = centerY - Math.cos(rad) * (radius - 5);

            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    // 5.5. Outer Perimeter Compass Waypoint Pointer (Compass Mode & Compass Recovery)
    if (isCompassView && compassTarget && $telemetry.currentLocation) {
      const dest = compassTarget;
      if (dest && dest.lat !== 0) {
        const targetBearing = GeoMath.calculateBearing($telemetry.currentLocation, dest);
        const relDeg = (targetBearing - ($telemetry.heading || 0) + 360) % 360;
        const rad = (relDeg * Math.PI) / 180;

        ctx.save();
        const ptrDist = radius - 4;
        const px = centerX + Math.sin(rad) * ptrDist;
        const py = centerY - Math.cos(rad) * ptrDist;

        ctx.translate(px, py);
        ctx.rotate(rad);
        ctx.fillStyle = '#00e676';
        ctx.beginPath();
        ctx.moveTo(0, -7);
        ctx.lineTo(5, 5);
        ctx.lineTo(-5, 5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // 6. Draw Vehicle Chevron (Rider) or Look-Ahead Preview Reticle - Dynamic from Display Settings
    const vehicleY = riderY;
    if (isPerspective3D && !isLookAheadActive) {
      let targetBank = 0;
      if (!isCompassView && routePoints.length >= 2) {
        const aheadThreshold = riderY - 8;
        for (let i = 1; i < routePoints.length; i++) {
          if (routePoints[i].y < aheadThreshold) {
            const prev = routePoints[i - 1];
            const curr = routePoints[i];
            const rdx = curr.x - prev.x;
            const rdy = curr.y - prev.y;
            if (Math.hypot(rdx, rdy) > 0.5) {
              const angle = Math.atan2(rdx, -rdy);
              targetBank = Math.max(-0.26, Math.min(0.26, angle));
            }
            break;
          }
        }
      }

      const currentHeading = $telemetry.heading || 0;
      if (prevHeadingDeg !== null) {
        const dDeg = ((((currentHeading - prevHeadingDeg) % 360) + 540) % 360) - 180;
        const turnBank = Math.max(-0.26, Math.min(0.26, dDeg * 0.035));
        targetBank = Math.max(-0.26, Math.min(0.26, targetBank + turnBank));
      }
      prevHeadingDeg = currentHeading;

      smoothedBankRad += (targetBank - smoothedBankRad) * 0.18;
    } else {
      smoothedBankRad = 0;
      prevHeadingDeg = null;
    }

    ctx.save();
    ctx.translate(centerX, vehicleY);
    if (isPerspective3D && !isLookAheadActive && smoothedBankRad !== 0) {
      ctx.rotate(smoothedBankRad);
    }

    const arrowSize = Math.max(6, Number(config.arrowSize) || 14);
    const arrowStrokeWidth = Math.max(1.5, Math.round(arrowSize * 0.14));

    if (isLookAheadActive) {
      const reticleRadius = arrowSize * 0.85;

      // Hollow ring with dark outline halo and theme-contrasting look-ahead stroke
      ctx.beginPath();
      ctx.arc(0, 0, reticleRadius, 0, Math.PI * 2);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = arrowStrokeWidth + 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, reticleRadius, 0, Math.PI * 2);
      ctx.strokeStyle = activeThemePalette.lookAheadColor;
      ctx.lineWidth = arrowStrokeWidth;
      ctx.stroke();

      // 4 short crosshair ticks (N/S/E/W from r - 2 to r + 4)
      ctx.beginPath();
      ctx.moveTo(0, -(reticleRadius - 2));
      ctx.lineTo(0, -(reticleRadius + 4));
      ctx.moveTo(0, reticleRadius - 2);
      ctx.lineTo(0, reticleRadius + 4);
      ctx.moveTo(reticleRadius - 2, 0);
      ctx.lineTo(reticleRadius + 4, 0);
      ctx.moveTo(-(reticleRadius - 2), 0);
      ctx.lineTo(-(reticleRadius + 4), 0);
      ctx.strokeStyle = activeThemePalette.lookAheadColor;
      ctx.lineWidth = arrowStrokeWidth;
      ctx.stroke();

      // Small solid center dot
      ctx.beginPath();
      ctx.arc(0, 0, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = activeThemePalette.lookAheadColor;
      ctx.fill();
    } else {
      const vScale = isPerspective3D ? (0.52 + 0.48 * cosTilt) : 1.0;
      const hScale = isPerspective3D ? (1.0 + 0.18 * sinTilt) : 1.0;

      const traceChevron = (yOffset = 0) => {
        ctx.beginPath();
        ctx.moveTo(0, -arrowSize * vScale + yOffset);
        ctx.lineTo(arrowSize * 0.75 * hScale, arrowSize * 0.75 * vScale + yOffset);
        ctx.lineTo(0, arrowSize * 0.3 * vScale + yOffset);
        ctx.lineTo(-arrowSize * 0.75 * hScale, arrowSize * 0.75 * vScale + yOffset);
        ctx.closePath();
      };

      if (isPerspective3D) {
        // Subtle 3px dark ground-thickness shadow underneath
        traceChevron(3);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.lineWidth = arrowStrokeWidth;
        ctx.stroke();
      }

      traceChevron(0);

      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;

      ctx.fillStyle = palette.vehicleFill;
      ctx.fill();

      ctx.strokeStyle = HUD_THEME.VEHICLE_STROKE_COLOR;
      ctx.lineWidth = arrowStrokeWidth;
      ctx.stroke();
    }

    ctx.restore();

    ctx.restore();
    } finally {
      if (!isDummyPreview) {
        recordCanvasDraw(performance.now() - drawStartMs);
      }
    }
  }

  let handleVisibilityChange: (() => void) | null = null;

  onMount(() => {
    if (!paused) renderHud();
    if (typeof document !== 'undefined') {
      handleVisibilityChange = () => {
        if (document.visibilityState === 'visible' && !paused) {
          renderHud();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
      if (document.fonts?.ready) {
        document.fonts.ready.then(() => {
          if (!paused) scheduleRender();
        });
      }
    }
  });

  let wasPaused = paused;
  $: {
    if (wasPaused && !paused) {
      wasPaused = false;
      scheduleRender();
    } else {
      wasPaused = paused;
    }
  }

  $: if (isDummyPreview && !paused && ($hudConfig || maxSize || !paused)) {
    scheduleRender();
  }

  $: if (!isDummyPreview && !paused && ($spatialResult || $hudConfig || $telemetry || $currentRoute || $breadcrumbs || $recoveryState || $flatMapTiles || maxSize || !paused)) {
    scheduleRender();
  }

  $: if (!paused && ($hudConfig.dashboardMode === 'bike_computer' || $hudConfig.dashboardMode === 'options') && $bleMetrics) {
    scheduleRender();
  }

  onDestroy(() => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (routeLayerCanvas) {
      routeLayerCanvas.width = 0;
      routeLayerCanvas.height = 0;
      routeLayerCanvas = null;
    }
    routeLayerCtx = null;
    cachedCtx = null;
    cachedCtxCanvas = null;
    gradientCache = null;
    if (typeof document !== 'undefined' && handleVisibilityChange) {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  });

  $: activePalette = HUD_COLOR_PALETTES[$hudConfig.colorTheme || 'white'] || HUD_COLOR_PALETTES.white;
</script>

<div class="m3-hud-card" class:compact style="--hud-accent: {activePalette.accent};">
  {#if !compact}
    <div class="m3-card-header">
      <div class="header-top-row">
        <div class="header-left">
          <span class="m3-card-title">
            {$hudConfig.dashboardMode === 'options'
              ? 'ESP32 Options Screen'
              : ($hudConfig.dashboardMode === 'bike_computer'
                ? 'Standby Bike Computer'
                : ($hudConfig.navigationMode === 'compass' ? 'Off-Road Compass' : (isDummyPreview ? $t.hud.opticsPreview : $t.hud.vectorPreview)))}
          </span>
        </div>

        <!-- Quick Dashboard / Carousel Toggle Button aligned with HUD Title -->
        <button
          class="m3-icon-button bike-comp-btn {$hudConfig.dashboardMode === 'bike_computer' || $hudConfig.dashboardMode === 'options' ? 'active-dash-btn' : ''}"
          on:click={() => hudConfig.update((c) => {
            let next = 'hud';
            if (c.dashboardMode === 'hud' || !c.dashboardMode) next = 'bike_computer';
            else if (c.dashboardMode === 'bike_computer') next = 'options';
            else if (c.dashboardMode === 'options') next = 'hud';
            return { ...c, dashboardMode: next as any };
          })}
          title={$hudConfig.dashboardMode === 'options' ? 'Switch to Navigation HUD' : ($hudConfig.dashboardMode === 'bike_computer' ? 'Switch to Options Screen' : 'Switch to Bike Computer')}
        >
          <span class="material-symbols-outlined live-icon">
            {$hudConfig.dashboardMode === 'options' ? 'tune' : ($hudConfig.dashboardMode === 'bike_computer' ? 'speed' : 'navigation')}
          </span>
        </button>
      </div>

      <!-- Route Mode vs Off-Road Compass Mode Toggle Pill -->
      <div class="mode-toggle-group">
        <button
          type="button"
          class="mode-btn {$hudConfig.navigationMode !== 'compass' ? 'active' : ''}"
          on:click={() => hudConfig.update((c) => ({ ...c, navigationMode: 'route', dashboardMode: 'hud' }))}
          title="Turn-by-Turn Route Navigation"
        >
          <span class="material-symbols-outlined mode-icon">alt_route</span>
          <span>{$t.trip.modeRoute}</span>
        </button>
        <button
          type="button"
          class="mode-btn {$hudConfig.navigationMode === 'compass' ? 'active' : ''}"
          on:click={() => hudConfig.update((c) => ({ ...c, navigationMode: 'compass', dashboardMode: 'hud' }))}
          title="Off-Road Waypoint Compass"
        >
          <span class="material-symbols-outlined mode-icon">explore</span>
          <span>{$t.trip.modeCompass}</span>
        </button>
      </div>
    </div>
  {/if}

  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div
    class="canvas-frame {$hudConfig.shape === 'circle' ? 'circle-frame' : 'cube-frame'}"
    class:look-ahead-glow={!isDummyPreview && ($isLookAheadMode || $lookAheadOffset > 0)}
    class:input-disabled={isBoardConnected}
    on:dblclick={() => { if (!isBoardConnected && !isDummyPreview) toggleLookAheadMode(); }}
    on:wheel={(e) => { if (isBoardConnected || isDummyPreview) return; e.preventDefault(); stepLookAhead(e.deltaY < 0); }}
    on:touchstart={handleTouchStart}
    on:touchend={handleTouchEnd}
  >
    <canvas bind:this={canvasEl}></canvas>

    <!-- Look-Ahead Preview Status Pill Badge -->
    {#if !isDummyPreview && ($isLookAheadMode || $lookAheadOffset > 0)}
      <button
        class="look-ahead-badge"
        style="--la-color: {activePalette.lookAheadColor};"
        disabled={isBoardConnected}
        on:click={() => { if (!isBoardConnected) resetLookAhead(); }}
        title={isBoardConnected ? 'Controlled by Kilas Arahin board' : 'Double-Tap to Exit Look-Ahead'}
      >
        <span class="look-ahead-dot"></span>
        <span>LOOK AHEAD{$lookAheadOffset > 0 ? ` +${$lookAheadOffset}m` : ''}</span>
      </button>
    {/if}

    <!-- Unified Single Parent Container [roadname \n arrow] matching ESP32 bottom dock 1:1 -->
    {#if $hudConfig.dashboardMode !== 'bike_computer' && $hudConfig.dashboardMode !== 'options'}
      {@const isCompassRec = isCompassRecoveryActive($recoveryState) && Boolean($recoveryState.targetPoint)}
      {#if $hudConfig.navigationMode === 'compass' || isCompassRec}
        {@const compassDockTarget = isCompassRec ? $recoveryState.targetPoint : $currentRoute?.destination}
        {@const compassDockLabel = isCompassRec ? $recoveryState.targetLabel : (($currentRoute && $currentRoute.destinationName) || 'OFF-ROAD WAYPOINT')}
        {@const hasTarget = Boolean(compassDockTarget && compassDockTarget.lat !== 0 && $telemetry.currentLocation)}
        {@const targetDist = hasTarget ? GeoMath.calculateDistance($telemetry.currentLocation!, compassDockTarget!) : 0}
        <div
          class="hud-tbt-container"
          style="--tbt-min-height: {$hudConfig.tbtHeightPercent || 22}%; --tbt-font-size: {$hudConfig.tbtFontSize || 10}px; --tbt-opacity: {$hudConfig.tbtOpacity ?? 0.95}; --hud-accent: #00e676; --hud-route-color: #00e676;"
        >
          <div class="hud-tbt-road" title={compassDockLabel}>
            {compassDockLabel}
          </div>
          <div class="hud-tbt-maneuver-row">
            <span class="hud-tbt-dist" style="color: #00e676;">
              {hasTarget ? formatTbtDistance(targetDist) : 'NO TARGET'}
            </span>
          </div>
        </div>
      {:else if showTbt && effectiveTbtStep}
        <div
          class="hud-tbt-container"
          class:turn-now={effectiveIsTurnNow}
          style="--tbt-min-height: {$hudConfig.tbtHeightPercent || 22}%; --tbt-font-size: {$hudConfig.tbtFontSize || 10}px; --tbt-opacity: {$hudConfig.tbtOpacity ?? 0.95}; --hud-accent: {activePalette.accent}; --hud-route-color: {activePalette.routeSolid};"
        >
          {#if getCleanRoadName(effectiveTbtStep.streetName)}
            <div class="hud-tbt-road" title={getCleanRoadName(effectiveTbtStep.streetName)}>
              {getCleanRoadName(effectiveTbtStep.streetName)}
            </div>
          {/if}

          <div class="hud-tbt-maneuver-row">
            <div class="hud-tbt-pill">
              <span class="hud-tbt-icon">
                <ManeuverGlyph maneuver={effectiveTbtStep.maneuver} size={20} />
              </span>
              <span class="hud-tbt-dist">
                {formatTbtDistance(effectiveDistance)}
              </span>
            </div>

            {#if effectiveTbtStep.lanes && effectiveTbtStep.lanes.length > 1 && effectiveShowLanes}
              <div class="hud-tbt-lanes">
                {#each effectiveTbtStep.lanes as lane}
                  <span
                    class="material-symbols-outlined mini-lane-icon"
                    class:recommended={lane.isRecommended}
                  >
                    {getLaneIcon(lane.directions[0] || 'STRAIGHT')}
                  </span>
                {/each}
              </div>
            {/if}

            {#if rampLevelCue && !isMicroHud}
              <span
                class="hud-ramp-cue-pill"
                class:flyover={rampLevelCue === 'flyover'}
                class:underpass={rampLevelCue === 'underpass'}
              >
                {rampLevelCue === 'flyover' ? '▲ FLYOVER' : '▼ UNDERPASS'}
              </span>
            {/if}
          </div>
        </div>
      {:else if ($hudConfig.showTurnByTurn ?? true) && !($isLookAheadMode || $lookAheadOffset > 0)}
        <div
          class="hud-tbt-container"
          style="--tbt-min-height: {$hudConfig.tbtHeightPercent || 22}%; --tbt-font-size: {$hudConfig.tbtFontSize || 10}px; --tbt-opacity: {$hudConfig.tbtOpacity ?? 0.95};"
        >
          <div class="hud-tbt-road standby-muted">NO ROUTE</div>
        </div>
      {/if}
    {/if}
  </div>

  {#if !compact || $hudConfig.dashboardMode === 'bike_computer' || $hudConfig.dashboardMode === 'options'}
    <div
      class="m3-chip-row"
      in:slide={{ duration: 200, easing: cubicOut }}
      out:slide={{ duration: 160, easing: cubicOut }}
    >
      {#if $hudConfig.dashboardMode === 'options'}
        <span class="m3-assist-chip">
          <span class="material-symbols-outlined chip-icon">light_mode</span>
          Brightness: {$hudConfig.brightness || 100}%
        </span>
        <span class="m3-assist-chip">
          <span class="material-symbols-outlined chip-icon">info</span>
          Firmware: v{$bleMetrics.device?.hardware?.firmwareVersion || '1.1.3'}
        </span>
        <button class="m3-assist-chip" on:click={() => hudConfig.update((c) => ({ ...c, dashboardMode: 'hud' }))}>
          <span class="material-symbols-outlined chip-icon">arrow_back</span>
          Return to HUD
        </button>
      {:else if $hudConfig.dashboardMode === 'bike_computer'}
        <button
          class="m3-assist-chip reset-trip-chip"
          on:click={resetTripStats}
          title={$t.trip.resetTrip}
          aria-label={$t.trip.resetTrip}
        >
          <span class="material-symbols-outlined chip-icon">restart_alt</span>
          {$t.trip.resetTrip}
        </button>
        <span class="m3-assist-chip trip-chip">
          <span class="material-symbols-outlined chip-icon">timer</span>
          {formatElapsed($tripStats.elapsedTimeSeconds)}
        </span>
        <span class="m3-assist-chip maxspd-chip">
          <span class="material-symbols-outlined chip-icon">speed</span>
          {$t.trip.maxSpeedShort}: {$tripStats.maxSpeedKmh} km/h
        </span>
      {:else}
        <span class="m3-assist-chip shape-chip">
          <span class="material-symbols-outlined chip-icon">
            {$hudConfig.shape === 'circle' ? 'radio_button_unchecked' : 'crop_square'}
          </span>
          {$hudConfig.shape === 'circle' ? $t.hud.shapeCircle : $t.hud.shapeCube}
          {$hudConfig.shape === 'cube'
            ? ($hudConfig.displayRotation === 90 || $hudConfig.displayRotation === 270
                ? `${$hudConfig.height || 240}×${$hudConfig.width || 240}`
                : `${$hudConfig.width || 240}×${$hudConfig.height || 240}`)
            : `Ø${$hudConfig.diameter || 240}`}{($hudConfig.displayRotation ?? 0) !== 0 ? ` · ${$hudConfig.displayRotation}°` : ''}
        </span>
        <span class="m3-assist-chip scale-chip">
          <span class="material-symbols-outlined chip-icon">zoom_in</span>
          {($hudConfig.scaleFactor || 2.0).toFixed(1)} {$t.hud.pxMeter}
        </span>
        <span class="m3-assist-chip width-chip">
          <span class="material-symbols-outlined chip-icon">straighten</span>
          {(($hudConfig.roadWidthMeters || 8.5) / 8.5).toFixed(1)}× ({Math.round(
            ($hudConfig.roadWidthMeters || 8.5) * ($hudConfig.scaleFactor || 2.0)
          )}px)
        </span>
        <span class="m3-assist-chip arrow-chip">
          <span class="material-symbols-outlined chip-icon">navigation</span>
          {$hudConfig.arrowSize || 14}px {$t.hud.arrow}
        </span>
        <span class="m3-assist-chip nodes-chip">
          <span class="material-symbols-outlined chip-icon">alt_route</span>
          {isDummyPreview ? $t.hud.demoCrossroads.toLowerCase() : `${($spatialResult.ghostBranches || []).length} ${$t.hud.crossStreets}`}
        </span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .m3-hud-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 16px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    box-shadow: var(--md-elevation-1);
    position: relative;
    overflow: hidden;
  }

  .m3-hud-card.compact {
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 0;
    gap: 8px;
    box-shadow: none;
  }

  .m3-card-header {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .header-top-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
    flex: 1;
  }

  .bike-comp-btn {
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .mode-toggle-group {
    display: flex;
    width: 100%;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-full);
    padding: 3px;
    gap: 4px;
    box-sizing: border-box;
  }

  .mode-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    background: transparent;
    border: none;
    border-radius: var(--md-shape-corner-full);
    padding: 6px 14px;
    color: var(--md-sys-color-outline);
    font-size: 11px;
    font-weight: 700;
    font-family: var(--md-sys-typescale-font-mono, monospace);
    cursor: pointer;
    transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
  }

  .mode-btn .mode-icon {
    font-size: 16px;
  }

  .mode-btn.active {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
  }

  .active-dash-btn {
    background: color-mix(in srgb, var(--hud-accent, var(--md-sys-color-primary)) 20%, transparent) !important;
    border-radius: 50%;
  }

  .m3-card-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1.2;
  }

  .reset-trip-chip {
    cursor: pointer;
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
    border-color: rgba(239, 68, 68, 0.35);
  }

  .live-icon {
    font-size: 18px;
    color: var(--md-sys-color-primary);
  }

  .canvas-frame {
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    padding: 0;
    background: #000000;
    overflow: hidden;
  }

  .circle-frame {
    border-radius: 50%;
    border: 1.5px solid var(--md-sys-color-outline-variant);
  }

  .cube-frame {
    border-radius: var(--md-shape-corner-medium);
    border: 1.5px solid var(--md-sys-color-outline-variant);
  }

  .look-ahead-glow {
    box-shadow: inset 0 0 20px var(--hud-accent, var(--md-sys-color-primary)), 0 0 16px color-mix(in srgb, var(--hud-accent, var(--md-sys-color-primary)) 45%, transparent) !important;
    border-color: var(--hud-accent, var(--md-sys-color-primary)) !important;
    animation: pulse-inset-glow 2s infinite ease-in-out;
  }

  @keyframes pulse-inset-glow {
    0%, 100% {
      box-shadow: inset 0 0 16px var(--hud-accent, var(--md-sys-color-primary)), 0 0 12px color-mix(in srgb, var(--hud-accent, var(--md-sys-color-primary)) 35%, transparent);
    }
    50% {
      box-shadow: inset 0 0 28px var(--hud-accent, var(--md-sys-color-primary)), 0 0 22px color-mix(in srgb, var(--hud-accent, var(--md-sys-color-primary)) 75%, transparent);
    }
  }

  .look-ahead-badge {
    position: absolute;
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(0, 0, 0, 0.92);
    border: 1px solid var(--la-color, #fbbf24);
    border-radius: var(--md-shape-corner-full);
    padding: 3px 10px;
    color: var(--la-color, #fbbf24);
    font-size: 10px;
    font-weight: 800;
    font-family: var(--md-sys-typescale-font-mono, monospace);
    display: flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    z-index: 20;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.7);
  }

  .look-ahead-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--la-color, #fbbf24);
    flex-shrink: 0;
  }

  .standby-muted {
    color: #94a3b8;
  }

  canvas {
    display: block;
  }

  /* Unified Full-Width Bottom TBT Container (Flush with bottom HUD & covering compass ticks) */
  .hud-tbt-container {
    position: absolute;
    bottom: 0;
    left: 0;
    right: 0;
    width: 100%;
    min-height: var(--tbt-min-height, 22%);
    box-sizing: border-box;
    background: linear-gradient(to top, rgba(8, 10, 15, var(--tbt-opacity, 0.98)) 0%, rgba(8, 10, 15, calc(var(--tbt-opacity, 0.98) * 0.94)) 80%, rgba(8, 10, 15, calc(var(--tbt-opacity, 0.98) * 0.85)) 100%);
    border-top: 1px solid rgba(255, 255, 255, 0.18);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    padding: 4px 26px 7px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    z-index: 10;
    pointer-events: none;
    user-select: none;
    transition: all 0.2s ease;
  }

  .hud-tbt-container.turn-now {
    background: linear-gradient(to top, rgba(0, 230, 118, 0.28) 0%, rgba(8, 10, 15, 0.92) 80%, rgba(8, 10, 15, 0.85) 100%);
    border-top-color: #00e676;
    animation: hudTurnPulse 1s infinite alternate;
  }

  .hud-tbt-road {
    font-family: var(--hud-font-display, 'Barlow Condensed', sans-serif);
    font-size: var(--tbt-font-size, 10px);
    font-weight: 700;
    color: #ffffff;
    width: 100%;
    max-width: 165px;
    text-align: center;
    line-height: 1.22;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: normal;
    letter-spacing: 0.15px;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  }

  .hud-tbt-maneuver-row {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    flex-wrap: nowrap;
  }

  .hud-ramp-cue-pill {
    font-family: var(--hud-font-display, 'Barlow Condensed', sans-serif);
    font-size: 9px;
    font-weight: 800;
    letter-spacing: 0.04em;
    line-height: 1;
    padding: 2px 5px;
    border-radius: 999px;
    border: 1px solid transparent;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .hud-ramp-cue-pill.flyover {
    color: #F59E0B;
    border-color: rgba(245, 158, 11, 0.45);
    background: rgba(245, 158, 11, 0.14);
  }

  .hud-ramp-cue-pill.underpass {
    color: #38BDF8;
    border-color: rgba(56, 189, 248, 0.45);
    background: rgba(56, 189, 248, 0.14);
  }

  .hud-tbt-pill {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .hud-tbt-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--hud-accent, var(--md-sys-color-primary));
  }

  .hud-tbt-container.turn-now .hud-tbt-icon {
    color: #00e676;
  }

  .hud-tbt-dist {
    font-family: var(--hud-font-display, 'Barlow Condensed', sans-serif);
    font-size: 15px;
    font-weight: 800;
    color: var(--hud-route-color, #ffffff);
    letter-spacing: 0.01em;
  }

  .hud-tbt-container.turn-now .hud-tbt-dist {
    color: #00e676;
  }

  .hud-tbt-lanes {
    display: flex;
    align-items: center;
    gap: 2px;
    background: rgba(0, 0, 0, 0.55);
    padding: 1px 4px;
    border-radius: 4px;
    border: 1px solid rgba(255, 255, 255, 0.12);
  }

  .mini-lane-icon {
    font-size: 13px;
    color: #475569;
    font-variation-settings: 'wght' 700;
  }

  .mini-lane-icon.recommended {
    color: #00e676;
    text-shadow: 0 0 6px rgba(0, 230, 118, 0.8);
  }

  @keyframes hudTurnPulse {
    0% { opacity: 0.92; }
    100% { opacity: 1; }
  }

  .m3-chip-row {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    justify-content: center;
  }

  .m3-assist-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: var(--md-shape-corner-small);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 600;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface);
  }

  .chip-icon {
    font-size: 14px;
  }

  .scale-chip {
    color: var(--md-sys-color-on-surface);
  }

  .width-chip {
    color: var(--md-sys-color-on-surface);
  }

  .arrow-chip {
    color: var(--md-sys-color-on-surface);
  }

  .nodes-chip {
    color: var(--md-sys-color-on-surface);
  }
</style>
