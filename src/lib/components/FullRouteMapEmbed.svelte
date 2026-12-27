<script context="module" lang="ts">
  import * as maplibregl from 'maplibre-gl';
  import { Protocol } from 'pmtiles';

  let sharedPmtilesProtocol: Protocol | null = null;

  function ensurePmtilesProtocol(): Protocol {
    if (!sharedPmtilesProtocol) {
      sharedPmtilesProtocol = new Protocol();
      maplibregl.addProtocol('pmtiles', sharedPmtilesProtocol.tile);
    }
    return sharedPmtilesProtocol;
  }
</script>

<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import L from 'leaflet';
  import 'maplibre-gl/dist/maplibre-gl.css';
  import { PMTiles } from 'pmtiles';
  import type { StyleSpecification, LayerSpecification } from 'maplibre-gl';
  import { currentRoute, telemetry, getDeviceGpsLocation, breadcrumbs, setCompassWaypoint, loadRoute, hudConfig } from '../stores/spatialStore';
  import { offlineMapPackService, OpfsPmtilesSource } from '../services/OfflineMapPackService';
  import { appTheme } from '../stores/themeStore';
  import { t } from '../stores/localeStore';

  const packState = offlineMapPackService.state;

  let mapContainer: HTMLDivElement;
  let maplibreContainer: HTMLDivElement;
  let map: L.Map | null = null;
  let mlMap: maplibregl.Map | null = null;
  let mlLoaded = false;
  let mlActivePackId: string | null = null;
  let mlActiveTheme: string | null = null;
  let mlInitSeq = 0;
  let tileLayer: L.TileLayer | null = null;
  let routePolyline: L.Polyline | null = null;
  let casingPolyline: L.Polyline | null = null;
  let breadcrumbsPolyline: L.Polyline | null = null;
  let originMarker: L.Marker | null = null;
  let destMarker: L.Marker | null = null;
  let vehicleMarker: L.Marker | null = null;
  let isFollowVehicle = true;
  let isQueryingGps = false;

  $: activePmtilesId = $packState.activePmtilesId;
  $: isOfflineVectorMode = !!activePmtilesId;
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

  function destroyLeafletMap() {
    if (map) {
      map.remove();
      map = null;
      tileLayer = null;
      routePolyline = null;
      casingPolyline = null;
      breadcrumbsPolyline = null;
      originMarker = null;
      destMarker = null;
      vehicleMarker = null;
    }
  }

  function destroyMapLibreMap() {
    if (mlMap) {
      mlMap.remove();
      mlMap = null;
    }
    mlLoaded = false;
    mlActivePackId = null;
  }

  function buildOfflineStyle(
    pmtilesKey: string,
    isLight: boolean,
    vectorLayerIds: string[],
    isRaster: boolean
  ): StyleSpecification {
    const layers: LayerSpecification[] = [
      {
        id: 'background',
        type: 'background',
        paint: {
          'background-color': isLight ? '#eef2f6' : '#0f172a'
        }
      }
    ];

    if (isRaster) {
      layers.push({
        id: 'offline-raster',
        type: 'raster',
        source: 'offline-tiles'
      });
    } else {
      const ids =
        vectorLayerIds.length > 0
          ? vectorLayerIds
          : ['earth', 'landcover', 'landuse', 'water', 'buildings', 'building', 'roads', 'transportation'];

      for (const layerId of ids) {
        const lower = layerId.toLowerCase();
        if (lower.includes('water')) {
          layers.push({
            id: `v-water-${layerId}`,
            type: 'fill',
            source: 'offline-tiles',
            'source-layer': layerId,
            paint: {
              'fill-color': isLight ? '#a5d8ff' : '#1e3a5f',
              'fill-opacity': 0.85
            }
          });
        } else if (
          lower.includes('earth') ||
          lower.includes('land') ||
          lower.includes('park') ||
          lower.includes('natural')
        ) {
          layers.push({
            id: `v-land-${layerId}`,
            type: 'fill',
            source: 'offline-tiles',
            'source-layer': layerId,
            paint: {
              'fill-color': isLight ? '#e2e8f0' : '#162032',
              'fill-opacity': 0.55
            }
          });
        } else if (lower.includes('building')) {
          layers.push({
            id: `v-bldg-${layerId}`,
            type: 'fill',
            source: 'offline-tiles',
            'source-layer': layerId,
            paint: {
              'fill-color': isLight ? '#cbd5e1' : '#1e293b',
              'fill-opacity': 0.75
            }
          });
        } else if (
          lower.includes('road') ||
          lower.includes('transport') ||
          lower.includes('street') ||
          lower.includes('highway')
        ) {
          layers.push({
            id: `v-road-${layerId}`,
            type: 'line',
            source: 'offline-tiles',
            'source-layer': layerId,
            layout: {
              'line-cap': 'round',
              'line-join': 'round'
            },
            paint: {
              'line-color': isLight ? '#64748b' : '#475569',
              'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 14, 2.2, 17, 4.5]
            }
          });
        } else if (lower.includes('boundar')) {
          layers.push({
            id: `v-bnd-${layerId}`,
            type: 'line',
            source: 'offline-tiles',
            'source-layer': layerId,
            paint: {
              'line-color': isLight ? '#94a3b8' : '#334155',
              'line-width': 1,
              'line-dasharray': [3, 2]
            }
          });
        } else {
          layers.push({
            id: `v-other-${layerId}`,
            type: 'line',
            source: 'offline-tiles',
            'source-layer': layerId,
            paint: {
              'line-color': isLight ? '#94a3b8' : '#334155',
              'line-width': 0.8,
              'line-opacity': 0.45
            }
          });
        }
      }
    }

    layers.push(
      {
        id: 'arahin-route-casing',
        type: 'line',
        source: 'arahin-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#1a73e8',
          'line-width': 8,
          'line-opacity': 0.35
        }
      },
      {
        id: 'arahin-route-line',
        type: 'line',
        source: 'arahin-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#00e5ff',
          'line-width': 4.5,
          'line-opacity': 0.95
        }
      },
      {
        id: 'arahin-breadcrumbs-line',
        type: 'line',
        source: 'arahin-breadcrumbs',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#f59e0b',
          'line-width': 3.5,
          'line-opacity': 0.85,
          'line-dasharray': [2, 2]
        }
      },
      {
        id: 'arahin-vehicle-halo',
        type: 'circle',
        source: 'arahin-vehicle',
        paint: {
          'circle-radius': 12,
          'circle-color': '#1a73e8',
          'circle-opacity': 0.25
        }
      },
      {
        id: 'arahin-vehicle-dot',
        type: 'circle',
        source: 'arahin-vehicle',
        paint: {
          'circle-radius': 7,
          'circle-color': '#1a73e8',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2.5
        }
      }
    );

    return {
      version: 8,
      sources: {
        'offline-tiles': isRaster
          ? { type: 'raster', url: `pmtiles://${pmtilesKey}`, tileSize: 256 }
          : { type: 'vector', url: `pmtiles://${pmtilesKey}` },
        'arahin-route': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] }
        },
        'arahin-breadcrumbs': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] }
        },
        'arahin-vehicle': {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] }
        }
      },
      layers
    };
  }

  async function initMapLibre(packId: string) {
    if (!maplibreContainer) return;
    const seq = ++mlInitSeq;
    const targetTheme = $appTheme;
    mlActivePackId = packId;
    mlActiveTheme = targetTheme;

    const file = await offlineMapPackService.getPmtilesFile(packId);
    if (seq !== mlInitSeq || !maplibreContainer || !file) return;

    destroyMapLibreMap();
    mlActivePackId = packId;
    mlActiveTheme = targetTheme;

    const protocol = ensurePmtilesProtocol();
    const pmtilesKey = `opfs-${packId}`;
    const source = new OpfsPmtilesSource(file, pmtilesKey);
    const archive = new PMTiles(source);
    protocol.add(archive);

    let vectorLayerIds: string[] = [];
    let isRaster = false;
    let initialCenter: [number, number] = [106.8456, -6.2088];

    try {
      const header = await archive.getHeader();
      // TileType: 1 = MVT, 2 = PNG, 3 = JPEG, 4 = WEBP, 5 = AVIF
      isRaster = header.tileType !== 1;
      if (
        Number.isFinite(header.centerLon) &&
        Number.isFinite(header.centerLat) &&
        (header.centerLon !== 0 || header.centerLat !== 0)
      ) {
        initialCenter = [header.centerLon, header.centerLat];
      }
      const metadata = (await archive.getMetadata()) as {
        vector_layers?: Array<{ id?: string }>;
      } | null;
      if (metadata && Array.isArray(metadata.vector_layers)) {
        vectorLayerIds = metadata.vector_layers
          .map((vl) => vl.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
      }
    } catch {
      // Fallback to default layer IDs if metadata parsing fails
    }

    if (seq !== mlInitSeq || !maplibreContainer) return;

    if ($telemetry.currentLocation) {
      initialCenter = [$telemetry.currentLocation.lng, $telemetry.currentLocation.lat];
    } else if ($currentRoute?.points?.length) {
      initialCenter = [$currentRoute.points[0].lng, $currentRoute.points[0].lat];
    }

    const isLight = targetTheme === 'light';
    const style = buildOfflineStyle(pmtilesKey, isLight, vectorLayerIds, isRaster);

    mlLoaded = false;

    mlMap = new maplibregl.Map({
      container: maplibreContainer,
      style,
      center: initialCenter,
      zoom: 14,
      attributionControl: false
    });

    mlMap.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

    mlMap.on('load', () => {
      if (seq !== mlInitSeq || !mlMap) return;
      mlLoaded = true;
      updateMapLibreRoute();
      updateMapLibreBreadcrumbs();
      updateMapLibreVehicle();
    });
  }

  function updateMapLibreRoute() {
    if (!mlMap || !mlLoaded) return;
    const src = mlMap.getSource('arahin-route') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const isCompassMode = $hudConfig.navigationMode === 'compass';
    const coords: [number, number][] = [];

    if (isCompassMode) {
      if (
        $telemetry.currentLocation &&
        $currentRoute?.destination &&
        $currentRoute.destination.lat !== 0
      ) {
        coords.push(
          [$telemetry.currentLocation.lng, $telemetry.currentLocation.lat],
          [$currentRoute.destination.lng, $currentRoute.destination.lat]
        );
      }
    } else if ($currentRoute?.points?.length) {
      for (const p of $currentRoute.points) {
        coords.push([p.lng, p.lat]);
      }
    }

    src.setData({
      type: 'FeatureCollection',
      features:
        coords.length >= 2
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: coords }
              }
            ]
          : []
    });

    if (mlMap.getLayer('arahin-route-line')) {
      mlMap.setPaintProperty('arahin-route-line', 'line-color', isCompassMode ? '#00e676' : '#00e5ff');
    }

    if (coords.length >= 2 && (!isFollowVehicle || !$telemetry.currentLocation)) {
      const bounds = new maplibregl.LngLatBounds(coords[0], coords[0]);
      for (const c of coords) bounds.extend(c);
      mlMap.fitBounds(bounds, { padding: 35, maxZoom: 16 });
    }
  }

  function updateMapLibreBreadcrumbs() {
    if (!mlMap || !mlLoaded) return;
    const src = mlMap.getSource('arahin-breadcrumbs') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const coords: [number, number][] =
      $hudConfig.navigationMode === 'compass' && $breadcrumbs && $breadcrumbs.length >= 2
        ? $breadcrumbs.map((b) => [b.lng, b.lat])
        : [];

    src.setData({
      type: 'FeatureCollection',
      features:
        coords.length >= 2
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: coords }
              }
            ]
          : []
    });
  }

  function updateMapLibreVehicle() {
    if (!mlMap || !mlLoaded || !$telemetry.currentLocation) return;
    const src = mlMap.getSource('arahin-vehicle') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const { lat, lng } = $telemetry.currentLocation;
    src.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { heading: $telemetry.heading || 0 },
          geometry: { type: 'Point', coordinates: [lng, lat] }
        }
      ]
    });

    if (isFollowVehicle) {
      mlMap.easeTo({ center: [lng, lat], duration: 250 });
    }
  }

  function fitRoute() {
    if (isOfflineVectorMode && mlMap) {
      if ($currentRoute?.points?.length) {
        const pts = $currentRoute.points;
        const bounds = new maplibregl.LngLatBounds([pts[0].lng, pts[0].lat], [pts[0].lng, pts[0].lat]);
        for (const p of pts) bounds.extend([p.lng, p.lat]);
        mlMap.fitBounds(bounds, { padding: 40, maxZoom: 16 });
      } else if ($telemetry.currentLocation) {
        mlMap.easeTo({
          center: [$telemetry.currentLocation.lng, $telemetry.currentLocation.lat],
          zoom: 16
        });
      }
      return;
    }
    if (!map) return;
    if (routePolyline) {
      map.fitBounds(routePolyline.getBounds(), { padding: [40, 40] });
    } else if ($telemetry.currentLocation) {
      map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16);
    }
  }

  function toggleFollow() {
    isFollowVehicle = !isFollowVehicle;
    if (isFollowVehicle && $telemetry.currentLocation) {
      if (isOfflineVectorMode && mlMap) {
        mlMap.easeTo({
          center: [$telemetry.currentLocation.lng, $telemetry.currentLocation.lat],
          duration: 250
        });
      } else if (map) {
        map.panTo([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], { animate: true });
      }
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
      if (isOfflineVectorMode && activePmtilesId && maplibreContainer) {
        initMapLibre(activePmtilesId);
      } else if (!isOfflineVectorMode && mapContainer) {
        initMap();
      }
    }
  });

  $: if (isOfflineVectorMode) {
    if (map) {
      destroyLeafletMap();
    }
    if (
      hasGpsLoaded &&
      maplibreContainer &&
      activePmtilesId &&
      (mlActivePackId !== activePmtilesId || mlActiveTheme !== $appTheme)
    ) {
      initMapLibre(activePmtilesId);
    }
  } else {
    if (mlMap) {
      destroyMapLibreMap();
    }
    if (hasGpsLoaded && mapContainer && !map) {
      initMap();
    }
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

  $: if (mlMap && mlLoaded && ($currentRoute !== undefined || $hudConfig !== undefined)) {
    updateMapLibreRoute();
  }

  $: if (mlMap && mlLoaded && $telemetry.currentLocation) {
    updateMapLibreVehicle();
  }

  $: if (mlMap && mlLoaded && ($breadcrumbs !== undefined || $hudConfig !== undefined)) {
    updateMapLibreBreadcrumbs();
  }

  onDestroy(() => {
    mlInitSeq++;
    destroyLeafletMap();
    destroyMapLibreMap();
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
      {#if isOfflineVectorMode}
        <span class="offline-vector-badge">{$t.offlineMaps.offlineVectorBadge}</span>
      {/if}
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
      {#if isOfflineVectorMode}
        <div class="maplibre-embed-container" bind:this={maplibreContainer}></div>
      {:else}
        <div class="leaflet-embed-container" bind:this={mapContainer}></div>
      {/if}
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

  .offline-vector-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    background: rgba(16, 185, 129, 0.18);
    color: #10b981;
    border: 1px solid rgba(16, 185, 129, 0.4);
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

  .leaflet-embed-container,
  .maplibre-embed-container {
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
