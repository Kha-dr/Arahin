<script lang="ts">
  import { hudConfig } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';
  import { bleService } from '../services/BleService';
  import { locale, t, setLocale } from '../stores/localeStore';
  import HudCanvas from './HudCanvas.svelte';
  import { HUD_COLOR_PALETTES, type HudColorTheme, type HudShape } from '../engine/types';
  import { APP_VERSION, PROTOCOL_VERSION, TARGET_FIRMWARE_VERSION, checkFirmwareCompatibility } from '../config/versionConfig';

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
          <h2>{$t.settings.title}</h2>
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
          <span class="tab-label">{$t.settings.opticsTab}</span>
        </button>

        <button
          type="button"
          class="m3-tab-item {activeTab === 'nav' ? 'active' : ''}"
          on:click={() => (activeTab = 'nav')}
        >
          <span class="material-symbols-outlined tab-icon">navigation</span>
          <span class="tab-label">{$t.settings.navTab}</span>
        </button>

        <button
          type="button"
          class="m3-tab-item {activeTab === 'ble' ? 'active' : ''}"
          on:click={() => (activeTab = 'ble')}
        >
          <span class="material-symbols-outlined tab-icon">bluetooth</span>
          <span class="tab-label">{$t.settings.bleTab}</span>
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
              <!-- Language Selector -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.language}</span>
                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {$locale === 'id' ? 'selected' : ''}"
                    on:click={() => setLocale('id')}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$locale === 'id' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>{$t.settings.langId}</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$locale === 'en' ? 'selected' : ''}"
                    on:click={() => setLocale('en')}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$locale === 'en' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>{$t.settings.langEn}</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- App Theme (Light / Dark) -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.appTheme}</span>
                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {$appTheme === 'dark' ? 'selected' : ''}"
                    on:click={() => appTheme.set('dark')}
                  >
                    <span class="material-symbols-outlined segment-icon">dark_mode</span>
                    <span>{$t.settings.darkTheme}</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$appTheme === 'light' ? 'selected' : ''}"
                    on:click={() => appTheme.set('light')}
                  >
                    <span class="material-symbols-outlined segment-icon">light_mode</span>
                    <span>{$t.settings.lightTheme}</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- HUD Color Theme Palette Selector -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.colorPalette}</span>
                <p class="group-helper">{$t.settings.colorPaletteHelper}</p>
                <div class="color-palette-grid">
                  {#each Object.values(HUD_COLOR_PALETTES) as palette}
                    <button
                      type="button"
                      class="palette-chip {($hudConfig.colorTheme || 'white') === palette.id ? 'selected' : ''}"
                      on:click={() => hudConfig.update((c) => ({ ...c, colorTheme: palette.id }))}
                    >
                      <span class="color-dot" style="background-color: {palette.previewColor};"></span>
                      <span class="palette-label">{palette.name}</span>
                    </button>
                  {/each}
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- HUD Shape Segmented Button -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">{$t.settings.boundaryGeo}</span>
                  {#if $bleMetrics.status === 'connected' && $bleMetrics.device?.hardware}
                    <span class="hardware-lock-tag">
                      <span class="material-symbols-outlined" style="font-size: 13px;">lock</span>
                      {$bleMetrics.device.hardware.displayType}
                    </span>
                  {/if}
                </div>
                <p class="group-helper">{$t.settings.boundaryHelper}</p>

                {#if $bleMetrics.status === 'connected' && $bleMetrics.device?.hardware}
                  <div class="m3-hardware-lock-banner">
                    <span class="material-symbols-outlined lock-icon">lock</span>
                    <div class="lock-texts">
                      <span class="lock-title">{$t.settings.hardwareLockedTitle}</span>
                      <span class="lock-desc">{$bleMetrics.device.hardware.displayName}</span>
                    </div>
                  </div>
                {/if}

                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.shape === 'circle' ? 'selected' : ''}"
                    disabled={$bleMetrics.status === 'connected'}
                    on:click={() => setShape('circle')}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.shape === 'circle' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>{$t.settings.circularHud}</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.shape === 'cube' ? 'selected' : ''}"
                    disabled={$bleMetrics.status === 'connected'}
                    on:click={() => setShape('cube')}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.shape === 'cube' ? 'check_circle' : 'crop_square'}
                    </span>
                    <span>{$t.settings.cubeHud}</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Dimension Controls -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.canvasRes}</span>
                {#if $hudConfig.shape === 'circle'}
                  <div class="m3-textfield">
                    <label for="diameter-input">{$t.settings.diameter}</label>
                    <input
                      id="diameter-input"
                      type="number"
                      min="64"
                      max="512"
                      disabled={$bleMetrics.status === 'connected'}
                      bind:value={$hudConfig.diameter}
                      placeholder="240"
                    />
                    <span class="textfield-unit">px</span>
                  </div>
                {:else}
                  <div class="m3-row-fields">
                    <div class="m3-textfield">
                      <label for="width-input">{$t.settings.width}</label>
                      <input
                        id="width-input"
                        type="number"
                        min="64"
                        max="512"
                        disabled={$bleMetrics.status === 'connected'}
                        bind:value={$hudConfig.width}
                        placeholder="240"
                      />
                      <span class="textfield-unit">px</span>
                    </div>
                    <div class="m3-textfield">
                      <label for="height-input">{$t.settings.height}</label>
                      <input
                        id="height-input"
                        type="number"
                        min="64"
                        max="512"
                        disabled={$bleMetrics.status === 'connected'}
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
                  <span class="group-title">{$t.settings.scaleFactor}</span>
                  <span class="m3-tonal-badge">{$hudConfig.scaleFactor.toFixed(2)} px/m</span>
                </div>
                <p class="group-helper">
                  {$t.settings.scaleHelper}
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
                  <span class="group-title">{$t.settings.roadWidth}</span>
                  <span class="m3-tonal-badge">{($hudConfig.roadWidthMeters || 5.0).toFixed(1)} m</span>
                </div>
                <p class="group-helper">
                  {$t.settings.roadWidthHelper}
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
                  <span class="group-title">{$t.settings.arrowSize}</span>
                  <span class="m3-tonal-badge">{$hudConfig.arrowSize || 14} px</span>
                </div>
                <p class="group-helper">
                  {$t.settings.arrowHelper}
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

              <!-- 3D Spatial Perspective (Forward Tilt) Toggle Switch -->
              <div class="m3-toggle-row">
                <div class="toggle-text">
                  <span class="toggle-label">{$t.settings.spatialTilt}</span>
                  <span class="toggle-subtext">{$t.settings.spatialTiltHelper}</span>
                </div>
                <label class="m3-switch">
                  <input
                    type="checkbox"
                    checked={$hudConfig.spatialTilt !== false}
                    on:change={(e) => hudConfig.update((c) => ({ ...c, spatialTilt: e.currentTarget.checked }))}
                  />
                  <span class="slider"></span>
                </label>
              </div>

              {#if $hudConfig.spatialTilt !== false}
                <!-- Tilt Pitch Angle Slider -->
                <div class="m3-form-group" style="margin-top: 12px;">
                  <div class="group-header">
                    <span class="group-title">{$t.settings.tiltAngle}</span>
                    <span class="m3-tonal-badge">{$hudConfig.tiltAngle ?? 45}°</span>
                  </div>
                  <p class="group-helper">
                    {$t.settings.tiltAngleHelper}
                  </p>
                  <div class="m3-slider-row">
                    <span class="slider-bound">0°</span>
                    <input
                      type="range"
                      min="0"
                      max="65"
                      step="5"
                      bind:value={$hudConfig.tiltAngle}
                    />
                    <span class="slider-bound">65°</span>
                  </div>
                </div>
              {/if}
            </div>
          {/if}

          <!-- ========================================================================= -->
          <!-- TAB 2: GUIDANCE & NAVIGATION SETTINGS -->
          <!-- ========================================================================= -->
          {#if activeTab === 'nav'}
            <div class="tab-section">
              <!-- Routing Provider (Google Routes vs OSRM) -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.routingEngine}</span>
                <p class="group-helper">{$t.settings.routingHelper}</p>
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
                <span class="group-title">{$t.settings.travelMode}</span>
                <p class="group-helper">{$t.settings.travelModeHelper}</p>
                <div class="m3-segmented-buttons">
                  <button
                    type="button"
                    class="m3-segment-item {($hudConfig.travelMode ?? 'TWO_WHEELER') === 'TWO_WHEELER' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'TWO_WHEELER' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">two_wheeler</span>
                    <span>{$t.settings.modeMotorcycle}</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.travelMode === 'DRIVE' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'DRIVE' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">directions_car</span>
                    <span>{$t.settings.modeCar}</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.travelMode === 'BICYCLE' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, travelMode: 'BICYCLE' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">pedal_bike</span>
                    <span>{$t.settings.modeBicycle}</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Turn-by-Turn & Lane Guidance Toggle -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">{$t.settings.tbtToggle}</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.showTurnByTurn}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  {$t.settings.tbtToggleHelper}
                </p>
              </div>

              {#if $hudConfig.showTurnByTurn ?? true}
                <!-- TBT Docked Height Proportion Slider -->
                <div class="m3-form-group">
                  <div class="group-header">
                    <span class="group-title">{$t.settings.tbtHeight}</span>
                    <span class="m3-tonal-badge">{$hudConfig.tbtHeightPercent || 22}%</span>
                  </div>
                  <p class="group-helper">
                    {$t.settings.tbtHeightHelper}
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
                    <span class="group-title">{$t.settings.tbtFont}</span>
                    <span class="m3-tonal-badge">{$hudConfig.tbtFontSize || 10} px</span>
                  </div>
                  <p class="group-helper">
                    {$t.settings.tbtFontHelper}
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
                    <span class="group-title">{$t.settings.tbtOpacity}</span>
                    <span class="m3-tonal-badge">{Math.round(($hudConfig.tbtOpacity ?? 0.95) * 100)}%</span>
                  </div>
                  <p class="group-helper">
                    {$t.settings.tbtOpacityHelper}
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
                  <span class="group-title">{$t.settings.intersectionsToggle}</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.showGhostRoads}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  {$t.settings.intersectionsHelper}
                </p>

                {#if $hudConfig.showGhostRoads !== false}
                  <div style="margin-top: 10px;">
                    <span class="group-title" style="font-size: 11px; margin-bottom: 4px; display: block;">{$t.settings.ghostRoadStyle}</span>
                    <p class="group-helper">{$t.settings.ghostRoadStyleHelper}</p>
                    <div class="m3-segmented-buttons">
                      <button
                        type="button"
                        class="m3-segment-item {($hudConfig.ghostRoadStyle || 'solid') === 'solid' ? 'selected' : ''}"
                        on:click={() => hudConfig.update((c) => ({ ...c, ghostRoadStyle: 'solid' }))}
                      >
                        <span class="material-symbols-outlined segment-icon">
                          {($hudConfig.ghostRoadStyle || 'solid') === 'solid' ? 'check_circle' : 'radio_button_unchecked'}
                        </span>
                        <span>{$t.settings.ghostStyleSolid}</span>
                      </button>
                      <button
                        type="button"
                        class="m3-segment-item {$hudConfig.ghostRoadStyle === 'outline' ? 'selected' : ''}"
                        on:click={() => hudConfig.update((c) => ({ ...c, ghostRoadStyle: 'outline' }))}
                      >
                        <span class="material-symbols-outlined segment-icon">
                          {$hudConfig.ghostRoadStyle === 'outline' ? 'check_circle' : 'radio_button_unchecked'}
                        </span>
                        <span>{$t.settings.ghostStyleOutline}</span>
                      </button>
                      <button
                        type="button"
                        class="m3-segment-item {$hudConfig.ghostRoadStyle === 'dashed' ? 'selected' : ''}"
                        on:click={() => hudConfig.update((c) => ({ ...c, ghostRoadStyle: 'dashed' }))}
                      >
                        <span class="material-symbols-outlined segment-icon">
                          {$hudConfig.ghostRoadStyle === 'dashed' ? 'check_circle' : 'radio_button_unchecked'}
                        </span>
                        <span>{$t.settings.ghostStyleDashed}</span>
                      </button>
                    </div>
                  </div>
                {/if}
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
                    <span class="group-title">{$t.settings.kilasConn}</span>
                    <p class="group-helper" style="margin: 0;">
                      {#if $bleMetrics.status === 'connected'}
                        {$t.settings.kilasConnConnected} <strong>{$bleMetrics.device?.name}</strong> ({$bleMetrics.packetsSent} {$t.ble.packetsSent.toLowerCase()})
                      {:else if $bleMetrics.status === 'connecting'}
                        {$t.settings.kilasPairing}
                      {:else if $bleMetrics.status === 'reconnecting'}
                        {$t.settings.kilasReconnecting}
                      {:else if $bleMetrics.status === 'unsupported'}
                        {$t.settings.kilasUnsupported}
                      {:else}
                        {$t.settings.kilasDisconnected}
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
                      <span>{$t.ble.disconnect}</span>
                    </button>
                  {:else if $bleMetrics.status !== 'unsupported'}
                    <button
                      type="button"
                      class="m3-button m3-button-filled"
                      style="padding: 6px 14px; font-size: 0.8rem; gap: 4px;"
                      on:click={() => bleService.connect()}
                    >
                      <span class="material-symbols-outlined" style="font-size: 16px;">bluetooth_searching</span>
                      <span>{$t.ble.scanConnect}</span>
                    </button>
                  {/if}
                </div>
              </div>
              <div class="m3-divider"></div>

              <!-- System, Firmware & Version Compatibility -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.systemInfoTitle}</span>
                <div class="version-info-card">
                  <div class="version-row">
                    <span class="version-label">{$t.settings.pwaAppVersion}</span>
                    <span class="version-val">v{APP_VERSION}</span>
                  </div>
                  <div class="version-row">
                    <span class="version-label">{$t.settings.targetFwVersion}</span>
                    <span class="version-val">v{TARGET_FIRMWARE_VERSION} (Protocol v{PROTOCOL_VERSION})</span>
                  </div>
                  <div class="version-row">
                    <span class="version-label">{$t.settings.connectedFwVersion}</span>
                    <span class="version-val">
                      {#if $bleMetrics.status === 'connected'}
                        {$bleMetrics.device?.hardware?.firmwareVersion ? `v${$bleMetrics.device.hardware.firmwareVersion}` : 'v1.0.0'}
                      {:else}
                        <span class="muted-text">{$t.settings.notConnected}</span>
                      {/if}
                    </span>
                  </div>
                  <div class="version-row">
                    <span class="version-label">{$t.settings.compatStatus}</span>
                    {#if $bleMetrics.status === 'connected'}
                      <span class="compat-badge success">
                        <span class="material-symbols-outlined" style="font-size: 14px;">check_circle</span>
                        {$t.settings.compatFully}
                      </span>
                    {:else}
                      <span class="compat-badge idle">
                        <span class="material-symbols-outlined" style="font-size: 14px;">info</span>
                        {$t.settings.notConnected}
                      </span>
                    {/if}
                  </div>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Arahin Kilas Screen Brightness Slider -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">{$t.settings.kilasBrightness}</span>
                  <span class="m3-tonal-badge">{$hudConfig.brightness || 100}%</span>
                </div>
                <p class="group-helper">
                  {$t.settings.kilasBrightnessHelper}
                </p>
                <div class="m3-slider-row">
                  <span class="slider-bound">10%</span>
                  <input
                    type="range"
                    min="10"
                    max="100"
                    step="5"
                    bind:value={$hudConfig.brightness}
                  />
                  <span class="slider-bound">100%</span>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- BLE Transmission Architecture (Separate vs Combined) -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.bleArch}</span>
                <p class="group-helper">
                  {$t.settings.bleArchHelper}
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
                    <span>{$t.settings.ble3x}</span>
                  </button>
                  <button
                    type="button"
                    class="m3-segment-item {$hudConfig.bleMode === 'combined' ? 'selected' : ''}"
                    on:click={() => hudConfig.update((c) => ({ ...c, bleMode: 'combined' }))}
                  >
                    <span class="material-symbols-outlined segment-icon">
                      {$hudConfig.bleMode === 'combined' ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                    <span>{$t.settings.ble1x}</span>
                  </button>
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- BLE Refresh Rate -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.bleRefreshRate}</span>
                <p class="group-helper">
                  {$t.settings.bleRefreshRateHelper}
                </p>
                <div class="m3-segmented-buttons">
                  {#each [10, 15, 20, 30] as const as hz}
                    <button
                      type="button"
                      class="m3-segment-item {($hudConfig.bleRefreshHz ?? 20) === hz ? 'selected' : ''}"
                      on:click={() => hudConfig.update((c) => ({ ...c, bleRefreshHz: hz }))}
                    >
                      <span>{hz} Hz</span>
                    </button>
                  {/each}
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Screen Orientation -->
              <div class="m3-form-group">
                <span class="group-title">{$t.settings.displayOrientation}</span>
                <p class="group-helper">
                  {$t.settings.displayOrientationHelper}
                </p>
                <div class="m3-segmented-buttons">
                  {#each [0, 90, 180, 270] as const as deg}
                    <button
                      type="button"
                      class="m3-segment-item {($hudConfig.displayRotation ?? 0) === deg ? 'selected' : ''}"
                      on:click={() => hudConfig.update((c) => ({ ...c, displayRotation: deg }))}
                    >
                      <span>{deg}°</span>
                    </button>
                  {/each}
                </div>
              </div>

              <div class="m3-divider"></div>

              <!-- Pre-calculated Delta & Simplified Path Vertices -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">{$t.settings.ultraComp}</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.bleCompression}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  {$t.settings.ultraCompHelper}
                </p>
              </div>

              <div class="m3-divider"></div>

              <!-- Spatial Deadband Throttling Toggle -->
              <div class="m3-form-group">
                <div class="group-header">
                  <span class="group-title">{$t.settings.deadband}</span>
                  <label class="m3-switch">
                    <input
                      type="checkbox"
                      bind:checked={$hudConfig.bleDeadband}
                    />
                    <span class="switch-slider"></span>
                  </label>
                </div>
                <p class="group-helper">
                  {$t.settings.deadbandHelper}
                </p>
              </div>

              <div class="m3-divider"></div>

              <!-- Firmware Flasher & USB Update Link -->
              <div class="m3-form-group">
                <div class="flasher-promo-box">
                  <div class="promo-left">
                    <span class="material-symbols-outlined promo-icon">bolt</span>
                    <div class="promo-texts">
                      <span class="promo-title">{$t.flasher.settingsLinkTitle}</span>
                      <span class="promo-desc">{$t.flasher.settingsLinkDesc}</span>
                    </div>
                  </div>
                  <a href="/flash" class="m3-button m3-button-filled promo-link" on:click={onClose}>
                    <span>{$t.flasher.openFlasherBtn}</span>
                    <span class="material-symbols-outlined" style="font-size: 16px;">open_in_new</span>
                  </a>
                </div>
              </div>
            </div>
          {/if}
        </div>

        <!-- Right Column: Live Mini HUD Preview -->
        <div class="m3-preview-col">
          <div class="preview-header">
            <span class="material-symbols-outlined preview-icon">visibility</span>
            <span>{$t.hud.opticsPreview}</span>
          </div>
          <div class="preview-wrapper">
            <HudCanvas isDummyPreview={true} />
          </div>
          <p class="preview-hint">
            {$t.hud.opticsPreview}
          </p>
        </div>
      </div>

      <div class="m3-dialog-actions">
        <button class="m3-btn-filled" on:click={onClose}>{$t.settings.done}</button>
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

  /* Color Palette Grid */
  .color-palette-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 8px;
    margin-top: 4px;
  }

  .palette-chip {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    background-color: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .palette-chip:hover {
    background-color: var(--md-sys-color-surface-container-high);
    border-color: var(--md-sys-color-outline);
  }

  .palette-chip.selected {
    background-color: var(--md-sys-color-primary-container);
    border-color: var(--md-sys-color-primary);
  }

  .color-dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    border: 1px solid rgba(0, 0, 0, 0.4);
    box-shadow: 0 0 6px rgba(0, 0, 0, 0.3);
    flex-shrink: 0;
  }

  .palette-label {
    font-size: 11px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .palette-chip.selected .palette-label {
    color: var(--md-sys-color-on-primary-container);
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

  .m3-hardware-lock-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    background: rgba(16, 185, 129, 0.08);
    border: 1px solid rgba(16, 185, 129, 0.25);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
    margin-bottom: 8px;
  }

  .lock-icon {
    color: #10b981;
    font-size: 20px;
  }

  .lock-texts {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .lock-title {
    font-size: 0.82rem;
    font-weight: 700;
    color: #10b981;
  }

  .lock-desc {
    font-size: 0.74rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .hardware-lock-tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
    font-size: 0.72rem;
    font-weight: 800;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
  }

  .version-info-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 4px;
  }

  .version-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 0.82rem;
  }

  .version-label {
    color: var(--md-sys-color-on-surface-variant);
    font-weight: 500;
  }

  .version-val {
    color: var(--md-sys-color-on-surface);
    font-weight: 700;
    font-family: monospace;
  }

  .compat-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
    font-size: 0.75rem;
    font-weight: 700;
  }

  .compat-badge.success {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .compat-badge.idle {
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
  }

  .muted-text {
    color: var(--md-sys-color-outline);
    font-weight: 500;
  }

  .flasher-promo-box {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-primary);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 14px;
  }

  .promo-left {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
  }

  .promo-icon {
    font-size: 28px;
    color: var(--md-sys-color-primary);
  }

  .promo-texts {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .promo-title {
    font-size: 0.9rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .promo-desc {
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .promo-link {
    text-decoration: none;
    padding: 8px 14px;
    font-size: 0.8rem;
    font-weight: 700;
    gap: 4px;
    white-space: nowrap;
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
    .flasher-promo-box {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }

    .promo-link {
      justify-content: center;
    }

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
