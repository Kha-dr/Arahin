<script lang="ts">
  import { hudConfig } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';
  import { bleService } from '../services/BleService';
  import HudCanvas from './HudCanvas.svelte';
  import type { HudShape } from '../engine/types';

  export let isOpen = false;
  export let onClose = () => {};

  let activeTab: 'display' | 'nav' | 'ble' = 'display';
  const bleMetrics = bleService.metrics;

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
          <h2>Display & Optics Settings</h2>
        </div>
        <button class="m3-close-btn" on:click={onClose} aria-label="Close">
          <span class="material-symbols-outlined">close</span>
        </button>
      </div>

      <!-- M3 Primary Tab Bar for Intuitive Categorization -->
      <div class="m3-tabs-container">
        <button
          type="button"
          class="m3-tab-item {activeTab === 'display' ? 'active' : ''}"
          on:click={() => (activeTab = 'display')}
        >
          <span class="material-symbols-outlined tab-icon">display_settings</span>
          <span class="tab-label">Optics & Canvas</span>
        </button>

        <button
          type="button"
          class="m3-tab-item {activeTab === 'nav' ? 'active' : ''}"
          on:click={() => (activeTab = 'nav')}
        >
          <span class="material-symbols-outlined tab-icon">navigation</span>
          <span class="tab-label">Guidance & TBT</span>
        </button>

        <button
          type="button"
          class="m3-tab-item {activeTab === 'ble' ? 'active' : ''}"
          on:click={() => (activeTab = 'ble')}
        >
          <span class="material-symbols-outlined tab-icon">bluetooth</span>
          <span class="tab-label">BLE & Hardware</span>
        </button>
      </div>

      <!-- 2-Column Body: Controls on Left, Live Mini HUD Preview on Right -->
      <div class="m3-modal-body-split">
        <div class="m3-settings-col">
          <!-- ========================================================================= -->
          <!-- TAB 1: OPTICS & CANVAS SETTINGS -->
          <!-- ========================================================================= -->
          {#if activeTab === 'display'}
            <div class="tab-section">
              <!-- App Theme (Light / Dark) -->
              <div class="m3-form-group">
                <span class="group-title">App Theme</span>
                <p class="group-helper">Select Material interface visual mode.</p>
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

              <!-- HUD Shape Segmented Button -->
              <div class="m3-form-group">
                <span class="group-title">HUD Boundary Geometry</span>
                <p class="group-helper">Select vector clipping boundary shape.</p>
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
                      placeholder="240"
                    />
                    <span class="textfield-unit">px</span>
                  </div>
                {:else}
                  <div class="m3-row-fields">
                    <div class="m3-textfield">
                      <label for="width-input">Width</label>
                      <input
                        id="width-input"
                        type="number"
                        min="64"
                        max="512"
                        bind:value={$hudConfig.width}
                        placeholder="240"
                      />
                      <span class="textfield-unit">px</span>
                    </div>
                    <div class="m3-textfield">
                      <label for="height-input">Height</label>
                      <input
                        id="height-input"
                        type="number"
                        min="64"
                        max="512"
                        bind:value={$hudConfig.height}
                        placeholder="240"
                      />
                      <span class="textfield-unit">px</span>
                    </div>
                  </div>
                {/if}
              </div>

              <div class="m3-divider"></div>

              <!-- Scale Factor Slider -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">Scale Factor (Zoom)</span>
                  <span class="m3-tonal-badge">{$hudConfig.scaleFactor.toFixed(2)} px/m</span>
                </div>
                <p class="group-helper">
                  Screen pixels per real meter. Viewport zoom and road geometry scale proportionally.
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
            </div>
          {/if}

          <!-- ========================================================================= -->
          <!-- TAB 2: GUIDANCE & NAVIGATION SETTINGS -->
          <!-- ========================================================================= -->
          {#if activeTab === 'nav'}
            <div class="tab-section">
              <!-- Routing Provider (Google Routes vs OSRM) -->
              <div class="m3-form-group">
                <span class="group-title">Routing Engine Provider</span>
                <p class="group-helper">Select routing algorithm service provider.</p>
                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.routingProvider !== 'osrm' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, routingProvider: 'google' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.routingProvider !== 'osrm' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>Google Routes API</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.routingProvider === 'osrm' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, routingProvider: 'osrm' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.routingProvider === 'osrm' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>OpenStreetMap (OSRM)</span>
                  </button>
                </div>
              </div>

              <!-- Vehicle Travel Mode -->
              <div class="m3-form-group">
                <span class="group-title">Vehicle Travel Mode</span>
                <p class="group-helper">Optimizes route calculation for vehicle type (shortcuts vs highways).</p>
                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {($hudConfig.travelMode ?? 'TWO_WHEELER') === 'TWO_WHEELER' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'TWO_WHEELER' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">two_wheeler</span>
                    <span>Motorcycle</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.travelMode === 'DRIVE' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'DRIVE' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">directions_car</span>
                    <span>Car (Drive)</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.travelMode === 'BICYCLE' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'BICYCLE' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">pedal_bike</span>
                    <span>Bicycle</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Turn-by-Turn & Lane Guidance Toggle -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">HUD Turn-by-Turn & Lane Guidance</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.showTurnByTurn}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  Displays upcoming turn maneuvers, countdown distance, lane guidance arrows, and 2-line street names directly inside the HUD viewport.
                </p>
              </div>

              {#if $hudConfig.showTurnByTurn ?? true}
                <!-- TBT Docked Height Proportion Slider -->
                <div class="m3-form-group">
                  <div class="group-header">
                    <span class="group-title">TBT Docked Height Proportion</span>
                    <span class="m3-tonal-badge">{$hudConfig.tbtHeightPercent || 22}%</span>
                  </div>
                  <p class="group-helper">
                    Vertical proportion of the HUD bottom display reserved for the turn maneuver card.
                  </p>
                  <div class="m3-slider-row">
                    <span class="slider-bound">15%</span>
                    <input
                      type="range"
                      min="15"
                      max="35"
                      step="1"
                      bind:value={$hudConfig.tbtHeightPercent}
                    />
                    <span class="slider-bound">35%</span>
                  </div>
                </div>

                <!-- TBT Road Name Font Size Slider -->
                <div class="m3-form-group">
                  <div class="group-header">
                    <span class="group-title">Road Name Font Size</span>
                    <span class="m3-tonal-badge">{$hudConfig.tbtFontSize || 10} px</span>
                  </div>
                  <p class="group-helper">
                    Text size for the 2-line street name label inside the HUD bottom container.
                  </p>
                  <div class="m3-slider-row">
                    <span class="slider-bound">8px</span>
                    <input
                      type="range"
                      min="8"
                      max="14"
                      step="0.5"
                      bind:value={$hudConfig.tbtFontSize}
                    />
                    <span class="slider-bound">14px</span>
                  </div>
                </div>

                <!-- TBT Background Opacity Slider -->
                <div class="m3-form-group">
                  <div class="group-header">
                    <span class="group-title">TBT Backdrop Opacity</span>
                    <span class="m3-tonal-badge">{Math.round(($hudConfig.tbtOpacity ?? 0.95) * 100)}%</span>
                  </div>
                  <p class="group-helper">
                    Backdrop darkness covering the lower compass ticks and range rings.
                  </p>
                  <div class="m3-slider-row">
                    <span class="slider-bound">50%</span>
                    <input
                      type="range"
                      min="0.50"
                      max="1.00"
                      step="0.05"
                      bind:value={$hudConfig.tbtOpacity}
                    />
                    <span class="slider-bound">100%</span>
                  </div>
                </div>
              {/if}

              <div class="m3-divider"></div>

              <!-- Real Road Intersections Toggle -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">Real Road Intersections (Crossroads)</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.showGhostRoads}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  Renders actual intersecting cross streets and side roads from OpenStreetMap topology.
                </p>
              </div>
            </div>
          {/if}

          <!-- ========================================================================= -->
          <!-- TAB 3: BLE & LOW-POWER HARDWARE SETTINGS -->
          <!-- ========================================================================= -->
          {#if activeTab === 'ble'}
            <div class="tab-section">
              <!-- BLE Device Connection Status & Pair Button -->
              <div class="m3-form-group">
                <div class="group-header">
                  <div>
                    <span class="group-title">ESP32 HUD Connection</span>
                    <p class="group-helper" style="margin: 0;">
                      {#if $bleMetrics.status === 'connected'}
                        Connected to <strong>{$bleMetrics.device?.name}</strong> ({$bleMetrics.packetsSent} pkts sent)
                      {:else if $bleMetrics.status === 'connecting'}
                        Pairing with ESP32...
                      {:else if $bleMetrics.status === 'reconnecting'}
                        Reconnecting...
                      {:else if $bleMetrics.status === 'unsupported'}
                        Web Bluetooth not supported on this browser
                      {:else}
                        No physical HUD display connected
                      {/if}
                    </p>
                  </div>

                  {#if $bleMetrics.status === 'connected'}
                    <button
                      type="button"
                      class="m3-button m3-button-tonal"
                      style="padding: 6px 14px; font-size: 0.8rem; gap: 4px;"
                      on:click={() => bleService.disconnect()}
                    >
                      <span class="material-symbols-outlined" style="font-size: 16px;">bluetooth_disabled</span>
                      <span>Disconnect</span>
                    </button>
                  {:else if $bleMetrics.status !== 'unsupported'}
                    <button
                      type="button"
                      class="m3-button m3-button-filled"
                      style="padding: 6px 14px; font-size: 0.8rem; gap: 4px;"
                      on:click={() => bleService.connect()}
                    >
                      <span class="material-symbols-outlined" style="font-size: 16px;">bluetooth_searching</span>
                      <span>Connect HUD</span>
                    </button>
                  {/if}
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- BLE Transmission Architecture (Separate vs Combined) -->
              <div class="m3-form-group">
                <span class="group-title">BLE Transmission Architecture</span>
                <p class="group-helper">
                  Select Bluetooth Low Energy dispatch model: 3 separate GATT characteristics (&le; 20B universal zero-fragmentation) vs 1 unified combined frame.
                </p>
                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.bleMode !== 'combined' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, bleMode: 'separate' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.bleMode !== 'combined' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>3x GATT Chars</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.bleMode === 'combined' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, bleMode: 'combined' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.bleMode === 'combined' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>1x Unified Frame</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Ultra Binary Compression Toggle -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">Ultra Binary Compression</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.bleCompression}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  Enables 4-bit nibble relative vector coordinates (50% vector reduction), 1-byte adaptive turn distance under 255m, and dictionary prefix tokenization.
                </p>
              </div>

              <div class="m3-divider"></div>

              <!-- Spatial Deadband Throttling Toggle -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">Spatial Deadband Throttling</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.bleDeadband}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  Suppresses redundant continuous radio transmissions when vehicle is stationary or moving &lt; 1.5m at red lights to maximize battery life.
                </p>
              </div>
            </div>
          {/if}
        </div>

        <!-- Right Column: Live Mini HUD Preview -->
        <div class="m3-preview-col">
          <div class="preview-header">
            <span class="material-symbols-outlined preview-icon">visibility</span>
            <span>Live HUD Preview</span>
          </div>
          <div class="preview-wrapper">
            <HudCanvas isDummyPreview={true} />
          </div>
          <p class="preview-hint">
            Interactive real-time preview with sample route, crossroads, and turn-by-turn guidance reflecting your current settings.
          </p>
        </div>
      </div>

      <div class="m3-dialog-actions">
        <button class="m3-btn-filled" on:click={onClose}>Done</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .m3-scrim {
    position: fixed;
    inset: 0;
    background-color: var(--md-sys-color-scrim);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--md-sys-z-modal, 1000);
    backdrop-filter: blur(4px);
    padding: 16px;
    animation: m3FadeIn 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-dialog-card {
    background-color: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface);
    border-radius: var(--md-shape-corner-extra-large);
    width: 100%;
    max-width: 860px;
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    box-shadow: var(--md-elevation-3);
    overflow: hidden;
    animation: m3ScaleIn 0.25s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-drag-handle-container {
    display: none;
    width: 100%;
    justify-content: center;
    padding-top: 8px;
  }

  .m3-drag-handle {
    width: 32px;
    height: 4px;
    border-radius: var(--md-shape-corner-full);
    background-color: var(--md-sys-color-outline-variant);
  }

  .m3-dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px 12px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-title-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .header-icon {
    color: var(--md-sys-color-primary);
    font-size: 22px;
  }

  .m3-dialog-header h2 {
    margin: 0;
    font-family: var(--md-sys-typescale-title-medium-font);
    font-size: var(--md-sys-typescale-title-medium-size);
    font-weight: var(--md-sys-typescale-title-medium-weight);
    color: var(--md-sys-color-on-surface);
  }

  .m3-close-btn {
    background: transparent;
    border: none;
    cursor: pointer;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    border-radius: var(--md-shape-corner-full);
    transition: background-color 0.2s;
  }

  .m3-close-btn:hover {
    background-color: var(--md-sys-color-surface-container-highest);
  }

  /* M3 Categorization Tabs */
  .m3-tabs-container {
    display: flex;
    background: var(--md-sys-color-surface-container);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
    padding: 0 8px;
    gap: 4px;
  }

  .m3-tab-item {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 10px 8px;
    background: transparent;
    border: none;
    border-bottom: 2.5px solid transparent;
    color: var(--md-sys-color-on-surface-variant);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .m3-tab-item:hover {
    color: var(--md-sys-color-on-surface);
    background: var(--md-sys-color-surface-container-highest);
  }

  .m3-tab-item.active {
    color: var(--md-sys-color-primary);
    border-bottom-color: var(--md-sys-color-primary);
    font-weight: 700;
  }

  .tab-icon {
    font-size: 16px;
  }

  /* 2-Column Split Body Layout */
  .m3-modal-body-split {
    display: flex;
    flex: 1;
    overflow: hidden;
  }

  .m3-settings-col {
    flex: 1.2;
    padding: 16px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    max-height: calc(88vh - 140px);
  }

  .m3-preview-col {
    flex: 1;
    background: var(--md-sys-color-surface-container-lowest);
    border-left: 1px solid var(--md-sys-color-outline-variant);
    padding: 16px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    gap: 10px;
    overflow-y: auto;
    max-height: calc(88vh - 140px);
  }

  .preview-header {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 700;
    color: var(--md-sys-color-primary);
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .preview-icon {
    font-size: 16px;
  }

  .preview-wrapper {
    width: 100%;
    display: flex;
    justify-content: center;
    transform: scale(0.92);
    transform-origin: top center;
  }

  .preview-hint {
    font-size: 11px;
    color: var(--md-sys-color-outline);
    text-align: center;
    line-height: 1.35;
    margin: 0;
    padding: 0 8px;
  }

  .tab-section {
    display: flex;
    flex-direction: column;
    gap: 14px;
    animation: m3FadeIn 0.2s ease;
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
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0;
    line-height: 1.4;
  }

  .m3-tonal-badge {
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-extra-small);
  }

  .m3-divider {
    height: 1px;
    background-color: var(--md-sys-color-outline-variant);
    margin: 4px 0;
  }

  /* Segmented Buttons */
  .m3-segmented-buttons {
    display: flex;
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-small);
    overflow: hidden;
    margin-top: 4px;
  }

  .m3-segment-item {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 12px;
    background-color: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface-variant);
    border: none;
    border-right: 1px solid var(--md-sys-color-outline-variant);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.2s;
  }

  .m3-segment-item:last-child {
    border-right: none;
  }

  .m3-segment-item.selected {
    background-color: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .segment-icon {
    font-size: 16px;
  }

  /* Range Sliders */
  .m3-slider-row {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 4px;
  }

  .slider-bound {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    color: var(--md-sys-color-outline);
    min-width: 28px;
  }

  input[type='range'] {
    flex: 1;
    accent-color: var(--md-sys-color-primary);
    cursor: pointer;
  }

  /* Switch */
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
    inset: 0;
    background-color: var(--md-sys-color-surface-container-highest);
    border: 2px solid var(--md-sys-color-outline);
    border-radius: var(--md-shape-corner-full);
    transition: 0.2s;
  }

  .switch-slider:before {
    position: absolute;
    content: '';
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

  /* Textfields */
  .m3-textfield {
    display: flex;
    flex-direction: column;
    gap: 4px;
    position: relative;
    flex: 1;
  }

  .m3-textfield label {
    font-size: 11px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-textfield input {
    padding: 8px 30px 8px 10px;
    border-radius: var(--md-shape-corner-small);
    border: 1px solid var(--md-sys-color-outline-variant);
    background-color: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 12px;
  }

  .textfield-unit {
    position: absolute;
    right: 10px;
    bottom: 9px;
    font-size: 11px;
    color: var(--md-sys-color-outline);
  }

  .m3-row-fields {
    display: flex;
    gap: 12px;
  }

  /* Dialog Actions */
  .m3-dialog-actions {
    display: flex;
    justify-content: flex-end;
    padding: 12px 20px 16px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .m3-btn-filled {
    background-color: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    border: none;
    border-radius: var(--md-shape-corner-full);
    padding: 8px 24px;
    font-family: var(--md-sys-typescale-label-large-font);
    font-size: var(--md-sys-typescale-label-large-size);
    font-weight: var(--md-sys-typescale-label-large-weight);
    cursor: pointer;
    transition: box-shadow 0.2s;
  }

  .m3-btn-filled:hover {
    box-shadow: var(--md-elevation-1);
  }

  @keyframes m3FadeIn {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  @keyframes m3ScaleIn {
    from { opacity: 0; transform: scale(0.96); }
    to { opacity: 1; transform: scale(1); }
  }

  @media (max-width: 768px) {
    .m3-modal-body-split {
      flex-direction: column-reverse;
    }

    .m3-preview-col {
      border-left: none;
      border-bottom: 1px solid var(--md-sys-color-outline-variant);
      max-height: 220px;
      padding: 10px;
    }

    .m3-settings-col {
      max-height: calc(85vh - 280px);
    }

    .m3-scrim {
      align-items: flex-end;
      padding: 0;
    }

    .m3-dialog-card {
      max-width: 100%;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
    }

    .m3-drag-handle-container {
      display: flex;
    }
  }
</style>
