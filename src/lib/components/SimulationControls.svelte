<script lang="ts">
  import { telemetry, currentRoute, telemetryService } from '../stores/spatialStore';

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

<div class="m3-card sim-card">
  <div class="sim-header">
    <div class="header-left">
      <span class="material-symbols-outlined sim-icon {$telemetry.isSimulating ? 'active-icon' : ''}">
        {$telemetry.isSimulating ? 'motion_photos_on' : 'motion_photos_off'}
      </span>
      <span class="m3-card-title">Route Simulation & Heading</span>
    </div>

    <button
      class="m3-button {$telemetry.isSimulating ? 'btn-pause' : 'btn-play'}"
      on:click={toggleSimulation}
      disabled={!$currentRoute || $currentRoute.points.length < 2}
    >
      <span class="material-symbols-outlined">
        {$telemetry.isSimulating ? 'pause' : 'play_arrow'}
      </span>
      <span>{$telemetry.isSimulating ? 'PAUSE' : 'PLAY SIM'}</span>
    </button>
  </div>

  <!-- M3 Linear Progress Indicator for Simulation -->
  {#if $telemetry.isSimulating}
    <div class="m3-progress-track">
      <div class="m3-progress-indicator" style="width: {($telemetry.simulationProgress * 100).toFixed(1)}%;"></div>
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
        <span class="ctrl-label">Heading Bearing</span>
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

<style>
  .sim-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    box-shadow: var(--md-elevation-1);
  }

  .sim-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .sim-icon {
    font-size: 20px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .sim-icon.active-icon {
    color: var(--hud-telemetry-amber);
    animation: spinSlow 4s linear infinite;
  }

  @keyframes spinSlow {
    to { transform: rotate(360deg); }
  }

  .m3-card-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .m3-button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 6px 14px;
    border-radius: var(--md-shape-corner-full);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.3px;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .btn-play {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border: 1px solid var(--md-sys-color-primary);
  }

  .btn-play:hover:not(:disabled) {
    background: #007048;
    color: #ffffff;
  }

  .btn-pause {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    border: 1px solid var(--md-sys-color-error);
  }

  .m3-button:disabled {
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
    gap: 12px;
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
    color: var(--hud-compass-cyan);
  }

  input[type="range"] {
    accent-color: var(--md-sys-color-primary);
    cursor: pointer;
  }
</style>
