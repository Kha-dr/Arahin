<script lang="ts">
  import { onMount } from 'svelte';
  import {
    telemetry,
    isLoadingRoute,
    routeError,
    resolveAndLoadRoute,
    loadGpxRoute
  } from '../stores/spatialStore';
  import { t } from '../stores/localeStore';

  let inputQuery = '';
  let fileInputElement: HTMLInputElement;

  async function handleSearch() {
    if (!inputQuery.trim()) return;
    // Uses real GPS hardware location automatically
    await resolveAndLoadRoute(inputQuery.trim(), $telemetry.currentLocation);
  }

  async function handlePasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        inputQuery = text;
        await resolveAndLoadRoute(text.trim(), $telemetry.currentLocation);
      }
    } catch (err) {
      console.warn('Clipboard read permission denied or unavailable:', err);
    }
  }

  async function handleGpxFileSelect(event: Event) {
    const target = event.target as HTMLInputElement;
    if (target.files && target.files.length > 0) {
      const file = target.files[0];
      try {
        const text = await file.text();
        const success = loadGpxRoute(text, file.name);
        if (success) {
          inputQuery = file.name.replace(/\.gpx$/i, '');
        }
      } catch (err) {
        console.warn('Could not read GPX file:', err);
      }
      // Reset input value so same file can be selected again
      target.value = '';
    }
  }

  function triggerGpxUpload() {
    if (fileInputElement) {
      fileInputElement.click();
    }
  }

  onMount(async () => {
    // Only load route if shared via URL parameters (PWA share target or web link)
    const urlParams = new URLSearchParams(window.location.search);
    const sharedText =
      urlParams.get('text') ||
      urlParams.get('url') ||
      urlParams.get('q') ||
      urlParams.get('destination');

    if (sharedText) {
      inputQuery = sharedText;
      await resolveAndLoadRoute(sharedText, $telemetry.currentLocation);
      window.history.replaceState({}, document.title, window.location.pathname);
    }
  });
</script>

<div class="m3-search-section">
  <!-- Hidden File Input for GPX Upload -->
  <input
    type="file"
    accept=".gpx,application/gpx+xml,text/xml"
    bind:this={fileInputElement}
    on:change={handleGpxFileSelect}
    style="display: none;"
  />

  <!-- M3 Search Bar -->
  <form class="m3-search-bar" on:submit|preventDefault={handleSearch}>
    <span class="material-symbols-outlined search-icon">search</span>

    <input
      type="text"
      placeholder={$t.app.searchPlaceholder}
      bind:value={inputQuery}
      disabled={$isLoadingRoute}
    />

    {#if inputQuery}
      <button
        type="button"
        class="m3-icon-action"
        on:click={() => (inputQuery = '')}
        aria-label={$t.app.clear}
      >
        <span class="material-symbols-outlined">close</span>
      </button>
    {/if}

    <button
      type="button"
      class="m3-tonal-button"
      on:click={handlePasteClipboard}
      title={$t.app.paste}
    >
      <span class="material-symbols-outlined">content_paste</span>
      <span class="btn-text">{$t.app.paste}</span>
    </button>

    <button
      type="button"
      class="m3-tonal-button"
      on:click={triggerGpxUpload}
      title="Import GPX Trail"
    >
      <span class="material-symbols-outlined">upload_file</span>
      <span class="btn-text">GPX</span>
    </button>

    <button
      type="submit"
      class="m3-filled-button"
      disabled={$isLoadingRoute}
    >
      {#if $isLoadingRoute}
        <div class="m3-progress-spinner"></div>
      {:else}
        <span class="material-symbols-outlined">directions</span>
        <span class="btn-text">{$t.app.route}</span>
      {/if}
    </button>
  </form>

  <!-- M3 Error Alert Banner -->
  {#if $routeError}
    <div class="m3-error-banner">
      <span class="material-symbols-outlined error-icon">error</span>
      <span>{$routeError}</span>
    </div>
  {/if}
</div>

<style>
  .m3-search-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
  }

  /* M3 Pill Search Bar */
  .m3-search-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 4px 6px 4px 16px;
    height: 52px;
    box-shadow: var(--md-elevation-1);
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-search-bar:focus-within {
    border-color: var(--md-sys-color-primary);
    box-shadow: var(--md-elevation-2), 0 0 0 1px var(--md-sys-color-primary);
    background: var(--md-sys-color-surface-container-highest);
  }

  .search-icon {
    color: var(--md-sys-color-on-surface-variant);
    font-size: 22px;
  }

  input {
    flex: 1;
    background: transparent;
    border: none;
    outline: none;
    color: var(--md-sys-color-on-surface);
    font-size: 14px;
    font-family: var(--md-sys-typescale-font-plain);
    min-width: 0;
  }

  input::placeholder {
    color: var(--md-sys-color-outline);
  }

  .m3-icon-action {
    color: var(--md-sys-color-on-surface-variant);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px;
    border-radius: var(--md-shape-corner-full);
  }

  .m3-icon-action:hover {
    background: rgba(255, 255, 255, 0.08);
  }

  .m3-tonal-button,
  .m3-filled-button {
    height: 40px;
    padding: 0 14px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    gap: 6px;
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.2px;
    flex-shrink: 0;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-tonal-button {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .m3-tonal-button:hover {
    background: #445f50;
  }

  .m3-filled-button {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    box-shadow: var(--md-elevation-1);
  }

  .m3-filled-button:hover:not(:disabled) {
    background: #8cf4c8;
    box-shadow: var(--md-elevation-2);
  }

  .m3-filled-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  @media (max-width: 580px) {
    .btn-text {
      display: none;
    }
    .m3-tonal-button,
    .m3-filled-button {
      padding: 0 10px;
    }
  }

  .m3-error-banner {
    display: flex;
    align-items: center;
    gap: 8px;
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
    padding: 10px 16px;
    border-radius: var(--md-shape-corner-medium);
    font-size: 13px;
    font-weight: 500;
  }

  .error-icon {
    font-size: 20px;
    color: var(--md-sys-color-error);
  }

  .m3-progress-spinner {
    width: 18px;
    height: 18px;
    border: 2px solid var(--md-sys-color-on-primary);
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
</style>
