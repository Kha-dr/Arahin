<script lang="ts">
  import { onMount } from 'svelte';
  import { t } from '$lib/stores/localeStore';
  import { appTheme, toggleTheme } from '$lib/stores/themeStore';
  import { APP_VERSION, PROTOCOL_VERSION, TARGET_FIRMWARE_VERSION, FIRMWARE_RELEASE_INFO } from '$lib/config/versionConfig';

  interface DisplayPreset {
    id: string;
    name: string;
    description: string;
    shape: 'circle' | 'cube';
    resolution: string;
    driver: string;
    icon: string;
  }

  const presets: DisplayPreset[] = [
    {
      id: 'gc9a01_round',
      name: '1.28" Circular GC9A01 LCD',
      description: 'SPI 240×240 High-Contrast Round Display (Recommended for motorcycle handlebar HUD).',
      shape: 'circle',
      resolution: '240×240',
      driver: 'GC9A01 (SPI)',
      icon: 'radio_button_unchecked'
    },
    {
      id: 'gc9a01_touch',
      name: '1.28" Circular GC9A01 + CST816S Touch',
      description: 'SPI 240×240 Round Display with Capacitive Touch (Look-Ahead Scrubbing, TBT Toggle & Double-Tap Re-center).',
      shape: 'circle',
      resolution: '240×240',
      driver: 'GC9A01 (SPI) + CST816S (I2C)',
      icon: 'touch_app'
    },
    {
      id: 'ssd1306_oled',
      name: '0.96" / 1.3" SSD1306 / SH1106 OLED',
      description: 'I2C 128×64 Ultra-Low Power Monochrome Display (Compact micro-HUD).',
      shape: 'cube',
      resolution: '128×64',
      driver: 'SSD1306 / SH1106 (I2C)',
      icon: 'crop_square'
    },
    {
      id: 'st7789_rect',
      name: '1.3" / 1.54" ST7789 IPS LCD',
      description: 'SPI 240×240 Full-Color Square Display (High-brightness direct sunlight).',
      shape: 'cube',
      resolution: '240×240',
      driver: 'ST7789 (SPI)',
      icon: 'aspect_ratio'
    }
  ];

  let selectedPreset = presets[0].id;
  let baudRate = 921600;
  let eraseFlash = false;
  let customFile: File | null = null;

  let isSerialSupported = false;
  let isFlashing = false;
  let flashProgress = 0;
  let flashStatus: 'idle' | 'flashing' | 'success' | 'error' = 'idle';
  let terminalLogs: string[] = [];
  import { EspFlasherService } from '$lib/services/EspFlasherService';

  let flasherService: EspFlasherService | null = null;

  onMount(() => {
    isSerialSupported = EspFlasherService.isSupported();
    flasherService = new EspFlasherService();
    addLog('Kilas Arahin Web Serial Flasher initialized.');
    if (!isSerialSupported) {
      addLog('⚠️ Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge on PC/Mac.');
    } else {
      addLog('Ready to connect. Plug your ESP32 via USB and click Connect & Flash.');
    }
  });

  function addLog(msg: string) {
    const time = new Date().toLocaleTimeString();
    terminalLogs = [...terminalLogs, `[${time}] ${msg}`];
  }

  function handleFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      customFile = input.files[0];
      addLog(`Selected custom firmware binary: ${customFile.name} (${(customFile.size / 1024).toFixed(1)} KB)`);
    }
  }

  async function handleStartFlash() {
    if (!isSerialSupported) {
      alert('Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge on PC.');
      return;
    }

    try {
      isFlashing = true;
      flashStatus = 'flashing';
      flashProgress = 0;

      if (!flasherService) {
        flasherService = new EspFlasherService();
      }

      let fileBuffer: ArrayBuffer | undefined = undefined;
      if (customFile) {
        fileBuffer = await customFile.arrayBuffer();
      }

      const result = await flasherService.connectAndFlash({
        baudRate,
        eraseAll: eraseFlash,
        presetId: selectedPreset,
        fileData: fileBuffer,
        onLog: (msg) => {
          addLog(msg);
        },
        onProgress: (fileIndex, written, total) => {
          if (total > 0) {
            flashProgress = Math.min(100, Math.round((written / total) * 100));
          }
        }
      });

      flashProgress = 100;
      addLog(`✨ SUCCESS: Flashed ${result.chipName} (${result.macAddr}) successfully!`);
      addLog('Board is booting and advertising as "Kilas Arahin" over BLE.');
      flashStatus = 'success';
    } catch (err: any) {
      console.warn('[Flasher] Error:', err);
      addLog(`❌ ERROR: ${err.message || 'Flashing interrupted or port closed.'}`);
      flashStatus = 'error';
    } finally {
      isFlashing = false;
      if (flasherService) {
        await flasherService.disconnect();
      }
    }
  }

  function handleClearLogs() {
    terminalLogs = [];
    addLog('Terminal cleared.');
  }
