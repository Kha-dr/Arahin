<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { dev } from '$app/environment';
  import type * as LeafletTypes from 'leaflet';
  import HudCanvas from './HudCanvas.svelte';
  import {
    hudConfig,
    currentRoute,
    autoRerouteEngine,
    telemetry,
    breadcrumbs,
    downloadGpxFile,
    tripStats,
    resetTripStats
  } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';
  import { locale, t, setLocale } from '../stores/localeStore';
  import { bleService, type OtaFirmwareSource } from '../services/BleService';
  import { offlineStorageService, type CachedRouteRecord, type SavedRideLogRecord } from '../services/OfflineStorageService';
  import {
    computeBbox,
    estimateOfflineTiles,
    offlineMapPackService,
    type RoutingProviderMode
  } from '../services/OfflineMapPackService';
  import { getGoogleRoutesApiKey, setGoogleRoutesApiKey } from '../services/RoutesService';
  import { GpxParser } from '../engine/GpxParser';
  import { HUD_COLOR_PALETTES, type HudShape, type LatLng } from '../engine/types';

  export let isOpen: boolean = false;
  export let initialTab: 'hud' | 'device' | 'maps' = 'hud';
  export let onClose: () => void = () => {};

  type SettingsTab = 'hud' | 'device' | 'maps';

  let activeTab: SettingsTab = initialTab;
  let wasOpen = false;

  const bleMetrics = bleService.metrics;
  const otaState = bleService.otaState;
  const cachedRoutes = offlineStorageService.cachedRoutes;
  const cachedRideLogs = offlineStorageService.cachedRideLogs;
  const packState = offlineMapPackService.state;

  // Tab 1: Capability-gated board capabilities
  $: isBleConnected = $bleMetrics.status === 'connected';
  $: boardHardware = $bleMetrics.device?.hardware ?? null;
  $: caps = bleService.getBoardCapabilities(boardHardware);

  // Tab 2: Device & OTA state
  let otaSource: OtaFirmwareSource = dev ? 'local' : 'github';
  let isConnectingBle = false;

  $: effectiveOtaSource = (dev ? otaSource : 'github') as OtaFirmwareSource;
  $: isOtaTransferring =
    $otaState.phase === 'downloading' ||
    $otaState.phase === 'flashing' ||
    $otaState.phase === 'verifying' ||
    $otaState.phase === 'rebooting';

  // Tab 3: Google Routes BYOK key
  let googleApiKeyInput = '';
  let showApiKey = false;
  let apiKeyFeedback: 'saved' | 'cleared' | null = null;
  let apiKeyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

  // Tab 3: Saved Routes & Ride Logs
  let routesSubTab: 'saved' | 'logs' = 'saved';
  let uploadingRouteId: string | null = null;
  let uploadProgress = 0;
  let isFetchingLogs = false;
  let logSyncMessage: string | null = null;

  // Tab 3: Offline Maps

  const DEFAULT_CENTER: LatLng = { lat: -6.2088, lng: 106.8456 };
  let pickerMapContainer: HTMLDivElement | null = null;
  let LRef: typeof LeafletTypes | null = null;
  let pickerMap: LeafletTypes.Map | null = null;
  let pickerTileLayer: LeafletTypes.TileLayer | null = null;
  let selectionRect: LeafletTypes.Rectangle | null = null;
  let existingPacksLayer: LeafletTypes.LayerGroup | null = null;
  let initSequence = 0;

  let selectedCenter: LatLng = { ...DEFAULT_CENTER };
  let selectedRadiusKm = 5;
  let regionName = '';
  let includeMapTiles = true;

  $: areaSideKm = selectedRadiusKm * 2;
  $: areaKm2 = areaSideKm * areaSideKm;
  $: estimatedMb = areaKm2 * 0.018;
  $: estimatedSizeLabel =
    estimatedMb >= 10 ? `~${Math.round(estimatedMb)} MB` : `~${estimatedMb.toFixed(1)} MB`;
  $: selectedBbox = computeBbox(selectedCenter, selectedRadiusKm);
  $: tileEstimate = estimateOfflineTiles(selectedBbox, 11, 15);
  $: tileEstimateLabel = `~${tileEstimate.tileCount} ${$t.offlineMaps.tilesUnit} · ~${tileEstimate.estMb.toFixed(1)} MB`;
  $: isLargeArea = selectedRadiusKm > 10;
  $: defaultRegionLabel = `Area ${areaSideKm}x${areaSideKm}km (${selectedCenter.lat.toFixed(3)}, ${selectedCenter.lng.toFixed(3)})`;

  $: if (isOpen && !wasOpen) {
    wasOpen = true;
    activeTab = initialTab;
    googleApiKeyInput = getGoogleRoutesApiKey();
    apiKeyFeedback = null;
  } else if (!isOpen && wasOpen) {
    wasOpen = false;
    destroyPickerMap();
  }

  $: if (isOpen && activeTab === 'maps') {
    void initPickerMap();
  } else if (pickerMap) {
    destroyPickerMap();
  }

  $: if (pickerMap && $appTheme) {
    updatePickerTileLayer($appTheme);
  }

  $: if (pickerMap && selectedRadiusKm) {
    redrawSelectionRect();
  }

  $: if (pickerMap && $packState.graphPacks) {
    redrawExistingPackRects();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && isOpen) {
      onClose();
    }
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }

  function setShape(shape: HudShape) {
    hudConfig.update((c) => ({ ...c, shape }));
  }

  async function handleConnectBle() {
    isConnectingBle = true;
    try {
      await bleService.connect();
    } finally {
      isConnectingBle = false;
    }
  }

  async function handleDisconnectBle() {
    await bleService.disconnect();
  }

  async function handleCheckOta() {
    await bleService.checkOtaUpdate(effectiveOtaSource);
  }

  async function handleStartOta() {
    await bleService.startOtaUpdate(effectiveOtaSource);
  }

  async function handleAbortOta() {
    await bleService.abortOtaUpdate();
  }

  function handleSaveApiKey() {
    setGoogleRoutesApiKey(googleApiKeyInput);
    googleApiKeyInput = getGoogleRoutesApiKey();
    showApiKeyFeedback(googleApiKeyInput ? 'saved' : 'cleared');
  }

  function handleClearApiKey() {
    googleApiKeyInput = '';
    setGoogleRoutesApiKey('');
    showApiKeyFeedback('cleared');
  }

  function showApiKeyFeedback(kind: 'saved' | 'cleared') {
    apiKeyFeedback = kind;
    if (apiKeyFeedbackTimer) clearTimeout(apiKeyFeedbackTimer);
    apiKeyFeedbackTimer = setTimeout(() => {
      apiKeyFeedback = null;
    }, 2200);
  }

  function handleSelectRoute(route: CachedRouteRecord) {
    currentRoute.set(route);
    autoRerouteEngine.reset();
    if (route.points && route.points.length > 0) {
      telemetry.update((tel) => ({ ...tel, currentLocation: route.points[0] }));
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
      activeTab = 'device';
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
      setTimeout(() => {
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
        setTimeout(() => {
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
      setTimeout(() => {
        logSyncMessage = null;
        isFetchingLogs = false;
      }, 2000);
    } catch (err) {
      console.warn('Log sync error:', err);
      logSyncMessage = $t.settings.logSyncFail;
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

  function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function handleSelectMode(mode: RoutingProviderMode) {
    offlineMapPackService.setRoutingMode(mode);
  }

  function getInitialCenter(): LatLng {
    const origin =
      $currentRoute?.origin && ($currentRoute.origin.lat !== 0 || $currentRoute.origin.lng !== 0)
        ? $currentRoute.origin
        : null;
    return $telemetry.currentLocation ?? origin ?? DEFAULT_CENTER;
  }

  function updatePickerTileLayer(theme: string) {
    if (!pickerMap || !LRef) return;
    if (pickerTileLayer) {
      pickerMap.removeLayer(pickerTileLayer);
    }
    pickerTileLayer = LRef.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 2,
      className: theme === 'light' ? 'osm-light-tiles' : 'osm-dark-tiles'
    }).addTo(pickerMap);
  }

  function redrawSelectionRect() {
    if (!pickerMap || !LRef) return;
    const [s, w, n, e] = computeBbox(selectedCenter, selectedRadiusKm);
    const bounds: LeafletTypes.LatLngBoundsExpression = [
      [s, w],
      [n, e]
    ];
    if (selectionRect) {
      selectionRect.setBounds(bounds);
    } else {
      selectionRect = LRef.rectangle(bounds, {
        color: '#00e5ff',
        weight: 2,
        dashArray: '6 4',
        fillOpacity: 0.14,
        interactive: false
      }).addTo(pickerMap);
    }
  }

  function redrawExistingPackRects() {
    if (!pickerMap || !LRef || !existingPacksLayer) return;
    existingPacksLayer.clearLayers();
    for (const pack of $packState.graphPacks) {
      if (!Array.isArray(pack.bounds) || pack.bounds.length !== 4) continue;
      const [s, w, n, e] = pack.bounds;
      if (n <= s || e <= w) continue;
      LRef.rectangle(
        [
          [s, w],
          [n, e]
        ],
        {
          color: '#10b981',
          weight: 1.5,
          fillOpacity: 0.1,
          interactive: false
        }
      ).addTo(existingPacksLayer);
    }
  }

  async function initPickerMap() {
    if (typeof window === 'undefined' || pickerMap) return;
    const seq = ++initSequence;
    selectedCenter = { ...getInitialCenter() };

    await tick();
    if (!isOpen || activeTab !== 'maps' || seq !== initSequence || !pickerMapContainer || pickerMap) return;

    const leafletMod = await import('leaflet');
    const L = (leafletMod.default ?? leafletMod) as typeof LeafletTypes;
    if (!isOpen || activeTab !== 'maps' || seq !== initSequence || !pickerMapContainer || pickerMap) return;

    LRef = L;
    pickerMap = L.map(pickerMapContainer, {
      center: [selectedCenter.lat, selectedCenter.lng],
      zoom: 11,
      minZoom: 3,
      maxZoom: 18,
      zoomControl: true,
      attributionControl: false
    });

    existingPacksLayer = L.layerGroup().addTo(pickerMap);
    updatePickerTileLayer($appTheme);
    redrawExistingPackRects();
    redrawSelectionRect();

    const [s, w, n, e] = computeBbox(selectedCenter, selectedRadiusKm);
    pickerMap.fitBounds(
      [
        [s, w],
        [n, e]
      ],
      { padding: [20, 20], animate: false }
    );

    pickerMap.on('move', () => {
      if (!pickerMap) return;
      const c = pickerMap.getCenter();
      selectedCenter = { lat: c.lat, lng: c.lng };
      redrawSelectionRect();
    });

    pickerMap.on('moveend', () => {
      if (!pickerMap) return;
      const c = pickerMap.getCenter();
      selectedCenter = { lat: c.lat, lng: c.lng };
      redrawSelectionRect();
    });

    pickerMap.on('click', (ev: LeafletTypes.LeafletMouseEvent) => {
      if (!pickerMap) return;
      selectedCenter = { lat: ev.latlng.lat, lng: ev.latlng.lng };
      redrawSelectionRect();
      pickerMap.panTo(ev.latlng);
    });

    setTimeout(() => {
      if (seq === initSequence && pickerMap) {
        pickerMap.invalidateSize({ animate: false });
      }
    }, 180);
  }

  function destroyPickerMap() {
    initSequence++;
    if (pickerMap) {
      pickerMap.remove();
      pickerMap = null;
    }
    pickerTileLayer = null;
    selectionRect = null;
    existingPacksLayer = null;
  }

  async function handleDownloadSelectedArea() {
    const label = regionName.trim() || defaultRegionLabel;
    try {
      await offlineMapPackService.downloadAreaRoadGraph(
        selectedCenter,
        selectedRadiusKm,
        label,
        includeMapTiles
      );
      regionName = '';
    } catch {
      // Reflected in $packState.lastError
    }
  }


  function formatTripElapsed(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }

  onDestroy(() => {
    destroyPickerMap();
    if (apiKeyFeedbackTimer) clearTimeout(apiKeyFeedbackTimer);
  });
</script>

<svelte:window on:keydown={handleKeydown} />

{#if isOpen}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
  <div class="m3-scrim" role="presentation" on:click={handleBackdropClick}>
    <div
      class="m3-dialog-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      tabindex="-1"
    >
      <header class="m3-dialog-header">
        <div class="header-title-group">
          <span class="material-symbols-outlined header-icon">tune</span>
          <h2 id="settings-modal-title">{$t.settings.title}</h2>
        </div>
        <button type="button" class="m3-close-btn" on:click={onClose} aria-label={$t.settings.closeSettings}>
          <span class="material-symbols-outlined">close</span>
        </button>
      </header>

      <!-- 3 Top Tabs -->
      <nav class="m3-tabs-bar" aria-label={$t.settings.sectionsAria}>
        <button
          type="button"
          class="m3-tab-btn"
          class:active={activeTab === 'hud'}
          on:click={() => (activeTab = 'hud')}
        >
          <span class="material-symbols-outlined tab-icon">display_settings</span>
          <span>{$t.settings.tabHud}</span>
        </button>
        <button
          type="button"
          class="m3-tab-btn"
          class:active={activeTab === 'device'}
          on:click={() => (activeTab = 'device')}
        >
          <span class="material-symbols-outlined tab-icon">bluetooth</span>
          <span>{$t.settings.tabDeviceOta}</span>
        </button>
        <button
          type="button"
          class="m3-tab-btn"
          class:active={activeTab === 'maps'}
          on:click={() => (activeTab = 'maps')}
        >
          <span class="material-symbols-outlined tab-icon">map</span>
          <span>{$t.settings.tabMapsRoutes}</span>
        </button>
      </nav>

      <!-- Modal Body -->
      <div class="m3-modal-body">
        {#if activeTab === 'hud'}
          <div class="hud-split-layout">
            <!-- Left Column: HUD Controls -->
            <div class="hud-controls-col">
              <!-- Section A: Universal HUD -->
              <section class="settings-section">
                <div class="section-heading">
                  <span class="section-kicker">{$t.settings.universalHud}</span>
                </div>

                <!-- Scale Factor + Collapsible Fine-Tune Dropdown -->
                <div class="control-block">
                  <div class="control-header">
                    <span class="control-label">{$t.settings.scaleFactor}</span>
                    <span class="value-badge">{$hudConfig.scaleFactor.toFixed(1)} {$t.hud.pxMeter}</span>
                  </div>
                  <div class="slider-row">
                    <span class="slider-bound">0.5</span>
                    <input type="range" min="0.5" max="10" step="0.1" bind:value={$hudConfig.scaleFactor} />
                    <span class="slider-bound">10</span>
                  </div>

                  <details class="fine-tune-dropdown">
                    <summary class="fine-tune-summary">
                      <span class="fine-tune-title">
                        <span class="material-symbols-outlined" style="font-size: 16px;">tune</span>
                        <span>{$t.settings.scaleIndicatorDetails}</span>
                      </span>
                      <span class="fine-tune-meta">
                        {($hudConfig.roadWidthMeters || 5.0).toFixed(1)}m · {$hudConfig.arrowSize || 14}px
                        <span class="material-symbols-outlined fine-tune-chevron">expand_more</span>
                      </span>
                    </summary>

                    <div class="fine-tune-body">
                      <div class="nested-slider-group">
                        <div class="control-header">
                          <span class="control-sub-label">{$t.settings.roadWidth}</span>
                          <span class="value-badge">{($hudConfig.roadWidthMeters || 5.0).toFixed(1)} m</span>
                        </div>
                        <div class="slider-row">
                          <span class="slider-bound">2m</span>
                          <input type="range" min="2" max="14" step="0.5" bind:value={$hudConfig.roadWidthMeters} />
                          <span class="slider-bound">14m</span>
                        </div>
                      </div>

                      <div class="nested-slider-group">
                        <div class="control-header">
                          <span class="control-sub-label">{$t.settings.arrowSize}</span>
                          <span class="value-badge">{$hudConfig.arrowSize || 14} px</span>
                        </div>
                        <div class="slider-row">
                          <span class="slider-bound">8px</span>
                          <input type="range" min="8" max="28" step="1" bind:value={$hudConfig.arrowSize} />
                          <span class="slider-bound">28px</span>
                        </div>
                      </div>
                    </div>
                  </details>
                </div>

                <!-- 3D Tilt + Pitch -->
                <div class="control-block">
                  <div class="toggle-row">
                    <div>
                      <span class="control-label">{$t.settings.spatialTilt}</span>
                      <span class="control-hint">{$t.settings.spatialTiltHelper}</span>
                    </div>
                    <label class="m3-switch">
                      <input
                        type="checkbox"
                        checked={$hudConfig.spatialTilt !== false}
                        on:change={(e) =>
                          hudConfig.update((c) => ({ ...c, spatialTilt: e.currentTarget.checked }))}
                      />
                      <span class="switch-slider"></span>
                    </label>
                  </div>
                  {#if $hudConfig.spatialTilt !== false}
                    <div class="nested-control">
                      <div class="control-header">
                        <span class="control-sub-label">{$t.settings.tiltAngle}</span>
                        <span class="value-badge">{$hudConfig.tiltAngle ?? 45}°</span>
                      </div>
                      <div class="slider-row">
                        <span class="slider-bound">0°</span>
                        <input type="range" min="0" max="65" step="5" bind:value={$hudConfig.tiltAngle} />
                        <span class="slider-bound">65°</span>
                      </div>
                    </div>
                  {/if}
                </div>

                <!-- Turn-by-Turn + Dock Height -->
                <div class="control-block">
                  <div class="toggle-row">
                    <div>
                      <span class="control-label">{$t.settings.tbtToggle}</span>
                      <span class="control-hint">{$t.settings.tbtToggleHelper}</span>
                    </div>
                    <label class="m3-switch">
                      <input type="checkbox" bind:checked={$hudConfig.showTurnByTurn} />
                      <span class="switch-slider"></span>
                    </label>
                  </div>
                  {#if $hudConfig.showTurnByTurn ?? true}
                    <div class="nested-control">
                      <div class="control-header">
                        <span class="control-sub-label">{$t.settings.tbtHeight}</span>
                        <span class="value-badge">{$hudConfig.tbtHeightPercent || 22}%</span>
                      </div>
                      <div class="slider-row">
                        <span class="slider-bound">15%</span>
                        <input type="range" min="15" max="35" step="1" bind:value={$hudConfig.tbtHeightPercent} />
                        <span class="slider-bound">35%</span>
                      </div>
                    </div>
                  {/if}
                </div>

                <!-- Ghost Roads + Style -->
                <div class="control-block">
                  <div class="toggle-row">
                    <div>
                      <span class="control-label">{$t.settings.intersectionsToggle}</span>
                      <span class="control-hint">{$t.settings.intersectionsHelper}</span>
                    </div>
                    <label class="m3-switch">
                      <input type="checkbox" bind:checked={$hudConfig.showGhostRoads} />
                      <span class="switch-slider"></span>
                    </label>
                  </div>
                  {#if $hudConfig.showGhostRoads !== false}
                    <div class="nested-control">
                      <span class="control-sub-label">{$t.settings.ghostRoadStyle}</span>
                      <div class="segmented-row">
                        <button
                          type="button"
                          class="segment-btn"
                          class:selected={($hudConfig.ghostRoadStyle || 'solid') === 'solid'}
                          on:click={() => hudConfig.update((c) => ({ ...c, ghostRoadStyle: 'solid' }))}
                        >
                          {$t.settings.ghostStyleSolid}
                        </button>
                        <button
                          type="button"
                          class="segment-btn"
                          class:selected={$hudConfig.ghostRoadStyle === 'outline'}
                          on:click={() => hudConfig.update((c) => ({ ...c, ghostRoadStyle: 'outline' }))}
                        >
                          {$t.settings.ghostStyleOutline}
                        </button>
                        <button
                          type="button"
                          class="segment-btn"
                          class:selected={$hudConfig.ghostRoadStyle === 'dashed'}
                          on:click={() => hudConfig.update((c) => ({ ...c, ghostRoadStyle: 'dashed' }))}
                        >
                          {$t.settings.ghostStyleDashed}
                        </button>
                      </div>
                    </div>
                  {/if}
                </div>
              </section>

              <!-- Section B: Board Settings (capability-gated) -->
              <section class="settings-section">
                <div class="section-heading">
                  <span class="section-kicker">{$t.settings.boardSettings}</span>
                  {#if isBleConnected}
                    <span class="board-sync-badge">
                      <span class="material-symbols-outlined" style="font-size: 13px;">bluetooth_connected</span>
                      {$t.settings.syncedFrom} {$bleMetrics.device?.name || boardHardware?.displayName || 'Kilas Arahin'}
                    </span>
                  {/if}
                </div>

                {#if caps.supportsBrightness}
                  <div class="control-block">
                    <div class="control-header">
                      <span class="control-label">{$t.settings.kilasBrightness}</span>
                      <span class="value-badge">{$hudConfig.brightness || 100}%</span>
                    </div>
                    <div class="slider-row">
                      <span class="slider-bound">10%</span>
                      <input type="range" min="10" max="100" step="5" bind:value={$hudConfig.brightness} />
                      <span class="slider-bound">100%</span>
                    </div>
                  </div>
                {/if}

                {#if caps.supportsColorTheme}
                  <div class="control-block">
                    <span class="control-label">{$t.settings.colorPalette}</span>
                    <div class="palette-grid">
                      {#each Object.values(HUD_COLOR_PALETTES) as palette}
                        <button
                          type="button"
                          class="palette-chip"
                          class:selected={($hudConfig.colorTheme || 'white') === palette.id}
                          on:click={() => hudConfig.update((c) => ({ ...c, colorTheme: palette.id }))}
                        >
                          <span class="color-dot" style="background-color: {palette.previewColor};"></span>
                          <span>{palette.name}</span>
                        </button>
                      {/each}
                    </div>
                  </div>
                {/if}

                {#if caps.supportsRotation}
                  <div class="control-block">
                    <span class="control-label">{$t.settings.displayOrientation}</span>
                    <div class="segmented-row">
                      {#each [0, 90, 180, 270] as const as deg}
                        <button
                          type="button"
                          class="segment-btn"
                          class:selected={($hudConfig.displayRotation ?? 0) === deg}
                          on:click={() => hudConfig.update((c) => ({ ...c, displayRotation: deg }))}
                        >
                          {deg}°
                        </button>
                      {/each}
                    </div>
                  </div>
                {/if}

                <!-- Shape & Resolution -->
                <div class="control-block">
                  <div class="control-header">
                    <span class="control-label">{$t.settings.boundaryGeo} &amp; {$t.settings.canvasRes}</span>
                    {#if isBleConnected}
                      <span class="lock-badge">
                        <span class="material-symbols-outlined" style="font-size: 13px;">lock</span>
                        {$t.settings.lockedToHardware}
                      </span>
                    {/if}
                  </div>

                  {#if isBleConnected}
                    <div class="locked-hw-card">
                      <span class="material-symbols-outlined lock-icon">
                        {$hudConfig.shape === 'circle' ? 'radio_button_unchecked' : 'crop_square'}
                      </span>
                      <div class="locked-hw-meta">
                        <span class="locked-hw-name">
                          {boardHardware?.displayName || ($hudConfig.shape === 'circle' ? $t.settings.circularHud : $t.settings.cubeHud)}
                        </span>
                        <span class="locked-hw-dims">
                          {$hudConfig.shape === 'circle'
                            ? `${$t.settings.circularHud} · Ø${$hudConfig.diameter || 240} px`
                            : `${$t.settings.cubeHud} · ${$hudConfig.width || 240} × ${$hudConfig.height || 240} px`}
                        </span>
                      </div>
                    </div>
                    <p class="control-hint">{$t.settings.hardwareLockedDesc}</p>
                  {:else}
                    <div class="segmented-row">
                      <button
                        type="button"
                        class="segment-btn"
                        class:selected={$hudConfig.shape === 'circle'}
                        on:click={() => setShape('circle')}
                      >
                        {$t.settings.circularHud}
                      </button>
                      <button
                        type="button"
                        class="segment-btn"
                        class:selected={$hudConfig.shape === 'cube'}
                        on:click={() => setShape('cube')}
                      >
                        {$t.settings.cubeHud}
                      </button>
                    </div>

                    {#if $hudConfig.shape === 'circle'}
                      <div class="dim-field">
                        <label for="settings-diameter-input">{$t.settings.diameter}</label>
                        <input
                          id="settings-diameter-input"
                          type="number"
                          min="64"
                          max="512"
                          bind:value={$hudConfig.diameter}
                          placeholder="240"
                        />
                        <span class="dim-unit">px</span>
                      </div>
                    {:else}
                      <div class="dim-row">
                        <div class="dim-field">
                          <label for="settings-width-input">{$t.settings.width}</label>
                          <input
                            id="settings-width-input"
                            type="number"
                            min="64"
                            max="512"
                            bind:value={$hudConfig.width}
                            placeholder="240"
                          />
                          <span class="dim-unit">px</span>
                        </div>
                        <div class="dim-field">
                          <label for="settings-height-input">{$t.settings.height}</label>
                          <input
                            id="settings-height-input"
                            type="number"
                            min="64"
                            max="512"
                            bind:value={$hudConfig.height}
                            placeholder="240"
                          />
                          <span class="dim-unit">px</span>
                        </div>
                      </div>
                    {/if}
                  {/if}
                </div>
              </section>
            </div>

            <!-- Right Column: Live HUD Preview -->
            <aside class="hud-preview-col">
              <div class="preview-card">
                <div class="preview-label-row">
                  <span class="material-symbols-outlined" style="font-size: 16px;">visibility</span>
                  <span>{$t.hud.opticsPreview}</span>
                </div>
                <HudCanvas isDummyPreview={true} maxSize={240} />
              </div>
            </aside>
          </div>
        {:else if activeTab === 'device'}
          <div class="stack-layout">
            <!-- BLE Connection Card -->
            <section class="settings-section">
              <div class="ble-status-card status-{$bleMetrics.status}">
                <div class="ble-status-left">
                  <span class="status-dot"></span>
                  <div class="ble-status-text">
                    <span class="ble-status-title">
                      {#if $bleMetrics.status === 'connected'}
                        {$t.ble.connected}
                      {:else if $bleMetrics.status === 'connecting'}
                        {$t.ble.pairing}
                      {:else if $bleMetrics.status === 'reconnecting'}
                        {$t.ble.reconnecting}
                      {:else if $bleMetrics.status === 'unsupported'}
                        {$t.ble.unsupported}
                      {:else}
                        {$t.ble.disconnected}
                      {/if}
                    </span>
                    {#if $bleMetrics.device}
                      <span class="ble-device-meta">
                        {$bleMetrics.device.name}
                        {#if $bleMetrics.device.batteryLevel !== undefined}
                          · 🔋 {$bleMetrics.device.batteryLevel}%
                        {/if}
                      </span>
                    {/if}
                  </div>
                </div>

                {#if isBleConnected}
                  <button type="button" class="m3-btn m3-btn-tonal" on:click={handleDisconnectBle}>
                    <span class="material-symbols-outlined">bluetooth_disabled</span>
                    <span>{$t.ble.disconnect}</span>
                  </button>
                {:else if $bleMetrics.status !== 'unsupported'}
                  <button
                    type="button"
                    class="m3-btn m3-btn-filled"
                    on:click={handleConnectBle}
                    disabled={isConnectingBle || $bleMetrics.status === 'connecting'}
                  >
                    <span class="material-symbols-outlined">bluetooth_searching</span>
                    <span>{isConnectingBle ? $t.ble.searching : $t.ble.scanConnect}</span>
                  </button>
                {/if}
              </div>

              {#if $bleMetrics.lastError}
                <div class="error-banner">
                  <span class="material-symbols-outlined">error</span>
                  <span>{$bleMetrics.lastError}</span>
                </div>
              {/if}
            </section>

            <!-- Link Stats & Radio Settings (when connected) -->
            {#if isBleConnected}
              <section class="settings-section">
                <div class="section-heading">
                  <span class="section-kicker">{$t.ble.liveMetrics}</span>
                  <span class="protocol-pill">{$t.settings.protocolSummary}</span>
                </div>

                <div class="stats-grid-2">
                  <div class="stat-tile">
                    <span class="stat-value">{$bleMetrics.packetsSent}</span>
                    <span class="stat-name">{$t.ble.packetsSent}</span>
                  </div>
                  <div class="stat-tile">
                    <span class="stat-value">{($bleMetrics.bytesSent / 1024).toFixed(1)} KB</span>
                    <span class="stat-name">{$t.ble.dataTransferred}</span>
                  </div>
                </div>

                <div class="control-block">
                  <span class="control-label">{$t.settings.bleRefreshRate}</span>
                  <div class="segmented-row">
                    {#each [10, 15, 20, 30] as const as hz}
                      <button
                        type="button"
                        class="segment-btn"
                        class:selected={($hudConfig.bleRefreshHz ?? 20) === hz}
                        on:click={() => hudConfig.update((c) => ({ ...c, bleRefreshHz: hz }))}
                      >
                        {hz} Hz
                      </button>
                    {/each}
                  </div>
                </div>

                <div class="toggle-row">
                  <div>
                    <span class="control-label">{$t.settings.deadband}</span>
                    <span class="control-hint">{$t.settings.deadbandHelper}</span>
                  </div>
                  <label class="m3-switch">
                    <input type="checkbox" bind:checked={$hudConfig.bleDeadband} />
                    <span class="switch-slider"></span>
                  </label>
                </div>
              </section>

              <!-- Wireless BLE OTA -->
              <section class="settings-section">
                <div class="section-heading">
                  <span class="section-kicker">{$t.ble.ota.title}</span>
                  {#if !$otaState.supported}
                    <span class="ota-badge muted">{$t.ble.ota.unsupported}</span>
                  {:else if $otaState.phase === 'checking'}
                    <span class="ota-badge muted">{$t.ble.ota.checking}</span>
                  {:else if $otaState.phase === 'done'}
                    <span class="ota-badge ok">{$t.ble.ota.done}</span>
                  {:else if $otaState.updateAvailable}
                    <span class="ota-badge update">{$t.ble.ota.updateAvailable}</span>
                  {:else if $otaState.latestVersion}
                    <span class="ota-badge ok">{$t.ble.ota.upToDate}</span>
                  {/if}
                </div>

                {#if dev}
                  <div class="ota-source-row">
                    <span class="control-sub-label">{$t.flasher.firmwareSource}</span>
                    <div class="segmented-row compact-seg">
                      <button
                        type="button"
                        class="segment-btn"
                        class:selected={otaSource === 'local'}
                        on:click={() => (otaSource = 'local')}
                        disabled={isOtaTransferring}
                      >
                        {$t.settings.sourceLocalShort}
                      </button>
                      <button
                        type="button"
                        class="segment-btn"
                        class:selected={otaSource === 'github'}
                        on:click={() => (otaSource = 'github')}
                        disabled={isOtaTransferring}
                      >
                        GitHub
                      </button>
                    </div>
                  </div>
                {/if}

                <div class="ota-version-bar">
                  <span>
                    {$t.ble.ota.currentVersion}:
                    <strong>{$otaState.currentVersion ? `v${$otaState.currentVersion}` : '—'}</strong>
                  </span>
                  {#if $otaState.supported && $otaState.latestVersion}
                    <span>
                      {$t.ble.ota.latestVersion}:
                      <strong>v{$otaState.latestVersion}</strong>
                    </span>
                  {/if}
                </div>

                {#if $otaState.error}
                  <div class="error-banner">
                    <span class="material-symbols-outlined">error</span>
                    <span>{$otaState.error}</span>
                  </div>
                {/if}

                {#if $otaState.supported}
                  {#if isOtaTransferring}
                    <div class="ota-progress-box">
                      <div class="progress-meta">
                        <span>
                          {#if $otaState.phase === 'verifying'}
                            {$t.ble.ota.verifying}
                          {:else if $otaState.phase === 'rebooting'}
                            {$t.ble.ota.rebooting}
                          {:else}
                            {$t.ble.ota.flashing}
                          {/if}
                        </span>
                        <span>
                          {$otaState.percent}%{#if $otaState.speedKbps > 0} · {$otaState.speedKbps} KB/s{/if}
                        </span>
                      </div>
                      <div class="progress-track">
                        <div class="progress-fill" style="width: {$otaState.percent}%"></div>
                      </div>
                      {#if $otaState.phase !== 'rebooting'}
                        <button type="button" class="m3-btn m3-btn-tonal" on:click={handleAbortOta}>
                          <span class="material-symbols-outlined">close</span>
                          <span>{$t.ble.ota.cancel}</span>
                        </button>
                      {/if}
                    </div>
                  {:else}
                    <div class="action-row">
                      <button
                        type="button"
                        class="m3-btn m3-btn-tonal"
                        on:click={handleCheckOta}
                        disabled={$otaState.phase === 'checking'}
                      >
                        <span class="material-symbols-outlined">refresh</span>
                        <span>{$t.ble.ota.checkUpdate}</span>
                      </button>
                      <button
                        type="button"
                        class="m3-btn m3-btn-filled"
                        on:click={handleStartOta}
                        disabled={$otaState.phase === 'checking' || !$otaState.downloadUrl}
                      >
                        <span class="material-symbols-outlined">system_update</span>
                        <span>{$t.ble.ota.startUpdate}</span>
                      </button>
                    </div>
                  {/if}
                {/if}
              </section>
            {/if}

            <!-- Web Serial Flasher Link -->
            <section class="settings-section">
              <div class="flasher-link-box">
                <div class="flasher-link-info">
                  <span class="material-symbols-outlined flash-icon">bolt</span>
                  <div>
                    <div class="control-label">{$t.flasher.settingsLinkTitle}</div>
                    <div class="control-hint">{$t.flasher.settingsLinkDesc}</div>
                  </div>
                </div>
                <a href="/flash" class="m3-btn m3-btn-filled" on:click={onClose}>
                  <span>{$t.flasher.openFlasherBtn}</span>
                  <span class="material-symbols-outlined" style="font-size: 16px;">open_in_new</span>
                </a>
              </div>
            </section>
          </div>
        {:else if activeTab === 'maps'}
          <div class="stack-layout">
            <!-- Routing Mode + Google Routes API Key + App Preferences -->
            <section class="settings-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.offlineMaps.routingEngineTitle}</span>
              </div>

              <div class="segmented-row">
                <button
                  type="button"
                  class="segment-btn"
                  class:selected={$packState.routingMode === 'auto'}
                  on:click={() => handleSelectMode('auto')}
                >
                  <span class="material-symbols-outlined seg-icon">cloud_done</span>
                  <span>{$t.offlineMaps.modeAutoDesc}</span>
                </button>
                <button
                  type="button"
                  class="segment-btn"
                  class:selected={$packState.routingMode === 'offline'}
                  on:click={() => handleSelectMode('offline')}
                >
                  <span class="material-symbols-outlined seg-icon">offline_pin</span>
                  <span>{$t.offlineMaps.modeOffline}</span>
                </button>
              </div>

              <!-- Travel Mode -->
              <div class="control-block">
                <span class="control-label">{$t.settings.travelMode}</span>
                <div class="segmented-row">
                  <button
                    type="button"
                    class="segment-btn"
                    class:selected={($hudConfig.travelMode ?? 'TWO_WHEELER') === 'TWO_WHEELER'}
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'TWO_WHEELER' }))}
                  >
                    <span class="material-symbols-outlined seg-icon">two_wheeler</span>
                    <span>{$t.settings.modeMotorcycle}</span>
                  </button>
                  <button
                    type="button"
                    class="segment-btn"
                    class:selected={$hudConfig.travelMode === 'DRIVE'}
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'DRIVE' }))}
                  >
                    <span class="material-symbols-outlined seg-icon">directions_car</span>
                    <span>{$t.settings.modeCar}</span>
                  </button>
                  <button
                    type="button"
                    class="segment-btn"
                    class:selected={$hudConfig.travelMode === 'BICYCLE'}
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'BICYCLE' }))}
                  >
                    <span class="material-symbols-outlined seg-icon">pedal_bike</span>
                    <span>{$t.settings.modeBicycle}</span>
                  </button>
                </div>
              </div>

              <!-- Google Routes API Key (BYOK) -->
              <div class="control-block">
                <div class="control-header">
                  <label for="google-routes-api-key" class="control-label">{$t.settings.googleApiKeyLabel}</label>
                  {#if apiKeyFeedback === 'saved'}
                    <span class="feedback-pill ok">{$t.settings.saved}</span>
                  {:else if apiKeyFeedback === 'cleared'}
                    <span class="feedback-pill muted">{$t.settings.cleared}</span>
                  {/if}
                </div>
                <div class="api-key-row">
                  <div class="api-key-input-wrap">
                    {#if showApiKey}
                      <input
                        id="google-routes-api-key"
                        type="text"
                        class="m3-input"
                        bind:value={googleApiKeyInput}
                        placeholder="AIza..."
                        autocomplete="off"
                      />
                    {:else}
                      <input
                        id="google-routes-api-key"
                        type="password"
                        class="m3-input"
                        bind:value={googleApiKeyInput}
                        placeholder="AIza..."
                        autocomplete="off"
                      />
                    {/if}
                    <button
                      type="button"
                      class="reveal-btn"
                      on:click={() => (showApiKey = !showApiKey)}
                      aria-label={showApiKey ? $t.settings.hideApiKey : $t.settings.showApiKey}
                    >
                      <span class="material-symbols-outlined" style="font-size: 18px;">
                        {showApiKey ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                  <button type="button" class="m3-btn m3-btn-filled" on:click={handleSaveApiKey}>
                    {$t.settings.save}
                  </button>
                  <button type="button" class="m3-btn m3-btn-outlined" on:click={handleClearApiKey}>
                    {$t.settings.clear}
                  </button>
                </div>
                <p class="control-hint">{$t.settings.googleApiKeyHelper}</p>
              </div>

              <!-- App Preferences: Language & Theme -->
              <div class="prefs-grid">
                <div class="control-block">
                  <span class="control-label">{$t.settings.language}</span>
                  <div class="segmented-row">
                    <button
                      type="button"
                      class="segment-btn"
                      class:selected={$locale === 'id'}
                      on:click={() => setLocale('id')}
                    >
                      ID
                    </button>
                    <button
                      type="button"
                      class="segment-btn"
                      class:selected={$locale === 'en'}
                      on:click={() => setLocale('en')}
                    >
                      EN
                    </button>
                  </div>
                </div>

                <div class="control-block">
                  <span class="control-label">{$t.settings.appTheme}</span>
                  <div class="segmented-row">
                    <button
                      type="button"
                      class="segment-btn"
                      class:selected={$appTheme === 'dark'}
                      on:click={() => appTheme.set('dark')}
                    >
                      <span class="material-symbols-outlined seg-icon">dark_mode</span>
                      <span>{$t.settings.darkTheme}</span>
                    </button>
                    <button
                      type="button"
                      class="segment-btn"
                      class:selected={$appTheme === 'light'}
                      on:click={() => appTheme.set('light')}
                    >
                      <span class="material-symbols-outlined seg-icon">light_mode</span>
                      <span>{$t.settings.lightTheme}</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <!-- Trip Odometer -->
            <section class="settings-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.trip.tripOdometer}</span>
                <button
                  type="button"
                  class="m3-btn m3-btn-outlined btn-xs"
                  on:click={resetTripStats}
                >
                  <span class="material-symbols-outlined" style="font-size: 16px;" aria-hidden="true">restart_alt</span>
                  <span>{$t.trip.resetTrip}</span>
                </button>
              </div>

              <div class="stat-tile">
                <span class="stat-value">
                  {(($tripStats.totalDistanceMeters || 0) / 1000).toFixed(1)} km · {formatTripElapsed($tripStats.elapsedTimeSeconds)} · {$t.trip.maxSpeedShort}: {$tripStats.maxSpeedKmh} km/h
                </span>
              </div>

              <div class="toggle-row">
                <label for="auto-reset-trip-toggle">
                  <span class="control-label">{$t.trip.autoResetTripOnStart}</span>
                  <span class="control-hint">{$t.trip.autoResetTripHint}</span>
                </label>
                <label class="m3-switch">
                  <input
                    id="auto-reset-trip-toggle"
                    type="checkbox"
                    checked={Boolean($hudConfig.autoResetTripOnStart)}
                    on:change={(e) =>
                      hudConfig.update((c) => ({ ...c, autoResetTripOnStart: e.currentTarget.checked }))}
                  />
                  <span class="switch-slider"></span>
                </label>
              </div>
            </section>

            <!-- Saved Routes & Ride Logs -->
            <section class="settings-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.settings.savedRoutesAndLogs}</span>
                <div class="segmented-row compact-seg">
                  <button
                    type="button"
                    class="segment-btn"
                    class:selected={routesSubTab === 'saved'}
                    on:click={() => (routesSubTab = 'saved')}
                  >
                    {$t.settings.savedTab} ({$cachedRoutes.length})
                  </button>
                  <button
                    type="button"
                    class="segment-btn"
                    class:selected={routesSubTab === 'logs'}
                    on:click={() => (routesSubTab = 'logs')}
                  >
                    {$t.settings.rideLogsTab} ({$cachedRideLogs.length + ($breadcrumbs.length >= 2 ? 1 : 0)})
                  </button>
                </div>
              </div>

              {#if routesSubTab === 'saved'}
                {#if $cachedRoutes.length === 0}
                  <p class="empty-hint">{$t.offline.noCachedRoutes}</p>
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

                        <div class="list-row-info">
                          <span class="list-row-title">{route.name}</span>
                          <span class="list-row-meta">
                            {formatDistance(route.distanceMeters)} · {Math.round(route.durationSeconds / 60)} {$t.trip.minUnit} · {formatDate(route.savedAt)}
                          </span>
                        </div>

                        <div class="list-row-actions">
                          <button
                            type="button"
                            class="m3-btn m3-btn-tonal btn-xs"
                            on:click={() => handleSelectRoute(route)}
                          >
                            {$t.offline.loadRoute}
                          </button>
                          <button
                            type="button"
                            class="m3-btn m3-btn-outlined btn-xs"
                            on:click={(e) => handleSyncRouteToHud(route, e)}
                            title={$t.settings.syncToHud}
                          >
                            {uploadingRouteId === route.id ? `${uploadProgress}%` : $t.settings.syncHud}
                          </button>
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
                <div class="action-row" style="justify-content: space-between; align-items: center;">
                  <span class="control-hint">{$t.settings.rideLogsDesc}</span>
                  <button
                    type="button"
                    class="m3-btn m3-btn-tonal btn-xs"
                    on:click={handleFetchLogsFromEsp32}
                    disabled={isFetchingLogs}
                  >
                    <span class="material-symbols-outlined" style="font-size: 16px;">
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
                      <span class="material-symbols-outlined" style="font-size: 15px;">file_download</span>
                      <span>{$t.trip.exportGpx}</span>
                    </button>
                  </div>
                {/if}

                {#if $cachedRideLogs.length === 0 && $breadcrumbs.length < 2}
                  <p class="empty-hint">{$t.settings.noRideLogs}</p>
                {:else if $cachedRideLogs.length > 0}
                  <div class="item-list">
                    {#each $cachedRideLogs as log (log.id)}
                      <div class="list-row">
                        <div class="list-row-info">
                          <span class="list-row-title">{log.filename}</span>
                          <span class="list-row-meta">
                            {formatDistance(log.totalDistanceMeters)} · {log.pointCount} {$t.settings.pointsUnit} · {formatDate(log.startTimestamp * 1000)}
                          </span>
                        </div>
                        <div class="list-row-actions">
                          {#if log.points && log.points.length > 0}
                            <button
                              type="button"
                              class="m3-btn m3-btn-tonal btn-xs"
                              on:click={() => handleLoadRideLog(log)}
                            >
                              {$t.settings.viewLog}
                            </button>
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

            <!-- Offline Maps -->
            <section class="settings-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.offlineMaps.offlineMapsSection}</span>
                <span class="opfs-status-pill" class:persisted={$packState.storagePersisted}>
                  {$packState.storagePersisted
                    ? $t.offlineMaps.opfsPersisted
                    : $packState.opfsSupported
                      ? $t.offlineMaps.opfsStandard
                      : $t.offlineMaps.opfsUnsupported}
                </span>
              </div>

              {#if $packState.lastError}
                <div class="error-banner">
                  <span class="material-symbols-outlined">error</span>
                  <span>{$packState.lastError}</span>
                </div>
              {/if}

              {#if $packState.isDownloading}
                <div class="ota-progress-box">
                  <div class="progress-meta">
                    <span>{$packState.downloadLabel || $t.settings.working}</span>
                    <span>{$packState.downloadProgress}%</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill" style="width: {$packState.downloadProgress}%"></div>
                  </div>
                </div>
              {/if}

              <!-- Road Graph Region Downloader -->
              <div class="control-block">
                <div class="control-header">
                  <span class="control-label">{$t.offlineMaps.roadGraphsTitle}</span>
                  <span class="coord-chip">
                    {selectedCenter.lat.toFixed(3)}, {selectedCenter.lng.toFixed(3)}
                  </span>
                </div>

                <div class="picker-map-wrap">
                  <div class="picker-map" bind:this={pickerMapContainer}></div>
                  <div class="picker-hint-pill">{$t.offlineMaps.pickerHint}</div>
                </div>

                <div class="area-meta-row" class:warn={isLargeArea}>
                  <span>{areaSideKm} × {areaSideKm} km ({areaKm2} km²)</span>
                  <span>{$t.offlineMaps.estSizeLabel}: {estimatedSizeLabel}</span>
                </div>

                <div class="control-header">
                  <span class="control-sub-label">{$t.offlineMaps.areaSizeLabel}</span>
                  <span class="value-badge">{selectedRadiusKm} km</span>
                </div>
                <input
                  type="range"
                  min="2"
                  max="15"
                  step="1"
                  bind:value={selectedRadiusKm}
                  disabled={$packState.isDownloading}
                />

                <label class="tile-check-row">
                  <input type="checkbox" bind:checked={includeMapTiles} disabled={$packState.isDownloading} />
                  <span>{$t.offlineMaps.includeMapTilesLabel}</span>
                  <span class="value-badge">{tileEstimateLabel}</span>
                </label>

                <input
                  type="text"
                  class="m3-input"
                  bind:value={regionName}
                  placeholder={defaultRegionLabel}
                  disabled={$packState.isDownloading}
                />

                <div class="action-row">
                  <button
                    type="button"
                    class="m3-btn m3-btn-filled"
                    disabled={$packState.isDownloading || !$packState.opfsSupported}
                    on:click={handleDownloadSelectedArea}
                  >
                    <span class="material-symbols-outlined">download</span>
                    <span>{$t.offlineMaps.downloadSelectedArea}</span>
                  </button>
                </div>

                {#if $packState.graphPacks.length === 0}
                  <p class="empty-hint">{$t.offlineMaps.noGraphs}</p>
                {:else}
                  <div class="item-list">
                    {#each $packState.graphPacks as pack (pack.id)}
                      <div class="list-row">
                        <div class="list-row-info">
                          <span class="list-row-title">{pack.name}</span>
                          <span class="list-row-meta">
                            {pack.nodeCount.toLocaleString()} {$t.offlineMaps.nodes} ·
                            {pack.edgeCount.toLocaleString()} {$t.offlineMaps.edges} ·
                            {formatBytes(pack.sizeBytes)}
                            {#if pack.cachedTilesCount && pack.cachedTilesCount > 0}
                              · {pack.cachedTilesCount} {$t.offlineMaps.tilesUnit}
                            {/if}
                          </span>
                        </div>
                        <button
                          type="button"
                          class="icon-action-btn delete-icon-btn"
                          on:click={() => offlineMapPackService.deleteRoadGraphPack(pack.id)}
                          title={$t.offlineMaps.deletePack}
                          aria-label={$t.offlineMaps.deletePack}
                        >
                          <span class="material-symbols-outlined">delete</span>
                        </button>
                      </div>
                    {/each}
                  </div>
                {/if}
              </div>
            </section>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .m3-scrim {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.58);
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1200;
    padding: 16px;
  }

  .m3-dialog-card {
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    width: 100%;
    max-width: 920px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow: var(--md-elevation-4);
  }

  .m3-dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 20px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .header-icon {
    font-size: 22px;
    color: var(--md-sys-color-primary);
  }

  .m3-dialog-header h2 {
    margin: 0;
    font-size: 1.05rem;
    font-weight: 700;
  }

  .m3-close-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .m3-close-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .m3-tabs-bar {
    display: flex;
    gap: 4px;
    padding: 0 16px;
    background: var(--md-sys-color-surface-container-low);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .m3-tab-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 11px 14px;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.85rem;
    font-weight: 600;
    cursor: pointer;
    transition: color 0.15s, border-color 0.15s;
  }

  .m3-tab-btn:hover {
    color: var(--md-sys-color-on-surface);
  }

  .m3-tab-btn.active {
    color: var(--md-sys-color-primary);
    border-bottom-color: var(--md-sys-color-primary);
  }

  .tab-icon {
    font-size: 18px;
  }

  .m3-modal-body {
    padding: 18px 20px;
    overflow-y: auto;
    flex: 1;
  }

  .hud-split-layout {
    display: grid;
    grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.9fr);
    gap: 20px;
    align-items: start;
  }

  .hud-controls-col,
  .stack-layout {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .hud-preview-col {
    position: sticky;
    top: 0;
  }

  .preview-card {
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }

  .preview-label-row {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .settings-section {
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .section-heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .section-kicker {
    font-size: 0.74rem;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--md-sys-color-primary);
  }

  .board-sync-badge,
  .lock-badge,
  .protocol-pill,
  .opfs-status-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 9999px;
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .opfs-status-pill.persisted {
    background: rgba(16, 185, 129, 0.16);
    color: #10b981;
  }

  .control-block {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }

  .control-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .control-label {
    font-size: 0.86rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .control-sub-label {
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .control-hint {
    display: block;
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
    line-height: 1.35;
  }

  .value-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.75rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-primary);
  }

  .slider-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .slider-row input[type='range'],
  input[type='range'] {
    flex: 1;
    accent-color: var(--md-sys-color-primary);
    cursor: pointer;
  }

  .slider-bound {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.72rem;
    color: var(--md-sys-color-on-surface-variant);
    min-width: 28px;
  }

  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .nested-control {
    padding-left: 12px;
    border-left: 2px solid var(--md-sys-color-outline-variant);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .fine-tune-dropdown {
    margin-top: 8px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
    padding-top: 8px;
  }

  .fine-tune-summary {
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    cursor: pointer;
    padding: 4px 2px;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
    user-select: none;
  }

  .fine-tune-summary::-webkit-details-marker {
    display: none;
  }

  .fine-tune-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .fine-tune-meta {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.72rem;
    color: var(--md-sys-color-outline);
  }

  .fine-tune-chevron {
    font-size: 18px;
    transition: transform 0.18s ease;
  }

  .fine-tune-dropdown[open] .fine-tune-chevron {
    transform: rotate(180deg);
  }

  .fine-tune-body {
    margin-top: 10px;
    padding-left: 12px;
    border-left: 2px solid var(--md-sys-color-outline-variant);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .nested-slider-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .m3-switch {
    position: relative;
    display: inline-block;
    width: 42px;
    height: 24px;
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
    width: 16px;
    height: 16px;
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

  .segmented-row {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }

  .segmented-row.compact-seg .segment-btn {
    padding: 5px 10px;
    font-size: 0.76rem;
  }

  .segment-btn {
    flex: 1;
    min-width: 72px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 7px 10px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.15s;
  }

  .segment-btn:hover:not(:disabled) {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .segment-btn.selected {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border-color: var(--md-sys-color-primary);
  }

  .seg-icon {
    font-size: 16px;
  }

  .palette-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .palette-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 9999px;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
  }

  .palette-chip.selected {
    border-color: var(--md-sys-color-primary);
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .color-dot {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.35);
  }

  .locked-hw-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .lock-icon {
    color: var(--md-sys-color-primary);
    font-size: 20px;
  }

  .locked-hw-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .locked-hw-name {
    font-size: 0.84rem;
    font-weight: 600;
  }

  .locked-hw-dims {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .dim-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .dim-field {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
  }

  .dim-field label {
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .dim-field input {
    width: 100%;
    min-width: 0;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.85rem;
    outline: none;
  }

  .dim-unit {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  /* Device & OTA */
  .ble-status-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
  }

  .ble-status-card.status-connected {
    border-color: rgba(16, 185, 129, 0.45);
    background: rgba(16, 185, 129, 0.08);
  }

  .ble-status-card.status-connecting,
  .ble-status-card.status-reconnecting {
    border-color: rgba(245, 158, 11, 0.45);
    background: rgba(245, 158, 11, 0.08);
  }

  .ble-status-left {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .status-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #94a3b8;
  }

  .status-connected .status-dot {
    background: #10b981;
    box-shadow: 0 0 8px #10b981;
  }

  .status-connecting .status-dot,
  .status-reconnecting .status-dot {
    background: #f59e0b;
  }

  .ble-status-text {
    display: flex;
    flex-direction: column;
  }

  .ble-status-title {
    font-size: 0.9rem;
    font-weight: 700;
  }

  .ble-device-meta {
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .stats-grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .stat-tile {
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .stat-value {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 1rem;
    font-weight: 700;
  }

  .stat-name {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .ota-badge {
    font-size: 0.72rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 9999px;
  }

  .ota-badge.ok {
    background: rgba(16, 185, 129, 0.16);
    color: #10b981;
  }

  .ota-badge.update {
    background: rgba(245, 158, 11, 0.18);
    color: #f59e0b;
  }

  .ota-badge.muted {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
  }

  .ota-source-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .ota-version-bar {
    display: flex;
    gap: 16px;
    flex-wrap: wrap;
    font-size: 0.82rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .ota-progress-box {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .progress-meta {
    display: flex;
    justify-content: space-between;
    font-size: 0.78rem;
    font-weight: 600;
  }

  .progress-track {
    height: 7px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: var(--md-sys-color-primary);
    transition: width 0.2s ease;
  }

  .flasher-link-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .flasher-link-info {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .flash-icon {
    font-size: 22px;
    color: var(--md-sys-color-primary);
  }

  /* Maps & Routes */
  .api-key-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .api-key-input-wrap {
    flex: 1;
    position: relative;
    display: flex;
    align-items: center;
  }

  .api-key-input-wrap .m3-input {
    padding-right: 36px;
  }

  .reveal-btn {
    position: absolute;
    right: 6px;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    display: flex;
    align-items: center;
    padding: 4px;
  }

  .feedback-pill {
    font-size: 0.72rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 9999px;
  }

  .feedback-pill.ok {
    background: rgba(16, 185, 129, 0.16);
    color: #10b981;
  }

  .feedback-pill.muted {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
  }

  .prefs-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }

  .m3-input {
    width: 100%;
    height: 36px;
    padding: 0 12px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    font-size: 0.84rem;
    outline: none;
  }

  .m3-input:focus {
    border-color: var(--md-sys-color-primary);
  }

  .item-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .list-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container);
  }


  .list-row.active-trail-row {
    border-color: rgba(234, 67, 53, 0.45);
  }

  .list-row-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .list-row-title {
    font-size: 0.84rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .list-row-meta {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .list-row-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .icon-action-btn {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .icon-action-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .fav-btn.is-fav {
    color: #f59e0b;
  }

  .delete-icon-btn:hover {
    color: var(--md-sys-color-error);
  }


  .picker-map-wrap {
    position: relative;
    height: 170px;
    border-radius: var(--md-shape-corner-medium);
    overflow: hidden;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: #0f172a;
  }

  .picker-map {
    width: 100%;
    height: 100%;
  }

  .picker-hint-pill {
    position: absolute;
    bottom: 8px;
    left: 8px;
    z-index: 450;
    padding: 3px 8px;
    border-radius: 9999px;
    background: rgba(15, 23, 42, 0.85);
    color: #e2e8f0;
    font-size: 0.7rem;
    pointer-events: none;
  }

  .coord-chip {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.72rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .area-meta-row {
    display: flex;
    justify-content: space-between;
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .area-meta-row.warn {
    color: #f59e0b;
  }

  .tile-check-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.8rem;
    cursor: pointer;
  }


  .action-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .m3-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 36px;
    padding: 0 14px;
    border-radius: 9999px;
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    text-decoration: none;
    border: 1px solid transparent;
    transition: filter 0.15s, background 0.15s;
  }

  .m3-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .m3-btn.btn-xs {
    height: 28px;
    padding: 0 10px;
    font-size: 0.74rem;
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

  .error-banner,
  .info-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: var(--md-shape-corner-medium);
    font-size: 0.78rem;
  }

  .error-banner {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
  }

  .info-banner {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .empty-hint {
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0;
  }


  @media (max-width: 780px) {
    .hud-split-layout {
      grid-template-columns: 1fr;
    }
    .hud-preview-col {
      position: static;
    }
    .prefs-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
