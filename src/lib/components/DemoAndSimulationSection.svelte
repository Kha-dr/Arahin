<script lang="ts">
  import { onDestroy } from 'svelte';
  import { dev } from '$app/environment';
  import {
    telemetry,
    currentRoute,
    telemetryService,
    loadRoute,
    hudConfig,
    flatMapTiles,
    isJourneyActive
  } from '../stores/spatialStore';
  import { bleService, kilasMapStoreState } from '../services/BleService';
  import { kilasMapSyncState } from '../services/KilasMapSyncService';
  import type { HudShape } from '../engine/types';
  import boardsManifest from '../../../hardware/esp32/boards/boards.json';
  import { RoutesService } from '../services/RoutesService';
  import BinaryStreamInspector from './BinaryStreamInspector.svelte';
  import { t } from '../stores/localeStore';
  import {
    arcadeDriveService,
    arcadeDriveState,
    type ArcadeKeyState
  } from '../services/ArcadeDriveService';
  import {
    pwaMetrics,
    boardMetrics,
    serialLogs,
    pwaLogs,
    recordingState,
    isBoardSerialSupported,
    connectBoardSerial,
    disconnectBoardSerial,
    setBoardMetricsEnabled,
    startRecording,
    stopRecording,
    clearSerialLogs,
    type MetricStats
  } from '../services/LabMetricsStore';

  const bleMetrics = bleService.metrics;

  // Section collapse state (open by default)
  let isSectionOpen = true;
  let isArcadeOpen = true;
  let isPerfLabOpen = true;
  let isConsoleOpen = false;

  const serialSupported = isBoardSerialSupported();
  let serialBusy = false;
  let recordingElapsedSec = 0;
  let elapsedTimer: ReturnType<typeof setInterval> | null = null;
  let copiedDiag = false;
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;
  let keysAttached = false;

  interface DevBoardPreset {
    id: string;
    label: string;
    shape: HudShape;
    width: number;
    height: number;
    planned: boolean;
  }

  const devBoardPresets: DevBoardPreset[] = dev
    ? (boardsManifest.boards ?? []).map((b) => ({
        id: b.id,
        label: b.short_name || b.name,
        shape: b.display.shape === 'circle' ? 'circle' : 'cube',
        width: b.display.width,
        height: b.display.height,
        planned: b.status === 'planned'
      }))
    : [];

  function applyDevBoardPreset(preset: DevBoardPreset) {
    hudConfig.update((c) => ({
      ...c,
      shape: preset.shape,
      width: preset.width,
      height: preset.height,
      diameter: preset.width
    }));
  }

  function setOrientation(target: 'landscape' | 'portrait') {
    hudConfig.update((c) => {
      if (c.shape === 'circle') {
        return {
          ...c,
          displayRotation: target === 'landscape' ? 0 : 90
        };
      }
      const naturalLandscape = (c.width || 240) >= (c.height || 240);
      return {
        ...c,
        displayRotation: (target === 'landscape') === naturalLandscape ? 0 : 90
      };
    });
  }

  $: displayRotation = $hudConfig.displayRotation ?? 0;
  $: isCircleHud = $hudConfig.shape === 'circle';
  $: isQuarterTurn = (displayRotation % 180) !== 0;
  $: effectiveW = isCircleHud
    ? ($hudConfig.diameter || 240)
    : isQuarterTurn
      ? ($hudConfig.height || 240)
      : ($hudConfig.width || 240);
  $: effectiveH = isCircleHud
    ? ($hudConfig.diameter || 240)
    : isQuarterTurn
      ? ($hudConfig.width || 240)
      : ($hudConfig.height || 240);
  $: activeOrientation = (isCircleHud
    ? (displayRotation % 180) === 0
      ? 'landscape'
      : 'portrait'
    : effectiveW >= effectiveH
      ? 'landscape'
      : 'portrait') as 'landscape' | 'portrait';

  async function loadPreset(presetId: string) {
    const preset = RoutesService.getPresetRoute(presetId);
    telemetry.update((t) => ({
      ...t,
      currentLocation: preset.origin
    }));
    await loadRoute(
      preset.origin,
      preset.destination,
      preset.originName,
      preset.destinationName,
      undefined,
      false,
      preset.waypoints,
      preset.travelMode
    );
  }

  function toggleSimulation() {
    if ($telemetry.isSimulating) {
      telemetryService.stopSimulation();
    } else {
      if ($arcadeDriveState.active) {
        arcadeDriveService.stop();
      }
      if ($currentRoute && $currentRoute.points.length >= 2) {
        telemetryService.startSimulation($currentRoute.points, $telemetry.simulationSpeed);
      }
    }
  }

  function handleSpeedChange(e: Event) {
    const val = parseInt((e.target as HTMLInputElement).value, 10);
    telemetryService.setSimulationSpeed(val);
  }

  function handleHeadingSlider(e: Event) {
    const val = parseInt((e.target as HTMLInputElement).value, 10);
    telemetryService.setHeading(val);
  }

  // ==================== ARCADE BIKE FREE-ROAM SIMULATOR ====================

  function toggleArcadeDrive() {
    if ($arcadeDriveState.active) {
      arcadeDriveService.stop();
    } else {
      if ($telemetry.isSimulating) {
        telemetryService.stopSimulation();
      }
      arcadeDriveService.start();
    }
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!target || !(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      target.isContentEditable
    );
  }

  function mapCodeToKey(code: string): keyof ArcadeKeyState | null {
    switch (code) {
      case 'KeyW':
        return 'up';
      case 'KeyS':
        return 'down';
      case 'KeyA':
        return 'left';
      case 'KeyD':
        return 'right';
      default:
        return null;
    }
  }

  function handleArcadeKeyDown(e: KeyboardEvent) {
    if (!$arcadeDriveState.active || isEditableTarget(e.target)) return;
    const key = mapCodeToKey(e.code);
    if (key) {
      e.preventDefault();
      arcadeDriveService.setKeyState({ [key]: true });
    }
  }

  function handleArcadeKeyUp(e: KeyboardEvent) {
    if (!$arcadeDriveState.active || isEditableTarget(e.target)) return;
    const key = mapCodeToKey(e.code);
    if (key) {
      e.preventDefault();
      arcadeDriveService.setKeyState({ [key]: false });
    }
  }

  function handleArcadeWindowBlur() {
    if ($arcadeDriveState.active) {
      arcadeDriveService.setKeyState({ up: false, down: false, left: false, right: false });
    }
  }

  function attachArcadeListeners() {
    if (typeof window === 'undefined' || keysAttached) return;
    window.addEventListener('keydown', handleArcadeKeyDown);
    window.addEventListener('keyup', handleArcadeKeyUp);
    window.addEventListener('blur', handleArcadeWindowBlur);
    keysAttached = true;
  }

  function detachArcadeListeners() {
    if (typeof window === 'undefined' || !keysAttached) return;
    window.removeEventListener('keydown', handleArcadeKeyDown);
    window.removeEventListener('keyup', handleArcadeKeyUp);
    window.removeEventListener('blur', handleArcadeWindowBlur);
    keysAttached = false;
  }

  $: if ($arcadeDriveState.active) {
    attachArcadeListeners();
  } else {
    detachArcadeListeners();
  }

  function setPadKey(key: keyof ArcadeKeyState, pressed: boolean, e?: PointerEvent) {
    if (!$arcadeDriveState.active) return;
    if (pressed && e && e.currentTarget instanceof HTMLElement) {
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported
      }
    }
    arcadeDriveService.setKeyState({ [key]: pressed });
  }

  function formatSteeringLabel(steering: -1 | 0 | 1): string {
    if (steering === -1) return 'LEFT';
    if (steering === 1) return 'RIGHT';
    return 'CENTER';
  }

  // ==================== PERFORMANCE LAB & SERIAL MONITOR ====================

  async function handleToggleUsbSerial() {
    if (serialBusy) return;
    serialBusy = true;
    try {
      if ($boardMetrics.connected) {
        await disconnectBoardSerial();
      } else {
        await connectBoardSerial();
      }
    } finally {
      serialBusy = false;
    }
  }

  async function handleToggleBoardMetrics() {
    if (serialBusy || !$boardMetrics.connected) return;
    serialBusy = true;
    try {
      await setBoardMetricsEnabled(!$boardMetrics.metricsEnabled);
    } finally {
      serialBusy = false;
    }
  }

  function updateElapsed() {
    if ($recordingState.active && $recordingState.startedAt > 0) {
      recordingElapsedSec = Math.max(0, (Date.now() - $recordingState.startedAt) / 1000);
    }
  }

  $: if ($recordingState.active) {
    updateElapsed();
    if (elapsedTimer === null && typeof window !== 'undefined') {
      elapsedTimer = setInterval(updateElapsed, 250);
    }
  } else {
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
    if (copiedTimer !== null) {
      clearTimeout(copiedTimer);
      copiedTimer = null;
    }
    recordingElapsedSec = 0;
  }

  function resetRecording() {
    recordingState.set({
      active: false,
      startedAt: 0,
      sampleCount: 0,
      summary: null
    });
  }

  type MetricTone = 'good' | 'warn' | 'bad' | 'muted';

  function toneMin(val: number, goodMin: number, warnMin: number): MetricTone {
    if (val <= 0) return 'muted';
    if (val >= goodMin) return 'good';
    if (val >= warnMin) return 'warn';
    return 'bad';
  }

  function toneMax(val: number, goodMax: number, warnMax: number, treatZeroAsMuted = true): MetricTone {
    if (treatZeroAsMuted && val <= 0) return 'muted';
    if (val <= goodMax) return 'good';
    if (val <= warnMax) return 'warn';
    return 'bad';
  }

  function formatLogTime(ts: number): string {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
  }

  $: boardMetricsActive = $boardMetrics.connected && $boardMetrics.metricsEnabled;
  $: boardPerfFallbackActive = !boardMetricsActive && $boardMetrics.lastPerfAt > 0;
  $: engineModeLabel = $hudConfig.mapEngineMode ?? 'minimal';
  $: is3dEnabled = $hudConfig.spatialTilt !== false;
  $: tiltAngleVal = $hudConfig.tiltAngle ?? 45;
  $: engineSummary = is3dEnabled
    ? `${engineModeLabel} 3D ${tiltAngleVal}°`
    : `${engineModeLabel} 2D`;
  $: routePtsCount = $currentRoute?.points.length ?? 0;
  $: routeStatusLabel = $telemetry.isSimulating
    ? 'sim'
    : $isJourneyActive
      ? 'active'
      : 'idle';

  function buildDiagnosticReport(): string {
    const iso = new Date().toISOString();
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
    const shape = $hudConfig.shape;
    const zoom = $hudConfig.scaleFactor ?? 2;
    const bannerPct = $hudConfig.tbtHeightPercent ?? 20;
    const bleDev = $bleMetrics.device?.name || '—';
    const mapStore = $kilasMapStoreState.ready
      ? `ready (${$kilasMapStoreState.backend}, ${$kilasMapStoreState.cachedTiles} tiles)`
      : $kilasMapStoreState.supported
        ? 'not ready'
        : '—';

    const lines: string[] = [
      `# Arahin Lab Diagnostic Report`,
      `- **Timestamp**: ${iso}`,
      `- **User-Agent**: ${ua}`,
      `- **Display**: ${shape} ${effectiveW}×${effectiveH} rot=${displayRotation}° | engine=${engineSummary} | zoom=${zoom} px/m | banner=${bannerPct}%`,
      `- **BLE**: device=${bleDev} | status=${$bleMetrics.status} | mapStore=${mapStore}`,
      `- **Route**: ${routePtsCount} pts | state=${routeStatusLabel} | sim=${$telemetry.isSimulating ? 'on' : 'off'} | journey=${$isJourneyActive ? 'active' : 'idle'}`,
      `- **Tiles & Sync**: cached=${$flatMapTiles.size} .akt | sync=${$kilasMapSyncState.phase}${$kilasMapSyncState.totalTiles > 0 ? ` (${$kilasMapSyncState.sentTiles}/${$kilasMapSyncState.totalTiles})` : ''}`,
      ``,
      `## Live Metrics`,
      `- **PWA Compute**: FPS=${$pwaMetrics.canvasFps}, Draw=${$pwaMetrics.canvasDrawMs}ms, Spatial=${$pwaMetrics.spatialCalcMs}ms, GPS=${$pwaMetrics.gpsHz}Hz`,
      `- **BLE Link**: TX=${$pwaMetrics.bleTxHz}Hz, Write=${$pwaMetrics.bleWriteMs}ms, Throughput=${$pwaMetrics.bleBytesPerSec}B/s, Coalesced=${$pwaMetrics.bleCoalesced}`
    ];

    if (boardMetricsActive) {
      lines.push(
        `- **ESP32 Board (@METRIC)**: DrawFPS=${$boardMetrics.drawFps}, BLE_RX=${$boardMetrics.bleRxHz}Hz, DrawCB=${$boardMetrics.drawCbUs}µs, Flush=${$boardMetrics.flushUs}µs, Drops=${$boardMetrics.bleDrops}, DMA=${$boardMetrics.freeDmaKb}/${$boardMetrics.minDmaKb}KB, Heap=${$boardMetrics.freeHeapKb}KB, CPU=${$boardMetrics.cpu0}%/${$boardMetrics.cpu1}%, Stacks=${$boardMetrics.stkMain}/${$boardMetrics.stkLvgl}/${$boardMetrics.stkBle}`
      );
    } else if (boardPerfFallbackActive) {
      lines.push(
        `- **ESP32 Board (PERF)**: DrawHz=${$boardMetrics.drawFps}, BLE_Hz=${$boardMetrics.bleRxHz}, RouteCB=${$boardMetrics.routeCbUs}µs`
      );
    } else {
      lines.push(`- **ESP32 Board**: disconnected / no metrics`);
    }

    if (!$recordingState.active && $recordingState.summary) {
      const s = $recordingState.summary;
      lines.push(
        ``,
        `## Recording Summary (${s.durationSec}s, ${s.sampleCount} samples)`,
        `- Drops=${s.totalBleDrops}, Coalesced=${s.totalBleCoalesced}, MinDMA=${s.minDmaKb}KB`,
        `- CanvasFPS avg=${s.canvasFps.avg} (p95=${s.canvasFps.p95}, min=${s.canvasFps.min})`,
        `- DrawMs avg=${s.canvasDrawMs.avg} (p95=${s.canvasDrawMs.p95}, max=${s.canvasDrawMs.max})`,
        `- BleWriteMs avg=${s.bleWriteMs.avg} (p95=${s.bleWriteMs.p95}, max=${s.bleWriteMs.max})`
      );
    }

    lines.push(``, `## Recent PWA Logs (${$pwaLogs.length})`);
    if ($pwaLogs.length === 0) {
      lines.push(`(none)`);
    } else {
      for (const entry of $pwaLogs) {
        lines.push(`[${formatLogTime(entry.ts)}] [${entry.level.toUpperCase()}] ${entry.message}`);
      }
    }

    lines.push(``, `## ESP32 Serial Console (${$serialLogs.length})`);
    if ($serialLogs.length === 0) {
      lines.push(`(none)`);
    } else {
      for (const entry of $serialLogs) {
        lines.push(`[${formatLogTime(entry.ts)}] ${entry.text}`);
      }
    }

    return lines.join('\n');
  }

  async function handleCopyAllDiagnostics() {
    const report = buildDiagnosticReport();
    try {
      await navigator.clipboard.writeText(report);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = report;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } finally {
        document.body.removeChild(ta);
      }
    }
    copiedDiag = true;
    if (copiedTimer !== null) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedDiag = false;
      copiedTimer = null;
    }, 1800);
  }

  $: summaryRows = $recordingState.summary
    ? ([
        { label: 'PWA Canvas FPS', stats: $recordingState.summary.canvasFps, unit: 'fps' },
        { label: 'PWA Draw', stats: $recordingState.summary.canvasDrawMs, unit: 'ms' },
        { label: 'PWA Spatial', stats: $recordingState.summary.spatialCalcMs, unit: 'ms' },
        { label: 'PWA GPS', stats: $recordingState.summary.gpsHz, unit: 'Hz' },
        { label: 'BLE TX', stats: $recordingState.summary.bleTxHz, unit: 'Hz' },
        { label: 'BLE Write', stats: $recordingState.summary.bleWriteMs, unit: 'ms' },
        { label: 'BLE Throughput', stats: $recordingState.summary.bleBytesPerSec, unit: 'B/s' },
        { label: 'ESP32 Draw FPS', stats: $recordingState.summary.boardDrawFps, unit: 'fps' },
        { label: 'ESP32 BLE RX', stats: $recordingState.summary.boardBleRxHz, unit: 'Hz' },
        { label: 'ESP32 Draw CB', stats: $recordingState.summary.boardDrawCbUs, unit: 'µs' },
        { label: 'ESP32 Flush', stats: $recordingState.summary.boardFlushUs, unit: 'µs' },
        { label: 'ESP32 CPU0', stats: $recordingState.summary.boardCpu0, unit: '%' },
        { label: 'ESP32 CPU1', stats: $recordingState.summary.boardCpu1, unit: '%' },
        { label: 'ESP32 Free DMA', stats: $recordingState.summary.boardFreeDmaKb, unit: 'KB' }
      ] satisfies Array<{ label: string; stats: MetricStats; unit: string }>)
    : [];

  onDestroy(() => {
    detachArcadeListeners();
    arcadeDriveService.stop();
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
    if (copiedTimer !== null) {
      clearTimeout(copiedTimer);
      copiedTimer = null;
    }
  });
