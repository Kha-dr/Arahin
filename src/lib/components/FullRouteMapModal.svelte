<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import L from 'leaflet';
  import { currentRoute, telemetry } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';

  export let isOpen = false;
  export let onClose = () => {};

  let mapContainer: HTMLDivElement;
  let map: L.Map | null = null;
  let tileLayer: L.TileLayer | null = null;
  let routePolyline: L.Polyline | null = null;
  let casingPolyline: L.Polyline | null = null;
  let originMarker: L.Marker | null = null;
  let destMarker: L.Marker | null = null;
  let vehicleMarker: L.Marker | null = null;

  function createCustomIcon(color: string, label: string): L.DivIcon {
    return L.divIcon({
      className: 'm3-custom-map-pin',
      html: `
        <div style="
          background: ${color};
          color: #ffffff;
          font-weight: 800;
          font-size: 11px;
          font-family: 'Roboto', sans-serif;
          width: 28px;
          height: 28px;
          border-radius: 50% 50% 50% 0;
          transform: rotate(-45deg);
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 8px rgba(0,0,0,0.5);
          border: 2px solid #ffffff;
        ">
          <span style="transform: rotate(45deg);">${label}</span>
        </div>
      `,
      iconSize: [28, 28],
      iconAnchor: [14, 28],
      popupAnchor: [0, -28]
    });
  }

  function createVehicleIcon(heading: number): L.DivIcon {
    return L.divIcon({
      className: 'm3-vehicle-map-icon',
      html: `
        <div style="
          width: 32px;
          height: 32px;
          background: #1a73e8;
          border: 2.5px solid #ffffff;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 8px rgba(0,0,0,0.5);
          transform: rotate(${heading}deg);
          transition: transform 0.1s linear;
        ">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="#ffffff">
            <polygon points="12 2 19 21 12 17 5 21 12 2"></polygon>
          </svg>
        </div>
      `,
      iconSize: [32, 32],
      iconAnchor: [16, 16]
    });
  }

  function updateTileLayer(theme: string) {
    if (!map) return;
    if (tileLayer) {
      map.removeLayer(tileLayer);
    }
    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 2,
      className: theme === 'light' ? 'osm-light-tiles' : 'osm-dark-tiles'
    }).addTo(map);
  }

  function initMap() {
    if (!mapContainer || map) return;

    const initialLat = $telemetry.currentLocation?.lat || -6.2088;
    const initialLng = $telemetry.currentLocation?.lng || 106.8456;

    map = L.map(mapContainer, {
      center: [initialLat, initialLng],
      zoom: 15,
      minZoom: 3,
      maxZoom: 19,
      zoomControl: true,
      attributionControl: false
    });

    updateTileLayer($appTheme);
    updateMapLayers();
    updateVehicleMarker();
  }

  function updateMapLayers() {
    if (!map) return;

    const route = $currentRoute;
    if (!route || !route.points || route.points.length === 0) return;

    const latLngs: [number, number][] = route.points.map((p) => [p.lat, p.lng]);

    // Clear old polylines
    if (casingPolyline && map.hasLayer(casingPolyline)) map.removeLayer(casingPolyline);
    if (routePolyline && map.hasLayer(routePolyline)) map.removeLayer(routePolyline);
    if (originMarker && map.hasLayer(originMarker)) map.removeLayer(originMarker);
    if (destMarker && map.hasLayer(destMarker)) map.removeLayer(destMarker);

    // Casing
    casingPolyline = L.polyline(latLngs, {
      color: $appTheme === 'light' ? '#334155' : '#0f172a',
      weight: 8,
      opacity: 0.8,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);

    // Core vector polyline: Pure White #ffffff
    routePolyline = L.polyline(latLngs, {
      color: '#ffffff',
      weight: 5,
      opacity: 1.0,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);

    // Origin Pin - Google Blue
    originMarker = L.marker([route.origin.lat, route.origin.lng], {
      icon: createCustomIcon('#1a73e8', 'A')
    })
      .addTo(map)
      .bindPopup(`<b>Origin</b><br>${route.originName || 'Start'}`);

    // Destination Pin - Google Red
    destMarker = L.marker([route.destination.lat, route.destination.lng], {
      icon: createCustomIcon('#ea4335', 'B')
    })
      .addTo(map)
      .bindPopup(`<b>Destination</b><br>${route.destinationName || 'End'}`);

    // Fit full route bounds
    if (latLngs.length > 0) {
      const bounds = L.latLngBounds(latLngs);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [50, 50] });
      }
    }

    updateVehicleMarker();
  }

  function updateVehicleMarker() {
    if (!map) return;
    const loc = $telemetry.currentLocation;
    if (!loc || isNaN(loc.lat) || isNaN(loc.lng)) return;

    if (!vehicleMarker) {
      vehicleMarker = L.marker([loc.lat, loc.lng], {
        icon: createVehicleIcon($telemetry.heading),
        zIndexOffset: 1000
      }).addTo(map);
    } else {
      vehicleMarker.setLatLng([loc.lat, loc.lng]);
      vehicleMarker.setIcon(createVehicleIcon($telemetry.heading));
    }
  }

  function fitBounds() {
    if (!map || !$currentRoute) return;
    const latLngs: [number, number][] = $currentRoute.points.map((p) => [p.lat, p.lng]);
    if (latLngs.length > 0) {
      const bounds = L.latLngBounds(latLngs);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [50, 50] });
      }
    }
  }

  function centerVehicle() {
    if (!map || !$telemetry.currentLocation) return;
    map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16, { animate: true });
  }

  $: if (isOpen && mapContainer && !map) {
    setTimeout(() => {
      initMap();
    }, 50);
  }

  $: if (map && $appTheme) {
    updateTileLayer($appTheme);
    if ($currentRoute) updateMapLayers();
  }

  $: if (map && $currentRoute) {
    updateMapLayers();
  }

  $: if (map && $telemetry) {
    updateVehicleMarker();
  }

  onDestroy(() => {
    if (map) {
      map.remove();
      map = null;
    }
  });
