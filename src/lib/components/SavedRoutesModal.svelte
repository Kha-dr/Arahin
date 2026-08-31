<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import { offlineStorageService, type CachedRouteRecord } from '../services/OfflineStorageService';
  import { currentRoute, autoRerouteEngine, telemetry } from '../stores/spatialStore';
  import { t } from '../stores/localeStore';

  export let isOpen = false;
  export let onClose: () => void = () => {};

  const isOnline = offlineStorageService.isOnline;
  const cachedRoutes = offlineStorageService.cachedRoutes;

  function handleSelectRoute(route: CachedRouteRecord) {
    currentRoute.set(route);
    autoRerouteEngine.reset();
    if (route.points && route.points.length > 0) {
      telemetry.update((t) => ({ ...t, currentLocation: route.points[0] }));
    }
    onClose();
  }

  async function handleToggleFavorite(id: string, e: MouseEvent) {
    e.stopPropagation();
    await offlineStorageService.toggleFavorite(id);
  }

  async function handleDeleteRoute(id: string, e: MouseEvent) {
    e.stopPropagation();
    await offlineStorageService.deleteRoute(id);
  }

  async function handleClearAll() {
    const all = await offlineStorageService.getAllRoutes();
    for (const r of all) {
      if (!r.isFavorite) {
        await offlineStorageService.deleteRoute(r.id);
      }
    }
  }

  function formatDistance(meters: number): string {
    if (meters >= 1000) {
      return `${(meters / 1000).toFixed(1)} km`;
    }
    return `${meters} m`;
  }

  function formatDate(timestamp: number): string {
    const d = new Date(timestamp);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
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
      aria-labelledby="saved-routes-modal-title"
      tabindex="-1"
    >
      <!-- Modal Header -->
      <header class="m3-modal-header">
        <div class="header-title-group">
          <span class="material-symbols-outlined header-icon">cloud_sync</span>
          <h2 id="saved-routes-modal-title" class="header-title">{$t.offline.title}</h2>
          <span class="network-badge {$isOnline ? 'online' : 'offline'}">
            {$isOnline ? $t.offline.onlineBadge : $t.offline.offlineBadge}
          </span>
        </div>
        <button class="m3-icon-button" on:click={onClose} aria-label="Close">
          <span class="material-symbols-outlined">close</span>
        </button>
      </header>

      <!-- Modal Body -->
      <div class="m3-modal-body">
        <p class="offline-helper">
          {$t.offline.cachedRoutesDesc}
        </p>

        {#if $cachedRoutes.length === 0}
          <div class="empty-state">
            <span class="material-symbols-outlined empty-icon">folder_off</span>
            <span class="empty-text">{$t.offline.noCachedRoutes}</span>
          </div>
        {:else}
          <div class="routes-list">
            {#each $cachedRoutes as route (route.id)}
              <div
                class="route-card"
                class:active={$currentRoute && ($currentRoute.summary === route.summary || $currentRoute.originName === route.originName)}
                on:click={() => handleSelectRoute(route)}
              >
                <div class="card-left">
                  <button
                    class="fav-btn"
                    class:is-fav={route.isFavorite}
                    on:click={(e) => handleToggleFavorite(route.id, e)}
                    title={route.isFavorite ? $t.offline.unfavorite : $t.offline.favorite}
                    aria-label={route.isFavorite ? $t.offline.unfavorite : $t.offline.favorite}
                  >
                    <span class="material-symbols-outlined">
                      {route.isFavorite ? 'star' : 'star_border'}
                    </span>
                  </button>

                  <div class="route-details">
                    <span class="route-name">{route.name}</span>
                    <div class="route-meta">
                      <span class="meta-item">
                        <span class="material-symbols-outlined mini-icon">straighten</span>
                        {formatDistance(route.distanceMeters)}
                      </span>
                      <span class="meta-dot">·</span>
                      <span class="meta-item">
                        <span class="material-symbols-outlined mini-icon">schedule</span>
                        {Math.round(route.durationSeconds / 60)} min
                      </span>
                      <span class="meta-dot">·</span>
                      <span class="meta-item timestamp">
                        {formatDate(route.savedAt)}
                      </span>
                    </div>
                  </div>
                </div>

                <div class="card-actions">
                  <button
                    class="m3-button m3-button-tonal use-btn"
                    on:click|stopPropagation={() => handleSelectRoute(route)}
                  >
                    <span class="material-symbols-outlined" style="font-size: 16px;">navigation</span>
                    <span>{$t.offline.loadRoute}</span>
                  </button>

                  <button
                    class="m3-icon-button delete-btn"
                    on:click={(e) => handleDeleteRoute(route.id, e)}
                    title={$t.offline.delete}
                    aria-label={$t.offline.delete}
                  >
                    <span class="material-symbols-outlined" style="font-size: 18px;">delete</span>
                  </button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <!-- Modal Footer -->
      <footer class="m3-modal-footer">
        {#if $cachedRoutes.length > 0}
          <button class="m3-button m3-button-text" on:click={handleClearAll}>
            {$t.offline.clearAll}
          </button>
        {/if}
        <button class="m3-button m3-button-filled" on:click={onClose}>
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
    z-index: 1200;
    padding: 16px;
  }

  .m3-modal-surface {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    width: 100%;
    max-width: 600px;
    max-height: 85vh;
    display: flex;
    flex-direction: column;
    box-shadow: var(--md-elevation-3);
    overflow: hidden;
  }

  .m3-modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px 20px;
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-title-group {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .header-icon {
    color: var(--md-sys-color-primary);
    font-size: 24px;
  }

  .header-title {
    font-size: 1.15rem;
    font-weight: 700;
    margin: 0;
    color: var(--md-sys-color-on-surface);
  }

  .network-badge {
    font-size: 0.70rem;
    font-weight: 800;
    padding: 2px 8px;
    border-radius: var(--md-shape-corner-full);
    letter-spacing: 0.05em;
  }

  .network-badge.online {
    background: rgba(16, 185, 129, 0.15);
    color: #10b981;
    border: 1px solid rgba(16, 185, 129, 0.3);
  }

  .network-badge.offline {
    background: rgba(245, 158, 11, 0.15);
    color: #f59e0b;
    border: 1px solid rgba(245, 158, 11, 0.3);
  }

  .m3-modal-body {
    padding: 16px 20px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .offline-helper {
    font-size: 0.85rem;
    color: var(--md-sys-color-on-surface-variant);
    margin: 0 0 4px 0;
    line-height: 1.4;
  }

  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 40px 16px;
    gap: 12px;
    color: var(--md-sys-color-on-surface-variant);
  }

  .empty-icon {
    font-size: 48px;
    opacity: 0.5;
  }

  .empty-text {
    font-size: 0.95rem;
    font-weight: 600;
  }

  .routes-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .route-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-large);
    padding: 12px 14px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  }

  .route-card:hover {
    background: var(--md-sys-color-surface-container-highest);
    border-color: var(--md-sys-color-primary);
  }

  .route-card.active {
    border-color: var(--md-sys-color-primary);
    background: rgba(0, 229, 255, 0.05);
  }

  .card-left {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 0;
  }

  .fav-btn {
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 4px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--md-sys-color-on-surface-variant);
    border-radius: 50%;
  }

  .fav-btn.is-fav {
    color: #ffb703;
  }

  .route-details {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .route-name {
    font-size: 0.92rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .route-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface-variant);
  }

  .meta-item {
    display: flex;
    align-items: center;
    gap: 3px;
  }

  .mini-icon {
    font-size: 13px;
  }

  .meta-dot {
    opacity: 0.5;
  }

  .card-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .use-btn {
    padding: 6px 12px;
    font-size: 0.78rem;
    font-weight: 700;
    gap: 4px;
  }

  .delete-btn {
    color: var(--md-sys-color-on-surface-variant);
    padding: 6px;
  }

  .delete-btn:hover {
    color: #ea4335;
  }

  .m3-modal-footer {
    padding: 12px 20px;
    border-top: 1px solid var(--md-sys-color-outline-variant);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .m3-icon-button {
    background: transparent;
    border: none;
    color: var(--md-sys-color-on-surface-variant);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    padding: 6px;
  }

  .m3-button {
    border-radius: var(--md-shape-corner-full);
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    font-family: inherit;
    font-weight: 600;
    transition: opacity 0.15s ease;
  }

  .m3-button-filled {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    padding: 8px 20px;
    font-size: 0.85rem;
  }

  .m3-button-tonal {
    background: var(--md-sys-color-secondary-container);
    color: var(--md-sys-color-on-secondary-container);
  }

  .m3-button-text {
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    padding: 8px 14px;
    font-size: 0.85rem;
  }

  .m3-button-text:hover {
    color: #ea4335;
  }
</style>
