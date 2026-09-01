<script lang="ts">
  import { onMount, afterUpdate, onDestroy } from 'svelte';
  import { spatialResult, hudConfig, telemetry, currentRoute, activeTbtGuidance, lookAheadOffset, stepLookAhead, resetLookAhead } from '../stores/spatialStore';
  import { NAVIGATION_CONFIG } from '../config/navigationConfig';
  import { HUD_COLOR_PALETTES, type HudColorTheme, type ManeuverType, type RouteStep } from '../engine/types';
  import { t } from '../stores/localeStore';

  export let isDummyPreview: boolean = false;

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
    if (meters <= NAVIGATION_CONFIG.TBT_MANEUVER_TRIGGER_METERS) {
      return 'NOW';
    }
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)}km`;
    }
    return `${meters}m`;
  }

  function getCleanRoadName(streetName: string | undefined): string {
    if (!streetName || streetName === 'Unnamed Road') return '';
    return streetName
      .replace(/^(Head|Turn left onto|Turn right onto|Belok kiri ke|Belok kanan ke|Belok kiri|Belok kanan|Belok sedikit ke kiri|Belok sedikit ke kanan|Putar balik|Masuk ke|Ambil jalur ke|Tiba di|Continue onto|Take the ramp onto|Arrive at destination|Head towards destination|ke arah|menuju ke|menuju|ke|Ke)\s+/i, '')
      .trim();
  }

  let canvasEl: HTMLCanvasElement;
  let containerEl: HTMLDivElement;
  let animFrameId: number | null = null;

  $: effectiveTbtStep = isDummyPreview ? dummyTbtStep : $activeTbtGuidance.currentStep;
  $: effectiveDistance = isDummyPreview ? 140 : $activeTbtGuidance.distanceToManeuverMeters;
  $: effectiveShowLanes = isDummyPreview ? true : $activeTbtGuidance.showLanes;
  $: effectiveIsTurnNow = isDummyPreview ? false : ($activeTbtGuidance.distanceToManeuverMeters <= NAVIGATION_CONFIG.TBT_MANEUVER_TRIGGER_METERS);
  $: showTbt = ($hudConfig.showTurnByTurn ?? true) && (isDummyPreview || ($currentRoute && effectiveTbtStep));

  function renderHud() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return; // Suspend 2D canvas draw calls when screen is off / phone in pocket
    }
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;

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
    const maxBoxSize = 280;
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

    // Real-world scale-aware road width in canvas pixels
    const roadWidthMeters = Number(config.roadWidthMeters) || 5.0;
    const scaleFactor = Math.max(0.1, Number(config.scaleFactor) || 2.0);
    const roadWidthPx = Math.max(3.5, roadWidthMeters * scaleFactor * scale);

    // 1. Draw Clean Monochrome HUD Bezel & Boundary
    ctx.save();
    if (!isCube) {
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
      ctx.fillStyle = HUD_THEME.BG_COLOR;
      ctx.fill();
      ctx.strokeStyle = HUD_THEME.BEZEL_STROKE_COLOR;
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
      ctx.strokeStyle = HUD_THEME.BEZEL_STROKE_COLOR;
      ctx.lineWidth = HUD_THEME.BEZEL_STROKE_WIDTH;
      ctx.stroke();

      ctx.beginPath();
      ctx.rect(5, 5, Math.max(1, displayW - 10), Math.max(1, displayH - 10));
      ctx.clip();
    }

    // 2. Range Rings & Distance Markers
    ctx.strokeStyle = HUD_THEME.RANGE_RINGS_COLOR;
    ctx.lineWidth = 1;
    ctx.setLineDash(HUD_THEME.RANGE_RINGS_DASH);

    if (!isCube) {
      ctx.beginPath();
      ctx.arc(centerX, centerY, radius * 0.33, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(centerX, centerY, radius * 0.66, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(centerX, 0);
      ctx.lineTo(centerX, displayH);
      ctx.moveTo(0, centerY);
      ctx.lineTo(displayW, centerY);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Metric-to-Pixel projector for dummy preview
    const meterToPx = (xm: number, ym: number) => ({
      x: centerX + xm * scaleFactor * scale,
      y: centerY - ym * scaleFactor * scale
    });

    // Helper to build the main route Path2D directly from binary byte stream or dummy preview
    const buildRoutePath = () => {
      const path = new Path2D();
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

        const p0 = meterToPx(dummyMetricPoints[0].xm, dummyMetricPoints[0].ym);
        path.moveTo(p0.x, p0.y);
        for (let i = 1; i < dummyMetricPoints.length; i++) {
          const pt = meterToPx(dummyMetricPoints[i].xm, dummyMetricPoints[i].ym);
          path.lineTo(pt.x, pt.y);
        }
        return path;
      }

      if (bytes && bytes.length >= 4) {
        for (let i = 0; i < bytes.length; i += 2) {
          const sx = bytes[i] * scale;
          const sy = bytes[i + 1] * scale;
          if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
          if (i === 0) {
            path.moveTo(sx, sy);
          } else {
            path.lineTo(sx, sy);
          }
        }
      }
      return path;
    };

    const hasRoute = isDummyPreview || (bytes && bytes.length >= 4);
    const routePath = hasRoute ? buildRoutePath() : null;

    // 3. Ghost Road Branches: Smooth Slate Crossroads (Guarded Finite Coords)
    if (config.showGhostRoads !== false) {
      if (isDummyPreview) {
        ctx.save();
        ctx.lineWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
        ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
        ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;

        // Dummy branch 1: right side street branching from (-2.0m, 18.0m) to (32m, 22m)
        const b1Start = meterToPx(-2.0, 18.0);
        const b1Mid = meterToPx(14.0, 20.0);
        const b1End = meterToPx(32.0, 22.0);

        const b1Grad = ctx.createLinearGradient(b1Start.x, b1Start.y, b1End.x, b1End.y);
        b1Grad.addColorStop(0.0, HUD_THEME.GHOST_ROAD_COLOR_JUNCTION);
        b1Grad.addColorStop(0.4, HUD_THEME.GHOST_ROAD_COLOR_MID);
        b1Grad.addColorStop(1.0, HUD_THEME.GHOST_ROAD_COLOR_TIP);

        ctx.strokeStyle = b1Grad;
        ctx.beginPath();
        ctx.moveTo(b1Start.x, b1Start.y);
        ctx.quadraticCurveTo(b1Mid.x, b1Mid.y, b1End.x, b1End.y);
        ctx.stroke();

        // Dummy branch 2: left side street branching from (-11.0m, 40.0m) to (-42m, 44m)
        const b2Start = meterToPx(-11.0, 40.0);
        const b2Mid = meterToPx(-26.0, 42.0);
        const b2End = meterToPx(-42.0, 44.0);

        const b2Grad = ctx.createLinearGradient(b2Start.x, b2Start.y, b2End.x, b2End.y);
        b2Grad.addColorStop(0.0, HUD_THEME.GHOST_ROAD_COLOR_JUNCTION);
        b2Grad.addColorStop(0.4, HUD_THEME.GHOST_ROAD_COLOR_MID);
        b2Grad.addColorStop(1.0, HUD_THEME.GHOST_ROAD_COLOR_TIP);

        ctx.strokeStyle = b2Grad;
        ctx.beginPath();
        ctx.moveTo(b2Start.x, b2Start.y);
        ctx.quadraticCurveTo(b2Mid.x, b2Mid.y, b2End.x, b2End.y);
        ctx.stroke();

        ctx.restore();
      } else if (ghostBranches.length > 0) {
        ctx.save();
        ctx.lineWidth = Math.max(HUD_THEME.GHOST_ROAD_MIN_WIDTH_PX, roadWidthPx * HUD_THEME.GHOST_ROAD_WIDTH_RATIO);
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

          if (Math.abs(startX - endX) < 0.001 && Math.abs(startY - endY) < 0.001) {
            endX += 0.01;
          }

          const branchCoreGrad = ctx.createLinearGradient(startX, startY, endX, endY);
          branchCoreGrad.addColorStop(0.0, HUD_THEME.GHOST_ROAD_COLOR_JUNCTION);
          branchCoreGrad.addColorStop(0.4, HUD_THEME.GHOST_ROAD_COLOR_MID);
          branchCoreGrad.addColorStop(1.0, HUD_THEME.GHOST_ROAD_COLOR_TIP);

          ctx.strokeStyle = branchCoreGrad;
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
        ctx.restore();
      }
    }

    // 4. Main Route Vector: Single-Pass Path with Active Theme Palette (Guarded Finite Radius)
    if (routePath && Number.isFinite(radius) && radius > 0) {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;

      const routeGrad = ctx.createRadialGradient(centerX, centerY, 5, centerX, centerY, Math.max(10, radius));
      routeGrad.addColorStop(0.0, palette.routeSolid);
      routeGrad.addColorStop(HUD_THEME.ROUTE_FADE_INNER_STOP, palette.routeSolid);
      routeGrad.addColorStop(HUD_THEME.ROUTE_FADE_OUTER_STOP, palette.routeFade);
      routeGrad.addColorStop(1.0, HUD_THEME.ROUTE_COLOR_TRANSPARENT);

      ctx.save();
      ctx.strokeStyle = routeGrad;
      ctx.lineWidth = roadWidthPx;
      ctx.lineCap = HUD_THEME.ROUTE_LINE_CAP;
      ctx.lineJoin = HUD_THEME.ROUTE_LINE_JOIN;
      ctx.stroke(routePath);
      ctx.restore();
    }

    ctx.restore(); // Restore clip

    // 5. Outer Bezel Compass Marks
    if (!isCube && Number.isFinite(radius) && radius > 0) {
      const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
      const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;

      ctx.save();
      ctx.strokeStyle = palette.compassTicks;
      ctx.lineWidth = HUD_THEME.COMPASS_TICKS_WIDTH;
      for (let deg = 0; deg < 360; deg += 30) {
        const rad = (deg * Math.PI) / 180;
        const tickLength = deg % 90 === 0 ? 8 : 4;
        const x1 = centerX + Math.sin(rad) * (radius - 1);
        const y1 = centerY - Math.cos(rad) * (radius - 1);
        const x2 = centerX + Math.sin(rad) * (radius - tickLength);
        const y2 = centerY - Math.cos(rad) * (radius - tickLength);

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 6. Draw Vehicle Chevron (Rider) - Dynamic from Display Settings
    ctx.save();
    ctx.translate(centerX, centerY);

    const arrowSize = Math.max(6, Number(config.arrowSize) || 14);
    const arrowStrokeWidth = Math.max(1.5, Math.round(arrowSize * 0.14));

    ctx.beginPath();
    ctx.moveTo(0, -arrowSize);
    ctx.lineTo(arrowSize * 0.75, arrowSize * 0.75);
    ctx.lineTo(0, arrowSize * 0.3);
    ctx.lineTo(-arrowSize * 0.75, arrowSize * 0.75);
    ctx.closePath();

    const activeThemeKey: HudColorTheme = config.colorTheme || 'white';
    const palette = HUD_COLOR_PALETTES[activeThemeKey] || HUD_COLOR_PALETTES.white;

    ctx.fillStyle = palette.vehicleFill;
    ctx.fill();

    ctx.strokeStyle = HUD_THEME.VEHICLE_STROKE_COLOR;
    ctx.lineWidth = arrowStrokeWidth;
    ctx.stroke();

    ctx.restore();

    ctx.restore();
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

  afterUpdate(() => {
    renderHud();
  });

  $: if ($spatialResult || $hudConfig || $telemetry || $currentRoute || isDummyPreview) {
    if (typeof window !== 'undefined') {
      if (animFrameId) cancelAnimationFrame(animFrameId);
      animFrameId = requestAnimationFrame(renderHud);
    }
  }

  onDestroy(() => {
    if (animFrameId) {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
    if (typeof document !== 'undefined' && handleVisibilityChange) {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  });

  $: activePalette = HUD_COLOR_PALETTES[$hudConfig.colorTheme || 'white'] || HUD_COLOR_PALETTES.white;
</script>

<div class="m3-hud-card" bind:this={containerEl}>
  <div class="m3-card-header">
    <div class="header-left">
      <span class="m3-card-title">{isDummyPreview ? $t.hud.opticsPreview : $t.hud.vectorPreview}</span>
      {#if $hudConfig.showGhostRoads}
        <span class="ghost-badge">
          {#if isDummyPreview}
            {$t.hud.demoCrossroads}
          {:else if $spatialResult.ghostBranches && $spatialResult.ghostBranches.length > 0}
            {$spatialResult.ghostBranches.length} {$t.hud.crossroads}
          {:else}
            {$t.hud.intersectionsOn}
          {/if}
        </span>
      {/if}
    </div>
    <span class="material-symbols-outlined live-icon">visibility</span>
  </div>

  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div
    class="canvas-frame {$hudConfig.shape === 'circle' ? 'circle-frame' : 'cube-frame'}"
    on:dblclick={resetLookAhead}
    on:wheel={(e) => { e.preventDefault(); stepLookAhead(e.deltaY < 0); }}
  >
    <canvas bind:this={canvasEl}></canvas>

    <!-- Look-Ahead Preview Status Pill Badge -->
    {#if $lookAheadOffset > 0}
      <button class="look-ahead-badge" on:click={resetLookAhead} title="Double-Tap to Re-center">
        <span class="material-symbols-outlined" style="font-size: 13px;">visibility</span>
        <span>LOOK AHEAD +{$lookAheadOffset}m</span>
        <span class="recenter-hint">(Tap to Re-center)</span>
      </button>
    {/if}

    <!-- Unified Single Parent Container [roadname \n arrow] taking ~20% of bottom HUD -->
    {#if showTbt && effectiveTbtStep}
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
    {/if}
  </div>

  <div class="m3-chip-row">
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
  </div>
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

  .m3-card-header {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .m3-card-title {
    font-size: 14px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .ghost-badge {
    background: rgba(148, 163, 184, 0.2);
    color: #94a3b8;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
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

  .look-ahead-badge {
    position: absolute;
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(15, 23, 42, 0.90);
    border: 1px solid var(--hud-accent, #38bdf8);
    border-radius: var(--md-shape-corner-full);
    padding: 3px 10px;
    color: var(--hud-accent, #38bdf8);
    font-size: 10px;
    font-weight: 800;
    font-family: var(--md-sys-typescale-font-mono, monospace);
    display: flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
    z-index: 20;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.7);
    animation: pulseLookAhead 1.5s infinite alternate;
  }

  .recenter-hint {
    font-size: 8px;
    color: #94a3b8;
    margin-left: 2px;
  }

  @keyframes pulseLookAhead {
    from { border-color: rgba(56, 189, 248, 0.4); }
    to { border-color: rgba(56, 189, 248, 1.0); }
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
