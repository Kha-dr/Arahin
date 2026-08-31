<script lang="ts">
  import { spatialResult } from '../stores/spatialStore';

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
    const bytes = $spatialResult.binaryData;
    const text = viewMode === 'hex' ? toHexString(bytes) : toDecString(bytes);
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      setTimeout(() => (copied = false), 1500);
    } catch {
      // fallback
    }
  }
</script>

<div class="m3-card inspector-card">
  <div class="inspector-header">
    <div class="header-left">
      <span class="material-symbols-outlined inspector-icon">data_array</span>
      <span class="m3-card-title">HUD Binary Byte Stream</span>
      <span class="byte-badge">{$spatialResult.binaryData.length} B</span>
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

      <button class="m3-tonal-chip" on:click={copyBinary} title="Copy byte stream">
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

      <div class="legend-row">
        <span>Packet: <code>[X1, Y1, X2, Y2, ...]</code></span>
        <span>Format: <code>Uint8Array</code></span>
        <span>HUD Center: <code>(120, 120)</code></span>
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
    gap: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .code-surface {
    background: var(--md-sys-color-surface-container-lowest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
    max-height: 120px;
    overflow-y: auto;
  }

  code {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 11px;
    color: var(--md-sys-color-primary);
    word-break: break-all;
    line-height: 1.6;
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
  }

  .legend-row code {
    color: var(--hud-compass-cyan);
    font-size: 9px;
  }
</style>
