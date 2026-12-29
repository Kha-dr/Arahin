<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import {
    telemetry,
    customOrigin,
    isLoadingRoute,
    routeError,
    routesService,
    loadRoute,
    resolveAndLoadRoute,
    loadGpxRoute
  } from '../stores/spatialStore';
  import type { PlaceSuggestion } from '../services/RoutesService';
  import { t } from '../stores/localeStore';

  let inputQuery = '';
  let fileInputElement: HTMLInputElement;
  let searchContainerEl: HTMLDivElement;

  let suggestions: PlaceSuggestion[] = [];
  let isDropdownOpen = false;
  let activeIndex = -1;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let searchAbortController: AbortController | null = null;

  function isUrlOrCoordinates(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;
    return (
      /^https?:\/\//i.test(trimmed) ||
      /maps\.app\.goo\.gl/i.test(trimmed) ||
      /google\.com\/maps/i.test(trimmed) ||
      /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(trimmed)
    );
  }

  function cancelPendingAutocomplete() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (searchAbortController) {
      searchAbortController.abort();
      searchAbortController = null;
    }
  }

  function closeDropdown() {
    isDropdownOpen = false;
    activeIndex = -1;
  }

  function clearInput() {
    cancelPendingAutocomplete();
    inputQuery = '';
    suggestions = [];
    closeDropdown();
  }

  function formatDistanceBadge(meters: number): string {
    if (meters < 1000) {
      return `${Math.round(meters)} m`;
    }
    return `${(meters / 1000).toFixed(1)} km`;
  }

  function handleInput() {
    activeIndex = -1;
    cancelPendingAutocomplete();

    const trimmed = inputQuery.trim();
    if (trimmed.length < 2 || isUrlOrCoordinates(trimmed)) {
      suggestions = [];
      closeDropdown();
      return;
    }

    debounceTimer = setTimeout(async () => {
      const controller = new AbortController();
      searchAbortController = controller;
      try {
        const results = await routesService.searchPlaces(
          trimmed,
          $telemetry.currentLocation,
          5,
          controller.signal
        );
        if (controller.signal.aborted) return;
        suggestions = results;
        isDropdownOpen = results.length > 0;
        activeIndex = -1;
      } catch (err) {
        if (!controller.signal.aborted && (err as Error)?.name !== 'AbortError') {
          suggestions = [];
          closeDropdown();
        }
      } finally {
        if (searchAbortController === controller) {
          searchAbortController = null;
        }
      }
    }, 300);
  }

  async function selectSuggestion(item: PlaceSuggestion) {
    cancelPendingAutocomplete();
    inputQuery = item.name;
    suggestions = [];
    closeDropdown();

    if ($customOrigin) {
      await loadRoute(
        $customOrigin.location,
        item.latLng,
        $customOrigin.name,
        item.name,
        $telemetry.heading
      );
    } else if ($telemetry.currentLocation) {
      await loadRoute(
        $telemetry.currentLocation,
        item.latLng,
        undefined,
        item.name,
        $telemetry.heading
      );
    } else {
      await resolveAndLoadRoute(`${item.latLng.lat},${item.latLng.lng}`, null);
    }
  }

  async function handleInputKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      if (!isDropdownOpen && suggestions.length > 0) {
        event.preventDefault();
        isDropdownOpen = true;
        activeIndex = 0;
      } else if (isDropdownOpen && suggestions.length > 0) {
        event.preventDefault();
        activeIndex = (activeIndex + 1) % suggestions.length;
      }
    } else if (event.key === 'ArrowUp') {
      if (isDropdownOpen && suggestions.length > 0) {
        event.preventDefault();
        activeIndex = activeIndex <= 0 ? suggestions.length - 1 : activeIndex - 1;
      }
    } else if (event.key === 'Enter') {
      if (isDropdownOpen && activeIndex >= 0 && activeIndex < suggestions.length) {
        event.preventDefault();
        await selectSuggestion(suggestions[activeIndex]);
      }
    } else if (event.key === 'Escape') {
      if (isDropdownOpen) {
        event.preventDefault();
        closeDropdown();
      }
    }
  }

  function handleWindowClick(event: MouseEvent) {
    if (searchContainerEl && !searchContainerEl.contains(event.target as Node)) {
      closeDropdown();
    }
  }

  async function handleSearch() {
    if (!inputQuery.trim()) return;
    cancelPendingAutocomplete();
    closeDropdown();
    // Uses real GPS hardware location automatically
    await resolveAndLoadRoute(inputQuery.trim(), $telemetry.currentLocation);
  }

  async function handlePasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        cancelPendingAutocomplete();
        closeDropdown();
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
          cancelPendingAutocomplete();
          closeDropdown();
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

  onDestroy(() => {
    cancelPendingAutocomplete();
  });
</script>

<svelte:window on:click={handleWindowClick} />

