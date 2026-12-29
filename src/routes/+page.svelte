<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { dev } from '$app/environment';
  import FullRouteMapEmbed from '$lib/components/FullRouteMapEmbed.svelte';
  import DestinationSearch from '$lib/components/DestinationSearch.svelte';
  import HudCanvas from '$lib/components/HudCanvas.svelte';
  import SettingsModal from '$lib/components/SettingsModal.svelte';
  import PwaInstallPrompt from '$lib/components/PwaInstallPrompt.svelte';
  import DemoAndSimulationSection from '$lib/components/DemoAndSimulationSection.svelte';
  import {
    currentRoute,
    hudConfig,
    telemetry,
    telemetryService,
    saveCurrentRoute,
    clearRoute,
    isJourneyActive,
    isRerouting,
    recoveryState,
    startJourney,
    stopJourney,
    exportActiveRouteGpx,
    loadRoute,
    offlineStorageService,
    isLoadingRoute,
    swapRouteOriginDestination,
    reorderRoutePoints,
    removeRouteStop,
    tripStats,
    resetTripStats
  } from '$lib/stores/spatialStore';
  import type { CachedRouteRecord } from '$lib/services/OfflineStorageService';
  import { bleService } from '$lib/services/BleService';
  import { offlineMapPackService } from '$lib/services/OfflineMapPackService';
  import { t } from '$lib/stores/localeStore';

  type TravelMode = 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE';

  const TRAVEL_MODES: Array<{
    mode: TravelMode;
    icon: string;
    labelKey: 'modeMoto' | 'modeCar' | 'modeBike';
  }> = [
    { mode: 'TWO_WHEELER', icon: 'two_wheeler', labelKey: 'modeMoto' },
    { mode: 'DRIVE', icon: 'directions_car', labelKey: 'modeCar' },
    { mode: 'BICYCLE', icon: 'pedal_bike', labelKey: 'modeBike' }
  ];

  let mapEmbed: FullRouteMapEmbed | null = null;
  let isSettingsOpen = false;
  let settingsInitialTab: 'hud' | 'device' | 'maps' = 'hud';
  let isHudCollapsed = false;
  let savedFeedback = false;
  let savedFeedbackTimer: ReturnType<typeof setTimeout> | null = null;

  let savedRoutes: CachedRouteRecord[] = [];
  let isSavedPopoverOpen = false;
  let savedWrapEl: HTMLDivElement | null = null;

  let tripTravelMode: TravelMode = $hudConfig.travelMode ?? 'TWO_WHEELER';
  let lastTrackedRoute: typeof $currentRoute = null;
  let isModeRecalculating = false;
  let isStopsExpanded = false;

  type TripStopItem =
    | { kind: 'start'; label: string }
    | { kind: 'stop'; waypointIndex: number; label: string }
    | { kind: 'end'; label: string };

  const bleMetrics = bleService.metrics;

  $: if ($currentRoute !== lastTrackedRoute) {
    lastTrackedRoute = $currentRoute;
    if ($currentRoute) {
      if (isModeRecalculating) {
        isModeRecalculating = false;
      } else {
        tripTravelMode = $hudConfig.travelMode ?? 'TWO_WHEELER';
      }
    } else {
      isModeRecalculating = false;
      isStopsExpanded = false;
    }
  }

  $: tripStops = ($currentRoute
    ? [
        { kind: 'start', label: $currentRoute.originName || $t.trip.myLocation },
        ...($currentRoute.waypoints || []).map((w, i) => ({
          kind: 'stop' as const,
          waypointIndex: i,
          label: `${$t.trip.stopN} ${i + 1} (${w.lat.toFixed(4)}, ${w.lng.toFixed(4)})`
        })),
        {
          kind: 'end',
          label: $currentRoute.destinationName || $currentRoute.summary || $t.trip.destination
        }
      ]
    : []) as TripStopItem[];

  $: currentRouteId = $currentRoute ? offlineStorageService.generateRouteId($currentRoute) : null;
  $: isCurrentRouteFavorited = Boolean(
    savedFeedback ||
      (currentRouteId && savedRoutes.some((r) => r.id === currentRouteId && r.isFavorite))
  );

  onMount(() => {
    offlineMapPackService.init();
    void bleService.tryAutoReconnect();
    void refreshSavedRoutes();
    if (typeof window !== 'undefined' && navigator.geolocation) {
      telemetryService.startTracking();
    }
  });

  onDestroy(() => {
    if (savedFeedbackTimer) clearTimeout(savedFeedbackTimer);
  });

  async function refreshSavedRoutes() {
    savedRoutes = await offlineStorageService.getAllRoutes();
  }

  function toggleSavedPopover() {
    isSavedPopoverOpen = !isSavedPopoverOpen;
    if (isSavedPopoverOpen) {
      void refreshSavedRoutes();
    }
  }

  function handleWindowPointerDown(e: PointerEvent) {
    if (isSavedPopoverOpen && savedWrapEl && !savedWrapEl.contains(e.target as Node)) {
      isSavedPopoverOpen = false;
    }
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape' && isSavedPopoverOpen) {
      isSavedPopoverOpen = false;
    }
  }

  function handleSelectSavedRoute(r: CachedRouteRecord) {
    currentRoute.set(r);
    isJourneyActive.set(false);
    isSavedPopoverOpen = false;
  }

  async function handleDeleteSavedRoute(id: string, e: MouseEvent) {
    e.stopPropagation();
    await offlineStorageService.deleteRoute(id);
    await refreshSavedRoutes();
  }

  async function handleTripModeChange(mode: TravelMode) {
    if ($isLoadingRoute || !$currentRoute || tripTravelMode === mode) return;
    const prevMode = tripTravelMode;
    tripTravelMode = mode;
    isModeRecalculating = true;
    const ok = await loadRoute(
      $currentRoute.origin,
      $currentRoute.destination,
      $currentRoute.originName,
      $currentRoute.destinationName,
      $telemetry.heading,
      false,
      $currentRoute.waypoints,
      mode
    );
    if (!ok) {
      isModeRecalculating = false;
      tripTravelMode = prevMode;
    }
  }

  function openSettings(tab: 'hud' | 'device' | 'maps') {
    settingsInitialTab = tab;
    isSettingsOpen = true;
  }

  function handleBlePillClick() {
    if ($bleMetrics.status === 'connected' || $bleMetrics.status === 'unsupported') {
      openSettings('device');
      return;
    }
    if ($bleMetrics.status === 'connecting' || $bleMetrics.status === 'reconnecting') {
      return;
    }
    void bleService.connect();
  }

  function toggleGpsTracking() {
    if ($telemetry.isTracking) {
      telemetryService.stopTracking();
    } else {
      telemetryService.startTracking();
    }
  }

  async function handleSaveRoute() {
    const ok = await saveCurrentRoute(true);
    if (ok) {
      await refreshSavedRoutes();
      savedFeedback = true;
      if (savedFeedbackTimer) clearTimeout(savedFeedbackTimer);
      savedFeedbackTimer = setTimeout(() => {
        savedFeedback = false;
      }, 2000);
    }
  }

  function formatDistance(meters: number): string {
    const m = Math.round(Number(meters) || 0);
    return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`;
  }

  function formatDuration(seconds: number, hourUnit: string, minUnit: string): string {
    const mins = Math.max(1, Math.round((Number(seconds) || 0) / 60));
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      const rem = mins % 60;
      return `${hrs}${hourUnit} ${rem}m`;
    }
    return `${mins} ${minUnit}`;
  }

  function getRecoveryBadgeLabel(mode: string, fallback: string): string {
    if (mode === 'to_start_road' || mode === 'to_start_compass') {
      return $t.trip.toStart;
    }
    if (mode === 'gpx_rejoin_road' || mode === 'gpx_rejoin_compass') {
      return $t.trip.rejoinTrail;
    }
    if (mode === 'off_route_compass') {
      return $t.trip.offRoute;
    }
    return fallback;
  }
</script>

<svelte:window on:pointerdown={handleWindowPointerDown} on:keydown={handleWindowKeydown} />

<main class="map-first-page">
  <!-- Full-Bleed Map Hero Viewport -->
  <section class="map-hero-viewport" aria-label={$t.trip.navigationMapAria}>
    <div class="map-hero-layer">
      <FullRouteMapEmbed bind:this={mapEmbed} fullBleed={true} />
    </div>

    <!-- Floating Top Bar -->
    <header class="floating-top-bar">
      <div class="top-bar-left">
        <div class="brand-chip">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" aria-hidden="true">
            <polygon points="12,4.8 18.8,18.4 12,14.8 5.2,18.4" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" />
            <polygon points="12,8.8 15.6,16 12,14 8.4,16" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />
          </svg>
          <span class="brand-name">Arahin</span>
        </div>

        <div class="search-float-wrap">
          <DestinationSearch />
        </div>

        <div class="saved-routes-anchor" bind:this={savedWrapEl}>
          <button
            type="button"
            class="saved-routes-btn"
            class:open={isSavedPopoverOpen}
            on:click={toggleSavedPopover}
            aria-expanded={isSavedPopoverOpen}
            aria-haspopup="true"
            title={$t.trip.savedRoutes}
          >
            <span class="material-symbols-outlined" style="font-size: 18px;">bookmarks</span>
            <span class="saved-btn-label">{$t.trip.savedBtn}</span>
            {#if savedRoutes.length > 0}
              <span class="saved-count-badge">{savedRoutes.length}</span>
            {/if}
          </button>

          {#if isSavedPopoverOpen}
            <div class="saved-popover" role="dialog" aria-label={$t.trip.savedRoutes}>
              <div class="saved-popover-header">
                <span class="saved-popover-title">{$t.trip.savedRoutes}</span>
                {#if savedRoutes.length > 0}
                  <span class="saved-count-badge">{savedRoutes.length}</span>
                {/if}
              </div>

              {#if savedRoutes.length === 0}
                <p class="saved-popover-empty">{$t.trip.noSavedRoutes}</p>
              {:else}
                <div class="saved-popover-list">
                  {#each savedRoutes as r (r.id)}
                    <div class="saved-route-row">
                      <button
                        type="button"
                        class="saved-route-load"
                        on:click={() => handleSelectSavedRoute(r)}
                      >
                        {#if r.isFavorite}
                          <span class="material-symbols-outlined saved-route-star" style="font-size: 16px;">star</span>
                        {/if}
                        <span class="saved-route-info">
                          <span class="saved-route-name">
                            {r.destinationName || r.summary || r.name || $t.app.route}
                          </span>
                          <span class="saved-route-meta">
                            {formatDistance(r.distanceMeters)} · {formatDuration(r.durationSeconds, $t.trip.hourUnit, $t.trip.minUnit)}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        class="saved-route-del"
                        on:click={(e) => handleDeleteSavedRoute(r.id, e)}
                        title={$t.trip.deleteRoute}
                        aria-label={$t.trip.deleteRoute}
                      >
                        <span class="material-symbols-outlined" style="font-size: 16px;">delete</span>
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
        </div>
      </div>
    </header>

    <!-- Compact Bottom-Left Dock: Pre-Journey Summary Card or Active Journey Strip -->
    <div class="bottom-left-dock">
      {#if $currentRoute && !$isJourneyActive}
        <div class="trip-summary-card">
          <div class="trip-card-header">
            <span class="trip-card-title" title={$currentRoute.destinationName || $currentRoute.summary}>
              {$currentRoute.destinationName || $currentRoute.summary || $t.app.route}
            </span>
            <div class="trip-header-actions">
              <button
                type="button"
                class="trip-card-close"
                disabled={$isLoadingRoute}
                on:click={() => swapRouteOriginDestination(tripTravelMode)}
                title={$t.trip.swapEndpoints}
                aria-label={$t.trip.swapEndpoints}
              >
                <span class="material-symbols-outlined" style="font-size: 16px;">swap_vert</span>
              </button>
              <button
                type="button"
                class="trip-card-close"
                on:click={() => mapEmbed?.fitRoute()}
                title={$t.trip.fitRoute}
                aria-label={$t.trip.fitRoute}
              >
                <span class="material-symbols-outlined" style="font-size: 16px;">fit_screen</span>
              </button>
              <button
                type="button"
                class="trip-card-close"
                on:click={() => mapEmbed?.recenterOnVehicle()}
                title={$t.trip.recenter}
                aria-label={$t.trip.recenter}
              >
                <span class="material-symbols-outlined" style="font-size: 16px;">my_location</span>
              </button>
              <button
                type="button"
                class="trip-card-close"
                on:click={clearRoute}
                title={$t.trip.close}
                aria-label={$t.trip.close}
              >
                <span class="material-symbols-outlined" style="font-size: 16px;">close</span>
              </button>
            </div>
          </div>

          <div class="trip-card-meta">
            <span>
              {formatDistance($currentRoute.distanceMeters)} · {formatDuration($currentRoute.durationSeconds, $t.trip.hourUnit, $t.trip.minUnit)}
            </span>
            {#if $currentRoute.source === 'offline'}
              <span class="trip-source-badge">{$t.offline.offlineBadge}</span>
            {/if}
          </div>

          <div class="trip-mode-row" role="group" aria-label={$t.settings.travelMode}>
            {#each TRAVEL_MODES as opt (opt.mode)}
              <button
                type="button"
                class="trip-mode-btn"
                class:active={tripTravelMode === opt.mode}
                disabled={$isLoadingRoute}
                on:click={() => handleTripModeChange(opt.mode)}
              >
                <span class="material-symbols-outlined" style="font-size: 15px;">{opt.icon}</span>
                <span>{$t.trip[opt.labelKey]}</span>
              </button>
            {/each}
          </div>

          <button
            type="button"
            class="trip-stops-toggle"
            class:expanded={isStopsExpanded}
            aria-expanded={isStopsExpanded}
            on:click={() => (isStopsExpanded = !isStopsExpanded)}
          >
            <span class="trip-stops-toggle-left">
              <span class="material-symbols-outlined" style="font-size: 15px;">route</span>
              <span>{$t.trip.routeStopsCount.replace('{count}', String(tripStops.length))}</span>
            </span>
            <span class="material-symbols-outlined trip-stops-chevron" style="font-size: 17px;">
              expand_more
            </span>
          </button>

          {#if isStopsExpanded}
            <div class="trip-stops-list">
              {#each tripStops as stop, idx (`${stop.kind}-${idx}`)}
                <div class="trip-stops-row">
                  <span
                    class="trip-stops-dot"
                    class:start={stop.kind === 'start'}
                    class:stop={stop.kind === 'stop'}
                    class:end={stop.kind === 'end'}
                    aria-hidden="true"
                  ></span>
                  <span class="trip-stops-label" title={stop.label}>{stop.label}</span>
                  <div class="trip-stops-row-actions">
                    <button
                      type="button"
                      class="trip-stops-btn"
                      disabled={idx === 0 || $isLoadingRoute}
                      on:click={() => reorderRoutePoints(idx, idx - 1, tripTravelMode)}
                      title={$t.trip.moveUp}
                      aria-label={$t.trip.moveUp}
                    >
                      <span class="material-symbols-outlined" style="font-size: 14px;">arrow_upward</span>
                    </button>
                    <button
                      type="button"
                      class="trip-stops-btn"
                      disabled={idx === tripStops.length - 1 || $isLoadingRoute}
                      on:click={() => reorderRoutePoints(idx, idx + 1, tripTravelMode)}
                      title={$t.trip.moveDown}
                      aria-label={$t.trip.moveDown}
                    >
                      <span class="material-symbols-outlined" style="font-size: 14px;">arrow_downward</span>
                    </button>
                    {#if stop.kind === 'stop'}
                      <button
                        type="button"
                        class="trip-stops-btn remove"
                        disabled={$isLoadingRoute}
                        on:click={() => removeRouteStop(stop.waypointIndex, tripTravelMode)}
                        title={$t.map.removeStop}
                        aria-label={$t.map.removeStop}
                      >
                        <span class="material-symbols-outlined" style="font-size: 14px;">close</span>
                      </button>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          {/if}

          <div class="trip-action-row">
            <button
              type="button"
              class="trip-action-btn fav-btn"
              class:favorited={isCurrentRouteFavorited}
              on:click={handleSaveRoute}
              title={$t.trip.favoriteRoute}
            >
              <span class="material-symbols-outlined" style="font-size: 16px;">
                {isCurrentRouteFavorited ? 'star' : 'star_border'}
              </span>
              <span>{savedFeedback ? $t.trip.savedBtn : $t.trip.favoriteBtn}</span>
            </button>

            <button
              type="button"
              class="trip-action-btn"
              on:click={() => exportActiveRouteGpx()}
              title={$t.trip.exportGpx}
            >
              <span class="material-symbols-outlined" style="font-size: 16px;">download</span>
              <span>GPX</span>
            </button>

            <button
              type="button"
              class="trip-start-btn"
              on:click={() => startJourney(tripTravelMode)}
            >
              <span class="material-symbols-outlined" style="font-size: 16px;">navigation</span>
              <span>{$t.trip.start}</span>
            </button>
          </div>
        </div>
      {:else if $currentRoute && $isJourneyActive}
        <div class="glass-pill route-strip">
          <div class="route-strip-info">
            <span class="route-dest" title={$currentRoute.destinationName || $currentRoute.summary}>
              {$currentRoute.destinationName || $currentRoute.summary || $t.app.route}
            </span>
            <span class="route-meta">
              {formatDistance($currentRoute.distanceMeters)} · {formatDuration($currentRoute.durationSeconds, $t.trip.hourUnit, $t.trip.minUnit)} · {(($tripStats.totalDistanceMeters || 0) / 1000).toFixed(1)} km
            </span>
          </div>

          {#if $isRerouting}
            <span class="journey-status-badge is-rerouting" role="status" aria-live="polite">
              <span class="material-symbols-outlined journey-status-icon" aria-hidden="true">sync</span>
              <span>{$t.trip.rerouting}</span>
            </span>
          {:else if $recoveryState.mode !== 'none'}
            <span class="journey-status-badge" role="status" aria-live="polite">
              <span class="material-symbols-outlined journey-status-icon" aria-hidden="true">near_me</span>
              <span>{getRecoveryBadgeLabel($recoveryState.mode, $recoveryState.targetLabel)} · {formatDistance($recoveryState.distanceMeters)}</span>
            </span>
          {/if}

          <button
            type="button"
            class="strip-btn clear-btn"
            on:click={resetTripStats}
            title={$t.trip.resetTrip}
            aria-label={$t.trip.resetTrip}
          >
            <span class="material-symbols-outlined" style="font-size: 16px;" aria-hidden="true">restart_alt</span>
          </button>

          <button
            type="button"
            class="strip-btn clear-btn"
            on:click={() => mapEmbed?.fitRoute()}
            title={$t.trip.fitShort}
            aria-label={$t.trip.fitShort}
          >
            <span class="material-symbols-outlined" style="font-size: 16px;">fit_screen</span>
          </button>

          <button
            type="button"
            class="strip-btn stop-btn"
            on:click={() => stopJourney(true)}
            title={$t.trip.stopJourney}
          >
            <span class="material-symbols-outlined" style="font-size: 15px;">stop_circle</span>
            <span>{$t.trip.stop}</span>
          </button>

          <button
            type="button"
            class="strip-btn clear-btn"
            on:click={clearRoute}
            title={$t.trip.close}
            aria-label={$t.trip.close}
          >
            <span class="material-symbols-outlined" style="font-size: 16px;">close</span>
          </button>
        </div>
      {/if}
    </div>

    <!-- Top-Left HUD Preview & Telemetry Stack -->
    <div class="floating-hud-corner top-left-hud-stack" class:collapsed={isHudCollapsed}>
      <!-- 1-Click BLE Pill + Single Settings Gear above HUD Preview -->
      <div class="hud-device-row">
        <button
          type="button"
          class="ble-pill status-{$bleMetrics.status}"
          on:click={handleBlePillClick}
          title={$bleMetrics.status === 'connected'
            ? `${$t.ble.connected}: ${$bleMetrics.device?.name || $t.ble.kilas}`
            : $t.ble.scanConnect}
          aria-label={$t.trip.kilasBleAria}
        >
          {#if $bleMetrics.status === 'connected'}
            <span class="ble-green-dot"></span>
            <span class="ble-pill-label">{$bleMetrics.device?.name || $t.ble.connected}</span>
          {:else if $bleMetrics.status === 'connecting' || $bleMetrics.status === 'reconnecting'}
            <span class="material-symbols-outlined ble-spin">progress_activity</span>
            <span class="ble-pill-label">{$t.trip.connecting}</span>
          {:else}
            <span class="material-symbols-outlined ble-icon">bluetooth</span>
            <span class="ble-pill-label">{$t.ble.connect}</span>
          {/if}
        </button>

        <button
          type="button"
          class="settings-gear-btn"
          on:click={() => openSettings('hud')}
          title={$t.nav.settings}
          aria-label={$t.nav.settings}
        >
          <span class="material-symbols-outlined">settings</span>
        </button>
      </div>

      {#if isHudCollapsed}
        <button
          type="button"
          class="hud-restore-pill"
          on:click={() => (isHudCollapsed = false)}
          title={$t.trip.showHudPreview}
        >
          <span class="material-symbols-outlined" style="font-size: 16px;">navigation</span>
          <span>{$t.nav.hudFocus}</span>
          <span class="material-symbols-outlined" style="font-size: 16px;">keyboard_arrow_down</span>
        </button>
      {:else}
        <div class="hud-glass-card">
          <div class="hud-mini-topbar">
            <div class="hud-quick-toggles">
              <div class="mini-seg">
                <button
                  type="button"
                  class="mini-seg-btn"
                  class:active={$hudConfig.dashboardMode !== 'bike_computer'}
                  on:click={() => hudConfig.update((c) => ({ ...c, dashboardMode: 'hud' }))}
                >
                  {$t.nav.hudFocus}
                </button>
                <button
                  type="button"
                  class="mini-seg-btn"
                  class:active={$hudConfig.dashboardMode === 'bike_computer'}
                  on:click={() => hudConfig.update((c) => ({ ...c, dashboardMode: 'bike_computer' }))}
                >
                  {$t.trip.modeDash}
                </button>
              </div>

              <div class="mini-seg">
                <button
                  type="button"
                  class="mini-seg-btn"
                  class:active={$hudConfig.navigationMode !== 'compass'}
                  on:click={() => hudConfig.update((c) => ({ ...c, navigationMode: 'route', dashboardMode: 'hud' }))}
                >
                  {$t.trip.modeRoute}
                </button>
                <button
                  type="button"
                  class="mini-seg-btn"
                  class:active={$hudConfig.navigationMode === 'compass'}
                  on:click={() => hudConfig.update((c) => ({ ...c, navigationMode: 'compass', dashboardMode: 'hud' }))}
                >
                  {$t.trip.modeCompass}
                </button>
              </div>
            </div>

            <div class="hud-mini-actions">
              <button
                type="button"
                class="mini-icon-btn"
                on:click={() => (isHudCollapsed = true)}
                title={$t.trip.collapseHudPreview}
                aria-label={$t.trip.collapseHudPreview}
              >
                <span class="material-symbols-outlined" style="font-size: 16px;">keyboard_arrow_up</span>
              </button>
            </div>
          </div>

          <HudCanvas compact={true} maxSize={220} />
        </div>
      {/if}

      <div class="glass-pill telemetry-pill">
        <div class="tele-metric">
          <span class="tele-val">{$telemetry.speed !== null ? Math.round($telemetry.speed) : '--'}</span>
          <span class="tele-unit">km/h</span>
        </div>
        <span class="dock-sep"></span>
        <div class="tele-metric">
          <span class="tele-val">{String(Math.round($telemetry.heading || 0)).padStart(3, '0')}°</span>
        </div>
        <span class="dock-sep"></span>
        <button
          type="button"
          class="gps-lock-btn"
          class:tracking={$telemetry.isTracking}
          class:locked={Boolean($telemetry.currentLocation)}
          on:click={toggleGpsTracking}
          title={$telemetry.isTracking ? $t.telemetry.gpsActive : $t.trip.startGpsTracking}
        >
          <span class="material-symbols-outlined" style="font-size: 16px;">
            {$telemetry.currentLocation ? 'my_location' : 'location_searching'}
          </span>
          <span>
            {#if $telemetry.isSimulating}
              {$t.trip.simLabel}
            {:else if $telemetry.isTracking}
              {$telemetry.currentLocation ? $t.trip.gpsLabel : $t.trip.gpsLocking}
            {:else}
              {$t.trip.startGps}
            {/if}
          </span>
        </button>
      </div>
    </div>

    {#if dev}
      <button
        type="button"
        class="dev-lab-pill"
        on:click={() => document.getElementById('dev-lab')?.scrollIntoView({ behavior: 'smooth' })}
        title={$t.trip.scrollToLab}
      >
        <span class="material-symbols-outlined" style="font-size: 16px;">science</span>
        <span>Lab Uji</span>
        <span class="material-symbols-outlined" style="font-size: 16px;">keyboard_arrow_down</span>
      </button>
    {/if}
  </section>

  <!-- Dev-Only Simulation & Lab Uji Section below the 100vh viewport -->
  {#if dev}
    <section id="dev-lab" class="dev-lab-section" aria-label="Developer simulation lab">
      <div class="dev-lab-inner">
        <DemoAndSimulationSection />
      </div>
    </section>
  {/if}

  <SettingsModal
    isOpen={isSettingsOpen}
    initialTab={settingsInitialTab}
    onClose={() => (isSettingsOpen = false)}
  />

  <PwaInstallPrompt />
</main>

<style>
  .map-first-page {
    min-height: 100vh;
    background: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
  }

  .map-hero-viewport {
    position: relative;
    width: 100%;
    height: 100vh;
    overflow: hidden;
  }

  .map-hero-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  /* Floating Top Bar (above HUD preview so autocomplete dropdown never clips underneath) */
  .floating-top-bar {
    position: absolute;
    top: 14px;
    left: 14px;
    right: 14px;
    z-index: 700;
    display: flex;
    align-items: flex-start;
    justify-content: flex-start;
    gap: 10px;
    pointer-events: none;
  }

  .top-bar-left {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    flex: 0 1 820px;
    min-width: 0;
  }

  .brand-chip {
    pointer-events: auto;
    height: 48px;
    padding: 0 14px;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: rgba(19, 19, 20, 0.82);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 0.9rem;
    font-weight: 700;
    white-space: nowrap;
    box-shadow: var(--md-elevation-2);
    flex-shrink: 0;
  }

  .search-float-wrap {
    pointer-events: auto;
    flex: 1;
    max-width: 720px;
    min-width: 260px;
  }

  .saved-routes-anchor {
    position: relative;
    pointer-events: auto;
    flex-shrink: 0;
  }

  .saved-routes-btn {
    height: 48px;
    padding: 0 14px;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: rgba(19, 19, 20, 0.82);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: var(--md-elevation-2);
    transition: border-color 0.15s ease, background 0.15s ease;
  }

  .saved-routes-btn:hover,
  .saved-routes-btn.open {
    border-color: var(--md-sys-color-primary);
  }

  .saved-count-badge {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(56, 189, 248, 0.22);
    color: #7dd3fc;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.68rem;
    font-weight: 700;
  }

  .saved-popover {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    width: 340px;
    max-width: calc(100vw - 28px);
    max-height: 360px;
    overflow-y: auto;
    z-index: 750;
    padding: 10px;
    border-radius: 18px;
    background: rgba(15, 17, 23, 0.92);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    box-shadow: var(--md-elevation-3);
    box-sizing: border-box;
  }

  .saved-popover-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px 4px 8px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    margin-bottom: 6px;
  }

  .saved-popover-title {
    font-size: 0.78rem;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: #cbd5e1;
  }

  .saved-popover-empty {
    margin: 0;
    padding: 18px 8px;
    text-align: center;
    font-size: 0.8rem;
    color: #94a3b8;
  }

  .saved-popover-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .saved-route-row {
    display: flex;
    align-items: center;
    gap: 6px;
    border-radius: 12px;
    padding: 4px;
    transition: background 0.12s ease;
  }

  .saved-route-row:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .saved-route-load {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 6px;
    border: none;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .saved-route-star {
    color: #fbbf24;
    flex-shrink: 0;
  }

  .saved-route-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .saved-route-name {
    font-size: 0.82rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .saved-route-meta {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.7rem;
    color: #94a3b8;
  }

  .saved-route-del {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: #94a3b8;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .saved-route-del:hover {
    background: rgba(239, 68, 68, 0.2);
    color: #fca5a5;
  }

  .hud-device-row {
    pointer-events: auto;
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .ble-pill {
    flex: 1;
    min-width: 0;
    height: 40px;
    padding: 0 14px;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    background: rgba(19, 19, 20, 0.82);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    box-shadow: var(--md-elevation-2);
    transition: transform 0.12s ease, border-color 0.2s ease, background 0.2s ease;
  }

  .ble-pill-label {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .ble-pill:hover {
    border-color: var(--md-sys-color-primary);
  }

  .ble-pill.status-connected {
    border-color: rgba(16, 185, 129, 0.55);
    background: rgba(12, 34, 27, 0.86);
    color: #a7f3d0;
  }

  .ble-pill.status-connecting,
  .ble-pill.status-reconnecting {
    border-color: rgba(245, 158, 11, 0.55);
    color: #fde68a;
  }

  .ble-green-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #10b981;
    box-shadow: 0 0 8px #10b981;
    flex-shrink: 0;
  }

  .ble-icon {
    font-size: 18px;
  }

  .ble-spin {
    font-size: 18px;
    animation: spin-ble 1s linear infinite;
  }

  @keyframes spin-ble {
    to {
      transform: rotate(360deg);
    }
  }

  .settings-gear-btn {
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(19, 19, 20, 0.82);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    cursor: pointer;
    box-shadow: var(--md-elevation-2);
    transition: border-color 0.15s ease, transform 0.12s ease;
  }

  .settings-gear-btn:hover {
    border-color: var(--md-sys-color-primary);
  }

  /* Bottom-Center Dock (Trip Summary Card / Active Journey Strip) */
  .bottom-left-dock {
    position: absolute;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 500;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    max-width: calc(100vw - 28px);
    pointer-events: none;
  }

  .glass-pill {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 16px;
    background: rgba(19, 19, 20, 0.84);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    box-shadow: var(--md-elevation-2);
  }

  .telemetry-pill {
    width: 100%;
    justify-content: space-between;
    box-sizing: border-box;
    gap: 6px;
    padding: 8px 10px;
  }

  .tele-metric {
    display: inline-flex;
    align-items: baseline;
    gap: 3px;
    white-space: nowrap;
  }

  .tele-val {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.92rem;
    font-weight: 700;
  }

  .tele-unit {
    font-size: 0.7rem;
    color: #94a3b8;
    font-weight: 600;
  }

  .dock-sep {
    width: 1px;
    height: 16px;
    background: rgba(255, 255, 255, 0.16);
  }

  .gps-lock-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.08);
    color: #e2e8f0;
    font-size: 0.74rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .gps-lock-btn.tracking.locked {
    background: rgba(16, 185, 129, 0.18);
    border-color: rgba(16, 185, 129, 0.48);
    color: #6ee7b7;
  }

  .trip-summary-card {
    pointer-events: auto;
    width: min(340px, calc(100vw - 28px));
    max-width: 340px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 20px;
    background: rgba(19, 19, 20, 0.88);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #f8fafc;
    box-shadow: var(--md-elevation-3);
  }

  .trip-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .trip-header-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .trip-card-title {
    font-size: 0.92rem;
    font-weight: 700;
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .trip-card-close {
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 50%;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.06);
    color: #cbd5e1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .trip-card-close:hover:not(:disabled) {
    background: rgba(239, 68, 68, 0.22);
    border-color: rgba(239, 68, 68, 0.55);
    color: #fecaca;
  }

  .trip-card-close:disabled {
    opacity: 0.45;
    cursor: wait;
  }

  .trip-card-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.76rem;
    color: #94a3b8;
  }

  .trip-source-badge {
    padding: 2px 7px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.12);
    color: #cbd5e1;
    font-size: 0.64rem;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  .trip-mode-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }

  .trip-mode-btn {
    height: 32px;
    padding: 0 8px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.06);
    color: #cbd5e1;
    font-size: 0.74rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  .trip-mode-btn.active {
    background: rgba(56, 189, 248, 0.2);
    border-color: rgba(56, 189, 248, 0.55);
    color: #e0f2fe;
  }

  .trip-mode-btn:disabled {
    opacity: 0.55;
    cursor: wait;
  }

  .trip-stops-toggle {
    width: 100%;
    height: 30px;
    padding: 0 10px;
    border-radius: 10px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.05);
    color: #cbd5e1;
    font-size: 0.74rem;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .trip-stops-toggle:hover {
    background: rgba(255, 255, 255, 0.09);
    border-color: rgba(255, 255, 255, 0.2);
  }

  .trip-stops-toggle-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .trip-stops-chevron {
    transition: transform 0.18s ease;
    flex-shrink: 0;
  }

  .trip-stops-toggle.expanded .trip-stops-chevron {
    transform: rotate(180deg);
  }

  .trip-stops-list {
    max-height: 150px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.1);
  }

  .trip-stops-row {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 4px 6px;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.04);
    min-width: 0;
  }

  .trip-stops-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .trip-stops-dot.start {
    background: #10b981;
    box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.25);
  }

  .trip-stops-dot.stop {
    background: #f59e0b;
    box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.25);
  }

  .trip-stops-dot.end {
    background: #ef4444;
    box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.25);
  }

  .trip-stops-label {
    flex: 1;
    min-width: 0;
    font-size: 0.73rem;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .trip-stops-row-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .trip-stops-btn {
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.06);
    color: #cbd5e1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .trip-stops-btn:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.14);
    color: #ffffff;
  }

  .trip-stops-btn.remove:hover:not(:disabled) {
    background: rgba(239, 68, 68, 0.24);
    border-color: rgba(239, 68, 68, 0.55);
    color: #fecaca;
  }

  .trip-stops-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .trip-action-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .trip-action-btn {
    height: 34px;
    padding: 0 10px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.08);
    color: #f8fafc;
    font-size: 0.75rem;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }

  .trip-action-btn.fav-btn.favorited {
    background: rgba(251, 191, 36, 0.18);
    border-color: rgba(251, 191, 36, 0.5);
    color: #fde68a;
  }

  .trip-start-btn {
    margin-left: auto;
    height: 34px;
    padding: 0 14px;
    border-radius: 9999px;
    border: none;
    background: #10b981;
    color: #052e16;
    font-size: 0.78rem;
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    box-shadow: 0 2px 10px rgba(16, 185, 129, 0.35);
  }

  .trip-start-btn:hover {
    background: #34d399;
  }

  .route-strip {
    max-width: 100%;
    flex-wrap: nowrap;
  }

  .route-strip-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    max-width: 240px;
  }

  .route-dest {
    font-size: 0.82rem;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .route-meta {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.72rem;
    color: #94a3b8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .journey-status-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border-radius: 9999px;
    background: rgba(245, 158, 11, 0.18);
    border: 1px solid rgba(245, 158, 11, 0.45);
    color: #fcd34d;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.03em;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .journey-status-badge.is-rerouting {
    @media (prefers-reduced-motion: no-preference) {
      animation: journey-status-pulse 1.4s ease-in-out infinite;
    }
  }

  .journey-status-icon {
    font-size: 13px;
    line-height: 1;
  }

  .journey-status-badge.is-rerouting .journey-status-icon {
    @media (prefers-reduced-motion: no-preference) {
      animation: spin-ble 1.2s linear infinite;
    }
  }

  @keyframes journey-status-pulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.65;
    }
  }

  .strip-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 9px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(255, 255, 255, 0.08);
    color: #f8fafc;
    font-size: 0.74rem;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
  }

  .strip-btn.stop-btn {
    background: rgba(239, 68, 68, 0.18);
    border-color: rgba(239, 68, 68, 0.45);
    color: #fecaca;
  }

  .strip-btn.stop-btn:hover {
    background: rgba(239, 68, 68, 0.3);
  }

  .strip-btn.clear-btn {
    width: 28px;
    padding: 0;
    justify-content: center;
  }

  .strip-btn.clear-btn:hover {
    background: rgba(239, 68, 68, 0.22);
    border-color: rgba(239, 68, 68, 0.55);
  }

  /* Top-Left HUD Preview & Telemetry Stack */
  .floating-hud-corner {
    position: absolute;
    top: 78px;
    left: 14px;
    right: auto;
    bottom: auto;
    z-index: 500;
    pointer-events: none;
  }

  .top-left-hud-stack {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    width: 268px;
  }

  .top-left-hud-stack.collapsed {
    width: auto;
    align-items: flex-start;
  }

  .hud-glass-card {
    pointer-events: auto;
    width: 100%;
    box-sizing: border-box;
    background: rgba(15, 17, 23, 0.84);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 20px;
    padding: 10px;
    box-shadow: var(--md-elevation-3);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    overflow: hidden;
  }

  .hud-mini-topbar {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
  }

  .hud-quick-toggles {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }

  .mini-seg {
    display: inline-flex;
    padding: 2px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.1);
    flex-shrink: 0;
  }

  .mini-seg-btn {
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 0.66rem;
    font-weight: 700;
    padding: 3px 6px;
    border-radius: 9999px;
    cursor: pointer;
    white-space: nowrap;
  }

  .mini-seg-btn.active {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .hud-mini-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .mini-icon-btn {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: #cbd5e1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .mini-icon-btn:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #ffffff;
  }

  .hud-restore-pill,
  .dev-lab-pill {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 36px;
    padding: 0 14px;
    border-radius: 9999px;
    background: rgba(15, 17, 23, 0.86);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #f8fafc;
    font-size: 0.78rem;
    font-weight: 700;
    cursor: pointer;
    box-shadow: var(--md-elevation-2);
    white-space: nowrap;
  }

  .dev-lab-pill {
    position: absolute;
    bottom: 16px;
    right: 16px;
    z-index: 500;
    transition: border-color 0.15s ease;
  }

  .dev-lab-pill:hover {
    border-color: var(--md-sys-color-primary);
  }

  /* Light theme surface adaptation for floating pills */
  :global(:root[data-theme="light"]) .brand-chip,
  :global(:root[data-theme="light"]) .saved-routes-btn,
  :global(:root[data-theme="light"]) .saved-popover,
  :global(:root[data-theme="light"]) .trip-summary-card,
  :global(:root[data-theme="light"]) .ble-pill,
  :global(:root[data-theme="light"]) .settings-gear-btn,
  :global(:root[data-theme="light"]) .glass-pill,
  :global(:root[data-theme="light"]) .dev-lab-pill {
    background: rgba(255, 255, 255, 0.92);
    color: #1f1f1f;
    border-color: rgba(0, 0, 0, 0.12);
  }

  :global(:root[data-theme="light"]) .ble-pill.status-connected {
    background: rgba(209, 250, 229, 0.92);
    color: #065f46;
    border-color: rgba(16, 185, 129, 0.5);
  }

  :global(:root[data-theme="light"]) .dock-sep {
    background: rgba(0, 0, 0, 0.14);
  }

  :global(:root[data-theme="light"]) .gps-lock-btn,
  :global(:root[data-theme="light"]) .strip-btn,
  :global(:root[data-theme="light"]) .trip-card-close,
  :global(:root[data-theme="light"]) .trip-mode-btn,
  :global(:root[data-theme="light"]) .trip-stops-toggle,
  :global(:root[data-theme="light"]) .trip-stops-btn,
  :global(:root[data-theme="light"]) .trip-action-btn,
  :global(:root[data-theme="light"]) .trip-source-badge {
    background: rgba(0, 0, 0, 0.06);
    border-color: rgba(0, 0, 0, 0.12);
    color: #1f1f1f;
  }

  :global(:root[data-theme="light"]) .trip-stops-toggle:hover,
  :global(:root[data-theme="light"]) .trip-stops-btn:hover:not(:disabled) {
    background: rgba(0, 0, 0, 0.1);
    color: #111827;
  }

  :global(:root[data-theme="light"]) .trip-stops-btn.remove:hover:not(:disabled) {
    background: rgba(220, 38, 38, 0.14);
    border-color: rgba(220, 38, 38, 0.4);
    color: #b91c1c;
  }

  :global(:root[data-theme="light"]) .trip-stops-list {
    background: rgba(0, 0, 0, 0.03);
    border-color: rgba(0, 0, 0, 0.1);
  }

  :global(:root[data-theme="light"]) .trip-stops-row {
    background: rgba(255, 255, 255, 0.72);
  }

  :global(:root[data-theme="light"]) .trip-mode-btn.active {
    background: rgba(2, 132, 199, 0.14);
    border-color: rgba(2, 132, 199, 0.45);
    color: #0369a1;
  }

  :global(:root[data-theme="light"]) .trip-action-btn.fav-btn.favorited {
    background: rgba(245, 158, 11, 0.16);
    border-color: rgba(217, 119, 6, 0.45);
    color: #b45309;
  }

  :global(:root[data-theme="light"]) .trip-start-btn {
    background: #059669;
    color: #ffffff;
  }

  :global(:root[data-theme="light"]) .strip-btn.stop-btn {
    background: rgba(220, 38, 38, 0.12);
    border-color: rgba(220, 38, 38, 0.35);
    color: #b91c1c;
  }

  :global(:root[data-theme="light"]) .journey-status-badge {
    background: rgba(245, 158, 11, 0.16);
    border-color: rgba(217, 119, 6, 0.45);
    color: #92400e;
  }

  :global(:root[data-theme="light"]) .saved-count-badge {
    background: rgba(2, 132, 199, 0.14);
    color: #0369a1;
  }

  :global(:root[data-theme="light"]) .saved-popover-header {
    border-bottom-color: rgba(0, 0, 0, 0.08);
  }

  :global(:root[data-theme="light"]) .saved-popover-title,
  :global(:root[data-theme="light"]) .saved-route-del {
    color: #5f6368;
  }

  :global(:root[data-theme="light"]) .saved-route-row:hover {
    background: rgba(0, 0, 0, 0.05);
  }

  :global(:root[data-theme="light"]) .saved-route-del:hover {
    background: rgba(220, 38, 38, 0.12);
    color: #b91c1c;
  }

  :global(:root[data-theme="light"]) .tele-unit,
  :global(:root[data-theme="light"]) .route-meta,
  :global(:root[data-theme="light"]) .trip-card-meta,
  :global(:root[data-theme="light"]) .saved-route-meta,
  :global(:root[data-theme="light"]) .saved-popover-empty {
    color: #5f6368;
  }

  /* Dev Lab Section below 100vh */
  .dev-lab-section {
    background: var(--md-sys-color-surface);
    border-top: 1px solid var(--md-sys-color-outline-variant);
    padding: 24px 20px 48px;
  }

  .dev-lab-inner {
    max-width: 1200px;
    margin: 0 auto;
  }

  @media (max-width: 760px) {
    .brand-chip .brand-name,
    .saved-routes-btn .saved-btn-label,
    .ble-pill .ble-pill-label {
      display: none;
    }
    .search-float-wrap {
      min-width: 0;
    }
    .bottom-left-dock {
      max-width: calc(100vw - 32px);
      bottom: 64px;
    }
  }
</style>
