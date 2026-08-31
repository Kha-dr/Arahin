<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import L from 'leaflet';
  import { currentRoute, telemetry, getDeviceGpsLocation } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';

  let mapContainer: HTMLDivElement;
  let map: L.Map | null = null;
  let tileLayer: L.TileLayer | null = null;
  let routePolyline: L.Polyline | null = null;
  let casingPolyline: L.Polyline | null = null;
  let originMarker: L.Marker | null = null;
  let destMarker: L.Marker | null = null;
  let vehicleMarker: L.Marker | null = null;
  let isFollowVehicle = true;
  let isQueryingGps = false;

  $: hasGpsLoaded = !!($telemetry.currentLocation || $currentRoute);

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
          width: 26px;
          height: 26px;
          border-radius: 50% 50% 50% 0;
          transform: rotate(-45deg);
          display: flex;
          align-items: center;
          justify-content: center;
          border: 2px solid #ffffff;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
        ">
          <span style="transform: rotate(45deg);">${label}</span>
        </div>
      `,
      iconSize: [26, 26],
      iconAnchor: [13, 26],
      popupAnchor: [0, -26]
    });
  }

  function createVehicleIcon(heading: number): L.DivIcon {
    return L.divIcon({
      className: 'm3-vehicle-map-icon',
      html: `
        <div style="
          width: 28px;
          height: 28px;
          background: #1a73e8;
          border: 2.5px solid #ffffff;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
          transform: rotate(${heading}deg);
          transition: transform 0.1s linear;
        ">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="#ffffff">
            <polygon points="12 2 19 21 12 17 5 21 12 2"></polygon>
          </svg>
        </div>
      `,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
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
    if (!mapContainer || map || !hasGpsLoaded) return;

    const loc = $telemetry.currentLocation || $currentRoute?.origin;
    if (!loc) return;

    map = L.map(mapContainer, {
      center: [loc.lat, loc.lng],
      zoom: 16,
      minZoom: 3,
      maxZoom: 19,
      zoomControl: true,
      attributionControl: false
    });

    updateTileLayer($appTheme);

    map.on('dragstart', () => {
      isFollowVehicle = false;
    });

    if ($currentRoute) {
      updateMapLayers();
    }
    updateVehicleMarker();

    setTimeout(() => {
      if (map) {
        map.invalidateSize();
        if ($currentRoute && $currentRoute.points.length > 0) {
          fitRoute();
        } else if ($telemetry.currentLocation) {
          map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16);
        }
      }
    }, 150);
  }

  function updateMapLayers() {
    if (!map) return;

    const route = $currentRoute;
    if (!route || !route.points || route.points.length === 0) {
      if (casingPolyline && map.hasLayer(casingPolyline)) map.removeLayer(casingPolyline);
      if (routePolyline && map.hasLayer(routePolyline)) map.removeLayer(routePolyline);
      if (originMarker && map.hasLayer(originMarker)) map.removeLayer(originMarker);
      if (destMarker && map.hasLayer(destMarker)) map.removeLayer(destMarker);
      return;
    }

    const latLngs: [number, number][] = route.points.map((p) => [p.lat, p.lng]);

    // Clear old layers
    if (casingPolyline && map.hasLayer(casingPolyline)) map.removeLayer(casingPolyline);
    if (routePolyline && map.hasLayer(routePolyline)) map.removeLayer(routePolyline);
    if (originMarker && map.hasLayer(originMarker)) map.removeLayer(originMarker);
    if (destMarker && map.hasLayer(destMarker)) map.removeLayer(destMarker);

    // Casing (Charcoal / Slate outline for crisp contrast)
    casingPolyline = L.polyline(latLngs, {
      color: $appTheme === 'light' ? '#334155' : '#0f172a',
      weight: 7,
      opacity: 0.8,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);

    // Core vector polyline: Pure White #ffffff
    routePolyline = L.polyline(latLngs, {
      color: '#ffffff',
      weight: 4.5,
      opacity: 1.0,
      lineCap: 'round',
      lineJoin: 'round'
    }).addTo(map);

    // Origin Pin - Google Blue
    originMarker = L.marker([route.origin.lat, route.origin.lng], {
      icon: createCustomIcon('#1a73e8', 'A')
    })
      .addTo(map)
      .bindPopup(`<b>Start</b><br>${route.originName || 'Origin'}`);

    // Destination Pin - Google Red
    destMarker = L.marker([route.destination.lat, route.destination.lng], {
      icon: createCustomIcon('#ea4335', 'B')
    })
      .addTo(map)
      .bindPopup(`<b>Finish</b><br>${route.destinationName || 'Destination'}`);

    if (latLngs.length > 0) {
      const bounds = L.latLngBounds(latLngs);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [30, 30] });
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

    if (isFollowVehicle && typeof map.getZoom() === 'number') {
      if (map.getZoom() < 12 && !$currentRoute) {
        map.setView([loc.lat, loc.lng], 16, { animate: true });
      } else {
        map.panTo([loc.lat, loc.lng], { animate: true, duration: 0.2 });
      }
    }
  }

  export function fitRoute() {
    if (!map) return;
    if ($currentRoute && $currentRoute.points.length > 0) {
      const latLngs: [number, number][] = $currentRoute.points.map((p) => [p.lat, p.lng]);
      const bounds = L.latLngBounds(latLngs);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [30, 30] });
      }
    } else if ($telemetry.currentLocation) {
      map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16, { animate: true });
    }
  }

  export function toggleFollow() {
    isFollowVehicle = !isFollowVehicle;
    if (isFollowVehicle && $telemetry.currentLocation && map) {
      map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16, { animate: true });
    }
  }

  async function handleRequestGps() {
    isQueryingGps = true;
    try {
      await getDeviceGpsLocation();
    } catch (e) {
      console.warn('GPS query failed:', e);
    } finally {
      isQueryingGps = false;
    }
  }

  onMount(() => {
    if (hasGpsLoaded) {
      initMap();
    }
  });

  // Automatically initialize map once GPS location or route is loaded
  $: if (mapContainer && hasGpsLoaded && !map) {
    initMap();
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

<div class="m3-embed-map-card">
  <div class="embed-map-header">
    <div class="header-left">
      <span class="material-symbols-outlined map-icon">map</span>
      <span class="m3-card-title">Full Route Live Overview</span>
      {#if $telemetry.isSimulating}
        <span class="sim-pulse-badge">SIM LIVE</span>
      {:else if !hasGpsLoaded}
        <span class="gps-waiting-badge">WAITING GPS</span>
      {/if}
    </div>

    <div class="header-actions">
      {#if hasGpsLoaded}
        <button
          class="m3-mini-icon-btn {isFollowVehicle ? 'active-follow' : ''}"
          on:click={toggleFollow}
          title={isFollowVehicle ? 'Auto-following vehicle' : 'Follow vehicle'}
        >
          <span class="material-symbols-outlined">
            {isFollowVehicle ? 'navigation' : 'near_me'}
          </span>
        </button>

        <button
          class="m3-mini-icon-btn"
          on:click={fitRoute}
          title="Fit Full Route / Center Location"
        >
          <span class="material-symbols-outlined">fit_screen</span>
        </button>
      {/if}
    </div>
  </div>

  <div class="map-viewport-wrapper">
    {#if hasGpsLoaded}
      <div class="leaflet-embed-container" bind:this={mapContainer}></div>
      {#if !$currentRoute}
        <div class="map-overlay-placeholder">
          <span class="material-symbols-outlined placeholder-icon">near_me</span>
          <span>Enter a destination or select a preset to compute route from your GPS position</span>
        </div>
      {/if}
    {:else}
      <div class="gps-loading-screen">
        <div class="gps-radar-pulse">
          <span class="material-symbols-outlined radar-icon">satellite_alt</span>
        </div>
        <div class="gps-loading-title">Acquiring Device GPS Signal</div>
        <div class="gps-loading-desc">
          Live overview map will load automatically as soon as your device GPS location is acquired.
        </div>
        <button class="m3-gps-btn" on:click={handleRequestGps} disabled={isQueryingGps}>
          <span class="material-symbols-outlined btn-icon">
            {isQueryingGps ? 'sync' : 'my_location'}
          </span>
          <span>{isQueryingGps ? 'Querying GPS Signal...' : 'Acquire GPS Location'}</span>
        </button>
      </div>
    {/if}
  </div>
</div>

<style>
  .m3-embed-map-card {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: var(--md-elevation-1);
    height: 100%;
    min-height: 340px;
  }

  .embed-map-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 4px;
  }

  .header-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .map-icon {
    font-size: 20px;
    color: var(--md-sys-color-primary);
  }

  .m3-card-title {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.2px;
    color: var(--md-sys-color-on-surface);
  }

  .sim-pulse-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .gps-waiting-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    background: rgba(234, 179, 8, 0.18);
    color: #eab308;
    border: 1px solid rgba(234, 179, 8, 0.4);
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .m3-mini-icon-btn {
    width: 32px;
    height: 32px;
    border-radius: var(--md-shape-corner-full);
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--md-sys-color-surface-container-high);
    color: var(--md-sys-color-on-surface-variant);
    border: 1px solid var(--md-sys-color-outline-variant);
    transition: all 0.2s cubic-bezier(0.2, 0, 0, 1);
  }

  .m3-mini-icon-btn:hover {
    background: var(--md-sys-color-surface-container-highest);
    color: var(--md-sys-color-primary);
  }

  .m3-mini-icon-btn.active-follow {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
    border-color: var(--md-sys-color-primary);
  }

  .m3-mini-icon-btn .material-symbols-outlined {
    font-size: 16px;
  }

  .map-viewport-wrapper {
    flex: 1;
    position: relative;
    border-radius: var(--md-shape-corner-large);
    overflow: hidden;
    border: 1px solid var(--md-sys-color-outline-variant);
    min-height: 280px;
    background: #111318;
    display: flex;
  }

  .leaflet-embed-container {
    width: 100%;
    height: 100%;
    min-height: 280px;
  }

  .map-overlay-placeholder {
    position: absolute;
    inset: 0;
    background: rgba(15, 17, 23, 0.85);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--md-sys-color-on-surface-variant);
    font-size: 12px;
    text-align: center;
    padding: 20px;
    pointer-events: none;
  }

  .placeholder-icon {
    font-size: 32px;
    color: var(--md-sys-color-outline-variant);
  }

  /* GPS Signal Loading Screen */
  .gps-loading-screen {
    width: 100%;
    height: 100%;
    min-height: 280px;
    background: rgba(15, 23, 42, 0.95);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 24px;
    text-align: center;
  }

  .gps-radar-pulse {
    position: relative;
    width: 60px;
    height: 60px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(56, 189, 248, 0.12);
    border: 1.5px solid rgba(56, 189, 248, 0.4);
    animation: radarPulse 2s infinite ease-out;
  }

  @keyframes radarPulse {
    0% {
      box-shadow: 0 0 0 0 rgba(56, 189, 248, 0.4);
      transform: scale(0.96);
    }
    70% {
      box-shadow: 0 0 0 16px rgba(56, 189, 248, 0);
      transform: scale(1.04);
    }
    100% {
      box-shadow: 0 0 0 0 rgba(56, 189, 248, 0);
      transform: scale(0.96);
    }
  }

  .radar-icon {
    font-size: 30px;
    color: #38bdf8;
  }

  .gps-loading-title {
    font-size: 14px;
    font-weight: 700;
    color: #f8fafc;
    letter-spacing: 0.2px;
  }

  .gps-loading-desc {
    font-size: 11px;
    color: #94a3b8;
    max-width: 280px;
    line-height: 1.5;
  }

  .m3-gps-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 4px;
    padding: 8px 16px;
    border-radius: var(--md-shape-corner-medium);
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    font-family: var(--md-sys-typescale-font-brand);
    font-size: 11px;
    font-weight: 700;
    border: none;
    cursor: pointer;
    transition: all 0.2s;
  }

  .m3-gps-btn:hover:not(:disabled) {
    background: var(--md-sys-color-primary-container);
    color: var(--md-sys-color-on-primary-container);
  }

  .m3-gps-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .btn-icon {
    font-size: 16px;
  }

  :global(.osm-dark-tiles) {
    filter: invert(100%) hue-rotate(180deg) brightness(95%) contrast(90%);
  }
</style>
