<script lang="ts">
  import { onMount, afterUpdate, onDestroy } from 'svelte';
  import { spatialResult, hudConfig, telemetry, currentRoute, activeTbtGuidance } from '../stores/spatialStore';
  import { NAVIGATION_CONFIG } from '../config/navigationConfig';
  import type { ManeuverType } from '../engine/types';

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
      .replace(/^(Head|Turn left onto|Turn right onto|Belok kiri|Belok kanan|Continue onto|Take the ramp onto|Arrive at destination|Head towards destination)\s*/i, '')
      .trim();
  }

  let canvasEl: HTMLCanvasElement;
  let containerEl: HTMLDivElement;
  let animFrameId: number | null = null;

  $: tbtStep = $activeTbtGuidance.currentStep;
  $: isTurnNow = $activeTbtGuidance.distanceToManeuverMeters <= NAVIGATION_CONFIG.TBT_MANEUVER_TRIGGER_METERS;

  function renderHud() {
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

    // Helper to build the main route Path2D directly from binary byte stream
    const buildRoutePath = () => {
      const path = new Path2D();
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

    const hasRoute = bytes && bytes.length >= 4;
    const routePath = hasRoute ? buildRoutePath() : null;

    // 3. Ghost Road Branches: Smooth Slate Crossroads (Guarded Finite Coords)
    if (config.showGhostRoads !== false && ghostBranches.length > 0) {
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

        // Finite safety check
        if (!Number.isFinite(startX) || !Number.isFinite(startY) || !Number.isFinite(endX) || !Number.isFinite(endY)) {
          continue;
        }

        // Avoid zero-length gradient crash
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

    // 4. Main Route Vector: Single-Pass Pure White Path (Guarded Finite Radius)
    if (routePath && Number.isFinite(radius) && radius > 0) {
      const routeGrad = ctx.createRadialGradient(centerX, centerY, 5, centerX, centerY, Math.max(10, radius));
      routeGrad.addColorStop(0.0, HUD_THEME.ROUTE_COLOR_SOLID);
      routeGrad.addColorStop(HUD_THEME.ROUTE_FADE_INNER_STOP, HUD_THEME.ROUTE_COLOR_SOLID);
      routeGrad.addColorStop(HUD_THEME.ROUTE_FADE_OUTER_STOP, HUD_THEME.ROUTE_COLOR_FADE);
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
      ctx.save();
      ctx.strokeStyle = HUD_THEME.COMPASS_TICKS_COLOR;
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

    ctx.fillStyle = HUD_THEME.VEHICLE_FILL_COLOR;
    ctx.fill();

    ctx.strokeStyle = HUD_THEME.VEHICLE_STROKE_COLOR;
    ctx.lineWidth = arrowStrokeWidth;
    ctx.stroke();

    ctx.restore();

    ctx.restore();
  }

  onMount(() => {
    renderHud();
  });

  afterUpdate(() => {
    renderHud();
  });

  $: if ($spatialResult || $hudConfig || $telemetry || $currentRoute) {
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
  });
</script>

<div class="m3-hud-card" bind:this={containerEl}>
  <div class="m3-card-header">
    <div class="header-left">
      <span class="m3-card-title">HUD White Vector Preview</span>
      {#if $hudConfig.showGhostRoads}
        <span class="ghost-badge">
          {#if $spatialResult.ghostBranches && $spatialResult.ghostBranches.length > 0}
            {$spatialResult.ghostBranches.length} CROSSROADS
          {:else}
            INTERSECTIONS ON
          {/if}
        </span>
      {/if}
    </div>
    <span class="material-symbols-outlined live-icon">visibility</span>
  </div>

  <div class="canvas-frame {$hudConfig.shape === 'circle' ? 'circle-frame' : 'cube-frame'}">
    <canvas bind:this={canvasEl}></canvas>

    <!-- Minimal HUD Turn-by-Turn & Lane Guidance Overlay (Positioned at bottom) -->
    {#if ($hudConfig.showTurnByTurn ?? true) && $currentRoute && tbtStep}
      <div class="hud-tbt-overlay" class:turn-now={isTurnNow}>
        {#if getCleanRoadName(tbtStep.streetName)}
          <span class="hud-tbt-road">
            {getCleanRoadName(tbtStep.streetName)}
          </span>
        {/if}

        <div class="hud-tbt-pill">
          <span class="material-symbols-outlined hud-tbt-icon">
            {getManeuverIcon(tbtStep.maneuver)}
          </span>
          <span class="hud-tbt-dist">
            {formatTbtDistance($activeTbtGuidance.distanceToManeuverMeters)}
          </span>
        </div>

        {#if tbtStep.lanes && tbtStep.lanes.length > 1 && $activeTbtGuidance.showLanes}
          <div class="hud-tbt-lanes">
            {#each tbtStep.lanes as lane}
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
    {/if}
  </div>

  <div class="m3-chip-row">
    <span class="m3-assist-chip shape-chip">
      <span class="material-symbols-outlined chip-icon">
        {$hudConfig.shape === 'circle' ? 'radio_button_unchecked' : 'crop_square'}
      </span>
      {$hudConfig.shape.toUpperCase()}
      {$hudConfig.shape === 'cube'
        ? `${$hudConfig.width || 240}×${$hudConfig.height || 240}`
        : `Ø${$hudConfig.diameter || 240}`}
    </span>
    <span class="m3-assist-chip scale-chip">
      <span class="material-symbols-outlined chip-icon">zoom_in</span>
      {($hudConfig.scaleFactor || 2.0).toFixed(1)} px/m
    </span>
    <span class="m3-assist-chip width-chip">
      <span class="material-symbols-outlined chip-icon">straighten</span>
      {($hudConfig.roadWidthMeters || 5.0).toFixed(1)}m ({Math.round(
        ($hudConfig.roadWidthMeters || 5.0) * ($hudConfig.scaleFactor || 2.0)
      )}px)
    </span>
    <span class="m3-assist-chip arrow-chip">
      <span class="material-symbols-outlined chip-icon">navigation</span>
      {$hudConfig.arrowSize || 14}px arrow
    </span>
    <span class="m3-assist-chip nodes-chip">
      <span class="material-symbols-outlined chip-icon">alt_route</span>
      {($spatialResult.ghostBranches || []).length} cross streets
    </span>
  </div>
</div>

<style>
  .m3-hud-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    padding: 18px;
    background: var(--md-sys-color-surface-container);
    border-radius: var(--md-shape-corner-extra-large);
    border: 1px solid var(--md-sys-color-outline-variant);
    box-shadow: var(--md-elevation-1);
  }

  .m3-card-header {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 4px;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .m3-card-title {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--md-sys-color-on-surface);
  }

  .ghost-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .live-icon {
    font-size: 18px;
    color: var(--md-sys-color-on-surface);
  }

  .canvas-frame {
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
    padding: 6px;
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

  canvas {
    display: block;
  }

  /* Minimal Integrated HUD Turn-by-Turn & Lane Guidance Overlay (Positioned below vehicle) */
  .hud-tbt-overlay {
    position: absolute;
    bottom: 14px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    pointer-events: none;
    z-index: 10;
    user-select: none;
  }

  .hud-tbt-pill {
    display: flex;
    align-items: center;
    gap: 6px;
    background: rgba(10, 15, 26, 0.85);
    border: 1px solid rgba(255, 255, 255, 0.2);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    padding: 3px 10px;
    border-radius: 16px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);
    transition: all 0.2s ease;
  }

  .hud-tbt-icon {
    font-size: 18px;
    color: #38bdf8;
    font-variation-settings: 'FILL' 1, 'wght' 700;
  }

  .hud-tbt-dist {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    font-size: 13px;
    font-weight: 800;
    color: #ffffff;
    letter-spacing: -0.02em;
  }

  .hud-tbt-overlay.turn-now .hud-tbt-pill {
    background: rgba(0, 230, 118, 0.25);
    border-color: #00e676;
    animation: hudTurnPulse 1s infinite alternate;
  }

  .hud-tbt-overlay.turn-now .hud-tbt-icon,
  .hud-tbt-overlay.turn-now .hud-tbt-dist {
    color: #00e676;
  }

  @keyframes hudTurnPulse {
    0% { transform: scale(1); }
    100% { transform: scale(1.08); }
  }

  .hud-tbt-road {
    font-family: var(--md-sys-typescale-font-brand, sans-serif);
    font-size: 9px;
    font-weight: 600;
    color: rgba(255, 255, 255, 0.8);
    max-width: 140px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    letter-spacing: 0.2px;
    background: rgba(0, 0, 0, 0.55);
    padding: 1px 6px;
    border-radius: 4px;
  }

  .hud-tbt-lanes {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 1px;
    background: rgba(0, 0, 0, 0.65);
    padding: 2px 6px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.1);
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