</script>

{#if isOpen}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div class="m3-modal-overlay" on:click={(e) => e.target === e.currentTarget && onClose()}>
    <div class="m3-map-dialog">
      <!-- Header -->
      <div class="map-dialog-header">
        <div class="header-left">
          <span class="material-symbols-outlined map-icon">map</span>
          <div class="title-meta">
            <h2 class="dialog-title">Full Route Overview</h2>
            {#if $currentRoute}
              <span class="route-subtitle">
                {$currentRoute.originName} → {$currentRoute.destinationName}
              </span>
            {/if}
          </div>
        </div>

        <div class="header-actions">
          <button class="m3-icon-action" on:click={fitBounds} title="Fit Route to View">
            <span class="material-symbols-outlined">fit_screen</span>
          </button>
          {#if $telemetry.currentLocation}
            <button class="m3-icon-action" on:click={centerVehicle} title="Center on Vehicle">
              <span class="material-symbols-outlined">my_location</span>
            </button>
          {/if}
          <button class="m3-icon-action close-action" on:click={onClose} title="Close">
            <span class="material-symbols-outlined">close</span>
          </button>
        </div>
      </div>

      <!-- Leaflet Map Container -->
      <div class="leaflet-wrapper">
        <div class="map-view" bind:this={mapContainer}></div>
      </div>

      <!-- Footer Info -->
      {#if $currentRoute}
        <div class="map-dialog-footer">
          <div class="footer-stat">
            <span class="lbl">DISTANCE</span>
            <span class="val">{($currentRoute.distanceMeters / 1000).toFixed(1)} km</span>
          </div>
          <div class="footer-stat">
            <span class="lbl">DURATION</span>
            <span class="val">{Math.round($currentRoute.durationSeconds / 60)} min</span>
          </div>
          <div class="footer-stat">
            <span class="lbl">WAYPOINTS</span>
            <span class="val">{$currentRoute.points.length} nodes</span>
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .m3-modal-overlay {
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(0, 0, 0, 0.7);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1000;
    padding: 16px;
  }

  .m3-map-dialog {
    background: var(--md-sys-color-surface-container-high);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    width: 100%;
    max-width: 840px;
    height: 85vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    box-shadow: var(--md-elevation-4);
    animation: dialogPop 0.25s cubic-bezier(0.1, 0.9, 0.2, 1);
  }

  @keyframes dialogPop {
    from { opacity: 0; transform: scale(0.95); }
    to { opacity: 1; transform: scale(1); }
  }

  .map-dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 18px;
    background: var(--md-sys-color-surface-container);
    border-bottom: 1px solid var(--md-sys-color-outline-variant);
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }

  .map-icon {
    font-size: 24px;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .title-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }

  .dialog-title {
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 16px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .route-subtitle {
    font-size: 11px;
    color: var(--md-sys-color-primary);
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .m3-icon-action {
    width: 36px;
    height: 36px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-on-surface-variant);
    border: 1px solid var(--md-sys-color-outline-variant);
    transition: all 0.2s;
  }

  .m3-icon-action:hover {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
  }

  .close-action:hover {
    background: var(--md-sys-color-error-container);
    color: var(--md-sys-color-on-error-container);
  }

  .leaflet-wrapper {
    flex: 1;
    position: relative;
    width: 100%;
    height: 100%;
    background: #080b11;
  }

  .map-view {
    width: 100%;
    height: 100%;
  }

  .map-dialog-footer {
    display: flex;
    align-items: center;
    justify-content: space-around;
    padding: 10px 16px;
    background: var(--md-sys-color-surface-container);
    border-top: 1px solid var(--md-sys-color-outline-variant);
  }

  .footer-stat {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }

  .lbl {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 700;
    color: var(--md-sys-color-outline);
  }

  .val {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 13px;
    font-weight: 700;
    color: var(--md-sys-color-primary);
  }

  :global(.osm-dark-tiles) {
    filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
  }
</style>
