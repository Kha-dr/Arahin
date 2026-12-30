<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    tripStats,
    resetTripStats,
    hudConfig,
    currentRoute,
    telemetry,
    breadcrumbs,
    autoRerouteEngine,
    downloadGpxFile,
    loadSavedRoutePlan
  } from '../stores/spatialStore';
  import {
    offlineStorageService,
    type CachedRouteRecord,
    type SavedRideLogRecord
  } from '../services/OfflineStorageService';
  import { bleService } from '../services/BleService';
  import { GpxParser } from '../engine/GpxParser';
  import { t } from '../stores/localeStore';

  export let onClose: () => void = () => {};
  export let onOpenBleSettings: () => void = () => {};

  const bleMetrics = bleService.metrics;
  const cachedRoutes = offlineStorageService.cachedRoutes;
  const cachedRideLogs = offlineStorageService.cachedRideLogs;

  let routesSubTab: 'saved' | 'logs' = 'saved';
  let uploadingRouteId: string | null = null;
  let uploadProgress = 0;
  let isFetchingLogs = false;
  let logSyncMessage: string | null = null;

  let uploadResetTimer: ReturnType<typeof setTimeout> | null = null;
  let logSyncTimer: ReturnType<typeof setTimeout> | null = null;

  onDestroy(() => {
    if (uploadResetTimer) clearTimeout(uploadResetTimer);
    if (logSyncTimer) clearTimeout(logSyncTimer);
  });

  function formatTripElapsed(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }

  function formatDistance(meters: number): string {
    const m = Math.round(Number(meters) || 0);
    if (m >= 1000) {
      return `${(m / 1000).toFixed(1)} km`;
    }
    return `${m} m`;
  }

  function formatDate(timestamp: number): string {
    const d = new Date(timestamp);
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function handleSelectRoute(route: CachedRouteRecord) {
    loadSavedRoutePlan(route);
    onClose();
  }

  async function handleToggleFavorite(id: string, e: MouseEvent) {
    e.stopPropagation();
    await offlineStorageService.toggleFavorite(id);
  }

  async function handleDeleteRoute(id: string, e: MouseEvent) {
    e.stopPropagation();
    await offlineStorageService.deleteRoute(id);
  }

  function handleExportRouteGpx(route: CachedRouteRecord, e: MouseEvent) {
    e.stopPropagation();
    try {
      const xml = GpxParser.serialize(route.points, route.name);
      downloadGpxFile(xml, `${route.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.gpx`);
    } catch (err) {
      console.warn('Could not export route to GPX:', err);
    }
  }

  async function handleSyncRouteToHud(route: CachedRouteRecord, e: MouseEvent) {
    e.stopPropagation();
    if ($bleMetrics.status !== 'connected') {
      onClose();
      onOpenBleSettings();
      return;
    }

    uploadingRouteId = route.id;
    uploadProgress = 0;

    try {
      const ok = await bleService.uploadTrack(route, (pct) => {
        uploadProgress = pct;
      });

      if (ok) {
        uploadProgress = 100;
        if (uploadResetTimer) clearTimeout(uploadResetTimer);
        uploadResetTimer = setTimeout(() => {
          uploadingRouteId = null;
          uploadProgress = 0;
        }, 1200);
      } else {
        uploadingRouteId = null;
      }
    } catch (err) {
      console.warn('Upload error:', err);
      uploadingRouteId = null;
    }
  }

  function handleExportRecordedTrail() {
    try {
      const trail = $breadcrumbs;
      if (trail.length < 2) return;
      const xml = GpxParser.serialize(trail, 'Arahin Recorded Ride');
      downloadGpxFile(xml, `Arahin_Ride_${new Date().toISOString().slice(0, 10)}.gpx`);
    } catch (err) {
      console.warn('Could not export recorded trail:', err);
    }
  }

  async function handleFetchLogsFromEsp32() {
    if ($bleMetrics.status !== 'connected') {
      logSyncMessage = $t.settings.logSyncNeedBle;
      if (logSyncTimer) clearTimeout(logSyncTimer);
      logSyncTimer = setTimeout(() => {
        logSyncMessage = null;
      }, 2400);
      return;
    }

    isFetchingLogs = true;
    logSyncMessage = $t.settings.logSyncQuerying;

    try {
      const logs = await bleService.fetchAvailableLogs();
      if (logs.length === 0) {
        logSyncMessage = $t.settings.logSyncNone;
        if (logSyncTimer) clearTimeout(logSyncTimer);
        logSyncTimer = setTimeout(() => {
          logSyncMessage = null;
          isFetchingLogs = false;
        }, 2000);
        return;
      }

      logSyncMessage = $t.settings.logSyncFound.replace('{count}', String(logs.length));
      for (const l of logs) {
        await offlineStorageService.saveRideLog({
          id: `esp32_${l.filename}`,
          filename: l.filename,
          startTimestamp: l.startTimestamp,
          endTimestamp: l.startTimestamp + 1800,
          pointCount: l.pointCount,
          totalDistanceMeters: l.totalDistanceMeters,
          maxSpeedKmh: 0,
          savedAt: Date.now(),
          points: []
        });
        await bleService.markLogSynced(l.filename);
      }

      await offlineStorageService.refreshCachedRideLogs();
      logSyncMessage = $t.settings.logSyncDone.replace('{count}', String(logs.length));
      if (logSyncTimer) clearTimeout(logSyncTimer);
      logSyncTimer = setTimeout(() => {
        logSyncMessage = null;
        isFetchingLogs = false;
      }, 2000);
    } catch (err) {
      console.warn('Log sync error:', err);
      logSyncMessage = $t.settings.logSyncFail;
      if (logSyncTimer) clearTimeout(logSyncTimer);
      logSyncTimer = setTimeout(() => {
        logSyncMessage = null;
        isFetchingLogs = false;
      }, 2000);
    }
  }

  function handleLoadRideLog(log: SavedRideLogRecord) {
    if (log.points && log.points.length > 0) {
      const latLngPoints = log.points.map((p) => ({ lat: p.lat, lng: p.lng }));
      currentRoute.set({
        origin: latLngPoints[0],
        destination: latLngPoints[latLngPoints.length - 1],
        originName: $t.settings.logStart,
        destinationName: $t.settings.logEnd,
        summary: log.filename,
        source: 'custom',
        points: latLngPoints,
        distanceMeters: log.totalDistanceMeters,
        durationSeconds: Math.max(1, log.endTimestamp - log.startTimestamp),
        steps: []
      });
      telemetry.update((tel) => ({ ...tel, currentLocation: latLngPoints[0] }));
      autoRerouteEngine.reset();
      onClose();
    }
  }

  function handleExportLogGpx(log: SavedRideLogRecord, e: MouseEvent) {
    e.stopPropagation();
    try {
      const latLngPoints = log.points.map((p) => ({ lat: p.lat, lng: p.lng }));
      const xml = GpxParser.serialize(latLngPoints, log.filename);
      downloadGpxFile(xml, `${log.filename.replace(/[^a-zA-Z0-9_-]/g, '_')}.gpx`);
    } catch (err) {
      console.warn('Could not export log to GPX:', err);
    }
  }

  async function handleDeleteRideLog(id: string, e: MouseEvent) {
    e.stopPropagation();
    await offlineStorageService.deleteRideLog(id);
  }
</script>

<div class="saved-popover" role="dialog" aria-label={$t.settings.savedRoutesAndLogs}>
  <div class="saved-popover-scroll">
    <!-- Section 1: Trip Odometer -->
    <section class="odometer-block">
      <div class="section-heading">
        <span class="section-kicker">{$t.trip.tripOdometer}</span>
        <button
          type="button"
          class="m3-btn m3-btn-outlined btn-xs"
          on:click={resetTripStats}
        >
          <span class="material-symbols-outlined" style="font-size: 15px;" aria-hidden="true">restart_alt</span>
          <span>{$t.trip.resetTrip}</span>
        </button>
      </div>

      <div class="trip-metrics-grid">
        <div class="metric-cell">
          <span class="metric-value">{(($tripStats.totalDistanceMeters || 0) / 1000).toFixed(1)} km</span>
          <span class="metric-caption">{$t.trip.metricDistance}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-value">{formatTripElapsed($tripStats.elapsedTimeSeconds)}</span>
          <span class="metric-caption">{$t.trip.metricTime}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-value">{$tripStats.maxSpeedKmh} km/h</span>
          <span class="metric-caption">{$t.trip.metricMax}</span>
        </div>
      </div>

      <div class="toggle-row">
        <label for="popover-auto-reset-trip-toggle" class="toggle-label">
          <span class="control-label">{$t.trip.autoResetTripOnStart}</span>
        </label>
        <label class="m3-switch">
          <input
            id="popover-auto-reset-trip-toggle"
            type="checkbox"
            checked={Boolean($hudConfig.autoResetTripOnStart)}
            on:change={(e) =>
              hudConfig.update((c) => ({ ...c, autoResetTripOnStart: e.currentTarget.checked }))}
          />
          <span class="switch-slider"></span>
        </label>
      </div>
    </section>

    <!-- Section 2: Saved Routes & Ride Logs -->
    <section class="routes-block">
      <div class="pill-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={routesSubTab === 'saved'}
          class="pill-tab-btn"
          class:selected={routesSubTab === 'saved'}
          on:click={() => (routesSubTab = 'saved')}
        >
          {$t.settings.savedRoutesShort} ({$cachedRoutes.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={routesSubTab === 'logs'}
          class="pill-tab-btn"
          class:selected={routesSubTab === 'logs'}
          on:click={() => (routesSubTab = 'logs')}
        >
          {$t.settings.rideLogsShort} ({$cachedRideLogs.length + ($breadcrumbs.length >= 2 ? 1 : 0)})
        </button>
      </div>

      {#if routesSubTab === 'saved'}
        {#if $cachedRoutes.length === 0}
          <div class="empty-state">
            <span class="material-symbols-outlined empty-icon" aria-hidden="true">bookmark_border</span>
            <p class="empty-hint">{$t.offline.noCachedRoutes}</p>
          </div>
        {:else}
          <div class="item-list">
            {#each $cachedRoutes as route (route.id)}
              <div class="list-row">
                <button
                  type="button"
                  class="icon-action-btn fav-btn"
                  class:is-fav={route.isFavorite}
                  on:click={(e) => handleToggleFavorite(route.id, e)}
                  title={route.isFavorite ? $t.offline.unfavorite : $t.offline.favorite}
                  aria-label={route.isFavorite ? $t.offline.unfavorite : $t.offline.favorite}
                >
                  <span class="material-symbols-outlined">
                    {route.isFavorite ? 'star' : 'star_border'}
                  </span>
                </button>

                <button
                  type="button"
                  class="route-main-btn"
                  on:click={() => handleSelectRoute(route)}
                >
                  <span class="list-row-title">{route.name || route.destinationName || route.summary}</span>
                  <span class="list-row-meta">
                    {formatDistance(route.distanceMeters)} · {Math.round(route.durationSeconds / 60)} {$t.trip.minUnit} · {formatDate(route.savedAt)}
                  </span>
                </button>

                <div class="list-row-actions">
                  <button
                    type="button"
                    class="icon-action-btn"
                    on:click={() => handleSelectRoute(route)}
                    title={$t.trip.modifyRoutePlan}
                    aria-label={$t.trip.modifyRoutePlan}
                  >
                    <span class="material-symbols-outlined">edit</span>
                  </button>
                  {#if $bleMetrics.status === 'connected'}
                    <button
                      type="button"
                      class={uploadingRouteId === route.id ? 'sync-pct-btn' : 'icon-action-btn'}
                      on:click={(e) => handleSyncRouteToHud(route, e)}
                      disabled={uploadingRouteId === route.id}
                      title={$t.settings.syncToHud}
                      aria-label={$t.settings.syncToHud}
                    >
                      {#if uploadingRouteId === route.id}
                        {uploadProgress}%
                      {:else}
                        <span class="material-symbols-outlined">bluetooth_drive</span>
                      {/if}
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="icon-action-btn"
                    on:click={(e) => handleExportRouteGpx(route, e)}
                    title={$t.trip.exportGpx}
                    aria-label={$t.trip.exportGpx}
                  >
                    <span class="material-symbols-outlined">file_download</span>
                  </button>
                  <button
                    type="button"
                    class="icon-action-btn delete-icon-btn"
                    on:click={(e) => handleDeleteRoute(route.id, e)}
                    title={$t.offline.delete}
                    aria-label={$t.offline.delete}
                  >
                    <span class="material-symbols-outlined">delete</span>
                  </button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {:else}
        <div class="logs-toolbar">
          <span class="control-hint">{$t.settings.rideLogsDesc}</span>
          <button
            type="button"
            class="m3-btn m3-btn-tonal btn-xs"
            on:click={handleFetchLogsFromEsp32}
            disabled={isFetchingLogs}
          >
            <span class="material-symbols-outlined" style="font-size: 15px;" aria-hidden="true">
              {isFetchingLogs ? 'sync' : 'download_for_offline'}
            </span>
            <span>{isFetchingLogs ? $t.settings.syncing : $t.settings.syncFromHud}</span>
          </button>
        </div>

        {#if logSyncMessage}
          <div class="info-banner">{logSyncMessage}</div>
        {/if}

        {#if $breadcrumbs.length >= 2}
          <div class="list-row active-trail-row">
            <div class="list-row-info">
              <span class="list-row-title">{$t.settings.activeLiveTrail}</span>
              <span class="list-row-meta">{$breadcrumbs.length} {$t.settings.gpsCoordsCaptured}</span>
            </div>
            <button type="button" class="m3-btn m3-btn-filled btn-xs" on:click={handleExportRecordedTrail}>
              <span class="material-symbols-outlined" style="font-size: 15px;" aria-hidden="true">file_download</span>
              <span>{$t.trip.exportGpx}</span>
            </button>
          </div>
        {/if}

        {#if $cachedRideLogs.length === 0 && $breadcrumbs.length < 2}
          <div class="empty-state">
            <span class="material-symbols-outlined empty-icon" aria-hidden="true">history</span>
            <p class="empty-hint">{$t.settings.noRideLogs}</p>
          </div>
        {:else if $cachedRideLogs.length > 0}
          <div class="item-list">
            {#each $cachedRideLogs as log (log.id)}
              <div class="list-row">
                {#if log.points && log.points.length > 0}
                  <button
                    type="button"
                    class="route-main-btn"
                    on:click={() => handleLoadRideLog(log)}
                    title={$t.settings.viewLog}
                  >
                    <span class="list-row-title">{log.filename}</span>
                    <span class="list-row-meta">
                      {formatDistance(log.totalDistanceMeters)} · {log.pointCount} {$t.settings.pointsUnit} · {formatDate(log.startTimestamp * 1000)}
                    </span>
                  </button>
                {:else}
                  <div class="route-main-static">
                    <span class="list-row-title">{log.filename}</span>
                    <span class="list-row-meta">
                      {formatDistance(log.totalDistanceMeters)} · {log.pointCount} {$t.settings.pointsUnit} · {formatDate(log.startTimestamp * 1000)}
                    </span>
                  </div>
                {/if}
                <div class="list-row-actions">
                  {#if log.points && log.points.length > 0}
                    <button
                      type="button"
                      class="icon-action-btn"
                      on:click={(e) => handleExportLogGpx(log, e)}
                      title={$t.settings.exportLogGpx}
                      aria-label={$t.settings.exportLogGpx}
                    >
                      <span class="material-symbols-outlined">file_download</span>
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="icon-action-btn delete-icon-btn"
                    on:click={(e) => handleDeleteRideLog(log.id, e)}
                    title={$t.settings.deleteLog}
                    aria-label={$t.settings.deleteLog}
                  >
                    <span class="material-symbols-outlined">delete</span>
                  </button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </section>
  </div>
</div>

<style>
  .saved-popover {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: min(370px, calc(100vw - 24px));
    max-height: min(78vh, 600px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    z-index: 60;
    border-radius: var(--md-shape-corner-large);
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    box-shadow: var(--md-elevation-3);
    box-sizing: border-box;
  }

  .saved-popover-scroll {
    overflow-y: auto;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .odometer-block {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .routes-block {
    border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
    padding-top: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .section-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .section-kicker {
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--md-sys-color-primary);
  }

  .trip-metrics-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-surface-container-low);
  }

  .metric-cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .metric-value {
    font-family: var(--md-sys-typescale-font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 0.9rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .metric-caption {
    font-size: 0.65rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.72;
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .toggle-label {
    min-width: 0;
    cursor: pointer;
  }

  .control-label {
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .control-hint {
    display: block;
    font-size: 0.72rem;
    color: var(--md-sys-color-on-surface-variant);
    line-height: 1.3;
    flex: 1;
    min-width: 0;
  }

  .m3-switch {
    position: relative;
    display: inline-block;
    width: 40px;
    height: 22px;
    flex-shrink: 0;
  }

  .m3-switch input {
    opacity: 0;
    width: 0;
    height: 0;
  }

  .switch-slider {
    position: absolute;
    inset: 0;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline);
    border-radius: 9999px;
    cursor: pointer;
    transition: 0.2s;
  }

  .switch-slider::before {
    content: '';
    position: absolute;
    width: 14px;
    height: 14px;
    left: 3px;
    top: 3px;
    background: var(--md-sys-color-on-surface-variant);
    border-radius: 50%;
    transition: 0.2s;
  }

  .m3-switch input:checked + .switch-slider {
    background: var(--md-sys-color-primary);
    border-color: var(--md-sys-color-primary);
  }

  .m3-switch input:checked + .switch-slider::before {
    transform: translateX(18px);
    background: var(--md-sys-color-on-primary);
  }

  .pill-tabs {
    display: flex;
    gap: 3px;
    width: 100%;
    padding: 3px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    box-sizing: border-box;
  }

  .pill-tab-btn {
    flex: 1;
    min-width: 0;
    padding: 6px 10px;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .pill-tab-btn:hover {
    color: var(--md-sys-color-on-surface);
  }

  .pill-tab-btn.selected {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .logs-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .info-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    border-radius: var(--md-shape-corner-small);
    font-size: 0.75rem;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 18px 12px;
    text-align: center;
  }

  .empty-icon {
    font-size: 24px;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.6;
  }

  .empty-hint {
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0;
  }

  .item-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .list-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-surface-container-low);
    transition: background 0.15s;
  }

  .list-row:hover {
    background: var(--md-sys-color-surface-container-high);
  }

  .list-row.active-trail-row {
    justify-content: space-between;
    padding: 8px 10px;
    background: color-mix(in srgb, var(--md-sys-color-error) 10%, var(--md-sys-color-surface-container-low));
  }

  .route-main-btn {
    flex: 1;
    min-width: 0;
    border: none;
    background: transparent;
    padding: 2px 4px;
    border-radius: var(--md-shape-corner-small);
    display: flex;
    flex-direction: column;
    gap: 2px;
    text-align: left;
    color: inherit;
    cursor: pointer;
  }

  .route-main-btn:focus-visible {
    outline: 2px solid var(--md-sys-color-primary);
    outline-offset: 1px;
  }

  .route-main-static {
    flex: 1;
    min-width: 0;
    padding: 2px 4px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .list-row-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .list-row-title {
    font-size: 0.82rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .list-row-meta {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.69rem;
    color: var(--md-sys-color-on-surface-variant);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .list-row-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .icon-action-btn {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    transition: background 0.15s, color 0.15s;
  }

  .icon-action-btn .material-symbols-outlined {
    font-size: 18px;
  }

  .icon-action-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .sync-pct-btn {
    height: 24px;
    padding: 0 7px;
    border-radius: 9999px;
    border: none;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.68rem;
    font-weight: 700;
    cursor: default;
    flex-shrink: 0;
  }

  .fav-btn.is-fav {
    color: #f59e0b;
  }

  .delete-icon-btn:hover {
    color: var(--md-sys-color-error);
  }

  .m3-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    border-radius: 9999px;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
    transition: filter 0.15s, background 0.15s;
    flex-shrink: 0;
  }

  .m3-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .m3-btn.btn-xs {
    height: 26px;
    padding: 0 10px;
    font-size: 0.72rem;
  }

  .m3-btn-filled {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .m3-btn-tonal {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .m3-btn-outlined {
    background: transparent;
    border-color: var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
  }

  .m3-btn:hover:not(:disabled) {
    filter: brightness(1.06);
  }
</style>
