<script lang="ts">
  import { telemetry, spatialResult, currentRoute, telemetryService, isRerouting } from '../stores/spatialStore';
  import { t } from '../stores/localeStore';

  function getCardinal(deg: number): string {
    const directions = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
    const index = Math.round(((deg % 360) / 22.5)) % 16;
    return directions[index];
  }

  async function toggleLiveTracking() {
    if ($telemetry.isTracking) {
      telemetryService.stopTracking();
    } else {
      telemetryService.startTracking();
    }
  }

  function formatDistance(meters: number): string {
    const rounded = Math.round(Number(meters) || 0);
    if (rounded >= 1000) {
      return `${(rounded / 1000).toFixed(1)} km`;
    }
    return `${rounded} m`;
  }
</script>

<div class="m3-telemetry-grid">
  <!-- Heading & Compass Card -->
  <div class="m3-card heading-card">
    <div class="card-top">
      <span class="card-caption">{$t.telemetry.heading}</span>
      <span class="material-symbols-outlined icon-blue">explore</span>
    </div>
    <div class="card-main">
      <span class="primary-value heading-num">
        {String($telemetry.heading).padStart(3, '0')}°
      </span>
      <span class="cardinal-badge">{getCardinal($telemetry.heading)}</span>
    </div>
    <div class="compass-strip">
      <div class="compass-marker" style="transform: translateX({-($telemetry.heading % 360) * 0.5}px);">
        <span>W</span><span>·</span><span>NW</span><span>·</span><span>N</span><span>·</span><span>NE</span><span>·</span><span>E</span><span>·</span><span>SE</span><span>·</span><span>S</span><span>·</span><span>SW</span><span>·</span><span>W</span><span>·</span><span>NW</span><span>·</span><span>N</span>
      </div>
    </div>
  </div>

  <!-- Speed Card -->
  <div class="m3-card speed-card">
    <div class="card-top">
      <span class="card-caption">{$t.telemetry.speed}</span>
      <span class="material-symbols-outlined icon-blue">speed</span>
    </div>
    <div class="card-main">
      <span class="primary-value speed-num">
        {$telemetry.speed !== null ? $telemetry.speed : '--'}
      </span>
      <span class="unit-text">KM/H</span>
    </div>
    <div class="status-indicator">
      {#if $telemetry.isSimulating}
        <span class="m3-badge sim-badge">SIMULATING</span>
      {:else if $telemetry.isTracking}
        {#if $telemetry.currentLocation}
          <span class="m3-badge live-badge">GPS ±{$telemetry.accuracy ?? 0}m</span>
        {:else}
          <span class="m3-badge acquiring-badge">{$t.telemetry.acquiringGps}</span>
        {/if}
      {:else}
        <span class="m3-badge idle-badge">STANDBY</span>
      {/if}
    </div>
  </div>

  <!-- Distance to Destination Card -->
  <div class="m3-card dist-card">
    <div class="card-top">
      <span class="card-caption">{$t.telemetry.remaining}</span>
      <span class="material-symbols-outlined icon-amber">flag</span>
    </div>
    <div class="card-main">
      <span class="primary-value dist-num">
        {$spatialResult.distanceToDestinationMeters > 0
          ? formatDistance($spatialResult.distanceToDestinationMeters)
          : ($currentRoute ? formatDistance($currentRoute.distanceMeters) : '--')}
      </span>
    </div>
    <div class="status-indicator">
      {#if $isRerouting}
        <span class="m3-badge rerouting-badge">REROUTING...</span>
      {:else if $spatialResult.isOffRoute}
        <span class="m3-badge offroute-badge">OFF ROUTE ({Math.round($spatialResult.crossTrackDistanceMeters)}m)</span>
      {:else if $currentRoute}
        <span class="m3-badge source-badge">{$currentRoute.source.toUpperCase()}</span>
      {:else if $telemetry.currentLocation}
        <span class="m3-badge gps-ready-badge">
          {$telemetry.currentLocation.lat.toFixed(4)}, {$telemetry.currentLocation.lng.toFixed(4)}
        </span>
      {:else}
        <span class="m3-badge idle-badge">{$t.telemetry.noRoute}</span>
      {/if}
    </div>
  </div>

  <!-- Live Service GPS Toggle Action -->
  <div class="service-container">
    <button
      class="m3-button {$telemetry.isTracking ? 'btn-stop' : 'btn-start'}"
      on:click={toggleLiveTracking}
    >
      <span class="material-symbols-outlined btn-icon">
        {$telemetry.isTracking ? 'location_on' : 'my_location'}
      </span>
      <span>{$telemetry.isTracking ? $t.telemetry.gpsActive : 'START GPS'}</span>
    </button>
  </div>
</div>

<style>
  .m3-telemetry-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 10px;
    width: 100%;
  }

  .m3-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    box-shadow: var(--md-elevation-1);
    transition: transform 0.2s, box-shadow 0.2s;
  }

  .m3-card:hover {
    box-shadow: var(--md-elevation-2);
  }

  .card-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .card-caption {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    letter-spacing: 0.8px;
    color: var(--md-sys-color-on-surface-variant);
    font-weight: 700;
  }

  .icon-blue {
    color: var(--md-sys-color-primary);
    font-size: 18px;
  }
  .icon-amber {
    color: var(--hud-telemetry-amber);
    font-size: 18px;
  }

  .card-main {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin: 6px 0;
  }

  .primary-value {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 22px;
    font-weight: 700;
    line-height: 1;
  }

  .heading-num {
    color: var(--md-sys-color-primary);
  }
  .speed-num {
    color: var(--md-sys-color-on-surface);
  }
  .dist-num {
    color: var(--md-sys-color-on-surface);
  }

  .cardinal-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 12px;
    font-weight: 800;
    color: var(--md-sys-color-on-primary-container);
    background: var(--md-sys-color-primary-container);
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
  }

  .unit-text {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant);
    font-weight: 600;
  }

  .compass-strip {
    height: 14px;
    overflow: hidden;
    position: relative;
    border-top: 1px solid var(--md-sys-color-outline-variant);
    padding-top: 2px;
    mask-image: linear-gradient(to right, transparent, black 15%, black 85%, transparent);
  }

  .compass-marker {
    display: flex;
    gap: 8px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-outline);
    white-space: nowrap;
    transition: transform 0.1s linear;
  }

  .status-indicator {
    display: flex;
    align-items: center;
  }

  .m3-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    text-transform: uppercase;
  }

  .sim-badge {
    background: rgba(253, 214, 99, 0.15);
    color: var(--hud-telemetry-amber);
  }

  .live-badge {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .acquiring-badge {
    background: rgba(253, 214, 99, 0.15);
    color: var(--hud-telemetry-amber);
    animation: pulse 1.5s infinite;
  }

  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
  }

  .gps-ready-badge {
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-primary);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .idle-badge {
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-outline);
  }

  .source-badge {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .rerouting-badge {
    background: #ea4335;
    color: #ffffff;
    font-weight: 800;
    animation: pulse 1s infinite;
  }

  .offroute-badge {
    background: rgba(234, 67, 53, 0.15);
    color: #ea4335;
    border: 1px solid rgba(234, 67, 53, 0.3);
  }

  .service-container {
    display: flex;
    align-items: stretch;
  }

  .m3-button {
    width: 100%;
    min-height: 52px;
    border-radius: var(--md-shape-corner-large);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.5px;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
    box-shadow: var(--md-elevation-1);
  }

  .btn-start {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .btn-start:hover {
    background: #a8c7fa;
    color: #041e49;
    box-shadow: var(--md-elevation-2);
  }

  .btn-stop {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border: 1.5px solid var(--md-sys-color-primary);
  }

  .btn-stop:hover {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .btn-icon {
    font-size: 18px;
  }
</style>
