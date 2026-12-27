<script lang="ts">
  import { currentRoute, clearRoute, exportCurrentGpx, downloadGpxFile, breadcrumbs, backtrackTrail, removeRouteStop } from '../stores/spatialStore';
  import { t } from '../stores/localeStore';

  export let onOpenFullMap: () => void = () => {};

  function formatDistance(meters: number): string {
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)} km`;
    }
    return `${meters} m`;
  }

  function formatDuration(seconds: number): string {
    const mins = Math.round(seconds / 60);
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      const remMins = mins % 60;
      return `${hrs}h ${remMins}m`;
    }
    return `${mins} min`;
  }

  function handleExportGpx() {
    try {
      const name = $currentRoute?.summary || 'Arahin_Route';
      const xml = exportCurrentGpx(name);
      downloadGpxFile(xml, name.replace(/[^a-zA-Z0-9_-]/g, '_'));
    } catch (err) {
      console.warn('GPX export failed:', err);
    }
  }
</script>

{#if $currentRoute}
  <div class="m3-route-summary-card">
    <div class="route-header">
      <div class="header-badge-group">
        <span class="material-symbols-outlined route-icon">alt_route</span>
        <span class="route-title">{$t.app.route}</span>
        <span class="m3-source-tag">{$currentRoute.source.toUpperCase()}</span>
      </div>

      <div class="header-actions">
        <button class="m3-icon-btn" on:click={handleExportGpx} title="Export GPX File">
          <span class="material-symbols-outlined">file_download</span>
          <span>GPX</span>
        </button>

        <button class="m3-full-map-btn" on:click={onOpenFullMap} title={$t.map.fullRouteModal}>
          <span class="material-symbols-outlined">map</span>
          <span>{$t.map.fullRouteModal}</span>
        </button>

        <button class="m3-icon-btn m3-clear-route-btn" on:click={clearRoute} title={$t.map.clearRoute}>
          <span class="material-symbols-outlined">close</span>
          <span>{$t.map.clearRoute}</span>
        </button>
      </div>
    </div>

    <!-- Origin & Destination Timeline -->
    <div class="timeline-container">
      <!-- Origin -->
      <div class="timeline-item">
        <div class="timeline-marker origin-marker">
          <div class="marker-dot"></div>
          <div class="marker-line"></div>
        </div>
        <div class="timeline-content">
          <div class="point-label">{$t.map.origin}</div>
          <div class="point-name">{$currentRoute.originName || 'Starting Point'}</div>
          <div class="point-coords">
            {$currentRoute.origin.lat.toFixed(5)}, {$currentRoute.origin.lng.toFixed(5)}
          </div>
        </div>
      </div>

      <!-- Intermediate Waypoints (Stops) -->
      {#if $currentRoute.waypoints && $currentRoute.waypoints.length > 0}
        {#each $currentRoute.waypoints as wp, wpIdx}
          <div class="timeline-item">
            <div class="timeline-marker waypoint-marker">
              <div class="marker-dot waypoint-dot"></div>
              <div class="marker-line"></div>
            </div>
            <div class="timeline-content waypoint-row">
              <div class="waypoint-info">
                <div class="point-label">{$t.map.stopLabel} {wpIdx + 1} (Waypoint)</div>
                <div class="point-name">Waypoint {wpIdx + 1}</div>
                <div class="point-coords">
                  {wp.lat.toFixed(5)}, {wp.lng.toFixed(5)}
                </div>
              </div>
              <button
                class="m3-remove-stop-btn"
                title={$t.map.removeStop}
                aria-label={$t.map.removeStop}
                on:click={() => removeRouteStop(wpIdx)}
              >
                <span class="material-symbols-outlined">close</span>
              </button>
            </div>
          </div>
        {/each}
      {/if}

      <!-- Destination -->
      <div class="timeline-item">
        <div class="timeline-marker dest-marker">
          <div class="marker-dot dest-dot"></div>
        </div>
        <div class="timeline-content">
          <div class="point-label">{$t.map.destination}</div>
          <div class="point-name">{$currentRoute.destinationName || 'Destination'}</div>
          <div class="point-coords">
            {$currentRoute.destination.lat.toFixed(5)}, {$currentRoute.destination.lng.toFixed(5)}
          </div>
        </div>
      </div>
    </div>

    <!-- Quick Stats Bar -->
    <div class="stats-bar">
      <div class="stat-item">
        <span class="stat-label">{$t.map.distance}</span>
        <span class="stat-val">{formatDistance($currentRoute.distanceMeters)}</span>
      </div>
      <div class="stat-divider"></div>
      <div class="stat-item">
        <span class="stat-label">{$t.map.estTime}</span>
        <span class="stat-val">{formatDuration($currentRoute.durationSeconds)}</span>
      </div>
      <div class="stat-divider"></div>
      <div class="stat-item">
        <span class="stat-label">{$t.map.totalNodes}</span>
        <span class="stat-val">{$currentRoute.points.length} pts</span>
      </div>
    </div>
  </div>
{/if}

<style>
  .m3-route-summary-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    box-shadow: var(--md-elevation-1);
    transition: box-shadow 0.2s;
  }

  .route-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .header-badge-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .route-icon {
    color: var(--md-sys-color-primary);
    font-size: 20px;
  }

  .route-title {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.8px;
    color: var(--md-sys-color-on-surface);
  }

  .m3-source-tag {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .m3-icon-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 5px 12px;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-full);
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-icon-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-primary);
  }

  .m3-icon-btn .material-symbols-outlined {
    font-size: 16px;
  }

  .m3-clear-route-btn {
    border-color: rgba(234, 67, 53, 0.35);
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-clear-route-btn:hover {
    background: rgba(234, 67, 53, 0.14);
    border-color: #ea4335;
    color: #f28b82;
  }

  .m3-full-map-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    border-radius: var(--md-shape-corner-full);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.3px;
    box-shadow: var(--md-elevation-1);
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-full-map-btn:hover {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    box-shadow: var(--md-elevation-2);
  }

  .m3-full-map-btn .material-symbols-outlined {
    font-size: 16px;
  }

  /* Timeline */
  .timeline-container {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .timeline-item {
    display: flex;
    gap: 12px;
  }

  .timeline-marker {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 16px;
  }

  .marker-dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: var(--md-sys-color-primary);
    box-shadow: 0 0 8px var(--md-sys-color-primary);
    margin-top: 2px;
  }

  .waypoint-dot {
    background: #f59e0b;
    box-shadow: 0 0 8px #f59e0b;
  }

  .dest-dot {
    background: #ea4335;
    box-shadow: 0 0 8px #ea4335;
  }

  .marker-line {
    width: 2px;
    flex: 1;
    min-height: 24px;
    background: repeating-linear-gradient(
      to bottom,
      var(--md-sys-color-outline-variant),
      var(--md-sys-color-outline-variant) 4px,
      transparent 4px,
      transparent 8px
    );
    margin: 2px 0;
  }

  .timeline-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-bottom: 6px;
  }

  .waypoint-row {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .waypoint-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .m3-remove-stop-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    flex-shrink: 0;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-full);
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-remove-stop-btn:hover {
    background: rgba(234, 67, 53, 0.14);
    border-color: #ea4335;
    color: #f28b82;
  }

  .m3-remove-stop-btn .material-symbols-outlined {
    font-size: 15px;
  }

  .point-label {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.5px;
    color: var(--md-sys-color-outline);
  }

  .point-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
    line-height: 1.2;
  }

  .point-coords {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant);
  }

  /* Stats Bar */
  .stats-bar {
    display: flex;
    align-items: center;
    justify-content: space-around;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
  }

  .stat-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }

  .stat-label {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    color: var(--md-sys-color-outline);
  }

  .stat-val {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 13px;
    font-weight: 700;
    color: var(--md-sys-color-primary);
  }

  .stat-divider {
    width: 1px;
    height: 24px;
    background: var(--md-sys-color-outline-variant);
  }
</style>
