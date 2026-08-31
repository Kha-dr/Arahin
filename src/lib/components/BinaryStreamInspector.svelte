<script lang="ts">
  import { spatialResult, bleTbtPacket, activeTbtGuidance } from '../stores/spatialStore';

  let viewMode: 'hex' | 'dec' = 'hex';
  let isExpanded = false;
  let copied = false;

  function toHexString(bytes: Uint8Array): string {
    const hex: string[] = [];
    for (let i = 0; i < bytes.length; i++) {
      hex.push(bytes[i].toString(16).padStart(2, '0').toUpperCase());
    }
    return hex.join(' ');
  }

  function toDecString(bytes: Uint8Array): string {
    const pairs: string[] = [];
    for (let i = 0; i < bytes.length; i += 2) {
      if (i + 1 < bytes.length) {
        pairs.push(`(${bytes[i]}, ${bytes[i + 1]})`);
      } else {
        pairs.push(`(${bytes[i]})`);
      }
    }
    return pairs.join(' ');
  }

  async function copyBinary() {
    const vectorBytes = $spatialResult.binaryData;
    const tbtBytes = $bleTbtPacket;
    const combined = new Uint8Array(vectorBytes.length + tbtBytes.length);
    combined.set(vectorBytes, 0);
    combined.set(tbtBytes, vectorBytes.length);

    const text = viewMode === 'hex' ? toHexString(combined) : toDecString(combined);
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // fallback
    }
  }

  $: totalBytes = $spatialResult.binaryData.length + $bleTbtPacket.length;
</script>

<div class="m3-card inspector-card">
  <div class="inspector-header">
    <div class="header-left">
      <span class="material-symbols-outlined inspector-icon">bluetooth</span>
      <span class="m3-card-title">HUD BLE Binary Stream</span>
      <span class="byte-badge">{totalBytes} B</span>
    </div>

    <div class="header-actions">
      <!-- M3 Mode Toggle -->
      <div class="m3-toggle-group">
        <button
          class={viewMode === 'hex' ? 'active' : ''}
          on:click={() => (viewMode = 'hex')}
        >
          HEX
        </button>
        <button
          class={viewMode === 'dec' ? 'active' : ''}
          on:click={() => (viewMode = 'dec')}
        >
          DEC
        </button>
      </div>

      <button class="m3-tonal-chip" on:click={copyBinary} title="Copy combined BLE byte stream">
        <span class="material-symbols-outlined chip-icon">
          {copied ? 'check' : 'content_copy'}
        </span>
        <span>{copied ? 'COPIED' : 'COPY'}</span>
      </button>

      <button class="m3-icon-toggle" on:click={() => (isExpanded = !isExpanded)}>
        <span class="material-symbols-outlined">
          {isExpanded ? 'expand_less' : 'expand_more'}
        </span>
      </button>
    </div>
  </div>

  {#if isExpanded}
    <div class="inspector-body">
      <!-- 1. Route Vector Stream -->
      <div class="stream-section">
        <div class="section-title-row">
          <span class="section-label">1. VECTOR ROAD STREAM</span>
          <span class="section-badge">{$spatialResult.binaryData.length} Bytes</span>
        </div>
        {#if $spatialResult.binaryData.length === 0}
          <div class="empty-state">No route nodes inside current HUD viewport.</div>
        {:else}
          <div class="code-surface">
            {#if viewMode === 'hex'}
              <code>{toHexString($spatialResult.binaryData)}</code>
            {:else}
              <code>{toDecString($spatialResult.binaryData)}</code>
            {/if}
          </div>
        {/if}
      </div>

      <!-- 2. Turn-by-Turn & Lane Minimal BLE Packet -->
      <div class="stream-section">
        <div class="section-title-row">
          <span class="section-label">2. TBT & LANE GUIDANCE PACKET</span>
          <span class="section-badge">{$bleTbtPacket.length} Bytes</span>
        </div>
        <div class="code-surface tbt-surface">
          {#if viewMode === 'hex'}
            <code>{toHexString($bleTbtPacket)}</code>
          {:else}
            <code>{Array.from($bleTbtPacket).join(', ')}</code>
          {/if}
        </div>
        {#if $activeTbtGuidance.currentStep}
          <div class="tbt-meta">
            <span>Opcode: <code>0x{$bleTbtPacket[0]?.toString(16).padStart(2, '0').toUpperCase()}</code> ({$activeTbtGuidance.currentStep.maneuver})</span>
            <span>Dist: <code>{$activeTbtGuidance.distanceToManeuverMeters}m</code></span>
            <span>Lanes: <code>0b{$bleTbtPacket[3]?.toString(2).padStart(8, '0')}</code></span>
          </div>
        {/if}
      </div>

      <div class="legend-row">
        <span>Vector: <code>[X1, Y1, X2, Y2, ...]</code></span>
        <span>TBT: <code>[Opcode, DistHigh, DistLow, LaneMask, Len, RoadName]</code></span>
        <span>BLE MTU: <code>&lt; 32B (Single Packet)</code></span>
      </div>
    </div>
  {/if}
</div>

<style>
  .inspector-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: var(--md-elevation-1);
  }

  .inspector-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .inspector-icon {
    font-size: 20px;
    color: var(--md-sys-color-primary);
  }

  .m3-card-title {
    font-size: 13px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
  }

  .byte-badge {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .m3-toggle-group {
    display: flex;
    background: var(--md-sys-color-surface-container-high);
    border-radius: var(--md-shape-corner-small);
    padding: 2px;
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .m3-toggle-group button {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    padding: 3px 8px;
    border-radius: var(--md-shape-corner-extra-small);
    color: var(--md-sys-color-on-surface-variant);
    transition: all 0.2s;
  }

  .m3-toggle-group button.active {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .m3-tonal-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: var(--md-shape-corner-small);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    color: var(--md-sys-color-on-surface);
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 10px;
    font-weight: 700;
    transition: all 0.2s;
  }

  .m3-tonal-chip:hover {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .chip-icon {
    font-size: 14px;
  }

  .m3-icon-toggle {
    width: 28px;
    height: 28px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
  }

  .m3-icon-toggle:hover {
    background: var(--md-sys-color-surface-container-highest);
  }

  .inspector-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .stream-section {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .section-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .section-label {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface-variant);
    letter-spacing: 0.5px;
  }

  .section-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--hud-telemetry-blue, #38bdf8);
    font-weight: 600;
  }

  .code-surface {
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 8px 10px;
    max-height: 100px;
    overflow-y: auto;
  }

  code {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-primary);
    word-break: break-all;
    line-height: 1.6;
  }

  .tbt-surface code {
    color: var(--hud-compass-cyan, #00e676);
  }

  .tbt-meta {
    display: flex;
    gap: 10px;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-outline);
  }

  .tbt-meta code {
    font-size: 9px;
    color: var(--md-sys-color-on-surface);
  }

  .empty-state {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-outline);
    font-style: italic;
    padding: 6px 0;
  }

  .legend-row {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    color: var(--md-sys-color-outline);
    padding-top: 4px;
    border-top: 1px dashed var(--md-sys-color-outline-variant);
  }

  .legend-row code {
    color: var(--hud-compass-cyan);
    font-size: 9px;
  }
</style>