</script>

<!-- 
  DEMO, PRESETS & SIMULATION LAB
  ====================================
  All test routes, simulation physics, and diagnostic placeholders are isolated in this component.
  To remove demo/testing tools when deploying for real GPS hardware, simply remove <DemoAndSimulationSection /> from App.svelte.
-->
<section class="m3-card lab-card">
  <!-- Section Title & Collapse Bar -->
  <div class="lab-header">
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div class="lab-title-group" onclick={() => (isSectionOpen = !isSectionOpen)}>
      <span class="material-symbols-outlined lab-icon">science</span>
      <div class="title-texts">
        <div class="title-with-badge">
          <h3 class="lab-title">{$t.sim.title}</h3>
          <span class="m3-demo-badge">DEV / TESTING</span>
        </div>
        <p class="lab-subtitle">
          Presets, virtual movement simulation, and binary diagnostics (removable module).
        </p>
      </div>
    </div>

    <button
      class="m3-collapse-btn"
      onclick={() => (isSectionOpen = !isSectionOpen)}
      aria-label="Toggle section"
      title={isSectionOpen ? 'Collapse Lab' : 'Expand Lab'}
    >
      <span class="material-symbols-outlined">
        {isSectionOpen ? 'expand_less' : 'expand_more'}
      </span>
    </button>
  </div>

  {#if isSectionOpen}
    <div class="lab-content">
      {#if dev && devBoardPresets.length > 0}
        <div class="dev-board-card">
          <div class="dev-board-header">
            <span class="subgroup-title">
              <span class="material-symbols-outlined sub-icon">developer_board</span>
              Board Presets
              <span class="dev-board-meta">
                {isCircleHud ? `Ø${effectiveW}` : `${effectiveW}×${effectiveH}`}{displayRotation !== 0 ? ` · ${displayRotation}°` : ''}
              </span>
            </span>

            <div class="dev-orient-pills" role="group" aria-label="Display Orientation">
              <button
                type="button"
                class="dev-orient-pill"
                class:selected={activeOrientation === 'landscape'}
                onclick={() => setOrientation('landscape')}
              >
                <span class="material-symbols-outlined orient-icon">crop_landscape</span>
                Landscape
              </button>
              <button
                type="button"
                class="dev-orient-pill"
                class:selected={activeOrientation === 'portrait'}
                onclick={() => setOrientation('portrait')}
              >
                <span class="material-symbols-outlined orient-icon">crop_portrait</span>
                Portrait
              </button>
            </div>
          </div>

          <div class="dev-preset-pills">
            {#each devBoardPresets as preset (preset.id)}
              <button
                type="button"
                class="dev-preset-pill"
                class:planned={preset.planned}
                class:selected={$hudConfig.shape === preset.shape &&
                  (preset.shape === 'circle'
                    ? ($hudConfig.diameter || 240) === preset.width
                    : ($hudConfig.width || 240) === preset.width &&
                      ($hudConfig.height || 240) === preset.height)}
                onclick={() => applyDevBoardPreset(preset)}
              >
                <span>{preset.label}</span>
                <span class="dev-preset-dim">
                  {preset.shape === 'circle'
                    ? `Ø${preset.width}`
                    : `${preset.width}×${preset.height}`}
                </span>
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <!-- 1. Demo Preset Routes -->
      <div class="lab-subgroup">
        <span class="subgroup-title">
          <span class="material-symbols-outlined sub-icon">map</span>
          {$t.sim.demoRoutes}
        </span>
        <div class="m3-presets-row">
          {#each RoutesService.getPresetRoutes() as preset (preset.id)}
            <button
              class="m3-filter-chip"
              title={preset.description}
              onclick={() => loadPreset(preset.id)}
            >
              <span class="chip-flag">{preset.flag}</span><span class="chip-label">{preset.label}</span>
            </button>
          {/each}
        </div>
      </div>

      <div class="lab-divider"></div>

      <!-- 2. Simulation Engine Controls -->
      <div class="lab-subgroup">
        <div class="sim-header-row">
          <span class="subgroup-title">
            <span class="material-symbols-outlined sub-icon {$telemetry.isSimulating ? 'active-icon' : ''}">
              {$telemetry.isSimulating ? 'motion_photos_on' : 'motion_photos_off'}
            </span>
            Virtual Route Simulation
          </span>

          <button
            class="m3-sim-button {$telemetry.isSimulating ? 'btn-pause' : 'btn-play'}"
            onclick={toggleSimulation}
            disabled={!$currentRoute || $currentRoute.points.length < 2}
          >
            <span class="material-symbols-outlined">
              {$telemetry.isSimulating ? 'pause' : 'play_arrow'}
            </span>
            <span>{$telemetry.isSimulating ? $t.sim.pauseSim : $t.sim.startSim}</span>
          </button>
        </div>

        {#if $telemetry.isSimulating}
          <div class="m3-progress-track">
            <div
              class="m3-progress-indicator"
              style="width: {($telemetry.simulationProgress * 100).toFixed(1)}%;"
            ></div>
          </div>
        {/if}

        <div class="controls-grid">
          <!-- Sim Speed Slider -->
          <div class="control-box">
            <div class="label-row">
              <span class="ctrl-label">Simulated Speed</span>
              <span class="val-badge">{$telemetry.simulationSpeed} km/h</span>
            </div>
            <input
              type="range"
              min="10"
              max="120"
              step="5"
              value={$telemetry.simulationSpeed}
              oninput={handleSpeedChange}
            />
          </div>

          <!-- Manual Heading Steer Slider (heading-up test) -->
          <div class="control-box">
            <div class="label-row">
              <span class="ctrl-label">Manual Heading Steer</span>
              <span class="val-badge">{$telemetry.heading}°</span>
            </div>
            <input
              type="range"
              min="0"
              max="359"
              step="1"
              value={$telemetry.heading}
              oninput={handleHeadingSlider}
            />
          </div>
        </div>
      </div>

      <div class="lab-divider"></div>

      <!-- 3. Arcade Bike Free-Roam Simulator -->
      <div class="lab-subgroup">
        <div class="sim-header-row">
          <button
            type="button"
            class="sub-collapse-toggle"
            onclick={() => (isArcadeOpen = !isArcadeOpen)}
          >
            <span class="material-symbols-outlined sub-icon {$arcadeDriveState.active ? 'active-icon' : ''}">
              two_wheeler
            </span>
            <span class="subgroup-title">Arcade Bike Free-Roam Simulator</span>
            <span class="material-symbols-outlined chevron-icon">
              {isArcadeOpen ? 'expand_less' : 'expand_more'}
            </span>
          </button>

          <button
            type="button"
            class="m3-sim-button {$arcadeDriveState.active ? 'btn-pause' : 'btn-play'}"
            onclick={toggleArcadeDrive}
          >
            <span class="material-symbols-outlined">
              {$arcadeDriveState.active ? 'stop' : 'sports_motorsports'}
            </span>
            <span>{$arcadeDriveState.active ? 'Stop Free Drive' : 'Start Free Drive'}</span>
          </button>
        </div>

        {#if isArcadeOpen}
          {#if $arcadeDriveState.active}
            <div class="arcade-readout-bar">
              <div class="arcade-stat">
                <span class="stat-label">Speed</span>
                <span class="stat-val">{$arcadeDriveState.speedKmh.toFixed(1)} km/h</span>
              </div>
              <div class="arcade-stat">
                <span class="stat-label">Cruise</span>
                <span class="stat-val">{$arcadeDriveState.targetSpeedKmh.toFixed(1)} km/h</span>
              </div>
              <div class="arcade-stat">
                <span class="stat-label">Heading</span>
                <span class="stat-val">{$arcadeDriveState.heading}°</span>
              </div>
              <div class="arcade-stat">
                <span class="stat-label">Steer</span>
                <span class="stat-val">{formatSteeringLabel($arcadeDriveState.steering)}</span>
              </div>
            </div>
          {/if}

          <div class="arcade-controls-wrap">
            <div class="dpad-grid" role="group" aria-label="Arcade bike controls">
              <div class="dpad-spacer"></div>
              <button
                type="button"
                class="dpad-btn"
                disabled={!$arcadeDriveState.active}
                title="Throttle +Speed (W / Up)"
                onpointerdown={(e) => setPadKey('up', true, e)}
                onpointerup={() => setPadKey('up', false)}
                onpointerleave={() => setPadKey('up', false)}
                onpointercancel={() => setPadKey('up', false)}
              >
                <span class="dpad-glyph">▲</span>
                <span class="dpad-sub">+Speed</span>
              </button>
              <div class="dpad-spacer"></div>

              <button
                type="button"
                class="dpad-btn"
                disabled={!$arcadeDriveState.active}
                title="Steer Left (A / Left)"
                onpointerdown={(e) => setPadKey('left', true, e)}
                onpointerup={() => setPadKey('left', false)}
                onpointerleave={() => setPadKey('left', false)}
                onpointercancel={() => setPadKey('left', false)}
              >
                <span class="dpad-glyph">◀</span>
                <span class="dpad-sub">Steer L</span>
              </button>
              <button
                type="button"
                class="dpad-btn"
                disabled={!$arcadeDriveState.active}
                title="Brake -Speed (S / Down)"
                onpointerdown={(e) => setPadKey('down', true, e)}
                onpointerup={() => setPadKey('down', false)}
                onpointerleave={() => setPadKey('down', false)}
                onpointercancel={() => setPadKey('down', false)}
              >
                <span class="dpad-glyph">▼</span>
                <span class="dpad-sub">-Speed</span>
              </button>
              <button
                type="button"
                class="dpad-btn"
                disabled={!$arcadeDriveState.active}
                title="Steer Right (D / Right)"
                onpointerdown={(e) => setPadKey('right', true, e)}
                onpointerup={() => setPadKey('right', false)}
                onpointerleave={() => setPadKey('right', false)}
                onpointercancel={() => setPadKey('right', false)}
              >
                <span class="dpad-glyph">▶</span>
                <span class="dpad-sub">Steer R</span>
              </button>
            </div>

            <div class="arcade-side-actions">
              <button
                type="button"
                class="dpad-stop-btn"
                disabled={!$arcadeDriveState.active}
                onclick={() => arcadeDriveService.instantStop()}
              >
                STOP (0)
              </button>
              <span class="arcade-hint">
                {$arcadeDriveState.active
                  ? 'Hold W = gas · Release = coast · S = brake · A/D = steer'
                  : 'Start Free Drive to enable WASD & D-pad'}
              </span>
            </div>
          </div>
        {/if}
      </div>

      <div class="lab-divider"></div>

      <!-- 4. Performance Lab & USB Serial Board Monitor -->
      <div class="lab-subgroup">
        <div class="sim-header-row">
          <button
            type="button"
            class="sub-collapse-toggle"
            onclick={() => (isPerfLabOpen = !isPerfLabOpen)}
          >
            <span class="material-symbols-outlined sub-icon">speed</span>
            <span class="subgroup-title">Performance Lab &amp; USB Serial Monitor</span>
            <span class="material-symbols-outlined chevron-icon">
              {isPerfLabOpen ? 'expand_less' : 'expand_more'}
            </span>
          </button>
        </div>

        {#if isPerfLabOpen}
          <!-- Top Control Bar -->
          <div class="perf-control-bar">
            <div class="perf-btn-group">
              <button
                type="button"
                class="lab-action-btn {$boardMetrics.connected ? 'btn-active-danger' : 'btn-active-primary'}"
                disabled={!serialSupported || serialBusy}
                onclick={handleToggleUsbSerial}
              >
                <span class="material-symbols-outlined btn-icon">usb</span>
                <span>{$boardMetrics.connected ? 'Disconnect USB' : 'Connect USB'}</span>
              </button>

              {#if $boardMetrics.connected}
                <button
                  type="button"
                  class="lab-action-btn {$boardMetrics.metricsEnabled ? 'btn-active-good' : ''}"
                  disabled={serialBusy}
                  onclick={handleToggleBoardMetrics}
                >
                  <span>Metrics {$boardMetrics.metricsEnabled ? 'ON' : 'OFF'}</span>
                </button>
                {#if $boardMetrics.portLabel}
                  <span class="port-chip">{$boardMetrics.portLabel}</span>
                {/if}
              {:else if !serialSupported}
                <span class="serial-unsupported">Web Serial unavailable in this browser</span>
              {/if}
            </div>

            <div class="perf-btn-group">
              <button
                type="button"
                class="lab-action-btn {copiedDiag ? 'btn-active-good' : ''}"
                onclick={handleCopyAllDiagnostics}
                title="Copy full diagnostic report (config, metrics, PWA logs, serial console)"
              >
                <span class="material-symbols-outlined btn-icon">
                  {copiedDiag ? 'check' : 'content_copy'}
                </span>
                <span>{copiedDiag ? 'Copied' : 'Copy All'}</span>
              </button>

              <button
                type="button"
                class="lab-action-btn {$recordingState.active ? 'btn-active-danger' : ''}"
                onclick={() => ($recordingState.active ? stopRecording() : startRecording())}
              >
                <span class="material-symbols-outlined btn-icon">
                  {$recordingState.active ? 'stop_circle' : 'fiber_manual_record'}
                </span>
                <span>{$recordingState.active ? 'Stop Record' : 'Start Record'}</span>
              </button>

              {#if $recordingState.active}
                <span class="rec-live-counter">
                  {recordingElapsedSec.toFixed(1)}s · {$recordingState.sampleCount} samples
                </span>
              {/if}

              {#if !$recordingState.active && $recordingState.summary}
                <button
                  type="button"
                  class="lab-action-btn"
                  onclick={resetRecording}
                >
                  Reset
                </button>
              {/if}
            </div>
          </div>

          <!-- 3-Stage Live Numeric Pipeline -->
          <div class="pipeline-grid">
            <!-- Stage 1: PWA Compute -->
            <div class="pipeline-card">
              <div class="pipeline-card-head">
                <span class="stage-badge">1</span>
                <span class="stage-title">PWA Compute</span>
              </div>
              <div class="metric-rows">
                <div class="metric-row">
                  <span class="m-key">Canvas FPS</span>
                  <span class="m-val tone-{toneMin($pwaMetrics.canvasFps, 25, 15)}">{$pwaMetrics.canvasFps}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Draw ms</span>
                  <span class="m-val tone-{toneMax($pwaMetrics.canvasDrawMs, 16, 33)}">{$pwaMetrics.canvasDrawMs}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Spatial ms</span>
                  <span class="m-val tone-{toneMax($pwaMetrics.spatialCalcMs, 16, 33)}">{$pwaMetrics.spatialCalcMs}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">GPS Hz</span>
                  <span class="m-val">{$pwaMetrics.gpsHz}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Engine</span>
                  <span class="m-val m-val-compact">{engineSummary}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Zoom</span>
                  <span class="m-val">{$hudConfig.scaleFactor ?? 2} px/m</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Cached Tiles</span>
                  <span class="m-val">{$flatMapTiles.size}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Route</span>
                  <span class="m-val">{routePtsCount} pts · {routeStatusLabel}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Sync</span>
                  <span class="m-val">{$kilasMapSyncState.phase}</span>
                </div>
              </div>
            </div>

            <!-- Stage 2: BLE Link -->
            <div class="pipeline-card">
              <div class="pipeline-card-head">
                <span class="stage-badge">2</span>
                <span class="stage-title">BLE Link</span>
              </div>
              <div class="metric-rows">
                <div class="metric-row">
                  <span class="m-key">TX Hz</span>
                  <span class="m-val">{$pwaMetrics.bleTxHz}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Write ms</span>
                  <span class="m-val tone-{toneMax($pwaMetrics.bleWriteMs, 20, 50)}">{$pwaMetrics.bleWriteMs}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Throughput B/s</span>
                  <span class="m-val">{$pwaMetrics.bleBytesPerSec}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Coalesced</span>
                  <span class="m-val">{$pwaMetrics.bleCoalesced}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Device</span>
                  <span class="m-val m-val-compact">{$bleMetrics.device?.name || '—'}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">Store</span>
                  <span class="m-val">{$kilasMapStoreState.ready ? 'ready' : '—'}</span>
                </div>
                <div class="metric-row">
                  <span class="m-key">State</span>
                  <span class="m-val">{$bleMetrics.status}</span>
                </div>
              </div>
            </div>

            <!-- Stage 3: ESP32 Board -->
            <div class="pipeline-card {!boardMetricsActive && !boardPerfFallbackActive ? 'pipeline-dimmed' : ''}">
              <div class="pipeline-card-head">
                <span class="stage-badge">3</span>
                <span class="stage-title">ESP32 Board</span>
              </div>

              {#if !boardMetricsActive && !boardPerfFallbackActive}
                <div class="board-placeholder">Connect USB &amp; enable metrics</div>
              {:else if boardPerfFallbackActive}
                <div class="metric-rows">
                  <div class="metric-row">
                    <span class="m-key">BLE Hz</span>
                    <span class="m-val">{$boardMetrics.bleRxHz}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">Draw Hz</span>
                    <span class="m-val tone-{toneMin($boardMetrics.drawFps, 25, 15)}">{$boardMetrics.drawFps}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">Route µs</span>
                    <span class="m-val tone-{toneMax($boardMetrics.routeCbUs, 15000, 35000)}">{$boardMetrics.routeCbUs}</span>
                  </div>
                </div>
                <div class="board-perf-note">Live from PERF serial line</div>
              {:else}
                <div class="metric-rows">
                  <div class="metric-row">
                    <span class="m-key">Draw FPS</span>
                    <span class="m-val tone-{toneMin($boardMetrics.drawFps, 25, 15)}">{$boardMetrics.drawFps}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">BLE RX Hz</span>
                    <span class="m-val">{$boardMetrics.bleRxHz}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">Draw CB µs</span>
                    <span class="m-val tone-{toneMax($boardMetrics.drawCbUs, 15000, 35000)}">{$boardMetrics.drawCbUs}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">Flush µs</span>
                    <span class="m-val tone-{toneMax($boardMetrics.flushUs, 15000, 35000)}">{$boardMetrics.flushUs}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">BLE Drops</span>
                    <span class="m-val tone-{toneMax($boardMetrics.bleDrops, 0, 5, false)}">{$boardMetrics.bleDrops}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">DMA Free / Min KB</span>
                    <span class="m-val tone-{toneMin($boardMetrics.freeDmaKb, 40, 20)}">
                      {$boardMetrics.freeDmaKb} / {$boardMetrics.minDmaKb}
                    </span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">Heap KB</span>
                    <span class="m-val">{$boardMetrics.freeHeapKb}</span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">CPU0 / CPU1 %</span>
                    <span class="m-val tone-{toneMax(Math.max($boardMetrics.cpu0, $boardMetrics.cpu1), 60, 85)}">
                      {$boardMetrics.cpu0}% / {$boardMetrics.cpu1}%
                    </span>
                  </div>
                  <div class="metric-row">
                    <span class="m-key">Stacks (main/lvgl/ble)</span>
                    <span class="m-val">{$boardMetrics.stkMain}/{$boardMetrics.stkLvgl}/{$boardMetrics.stkBle}</span>
                  </div>
                </div>
              {/if}
            </div>
          </div>

          <!-- Frozen Session Summary Table -->
          {#if !$recordingState.active && $recordingState.summary}
            <div class="summary-panel">
              <div class="summary-table-wrap">
                <table class="summary-table">
                  <thead>
                    <tr>
                      <th>Metric</th>
                      <th>Min</th>
                      <th>Avg</th>
                      <th>P95</th>
                      <th>Max</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each summaryRows as row}
                      <tr>
                        <td class="sum-name">{row.label} ({row.unit})</td>
                        <td>{row.stats.min}</td>
                        <td>{row.stats.avg}</td>
                        <td>{row.stats.p95}</td>
                        <td>{row.stats.max}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
              <div class="summary-footer">
                <span>Duration: <strong>{$recordingState.summary.durationSec}s</strong></span>
                <span>Samples: <strong>{$recordingState.summary.sampleCount}</strong></span>
                <span>Total BLE Drops: <strong>{$recordingState.summary.totalBleDrops}</strong></span>
                <span>Total Coalesced: <strong>{$recordingState.summary.totalBleCoalesced}</strong></span>
                <span>Min DMA KB: <strong>{$recordingState.summary.minDmaKb} KB</strong></span>
              </div>
            </div>
          {/if}

          <!-- Collapsible Serial Console Drawer -->
          <div class="serial-drawer">
            <div class="serial-drawer-header">
              <button
                type="button"
                class="serial-drawer-toggle"
                onclick={() => (isConsoleOpen = !isConsoleOpen)}
              >
                <span class="material-symbols-outlined chevron-icon">
                  {isConsoleOpen ? 'expand_less' : 'expand_more'}
                </span>
                <span>Serial Console ({$serialLogs.length})</span>
              </button>
              <button
                type="button"
                class="serial-clear-btn"
                disabled={$serialLogs.length === 0}
                onclick={clearSerialLogs}
              >
                Clear
              </button>
            </div>

            {#if isConsoleOpen}
              <div class="serial-log-box">
                {#if $serialLogs.length === 0}
                  <div class="serial-empty">No serial output yet.</div>
                {:else}
                  {#each $serialLogs as entry}
                    <div class="serial-line {entry.isMetric ? 'serial-line-metric' : ''}">
                      <span class="serial-ts">[{formatLogTime(entry.ts)}]</span>
                      <span class="serial-text">{entry.text}</span>
                    </div>
                  {/each}
                {/if}
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <div class="lab-divider"></div>

      <!-- 5. Full BLE Binary Byte Stream Inspector & Payload Specification -->
      <BinaryStreamInspector />
    </div>
  {/if}
</section>

<style>
  .lab-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 14px 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    box-shadow: var(--md-elevation-1);
  }

  .lab-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .lab-title-group {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    cursor: pointer;
    flex: 1;
  }

  .lab-icon {
    font-size: 22px;
    color: var(--md-sys-color-primary);
    margin-top: 1px;
  }

  .title-texts {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .title-with-badge {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .lab-title {
    font-size: 14px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .m3-demo-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .lab-subtitle {
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-collapse-btn {
    width: 32px;
    height: 32px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    transition: all 0.2s;
  }

  .m3-collapse-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .lab-content {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding-top: 6px;
  }

  .dev-board-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .dev-board-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .dev-board-meta {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 600;
    color: var(--md-sys-color-primary);
    margin-left: 2px;
  }

  .dev-orient-pills {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .dev-orient-pill,
  .dev-preset-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 9px;
    border-radius: var(--md-shape-corner-full);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s;
  }

  .orient-icon {
    font-size: 14px;
  }

  .dev-preset-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .dev-preset-pill.planned {
    border-style: dashed;
  }

  .dev-orient-pill:hover,
  .dev-preset-pill:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .dev-orient-pill.selected,
  .dev-preset-pill.selected {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border-color: var(--md-sys-color-primary);
    border-style: solid;
  }

  .dev-preset-dim {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    opacity: 0.8;
  }

  .lab-subgroup {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .subgroup-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .sub-icon {
    font-size: 18px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .active-icon {
    color: var(--hud-telemetry-amber);
    animation: spinSlow 4s linear infinite;
  }

  @keyframes spinSlow {
    to {
      transform: rotate(360deg);
    }
  }

  .m3-presets-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    padding: 2px 0;
  }

  .m3-filter-chip {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 6px 8px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    font-size: 11.5px;
    font-weight: 500;
    white-space: nowrap;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .chip-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .m3-filter-chip:hover {
    background: var(--md-sys-color-secondary-container);
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-secondary-container);
  }

  .lab-divider {
    height: 1px;
    background: var(--md-sys-color-outline-variant);
    margin: 2px 0;
  }

  .sim-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .m3-sim-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 16px;
    border-radius: var(--md-shape-corner-full);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.3px;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .btn-play {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    border: 1px solid var(--md-sys-color-primary);
  }

  .btn-play:hover:not(:disabled) {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .btn-pause {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    border: 1px solid var(--md-sys-color-error);
  }

  .m3-sim-button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .m3-progress-track {
    height: 4px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: 2px;
    overflow: hidden;
  }

  .m3-progress-indicator {
    height: 100%;
    background: var(--md-sys-color-primary);
    transition: width 0.1s linear;
  }

  .controls-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  @media (max-width: 520px) {
    .controls-grid {
      grid-template-columns: 1fr;
    }
  }

  .control-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: var(--md-sys-color-surface-container-high);
    padding: 8px 12px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .ctrl-label {
    font-size: 11px;
    font-weight: 500;
    color: var(--md-sys-color-on-surface-variant);
  }

  .val-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 700;
    color: var(--md-sys-color-primary);
  }

  input[type="range"] {
    accent-color: var(--md-sys-color-primary);
    cursor: pointer;
  }

  .sub-collapse-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: transparent;
    border: none;
    padding: 0;
    color: var(--md-sys-color-on-surface);
    cursor: pointer;
    text-align: left;
  }

  .chevron-icon {
    font-size: 18px;
    color: var(--md-sys-color-on-surface-variant);
  }

  /* Arcade Bike Free-Roam Simulator */
  .arcade-readout-bar {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  @media (max-width: 520px) {
    .arcade-readout-bar {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  .arcade-stat {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .stat-label {
    font-size: 10px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .stat-val {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 12px;
    font-weight: 700;
    color: var(--md-sys-color-primary);
  }

  .arcade-controls-wrap {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
  }

  .dpad-grid {
    display: grid;
    grid-template-columns: repeat(3, 64px);
    gap: 6px;
  }

  .dpad-spacer {
    width: 64px;
  }

  .dpad-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    height: 44px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    cursor: pointer;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
    transition: background 0.12s, border-color 0.12s;
  }

  .dpad-btn:hover:not(:disabled) {
    border-color: var(--md-sys-color-primary);
    background: var(--md-sys-color-secondary-container);
  }

  .dpad-btn:active:not(:disabled) {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .dpad-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .dpad-glyph {
    font-size: 13px;
    line-height: 1;
  }

  .dpad-sub {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .arcade-side-actions {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 8px;
    flex: 1;
    min-width: 150px;
  }

  .dpad-stop-btn {
    padding: 8px 16px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    border: 1px solid var(--md-sys-color-error);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
  }

  .dpad-stop-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .arcade-hint {
    font-size: 10px;
    color: var(--md-sys-color-on-surface-variant);
    text-align: right;
  }

  /* Performance Lab & USB Serial Monitor */
  .perf-control-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .perf-btn-group {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .lab-action-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 11px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .lab-action-btn:hover:not(:disabled) {
    border-color: var(--md-sys-color-primary);
  }

  .lab-action-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .btn-icon {
    font-size: 15px;
  }

  .btn-active-primary {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border-color: var(--md-sys-color-primary);
  }

  .btn-active-danger {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    border-color: var(--md-sys-color-error);
  }

  .btn-active-good {
    background: rgba(129, 201, 149, 0.16);
    color: #81c995;
    border-color: rgba(129, 201, 149, 0.5);
  }

  .port-chip,
  .serial-unsupported,
  .rec-live-counter {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .rec-live-counter {
    color: var(--hud-telemetry-amber);
    font-weight: 600;
  }

  .pipeline-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }

  @media (max-width: 720px) {
    .pipeline-grid {
      grid-template-columns: 1fr;
    }
  }

  .pipeline-card {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 9px 11px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .pipeline-dimmed {
    opacity: 0.72;
  }

  .pipeline-card-head {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .stage-badge {
    width: 16px;
    height: 16px;
    border-radius: var(--md-shape-corner-full);
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    color: var(--md-sys-color-primary);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .stage-title {
    font-size: 11px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .metric-rows {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .metric-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 11px;
  }

  .m-key {
    color: var(--md-sys-color-on-surface-variant);
    font-size: 10px;
  }

  .m-val {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .m-val-compact {
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    font-size: 10px;
  }

  .board-perf-note {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.78;
    margin-top: 2px;
  }

  .tone-good {
    color: #81c995;
  }

  .tone-warn {
    color: var(--hud-telemetry-amber);
  }

  .tone-bad {
    color: var(--md-sys-color-error);
  }

  .tone-muted {
    color: var(--md-sys-color-on-surface-variant);
  }

  .board-placeholder {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    color: var(--md-sys-color-outline);
    padding: 16px 6px;
    text-align: center;
  }

  /* Frozen Session Summary Table */
  .summary-panel {
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-small);
    overflow: hidden;
  }

  .summary-table-wrap {
    overflow-x: auto;
  }

  .summary-table {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
  }

  .summary-table th,
  .summary-table td {
    padding: 5px 8px;
    text-align: right;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .summary-table th:first-child,
  .summary-table td:first-child {
    text-align: left;
  }

  .summary-table th {
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
    font-weight: 700;
  }

  .sum-name {
    color: var(--md-sys-color-on-surface);
  }

  .summary-footer {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    padding: 7px 10px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    color: var(--md-sys-color-on-surface-variant);
    background: var(--md-sys-color-surface-container-high);
  }

  .summary-footer strong {
    color: var(--md-sys-color-on-surface);
  }

  /* Collapsible Serial Console Drawer */
  .serial-drawer {
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-small);
    overflow: hidden;
  }

  .serial-drawer-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    background: var(--md-sys-color-surface-container-high);
  }

  .serial-drawer-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: transparent;
    border: none;
    padding: 0;
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .serial-clear-btn {
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-extra-small);
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface-variant);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    cursor: pointer;
  }

  .serial-clear-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .serial-log-box {
    max-height: 180px;
    overflow-y: auto;
    padding: 6px 10px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    line-height: 1.45;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .serial-empty {
    color: var(--md-sys-color-outline);
    font-style: italic;
  }

  .serial-line {
    display: flex;
    gap: 6px;
    color: var(--md-sys-color-on-surface);
    word-break: break-word;
  }

  .serial-line-metric {
    color: var(--md-sys-color-outline);
    opacity: 0.72;
  }

  .serial-ts {
    color: var(--md-sys-color-on-surface-variant);
    flex-shrink: 0;
  }
</style>
