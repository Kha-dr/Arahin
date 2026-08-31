<script lang="ts">
  import { onMount } from 'svelte';
  import { dev } from '$app/environment';
  import DualVisualizerContainer from '$lib/components/DualVisualizerContainer.svelte';
  import TelemetryBar from '$lib/components/TelemetryBar.svelte';
  import DestinationSearch from '$lib/components/DestinationSearch.svelte';
  import RouteSummaryCard from '$lib/components/RouteSummaryCard.svelte';
  import DisplaySettingsModal from '$lib/components/DisplaySettingsModal.svelte';
  import FullRouteMapModal from '$lib/components/FullRouteMapModal.svelte';
  import DemoAndSimulationSection from '$lib/components/DemoAndSimulationSection.svelte';
  import { currentRoute, telemetryService } from '$lib/stores/spatialStore';
  import { appTheme, toggleTheme } from '$lib/stores/themeStore';

  let isSettingsOpen = false;
  let isFullMapOpen = false;

  onMount(() => {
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
        <h1 class="m3-app-title">Arahin</h1>
      </div>
    </div>

    <div class="m3-app-bar-trailing">
      <!-- Theme Toggle Button -->
      <button
        class="m3-icon-button"
        on:click={toggleTheme}
        title={`Switch to ${$appTheme === 'dark' ? 'Light' : 'Dark'} Theme`}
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
        title="Open Display Settings"
        aria-label="Settings"
      >
        <span class="material-symbols-outlined">settings</span>
      </button>
    </div>
  </header>

  <!-- Material 3 Content Canvas -->
  <div class="m3-container">
    <!-- M3 Search Bar & Share Target Handler -->
    <DestinationSearch />

    <!-- Side-by-Side Dual Visualizer: HUD Preview & Full Route Map -->
    <DualVisualizerContainer />

    <!-- Route Overview & Origin/Destination Names -->
    <RouteSummaryCard onOpenFullMap={() => (isFullMapOpen = true)} />
    <!-- Real GPS Telemetry Bar -->
    <TelemetryBar />

    {#if dev}
      <!-- 
        Isolated Test Lab Section: Presets, Virtual Route Simulation & Diagnostics
        (Only rendered in development environment)
      -->
      <DemoAndSimulationSection />
    {/if}
  </div>

  <!-- Fullscreen Route Map Modal (Optional Popout) -->
  <FullRouteMapModal
    isOpen={isFullMapOpen}
    onClose={() => (isFullMapOpen = false)}
  />

  <!-- Material 3 Display Settings Modal -->
  <DisplaySettingsModal
    isOpen={isSettingsOpen}
    onClose={() => (isSettingsOpen = false)}
  />
</main>

<style>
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
