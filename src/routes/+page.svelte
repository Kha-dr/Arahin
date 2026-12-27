<script lang="ts">
  import { onMount } from 'svelte';
  import { dev } from '$app/environment';
  import DualVisualizerContainer from '$lib/components/DualVisualizerContainer.svelte';
  import TelemetryBar from '$lib/components/TelemetryBar.svelte';
  import DestinationSearch from '$lib/components/DestinationSearch.svelte';
  import RouteSummaryCard from '$lib/components/RouteSummaryCard.svelte';
  import DisplaySettingsModal from '$lib/components/DisplaySettingsModal.svelte';
  import FullRouteMapModal from '$lib/components/FullRouteMapModal.svelte';
  import BleConnectionModal from '$lib/components/BleConnectionModal.svelte';
  import SavedRoutesModal from '$lib/components/SavedRoutesModal.svelte';
  import OfflineMapsModal from '$lib/components/OfflineMapsModal.svelte';
  import PwaInstallPrompt from '$lib/components/PwaInstallPrompt.svelte';
  import DemoAndSimulationSection from '$lib/components/DemoAndSimulationSection.svelte';
  import { currentRoute, telemetryService, offlineStorageService } from '$lib/stores/spatialStore';
  import { bleService } from '$lib/services/BleService';
  import { offlineMapPackService } from '$lib/services/OfflineMapPackService';
  import { appTheme, toggleTheme } from '$lib/stores/themeStore';
  import { t } from '$lib/stores/localeStore';

  let isSettingsOpen = false;
  let isFullMapOpen = false;
  let isBleOpen = false;
  let isSavedRoutesOpen = false;
  let isOfflineMapsOpen = false;

  const bleMetrics = bleService.metrics;
  const isOnline = offlineStorageService.isOnline;
  const offlinePackState = offlineMapPackService.state;

  onMount(() => {
    offlineMapPackService.init();
    // Prompt for browser location permission and start GPS on launch
    if (typeof window !== 'undefined' && navigator.geolocation) {
      telemetryService.startTracking();
    }
  });
</script>

