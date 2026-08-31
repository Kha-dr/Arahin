<script lang="ts">
  import {
    telemetry,
    currentRoute,
    telemetryService,
    loadRoute
  } from '../stores/spatialStore';
  import { RoutesService } from '../services/RoutesService';
  import BinaryStreamInspector from './BinaryStreamInspector.svelte';
  import { t } from '../stores/localeStore';

  // Section collapse state (open by default)
  let isSectionOpen = true;

  async function loadPreset(presetId: string) {
    const preset = RoutesService.getPresetRoute(presetId);
    telemetry.update((t) => ({
      ...t,
      currentLocation: preset.origin
    }));
    await loadRoute(preset.origin, preset.destination);
  }

  function toggleSimulation() {
    if ($telemetry.isSimulating) {
      telemetryService.stopSimulation();
    } else {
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
    <div class="lab-title-group" on:click={() => (isSectionOpen = !isSectionOpen)}>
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
      on:click={() => (isSectionOpen = !isSectionOpen)}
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
      <!-- 1. Demo Preset Routes -->
      <div class="lab-subgroup">
        <span class="subgroup-title">
          <span class="material-symbols-outlined sub-icon">map</span>
          {$t.sim.demoRoutes}
        </span>
        <div class="m3-presets-row">
          <button class="m3-filter-chip" on:click={() => loadPreset('monas-to-gbk')}>
            <span class="chip-flag">🇮🇩</span> Monas → GBK
          </button>
          <button class="m3-filter-chip" on:click={() => loadPreset('eiffel-to-louvre')}>
            <span class="chip-flag">🇫🇷</span> Eiffel → Louvre
          </button>
          <button class="m3-filter-chip" on:click={() => loadPreset('shibuya-to-shinjuku')}>
            <span class="chip-flag">🇯🇵</span> Shibuya → Shinjuku
          </button>
          <button class="m3-filter-chip" on:click={() => loadPreset('golden-gate')}>
            <span class="chip-flag">🇺🇸</span> Golden Gate
          </button>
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
            on:click={toggleSimulation}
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
              on:input={handleSpeedChange}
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
              on:input={handleHeadingSlider}
            />
          </div>
        </div>
      </div>

      <div class="lab-divider"></div>

      <!-- 3. Full BLE Binary Byte Stream Inspector & Payload Specification -->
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
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    padding: 2px 0;
    scrollbar-width: none;
  }

  .m3-presets-row::-webkit-scrollbar {
    display: none;
  }

  .m3-filter-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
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
</style>
