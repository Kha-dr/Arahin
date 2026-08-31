<script lang="ts">
  import { hudConfig } from '../stores/spatialStore';
  import { appTheme, toggleTheme } from '../stores/themeStore';
  import type { HudShape } from '../engine/types';

  export let isOpen = false;
  export let onClose = () => {};

  function setShape(shape: HudShape) {
    hudConfig.update((c) => ({ ...c, shape }));
  }

  function handleBackdropClick(e: MouseEvent) {
    if (e.target === e.currentTarget) {
      onClose();
    }
  }
</script>

{#if isOpen}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div class="m3-scrim" on:click={handleBackdropClick}>
    <div class="m3-dialog-card">
      <!-- M3 Bottom Sheet Drag Handle -->
      <div class="m3-drag-handle-container">
        <div class="m3-drag-handle"></div>
      </div>

      <div class="m3-dialog-header">
        <div class="header-title-group">
          <span class="material-symbols-outlined header-icon">tune</span>
          <h2>Display & Engine Settings</h2>
        </div>
        <button class="m3-close-btn" on:click={onClose} aria-label="Close">
          <span class="material-symbols-outlined">close</span>
        </button>
      </div>

      <div class="m3-dialog-content">
        <!-- App Theme (Light / Dark) -->
        <div class="m3-form-group">
          <span class="group-title">App Theme</span>
          <p class="group-helper">Select Material interface theme.</p>
          <div class="m3-segmented-buttons">
            <button
              type="button"
              class="m3-segment-item {$appTheme === 'dark' ? 'selected' : ''}"
              on:click={() => appTheme.set('dark')}
            >
              <span class="material-symbols-outlined segment-icon">dark_mode</span>
              <span>Dark Theme</span>
            </button>
            <button
              type="button"
              class="m3-segment-item {$appTheme === 'light' ? 'selected' : ''}"
              on:click={() => appTheme.set('light')}
            >
              <span class="material-symbols-outlined segment-icon">light_mode</span>
              <span>Light Theme</span>
            </button>
          </div>
        </div>

        <div class="m3-divider"></div>

        <!-- Scale Factor Slider -->
        <div class="m3-form-group">
          <div class="group-header">
            <span class="group-title">Scale Factor (S)</span>
            <span class="m3-tonal-badge">{$hudConfig.scaleFactor.toFixed(2)} px/m</span>
          </div>
          <p class="group-helper">
            Adjust screen pixels per meter. Viewport zoom and road width scale proportionally.
          </p>
          <div class="m3-slider-row">
            <span class="slider-bound">0.5</span>
            <input
              type="range"
              min="0.5"
              max="10.0"
              step="0.1"
              bind:value={$hudConfig.scaleFactor}
            />
            <span class="slider-bound">10.0</span>
          </div>
        </div>

        <div class="m3-divider"></div>

        <!-- Road Width (Meters) Slider -->
        <div class="m3-form-group">
          <div class="group-header">
            <span class="group-title">Physical Road Width</span>
            <span class="m3-tonal-badge">{($hudConfig.roadWidthMeters || 5.0).toFixed(1)} m</span>
          </div>
          <p class="group-helper">
            Real physical road width in meters (rendered as {Math.round(
              ($hudConfig.roadWidthMeters || 5.0) * $hudConfig.scaleFactor
            )} px on canvas).
          </p>
          <div class="m3-slider-row">
            <span class="slider-bound">2.0m</span>
            <input
              type="range"
              min="2.0"
              max="14.0"
              step="0.5"
              bind:value={$hudConfig.roadWidthMeters}
            />
            <span class="slider-bound">14.0m</span>
          </div>
        </div>

        <div class="m3-divider"></div>

        <!-- Vehicle Chevron Arrow Size Slider -->
        <div class="m3-form-group">
          <div class="group-header">
            <span class="group-title">Vehicle Arrow Indicator Size</span>
            <span class="m3-tonal-badge">{$hudConfig.arrowSize || 14} px</span>
          </div>
          <p class="group-helper">
            Size of the center vehicle chevron arrow indicator on the HUD display.
          </p>
          <div class="m3-slider-row">
            <span class="slider-bound">8px</span>
            <input
              type="range"
              min="8"
              max="28"
              step="1"
              bind:value={$hudConfig.arrowSize}
            />
            <span class="slider-bound">28px</span>
          </div>
        </div>

        <div class="m3-divider"></div>

        <!-- Real Road Intersections Toggle -->
        <div class="m3-form-group">
          <div class="group-header">
            <span class="group-title">Real Road Intersections</span>
            <label class="m3-switch">
              <input
                type="checkbox"
                bind:checked={$hudConfig.showGhostRoads}
              />
              <span class="switch-slider"></span>
            </label>
          </div>
          <p class="group-helper">
            Displays actual intersecting cross streets and side roads from the road network.
          </p>
        </div>

        <div class="m3-divider"></div>

        <!-- Turn-by-Turn & Lane Guidance Toggle -->
        <div class="m3-form-group">
          <div class="group-header">
            <span class="group-title">Turn-by-Turn & Lane Guidance</span>
            <label class="m3-switch">
              <input
                type="checkbox"
                bind:checked={$hudConfig.showTurnByTurn}
              />
              <span class="switch-slider"></span>
            </label>
          </div>
          <p class="group-helper">
            Displays upcoming turn maneuvers, countdown distance, and lane guidance arrows below the HUD.
          </p>
        </div>

        <div class="m3-divider"></div>

        <!-- HUD Shape Segmented Button -->
        <div class="m3-form-group">
          <span class="group-title">HUD Boundary Geometry</span>
          <p class="group-helper">Select vector clipping shape.</p>
          <div class="m3-segmented-buttons">
            <button
              type="button"
              class="m3-segment-item {$hudConfig.shape === 'circle' ? 'selected' : ''}"
              on:click={() => setShape('circle')}
            >
              <span class="material-symbols-outlined segment-icon">
                {$hudConfig.shape === 'circle' ? 'check_circle' : 'radio_button_unchecked'}
              </span>
              <span>Circular HUD</span>
            </button>
            <button
              type="button"
              class="m3-segment-item {$hudConfig.shape === 'cube' ? 'selected' : ''}"
              on:click={() => setShape('cube')}
            >
              <span class="material-symbols-outlined segment-icon">
                {$hudConfig.shape === 'cube' ? 'check_circle' : 'crop_square'}
              </span>
              <span>Cube / Rectangular</span>
            </button>
          </div>
        </div>

        <div class="m3-divider"></div>

        <!-- Dimension Controls -->
        <div class="m3-form-group">
          <span class="group-title">Canvas Resolution (px)</span>
          {#if $hudConfig.shape === 'circle'}
            <div class="m3-textfield">
              <label for="diameter-input">Diameter</label>
              <input
                id="diameter-input"
                type="number"
                min="64"
                max="512"
                bind:value={$hudConfig.diameter}
              />
            </div>
          {:else}
            <div class="m3-textfield-dual">
              <div class="m3-textfield">
                <label for="width-input">Width (X)</label>
                <input
                  id="width-input"
                  type="number"
                  min="64"
                  max="512"
                  bind:value={$hudConfig.width}
                />
              </div>
              <div class="m3-textfield">
                <label for="height-input">Height (Y)</label>
                <input
                  id="height-input"
                  type="number"
                  min="64"
                  max="512"
                  bind:value={$hudConfig.height}
                />
              </div>
            </div>
          {/if}
        </div>
      </div>

      <div class="m3-dialog-actions">
        <button class="m3-apply-button" on:click={onClose}>
          <span class="material-symbols-outlined">check</span>
          <span>APPLY & CLOSE</span>
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .m3-scrim {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(0, 0, 0, 0.7);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
    padding: 16px;
  }

  .m3-dialog-card {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    width: 100%;
    max-width: 480px;
    max-height: 90vh;
    display: flex;
    flex-direction: column;
    box-shadow: var(--md-elevation-4);
    animation: m3DialogEnter 0.25s cubic-bezier(0.1, 0.9, 0.2, 1);
  }

  @keyframes m3DialogEnter {
    from { opacity: 0; transform: scale(0.92) translateY(12px); }
    to { opacity: 1; transform: scale(1) translateY(0); }
  }

  .m3-drag-handle-container {
    display: flex;
    justify-content: center;
    padding-top: 10px;
  }

  .m3-drag-handle {
    width: 32px;
    height: 4px;
    border-radius: 2px;
    background: var(--md-sys-color-outline-variant);
  }

  .m3-dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .header-icon {
    color: var(--md-sys-color-primary);
    font-size: 22px;
  }

  h2 {
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 16px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .m3-close-btn {
    width: 36px;
    height: 36px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    transition: background 0.2s;
  }

  .m3-close-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface);
  }

  .m3-dialog-content {
    padding: 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .m3-form-group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .group-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .group-helper {
    font-size: 12px;
    color: var(--md-sys-color-on-surface-variant);
    line-height: 1.4;
  }

  .m3-tonal-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 12px;
    font-weight: 700;
    color: var(--md-sys-color-on-primary-container);
    background: var(--md-sys-color-primary-container);
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-small);
  }

  .m3-slider-row {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 4px;
  }

  .slider-bound {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-outline);
  }

  input[type="range"] {
    flex: 1;
    accent-color: var(--md-sys-color-primary);
    cursor: pointer;
  }

  /* M3 Switch */
  .m3-switch {
    position: relative;
    display: inline-block;
    width: 44px;
    height: 24px;
  }

  .m3-switch input {
    opacity: 0;
    width: 0;
    height: 0;
  }

  .switch-slider {
    position: absolute;
    cursor: pointer;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background-color: var(--md-sys-color-surface-container-highest);
    border: 2px solid var(--md-sys-color-outline);
    border-radius: var(--md-shape-corner-full);
    transition: 0.2s;
  }

  .switch-slider:before {
    position: absolute;
    content: "";
    height: 14px;
    width: 14px;
    left: 3px;
    bottom: 3px;
    background-color: var(--md-sys-color-outline);
    border-radius: 50%;
    transition: 0.2s;
  }

  input:checked + .switch-slider {
    background-color: var(--md-sys-color-primary);
    border-color: var(--md-sys-color-primary);
  }

  input:checked + .switch-slider:before {
    transform: translateX(20px);
    background-color: var(--md-sys-color-on-primary);
  }

  .m3-divider {
    height: 1px;
    background: var(--md-sys-color-outline-variant);
  }

  .m3-segmented-buttons {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-top: 4px;
  }

  .m3-segment-item {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px;
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    color: var(--md-sys-color-on-surface-variant);
    font-size: 13px;
    font-weight: 600;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-segment-item.selected {
    background: var(--md-sys-color-primary-container);
    border-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary-container);
  }

  .segment-icon {
    font-size: 18px;
  }

  .m3-textfield {
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-small);
    padding: 6px 12px;
    transition: border-color 0.2s;
  }

  .m3-textfield:focus-within {
    border-color: var(--md-sys-color-primary);
    background: var(--md-sys-color-surface-container);
  }

  .m3-textfield label {
    font-size: 11px;
    font-weight: 500;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-textfield input {
    background: transparent;
    border: none;
    outline: none;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 14px;
    color: var(--md-sys-color-on-surface);
  }

  .m3-textfield-dual {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .m3-dialog-actions {
    padding: 16px 20px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .m3-apply-button {
    width: 100%;
    padding: 12px;
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.3px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    box-shadow: var(--md-elevation-1);
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-apply-button:hover {
    background: #a8c7fa;
    color: #041e49;
    box-shadow: var(--md-elevation-2);
  }
</style>
