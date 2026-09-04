<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import L from 'leaflet';
  import { currentRoute, telemetry, getDeviceGpsLocation, breadcrumbs, setCompassWaypoint, loadRoute, hudConfig } from '../stores/spatialStore';
  import { appTheme } from '../stores/themeStore';
  import { t } from '../stores/localeStore';

  let mapContainer: HTMLDivElement;
  let map: L.Map | null = null;
  let tileLayer: L.TileLayer | null = null;
  let routePolyline: L.Polyline | null = null;
  let casingPolyline: L.Polyline | null = null;
  let breadcrumbsPolyline: L.Polyline | null = null;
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
            <polygon points="12,2 22,22 12,17 2,22" />
          </svg>
        </div>
      `,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    });
  }

  function initMap() {
    if (!mapContainer || map) return;

    map = L.map(mapContainer, {
      zoomControl: false,
      attributionControl: false
    });

    const isLight = $appTheme === 'light';
    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 2,
      className: isLight ? 'osm-light-tiles' : 'osm-dark-tiles'
    }).addTo(map);

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    // Allow clicking / tapping anywhere on map to drop target pin
    map.on('click', (e: L.LeafletMouseEvent) => {
      const lat = e.latlng.lat;
      const lng = e.latlng.lng;
      const coordStr = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

      const popupContent = document.createElement('div');
      popupContent.style.cssText = 'padding: 4px; min-width: 140px; font-family: sans-serif;';
      popupContent.innerHTML = `
        <div style="font-weight: 700; font-size: 11px; margin-bottom: 6px; color: #0f172a;">
          📍 ${coordStr}
        </div>
        <div style="display: flex; gap: 6px; flex-direction: column;">
          <button id="btn-set-compass" style="
            background: #00e676; color: #000000; border: none; padding: 6px 10px; border-radius: 4px;
            font-weight: 800; font-size: 10px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;
          ">
            🧭 Set Compass Target
          </button>
          <button id="btn-set-route" style="
            background: #1a73e8; color: #ffffff; border: none; padding: 6px 10px; border-radius: 4px;
            font-weight: 700; font-size: 10px; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 4px;
          ">
            🛣️ Route Here
          </button>
        </div>
      `;

      popupContent.querySelector('#btn-set-compass')?.addEventListener('click', () => {
        setCompassWaypoint({ lat, lng }, `Target (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
        map?.closePopup();
      });

      popupContent.querySelector('#btn-set-route')?.addEventListener('click', async () => {
        const origin = $telemetry.currentLocation || { lat: -6.175392, lng: 106.827153 };
        await loadRoute(origin, { lat, lng }, 'My Location', `Destination (${lat.toFixed(4)}, ${lng.toFixed(4)})`, $telemetry.heading);
        map?.closePopup();
      });

      if (map) {
        L.popup({ closeButton: false, offset: [0, -10] })
          .setLatLng(e.latlng)
          .setContent(popupContent)
          .openOn(map);
      }
    });

    updateMapLayers();
  }

  function updateMapTheme() {
    if (!map || !tileLayer) return;
    map.removeLayer(tileLayer);
    const isLight = $appTheme === 'light';
    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 2,
      className: isLight ? 'osm-light-tiles' : 'osm-dark-tiles'
    }).addTo(map);
  }

  function updateMapLayers() {
    if (!map) return;

    // Clear old route polylines & markers
    if (routePolyline) {
      map.removeLayer(routePolyline);
      routePolyline = null;
    }
    if (casingPolyline) {
      map.removeLayer(casingPolyline);
      casingPolyline = null;
    }
    if (originMarker) {
      map.removeLayer(originMarker);
      originMarker = null;
    }
    if (destMarker) {
      map.removeLayer(destMarker);
      destMarker = null;
    }

    const isCompassMode = $hudConfig.navigationMode === 'compass';

    if (isCompassMode) {
      // In Compass / Off-Road Mode: Only show destination pin and direct dashed line from vehicle
      if ($currentRoute && $currentRoute.destination && $currentRoute.destination.lat !== 0) {
        const dest = $currentRoute.destination;
        destMarker = L.marker([dest.lat, dest.lng], {
          icon: createCustomIcon('#00e676', '⚑')
        })
          .addTo(map)
          .bindPopup(`<strong>Off-Road Waypoint</strong><br/>${$currentRoute.destinationName || 'Target'}`);

        if ($telemetry.currentLocation) {
          routePolyline = L.polyline(
            [
              [$telemetry.currentLocation.lat, $telemetry.currentLocation.lng],
              [dest.lat, dest.lng]
            ],
            {
              color: '#00e676',
              weight: 3.5,
              opacity: 0.85,
              dashArray: '6, 6',
              lineCap: 'round',
              lineJoin: 'round'
            }
          ).addTo(map);
        }
      }
    } else if ($currentRoute && $currentRoute.points && $currentRoute.points.length > 0) {
      // In Turn-by-Turn Route Mode: Render full road route
      const latLngs = $currentRoute.points.map((n) => [n.lat, n.lng] as [number, number]);

      // Outer Glow / Casing Polyline
      casingPolyline = L.polyline(latLngs, {
        color: '#1a73e8',
        weight: 8,
        opacity: 0.35,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      // Core Active Route Line
      routePolyline = L.polyline(latLngs, {
        color: '#00e5ff',
        weight: 4.5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      // Origin Pin (A)
      const originNode = $currentRoute.points[0];
      originMarker = L.marker([originNode.lat, originNode.lng], {
        icon: createCustomIcon('#10b981', 'A')
      })
        .addTo(map)
        .bindPopup(`<strong>Origin</strong><br/>${$currentRoute.originName || 'Starting Point'}`);

      // Destination Pin (B)
      const destNode = $currentRoute.points[$currentRoute.points.length - 1];
      destMarker = L.marker([destNode.lat, destNode.lng], {
        icon: createCustomIcon('#ea4335', 'B')
      })
        .addTo(map)
        .bindPopup(`<strong>Destination</strong><br/>${$currentRoute.destinationName || 'End Point'}`);

      // Fit bounds nicely with padding
      if (!isFollowVehicle || !$telemetry.currentLocation) {
        map.fitBounds(routePolyline.getBounds(), {
          padding: [35, 35],
          maxZoom: 16
        });
      }
    } else if ($telemetry.currentLocation) {
      map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16);
    }
  }

  function updateVehicleMarker() {
    if (!map || !$telemetry.currentLocation) return;

    const { lat, lng } = $telemetry.currentLocation;
    const heading = $telemetry.heading || 0;

    if (!vehicleMarker) {
      vehicleMarker = L.marker([lat, lng], {
        icon: createVehicleIcon(heading),
        zIndexOffset: 1000
      }).addTo(map);
    } else {
      vehicleMarker.setLatLng([lat, lng]);
      vehicleMarker.setIcon(createVehicleIcon(heading));
    }

    if (isFollowVehicle && map) {
      map.panTo([lat, lng], { animate: true, duration: 0.25 });
    }
  }

  function fitRoute() {
    if (!map) return;
    if (routePolyline) {
      map.fitBounds(routePolyline.getBounds(), { padding: [40, 40] });
    } else if ($telemetry.currentLocation) {
      map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16);
    }
  }

  function toggleFollow() {
    isFollowVehicle = !isFollowVehicle;
    if (isFollowVehicle && $telemetry.currentLocation && map) {
      map.panTo([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], { animate: true });
    }
  }

  async function handleRequestGps() {
    isQueryingGps = true;
    try {
      await getDeviceGpsLocation();
    } catch (err) {
      console.warn('GPS location request failed:', err);
    } finally {
      isQueryingGps = false;
    }
  }

  onMount(() => {
    if (hasGpsLoaded) {
      initMap();
    }
  });

  $: if (hasGpsLoaded && mapContainer && !map) {
    initMap();
  }

  function updateBreadcrumbsLayer() {
    if (!map) return;
    if ($hudConfig.navigationMode !== 'compass' || !$breadcrumbs || $breadcrumbs.length < 2) {
      if (breadcrumbsPolyline) {
        map.removeLayer(breadcrumbsPolyline);
        breadcrumbsPolyline = null;
      }
      return;
    }

    const latLngs = $breadcrumbs.map((b) => [b.lat, b.lng] as [number, number]);
    if (!breadcrumbsPolyline) {
      breadcrumbsPolyline = L.polyline(latLngs, {
        color: '#f59e0b',
        weight: 3.5,
        opacity: 0.85,
        dashArray: '5, 5',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);
    } else {
      breadcrumbsPolyline.setLatLngs(latLngs);
    }
  }

  $: if (map && $appTheme) {
    updateMapTheme();
  }

  $: if (map && ($currentRoute !== undefined || $hudConfig !== undefined)) {
    updateMapLayers();
  }

  $: if (map && $telemetry.currentLocation) {
    updateVehicleMarker();
  }

  $: if (map && ($breadcrumbs !== undefined || $hudConfig !== undefined)) {
    updateBreadcrumbsLayer();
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
      <span class="material-symbols-outlined map-icon">
        {$hudConfig.navigationMode === 'compass' ? 'explore' : 'map'}
      </span>
      <span class="m3-card-title">
        {$hudConfig.navigationMode === 'compass' ? 'Tactical Trail & Compass Map' : $t.map.titleOverview}
      </span>
      {#if $telemetry.isSimulating}
        <span class="sim-pulse-badge">{$t.map.simLive}</span>
      {:else if !hasGpsLoaded}
        <span class="gps-waiting-badge">{$t.map.waitingGps}</span>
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
          <span>{$t.app.searchPlaceholder}</span>
        </div>
      {/if}
    {:else}
      <div class="gps-loading-screen">
        <div class="gps-radar-pulse">
          <span class="material-symbols-outlined radar-icon">satellite_alt</span>
        </div>
        <div class="gps-loading-title">{$t.map.acquiringGps}</div>
        <div class="gps-loading-desc">
          Live overview map will load automatically as soon as your device GPS location is acquired.
        </div>
        <button class="m3-gps-btn" on:click={handleRequestGps} disabled={isQueryingGps}>
          <span class="material-symbols-outlined btn-icon">
            {isQueryingGps ? 'sync' : 'my_location'}
          </span>
          <span>{isQueryingGps ? $t.telemetry.acquiringGps : $t.map.acquireBtn}</span>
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
