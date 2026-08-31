<script lang="ts">
  import HudCanvas from './HudCanvas.svelte';
  import FullRouteMapEmbed from './FullRouteMapEmbed.svelte';
  import { t } from '../stores/localeStore';

  export let viewMode: 'dual' | 'hud' | 'map' = 'dual';

  function setViewMode(mode: 'dual' | 'hud' | 'map') {
    viewMode = mode;
  }
</script>

<section class="m3-dual-section">
  <!-- Mode Selector Bar -->
  <div class="visualizer-toolbar">
    <div class="toolbar-title-group">
      <span class="material-symbols-outlined toolbar-icon">view_column</span>
      <span class="toolbar-title">{$t.nav.liveNavDisplay}</span>
    </div>

    <div class="m3-segmented-toggle">
      <button
        class={viewMode === 'dual' ? 'active' : ''}
        on:click={() => setViewMode('dual')}
        title={$t.nav.sideBySide}
      >
        <span class="material-symbols-outlined">splitscreen</span>
        <span class="seg-label">{$t.nav.sideBySide}</span>
      </button>

      <button
        class={viewMode === 'hud' ? 'active' : ''}
        on:click={() => setViewMode('hud')}
        title={$t.nav.hudFocus}
      >
        <span class="material-symbols-outlined">crop_free</span>
        <span class="seg-label">{$t.nav.hudFocus}</span>
      </button>

      <button
        class={viewMode === 'map' ? 'active' : ''}
        on:click={() => setViewMode('map')}
        title={$t.nav.fullMap}
      >
        <span class="material-symbols-outlined">map</span>
        <span class="seg-label">{$t.nav.fullMap}</span>
      </button>
    </div>
  </div>

  <!-- Dynamic Layout Viewport -->
  <div class="viewport-grid mode-{viewMode}">
    {#if viewMode === 'dual' || viewMode === 'hud'}
      <div class="grid-pane hud-pane">
        <HudCanvas />
      </div>
    {/if}

    {#if viewMode === 'dual' || viewMode === 'map'}
      <div class="grid-pane map-pane">
        <FullRouteMapEmbed />
      </div>
    {/if}
  </div>
</section>

<style>
  .m3-dual-section {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .visualizer-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding: 0 4px;
  }

  .toolbar-title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .toolbar-icon {
    font-size: 20px;
    color: var(--md-sys-color-primary);
  }

  .toolbar-title {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 800;
    letter-spacing: 0.8px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-segmented-toggle {
    display: flex;
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-full);
    padding: 3px;
    gap: 2px;
  }

  .m3-segmented-toggle button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 12px;
    border-radius: var(--md-shape-corner-full);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 11px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface-variant);
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-segmented-toggle button.active {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    box-shadow: var(--md-elevation-1);
  }

  .m3-segmented-toggle button .material-symbols-outlined {
    font-size: 15px;
  }

  @media (max-width: 540px) {
    .seg-label {
      display: none;
    }
    .m3-segmented-toggle button {
      padding: 6px 10px;
    }
  }

  /* Viewport Grids */
  .viewport-grid {
    display: grid;
    gap: 16px;
    width: 100%;
    align-items: stretch;
  }

  .viewport-grid.mode-dual {
    grid-template-columns: 320px 1fr;
  }

  @media (max-width: 860px) {
    .viewport-grid.mode-dual {
      grid-template-columns: 1fr;
    }
  }

  .viewport-grid.mode-hud {
    grid-template-columns: 1fr;
    max-width: 480px;
    margin: 0 auto;
  }

  .viewport-grid.mode-map {
    grid-template-columns: 1fr;
  }

  .grid-pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .hud-pane {
    align-items: center;
  }
</style>
