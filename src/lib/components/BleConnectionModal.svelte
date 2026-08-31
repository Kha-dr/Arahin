<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import { bleService } from '../services/BleService';
  import { hudConfig } from '../stores/spatialStore';

  export let isOpen = false;
  export let onClose: () => void;

  const bleMetrics = bleService.metrics;

  let isConnecting = false;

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
          <h2 id="ble-modal-title" class="header-title">ESP32 HUD Bluetooth</h2>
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
                  Connected & Streaming
                {:else if $bleMetrics.status === 'connecting'}
                  Pairing with ESP32...
                {:else if $bleMetrics.status === 'reconnecting'}
                  Reconnecting to HUD...
                {:else if $bleMetrics.status === 'unsupported'}
                  Web Bluetooth Unsupported
                {:else}
                  Disconnected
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
              <span>Disconnect</span>
            </button>
          {:else if $bleMetrics.status !== 'unsupported'}
            <button
              class="m3-button m3-button-filled btn-connect"
              on:click={handleConnect}
              disabled={isConnecting || $bleMetrics.status === 'connecting'}
            >
              <span class="material-symbols-outlined">bluetooth_searching</span>
              <span>{isConnecting ? 'Searching...' : 'Scan & Connect HUD'}</span>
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
            <span class="card-section-title">Live Transmission Metrics</span>
            <div class="stats-grid">
              <div class="stat-item">
                <span class="stat-value">{$bleMetrics.packetsSent}</span>
                <span class="stat-name">Packets Sent</span>
              </div>
              <div class="stat-item">
                <span class="stat-value">{($bleMetrics.bytesSent / 1024).toFixed(1)} KB</span>
                <span class="stat-name">Data Transferred</span>
              </div>
              <div class="stat-item">
                <span class="stat-value">{$hudConfig.bleMode === 'combined' ? '1x Frame' : '3x GATT'}</span>
                <span class="stat-name">Dispatch Mode</span>
              </div>
              <div class="stat-item">
                <span class="stat-value">{$hudConfig.bleCompression ? 'Ultra (4-bit)' : 'Standard'}</span>
                <span class="stat-name">Compression</span>
              </div>
            </div>
          </div>
        {/if}

        <!-- COMPATIBILITY & QUICK INSTRUCTIONS -->
        <div class="m3-card info-card">
          <span class="card-section-title">Bluetooth Quick Guide</span>
          <ul class="guide-list">
            <li>
              <span class="material-symbols-outlined guide-icon">power</span>
              <span>Turn on your ESP32 HUD display (advertising as <strong>Arahin HUD</strong>).</span>
            </li>
            <li>
              <span class="material-symbols-outlined guide-icon">devices</span>
              <span>Click <strong>Scan & Connect HUD</strong> and select your device from the browser popup.</span>
            </li>
            <li>
              <span class="material-symbols-outlined guide-icon">smartphone</span>
              <span><strong>Android & PC:</strong> Supported natively in Google Chrome & Edge over HTTPS.</span>
            </li>
            <li>
              <span class="material-symbols-outlined guide-icon">apple</span>
              <span><strong>iPhone / iOS:</strong> Web Bluetooth requires the free <strong>Bluefy</strong> browser.</span>
            </li>
          </ul>
        </div>
      </div>

      <!-- Modal Footer -->
      <footer class="m3-modal-footer">
        <button class="m3-button m3-button-text" on:click={onClose}>
          Done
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
</style>
