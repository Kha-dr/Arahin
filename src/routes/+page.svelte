<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { dev } from '$app/environment';
  import FullRouteMapEmbed from '$lib/components/FullRouteMapEmbed.svelte';
  import DestinationSearch from '$lib/components/DestinationSearch.svelte';
  import HudCanvas from '$lib/components/HudCanvas.svelte';
  import SettingsModal from '$lib/components/SettingsModal.svelte';
  import SavedTripsPopover from '$lib/components/SavedTripsPopover.svelte';
  import PwaInstallPrompt from '$lib/components/PwaInstallPrompt.svelte';
  import DemoAndSimulationSection from '$lib/components/DemoAndSimulationSection.svelte';
  import {
    currentRoute,
    hudConfig,
    telemetry,
    telemetryService,
    activeFavoritePlan,
    saveFavoriteRoutePlan,
    clearRoute,
    isJourneyActive,
    isRerouting,
    offRouteManualState,
    triggerManualReroute,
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
  let settingsInitialTab: 'hud' | 'device' | 'maps' | 'app' = 'hud';
  let isHudCollapsed = false;
  let isLabSidebarOpen = false;
  let savedFeedback = false;
  let savedFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  let isSaveFavoriteModalOpen = false;
  let favoriteNameInput = '';
  let isSavingFavorite = false;
  let favoriteNameInputEl: HTMLInputElement | null = null;
  let dismissedOtaVersion: string | null = null;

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
  const otaState = bleService.otaState;
  const cachedRoutes = offlineStorageService.cachedRoutes;

  $: if ($bleMetrics.status !== 'connected') {
    dismissedOtaVersion = null;
  }

  $: showOtaUpdateBanner =
    $bleMetrics.status === 'connected' &&
    $otaState.updateAvailable &&
    Boolean($otaState.latestVersion) &&
    dismissedOtaVersion !== $otaState.latestVersion &&
    !isSettingsOpen;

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
      isSaveFavoriteModalOpen = false;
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

  $: closeLabLabel = ($t.trip as Record<string, string>).closeLab || 'Close Lab Uji';

  $: currentRouteId = $currentRoute ? offlineStorageService.generateRouteId($currentRoute) : null;
  $: isCurrentRouteFavorited = Boolean(
    savedFeedback ||
      $activeFavoritePlan ||
      (currentRouteId && $cachedRoutes.some((r) => r.id === currentRouteId && r.isFavorite))
  );

  onMount(() => {
    offlineMapPackService.init();
    void bleService.tryAutoReconnect();
    if (typeof window !== 'undefined' && navigator.geolocation) {
      telemetryService.startTracking();
    }
  });

  onDestroy(() => {
    if (savedFeedbackTimer) clearTimeout(savedFeedbackTimer);
  });

  function toggleSavedPopover() {
    isSavedPopoverOpen = !isSavedPopoverOpen;
  }

  function handleWindowPointerDown(e: PointerEvent) {
    if (isSavedPopoverOpen && savedWrapEl && !savedWrapEl.contains(e.target as Node)) {
      isSavedPopoverOpen = false;
    }
  }

  function handleWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    if (isSaveFavoriteModalOpen) {
      if (!isSavingFavorite) isSaveFavoriteModalOpen = false;
      return;
    }
    if (isSavedPopoverOpen) {
      isSavedPopoverOpen = false;
      return;
    }
    if (isLabSidebarOpen && !isSettingsOpen) {
      isLabSidebarOpen = false;
    }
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

  function openSettings(tab: 'hud' | 'device' | 'maps' | 'app') {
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
    if (!$currentRoute) return;
    favoriteNameInput =
      $activeFavoritePlan?.name || $currentRoute.destinationName || $currentRoute.summary || '';
    isSaveFavoriteModalOpen = true;
    await tick();
    favoriteNameInputEl?.focus();
    favoriteNameInputEl?.select();
  }

  async function submitFavoritePlan(mode: 'create' | 'update') {
    if (!$currentRoute || isSavingFavorite) return;
    isSavingFavorite = true;
    try {
      const ok = await saveFavoriteRoutePlan(favoriteNameInput, mode);
      if (ok) {
        isSaveFavoriteModalOpen = false;
        savedFeedback = true;
        if (savedFeedbackTimer) clearTimeout(savedFeedbackTimer);
        savedFeedbackTimer = setTimeout(() => {
          savedFeedback = false;
        }, 2000);
      }
    } finally {
      isSavingFavorite = false;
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
  <section
    class="map-hero-viewport"
    class:lab-open={dev && isLabSidebarOpen}
    aria-label={$t.trip.navigationMapAria}
  >
    <div class="map-hero-layer">
      <FullRouteMapEmbed bind:this={mapEmbed} fullBleed={true} paused={isSettingsOpen} />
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
            aria-label={$t.trip.savedRoutes}
            title={$t.trip.savedRoutes}
          >
            <span class="material-symbols-outlined" style="font-size: 20px;">bookmarks</span>
            {#if $cachedRoutes.length > 0}
              <span class="saved-count-badge">{$cachedRoutes.length}</span>
            {/if}
          </button>

          {#if isSavedPopoverOpen}
            <SavedTripsPopover
              onClose={() => (isSavedPopoverOpen = false)}
              onOpenBleSettings={() => openSettings('device')}
            />
          {/if}
        </div>
      </div>
    </header>

    <!-- Compact Bottom-Left Dock: Pre-Journey Summary Card or Active Journey Strip -->
    <div class="bottom-left-dock">
      {#if $currentRoute && !$isJourneyActive}
        <div class="trip-summary-card">
          <div class="trip-card-header">
            <span
              class="trip-card-title"
              title={$activeFavoritePlan?.name || $currentRoute.destinationName || $currentRoute.summary}
            >
              {#if $activeFavoritePlan}
                <span class="material-symbols-outlined trip-fav-star" aria-hidden="true">star</span>
              {/if}
              <span class="trip-card-title-text">
                {$activeFavoritePlan?.name || $currentRoute.destinationName || $currentRoute.summary || $t.app.route}
              </span>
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
              <span>
                {savedFeedback
                  ? $t.trip.savedBtn
                  : $activeFavoritePlan
                    ? $t.trip.updateBtn
                    : $t.trip.favoriteBtn}
              </span>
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
          {:else if $offRouteManualState.active}
            <button
              type="button"
              class="journey-status-badge manual-reroute-pill"
              on:click={triggerManualReroute}
              aria-label="{$t.settings.manualRerouteBtn} · {formatDistance($offRouteManualState.distMeters)}"
            >
              <span class="material-symbols-outlined journey-status-icon" aria-hidden="true">alt_route</span>
              <span>{$t.settings.manualRerouteBtn} · {formatDistance($offRouteManualState.distMeters)}</span>
            </button>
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
          {#if $otaState.updateAvailable}
            <span class="settings-update-dot" aria-hidden="true"></span>
          {/if}
        </button>
      </div>

      {#if showOtaUpdateBanner}
        <div class="ota-update-banner" role="status">
          <span class="material-symbols-outlined ota-banner-icon">system_update</span>
          <span class="ota-banner-text">
            {$t.ble.ota.bannerAvailable} (v{$otaState.latestVersion})
          </span>
          <button
            type="button"
            class="ota-banner-action"
            on:click={() => openSettings('device')}
          >
            {$t.ble.ota.updateNow}
          </button>
          <button
            type="button"
            class="ota-banner-dismiss"
            on:click={() => (dismissedOtaVersion = $otaState.latestVersion)}
            aria-label={$t.ble.ota.dismissBanner}
            title={$t.ble.ota.dismissBanner}
          >
            ×
          </button>
        </div>
      {/if}

      {#if isHudCollapsed}
        <button
          type="button"
          class="hud-restore-pill"
          in:slide={{ duration: 200, easing: cubicOut }}
          out:slide={{ duration: 160, easing: cubicOut }}
          on:click={() => (isHudCollapsed = false)}
          title={$t.trip.showHudPreview}
        >
          <span class="material-symbols-outlined" style="font-size: 16px;">navigation</span>
          <span>{$t.nav.hudFocus}</span>
          <span class="material-symbols-outlined" style="font-size: 16px;">keyboard_arrow_down</span>
        </button>
      {:else}
        <div
          class="hud-glass-card"
          in:slide={{ duration: 220, easing: cubicOut }}
          out:slide={{ duration: 180, easing: cubicOut }}
        >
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

          <HudCanvas compact={true} maxSize={220} paused={isSettingsOpen} />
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
        class:active={isLabSidebarOpen}
        aria-expanded={isLabSidebarOpen}
        on:click={() => (isLabSidebarOpen = !isLabSidebarOpen)}
        title="Lab Uji"
      >
        <span class="material-symbols-outlined" style="font-size: 16px;">science</span>
        <span>Lab Uji</span>
        <span class="material-symbols-outlined" style="font-size: 16px;">
          {isLabSidebarOpen ? 'chevron_right' : 'chevron_left'}
        </span>
      </button>
    {/if}
  </section>

  <!-- Dev-Only Collapsible Right-Side Lab Uji Drawer (mounted only when open) -->
  {#if dev && isLabSidebarOpen}
    <aside class="dev-lab-sidebar" aria-label="Developer simulation lab">
      <div class="dev-lab-sidebar-header">
        <div class="dev-lab-sidebar-title">
          <span class="material-symbols-outlined" style="font-size: 18px;">science</span>
          <span>Lab Uji</span>
        </div>
        <button
          type="button"
          class="dev-lab-close-btn"
          on:click={() => (isLabSidebarOpen = false)}
          aria-label={closeLabLabel}
          title={closeLabLabel}
        >
          <span class="material-symbols-outlined" style="font-size: 18px;">close</span>
        </button>
      </div>
      <div class="dev-lab-sidebar-body">
        <DemoAndSimulationSection />
      </div>
    </aside>
  {/if}

  {#if isSettingsOpen}
    <SettingsModal
      isOpen={isSettingsOpen}
      initialTab={settingsInitialTab}
      onClose={() => (isSettingsOpen = false)}
    />
  {/if}

  {#if isSaveFavoriteModalOpen && $currentRoute}
    <!-- svelte-ignore a11y-click-events-have-key-events -->
    <!-- svelte-ignore a11y-no-static-element-interactions -->
    <div
      class="fav-modal-scrim"
      on:click|self={() => {
        if (!isSavingFavorite) isSaveFavoriteModalOpen = false;
      }}
    >
      <div
        class="fav-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-favorite-modal-title"
      >
        <div class="fav-modal-header">
          <div class="fav-modal-heading">
            <span class="material-symbols-outlined fav-modal-star" aria-hidden="true">star</span>
            <h2 id="save-favorite-modal-title" class="fav-modal-title">
              {$activeFavoritePlan ? $t.trip.editFavoriteTitle : $t.trip.saveFavoriteTitle}
            </h2>
          </div>
          <button
            type="button"
            class="fav-modal-close"
            disabled={isSavingFavorite}
            on:click={() => (isSaveFavoriteModalOpen = false)}
            aria-label={$t.trip.cancelBtn}
            title={$t.trip.cancelBtn}
          >
            <span class="material-symbols-outlined" style="font-size: 18px;">close</span>
          </button>
        </div>

        {#if $activeFavoritePlan}
          <p class="fav-modal-hint">{$t.trip.editingFavoriteHint}</p>
        {/if}

        <form
          class="fav-modal-form"
          on:submit|preventDefault={() => submitFavoritePlan($activeFavoritePlan ? 'update' : 'create')}
        >
          <label class="fav-modal-label" for="favorite-name-input">
            {$t.trip.favoriteNameLabel}
          </label>
          <input
            id="favorite-name-input"
            bind:this={favoriteNameInputEl}
            bind:value={favoriteNameInput}
            class="fav-modal-input"
            placeholder={$t.trip.favoriteNamePlaceholder}
            maxlength="80"
            disabled={isSavingFavorite}
          />

          <div class="fav-modal-meta-pill">
            <span class="material-symbols-outlined" style="font-size: 14px;" aria-hidden="true">route</span>
            <span>
              {formatDistance($currentRoute.distanceMeters)} · {formatDuration($currentRoute.durationSeconds, $t.trip.hourUnit, $t.trip.minUnit)}{($currentRoute.waypoints?.length ?? 0) > 0 ? ` · ${$currentRoute.waypoints?.length ?? 0} ${$t.trip.stopsShort}` : ''}
            </span>
          </div>

          <div class="fav-modal-actions">
            {#if $activeFavoritePlan}
              <button
                type="submit"
                class="fav-modal-btn fav-modal-btn-primary"
                disabled={isSavingFavorite}
              >
                {$t.trip.updateFavoriteBtn}
              </button>
              <button
                type="button"
                class="fav-modal-btn fav-modal-btn-tonal"
                disabled={isSavingFavorite}
                on:click={() => submitFavoritePlan('create')}
              >
                {$t.trip.saveAsNewBtn}
              </button>
              <button
                type="button"
                class="fav-modal-btn fav-modal-btn-outlined"
                disabled={isSavingFavorite}
                on:click={() => (isSaveFavoriteModalOpen = false)}
              >
                {$t.trip.cancelBtn}
              </button>
            {:else}
              <button
                type="submit"
                class="fav-modal-btn fav-modal-btn-primary"
                disabled={isSavingFavorite}
              >
                {$t.settings.save}
              </button>
              <button
                type="button"
                class="fav-modal-btn fav-modal-btn-outlined"
                disabled={isSavingFavorite}
                on:click={() => (isSaveFavoriteModalOpen = false)}
              >
                {$t.trip.cancelBtn}
              </button>
            {/if}
          </div>
        </form>
      </div>
    </div>
  {/if}

  <PwaInstallPrompt />
</main>

<style>
  .map-first-page {
    height: 100dvh;
    overflow: hidden;
    background: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
  }

  .map-hero-viewport {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 100dvh;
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
    transition: right 0.2s ease;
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
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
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
    position: relative;
    width: 48px;
    height: 48px;
    padding: 0;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
    cursor: pointer;
    box-shadow: var(--md-elevation-2);
    transition: border-color 0.15s ease, background 0.15s ease;
  }

  .saved-routes-btn:hover,
  .saved-routes-btn.open {
    border-color: var(--md-sys-color-primary);
  }

  .saved-count-badge {
    position: absolute;
    top: -4px;
    right: -4px;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9999px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    border: 1.5px solid var(--surface-float);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.66rem;
    font-weight: 700;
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
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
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
    position: relative;
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
    cursor: pointer;
    box-shadow: var(--md-elevation-2);
    transition: border-color 0.15s ease, transform 0.12s ease;
  }

  .settings-gear-btn:hover {
    border-color: var(--md-sys-color-primary);
  }

  .settings-update-dot {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #f59e0b;
    box-shadow: 0 0 6px rgba(245, 158, 11, 0.85);
    pointer-events: none;
  }

  .ota-update-banner {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 8px 6px 10px;
    border-radius: 16px;
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid rgba(245, 158, 11, 0.45);
    color: var(--md-sys-color-on-surface);
    font-size: 0.74rem;
    box-shadow: var(--md-elevation-2);
  }

  .ota-banner-icon {
    font-size: 16px;
    color: #f59e0b;
    flex-shrink: 0;
  }

  .ota-banner-text {
    flex: 1;
    min-width: 0;
    font-weight: 600;
    line-height: 1.25;
  }

  .ota-banner-action {
    border: none;
    border-radius: 9999px;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    font-size: 0.7rem;
    font-weight: 700;
    padding: 4px 9px;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .ota-banner-dismiss {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 1rem;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .ota-banner-dismiss:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #ffffff;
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
    transition: left 0.2s ease;
  }

  .glass-pill {
    pointer-events: auto;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border-radius: 16px;
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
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
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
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
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: 0.92rem;
    font-weight: 700;
    line-height: 1.25;
  }

  .trip-fav-star {
    font-size: 15px;
    color: #f59e0b;
    flex-shrink: 0;
  }

  .trip-card-title-text {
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
    background: var(--md-sys-color-primary-container);
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary-container);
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

  .journey-status-badge.manual-reroute-pill {
    cursor: pointer;
    background: #f59e0b;
    border-color: #fbbf24;
    color: #0b0f14;
    transition: background-color 120ms ease, transform 120ms ease;
  }

  .journey-status-badge.manual-reroute-pill:hover {
    background: #fbbf24;
  }

  .journey-status-badge.manual-reroute-pill:active {
    transform: scale(0.97);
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
    background: var(--surface-float-strong);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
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
    background: var(--surface-float-subtle);
    border: 1px solid var(--surface-float-border);
    flex-shrink: 0;
  }

  .mini-seg-btn {
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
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
    color: var(--md-sys-color-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .mini-icon-btn:hover {
    background: var(--surface-float-subtle-hover);
    color: var(--md-sys-color-on-surface);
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
    background: var(--surface-float);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid var(--surface-float-border);
    color: var(--md-sys-color-on-surface);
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
    transition: border-color 0.15s ease, background 0.15s ease, right 0.2s ease;
  }

  .dev-lab-pill:hover,
  .dev-lab-pill.active {
    border-color: var(--md-sys-color-primary);
  }

  .dev-lab-pill.active {
    background: var(--md-sys-color-primary-container);
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary-container);
  }

  /* Light theme surface adaptation for floating pills */
  :global(:root[data-theme="light"]) .ota-update-banner {
    border-color: rgba(217, 119, 6, 0.5);
  }

  :global(:root[data-theme="light"]) .ota-banner-dismiss {
    color: #5f6368;
  }

  :global(:root[data-theme="light"]) .ota-banner-dismiss:hover {
    background: rgba(0, 0, 0, 0.08);
    color: #1f1f1f;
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
  :global(:root[data-theme="light"]) .trip-mode-btn:not(.active),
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

  :global(:root[data-theme="light"]) .tele-unit,
  :global(:root[data-theme="light"]) .route-meta,
  :global(:root[data-theme="light"]) .trip-card-meta {
    color: #5f6368;
  }

  /* Dev-Only Collapsible Right-Side Lab Uji Drawer */
  .dev-lab-sidebar {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: min(420px, 94vw);
    z-index: 45;
    background: var(--surface-float-strong);
    border-left: 1px solid var(--surface-float-border);
    box-shadow: -8px 0 32px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    color: var(--md-sys-color-on-surface);
  }

  .dev-lab-sidebar-header {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    border-bottom: 1px solid var(--surface-float-border);
    background: var(--surface-float-strong);
    flex-shrink: 0;
  }

  .dev-lab-sidebar-title {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 0.9rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .dev-lab-close-btn {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: 1px solid var(--surface-float-border);
    background: var(--surface-float-subtle);
    color: var(--md-sys-color-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }

  .dev-lab-close-btn:hover {
    background: rgba(239, 68, 68, 0.22);
    border-color: rgba(239, 68, 68, 0.55);
    color: #fecaca;
  }

  .dev-lab-sidebar-body {
    overflow-y: auto;
    flex: 1;
    padding: 12px;
  }

  @media (min-width: 900px) {
    .map-hero-viewport.lab-open .floating-top-bar {
      right: calc(min(420px, 94vw) + 14px);
    }

    .map-hero-viewport.lab-open .dev-lab-pill {
      right: calc(min(420px, 94vw) + 16px);
    }

    .map-hero-viewport.lab-open .bottom-left-dock {
      left: calc((100% - min(420px, 94vw)) / 2);
    }
  }

  @media (max-width: 760px) {
    .brand-chip .brand-name,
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

  /* Save / Update Favorite Route Name Modal */
  .fav-modal-scrim {
    position: fixed;
    inset: 0;
    z-index: 1200;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(0, 0, 0, 0.68);
  }

  .fav-modal-card {
    width: min(420px, 100%);
    border-radius: var(--md-shape-corner-large);
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    box-shadow: var(--md-elevation-3);
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .fav-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .fav-modal-heading {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .fav-modal-star {
    font-size: 20px;
    color: #f59e0b;
    flex-shrink: 0;
  }

  .fav-modal-title {
    margin: 0;
    font-size: 1rem;
    font-weight: 700;
    line-height: 1.25;
  }

  .fav-modal-close {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .fav-modal-close:hover:not(:disabled) {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .fav-modal-close:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .fav-modal-hint {
    margin: 0;
    font-size: 0.78rem;
    line-height: 1.35;
    color: var(--md-sys-color-on-surface-variant);
  }

  .fav-modal-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .fav-modal-label {
    font-size: 0.76rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .fav-modal-input {
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border-radius: var(--md-shape-corner-medium);
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-low);
    color: var(--md-sys-color-on-surface);
    font-size: 0.9rem;
    outline: none;
    transition: border-color 0.15s ease;
  }

  .fav-modal-input:focus {
    border-color: var(--md-sys-color-primary);
  }

  .fav-modal-meta-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    align-self: flex-start;
    padding: 4px 10px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container-low);
    border: 1px solid var(--md-sys-color-outline-variant);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .fav-modal-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }

  .fav-modal-btn {
    height: 36px;
    padding: 0 14px;
    border-radius: 9999px;
    font-size: 0.82rem;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid transparent;
    transition: filter 0.15s ease, background 0.15s ease;
  }

  .fav-modal-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .fav-modal-btn-primary {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .fav-modal-btn-tonal {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .fav-modal-btn-outlined {
    background: transparent;
    border-color: var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
  }

  .fav-modal-btn:hover:not(:disabled) {
    filter: brightness(1.06);
  }
</style>