<main class="m3-app">
  <!-- Material 3 Top App Bar -->
  <header class="m3-top-app-bar">
    <div class="m3-app-bar-leading">
      <div class="logo-icon">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor">
          <polygon points="12,4.8 18.8,18.4 12,14.8 5.2,18.4" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" />
          <polygon points="12,8.8 15.6,16 12,14 8.4,16" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />
        </svg>
      </div>
      <div class="m3-title-group">
        <h1 class="m3-app-title">{$t.app.title}</h1>
      </div>
    </div>

    <div class="m3-app-bar-trailing">
      <!-- Saved / Offline Routes Button -->
      <button
        class="m3-icon-button {(!$isOnline) ? 'offline-active' : ''}"
        on:click={() => (isSavedRoutesOpen = true)}
        title={$t.offline.title}
        aria-label={$t.offline.title}
      >
        <span class="material-symbols-outlined">
          {$isOnline ? 'cloud_sync' : 'cloud_off'}
        </span>
      </button>

      <!-- Offline Maps & Routing Manager Button -->
      <button
        class="m3-icon-button {$offlinePackState.activePmtilesId ? 'offline-vector-active' : ''}"
        on:click={() => (isOfflineMapsOpen = true)}
        title={$t.offlineMaps.topBarTooltip}
        aria-label={$t.offlineMaps.topBarTooltip}
      >
        <span class="material-symbols-outlined">offline_pin</span>
      </button>

      <!-- Bluetooth Kilas Arahin Button -->
      <button
        class="m3-ble-chip status-{$bleMetrics.status}"
        on:click={() => (isBleOpen = true)}
        title={$bleMetrics.status === 'connected' ? `${$t.ble.connected}: ${$bleMetrics.device?.name}` : $t.ble.scanConnect}
        aria-label="Kilas Arahin Bluetooth Connection"
      >
        <span class="material-symbols-outlined ble-icon">
          {#if $bleMetrics.status === 'connected'}
            bluetooth_connected
          {:else if $bleMetrics.status === 'connecting' || $bleMetrics.status === 'reconnecting'}
            bluetooth_searching
          {:else}
            bluetooth
          {/if}
        </span>
        <span class="ble-label">
          {#if $bleMetrics.status === 'connected'}
            {$t.ble.kilas}
          {:else if $bleMetrics.status === 'connecting'}
            {$t.ble.pairing}
          {:else}
            {$t.ble.kilas}
          {/if}
        </span>
      </button>

      <!-- Theme Toggle Button -->
      <button
        class="m3-icon-button"
        on:click={toggleTheme}
        title={$t.nav.theme}
        aria-label="Toggle Theme"
      >
        {#if $appTheme === 'dark'}
          <span class="material-symbols-outlined">light_mode</span>
        {:else}
          <span class="material-symbols-outlined">dark_mode</span>
        {/if}
      </button>

      <!-- Settings Button -->
      <button
        class="m3-icon-button"
        on:click={() => (isSettingsOpen = true)}
        title={$t.nav.settings}
        aria-label="Settings"
      >
        <span class="material-symbols-outlined">settings</span>
      </button>
    </div>
  </header>

  <!-- Material 3 Content Canvas -->
  <div class="m3-container">
    <!-- Destination Search & Google Maps Paste Input -->
    <DestinationSearch />

    <!-- Dual Visualizer Container (HUD Preview + Full Route Map) -->
    <DualVisualizerContainer />

    <!-- Route Overview & Geometry Summary Card -->
    <RouteSummaryCard onOpenFullMap={() => (isFullMapOpen = true)} />

    <!-- Real-Time Telemetry Bar -->
    <TelemetryBar />

    <!-- Interactive Simulation & Testing Laboratory (Presets & Physics) -->
    {#if dev}
      <DemoAndSimulationSection />
    {/if}
  </div>

  <!-- Material 3 Full Route Map Modal Overlay -->
  <FullRouteMapModal
    isOpen={isFullMapOpen}
    onClose={() => (isFullMapOpen = false)}
  />

  <!-- Material 3 Display & Optics Settings Bottom Sheet Modal -->
  <DisplaySettingsModal
    isOpen={isSettingsOpen}
    onClose={() => (isSettingsOpen = false)}
  />

  <!-- Material 3 Bluetooth Connection Modal -->
  <BleConnectionModal
    isOpen={isBleOpen}
    onClose={() => (isBleOpen = false)}
  />

  <!-- Material 3 Saved & Offline Routes Modal -->
  <SavedRoutesModal
    isOpen={isSavedRoutesOpen}
    onClose={() => (isSavedRoutesOpen = false)}
  />

  <!-- Material 3 Offline Maps & Routing Manager Modal -->
  <OfflineMapsModal
    isOpen={isOfflineMapsOpen}
    onClose={() => (isOfflineMapsOpen = false)}
  />

  <!-- Progressive Web App Install Banner -->
  <PwaInstallPrompt />
</main>

<style>
  /* Bluetooth Chip Button */
  .m3-ble-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 12px;
    border-radius: 9999px;
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid var(--md-sys-color-outline-variant);
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-ble-chip:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .m3-ble-chip.status-connected {
    background: rgba(16, 185, 129, 0.15);
    border-color: rgba(16, 185, 129, 0.5);
    color: #10b981;
  }

  .m3-ble-chip.status-connecting,
  .m3-ble-chip.status-reconnecting {
    background: rgba(245, 158, 11, 0.15);
    border-color: rgba(245, 158, 11, 0.5);
    color: #f59e0b;
  }

  .m3-ble-chip.status-unsupported,
  .m3-ble-chip.status-error {
    background: rgba(239, 68, 68, 0.12);
    border-color: rgba(239, 68, 68, 0.35);
    color: #ef4444;
  }

  .ble-icon {
    font-size: 18px;
  }

  .ble-label {
    line-height: 1;
  }

  .m3-app {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    background-color: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
  }

  /* M3 Small Top App Bar */
  .m3-top-app-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    background: var(--md-sys-color-surface-container);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
    position: sticky;
    top: 0;
    z-index: 40;
    box-shadow: var(--md-elevation-1);
  }

  .m3-app-bar-leading {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .logo-icon {
    width: 36px;
    height: 36px;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface);
  }

  .m3-title-group {
    display: flex;
    flex-direction: column;
  }

  .m3-app-title {
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.15px;
    line-height: 1.2;
    color: var(--md-sys-color-on-surface);
  }

  .m3-app-bar-trailing {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .m3-icon-button {
    width: 40px;
    height: 40px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    background: transparent;
    border: 1px solid transparent;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-icon-button:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .m3-icon-button:active {
    background: var(--md-sys-color-surface-container-highest);
    transform: scale(0.95);
  }

  .m3-icon-button.offline-vector-active {
    color: #10b981;
    background: rgba(16, 185, 129, 0.12);
    border-color: rgba(16, 185, 129, 0.35);
  }

  /* Main Container */
  .m3-container {
    flex: 1;
    max-width: 1200px;
    width: 100%;
    margin: 0 auto;
    padding: 16px 20px 32px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  @media (max-width: 600px) {
    .m3-top-app-bar {
      padding: 10px 14px;
    }
    .m3-container {
      padding: 12px 14px 24px;
      gap: 12px;
    }
  }
</style>
