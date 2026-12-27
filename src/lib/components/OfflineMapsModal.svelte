<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { fade, scale } from 'svelte/transition';
  import type * as LeafletTypes from 'leaflet';
  import {
    computeBbox,
    estimateOfflineTiles,
    offlineMapPackService,
    type RoutingProviderMode
  } from '../services/OfflineMapPackService';
  import type { LatLng } from '../engine/types';
  import { telemetry, currentRoute } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';
  import { t } from '../stores/localeStore';

  export let isOpen = false;
  export let onClose: () => void;

  const packState = offlineMapPackService.state;

  let graphFileInput: HTMLInputElement | null = null;
  let pmtilesFileInput: HTMLInputElement | null = null;
  let showUrlForm = false;
  let pmtilesUrl = '';
  let pmtilesName = '';

  const DEFAULT_CENTER: LatLng = { lat: -6.2088, lng: 106.8456 };

  let pickerMapContainer: HTMLDivElement | null = null;
  let LRef: typeof LeafletTypes | null = null;
  let pickerMap: LeafletTypes.Map | null = null;
  let pickerTileLayer: LeafletTypes.TileLayer | null = null;
  let selectionRect: LeafletTypes.Rectangle | null = null;
  let existingPacksLayer: LeafletTypes.LayerGroup | null = null;
  let initSequence = 0;
  let wasOpen = false;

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

  $: routingModes = [
    { id: 'auto' as RoutingProviderMode, label: $t.offlineMaps.modeAuto },
    { id: 'opensource' as RoutingProviderMode, label: $t.offlineMaps.modeOpenSource },
    { id: 'offline' as RoutingProviderMode, label: $t.offlineMaps.modeOffline },
    { id: 'google' as RoutingProviderMode, label: $t.offlineMaps.modeGoogle }
  ];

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
    if (typeof window === 'undefined') return;
    const seq = ++initSequence;
    selectedCenter = { ...getInitialCenter() };

    await tick();
    if (!isOpen || seq !== initSequence || !pickerMapContainer || pickerMap) return;

    const leafletMod = await import('leaflet');
    const L = (leafletMod.default ?? leafletMod) as typeof LeafletTypes;
    if (!isOpen || seq !== initSequence || !pickerMapContainer || pickerMap) return;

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
      { padding: [22, 22], animate: false }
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

    // Ensure Leaflet measures the container after the modal scale transition settles.
    setTimeout(() => {
      if (seq === initSequence && pickerMap) {
        pickerMap.invalidateSize({ animate: false });
      }
    }, 220);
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

  $: if (isOpen !== wasOpen) {
    wasOpen = isOpen;
    if (isOpen) {
      void initPickerMap();
    } else {
      destroyPickerMap();
    }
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

  onDestroy(() => {
    destroyPickerMap();
  });

  function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function handleSelectMode(mode: RoutingProviderMode) {
    offlineMapPackService.setRoutingMode(mode);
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
      // Error is reflected in $packState.lastError
    }
  }

  async function handleGraphFileSelected(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      await offlineMapPackService.importRoadGraphFile(file);
    } catch {
      // Error is reflected in $packState.lastError
    }
  }

  async function handlePmtilesFileSelected(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      await offlineMapPackService.importPmtilesFile(file);
    } catch {
      // Error is reflected in $packState.lastError
    }
  }

  async function handleDownloadPmtilesUrl() {
    const url = pmtilesUrl.trim();
    if (!url) return;
    const fallbackName =
      pmtilesName.trim() ||
      url.split('/').pop()?.replace(/\.pmtiles(\?.*)?$/i, '') ||
      'Offline Map';
    try {
      await offlineMapPackService.downloadPmtilesFromUrl(url, fallbackName);
      pmtilesUrl = '';
      pmtilesName = '';
      showUrlForm = false;
    } catch {
      // Error is reflected in $packState.lastError
    }
  }

  function handleTogglePmtiles(id: string) {
    if ($packState.activePmtilesId === id) {
      offlineMapPackService.setActivePmtiles(null);
    } else {
      offlineMapPackService.setActivePmtiles(id);
    }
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
  <div
    class="m3-modal-backdrop"
    transition:fade={{ duration: 150 }}
    on:click={onClose}
    role="presentation"
  >
    <div
      class="m3-modal-surface"
      transition:scale={{ duration: 200, start: 0.95 }}
      on:click|stopPropagation
      role="dialog"
      aria-modal="true"
      aria-labelledby="offline-maps-modal-title"
      tabindex="-1"
    >
      <header class="m3-modal-header">
        <div class="header-title-group">
          <span class="material-symbols-outlined header-icon">offline_pin</span>
          <h2 id="offline-maps-modal-title" class="header-title">{$t.offlineMaps.title}</h2>
        </div>
        <button class="m3-icon-button" on:click={onClose} aria-label="Close Offline Maps Dialog">
          <span class="material-symbols-outlined">close</span>
        </button>
      </header>

      <div class="m3-modal-body">
        {#if $packState.lastError}
          <div class="error-banner">
            <span class="material-symbols-outlined">error</span>
            <span>{$packState.lastError}</span>
          </div>
        {/if}

        {#if $packState.isDownloading}
          <div class="progress-card">
            <div class="progress-header">
              <span class="progress-label">{$packState.downloadLabel || 'Working...'}</span>
              <span class="progress-pct">{$packState.downloadProgress}%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width: {$packState.downloadProgress}%"></div>
            </div>
          </div>
        {/if}

        <!-- Section 1: Routing Engine Selector -->
        <section class="m3-card">
          <div class="section-header">
            <span class="card-section-title">{$t.offlineMaps.routingEngineTitle}</span>
          </div>
          <div class="mode-pills">
            {#each routingModes as mode}
              <button
                type="button"
                class="mode-pill {$packState.routingMode === mode.id ? 'active' : ''}"
                on:click={() => handleSelectMode(mode.id)}
              >
                {mode.label}
              </button>
            {/each}
          </div>
        </section>

        <!-- Section 2: Offline Road Graphs (OPFS) -->
        <section class="m3-card">
          <div class="section-header">
            <div>
              <span class="card-section-title">{$t.offlineMaps.roadGraphsTitle}</span>
              <p class="section-desc">{$t.offlineMaps.roadGraphsDesc}</p>
            </div>
            <span class="coord-chip">
              {selectedCenter.lat.toFixed(3)}, {selectedCenter.lng.toFixed(3)}
            </span>
          </div>

          <div class="picker-map-wrapper">
            <div class="picker-map" bind:this={pickerMapContainer}></div>
            <div class="picker-hint-pill">{$t.offlineMaps.pickerHint}</div>
          </div>

          <div class="area-readout-bar {isLargeArea ? 'is-warning' : ''}">
            <span class="readout-item">
              <span class="material-symbols-outlined readout-icon">crop_square</span>
              <span>{areaSideKm} × {areaSideKm} km ({areaKm2} km²)</span>
            </span>
            <span class="readout-item">
              <span class="material-symbols-outlined readout-icon">
                {isLargeArea ? 'warning' : 'database'}
              </span>
              <span>{$t.offlineMaps.estSizeLabel}: {estimatedSizeLabel}</span>
            </span>
          </div>

          {#if isLargeArea}
            <p class="large-area-warning">{$t.offlineMaps.largeAreaWarn}</p>
          {/if}

          <div class="slider-row">
            <label for="area-radius-slider" class="slider-label">
              <span>{$t.offlineMaps.areaSizeLabel}</span>
              <span class="slider-value">{selectedRadiusKm} km ({areaSideKm}×{areaSideKm} km)</span>
            </label>
            <input
              id="area-radius-slider"
              type="range"
              min="2"
              max="15"
              step="1"
              bind:value={selectedRadiusKm}
              class="m3-range-slider"
              disabled={$packState.isDownloading}
            />
          </div>

          <label class="tile-checkbox-row">
            <input
              type="checkbox"
              bind:checked={includeMapTiles}
              class="tile-checkbox"
              disabled={$packState.isDownloading}
            />
            <span class="tile-checkbox-text">{$t.offlineMaps.includeMapTilesLabel}</span>
            <span class="tile-estimate-pill">{tileEstimateLabel}</span>
          </label>

          <input
            type="text"
            bind:value={regionName}
            placeholder={defaultRegionLabel}
            aria-label={$t.offlineMaps.regionNameLabel}
            class="m3-input"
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
            <button
              type="button"
              class="m3-btn m3-btn-outlined"
              disabled={$packState.isDownloading || !$packState.opfsSupported}
              on:click={() => graphFileInput?.click()}
            >
              <span class="material-symbols-outlined">upload_file</span>
              <span>{$t.offlineMaps.importGraph}</span>
            </button>
            <input
              bind:this={graphFileInput}
              type="file"
              accept=".geojson,.json"
              class="hidden-input"
              on:change={handleGraphFileSelected}
            />
          </div>

          {#if $packState.graphPacks.length === 0}
            <p class="empty-hint">{$t.offlineMaps.noGraphs}</p>
          {:else}
            <ul class="pack-list">
              {#each $packState.graphPacks as pack (pack.id)}
                <li class="pack-item">
                  <div class="pack-info">
                    <div class="pack-name-row">
                      <span class="pack-name">{pack.name}</span>
                      {#if pack.cachedTilesCount && pack.cachedTilesCount > 0}
                        <span class="tile-badge">
                          {pack.cachedTilesCount} {$t.offlineMaps.tilesUnit}
                        </span>
                      {/if}
                    </div>
                    <span class="pack-meta">
                      {pack.nodeCount.toLocaleString()} {$t.offlineMaps.nodes} ·
                      {pack.edgeCount.toLocaleString()} {$t.offlineMaps.edges} ·
                      {formatBytes(pack.sizeBytes)}
                    </span>
                  </div>
                  <button
                    type="button"
                    class="icon-delete-btn"
                    title={$t.offlineMaps.deletePack}
                    aria-label={$t.offlineMaps.deletePack}
                    on:click={() => offlineMapPackService.deleteRoadGraphPack(pack.id)}
                  >
                    <span class="material-symbols-outlined">delete</span>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        <!-- Section 3: Offline Vector Maps (.pmtiles in OPFS) -->
        <section class="m3-card">
          <div class="section-header">
            <div>
              <span class="card-section-title">{$t.offlineMaps.vectorMapsTitle}</span>
              <p class="section-desc">{$t.offlineMaps.vectorMapsDesc}</p>
            </div>
            <span
              class="opfs-badge {$packState.storagePersisted
                ? 'persisted'
                : $packState.opfsSupported
                  ? 'ready'
                  : 'unsupported'}"
            >
              <span class="material-symbols-outlined badge-icon">
                {$packState.storagePersisted ? 'verified_user' : 'hard_drive'}
              </span>
              <span>
                {$packState.storagePersisted
                  ? $t.offlineMaps.opfsPersisted
                  : $packState.opfsSupported
                    ? $t.offlineMaps.opfsStandard
                    : $t.offlineMaps.opfsUnsupported}
              </span>
            </span>
          </div>

          <div class="action-row">
            <button
              type="button"
              class="m3-btn m3-btn-tonal"
              disabled={$packState.isDownloading || !$packState.opfsSupported}
              on:click={() => pmtilesFileInput?.click()}
            >
              <span class="material-symbols-outlined">map</span>
              <span>{$t.offlineMaps.importPmtiles}</span>
            </button>
            <button
              type="button"
              class="m3-btn m3-btn-outlined"
              disabled={$packState.isDownloading || !$packState.opfsSupported}
              on:click={() => (showUrlForm = !showUrlForm)}
            >
              <span class="material-symbols-outlined">link</span>
              <span>{$t.offlineMaps.downloadUrlToggle}</span>
            </button>
            {#if $packState.activePmtilesId}
              <button
                type="button"
                class="m3-btn m3-btn-outlined"
                on:click={() => offlineMapPackService.setActivePmtiles(null)}
              >
                <span class="material-symbols-outlined">public</span>
                <span>{$t.offlineMaps.useOnlineTiles}</span>
              </button>
            {/if}
            <input
              bind:this={pmtilesFileInput}
              type="file"
              accept=".pmtiles"
              class="hidden-input"
              on:change={handlePmtilesFileSelected}
            />
          </div>

          {#if showUrlForm}
            <form class="url-form" on:submit|preventDefault={handleDownloadPmtilesUrl}>
              <input
                type="url"
                bind:value={pmtilesUrl}
                placeholder={$t.offlineMaps.urlPlaceholder}
                required
                class="m3-input"
              />
              <div class="url-form-row">
                <input
                  type="text"
                  bind:value={pmtilesName}
                  placeholder={$t.offlineMaps.packNamePlaceholder}
                  class="m3-input"
                />
                <button
                  type="submit"
                  class="m3-btn m3-btn-filled"
                  disabled={$packState.isDownloading || !pmtilesUrl.trim()}
                >
                  {$t.offlineMaps.downloadBtn}
                </button>
              </div>
            </form>
          {/if}

          {#if $packState.pmtilesPacks.length === 0}
            <p class="empty-hint">{$t.offlineMaps.noPmtiles}</p>
          {:else}
            <ul class="pack-list">
              {#each $packState.pmtilesPacks as pack (pack.id)}
                {@const isActive = $packState.activePmtilesId === pack.id}
                <li class="pack-item {isActive ? 'pack-active' : ''}">
                  <button
                    type="button"
                    class="pack-select-btn"
                    on:click={() => handleTogglePmtiles(pack.id)}
                  >
                    <span class="material-symbols-outlined radio-icon">
                      {isActive ? 'radio_button_checked' : 'radio_button_unchecked'}
                    </span>
                    <div class="pack-info">
                      <div class="pack-name-row">
                        <span class="pack-name">{pack.name}</span>
                        {#if isActive}
                          <span class="active-badge">{$t.offlineMaps.activeBadge}</span>
                        {/if}
                      </div>
                      <span class="pack-meta">{formatBytes(pack.sizeBytes)}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    class="icon-delete-btn"
                    title={$t.offlineMaps.deletePack}
                    aria-label={$t.offlineMaps.deletePack}
                    on:click={() => offlineMapPackService.deletePmtilesPack(pack.id)}
                  >
                    <span class="material-symbols-outlined">delete</span>
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>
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
    z-index: 1050;
    padding: 16px;
  }

  .m3-modal-surface {
    background: var(--md-sys-color-surface-container, #1e293b);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    border-radius: 24px;
    width: 100%;
    max-width: 520px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow: 0 16px 32px rgba(0, 0, 0, 0.45);
  }

  .m3-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant, #334155);
  }

  .header-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .header-icon {
    font-size: 22px;
    color: var(--md-sys-color-primary, #38bdf8);
  }

  .header-title {
    font-size: 1.12rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface, #f8fafc);
    margin: 0;
  }

  .m3-icon-button {
    width: 36px;
    height: 36px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .m3-icon-button:hover {
    background: var(--md-sys-color-surface-container-highest, rgba(148, 163, 184, 0.16));
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .m3-modal-body {
    padding: 16px 20px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .error-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px;
    background: rgba(239, 68, 68, 0.15);
    border: 1px solid rgba(239, 68, 68, 0.35);
    border-radius: 12px;
    font-size: 0.82rem;
    color: #fca5a5;
  }

  .progress-card {
    padding: 12px 14px;
    border-radius: 14px;
    background: rgba(56, 189, 248, 0.1);
    border: 1px solid rgba(56, 189, 248, 0.3);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .progress-header {
    display: flex;
    justify-content: space-between;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .progress-pct {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    color: var(--md-sys-color-primary, #38bdf8);
  }

  .progress-track {
    height: 6px;
    border-radius: 9999px;
    background: rgba(148, 163, 184, 0.2);
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: var(--md-sys-color-primary, #38bdf8);
    transition: width 0.2s ease;
  }

  .m3-card {
    background: var(--md-sys-color-surface-container-high, #0f172a);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    border-radius: 16px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .section-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .card-section-title {
    font-size: 0.88rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .section-desc {
    margin: 2px 0 0;
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
  }

  .coord-chip {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    font-size: 0.7rem;
    padding: 3px 8px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container, #1e293b);
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    white-space: nowrap;
  }

  .mode-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .mode-pill {
    padding: 7px 12px;
    border-radius: 9999px;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    background: var(--md-sys-color-surface-container, #1e293b);
    color: var(--md-sys-color-on-surface-variant, #cbd5e1);
    transition: all 0.15s ease;
  }

  .mode-pill:hover {
    border-color: var(--md-sys-color-primary, #38bdf8);
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .mode-pill.active {
    background: var(--md-sys-color-primary-container, rgba(56, 189, 248, 0.2));
    border-color: var(--md-sys-color-primary, #38bdf8);
    color: var(--md-sys-color-on-primary-container, #e0f2fe);
  }

  .action-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .m3-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: 9999px;
    font-size: 0.78rem;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
    transition: all 0.15s ease;
  }

  .m3-btn .material-symbols-outlined {
    font-size: 16px;
  }

  .m3-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .m3-btn-tonal {
    background: var(--md-sys-color-primary-container, rgba(56, 189, 248, 0.18));
    color: var(--md-sys-color-on-primary-container, #e0f2fe);
  }

  .m3-btn-tonal:hover:not(:disabled) {
    filter: brightness(1.1);
  }

  .m3-btn-outlined {
    background: transparent;
    border-color: var(--md-sys-color-outline-variant, #475569);
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .m3-btn-outlined:hover:not(:disabled) {
    background: var(--md-sys-color-surface-container, #1e293b);
  }

  .m3-btn-filled {
    background: var(--md-sys-color-primary, #38bdf8);
    color: var(--md-sys-color-on-primary, #0f172a);
  }

  .hidden-input {
    display: none;
  }

  .url-form {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px;
    border-radius: 12px;
    background: var(--md-sys-color-surface-container, #1e293b);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
  }

  .url-form-row {
    display: flex;
    gap: 8px;
  }

  .m3-input {
    flex: 1;
    padding: 8px 10px;
    border-radius: 10px;
    border: 1px solid var(--md-sys-color-outline-variant, #475569);
    background: var(--md-sys-color-surface, #0b1120);
    color: var(--md-sys-color-on-surface, #f8fafc);
    font-size: 0.8rem;
  }

  .opfs-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border-radius: 9999px;
    font-size: 0.7rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .opfs-badge .badge-icon {
    font-size: 14px;
  }

  .opfs-badge.persisted {
    background: rgba(16, 185, 129, 0.16);
    color: #10b981;
    border: 1px solid rgba(16, 185, 129, 0.4);
  }

  .opfs-badge.ready {
    background: rgba(56, 189, 248, 0.14);
    color: #38bdf8;
    border: 1px solid rgba(56, 189, 248, 0.35);
  }

  .opfs-badge.unsupported {
    background: rgba(239, 68, 68, 0.14);
    color: #f87171;
    border: 1px solid rgba(239, 68, 68, 0.35);
  }

  .empty-hint {
    margin: 2px 0 0;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
  }

  .pack-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .pack-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    border-radius: 12px;
    background: var(--md-sys-color-surface-container, #1e293b);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
  }

  .pack-item.pack-active {
    border-color: var(--md-sys-color-primary, #38bdf8);
    background: rgba(56, 189, 248, 0.08);
  }

  .pack-select-btn {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    background: transparent;
    border: none;
    padding: 0;
    text-align: left;
    cursor: pointer;
    color: inherit;
  }

  .radio-icon {
    font-size: 20px;
    color: var(--md-sys-color-primary, #38bdf8);
    flex-shrink: 0;
  }

  .pack-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .pack-name-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .pack-name {
    font-size: 0.84rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface, #f8fafc);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pack-meta {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
  }

  .active-badge {
    font-size: 0.66rem;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: 9999px;
    background: rgba(16, 185, 129, 0.18);
    color: #10b981;
    border: 1px solid rgba(16, 185, 129, 0.4);
  }

  .tile-badge {
    font-size: 0.66rem;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 9999px;
    background: rgba(56, 189, 248, 0.15);
    color: #38bdf8;
    border: 1px solid rgba(56, 189, 248, 0.35);
    white-space: nowrap;
  }

  .tile-checkbox-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--md-sys-color-surface-container, #1e293b);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    cursor: pointer;
    font-size: 0.78rem;
  }

  .tile-checkbox {
    accent-color: #00e5ff;
    width: 15px;
    height: 15px;
    cursor: pointer;
    flex-shrink: 0;
  }

  .tile-checkbox-text {
    flex: 1;
    font-weight: 600;
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .tile-estimate-pill {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    font-size: 0.71rem;
    color: var(--md-sys-color-primary, #38bdf8);
    white-space: nowrap;
  }

  .icon-delete-btn {
    width: 32px;
    height: 32px;
    border-radius: 9999px;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .icon-delete-btn:hover {
    background: rgba(239, 68, 68, 0.16);
    color: #f87171;
  }

  .icon-delete-btn .material-symbols-outlined {
    font-size: 18px;
  }

  .picker-map-wrapper {
    position: relative;
    width: 100%;
    height: 210px;
    border-radius: 12px;
    overflow: hidden;
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    background: var(--md-sys-color-surface, #0b1120);
  }

  .picker-map {
    width: 100%;
    height: 100%;
  }

  .picker-hint-pill {
    position: absolute;
    bottom: 8px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 450;
    pointer-events: none;
    padding: 3px 10px;
    border-radius: 9999px;
    background: rgba(15, 23, 42, 0.78);
    border: 1px solid rgba(148, 163, 184, 0.3);
    color: #e2e8f0;
    font-size: 0.68rem;
    font-weight: 500;
    white-space: nowrap;
  }

  .area-readout-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 7px 11px;
    border-radius: 10px;
    background: rgba(0, 229, 255, 0.08);
    border: 1px solid rgba(0, 229, 255, 0.25);
    color: var(--md-sys-color-on-surface, #f8fafc);
    font-size: 0.75rem;
    font-weight: 600;
  }

  .area-readout-bar.is-warning {
    background: rgba(245, 158, 11, 0.12);
    border-color: rgba(245, 158, 11, 0.42);
    color: #fbbf24;
  }

  .readout-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--md-sys-typescale-font-mono, monospace);
  }

  .readout-icon {
    font-size: 15px;
  }

  .large-area-warning {
    margin: -4px 0 0;
    font-size: 0.72rem;
    color: #fbbf24;
  }

  .slider-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .slider-label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant, #cbd5e1);
  }

  .slider-value {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    color: var(--md-sys-color-primary, #38bdf8);
  }

  .m3-range-slider {
    width: 100%;
    accent-color: #00e5ff;
    cursor: pointer;
  }

  :global(.osm-dark-tiles) {
    filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
  }
</style>
