<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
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
    isCompassRecoveryActive
  } from '../stores/spatialStore';
  import { NAVIGATION_CONFIG } from '../config/navigationConfig';
  import { HUD_COLOR_PALETTES, type HudColorTheme, type ManeuverType, type RouteStep } from '../engine/types';
  import { GeoMath } from '../engine/GeoMath';
  import { t } from '../stores/localeStore';
  import { recordCanvasDraw } from '../services/LabMetricsStore';
  import { bleService } from '../services/BleService';

  export let isDummyPreview: boolean = false;
  export let compact: boolean = false;
  export let maxSize: number = 280;

  const bleMetrics = bleService.metrics;
  $: isBoardConnected = $bleMetrics.status === 'connected';

  let touchStartY = 0;
  let touchStartX = 0;
  let lastTapTime = 0;

  function handleTouchStart(e: TouchEvent) {
    if (isBoardConnected) return;
    if (e.touches.length === 1) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    }
  }

  function handleTouchEnd(e: TouchEvent) {
    if (isBoardConnected) return;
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
    instruction: 'Belok kiri ke Jl. Kesehatan Lewati Waringin Group (di kanan)',
    distanceMeters: 140,
    location: { lat: 0, lng: 0 },
    streetName: 'Jl. Kesehatan Lewati Waringin Group (di kanan)',
    lanes: [
      { directions: ['LEFT'], isRecommended: true },
      { directions: ['STRAIGHT'], isRecommended: false },
      { directions: ['RIGHT'], isRecommended: false }
    ]
  };

  function getManeuverIcon(maneuver: ManeuverType | undefined): string {
    if (!maneuver) return 'straight';
    switch (maneuver) {
      case 'TURN_LEFT': return 'turn_left';
      case 'TURN_RIGHT': return 'turn_right';
      case 'TURN_SLIGHT_LEFT': return 'turn_slight_left';
      case 'TURN_SLIGHT_RIGHT': return 'turn_slight_right';
      case 'TURN_SHARP_LEFT': return 'turn_sharp_left';
      case 'TURN_SHARP_RIGHT': return 'turn_sharp_right';
      case 'UTURN_LEFT': return 'u_turn_left';
      case 'UTURN_RIGHT': return 'u_turn_right';
      case 'RAMP_LEFT': return 'ramp_left';
      case 'RAMP_RIGHT': return 'ramp_right';
      case 'FORK_LEFT': return 'fork_left';
      case 'FORK_RIGHT': return 'fork_right';
      case 'ROUNDABOUT': return 'roundabout_right';
      case 'MERGE': return 'merge';
      case 'DEPART': return 'navigation';
      case 'DESTINATION': return 'pin_drop';
      case 'STRAIGHT':
      default:
        return 'straight';
    }
  }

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
    if (typeof window === 'undefined' || rafId !== null) return;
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

  function renderHud() {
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
    const configW = Math.max(32, Number(isCube ? config.width : config.diameter) || 240);
    const configH = Math.max(32, Number(isCube ? config.height : config.diameter) || 240);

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
    const is3D = config.spatialTilt !== false && config.dashboardMode !== 'bike_computer';
    const tiltDeg = is3D ? Math.min(65, Math.max(0, Number(config.tiltAngle ?? 45))) : 0;
    const isPerspective3D = is3D && tiltDeg > 0;
    const tiltRad = (tiltDeg * Math.PI) / 180;
    const sinTilt = Math.sin(tiltRad);
    const cosTilt = Math.cos(tiltRad);
    const cosTiltHalf = Math.cos(tiltRad * 0.5);
    const riderY = isPerspective3D ? centerY + (displayH * 0.20) * sinTilt : centerY;
    const horizonY = isPerspective3D
      ? Math.round(displayH * Math.min(0.30, Math.max(0.14, 0.12 + 0.18 * sinTilt)))
      : 0;

    // Real-world scale-aware road width in canvas pixels (normalized to 240 wire space for >255px boards)
    const roadWidthMeters = Number(config.roadWidthMeters) || 5.0;
    const scaleFactor = Math.max(0.1, Number(config.scaleFactor) || 2.0);
    const wireScale = configW > 255 ? displayW / 240 : scale;
    const roadWidthPx = Math.max(3.5, roadWidthMeters * scaleFactor * wireScale);

    // =========================================================================
    // BIKE COMPUTER DASHBOARD MODE
    // =========================================================================
    if (config.dashboardMode === 'bike_computer') {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;

      ctx.save();
      if (!isCube) {
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
        ctx.fillStyle = HUD_THEME.BG_COLOR;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(centerX, centerY, Math.max(1, radius - 1), 0, Math.PI * 2);
        ctx.clip();
      } else {
        ctx.beginPath();
        ctx.rect(4, 4, displayW - 8, displayH - 8);
        ctx.fillStyle = HUD_THEME.BG_COLOR;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
        ctx.stroke();

        ctx.beginPath();
        ctx.rect(5, 5, Math.max(1, displayW - 10), Math.max(1, displayH - 10));
        ctx.clip();
      }

      // Compass Ring Ticks on Bezel
      if (!isCube && radius > 0) {
        ctx.save();
        ctx.strokeStyle = palette.compassTicks;
        ctx.lineWidth = 1.2;
        const headingRad = (($telemetry.heading || 0) * Math.PI) / 180;
        for (let deg = 0; deg < 360; deg += 30) {
          const rad = (deg * Math.PI) / 180 - headingRad;
          const tickLen = deg % 90 === 0 ? 8 : 4;
          const x1 = centerX + Math.sin(rad) * (radius - 1);
          const y1 = centerY - Math.cos(rad) * (radius - 1);
          const x2 = centerX + Math.sin(rad) * (radius - tickLen);
          const y2 = centerY - Math.cos(rad) * (radius - tickLen);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Top Header: Clock (Left) + BLE status (Center) + Dual Battery (Right)
      ctx.font = `700 ${Math.max(9, Math.round(radius * 0.11))}px monospace`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(getClockTime(), centerX - radius * 0.68, centerY - radius * 0.58);

      // Center: BLE Connection Status Icon
      ctx.textAlign = 'center';
      ctx.fillStyle = palette.accent;
      ctx.fillText('ᛒ', centerX - radius * 0.05, centerY - radius * 0.58);

      // Right: Dual Battery Meters (Phone % + Kilas HUD %)
      ctx.textAlign = 'right';
      if ($activeAccuVoltage !== null) {
        const v = $activeAccuVoltage;
        ctx.fillStyle = v >= 12.4 && v <= 14.8 ? '#00e676' : (v < 11.8 || v > 15.0 ? '#ef4444' : '#f59e0b');
        ctx.fillText(`⚡ ${v.toFixed(1)}V`, centerX + radius * 0.68, centerY - radius * 0.58);
      } else {
        ctx.fillStyle = palette.accent;
        ctx.fillText(`📱${$deviceBattery.level}% 🔋100%`, centerX + radius * 0.68, centerY - radius * 0.58);
      }

      // Center: Speed (Moving) vs Large Digital Clock (Parked / Standby)
      const currentSpeed = Math.round($telemetry.speed || 0);
      const isMoving = currentSpeed >= 3 || $telemetry.isSimulating;

      if (isMoving) {
        // Speed Display
        ctx.textAlign = 'center';
        ctx.fillStyle = palette.routeSolid;
        ctx.font = `900 ${Math.max(34, Math.round(radius * 0.60))}px monospace`;
        ctx.fillText(`${currentSpeed}`, centerX, centerY + radius * 0.06);

        ctx.font = `700 ${Math.max(10, Math.round(radius * 0.16))}px monospace`;
        ctx.fillStyle = palette.accent;
        ctx.fillText('KM/H', centerX, centerY + radius * 0.26);
      } else {
        // Standby Clock Display
        ctx.textAlign = 'center';
        ctx.fillStyle = palette.routeSolid;
        ctx.font = `900 ${Math.max(22, Math.round(radius * 0.34))}px monospace`;
        ctx.fillText(getClockTime(true), centerX, centerY - radius * 0.05);

        ctx.font = `700 ${Math.max(9, Math.round(radius * 0.14))}px monospace`;
        ctx.fillStyle = '#64748b';
        ctx.fillText('STANDBY • PARKED', centerX, centerY + radius * 0.18);
      }

      // Bottom Area: Trip Distance & Elapsed Ride Time
      ctx.textAlign = 'center';
      ctx.font = `600 ${Math.max(9, Math.round(radius * 0.13))}px monospace`;
      ctx.fillStyle = '#cbd5e1';
      const tripKm = ($tripStats.totalDistanceMeters / 1000).toFixed(1);
      const timeStr = formatElapsed($tripStats.elapsedTimeSeconds);
      ctx.fillText(`TRIP: ${tripKm} KM`, centerX, centerY + radius * 0.52);
      ctx.fillText(`TIME: ${timeStr}`, centerX, centerY + radius * 0.70);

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

      ctx.save();
      if (!isCube) {
        ctx.beginPath();
        ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
        ctx.fillStyle = HUD_THEME.BG_COLOR;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(centerX, centerY, Math.max(1, radius - 1), 0, Math.PI * 2);
        ctx.clip();
      } else {
        ctx.beginPath();
        ctx.rect(4, 4, displayW - 8, displayH - 8);
        ctx.fillStyle = HUD_THEME.BG_COLOR;
        ctx.fill();
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
        ctx.stroke();

        ctx.beginPath();
        ctx.rect(5, 5, Math.max(1, displayW - 10), Math.max(1, displayH - 10));
        ctx.clip();
      }

      // Title
      ctx.font = `900 ${Math.max(11, Math.round(radius * 0.15))}px monospace`;
      ctx.textAlign = 'center';
      ctx.fillStyle = palette.accent;
      ctx.fillText('ARAHIN OPTIONS', centerX, centerY - radius * 0.65);

      // Options Rows
      const rowY0 = centerY - radius * 0.35;
      const rowY1 = centerY - radius * 0.12;
      const rowY2 = centerY + radius * 0.12;
      const rowY3 = centerY + radius * 0.35;
      const rowH = Math.max(18, Math.round(radius * 0.18));

      const drawOptionRow = (y: number, title: string, val: string, isAccent = false) => {
        ctx.strokeStyle = isAccent ? '#f59e0b' : '#334155';
        ctx.lineWidth = 1;
        ctx.strokeRect(centerX - radius * 0.72, y - rowH / 2, radius * 1.44, rowH);

        ctx.font = `700 ${Math.max(8, Math.round(radius * 0.10))}px monospace`;
        ctx.textAlign = 'left';
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(title, centerX - radius * 0.65, y + 3);

        ctx.textAlign = 'right';
        ctx.fillStyle = isAccent ? '#f59e0b' : palette.accent;
        ctx.fillText(val, centerX + radius * 0.65, y + 3);
      };

      drawOptionRow(rowY0, 'BRIGHTNESS', `[ ${config.brightness || 100}% ]`);
      drawOptionRow(rowY1, 'UNPAIR BLE', '(DISCONNECT)');
      drawOptionRow(rowY2, 'RESET & WIPE', '(CLEAR...)', true);
      drawOptionRow(rowY3, 'ABOUT & LEGAL', '(v1.4.0)');

      // Footer
      ctx.font = `600 ${Math.max(8, Math.round(radius * 0.09))}px monospace`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#64748b';
      ctx.fillText('v BACK TO DASHBOARD', centerX, centerY + radius * 0.72);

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

    const ringCenterY = isPerspective3D ? riderY : centerY;
    const innerRx = radius * 0.33;
    const outerRx = radius * 0.66;
    const ringSquash = isPerspective3D ? Math.max(0.38, cosTilt) : 1.0;
    const innerRy = innerRx * ringSquash;
    const outerRy = outerRx * ringSquash;
    const innerCy = isPerspective3D ? riderY - innerRx * 0.08 * sinTilt : centerY;
    const outerCy = isPerspective3D ? riderY - outerRx * 0.08 * sinTilt : centerY;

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

    // Metric-to-Pixel projector for dummy preview (supports 2.5D spatial forward tilt)
    const meterToPx = (xm: number, ym: number) => {
      if (is3D && tiltDeg > 0) {
        if (ym >= 0) {
          const depth = 1.0 + (ym / 40.0) * sinTilt;
          return {
            x: centerX + (xm * scaleFactor * scale) / depth,
            y: riderY - (ym * scaleFactor * scale * cosTiltHalf) / depth
          };
        } else {
          return {
            x: centerX + xm * scaleFactor * scale,
            y: riderY - ym * scaleFactor * scale * (1.0 - 0.25 * sinTilt)
          };
        }
      }
      return {
        x: centerX + xm * scaleFactor * scale,
        y: centerY - ym * scaleFactor * scale
      };
    };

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
        const wireScaleX = configW > 255 ? displayW / 240 : scale;
        const wireScaleY = configH > 255 ? displayH / 240 : scale;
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
      const hFade = y < horizonY + horizonFadeBand ? (y - horizonY) / horizonFadeBand : 1;
      const tFade = y > tailStart ? (tailEnd - y) / Math.max(1, tailEnd - tailStart) : 1;
      return Math.max(0, Math.min(1, hFade, tFade));
    };

    // 3. Ghost Road Branches: Crossroads (Solid, Outline, or Dashes)
    if (!isCompassView && config.showGhostRoads !== false) {
      const ghostStyle = config.ghostRoadStyle || 'solid';

      if (isDummyPreview) {
        ctx.save();
        ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
        ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;

        // Dummy branch 1: right side street branching from (-2.0m, 18.0m) to (32m, 22m)
        const b1Start = meterToPx(-2.0, 18.0);
        const b1Mid = meterToPx(14.0, 20.0);
        const b1End = meterToPx(32.0, 22.0);

        if (ghostStyle === 'dashed') {
          ctx.setLineDash([2.5, 4.0]);
          ctx.lineWidth = Math.max(1.8, roadWidthPx * 0.45);
          const b1Grad = ctx.createLinearGradient(b1Start.x, b1Start.y, b1End.x, b1End.y);
          b1Grad.addColorStop(0.0, 'rgba(148, 163, 184, 0.90)');
          b1Grad.addColorStop(0.45, 'rgba(148, 163, 184, 0.45)');
          b1Grad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');
          ctx.strokeStyle = b1Grad;
          ctx.beginPath();
          ctx.moveTo(b1Start.x, b1Start.y);
          ctx.quadraticCurveTo(b1Mid.x, b1Mid.y, b1End.x, b1End.y);
          ctx.stroke();
        } else if (ghostStyle === 'outline') {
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
        } else {
          // Default: Solid Smooth Gradient
          ctx.setLineDash([]);
          ctx.lineWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
          const b1Grad = ctx.createLinearGradient(b1Start.x, b1Start.y, b1End.x, b1End.y);
          b1Grad.addColorStop(0.0, HUD_THEME.GHOST_ROAD_COLOR_JUNCTION);
          b1Grad.addColorStop(0.4, HUD_THEME.GHOST_ROAD_COLOR_MID);
          b1Grad.addColorStop(1.0, HUD_THEME.GHOST_ROAD_COLOR_TIP);
          ctx.strokeStyle = b1Grad;
          ctx.beginPath();
          ctx.moveTo(b1Start.x, b1Start.y);
          ctx.quadraticCurveTo(b1Mid.x, b1Mid.y, b1End.x, b1End.y);
          ctx.stroke();
        }

        // Dummy branch 2: left side street branching from (-11.0m, 40.0m) to (-42m, 44m)
        const b2Start = meterToPx(-11.0, 40.0);
        const b2Mid = meterToPx(-26.0, 42.0);
        const b2End = meterToPx(-42.0, 44.0);

        if (ghostStyle === 'dashed') {
          ctx.setLineDash([2.5, 4.0]);
          ctx.lineWidth = Math.max(1.8, roadWidthPx * 0.45);
          const b2Grad = ctx.createLinearGradient(b2Start.x, b2Start.y, b2End.x, b2End.y);
          b2Grad.addColorStop(0.0, 'rgba(148, 163, 184, 0.90)');
          b2Grad.addColorStop(0.45, 'rgba(148, 163, 184, 0.45)');
          b2Grad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');
          ctx.strokeStyle = b2Grad;
          ctx.beginPath();
          ctx.moveTo(b2Start.x, b2Start.y);
          ctx.quadraticCurveTo(b2Mid.x, b2Mid.y, b2End.x, b2End.y);
          ctx.stroke();
        } else if (ghostStyle === 'outline') {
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
        } else {
          // Default: Solid Smooth Gradient
          ctx.setLineDash([]);
          ctx.lineWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
          const b2Grad = ctx.createLinearGradient(b2Start.x, b2Start.y, b2End.x, b2End.y);
          b2Grad.addColorStop(0.0, HUD_THEME.GHOST_ROAD_COLOR_JUNCTION);
          b2Grad.addColorStop(0.4, HUD_THEME.GHOST_ROAD_COLOR_MID);
          b2Grad.addColorStop(1.0, HUD_THEME.GHOST_ROAD_COLOR_TIP);
          ctx.strokeStyle = b2Grad;
          ctx.beginPath();
          ctx.moveTo(b2Start.x, b2Start.y);
          ctx.quadraticCurveTo(b2Mid.x, b2Mid.y, b2End.x, b2End.y);
          ctx.stroke();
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

          if (ghostStyle === 'dashed') {
            ctx.setLineDash([2.5, 4.0]);
            ctx.lineWidth = Math.max(1.8, roadWidthPx * 0.45);
            const grad = ctx.createLinearGradient(startX, startY, endX, endY);
            grad.addColorStop(0.0, 'rgba(148, 163, 184, 0.90)');
            grad.addColorStop(0.45, 'rgba(148, 163, 184, 0.45)');
            grad.addColorStop(1.0, 'rgba(148, 163, 184, 0.00)');
            ctx.strokeStyle = grad;
            ctx.beginPath();
            ctx.moveTo(startX, startY);
            for (let i = 1; i < pts.length; i++) {
              const px = pts[i].x * scale;
              const py = pts[i].y * scale;
              if (Number.isFinite(px) && Number.isFinite(py)) {
                ctx.lineTo(px, py);
              }
            }
            ctx.stroke();
          } else if (ghostStyle === 'outline') {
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
          } else {
            // Default: Solid Smooth Gradient
            ctx.setLineDash([]);
            ctx.lineWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
            const grad = ctx.createLinearGradient(startX, startY, endX, endY);
            grad.addColorStop(0.0, HUD_THEME.GHOST_ROAD_COLOR_JUNCTION);
            grad.addColorStop(0.4, HUD_THEME.GHOST_ROAD_COLOR_MID);
            grad.addColorStop(1.0, HUD_THEME.GHOST_ROAD_COLOR_TIP);
            ctx.strokeStyle = grad;
            ctx.beginPath();
            ctx.moveTo(startX, startY);
            for (let i = 1; i < pts.length; i++) {
              const px = pts[i].x * scale;
              const py = pts[i].y * scale;
              if (Number.isFinite(px) && Number.isFinite(py)) {
                ctx.lineTo(px, py);
              }
            }
            ctx.stroke();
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
            bx = centerX + (dx * scaleFactor * wireScale) / depth;
            by = riderY - (dy * scaleFactor * wireScale * cosTiltHalf) / depth;
          } else {
            bx = centerX + dx * scaleFactor * wireScale;
            by = riderY - dy * scaleFactor * wireScale * (1.0 - 0.25 * sinTilt);
          }
        } else {
          bx = centerX + dx * scaleFactor * wireScale;
          by = centerY - dy * scaleFactor * wireScale;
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

    // 4. Main Route Vector: Perspective Tapered Segments in 3D or Single-Pass Path in 2D
    if (!isCompassView && hasRoute && Number.isFinite(radius) && radius > 0) {
      const palette = activeThemePalette;

      const gradCenterY = isPerspective3D ? riderY : centerY;
      const gradRadius = Math.max(10, radius * 0.95);
      const getRouteGradient = (targetCtx: CanvasRenderingContext2D, isOffscreen: boolean) => {
        const cached = isOffscreen ? gradientCache!.routeGradOffscreen : gradientCache!.routeGradMain;
        if (cached) return cached;
        const grad = targetCtx.createRadialGradient(centerX, gradCenterY, 4, centerX, gradCenterY, gradRadius);
        grad.addColorStop(0.0, palette.routeSolid);
        grad.addColorStop(0.40, palette.routeSolid);
        grad.addColorStop(0.70, palette.routeFade);
        grad.addColorStop(0.88, 'rgba(255, 255, 255, 0.20)');
        grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
        if (isOffscreen) {
          gradientCache!.routeGradOffscreen = grad;
        } else {
          gradientCache!.routeGradMain = grad;
        }
        return grad;
      };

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

          // Clip everything above horizonY
          rCtx.beginPath();
          rCtx.rect(0, horizonY, displayW, Math.max(0, displayH - horizonY));
          rCtx.clip();

          rCtx.strokeStyle = getRouteGradient(rCtx, true);
          rCtx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
          rCtx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;

          for (let i = 0; i < routePoints.length - 1; i++) {
            const p0 = routePoints[i];
            const p1 = routePoints[i + 1];
            if (p0.y < horizonY && p1.y < horizonY) continue;
            const midY = (p0.y + p1.y) * 0.5;
            const t = Math.min(1, Math.max(0, (midY - horizonY) / denom));
            rCtx.lineWidth = roadWidthPx * (0.38 + 0.62 * t);
            rCtx.beginPath();
            rCtx.moveTo(p0.x, p0.y);
            rCtx.lineTo(p1.x, p1.y);
            rCtx.stroke();
          }

          // Smooth horizon fade to 0 in top 16% below horizonY (isolated to offscreen route layer)
          rCtx.globalCompositeOperation = 'destination-out';
          if (!gradientCache.horizonFadeGrad) {
            const g = rCtx.createLinearGradient(0, horizonY, 0, horizonY + fadeBand);
            g.addColorStop(0.0, 'rgba(0, 0, 0, 1.0)');
            g.addColorStop(0.55, 'rgba(0, 0, 0, 0.35)');
            g.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
            gradientCache.horizonFadeGrad = g;
          }
          rCtx.fillStyle = gradientCache.horizonFadeGrad;
          rCtx.fillRect(0, horizonY, displayW, fadeBand);

          // Smooth trailing fade behind rider matching the ahead horizon fade
          if (tailEnd > tailStart) {
            if (!gradientCache.tailFadeGrad) {
              const g = rCtx.createLinearGradient(0, tailStart, 0, tailEnd);
              g.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
              g.addColorStop(0.45, 'rgba(0, 0, 0, 0.35)');
              g.addColorStop(1.0, 'rgba(0, 0, 0, 1.0)');
              gradientCache.tailFadeGrad = g;
            }
            rCtx.fillStyle = gradientCache.tailFadeGrad;
            rCtx.fillRect(0, tailStart, displayW, tailEnd - tailStart);
          }
          if (displayH > tailEnd) {
            rCtx.fillStyle = 'rgba(0, 0, 0, 1.0)';
            rCtx.fillRect(0, tailEnd, displayW, displayH - tailEnd);
          }
          rCtx.restore();

          ctx.drawImage(routeLayerCanvas, 0, 0, displayW, displayH);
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
            const fadeT = Math.min(1, Math.max(0, (midY - horizonY) / fadeBand));
            const tailFadeT = tailEnd <= tailStart
              ? (midY >= tailStart ? 0 : 1)
              : Math.min(1, Math.max(0, (tailEnd - midY) / (tailEnd - tailStart)));
            ctx.globalAlpha = Math.min(fadeT, tailFadeT);
            ctx.lineWidth = roadWidthPx * (0.38 + 0.62 * t);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
          ctx.restore();
        }
      } else {
        ctx.save();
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
    }

    ctx.restore(); // Restore clip

    // 5. Outer Bezel Compass Marks (2D) & Curved 3D Horizon Skyline Compass
    // Hidden during Look-Ahead so live vehicle heading doesn't mismatch the future road preview
    if (!isCube && !($isLookAheadMode || $lookAheadOffset > 0) && Number.isFinite(radius) && radius > 0) {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;
      const headingDeg = $telemetry.heading || 0;
      const headingRad = (headingDeg * Math.PI) / 180;

      ctx.save();
      if (isPerspective3D && horizonY > 0) {
        const halfSpan = displayW * 0.37;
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
        const cardinals: Array<{ deg: number; label: string }> = [
          { deg: 0, label: 'N' },
          { deg: 90, label: 'E' },
          { deg: 180, label: 'S' },
          { deg: 270, label: 'W' }
        ];
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const compassTargetBearing =
          isCompassView && compassTarget && compassTarget.lat !== 0 && $telemetry.currentLocation
            ? GeoMath.calculateBearing($telemetry.currentLocation, compassTarget)
            : null;

        for (const { deg, label } of cardinals) {
          const isNorth = deg === 0;
          const rel = ((deg - headingDeg + 540) % 360) - 180;
          ctx.font = isNorth ? '900 11px monospace' : '800 8px monospace';
          ctx.fillStyle = isNorth ? palette.accent : '#94a3b8';

          if (Math.abs(rel) <= 60) {
            const nx = rel / fovHalf;
            const lx = centerX + nx * halfSpan;
            const ly = horizonY + curveDrop * nx * nx - 12;
            ctx.globalAlpha = 0.62 + 0.38 * (1 - nx * nx);
            ctx.fillText(label, lx, ly);
          } else {
            const rad = (deg * Math.PI) / 180 - headingRad;
            const nearPtr = compassTargetBearing !== null && Math.abs(((deg - compassTargetBearing + 540) % 360) - 180) <= 14;
            const rLabel = radius - (nearPtr ? 18 : 10);
            const lx = centerX + Math.sin(rad) * rLabel;
            const ly = centerY - Math.cos(rad) * rLabel;
            ctx.globalAlpha = nearPtr ? 0.45 : 0.60;
            ctx.fillText(label, lx, ly);
          }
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
            ctx.font = isNorth ? '900 11px monospace' : '800 8px monospace';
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
    const vehicleY = is3D ? riderY : centerY;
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
    renderHud();
    if (typeof document !== 'undefined') {
      handleVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          renderHud();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
  });

  $: if ($spatialResult || $hudConfig || $telemetry || $currentRoute || $breadcrumbs || $recoveryState || isDummyPreview || maxSize) {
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
          <span>Route</span>
        </button>
        <button
          type="button"
          class="mode-btn {$hudConfig.navigationMode === 'compass' ? 'active' : ''}"
          on:click={() => hudConfig.update((c) => ({ ...c, navigationMode: 'compass', dashboardMode: 'hud' }))}
          title="Off-Road Waypoint Compass"
        >
          <span class="material-symbols-outlined mode-icon">explore</span>
          <span>Compass</span>
        </button>
      </div>
    </div>
  {/if}

  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div
    class="canvas-frame {$hudConfig.shape === 'circle' ? 'circle-frame' : 'cube-frame'}"
    class:look-ahead-glow={$isLookAheadMode || $lookAheadOffset > 0}
    class:input-disabled={isBoardConnected}
    on:dblclick={() => { if (!isBoardConnected) toggleLookAheadMode(); }}
    on:wheel={(e) => { if (isBoardConnected) return; e.preventDefault(); stepLookAhead(e.deltaY < 0); }}
    on:touchstart={handleTouchStart}
    on:touchend={handleTouchEnd}
  >
    <canvas bind:this={canvasEl}></canvas>

    <!-- Look-Ahead Preview Status Pill Badge -->
    {#if $isLookAheadMode || $lookAheadOffset > 0}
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
      {@const isCompassRec = !isDummyPreview && isCompassRecoveryActive($recoveryState) && Boolean($recoveryState.targetPoint)}
      {#if $hudConfig.navigationMode === 'compass' || isCompassRec}
        {@const compassDockTarget = isCompassRec ? $recoveryState.targetPoint : $currentRoute?.destination}
        {@const compassDockLabel = isCompassRec ? $recoveryState.targetLabel : (($currentRoute && $currentRoute.destinationName) || 'OFF-ROAD WAYPOINT')}
        {@const hasTarget = Boolean(compassDockTarget && compassDockTarget.lat !== 0 && $telemetry.currentLocation)}
        {@const targetDist = hasTarget ? GeoMath.calculateDistance($telemetry.currentLocation!, compassDockTarget!) : 0}
        <div
          class="hud-tbt-container"
          style="--tbt-min-height: {$hudConfig.tbtHeightPercent || 20}%; --tbt-font-size: {$hudConfig.tbtFontSize || 10}px; --tbt-opacity: {$hudConfig.tbtOpacity ?? 0.95}; --hud-accent: #00e676; --hud-route-color: #00e676;"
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
              <span class="material-symbols-outlined hud-tbt-icon">
                {getManeuverIcon(effectiveTbtStep.maneuver)}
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
          </div>
        </div>
      {:else if ($hudConfig.showTurnByTurn ?? true) && !($isLookAheadMode || $lookAheadOffset > 0)}
        <div
          class="hud-tbt-container"
          style="--tbt-min-height: {$hudConfig.tbtHeightPercent || 20}%; --tbt-font-size: {$hudConfig.tbtFontSize || 10}px; --tbt-opacity: {$hudConfig.tbtOpacity ?? 0.95};"
        >
          <div class="hud-tbt-road standby-muted">NO ROUTE</div>
        </div>
      {/if}
    {/if}
  </div>

  {#if !compact || $hudConfig.dashboardMode === 'bike_computer' || $hudConfig.dashboardMode === 'options'}
    <div class="m3-chip-row">
      {#if $hudConfig.dashboardMode === 'options'}
        <span class="m3-assist-chip">
          <span class="material-symbols-outlined chip-icon">light_mode</span>
          Brightness: {$hudConfig.brightness || 100}%
        </span>
        <span class="m3-assist-chip">
          <span class="material-symbols-outlined chip-icon">info</span>
          Firmware: v1.1.3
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
            ? `${$hudConfig.width || 240}×${$hudConfig.height || 240}`
            : `Ø${$hudConfig.diameter || 240}`}
        </span>
        <span class="m3-assist-chip scale-chip">
          <span class="material-symbols-outlined chip-icon">zoom_in</span>
          {($hudConfig.scaleFactor || 2.0).toFixed(1)} {$t.hud.pxMeter}
        </span>
        <span class="m3-assist-chip width-chip">
          <span class="material-symbols-outlined chip-icon">straighten</span>
          {($hudConfig.roadWidthMeters || 5.0).toFixed(1)}m ({Math.round(
            ($hudConfig.roadWidthMeters || 5.0) * ($hudConfig.scaleFactor || 2.0)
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
    background: rgba(56, 189, 248, 0.2) !important;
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
    box-shadow: inset 0 0 20px var(--hud-accent, #38bdf8), 0 0 16px rgba(56, 189, 248, 0.45) !important;
    border-color: var(--hud-accent, #38bdf8) !important;
    animation: pulse-inset-glow 2s infinite ease-in-out;
  }

  @keyframes pulse-inset-glow {
    0%, 100% {
      box-shadow: inset 0 0 16px var(--hud-accent, #38bdf8), 0 0 12px rgba(56, 189, 248, 0.35);
    }
    50% {
      box-shadow: inset 0 0 28px var(--hud-accent, #38bdf8), 0 0 22px rgba(56, 189, 248, 0.75);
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
    padding: 6px 32px 10px;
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
    font-family: var(--md-sys-typescale-font-brand, sans-serif);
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
  }

  .hud-tbt-pill {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .hud-tbt-icon {
    font-size: 18px;
    color: var(--hud-accent, #38bdf8);
    font-variation-settings: 'FILL' 1, 'wght' 700;
  }

  .hud-tbt-container.turn-now .hud-tbt-icon {
    color: #00e676;
  }

  .hud-tbt-dist {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    font-size: 13px;
    font-weight: 800;
    color: var(--hud-route-color, #ffffff);
    letter-spacing: -0.02em;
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
