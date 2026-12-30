<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { dev } from '$app/environment';
  import type * as LeafletTypes from 'leaflet';
  import HudCanvas from './HudCanvas.svelte';
  import {
    hudConfig,
    currentRoute,
    telemetry,
    isJourneyActive,
    flatMapTiles,
    autoRerouteEnabled
  } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';
  import { locale, t, setLocale } from '../stores/localeStore';
  import { bleService, kilasMapStoreState, type OtaFirmwareSource } from '../services/BleService';
  import { kilasMapSyncService, kilasMapSyncState } from '../services/KilasMapSyncService';
  import {
    computeBbox,
    estimateOfflineTiles,
    offlineMapPackService,
    type RoutingProviderMode
  } from '../services/OfflineMapPackService';
  import { getGoogleRoutesApiKey, setGoogleRoutesApiKey } from '../services/RoutesService';
  import { HUD_COLOR_PALETTES, type HudShape, type LatLng } from '../engine/types';

  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';

  export let isOpen: boolean = false;
  export let initialTab: 'hud' | 'device' | 'maps' | 'app' = 'hud';
  export let onClose: () => void = () => {};

  type SettingsTab = 'hud' | 'device' | 'maps' | 'app';

  let activeTab: SettingsTab = initialTab;
  let wasOpen = false;
  let previewModeOverride: 'auto' | 'live' | 'demo' = 'auto';

  $: hasLiveRoute = Boolean($currentRoute && ($isJourneyActive || $telemetry.isSimulating));
  $: hasLiveMap = Boolean(
    $telemetry.currentLocation &&
      $hudConfig.mapEngineMode === 'flat_map' &&
      $flatMapTiles.size > 0
  );
  $: canShowLivePreview = hasLiveRoute || hasLiveMap || Boolean($telemetry.currentLocation);
  $: useLivePreview =
    previewModeOverride === 'live'
      ? true
      : previewModeOverride === 'demo'
        ? false
        : hasLiveRoute || hasLiveMap;

  const bleMetrics = bleService.metrics;
  const otaState = bleService.otaState;
  const packState = offlineMapPackService.state;

  // Tab 1: Capability-gated board capabilities
  $: isBleConnected = $bleMetrics.status === 'connected';
  $: boardHardware = $bleMetrics.device?.hardware ?? null;
  $: caps = bleService.getBoardCapabilities(boardHardware);
  $: showMapEngine = !isBleConnected || caps.supportsMapStore;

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

  // Tab 3: Offline Maps

  const DEFAULT_CENTER: LatLng = { lat: -6.2088, lng: 106.8456 };
  let pickerMapContainer: HTMLDivElement | null = null;
  let LRef: typeof LeafletTypes | null = null;
  let pickerMap: LeafletTypes.Map | null = null;
  let pickerTileLayer: LeafletTypes.TileLayer | null = null;
  let lastPickerTheme: string | null = null;
  let selectionRect: LeafletTypes.Rectangle | null = null;
  let existingPacksLayer: LeafletTypes.LayerGroup | null = null;
  let initSequence = 0;
  let dragMoveRaf: number | null = null;

  let selectedCenter: LatLng = { ...DEFAULT_CENTER };
  let selectedRadiusKm = 5;
  let lastRadiusKm = selectedRadiusKm;
  let regionName = '';
  let includeMapTiles = true;

  $: areaSideKm = selectedRadiusKm * 2;
  $: areaKm2 = areaSideKm * areaSideKm;
  $: estimatedMb = areaKm2 * 0.018;
  $: selectedBbox = computeBbox(selectedCenter, selectedRadiusKm);
  $: tileEstimate = estimateOfflineTiles(selectedBbox, 11, 15);
  $: totalDownloadMb = estimatedMb + (includeMapTiles ? tileEstimate.estMb : 0);
  $: totalDownloadSizeLabel =
    totalDownloadMb >= 10 ? `~${Math.round(totalDownloadMb)} MB` : `~${totalDownloadMb.toFixed(1)} MB`;
  $: isLargeArea = selectedRadiusKm > 10;
  $: defaultRegionLabel = `Area ${areaSideKm}x${areaSideKm}km (${selectedCenter.lat.toFixed(3)}, ${selectedCenter.lng.toFixed(3)})`;

  $: if (isOpen && !wasOpen) {
    wasOpen = true;
    activeTab = initialTab;
    previewModeOverride = 'auto';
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

  $: selectionRectColor = (HUD_COLOR_PALETTES[$hudConfig.colorTheme || 'white'] ?? HUD_COLOR_PALETTES.white).previewColor;

  $: if (pickerMap && $appTheme && $appTheme !== lastPickerTheme) {
    updatePickerTileLayer($appTheme);
  }

  $: if (pickerMap && selectedRadiusKm !== lastRadiusKm) {
    lastRadiusKm = selectedRadiusKm;
    redrawSelectionRect();
  }

  $: if (pickerMap && $packState.graphPacks) {
    redrawExistingPackRects();
  }

  $: if (selectionRect && selectionRectColor) {
    selectionRect.setStyle({ color: selectionRectColor });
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
    if (lastPickerTheme === theme && pickerTileLayer) return;
    lastPickerTheme = theme;
    if (pickerTileLayer) {
      pickerMap.removeLayer(pickerTileLayer);
    }
    pickerTileLayer = LRef.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 2,
      updateWhenIdle: true,
      updateWhenZooming: false,
      keepBuffer: 1,
      detectRetina: false,
      className: theme === 'light' ? 'osm-light-tiles' : 'osm-dark-tiles'
    }).addTo(pickerMap);
  }

  function updateSelectionRectAt(center: LatLng) {
    if (!selectionRect) return;
    const [s, w, n, e] = computeBbox(center, selectedRadiusKm);
    selectionRect.setBounds([
      [s, w],
      [n, e]
    ]);
  }

  function redrawSelectionRect() {
    if (!pickerMap || !LRef) return;
    if (selectionRect) {
      updateSelectionRectAt(selectedCenter);
      return;
    }
    const [s, w, n, e] = computeBbox(selectedCenter, selectedRadiusKm);
    selectionRect = LRef.rectangle(
      [
        [s, w],
        [n, e]
      ],
      {
        color: selectionRectColor,
        weight: 2,
        dashArray: '6 4',
        fillOpacity: 0.14,
        interactive: false
      }
    ).addTo(pickerMap);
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
    lastRadiusKm = selectedRadiusKm;
    pickerMap = L.map(pickerMapContainer, {
      center: [selectedCenter.lat, selectedCenter.lng],
      zoom: 11,
      minZoom: 3,
      maxZoom: 18,
      preferCanvas: true,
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
      if (!pickerMap || dragMoveRaf !== null) return;
      dragMoveRaf = requestAnimationFrame(() => {
        dragMoveRaf = null;
        if (!pickerMap) return;
        const c = pickerMap.getCenter();
        updateSelectionRectAt({ lat: c.lat, lng: c.lng });
      });
    });

    pickerMap.on('moveend', () => {
      if (dragMoveRaf !== null) {
        cancelAnimationFrame(dragMoveRaf);
        dragMoveRaf = null;
      }
      if (!pickerMap) return;
      const c = pickerMap.getCenter();
      selectedCenter = { lat: c.lat, lng: c.lng };
      redrawSelectionRect();
    });

    pickerMap.on('click', (ev: LeafletTypes.LeafletMouseEvent) => {
      if (dragMoveRaf !== null) {
        cancelAnimationFrame(dragMoveRaf);
        dragMoveRaf = null;
      }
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
    if (dragMoveRaf !== null) {
      cancelAnimationFrame(dragMoveRaf);
      dragMoveRaf = null;
    }
    if (pickerMap) {
      pickerMap.remove();
      pickerMap = null;
    }
    pickerTileLayer = null;
    lastPickerTheme = null;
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


  let refreshingPackId: string | null = null;

  function formatPackAge(createdAt: number, tObj: typeof $t): { label: string; isOutdated: boolean } {
    const ageDays = Math.max(0, Math.floor((Date.now() - (createdAt || Date.now())) / 86_400_000));
    return {
      label: ageDays === 0 ? tObj.offlineMaps.updatedToday : `${ageDays} ${tObj.offlineMaps.daysAgo}`,
      isOutdated: ageDays >= 90
    };
  }

  async function handleRefreshGraphPack(packId: string) {
    if (refreshingPackId || $packState.isDownloading || $kilasMapSyncState.isSyncing) return;
    refreshingPackId = packId;
    try {
      await offlineMapPackService.refreshRoadGraphPack(packId);
      kilasMapSyncService.invalidateBakedCache();
      if (isBleConnected && caps.supportsMapStore && $kilasMapStoreState.ready) {
        await kilasMapSyncService.syncOfflinePackToKilas(packId);
      }
    } catch {
      // Reflected in $packState.lastError
    } finally {
      refreshingPackId = null;
    }
  }

  let isRefreshingMapStats = false;
  let isClearingKilasMaps = false;
  let confirmClearKilasMaps = false;
  let isSyncingKilasTrips = false;
  let isClearingKilasTrips = false;
  let isTogglingTripRecord = false;
  let kilasTripsSyncedCount: number | null = null;
  let kilasTripsSyncedTimer: ReturnType<typeof setTimeout> | null = null;

  $: if (!isBleConnected || $kilasMapSyncState.isSyncing) {
    confirmClearKilasMaps = false;
  }

  $: if (!isBleConnected) {
    kilasTripsSyncedCount = null;
    if (kilasTripsSyncedTimer) {
      clearTimeout(kilasTripsSyncedTimer);
      kilasTripsSyncedTimer = null;
    }
  }

  $: kilasTotalKb = Math.max(0, $kilasMapStoreState.totalKb || 0);
  $: kilasFreeKb = Math.max(0, $kilasMapStoreState.freeKb || 0);
  $: kilasTripsKb = Math.max(0, $kilasMapStoreState.tripUsedKb || 0);
  $: kilasMapsKb = Math.max(0, kilasTotalKb - kilasFreeKb - kilasTripsKb);
  $: kilasBarTotalKb = kilasTotalKb > 0 ? kilasTotalKb : kilasMapsKb + kilasTripsKb + kilasFreeKb;
  $: kilasMapsPct = kilasBarTotalKb > 0 ? (kilasMapsKb / kilasBarTotalKb) * 100 : 0;
  $: kilasTripsPct = kilasBarTotalKb > 0 ? (kilasTripsKb / kilasBarTotalKb) * 100 : 0;
  $: kilasFreePct = kilasBarTotalKb > 0 ? Math.max(0, 100 - kilasMapsPct - kilasTripsPct) : 0;

  $: kilasSyncPercent =
    $kilasMapSyncState.totalTiles > 0
      ? Math.min(100, Math.round(($kilasMapSyncState.sentTiles / $kilasMapSyncState.totalTiles) * 100))
      : 0;

  async function handleRefreshKilasMapStats() {
    if (isRefreshingMapStats || $kilasMapSyncState.isSyncing) return;
    isRefreshingMapStats = true;
    try {
      await bleService.refreshMapStats();
    } finally {
      isRefreshingMapStats = false;
    }
  }

  async function handleClearKilasMaps() {
    if ($kilasMapSyncState.isSyncing || !$kilasMapStoreState.ready || isClearingKilasMaps) return;
    if (!confirmClearKilasMaps) {
      confirmClearKilasMaps = true;
      return;
    }
    isClearingKilasMaps = true;
    try {
      await bleService.clearKilasMaps();
      kilasMapSyncService.resetSyncMemory();
      confirmClearKilasMaps = false;
    } finally {
      isClearingKilasMaps = false;
    }
  }

  async function handleSyncKilasTrips() {
    if (isSyncingKilasTrips || isClearingKilasTrips || $kilasMapSyncState.isSyncing || !$kilasMapStoreState.ready) {
      return;
    }
    isSyncingKilasTrips = true;
    try {
      const synced = await bleService.syncAllKilasTripsToLocal();
      kilasTripsSyncedCount = typeof synced === 'number' ? synced : $kilasMapStoreState.tripCount;
      if (kilasTripsSyncedTimer) clearTimeout(kilasTripsSyncedTimer);
      kilasTripsSyncedTimer = setTimeout(() => {
        kilasTripsSyncedCount = null;
        kilasTripsSyncedTimer = null;
      }, 3500);
    } finally {
      isSyncingKilasTrips = false;
    }
  }

  async function handleClearKilasTrips() {
    if (isClearingKilasTrips || isSyncingKilasTrips || $kilasMapSyncState.isSyncing || !$kilasMapStoreState.ready) {
      return;
    }
    isClearingKilasTrips = true;
    try {
      await bleService.clearKilasTrips();
    } finally {
      isClearingKilasTrips = false;
    }
  }

  async function handleToggleKilasTripRecording() {
    if (isTogglingTripRecord || !$kilasMapStoreState.hasGps) return;
    isTogglingTripRecord = true;
    try {
      await bleService.setKilasTripRecording(!$kilasMapStoreState.tripRecordEnabled);
    } finally {
      isTogglingTripRecord = false;
    }
  }

  onDestroy(() => {
    if (dragMoveRaf !== null) {
      cancelAnimationFrame(dragMoveRaf);
      dragMoveRaf = null;
    }
    destroyPickerMap();
    if (apiKeyFeedbackTimer) clearTimeout(apiKeyFeedbackTimer);
    if (kilasTripsSyncedTimer) clearTimeout(kilasTripsSyncedTimer);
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

      <!-- 4 Top Tabs -->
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
          class:active={activeTab === 'maps'}
          on:click={() => (activeTab = 'maps')}
        >
          <span class="material-symbols-outlined tab-icon">map</span>
          <span>{$t.settings.tabMapsRoutes}</span>
        </button>
        <button
          type="button"
          class="m3-tab-btn"
          class:active={activeTab === 'device'}
          on:click={() => (activeTab = 'device')}
        >
          <span class="material-symbols-outlined tab-icon">bluetooth</span>
          <span>{$t.settings.tabDeviceOta}</span>
          {#if $otaState.updateAvailable}
            <span class="tab-update-dot" aria-hidden="true"></span>
          {/if}
        </button>
        <button
          type="button"
          class="m3-tab-btn"
          class:active={activeTab === 'app'}
          on:click={() => (activeTab = 'app')}
        >
          <span class="material-symbols-outlined tab-icon">apps</span>
          <span>{$t.settings.tabApp}</span>
        </button>
      </nav>

      <!-- Modal Body -->
      <div class="m3-modal-body">
        {#if activeTab === 'hud'}
          {@const isCube = $hudConfig.shape === 'cube'}
          {@const isQ = isCube && ($hudConfig.displayRotation === 90 || $hudConfig.displayRotation === 270)}
          {@const rawW = Math.max(32, Number(isCube ? $hudConfig.width : $hudConfig.diameter) || 240)}
          {@const rawH = Math.max(32, Number(isCube ? $hudConfig.height : $hudConfig.diameter) || 240)}
          {@const effW = isQ ? rawH : rawW}
          {@const effH = isQ ? rawW : rawH}
          {@const zoomSpanMeters = Math.round((240 * (effH / Math.min(effW, effH))) / Math.max(0.6, $hudConfig.scaleFactor || 2.0))}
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
                    <span class="value-badge">{$hudConfig.scaleFactor.toFixed(1)}× · ~{zoomSpanMeters}m</span>
                  </div>
                  <div class="slider-row">
                    <span class="slider-bound">0.6</span>
                    <input type="range" min="0.6" max="4.5" step="0.1" bind:value={$hudConfig.scaleFactor} />
                    <span class="slider-bound">4.5</span>
                  </div>

                  <div class="toggle-row" style="margin-top: 8px;">
                    <div class="label-stack">
                      <span class="control-label">{$t.settings.autoZoom}</span>
                      <span class="control-hint">{$t.settings.autoZoomDesc}</span>
                    </div>
                    <label class="m3-switch">
                      <input
                        type="checkbox"
                        checked={Boolean($hudConfig.autoZoom)}
                        on:change={(e) =>
                          hudConfig.update((c) => ({ ...c, autoZoom: e.currentTarget.checked }))}
                      />
                      <span class="switch-slider"></span>
                    </label>
                  </div>

                  <details class="fine-tune-dropdown">
                    <summary class="fine-tune-summary">
                      <span class="fine-tune-title">
                        <span class="material-symbols-outlined" style="font-size: 16px;">tune</span>
                        <span>{$t.settings.scaleIndicatorDetails}</span>
                      </span>
                      <span class="fine-tune-meta">
                        {((($hudConfig.roadWidthMeters || 8.5) / 8.5)).toFixed(1)}× · {$hudConfig.arrowSize || 14}px
                        <span class="material-symbols-outlined fine-tune-chevron">expand_more</span>
                      </span>
                    </summary>

                    <div class="fine-tune-body">
                      <div class="nested-slider-group">
                        <div class="control-header">
                          <span class="control-sub-label">{$t.settings.roadWidth}</span>
                          <span class="value-badge">{((($hudConfig.roadWidthMeters || 8.5) / 8.5)).toFixed(1)}×</span>
                        </div>
                        <div class="slider-row">
                          <span class="slider-bound">0.5×</span>
                          <input type="range" min="4.25" max="17.0" step="0.85" bind:value={$hudConfig.roadWidthMeters} />
                          <span class="slider-bound">2.0×</span>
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

                {#if showMapEngine}
                  <!-- Minimal Map Engine Pill Switch -->
                  <div class="control-block">
                    <div class="engine-inline-row">
                      <div class="label-stack">
                        <span class="control-label">{$t.settings.mapEngine}</span>
                        <span class="control-hint">
                          {($hudConfig.mapEngineMode ?? 'minimal') === 'minimal'
                            ? $t.settings.mapEngineMinimalHelper
                            : $t.settings.mapEngineFlatMapHelper}
                        </span>
                      </div>
                      <div class="engine-pill-switch" role="group" aria-label={$t.settings.mapEngine}>
                        <button
                          type="button"
                          class="engine-pill-btn"
                          class:selected={($hudConfig.mapEngineMode ?? 'minimal') === 'minimal'}
                          on:click={() => hudConfig.update((c) => ({ ...c, mapEngineMode: 'minimal' }))}
                        >
                          <span class="material-symbols-outlined">route</span>
                          <span>{$t.settings.mapEngineMinimal}</span>
                        </button>
                        <button
                          type="button"
                          class="engine-pill-btn"
                          class:selected={$hudConfig.mapEngineMode === 'flat_map'}
                          on:click={() => hudConfig.update((c) => ({ ...c, mapEngineMode: 'flat_map' }))}
                        >
                          <span class="material-symbols-outlined">grid_on</span>
                          <span>{$t.settings.mapEngineFlatMap}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                {/if}

                <!-- 3D Tilt + Pitch (Unified for Minimal Route & Road Map) -->
                <div class="control-block">
                  <div class="toggle-row">
                    <span class="control-label">{$t.settings.spatialTilt}</span>
                    <div class="toggle-end">
                      {#if $hudConfig.spatialTilt !== false}<span class="value-badge">{$hudConfig.tiltAngle ?? 45}°</span>{/if}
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
                  </div>
                  {#if $hudConfig.spatialTilt !== false}
                    <div class="slider-row">
                      <span class="slider-bound">0°</span>
                      <input type="range" min="0" max="65" step="5" bind:value={$hudConfig.tiltAngle} />
                      <span class="slider-bound">65°</span>
                    </div>
                  {/if}
                </div>

                <!-- HUD Banner + Height -->
                <div class="control-block">
                  <div class="toggle-row">
                    <span class="control-label">{$t.settings.tbtToggle}</span>
                    <div class="toggle-end">
                      {#if $hudConfig.showTurnByTurn ?? true}<span class="value-badge">{$hudConfig.tbtHeightPercent || 22}%</span>{/if}
                      <label class="m3-switch">
                        <input type="checkbox" bind:checked={$hudConfig.showTurnByTurn} />
                        <span class="switch-slider"></span>
                      </label>
                    </div>
                  </div>
                  {#if $hudConfig.showTurnByTurn ?? true}
                    <div class="slider-row">
                      <span class="slider-bound">15%</span>
                      <input type="range" min="15" max="35" step="1" bind:value={$hudConfig.tbtHeightPercent} />
                      <span class="slider-bound">35%</span>
                    </div>
                  {/if}
                </div>

                <!-- Color Palette / Accent Color -->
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
              </section>

              <!-- Section B: Board Settings (capability-gated) -->
              {#if isBleConnected && caps.supportsBrightness}
                <section class="settings-section">
                  <div class="section-heading">
                    <span class="section-kicker">{$t.settings.boardSettings}</span>
                    <span class="board-sync-badge">
                      <span class="material-symbols-outlined" style="font-size: 13px;">bluetooth_connected</span>
                      {$t.settings.syncedFrom} {$bleMetrics.device?.name || boardHardware?.displayName || 'Kilas Arahin'}
                    </span>
                  </div>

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
                </section>
              {/if}
            </div>

            <!-- Right Column: Live HUD Preview + Shape & Resolution -->
            <aside class="hud-preview-col">
              <div class="preview-card">
                <div class="preview-label-row">
                  <span class="preview-label-title">
                    <span class="material-symbols-outlined" style="font-size: 16px;">visibility</span>
                    <span>{$t.hud.opticsPreview}</span>
                  </span>
                  <div class="preview-source-toggle" role="group" aria-label="Preview source">
                    <button
                      type="button"
                      class="preview-src-btn"
                      class:active={useLivePreview}
                      disabled={!canShowLivePreview}
                      on:click={() => (previewModeOverride = 'live')}
                    >
                      Live
                    </button>
                    <button
                      type="button"
                      class="preview-src-btn"
                      class:active={!useLivePreview}
                      on:click={() => (previewModeOverride = 'demo')}
                    >
                      Demo
                    </button>
                  </div>
                </div>
                <HudCanvas isDummyPreview={!useLivePreview} maxSize={240} />
              </div>

              <section class="settings-section">
                <!-- Shape & Resolution -->
                <div class="control-block">
                  {#if isBleConnected}
                    <div class="control-header">
                      <span class="control-label">{$t.settings.boundaryGeo} &amp; {$t.settings.canvasRes}</span>
                      <span class="lock-badge">
                        <span class="material-symbols-outlined" style="font-size: 13px;">lock</span>
                        {$t.settings.lockedToHardware}
                      </span>
                    </div>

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
                  {:else}
                    <details class="fine-tune-dropdown">
                      <summary class="fine-tune-summary">
                        <span class="fine-tune-title">
                          <span class="material-symbols-outlined" style="font-size: 16px;">
                            {$hudConfig.shape === 'circle' ? 'radio_button_unchecked' : 'crop_square'}
                          </span>
                          <span>{$t.settings.boundaryGeo}</span>
                        </span>
                        <span class="fine-tune-meta">
                          {$hudConfig.shape === 'circle'
                            ? `${$t.settings.circularHud} · Ø${$hudConfig.diameter || 240}px`
                            : `${$t.settings.cubeHud} · ${$hudConfig.width || 240}×${$hudConfig.height || 240}px`}
                          <span class="material-symbols-outlined fine-tune-chevron">expand_more</span>
                        </span>
                      </summary>

                      <div class="fine-tune-body">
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
                                min="32"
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
                                min="32"
                                max="512"
                                bind:value={$hudConfig.height}
                                placeholder="240"
                              />
                              <span class="dim-unit">px</span>
                            </div>
                          </div>
                        {/if}
                      </div>
                    </details>
                  {/if}
                </div>
              </section>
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
                          · {$bleMetrics.device.batteryLevel}%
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
                  <div class="label-stack">
                    <span class="control-label">{$t.settings.deadband}</span>
                    <span class="control-hint">{$t.settings.deadbandHelper}</span>
                  </div>
                  <label class="m3-switch">
                    <input type="checkbox" bind:checked={$hudConfig.bleDeadband} />
                    <span class="switch-slider"></span>
                  </label>
                </div>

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
              </section>

              {#if caps.supportsMapStore}
                <section class="kilas-storage-card">
                  <div class="control-header">
                    <span class="section-kicker">{$t.offlineMaps.kilasStorageTitle}</span>
                    <div class="kilas-storage-header-right">
                      <span
                        class="backend-badge"
                        class:sd={$kilasMapStoreState.backend === 'sd'}
                        class:flash={$kilasMapStoreState.backend === 'flash'}
                        class:none={$kilasMapStoreState.backend === 'none'}
                      >
                        {$kilasMapStoreState.backend === 'sd'
                          ? $t.offlineMaps.kilasBackendSd
                          : $kilasMapStoreState.backend === 'flash'
                            ? $t.offlineMaps.kilasBackendFlash
                            : $t.offlineMaps.kilasBackendNone}
                      </span>
                      <button
                        type="button"
                        class="icon-action-btn"
                        disabled={isRefreshingMapStats || $kilasMapSyncState.isSyncing}
                        on:click={handleRefreshKilasMapStats}
                        title={$t.offlineMaps.kilasRefreshStats}
                        aria-label={$t.offlineMaps.kilasRefreshStats}
                      >
                        <span class="material-symbols-outlined" class:spin-icon={isRefreshingMapStats}>refresh</span>
                      </button>
                    </div>
                  </div>

                  <div class="kilas-storage-bar" role="img" aria-label={$t.offlineMaps.kilasStorageTitle}>
                    {#if kilasMapsPct > 0}
                      <div class="kilas-bar-seg maps" style="width: {kilasMapsPct}%"></div>
                    {/if}
                    {#if kilasTripsPct > 0}
                      <div class="kilas-bar-seg trips" style="width: {kilasTripsPct}%"></div>
                    {/if}
                    {#if kilasFreePct > 0}
                      <div class="kilas-bar-seg free" style="width: {kilasFreePct}%"></div>
                    {/if}
                  </div>

                  <div class="kilas-storage-legend">
                    <span class="kilas-legend-item">
                      <span class="kilas-legend-dot maps"></span>
                      {$t.offlineMaps.kilasStorageMapsLabel} {(kilasMapsKb / 1024).toFixed(1)} MB
                    </span>
                    <span>·</span>
                    <span class="kilas-legend-item">
                      <span class="kilas-legend-dot trips"></span>
                      {$t.offlineMaps.kilasStorageTripsLabel} {(kilasTripsKb / 1024).toFixed(1)} MB
                    </span>
                    <span>·</span>
                    <span class="kilas-legend-item">
                      <span class="kilas-legend-dot free"></span>
                      {$t.offlineMaps.kilasStorageFreeLabel} {(kilasFreeKb / 1024).toFixed(1)} MB
                    </span>
                  </div>

                  <div class="kilas-storage-actions">
                    {#if confirmClearKilasMaps}
                      <button
                        type="button"
                        class="m3-btn btn-xs m3-btn-danger"
                        disabled={$kilasMapSyncState.isSyncing || isClearingKilasMaps}
                        on:click={handleClearKilasMaps}
                      >
                        {$t.offlineMaps.kilasConfirmClear}
                      </button>
                      <button
                        type="button"
                        class="m3-btn btn-xs m3-btn-outlined"
                        disabled={isClearingKilasMaps}
                        on:click={() => (confirmClearKilasMaps = false)}
                      >
                        {$t.offlineMaps.kilasCancelClear}
                      </button>
                    {:else}
                      <button
                        type="button"
                        class="m3-btn btn-xs m3-btn-outlined"
                        disabled={$kilasMapSyncState.isSyncing || !$kilasMapStoreState.ready || isClearingKilasMaps}
                        on:click={handleClearKilasMaps}
                      >
                        <span class="material-symbols-outlined" style="font-size: 14px;">delete_sweep</span>
                        <span>{$t.offlineMaps.kilasClearMaps}</span>
                      </button>
                    {/if}

                    {#if $kilasMapStoreState.tripCount > 0}
                      <button
                        type="button"
                        class="m3-btn btn-xs m3-btn-tonal"
                        disabled={isSyncingKilasTrips || isClearingKilasTrips || $kilasMapSyncState.isSyncing || !$kilasMapStoreState.ready}
                        on:click={handleSyncKilasTrips}
                      >
                        <span class="material-symbols-outlined" style="font-size: 14px;">download</span>
                        <span>
                          {isSyncingKilasTrips
                            ? $t.offlineMaps.kilasSyncingTrips
                            : `${$t.offlineMaps.kilasSyncTripsBtn} (${$kilasMapStoreState.tripCount})`}
                        </span>
                      </button>

                      <button
                        type="button"
                        class="icon-action-btn delete-icon-btn"
                        disabled={isClearingKilasTrips || isSyncingKilasTrips || $kilasMapSyncState.isSyncing || !$kilasMapStoreState.ready}
                        on:click={handleClearKilasTrips}
                        title={$t.offlineMaps.kilasClearTripsBtn}
                        aria-label={$t.offlineMaps.kilasClearTripsBtn}
                      >
                        <span class="material-symbols-outlined">delete_outline</span>
                      </button>
                    {/if}

                    {#if kilasTripsSyncedCount !== null}
                      <span class="kilas-synced-pill">
                        {kilasTripsSyncedCount} {$t.offlineMaps.kilasTripsSyncedMsg}
                      </span>
                    {/if}
                  </div>

                  {#if $kilasMapSyncState.isSyncing || $kilasMapSyncState.phase === 'done' || $kilasMapSyncState.phase === 'error'}
                    <div class="kilas-sync-progress">
                      <div class="progress-meta">
                        <span class="kilas-sync-label">
                          {$kilasMapSyncState.label ||
                            ($kilasMapSyncState.phase === 'done' ? $t.offlineMaps.kilasSyncDone : $t.settings.working)}
                        </span>
                        <span class="kilas-sync-counts">
                          {$kilasMapSyncState.sentTiles} / {$kilasMapSyncState.totalTiles}
                          {#if $kilasMapSyncState.skippedTiles > 0}
                            ({$kilasMapSyncState.skippedTiles} {$t.offlineMaps.kilasSyncSkipped})
                          {/if}
                        </span>
                      </div>

                      <div class="progress-track">
                        <div class="progress-fill" style="width: {kilasSyncPercent}%"></div>
                      </div>

                      {#if $kilasMapSyncState.isSyncing}
                        <div class="kilas-sync-footer">
                          <button
                            type="button"
                            class="m3-btn btn-xs m3-btn-outlined"
                            on:click={() => kilasMapSyncService.cancelSync()}
                          >
                            {$t.offlineMaps.kilasSyncCancel}
                          </button>
                        </div>
                      {/if}

                      {#if $kilasMapSyncState.phase === 'error' && $kilasMapSyncState.lastError}
                        <span class="kilas-sync-error">{$kilasMapSyncState.lastError}</span>
                      {/if}
                    </div>
                  {/if}

                  {#if $kilasMapStoreState.hasGps}
                    <div class="toggle-row kilas-offline-toggle">
                      <div class="label-stack">
                        <span class="control-label">{$t.offlineMaps.kilasOfflineRecordTitle}</span>
                        <span class="control-hint">{$t.offlineMaps.kilasOfflineRecordSub}</span>
                      </div>
                      <label class="m3-switch">
                        <input
                          type="checkbox"
                          checked={$kilasMapStoreState.tripRecordEnabled}
                          disabled={isTogglingTripRecord || !$kilasMapStoreState.ready}
                          on:change={handleToggleKilasTripRecording}
                        />
                        <span class="switch-slider"></span>
                      </label>
                    </div>
                  {/if}
                </section>
              {/if}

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
                  <span class="control-label">{$t.flasher.settingsLinkTitle}</span>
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
            <!-- Routing Mode + Google Routes API Key -->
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

              <!-- Auto-Reroute (Unified PWA & Kilas) -->
              <div class="toggle-row">
                <div class="label-stack">
                  <span class="control-label">{$t.settings.autoRerouteTitle}</span>
                </div>
                <label class="m3-switch">
                  <input
                    type="checkbox"
                    checked={$autoRerouteEnabled}
                    on:change={(e) => autoRerouteEnabled.set(e.currentTarget.checked)}
                  />
                  <span class="switch-slider"></span>
                </label>
              </div>

              <!-- Google Routes API Key (BYOK) -->
              <div class="control-block">
                <details class="fine-tune-dropdown">
                  <summary class="fine-tune-summary">
                    <span class="fine-tune-title">
                      <span class="material-symbols-outlined" style="font-size: 16px;">key</span>
                      <span>{$t.settings.googleApiKeyLabel}</span>
                    </span>
                    <span class="fine-tune-meta">
                      {#if apiKeyFeedback === 'saved'}
                        <span class="feedback-pill ok">{$t.settings.saved}</span>
                      {:else if apiKeyFeedback === 'cleared'}
                        <span class="feedback-pill muted">{$t.settings.cleared}</span>
                      {:else}
                        <span
                          class="feedback-pill"
                          class:ok={Boolean(googleApiKeyInput)}
                          class:muted={!googleApiKeyInput}
                        >
                          {googleApiKeyInput ? $t.settings.configuredTag : $t.settings.optionalTag}
                        </span>
                      {/if}
                      <span class="material-symbols-outlined fine-tune-chevron">expand_more</span>
                    </span>
                  </summary>

                  <div class="fine-tune-body">
                    <div class="api-key-row">
                      <div class="api-key-input-wrap">
                        {#if showApiKey}
                          <input
                            id="google-routes-api-key"
                            type="text"
                            class="m3-input"
                            bind:value={googleApiKeyInput}
                            placeholder="AIza..."
                            aria-label={$t.settings.googleApiKeyLabel}
                            autocomplete="off"
                          />
                        {:else}
                          <input
                            id="google-routes-api-key"
                            type="password"
                            class="m3-input"
                            bind:value={googleApiKeyInput}
                            placeholder="AIza..."
                            aria-label={$t.settings.googleApiKeyLabel}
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
                </details>
              </div>
            </section>

            <!-- Offline Maps -->
            <section class="settings-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.offlineMaps.offlineMapsSection}</span>
                {#if !$packState.opfsSupported}
                  <span class="opfs-status-pill">
                    {$t.offlineMaps.opfsUnsupported}
                  </span>
                {/if}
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
                <div class="picker-map-wrap">
                  <div class="picker-map" bind:this={pickerMapContainer}></div>
                  <div class="picker-size-pill" class:warn={isLargeArea}>{areaSideKm} × {areaSideKm} km</div>
                  <div class="picker-hint-pill">{$t.offlineMaps.pickerHint}</div>
                </div>

                <div class="offline-dl-controls">
                  <div class="control-header">
                    <span class="control-label">{$t.offlineMaps.areaSizeLabel}</span>
                    <span class="value-badge" class:warn={isLargeArea}>{areaSideKm} × {areaSideKm} km</span>
                  </div>
                  <input
                    type="range"
                    min="2"
                    max="15"
                    step="1"
                    bind:value={selectedRadiusKm}
                    disabled={$packState.isDownloading}
                  />

                  <div class="toggle-row">
                    <label for="offline-include-tiles-toggle" class="label-stack">
                      <span class="control-label">{$t.offlineMaps.includeMapTilesLabel}</span>
                    </label>
                    <label class="m3-switch">
                      <input
                        id="offline-include-tiles-toggle"
                        type="checkbox"
                        bind:checked={includeMapTiles}
                        disabled={$packState.isDownloading}
                      />
                      <span class="switch-slider"></span>
                    </label>
                  </div>

                  <div class="offline-dl-submit-row">
                    <input
                      type="text"
                      class="m3-input"
                      bind:value={regionName}
                      placeholder={$t.offlineMaps.regionNameLabel}
                      disabled={$packState.isDownloading}
                    />
                    <button
                      type="button"
                      class="m3-btn m3-btn-filled offline-dl-btn"
                      disabled={$packState.isDownloading || !$packState.opfsSupported}
                      on:click={handleDownloadSelectedArea}
                    >
                      <span class="material-symbols-outlined">download</span>
                      <span>{$t.offlineMaps.downloadBtn} ({totalDownloadSizeLabel})</span>
                    </button>
                  </div>
                </div>

                <div class="saved-packs-wrap">
                  {#if $packState.graphPacks.length === 0}
                    <div class="empty-state">
                      <span class="material-symbols-outlined empty-icon">map</span>
                      <p class="empty-hint">{$t.offlineMaps.noGraphs}</p>
                    </div>
                  {:else}
                    <div class="item-list">
                      {#each $packState.graphPacks as pack (pack.id)}
                        {@const ageInfo = formatPackAge(pack.createdAt, $t)}
                        <div class="list-row">
                          <div class="list-row-info">
                            <div class="pack-title-row">
                              <span class="list-row-title">{pack.name}</span>
                              {#if ageInfo.isOutdated}
                                <span class="pack-outdated-badge">{$t.offlineMaps.outdatedBadge}</span>
                              {/if}
                            </div>
                            <span class="list-row-meta">
                              {pack.nodeCount.toLocaleString()} {$t.offlineMaps.nodes} ·
                              {pack.edgeCount.toLocaleString()} {$t.offlineMaps.edges} ·
                              {formatBytes(pack.sizeBytes)}
                              {#if pack.cachedTilesCount && pack.cachedTilesCount > 0}
                                · {pack.cachedTilesCount} {$t.offlineMaps.tilesUnit}
                              {/if}
                              · {ageInfo.label}
                            </span>
                          </div>
                          <div class="list-row-actions">
                            {#if isBleConnected && caps.supportsMapStore && $kilasMapStoreState.ready}
                              <button
                                type="button"
                                class="m3-btn btn-xs m3-btn-tonal sync-pill-btn"
                                disabled={$kilasMapSyncState.isSyncing}
                                on:click={() => kilasMapSyncService.syncOfflinePackToKilas(pack.id)}
                                title={$t.offlineMaps.kilasSyncToDevice}
                              >
                                <span class="material-symbols-outlined">sync</span>
                                <span>{$t.offlineMaps.kilasSyncToDevice}</span>
                              </button>
                            {/if}
                            <button
                              type="button"
                              class="icon-action-btn"
                              disabled={$packState.isDownloading || $kilasMapSyncState.isSyncing}
                              on:click={() => handleRefreshGraphPack(pack.id)}
                              title={$t.offlineMaps.refreshPack}
                              aria-label={$t.offlineMaps.refreshPack}
                            >
                              <span class="material-symbols-outlined" class:spin-icon={refreshingPackId === pack.id}>refresh</span>
                            </button>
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
                        </div>
                      {/each}
                    </div>
                  {/if}
                </div>
              </div>
            </section>
          </div>
        {:else if activeTab === 'app'}
          <div class="stack-layout">
            <!-- App Preferences: Language & Theme -->
            <section class="settings-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.settings.appPreferences}</span>
              </div>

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

            <!-- About Arahin -->
            <section class="settings-section about-section">
              <div class="section-heading">
                <span class="section-kicker">{$t.settings.aboutTitle}</span>
              </div>

              <div class="about-card">
                <img
                  src={$appTheme === 'light' ? '/logo-light.svg' : '/logo-dark.svg'}
                  alt="Arahin"
                  class="about-logo-img"
                  width="56"
                  height="56"
                />

                <div class="about-title-row">
                  <h3 class="about-name">Arahin</h3>
                  <span class="about-chip">{appVersion}</span>
                </div>

                <p class="about-subtitle">{$t.settings.aboutSubtitle}</p>

                <div class="about-actions">
                  <a
                    href="https://github.com/Kha-dr/Arahin"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="m3-btn m3-btn-outlined btn-xs"
                  >
                    <span class="material-symbols-outlined" style="font-size: 15px;">code</span>
                    <span>{$t.settings.aboutRepo}</span>
                  </a>
                  <a
                    href="https://github.com/Kha-dr/Arahin/releases"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="m3-btn m3-btn-outlined btn-xs"
                  >
                    <span class="material-symbols-outlined" style="font-size: 15px;">new_releases</span>
                    <span>{$t.settings.aboutReleases}</span>
                  </a>
                  <a
                    href="https://github.com/Kha-dr/Arahin/issues"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="m3-btn m3-btn-outlined btn-xs"
                  >
                    <span class="material-symbols-outlined" style="font-size: 15px;">bug_report</span>
                    <span>{$t.settings.aboutIssues}</span>
                  </a>
                </div>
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
    background: rgba(0, 0, 0, 0.72);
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
    height: min(760px, 90vh);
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
    flex-shrink: 0;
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
    align-items: stretch;
    flex-shrink: 0;
    gap: 4px;
    padding: 0 16px;
    background: var(--md-sys-color-surface-container-low);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }

  .m3-tabs-bar::-webkit-scrollbar {
    display: none;
  }

  .m3-tab-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 44px;
    padding: 0 14px;
    box-sizing: border-box;
    border: none;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.85rem;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    flex-shrink: 0;
    cursor: pointer;
    transition: color 0.15s, border-color 0.15s;
  }

  .tab-update-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #f59e0b;
    box-shadow: 0 0 6px rgba(245, 158, 11, 0.7);
    flex-shrink: 0;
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
    min-height: 0;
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
    display: flex;
    flex-direction: column;
    gap: 12px;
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
    justify-content: space-between;
    gap: 8px;
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .preview-label-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .preview-source-toggle {
    display: inline-flex;
    align-items: center;
    padding: 2px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .preview-src-btn {
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.7rem;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 9999px;
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .preview-src-btn.active {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .preview-src-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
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
    font-size: 0.7rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--md-sys-color-primary);
  }

  .settings-section > .control-block + .control-block,
  .settings-section > .control-block + .toggle-row,
  .settings-section > .segmented-row + .control-block,
  .settings-section > .stats-grid-2 + .control-block {
    border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
    padding-top: 13px;
  }

  .board-sync-badge,
  .lock-badge {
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

  .opfs-status-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 9999px;
    background: rgba(245, 158, 11, 0.16);
    color: #f59e0b;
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
    font-size: 0.89rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
    line-height: 1.3;
  }

  .label-stack {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .control-sub-label {
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .control-hint {
    display: block;
    font-size: 0.75rem;
    font-weight: 400;
    color: var(--md-sys-color-on-surface-variant);
    opacity: 0.82;
    line-height: 1.45;
    margin: 0;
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

  .value-badge.warn {
    color: #f59e0b;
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

  .toggle-end {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }

  .fine-tune-dropdown {
    margin-top: 8px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
    padding-top: 8px;
  }

  .control-block > .fine-tune-dropdown:first-child {
    margin-top: 0;
    border-top: none;
    padding-top: 0;
  }

  .control-block > .fine-tune-dropdown:first-child > .fine-tune-summary {
    padding: 0;
    font-size: 0.89rem;
    color: var(--md-sys-color-on-surface);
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
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }

  .palette-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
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

  .about-section .section-heading {
    justify-content: center;
  }

  .about-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 10px;
    padding: 8px 4px 4px;
  }

  .about-logo-img {
    display: block;
    width: 56px;
    height: 56px;
    border-radius: 14px;
    box-shadow: 0 4px 14px color-mix(in srgb, var(--md-sys-color-shadow, #000) 18%, transparent);
    border: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
  }

  .about-title-row {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }

  .about-name {
    margin: 0;
    font-size: 1rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .about-subtitle {
    margin: 0;
    max-width: 300px;
    line-height: 1.45;
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .about-chip {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.74rem;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface-variant);
  }

  .about-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 6px;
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

  .delete-icon-btn:hover {
    color: var(--md-sys-color-error);
  }


  .picker-map-wrap {
    position: relative;
    height: clamp(280px, 42vh, 420px);
    border-radius: var(--md-shape-corner-medium);
    overflow: hidden;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-lowest);
    contain: strict;
    transform: translateZ(0);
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

  .picker-size-pill {
    position: absolute;
    top: 8px;
    right: 8px;
    z-index: 450;
    padding: 3px 9px;
    border-radius: 9999px;
    background: rgba(15, 23, 42, 0.85);
    color: #e2e8f0;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.72rem;
    font-weight: 700;
    pointer-events: none;
  }

  .picker-size-pill.warn {
    color: #f59e0b;
  }

  .offline-dl-controls {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 4px;
  }

  .offline-dl-controls .toggle-row label.label-stack {
    cursor: pointer;
  }

  .offline-dl-submit-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .offline-dl-submit-row .m3-input {
    flex: 1 1 180px;
    min-width: 0;
    width: auto;
  }

  .offline-dl-btn {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .saved-packs-wrap {
    margin-top: 6px;
    border-top: 1px solid color-mix(in srgb, var(--md-sys-color-outline-variant) 55%, transparent);
    padding-top: 12px;
  }

  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
  }

  .empty-icon {
    font-size: 18px;
    opacity: 0.7;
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

  .m3-btn-danger {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    border-color: var(--md-sys-color-error);
  }

  .kilas-storage-card {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px 16px;
    border-radius: var(--md-shape-corner-large);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-low);
  }

  .kilas-storage-header-right {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .kilas-storage-bar {
    display: flex;
    width: 100%;
    height: 8px;
    border-radius: 9999px;
    overflow: hidden;
    background: var(--md-sys-color-surface-container-highest);
    gap: 1px;
  }

  .kilas-bar-seg {
    height: 100%;
    transition: width 0.2s ease;
  }

  .kilas-bar-seg.maps {
    background: var(--md-sys-color-primary);
  }

  .kilas-bar-seg.trips {
    background: #10b981;
  }

  .kilas-bar-seg.free {
    background: var(--md-sys-color-surface-container-highest);
  }

  .kilas-storage-legend {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .kilas-legend-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .kilas-legend-dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    flex-shrink: 0;
  }

  .kilas-legend-dot.maps {
    background: var(--md-sys-color-primary);
  }

  .kilas-legend-dot.trips {
    background: #10b981;
  }

  .kilas-legend-dot.free {
    background: var(--md-sys-color-outline);
  }

  .kilas-storage-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .kilas-synced-pill {
    font-size: 0.72rem;
    font-weight: 600;
    color: #10b981;
    margin-left: auto;
  }

  .kilas-offline-toggle {
    padding-top: 8px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .backend-badge {
    font-size: 0.7rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 9999px;
  }

  .backend-badge.sd {
    background: rgba(16, 185, 129, 0.16);
    color: #10b981;
  }

  .backend-badge.flash {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .backend-badge.none {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
  }

  .kilas-sync-progress {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .kilas-sync-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .kilas-sync-counts {
    flex-shrink: 0;
    font-family: var(--md-sys-typescale-font-mono);
    color: var(--md-sys-color-on-surface-variant);
  }

  .kilas-sync-footer {
    display: flex;
    justify-content: flex-end;
  }

  .kilas-sync-error {
    font-size: 0.74rem;
    color: var(--md-sys-color-error);
  }

  .sync-pill-btn .material-symbols-outlined {
    font-size: 15px;
  }

  .pack-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .pack-outdated-badge {
    flex-shrink: 0;
    padding: 1px 6px;
    border-radius: 9999px;
    background: rgba(245, 158, 11, 0.14);
    color: #f59e0b;
    font-size: 0.68rem;
    font-weight: 600;
    line-height: 1.4;
  }

  .spin-icon {
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  .error-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: var(--md-shape-corner-medium);
    font-size: 0.78rem;
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
  }

  .empty-hint {
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0;
  }


  .engine-inline-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .engine-pill-switch {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    gap: 2px;
    flex-shrink: 0;
  }

  .engine-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 11px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.15s, color 0.15s;
  }

  .engine-pill-btn .material-symbols-outlined {
    font-size: 15px;
  }

  .engine-pill-btn.selected {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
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
