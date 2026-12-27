<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import { bleService } from '../services/BleService';
  import { hudConfig } from '../stores/spatialStore';
  import { t } from '../stores/localeStore';

  export let isOpen = false;
  export let onClose: () => void;

  const bleMetrics = bleService.metrics;
  const otaState = bleService.otaState;

  let isConnecting = false;
  let otaFileInput: HTMLInputElement | null = null;

  $: isOtaTransferring =
    $otaState.phase === 'downloading' ||
    $otaState.phase === 'flashing' ||
    $otaState.phase === 'verifying' ||
    $otaState.phase === 'rebooting';

  async function handleConnect() {
    isConnecting = true;
    try {
      await bleService.connect();
    } finally {
      isConnecting = false;
    }
  }

  async function handleDisconnect() {
    await bleService.disconnect();
  }

  async function handleStartOta() {
    await bleService.startOtaUpdate();
  }

  function handlePickLocalBin() {
    otaFileInput?.click();
  }

  async function handleLocalBinSelected(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) {
      await bleService.startOtaUpdate(file);
    }
  }

  async function handleAbortOta() {
    await bleService.abortOtaUpdate();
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
  <div class="m3-modal-backdrop" transition:fade={{ duration: 150 }} on:click={onClose} role="presentation">
    <div
      class="m3-modal-surface"
      transition:scale={{ duration: 200, start: 0.95 }}
      on:click|stopPropagation
      role="dialog"
      aria-modal="true"
      aria-labelledby="ble-modal-title"
      tabindex="-1"
    >
      <!-- Modal Header -->
      <header class="m3-modal-header">
        <div class="header-title-group">
          <span class="material-symbols-outlined header-icon">bluetooth</span>
          <h2 id="ble-modal-title" class="header-title">{$t.ble.modalTitle}</h2>
        </div>
        <button class="m3-icon-button" on:click={onClose} aria-label="Close Bluetooth Dialog">
          <span class="material-symbols-outlined">close</span>
        </button>
      </header>

      <!-- Modal Content Body -->
      <div class="m3-modal-body">
        <!-- STATUS CARD -->
        <div class="status-card status-{$bleMetrics.status}">
          <div class="status-indicator">
            <span class="pulse-dot"></span>
            <div class="status-text-group">
              <span class="status-label">
                {#if $bleMetrics.status === 'connected'}
                  {$t.ble.connected} & Streaming
                {:else if $bleMetrics.status === 'connecting'}
                  {$t.ble.pairing}
                {:else if $bleMetrics.status === 'reconnecting'}
                  {$t.ble.reconnecting}
                {:else if $bleMetrics.status === 'unsupported'}
                  {$t.ble.unsupported}
                {:else}
                  {$t.ble.disconnected}
                {/if}
              </span>
              {#if $bleMetrics.device}
                <span class="device-name">{$bleMetrics.device.name}</span>
              {/if}
            </div>
          </div>

          {#if $bleMetrics.status === 'connected'}
            <button class="m3-button m3-button-tonal btn-disconnect" on:click={handleDisconnect}>
              <span class="material-symbols-outlined">bluetooth_disabled</span>
              <span>{$t.ble.disconnect}</span>
            </button>
          {:else if $bleMetrics.status !== 'unsupported'}
            <button
              class="m3-button m3-button-filled btn-connect"
              on:click={handleConnect}
              disabled={isConnecting || $bleMetrics.status === 'connecting'}
            >
              <span class="material-symbols-outlined">bluetooth_searching</span>
              <span>{isConnecting ? $t.ble.searching : $t.ble.scanConnect}</span>
            </button>
          {/if}
        </div>

        {#if $bleMetrics.lastError}
          <div class="error-banner">
            <span class="material-symbols-outlined">error</span>
            <span>{$bleMetrics.lastError}</span>
          </div>
        {/if}

        <!-- METRICS & TELEMETRY STREAM INFO -->
        {#if $bleMetrics.status === 'connected'}
          <div class="m3-card stats-card">
            <span class="card-section-title">{$t.ble.liveMetrics}</span>
            <div class="stats-grid">
              <div class="stat-item">
                <span class="stat-value">{$bleMetrics.packetsSent}</span>
                <span class="stat-name">{$t.ble.packetsSent}</span>
              </div>
              <div class="stat-item">
                <span class="stat-value">{($bleMetrics.bytesSent / 1024).toFixed(1)} KB</span>
                <span class="stat-name">{$t.ble.dataTransferred}</span>
              </div>
              <div class="stat-item">
                <span class="stat-value">{$hudConfig.bleMode === 'combined' ? '1x Frame' : '3x GATT'}</span>
                <span class="stat-name">{$t.ble.dispatchMode}</span>
              </div>
              <div class="stat-item">
                <span class="stat-value">{$hudConfig.bleCompression ? 'Ultra (4-bit)' : 'Standard'}</span>
                <span class="stat-name">{$t.ble.compression}</span>
              </div>
            </div>
          </div>

          <!-- WIRELESS FIRMWARE OTA CARD -->
          <div class="m3-card ota-card">
            <div class="ota-header">
              <span class="card-section-title">{$t.ble.ota.title}</span>
              {#if !$otaState.supported}
                <span class="ota-badge ota-badge-muted">{$t.ble.ota.unsupported}</span>
              {:else if $otaState.phase === 'checking'}
                <span class="ota-badge ota-badge-muted">{$t.ble.ota.checking}</span>
              {:else if $otaState.phase === 'done'}
                <span class="ota-badge ota-badge-ok">{$t.ble.ota.done}</span>
              {:else if $otaState.updateAvailable}
                <span class="ota-badge ota-badge-update">{$t.ble.ota.updateAvailable}</span>
              {:else}
                <span class="ota-badge ota-badge-ok">{$t.ble.ota.upToDate}</span>
              {/if}
            </div>

            <div class="ota-version-row">
              <span class="ota-version-item">
                {$t.ble.ota.currentVersion}:
                <strong>{$otaState.currentVersion ? `v${$otaState.currentVersion}` : '—'}</strong>
              </span>
              {#if $otaState.supported && $otaState.latestVersion}
                <span class="ota-version-item">
                  {$t.ble.ota.latestVersion}:
                  <strong>v{$otaState.latestVersion}</strong>
                </span>
              {/if}
            </div>

            {#if $otaState.error}
              <div class="error-banner ota-error">
                <span class="material-symbols-outlined">error</span>
                <span>{$otaState.error}</span>
              </div>
            {/if}

            {#if $otaState.supported}
              {#if isOtaTransferring}
                <div class="ota-progress-block">
                  <div class="ota-progress-meta">
                    <span class="ota-phase-label">
                      {#if $otaState.phase === 'downloading'}
                        {$t.ble.ota.flashing}
                      {:else if $otaState.phase === 'flashing'}
                        {$t.ble.ota.flashing}
                      {:else if $otaState.phase === 'verifying'}
                        {$t.ble.ota.verifying}
                      {:else if $otaState.phase === 'rebooting'}
                        {$t.ble.ota.rebooting}
                      {/if}
                    </span>
                    <span class="ota-progress-stats">
                      {$otaState.percent}%{#if $otaState.speedKbps > 0} · {$otaState.speedKbps} KB/s{/if}
                    </span>
                  </div>
                  <div class="ota-progress-track">
                    <div class="ota-progress-fill" style="width: {$otaState.percent}%"></div>
                  </div>
                  {#if $otaState.phase !== 'rebooting'}
                    <div class="ota-actions">
                      <button class="m3-button m3-button-tonal ota-btn-sm" on:click={handleAbortOta}>
                        <span class="material-symbols-outlined">close</span>
                        <span>{$t.ble.ota.cancel}</span>
                      </button>
                    </div>
                  {/if}
                </div>
              {:else}
                <div class="ota-actions">
                  <button
                    class="m3-button m3-button-filled ota-btn-sm"
                    on:click={handleStartOta}
                    disabled={$otaState.phase === 'checking' || !$otaState.latestVersion}
                  >
                    <span class="material-symbols-outlined">system_update</span>
                    <span>{$t.ble.ota.startUpdate}</span>
                  </button>
                  <button
                    class="m3-button m3-button-text ota-btn-sm"
                    on:click={handlePickLocalBin}
                    disabled={$otaState.phase === 'checking'}
                  >
                    <span class="material-symbols-outlined">upload_file</span>
                    <span>{$t.ble.ota.flashLocalBin}</span>
                  </button>
                  <input
                    bind:this={otaFileInput}
                    type="file"
                    accept=".bin"
                    class="ota-file-input"
                    on:change={handleLocalBinSelected}
                  />
                </div>
              {/if}
            {/if}
          </div>
        {/if}

        <!-- COMPATIBILITY & QUICK INSTRUCTIONS -->
        <div class="m3-card info-card">
          <span class="card-section-title">{$t.ble.quickGuide}</span>
          <ul class="guide-list">
            <li>
              <span class="material-symbols-outlined guide-icon">power</span>
              <span>{$t.ble.guideTurnOn}</span>
            </li>
            <li>
              <span class="material-symbols-outlined guide-icon">devices</span>
              <span>{$t.ble.guideScan}</span>
            </li>
            <li>
              <span class="material-symbols-outlined guide-icon">smartphone</span>
              <span>{$t.ble.guideAndroid}</span>
            </li>
            <li>
              <span class="material-symbols-outlined guide-icon">apple</span>
              <span>{$t.ble.guideIos}</span>
            </li>
          </ul>
        </div>
      </div>

      <!-- Modal Footer -->
      <footer class="m3-modal-footer">
        <button class="m3-button m3-button-text" on:click={onClose}>
          {$t.settings.done}
        </button>
      </footer>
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
    max-width: 480px;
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
    font-size: 1.15rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface, #f8fafc);
    margin: 0;
  }

  .m3-modal-body {
    padding: 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  /* Status Card */
  .status-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 18px;
    border-radius: 16px;
    border: 1px solid transparent;
    gap: 12px;
  }

  .status-card.status-disconnected {
    background: rgba(100, 116, 139, 0.12);
    border-color: rgba(100, 116, 139, 0.3);
  }

  .status-card.status-connected {
    background: rgba(16, 185, 129, 0.12);
    border-color: rgba(16, 185, 129, 0.4);
  }

  .status-card.status-connecting,
  .status-card.status-reconnecting {
    background: rgba(245, 158, 11, 0.12);
    border-color: rgba(245, 158, 11, 0.4);
  }

  .status-card.status-unsupported,
  .status-card.status-error {
    background: rgba(239, 68, 68, 0.12);
    border-color: rgba(239, 68, 68, 0.4);
  }

  .status-indicator {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .pulse-dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #94a3b8;
    flex-shrink: 0;
  }

  .status-connected .pulse-dot {
    background: #10b981;
    box-shadow: 0 0 10px #10b981;
  }

  .status-connecting .pulse-dot,
  .status-reconnecting .pulse-dot {
    background: #f59e0b;
    animation: pulse-anim 1.2s infinite ease-in-out;
  }

  @keyframes pulse-anim {
    0%, 100% { transform: scale(1); opacity: 1; }
    50% { transform: scale(1.4); opacity: 0.6; }
  }

  .status-text-group {
    display: flex;
    flex-direction: column;
  }

  .status-label {
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .device-name {
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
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

  /* Cards */
  .m3-card {
    background: var(--md-sys-color-surface-container-high, #0f172a);
    border: 1px solid var(--md-sys-color-outline-variant, #334155);
    border-radius: 16px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .card-section-title {
    font-size: 0.85rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--md-sys-color-primary, #38bdf8);
  }

  .stats-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .stat-item {
    background: var(--md-sys-color-surface-container, #1e293b);
    padding: 10px 12px;
    border-radius: 12px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .stat-value {
    font-size: 1.1rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface, #f8fafc);
    font-variant-numeric: tabular-nums;
  }

  .stat-name {
    font-size: 0.72rem;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
  }

  .guide-list {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .guide-list li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    font-size: 0.84rem;
    color: var(--md-sys-color-on-surface-variant, #cbd5e1);
    line-height: 1.35;
  }

  .guide-icon {
    font-size: 18px;
    color: var(--md-sys-color-primary, #38bdf8);
    flex-shrink: 0;
    margin-top: 1px;
  }

  .m3-modal-footer {
    display: flex;
    justify-content: flex-end;
    padding: 12px 20px;
    border-top: 1px solid var(--md-sys-color-outline-variant, #334155);
  }

  /* Buttons */
  .m3-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 10px 18px;
    border-radius: 9999px;
    font-size: 0.88rem;
    font-weight: 600;
    cursor: pointer;
    border: none;
    transition: all 0.15s ease;
  }

  .m3-button-filled {
    background: var(--md-sys-color-primary, #38bdf8);
    color: #0f172a;
  }

  .m3-button-filled:hover:not(:disabled) {
    filter: brightness(1.1);
  }

  .m3-button-tonal {
    background: var(--md-sys-color-surface-container-highest, #334155);
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .m3-button-text {
    background: transparent;
    color: var(--md-sys-color-primary, #38bdf8);
  }

  .m3-icon-button {
    background: transparent;
    border: none;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    cursor: pointer;
    border-radius: 50%;
    width: 36px;
    height: 36px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .m3-icon-button:hover {
    background: rgba(255, 255, 255, 0.08);
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  /* Wireless OTA Card */
  .ota-card {
    gap: 10px;
  }

  .ota-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .ota-badge {
    font-size: 0.72rem;
    font-weight: 600;
    padding: 3px 9px;
    border-radius: 9999px;
  }

  .ota-badge-update {
    background: rgba(56, 189, 248, 0.18);
    color: #38bdf8;
    border: 1px solid rgba(56, 189, 248, 0.35);
  }

  .ota-badge-ok {
    background: rgba(16, 185, 129, 0.16);
    color: #34d399;
    border: 1px solid rgba(16, 185, 129, 0.35);
  }

  .ota-badge-muted {
    background: rgba(148, 163, 184, 0.15);
    color: #94a3b8;
    border: 1px solid rgba(148, 163, 184, 0.25);
  }

  .ota-version-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    font-size: 0.82rem;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    flex-wrap: wrap;
  }

  .ota-version-item strong {
    color: var(--md-sys-color-on-surface, #f8fafc);
    font-variant-numeric: tabular-nums;
  }

  .ota-error {
    padding: 8px 10px;
    font-size: 0.78rem;
  }

  .ota-progress-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .ota-progress-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .ota-progress-stats {
    font-variant-numeric: tabular-nums;
    color: var(--md-sys-color-primary, #38bdf8);
    font-weight: 600;
  }

  .ota-progress-track {
    width: 100%;
    height: 8px;
    border-radius: 9999px;
    background: var(--md-sys-color-surface-container, #1e293b);
    overflow: hidden;
  }

  .ota-progress-fill {
    height: 100%;
    background: var(--md-sys-color-primary, #38bdf8);
    border-radius: 9999px;
    transition: width 0.15s ease;
  }

  .ota-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .ota-btn-sm {
    padding: 7px 14px;
    font-size: 0.82rem;
  }

  .ota-btn-sm .material-symbols-outlined {
    font-size: 18px;
  }

  .ota-btn-sm:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .ota-file-input {
    display: none;
  }
</style>