</script>

<svelte:head>
  <title>Kilas Arahin Firmware Flasher (Web Serial)</title>
</svelte:head>

<main class="flasher-page">
  <!-- Top App Bar -->
  <header class="flasher-header">
    <div class="header-left">
      <a href="/" class="m3-icon-button back-btn" title={$t.flasher.backToNav} aria-label={$t.flasher.backToNav}>
        <span class="material-symbols-outlined">arrow_back</span>
      </a>
      <div class="header-titles">
        <h1 class="page-title">{$t.flasher.title}</h1>
        <span class="webserial-chip {isSerialSupported ? 'supported' : 'unsupported'}">
          <span class="material-symbols-outlined" style="font-size: 14px;">
            {isSerialSupported ? 'check_circle' : 'warning'}
          </span>
          {isSerialSupported ? 'Web Serial Ready' : 'Web Serial Unsupported'}
        </span>
      </div>
    </div>

    <div class="header-right">
      <button class="m3-icon-button" on:click={toggleTheme} title="Toggle Theme" aria-label="Toggle Theme">
        <span class="material-symbols-outlined">
          {$appTheme === 'dark' ? 'light_mode' : 'dark_mode'}
        </span>
      </button>
    </div>
  </header>

  <!-- Content Container -->
  <div class="flasher-container">
    <!-- Left Column: Controls & Presets -->
    <div class="flasher-controls-card">
      <div class="card-section">
        <h2 class="section-title">
          <span class="material-symbols-outlined sec-icon">developer_board</span>
          {$t.flasher.selectDisplay}
        </h2>
        <p class="section-desc">
          Select your hardware display module to flash the matching driver and layout.
        </p>

        <!-- Preset Selection Cards -->
        <div class="presets-list">
          {#each presets as preset}
            <!-- svelte-ignore a11y-click-events-have-key-events -->
            <!-- svelte-ignore a11y-no-static-element-interactions -->
            <div
              class="preset-item"
              class:selected={selectedPreset === preset.id}
              on:click={() => (selectedPreset = preset.id)}
            >
              <div class="preset-icon-box">
                <span class="material-symbols-outlined">{preset.icon}</span>
              </div>
              <div class="preset-info">
                <div class="preset-header-row">
                  <span class="preset-name">{preset.name}</span>
                  <div class="preset-tags">
                    <span class="version-tag">v{TARGET_FIRMWARE_VERSION}</span>
                    <span class="res-tag">{preset.resolution}</span>
                  </div>
                </div>
                <span class="preset-desc">{preset.description}</span>
              </div>
            </div>
          {/each}
        </div>
      </div>

      <div class="m3-divider"></div>

      <!-- Flash Parameters -->
      <div class="card-section">
        <div class="param-row">
          <div class="param-group">
            <label for="baud-select" class="param-label">{$t.flasher.baudRate}</label>
            <select id="baud-select" bind:value={baudRate} class="m3-select">
              <option value={921600}>921,600 baud (Fast ~15s)</option>
              <option value={460800}>460,800 baud (Medium)</option>
              <option value={115200}>115,200 baud (Safe Fallback)</option>
            </select>
          </div>

          <label class="m3-checkbox-label">
            <input type="checkbox" bind:checked={eraseFlash} />
            <span>{$t.flasher.eraseFlash}</span>
          </label>
        </div>

        <!-- Custom .bin Upload -->
        <div class="custom-upload-box">
          <label for="bin-upload" class="upload-label">
            <span class="material-symbols-outlined">upload_file</span>
            <span>{customFile ? customFile.name : $t.flasher.customBin}</span>
          </label>
          <input
            id="bin-upload"
            type="file"
            accept=".bin"
            on:change={handleFileChange}
            style="display: none;"
          />
        </div>
      </div>

      <!-- Action Button & Progress -->
      <div class="card-actions">
        <button
          class="m3-button m3-button-filled flash-btn"
          disabled={isFlashing || !isSerialSupported}
          on:click={handleStartFlash}
        >
          <span class="material-symbols-outlined">bolt</span>
          <span>{isFlashing ? $t.flasher.flashing : $t.flasher.connectFlash}</span>
        </button>

        {#if isFlashing || flashProgress > 0}
          <div class="progress-container">
            <div class="progress-bar">
              <div class="progress-fill" style="width: {flashProgress}%;"></div>
            </div>
            <span class="progress-text">{flashProgress}%</span>
          </div>
        {/if}
      </div>
    </div>

    <!-- Right Column: Version Matrix, Terminal Logs & Quick Guide -->
    <div class="flasher-sidebar">
      <!-- Version & Compatibility Matrix Card -->
      <div class="matrix-card">
        <div class="matrix-header">
          <span class="material-symbols-outlined matrix-icon">verified</span>
          <h3 class="matrix-title">{$t.flasher.compatMatrixTitle}</h3>
        </div>
        <div class="matrix-grid">
          <div class="matrix-item">
            <span class="m-label">{$t.flasher.pwaVersionLabel}</span>
            <span class="m-val">v{APP_VERSION}</span>
          </div>
          <div class="matrix-item">
            <span class="m-label">{$t.flasher.firmwareReleaseLabel}</span>
            <span class="m-val highlight">v{TARGET_FIRMWARE_VERSION}</span>
          </div>
          <div class="matrix-item">
            <span class="m-label">{$t.flasher.protocolVersionLabel}</span>
            <span class="m-val">v{PROTOCOL_VERSION}</span>
          </div>
          <div class="matrix-item">
            <span class="m-label">{$t.flasher.supportedBoardsLabel}</span>
            <span class="m-val boards">{FIRMWARE_RELEASE_INFO.targetBoards.join(', ')}</span>
          </div>
        </div>
        
        <div class="matrix-features">
          <span class="features-title">{$t.flasher.releaseChangelog} (v{TARGET_FIRMWARE_VERSION}):</span>
          <ul class="features-list">
            {#each FIRMWARE_RELEASE_INFO.features as feat}
              <li>{feat}</li>
            {/each}
          </ul>
        </div>
      </div>

      <!-- Live Web Serial Terminal -->
      <div class="terminal-card">
        <div class="terminal-header">
          <div class="term-title-group">
            <span class="material-symbols-outlined term-icon">terminal</span>
            <span class="term-title">Serial Console Log</span>
          </div>
          <button class="m3-icon-button mini" on:click={handleClearLogs} title="Clear Terminal">
            <span class="material-symbols-outlined" style="font-size: 16px;">delete_sweep</span>
          </button>
        </div>
        <div class="terminal-body">
          {#each terminalLogs as log}
            <div class="terminal-line">{log}</div>
          {/each}
        </div>
      </div>

      <!-- Quick Step-by-Step Guide -->
      <div class="guide-card">
        <h3 class="guide-title">
          <span class="material-symbols-outlined guide-icon">help</span>
          {$t.flasher.instructionsTitle}
        </h3>
        <ol class="guide-steps">
          <li>{$t.flasher.step1}</li>
          <li>{$t.flasher.step2}</li>
          <li>{$t.flasher.step3}</li>
        </ol>
      </div>
    </div>
  </div>
</main>

<style>
  .flasher-page {
    min-height: 100vh;
    background: var(--md-sys-color-surface);
    color: var(--md-sys-color-on-surface);
    display: flex;
    flex-direction: column;
  }

  .flasher-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 20px;
    background: var(--md-sys-color-surface-container);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .header-titles {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .page-title {
    font-size: 1.15rem;
    font-weight: 700;
    margin: 0;
  }

  .webserial-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 0.72rem;
    font-weight: 800;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
  }

  .webserial-chip.supported {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
  }

  .webserial-chip.unsupported {
    background: rgba(239, 68, 68, 0.15);
    color: #ef4444;
  }

  .flasher-container {
    max-width: 1200px;
    margin: 0 auto;
    padding: 20px 16px;
    width: 100%;
    display: grid;
    grid-template-columns: 1.2fr 1fr;
    gap: 20px;
  }

  .flasher-controls-card {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .section-title {
    font-size: 1rem;
    font-weight: 700;
    margin: 0 0 4px 0;
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--md-sys-color-primary);
  }

  .section-desc {
    font-size: 0.82rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0 0 12px 0;
  }

  .presets-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .preset-item {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 14px;
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: pointer;
    transition: all 0.15s ease;
  }

  .preset-item:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
  }

  .preset-item.selected {
    border-color: var(--md-sys-color-primary);
    background: rgba(0, 229, 255, 0.06);
  }

  .preset-icon-box {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--md-sys-color-surface-container-highest);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .preset-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
  }

  .preset-header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .preset-name {
    font-size: 0.9rem;
    font-weight: 700;
  }

  .preset-tags {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .version-tag {
    font-size: 0.70rem;
    font-weight: 800;
    padding: 1px 6px;
    background: rgba(0, 229, 255, 0.12);
    border-radius: 4px;
    color: var(--md-sys-color-primary);
    font-family: monospace;
  }

  .res-tag {
    font-size: 0.70rem;
    font-weight: 800;
    padding: 1px 6px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: 4px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .preset-desc {
    font-size: 0.76rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-divider {
    height: 1px;
    background: var(--md-sys-color-outline-variant);
    width: 100%;
  }

  .param-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    margin-bottom: 12px;
  }

  .param-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
  }

  .param-label {
    font-size: 0.78rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant);
  }

  .m3-select {
    background: var(--md-sys-color-surface-container);
    color: var(--md-sys-color-on-surface);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 8px 12px;
    font-size: 0.85rem;
    font-family: inherit;
  }

  .m3-checkbox-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    font-weight: 600;
    cursor: pointer;
  }

  .custom-upload-box {
    border: 1px dashed var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px;
    text-align: center;
  }

  .upload-label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    font-weight: 600;
    color: var(--md-sys-color-primary);
    cursor: pointer;
  }

  .card-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .flash-btn {
    width: 100%;
    padding: 12px;
    font-size: 0.95rem;
    font-weight: 700;
    gap: 8px;
    justify-content: center;
  }

  .progress-container {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .progress-bar {
    flex: 1;
    height: 8px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: 4px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background: var(--md-sys-color-primary);
    transition: width 0.3s ease;
  }

  .progress-text {
    font-size: 0.78rem;
    font-weight: 800;
    color: var(--md-sys-color-primary);
  }

  .flasher-sidebar {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .matrix-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-primary);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .matrix-header {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--md-sys-color-primary);
  }

  .matrix-icon {
    font-size: 20px;
  }

  .matrix-title {
    font-size: 0.92rem;
    font-weight: 700;
    margin: 0;
  }

  .matrix-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    background: var(--md-sys-color-surface-container-highest);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
  }

  .matrix-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .m-label {
    font-size: 0.70rem;
    color: var(--md-sys-color-on-surface-variant);
    font-weight: 500;
  }

  .m-val {
    font-size: 0.82rem;
    font-weight: 700;
    font-family: monospace;
    color: var(--md-sys-color-on-surface);
  }

  .m-val.highlight {
    color: var(--md-sys-color-primary);
  }

  .m-val.boards {
    grid-column: span 2;
    font-size: 0.74rem;
    font-family: inherit;
    color: var(--md-sys-color-on-surface-variant);
  }

  .matrix-features {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 0.76rem;
  }

  .features-title {
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .features-list {
    margin: 0;
    padding-left: 16px;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .terminal-card {
    background: #0d1117;
    border: 1px solid #30363d;
    border-radius: var(--md-shape-corner-large);
    display: flex;
    flex-direction: column;
    height: 360px;
    overflow: hidden;
  }

  .terminal-header {
    background: #161b22;
    padding: 8px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid #30363d;
  }

  .term-title-group {
    display: flex;
    align-items: center;
    gap: 6px;
    color: #58a6ff;
    font-size: 0.82rem;
    font-weight: 700;
  }

  .terminal-body {
    padding: 12px;
    overflow-y: auto;
    font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
    font-size: 0.76rem;
    color: #7ee787;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .terminal-line {
    word-break: break-all;
    line-height: 1.4;
  }

  .guide-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 14px 16px;
  }

  .guide-title {
    font-size: 0.9rem;
    font-weight: 700;
    margin: 0 0 8px 0;
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--md-sys-color-primary);
  }

  .guide-steps {
    margin: 0;
    padding-left: 18px;
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    flex-direction: column;
    gap: 6px;
    line-height: 1.4;
  }

  .m3-button {
    border-radius: var(--md-shape-corner-full);
    border: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    font-family: inherit;
  }

  .m3-button-filled {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .m3-button-filled:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .m3-icon-button {
    background: transparent;
    border: none;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    padding: 6px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
  }

  .m3-icon-button.mini {
    padding: 4px;
    color: #8b949e;
  }

  @media (max-width: 768px) {
    .flasher-container {
      grid-template-columns: 1fr;
    }
  }
</style>