<div class="m3-search-section">
  <!-- Hidden File Input for GPX Upload -->
  <input
    type="file"
    accept=".gpx,application/gpx+xml,text/xml"
    bind:this={fileInputElement}
    on:change={handleGpxFileSelect}
    style="display: none;"
  />

  <div class="m3-search-wrap" bind:this={searchContainerEl}>
    <!-- M3 Search Bar -->
    <form class="m3-search-bar" on:submit|preventDefault={handleSearch}>
      <span class="material-symbols-outlined search-icon">search</span>

      <input
        type="text"
        placeholder={$t.app.searchPlaceholder}
        bind:value={inputQuery}
        on:input={handleInput}
        on:keydown={handleInputKeydown}
        on:focus={() => {
          if (suggestions.length > 0 && !isUrlOrCoordinates(inputQuery)) {
            isDropdownOpen = true;
          }
        }}
        disabled={$isLoadingRoute}
        autocomplete="off"
        role="combobox"
        aria-expanded={isDropdownOpen}
        aria-autocomplete="list"
        aria-controls="place-autocomplete-listbox"
      />

      {#if inputQuery}
        <button
          type="button"
          class="m3-icon-action"
          on:click={clearInput}
          title={$t.app.clear}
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
        aria-label={$t.app.paste}
      >
        <span class="material-symbols-outlined">content_paste</span>
      </button>

      <button
        type="button"
        class="m3-tonal-button"
        on:click={triggerGpxUpload}
        title="Import GPX Trail"
        aria-label="Import GPX Trail"
      >
        <span class="material-symbols-outlined">upload_file</span>
      </button>

      <button
        type="submit"
        class="m3-filled-button"
        disabled={$isLoadingRoute}
        title={$t.app.route}
        aria-label={$t.app.route}
      >
        {#if $isLoadingRoute}
          <div class="m3-progress-spinner"></div>
        {:else}
          <span class="material-symbols-outlined">directions</span>
        {/if}
      </button>
    </form>

    {#if isDropdownOpen && suggestions.length > 0}
      <div
        id="place-autocomplete-listbox"
        class="m3-autocomplete-dropdown"
        role="listbox"
      >
        {#each suggestions as item, idx (`${item.latLng.lat},${item.latLng.lng},${idx}`)}
          <button
            type="button"
            class="autocomplete-item"
            class:active={idx === activeIndex}
            role="option"
            aria-selected={idx === activeIndex}
            on:mousedown|preventDefault
            on:click={() => selectSuggestion(item)}
            on:mouseenter={() => (activeIndex = idx)}
          >
            <span class="material-symbols-outlined item-pin">location_on</span>
            <span class="item-text">
              <span class="item-name">{item.name}</span>
              {#if item.subtitle}
                <span class="item-subtitle">{item.subtitle}</span>
              {/if}
            </span>
            {#if item.distanceMeters !== undefined && Number.isFinite(item.distanceMeters)}
              <span class="item-distance">{formatDistanceBadge(item.distanceMeters)}</span>
            {/if}
          </button>
        {/each}
      </div>
    {/if}
  </div>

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

  .m3-search-wrap {
    position: relative;
    width: 100%;
  }

  /* M3 Pill Search Bar */
  .m3-search-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 4px 6px 4px 14px;
    height: 50px;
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
    font-size: 20px;
    flex-shrink: 0;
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
    width: 32px;
    height: 32px;
    border-radius: var(--md-shape-corner-full);
    flex-shrink: 0;
    transition: background-color 0.15s ease;
  }

  .m3-icon-action:hover {
    background: color-mix(in srgb, var(--md-sys-color-on-surface) 10%, transparent);
  }

  .m3-tonal-button,
  .m3-filled-button {
    width: 38px;
    height: 38px;
    padding: 0;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-tonal-button {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .m3-tonal-button:hover {
    filter: brightness(1.1);
  }

  .m3-filled-button {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    box-shadow: var(--md-elevation-1);
  }

  .m3-filled-button:hover:not(:disabled) {
    filter: brightness(1.08);
    box-shadow: var(--md-elevation-2);
  }

  .m3-filled-button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  /* Floating Glass Autocomplete Dropdown */
  .m3-autocomplete-dropdown {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
    right: 0;
    z-index: 600;
    display: flex;
    flex-direction: column;
    padding: 6px;
    gap: 2px;
    background: color-mix(in srgb, var(--md-sys-color-surface-container-high) 92%, transparent);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    box-shadow: var(--md-elevation-3);
    max-height: 320px;
    overflow-y: auto;
  }

  .autocomplete-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 10px;
    border-radius: var(--md-shape-corner-medium);
    text-align: left;
    color: var(--md-sys-color-on-surface);
    background: transparent;
    transition: background-color 0.14s ease;
  }

  .autocomplete-item:hover,
  .autocomplete-item.active {
    background: color-mix(in srgb, var(--md-sys-color-primary) 14%, transparent);
  }

  .item-pin {
    font-size: 19px;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .item-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    gap: 1px;
  }

  .item-name {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .item-subtitle {
    font-size: 11.5px;
    color: var(--md-sys-color-on-surface-variant);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .item-distance {
    font-size: 11px;
    font-weight: 600;
    font-family: var(--md-sys-typescale-font-mono);
    color: var(--md-sys-color-on-surface-variant);
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-full);
    padding: 2px 8px;
    flex-shrink: 0;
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
