<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import { offlineStorageService, type CachedRouteRecord, type SavedRideLogRecord } from '../services/OfflineStorageService';
  import { currentRoute, autoRerouteEngine, telemetry, breadcrumbs, exportCurrentGpx, downloadGpxFile, bleService } from '../stores/spatialStore';
  import { GpxParser } from '../engine/GpxParser';
  import { BlePacketProtocol } from '../engine/BlePacketProtocol';
  import { t } from '../stores/localeStore';

  export let isOpen = false;
  export let onClose: () => void = () => {};

  let activeTab: 'saved' | 'recorded' = 'saved';

  const isOnline = offlineStorageService.isOnline;
  const cachedRoutes = offlineStorageService.cachedRoutes;
  const cachedRideLogs = offlineStorageService.cachedRideLogs;
  const bleMetrics = bleService.metrics;

  let uploadingRouteId: string | null = null;
  let uploadProgress: number = 0;
  let isFetchingLogs: boolean = false;
  let logSyncMessage: string | null = null;

  function handleSelectRoute(route: CachedRouteRecord) {
    currentRoute.set(route);
    autoRerouteEngine.reset();
    if (route.points && route.points.length > 0) {
      telemetry.update((t) => ({ ...t, currentLocation: route.points[0] }));
    }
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
      alert('Please connect your Kilas ESP32 HUD via Bluetooth first.');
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
        setTimeout(() => {
          uploadingRouteId = null;
          uploadProgress = 0;
        }, 1200);
      } else {
        alert('Failed to upload track to ESP32 HUD.');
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
      alert('Please connect your Kilas ESP32 HUD via Bluetooth first.');
      return;
    }

    isFetchingLogs = true;
    logSyncMessage = 'Querying ESP32 ride logs...';

    try {
      const logs = await bleService.fetchAvailableLogs();
      if (logs.length === 0) {
        logSyncMessage = 'No new ride logs found on ESP32 flash.';
        setTimeout(() => {
          logSyncMessage = null;
          isFetchingLogs = false;
        }, 2000);
        return;
      }

      logSyncMessage = `Found ${logs.length} ride log(s). Syncing...`;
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
      logSyncMessage = `Synced ${logs.length} ride log(s) successfully!`;
      setTimeout(() => {
        logSyncMessage = null;
        isFetchingLogs = false;
      }, 2000);
    } catch (err) {
      console.warn('Log sync error:', err);
      logSyncMessage = 'Failed to sync logs from ESP32.';
      setTimeout(() => {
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
        originName: 'Log Start',
        destinationName: 'Log End',
        summary: log.filename,
        source: 'custom',
        points: latLngPoints,
        distanceMeters: log.totalDistanceMeters,
        durationSeconds: Math.max(1, log.endTimestamp - log.startTimestamp),
        steps: []
      });
      telemetry.update((t) => ({ ...t, currentLocation: latLngPoints[0] }));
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

  async function handleClearAll() {
    if (activeTab === 'saved') {
      const all = await offlineStorageService.getAllRoutes();
      for (const r of all) {
        if (!r.isFavorite) {
          await offlineStorageService.deleteRoute(r.id);
        }
      }
    } else {
      const all = await offlineStorageService.getAllRideLogs();
      for (const l of all) {
        await offlineStorageService.deleteRideLog(l.id);
      }
    }
  }

  function formatDistance(meters: number): string {
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)} km`;
    }
    return `${meters} m`;
  }

  function formatDate(timestamp: number): string {
    const d = new Date(timestamp);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && isOpen) {
      onClose();
    }
  }
</script>

<svelte:window on:keydown={handleKeydown} />

{#if isOpen}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
  <div class="m3-modal-backdrop" transition:fade={{ duration: 150 }} on:click={onClose} role="presentation">
    <div
      class="m3-modal-surface"
      transition:scale={{ duration: 200, start: 0.95 }}
      on:click|stopPropagation
      role="dialog"
      aria-modal="true"
      aria-labelledby="saved-routes-modal-title"
      tabindex="-1"
    >
      <!-- Modal Header -->
      <header class="m3-modal-header">
        <div class="header-title-group">
          <span class="material-symbols-outlined header-icon">cloud_sync</span>
          <h2 id="saved-routes-modal-title" class="header-title">{$t.offline.title}</h2>
          <span class="network-badge {$isOnline ? 'online' : 'offline'}">
            {$isOnline ? $t.offline.onlineBadge : $t.offline.offlineBadge}
          </span>
        </div>
        <button class="m3-icon-button" on:click={onClose} aria-label="Close">
          <span class="material-symbols-outlined">close</span>
        </button>
      </header>

      <!-- Modal Body -->
      <div class="m3-modal-body">
        <!-- Dual Tab Switcher -->
        <div class="m3-tabs-header">
          <button
            class="m3-tab-btn"
            class:active={activeTab === 'saved'}
            on:click={() => (activeTab = 'saved')}
          >
            <span class="material-symbols-outlined">folder</span>
            <span>Saved Routes ({$cachedRoutes.length})</span>
          </button>
          <button
            class="m3-tab-btn"
            class:active={activeTab === 'recorded'}
            on:click={() => (activeTab = 'recorded')}
          >
            <span class="material-symbols-outlined">history_toggle_off</span>
            <span>Recorded Rides ({$cachedRideLogs.length + ($breadcrumbs.length > 1 ? 1 : 0)})</span>
          </button>
        </div>

        {#if activeTab === 'saved'}
          <p class="offline-helper">
            {$t.offline.cachedRoutesDesc}
          </p>

          {#if $cachedRoutes.length === 0}
            <div class="empty-state">
              <span class="material-symbols-outlined empty-icon">folder_off</span>
              <span class="empty-text">{$t.offline.noCachedRoutes}</span>
            </div>
          {:else}
            <div class="routes-list">
              {#each $cachedRoutes as route (route.id)}
                <div
                  class="route-card"
                  class:active={$currentRoute && ($currentRoute.summary === route.summary || $currentRoute.originName === route.originName)}
                  on:click={() => handleSelectRoute(route)}
                >
                  <div class="card-left">
                    <button
                      class="fav-btn"
                      class:is-fav={route.isFavorite}
                      on:click={(e) => handleToggleFavorite(route.id, e)}
                      title={route.isFavorite ? $t.offline.unfavorite : $t.offline.favorite}
                      aria-label={route.isFavorite ? $t.offline.unfavorite : $t.offline.favorite}
                    >
                      <span class="material-symbols-outlined">
                        {route.isFavorite ? 'star' : 'star_border'}
                      </span>
                    </button>

                    <div class="route-details">
                      <span class="route-name">{route.name}</span>
                      <div class="route-meta">
                        <span class="meta-item">
                          <span class="material-symbols-outlined mini-icon">straighten</span>
                          {formatDistance(route.distanceMeters)}
                        </span>
                        <span class="meta-dot">·</span>
                        <span class="meta-item">
                          <span class="material-symbols-outlined mini-icon">schedule</span>
                          {Math.round(route.durationSeconds / 60)} min
                        </span>
                        <span class="meta-dot">·</span>
                        <span class="meta-item timestamp">
                          {formatDate(route.savedAt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div class="card-actions">
                    <!-- Upload to ESP32 Flash Button -->
                    <button
                      class="m3-button m3-button-tonal sync-hud-btn"
                      class:uploading={uploadingRouteId === route.id}
                      on:click={(e) => handleSyncRouteToHud(route, e)}
                      title="Upload to ESP32 HUD for Standalone Phone-Free Mode"
                    >
                      <span class="material-symbols-outlined" style="font-size: 15px;">
                        {uploadingRouteId === route.id ? 'sync' : 'flash_on'}
                      </span>
                      <span>
                        {uploadingRouteId === route.id ? `${uploadProgress}%` : 'Sync HUD'}
                      </span>
                    </button>

                    <button
                      class="m3-icon-button gpx-btn"
                      on:click={(e) => handleExportRouteGpx(route, e)}
                      title="Export Route as GPX"
                      aria-label="Export Route as GPX"
                    >
                      <span class="material-symbols-outlined" style="font-size: 18px;">file_download</span>
                    </button>

                    <button
                      class="m3-button m3-button-tonal use-btn"
                      on:click|stopPropagation={() => handleSelectRoute(route)}
                    >
                      <span class="material-symbols-outlined" style="font-size: 16px;">navigation</span>
                      <span>{$t.offline.loadRoute}</span>
                    </button>

                    <button
                      class="m3-icon-button delete-btn"
                      on:click={(e) => handleDeleteRoute(route.id, e)}
                      title={$t.offline.delete}
                      aria-label={$t.offline.delete}
                    >
                      <span class="material-symbols-outlined" style="font-size: 18px;">delete</span>
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        {:else}
          <!-- Recorded Rides Tab -->
          <div class="recorded-tab-container">
            <div class="recorded-header-actions">
              <p class="offline-helper" style="margin: 0;">
                Review, export, and manage live GPS breadcrumbs and onboard ESP32 ride logs.
              </p>
              <button
                class="m3-button m3-button-tonal sync-device-btn"
                class:loading={isFetchingLogs}
                on:click={handleFetchLogsFromEsp32}
                disabled={isFetchingLogs}
              >
                <span class="material-symbols-outlined" style="font-size: 16px;">
                  {isFetchingLogs ? 'sync' : 'download_for_offline'}
                </span>
                <span>{isFetchingLogs ? 'Syncing...' : 'Sync from HUD'}</span>
              </button>
            </div>

            {#if logSyncMessage}
              <div class="sync-banner" transition:fade>
                <span class="material-symbols-outlined" style="font-size: 16px;">info</span>
                <span>{logSyncMessage}</span>
              </div>
            {/if}

            <!-- Active Session Breadcrumb Card -->
            {#if $breadcrumbs.length >= 2}
              <div class="recorded-card active-session-card">
                <div class="recorded-info">
                  <div class="recorded-title-group">
                    <span class="material-symbols-outlined" style="color: #ea4335;">radio_button_checked</span>
                    <span class="recorded-title">Active Live Session Trail</span>
                  </div>
                  <span class="recorded-meta">{$breadcrumbs.length} GPS Coordinates captured this ride</span>
                </div>

                <div class="recorded-actions">
                  <button class="m3-button m3-button-filled" on:click={handleExportRecordedTrail}>
                    <span class="material-symbols-outlined" style="font-size: 16px;">file_download</span>
                    <span>Export .GPX</span>
                  </button>
                </div>
              </div>
            {/if}

            <!-- Saved Offline Ride Logs List -->
            {#if $cachedRideLogs.length > 0}
              <div class="logs-subheading">
                <span class="material-symbols-outlined" style="font-size: 16px;">history</span>
                <span>Downloaded ESP32 Ride Logs ({$cachedRideLogs.length})</span>
              </div>

              <div class="routes-list">
                {#each $cachedRideLogs as log (log.id)}
                  <div class="route-card">
                    <div class="card-left">
                      <span class="material-symbols-outlined" style="color: var(--md-sys-color-primary); font-size: 20px;">
                        two_wheeler
                      </span>
                      <div class="route-details">
                        <span class="route-name">{log.filename}</span>
                        <div class="route-meta">
                          <span class="meta-item">
                            <span class="material-symbols-outlined mini-icon">straighten</span>
                            {formatDistance(log.totalDistanceMeters)}
                          </span>
                          <span class="meta-dot">·</span>
                          <span class="meta-item">
                            <span class="material-symbols-outlined mini-icon">pin_drop</span>
                            {log.pointCount} pts
                          </span>
                          <span class="meta-dot">·</span>
                          <span class="meta-item timestamp">
                            {formatDate(log.startTimestamp * 1000)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div class="card-actions">
                      {#if log.points && log.points.length > 0}
                        <button
                          class="m3-icon-button gpx-btn"
                          on:click={(e) => handleExportLogGpx(log, e)}
                          title="Export Log as GPX"
                        >
                          <span class="material-symbols-outlined" style="font-size: 18px;">file_download</span>
                        </button>

                        <button
                          class="m3-button m3-button-tonal use-btn"
                          on:click={() => handleLoadRideLog(log)}
                        >
                          <span class="material-symbols-outlined" style="font-size: 16px;">visibility</span>
                          <span>View</span>
                        </button>
                      {/if}

                      <button
                        class="m3-icon-button delete-btn"
                        on:click={(e) => handleDeleteRideLog(log.id, e)}
                        title="Delete Log"
                      >
                        <span class="material-symbols-outlined" style="font-size: 18px;">delete</span>
                      </button>
                    </div>
                  </div>
                {/each}
              </div>
            {:else if $breadcrumbs.length < 2}
              <div class="empty-state">
                <span class="material-symbols-outlined empty-icon">timeline</span>
                <span class="empty-text">No recorded ride logs yet. Ride with Kilas standalone GPS recording enabled, or tap "Sync from HUD" to fetch logs.</span>
              </div>
            {/if}
          </div>
        {/if}
      </div>

      <!-- Modal Footer -->
      <footer class="m3-modal-footer">
        {#if $cachedRoutes.length > 0}
          <button class="m3-button m3-button-text" on:click={handleClearAll}>
            {$t.offline.clearAll}
          </button>
        {/if}
        <button class="m3-button m3-button-filled" on:click={onClose}>
          {$t.settings.done}
        </button>
      </footer>
    </div>
  </div>
{/if}

<style>
  .m3-modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.65);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1200;
    padding: 16px;
  }

  .m3-modal-surface {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    width: 100%;
    max-width: 600px;
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    box-shadow: var(--md-elevation-3);
    overflow: hidden;
  }

  .m3-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .header-icon {
    color: var(--md-sys-color-primary);
    font-size: 24px;
  }

  .header-title {
    font-size: 1.15rem;
    font-weight: 700;
    margin: 0;
    color: var(--md-sys-color-on-surface);
  }

  .network-badge {
    font-size: 0.70rem;
    font-weight: 800;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
    letter-spacing: 0.05em;
  }

  .network-badge.online {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
    border: 1px solid rgba(16, 185, 129, 0.3);
  }

  .network-badge.offline {
    background: rgba(245, 158, 11, 0.15);
    color: #f59e0b;
    border: 1px solid rgba(245, 158, 11, 0.3);
  }

  .m3-modal-body {
    padding: 16px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .offline-helper {
    font-size: 0.85rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0 0 4px 0;
    line-height: 1.4;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 40px 16px;
    gap: 12px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .empty-icon {
    font-size: 48px;
    opacity: 0.5;
  }

  .empty-text {
    font-size: 0.95rem;
    font-weight: 600;
  }

  .routes-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .route-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .route-card:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
  }

  .route-card.active {
    border-color: var(--md-sys-color-primary);
    background: rgba(0, 229, 255, 0.05);
  }

  .card-left {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
  }

  .fav-btn {
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    border-radius: 50%;
  }

  .fav-btn.is-fav {
    color: #ffb703;
  }

  .route-details {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .route-name {
    font-size: 0.92rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .route-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .meta-item {
    display: flex;
    align-items: center;
    gap: 3px;
  }

  .mini-icon {
    font-size: 13px;
  }

  .meta-dot {
    opacity: 0.5;
  }

  .card-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .use-btn {
    padding: 6px 12px;
    font-size: 0.78rem;
    font-weight: 700;
    gap: 4px;
  }

  .delete-btn {
    color: var(--md-sys-color-on-surface-variant);
    padding: 6px;
  }

  .delete-btn:hover {
    color: #ea4335;
  }

  .m3-modal-footer {
    padding: 12px 20px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .m3-icon-button {
    background: transparent;
    border: none;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    padding: 6px;
  }

  .m3-button {
    border-radius: var(--md-shape-corner-full);
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    font-family: inherit;
    font-weight: 600;
    transition: opacity 0.15s ease;
  }

  .m3-button-filled {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    padding: 8px 20px;
    font-size: 0.85rem;
  }

  .m3-button-tonal {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .gpx-btn {
    color: var(--md-sys-color-primary);
  }

  .gpx-btn:hover {
    background: rgba(0, 229, 255, 0.1);
  }

  .m3-tabs-header {
    display: flex;
    gap: 8px;
    background: var(--md-sys-color-surface-container);
    padding: 4px;
    border-radius: var(--md-shape-corner-medium);
    margin-bottom: 4px;
  }

  .m3-tab-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 12px;
    background: transparent;
    border: none;
    border-radius: var(--md-shape-corner-small);
    color: var(--md-sys-color-on-surface-variant);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    transition: all 0.2s;
  }

  .m3-tab-btn.active {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-primary);
    box-shadow: var(--md-elevation-1);
  }

  .m3-tab-btn .material-symbols-outlined {
    font-size: 16px;
  }

  .recorded-tab-container {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .recorded-header-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .sync-device-btn {
    padding: 6px 14px;
    font-size: 0.78rem;
    font-weight: 700;
    gap: 6px;
    border-radius: var(--md-shape-corner-full);
    border: 1px solid var(--md-sys-color-outline-variant);
    cursor: pointer;
  }

  .sync-device-btn.loading {
    opacity: 0.7;
    cursor: wait;
  }

  .sync-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    background: rgba(0, 229, 255, 0.1);
    border: 1px solid rgba(0, 229, 255, 0.3);
    color: var(--md-sys-color-primary);
    padding: 8px 12px;
    border-radius: var(--md-shape-corner-medium);
    font-size: 0.8rem;
    font-weight: 600;
  }

  .logs-subheading {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface-variant);
    margin-top: 6px;
  }

  .sync-hud-btn {
    padding: 5px 10px;
    font-size: 0.72rem;
    font-weight: 700;
    gap: 4px;
    background: rgba(0, 230, 118, 0.12);
    color: #00e676;
    border: 1px solid rgba(0, 230, 118, 0.3);
  }

  .sync-hud-btn.uploading {
    background: rgba(255, 183, 3, 0.15);
    color: #ffb703;
    border-color: rgba(255, 183, 3, 0.4);
  }

  .recorded-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 16px;
    gap: 12px;
  }

  .active-session-card {
    border-color: rgba(234, 67, 53, 0.35);
    background: rgba(234, 67, 53, 0.05);
  }

  .recorded-info {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .recorded-title-group {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .recorded-title {
    font-size: 0.95rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .recorded-meta {
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-button-text:hover {
    color: #ea4335;
  }
</style>
