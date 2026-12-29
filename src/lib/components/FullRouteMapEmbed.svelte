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
  import type { RouteInfo, LatLng } from '../engine/types';
  import { HUD_COLOR_PALETTES } from '../engine/types';
  import {
    currentRoute,
    isJourneyActive,
    recoveryState,
    telemetry,
    getDeviceGpsLocation,
    breadcrumbs,
    loadRoute,
    appendRouteStop,
    addViaRouteStop,
    removeRouteStop,
    hudConfig,
    customOrigin,
    setCustomOrigin,
    clearCustomOrigin
  } from '../stores/spatialStore';
  import { offlineMapPackService, OpfsPmtilesSource } from '../services/OfflineMapPackService';
  import { appTheme } from '../stores/themeStore';
  import { t } from '../stores/localeStore';

  export let fullBleed: boolean = false;
  export let paused: boolean = false;

  const packState = offlineMapPackService.state;

  let mapViewportWrapper: HTMLDivElement;
  let mapResizeObserver: ResizeObserver | null = null;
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
  let approachPolyline: L.Polyline | null = null;
  let breadcrumbsPolyline: L.Polyline | null = null;
  let originMarker: L.Marker | null = null;
  let destMarker: L.Marker | null = null;
  let waypointMarkers: L.Marker[] = [];
  let vehicleMarker: L.Marker | null = null;
  let vehicleArrowEl: HTMLElement | null = null;
  let mlMarkers: maplibregl.Marker[] = [];
  let mlPopup: maplibregl.Popup | null = null;
  let isFollowVehicle = false;
  let hasUserMovedMap = false;
  let prevJourneyActive = false;
  let prevRoute: RouteInfo | null = null;
  let shouldFitNewRoute = false;
  let isQueryingGps = false;
  let lastPanMs = 0;
  let lastPanLat = NaN;
  let lastPanLng = NaN;
  let lastVehicleUpdateMs = 0;
  const VEHICLE_THROTTLE_MS = 66;
  const PAN_THROTTLE_MS = 220;
  let lastApproachRouteRef: RouteInfo | null = null;
  let lastApproachMode: string = 'none';
  let lastApproachUpdateMs = 0;
  let mlLastApproachRouteRef: RouteInfo | null = null;
  let mlLastApproachMode: string = 'none';
  let mlLastApproachUpdateMs = 0;

  $: activePmtilesId = $packState.activePmtilesId;
  $: isOfflineVectorMode = !!activePmtilesId;
  $: hasGpsLoaded = !!($telemetry.currentLocation || $currentRoute);

  function getActiveAccentHex(): string {
    return HUD_COLOR_PALETTES[$hudConfig.colorTheme || 'white']?.previewColor || '#7eb6ff';
  }

  function createMaterialIcon(name: string, className: string): HTMLSpanElement {
    const icon = document.createElement('span');
    icon.className = `material-symbols-outlined ${className}`;
    icon.textContent = name;
    return icon;
  }

  function createPopupCloseButton(onClose: () => void): HTMLButtonElement {
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'm3-popup-close-btn';
    closeBtn.setAttribute('aria-label', $t.trip.close);
    closeBtn.appendChild(createMaterialIcon('close', 'm3-popup-close-icon'));
    closeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onClose();
    });
    return closeBtn;
  }

  function createPopupActionButton(
    iconName: string,
    label: string,
    variantClass: string,
    onClick: () => void | Promise<void>
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `m3-popup-btn ${variantClass}`;
    btn.appendChild(createMaterialIcon(iconName, 'm3-popup-btn-icon'));

    const textSpan = document.createElement('span');
    textSpan.className = 'm3-popup-btn-label';
    textSpan.textContent = label;
    btn.appendChild(textSpan);

    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        await onClick();
      } finally {
        btn.disabled = false;
      }
    });
    return btn;
  }

  function buildMapClickPopupContent(
    lat: number,
    lng: number,
    onClose: () => void
  ): HTMLDivElement {
    const root = document.createElement('div');
    root.className = 'm3-map-popup';

    const header = document.createElement('div');
    header.className = 'm3-popup-header';

    const titleRow = document.createElement('div');
    titleRow.className = 'm3-popup-title-row';
    titleRow.appendChild(createMaterialIcon('location_on', 'm3-popup-pin-icon'));

    const coords = document.createElement('span');
    coords.className = 'm3-popup-coords';
    coords.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    titleRow.appendChild(coords);

    header.appendChild(titleRow);
    header.appendChild(createPopupCloseButton(onClose));
    root.appendChild(header);

    const actions = document.createElement('div');
    actions.className = 'm3-popup-actions';

    const hasActiveRoadRoute =
      $hudConfig.navigationMode !== 'compass' &&
      !!($currentRoute && $currentRoute.points && $currentRoute.points.length > 0);

    const triggerNewRoute = async () => {
      const origin = $customOrigin?.location || $telemetry.currentLocation || { lat: -6.175392, lng: 106.827153 };
      await loadRoute(
        origin,
        { lat, lng },
        $customOrigin?.name || $t.trip.myLocation,
        `${$t.map.destinationLabel} (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
        $telemetry.heading
      );
      onClose();
    };

    if (hasActiveRoadRoute) {
      actions.appendChild(
        createPopupActionButton(
          'add_location_alt',
          $t.map.addNextStop,
          'm3-popup-btn-primary-cyan',
          async () => {
            await appendRouteStop({ lat, lng });
            onClose();
          }
        )
      );
      actions.appendChild(
        createPopupActionButton(
          'alt_route',
          $t.map.addViaStop,
          'm3-popup-btn-tonal-amber',
          async () => {
            await addViaRouteStop({ lat, lng });
            onClose();
          }
        )
      );
      actions.appendChild(
        createPopupActionButton(
          'directions',
          $t.map.newRouteHere,
          'm3-popup-btn-outlined-blue',
          triggerNewRoute
        )
      );
    } else {
      actions.appendChild(
        createPopupActionButton(
          'directions',
          $t.map.routeHere,
          'm3-popup-btn-primary-blue',
          triggerNewRoute
        )
      );
      actions.appendChild(
        createPopupActionButton(
          'trip_origin',
          $t.map.setAsStart,
          'm3-popup-btn-outlined-blue',
          () => {
            setCustomOrigin({ lat, lng });
            onClose();
          }
        )
      );
    }

    root.appendChild(actions);
    return root;
  }

  function buildStopPopupContent(
    idx: number,
    lat: number,
    lng: number,
    onClose: () => void
  ): HTMLDivElement {
    const root = document.createElement('div');
    root.className = 'm3-map-popup m3-stop-popup';

    const header = document.createElement('div');
    header.className = 'm3-popup-header';

    const titleRow = document.createElement('div');
    titleRow.className = 'm3-popup-title-row';

    const badge = document.createElement('span');
    badge.className = 'm3-stop-badge';
    badge.textContent = String(idx + 1);
    titleRow.appendChild(badge);

    const title = document.createElement('span');
    title.className = 'm3-popup-stop-title';
    title.textContent = `${$t.map.stopLabel} ${idx + 1}`;
    titleRow.appendChild(title);

    header.appendChild(titleRow);
    header.appendChild(createPopupCloseButton(onClose));
    root.appendChild(header);

    const coords = document.createElement('div');
    coords.className = 'm3-popup-coords';
    coords.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    root.appendChild(coords);

    const actions = document.createElement('div');
    actions.className = 'm3-popup-actions';
    actions.appendChild(
      createPopupActionButton(
        'delete',
        $t.map.removeStop,
        'm3-popup-btn-tonal-red',
        async () => {
          await removeRouteStop(idx);
          onClose();
        }
      )
    );
    root.appendChild(actions);
    return root;
  }

  function buildEndpointPopupContent(
    badgeLabel: string,
    badgeColor: string,
    titleText: string,
    subtitleText: string,
    onClose?: () => void
  ): HTMLDivElement {
    const root = document.createElement('div');
    root.className = 'm3-map-popup m3-endpoint-popup';

    const header = document.createElement('div');
    header.className = 'm3-popup-header';

    const titleRow = document.createElement('div');
    titleRow.className = 'm3-popup-title-row';

    const badge = document.createElement('span');
    badge.className = 'm3-endpoint-badge';
    badge.style.background = badgeColor;
    badge.style.color = badgeColor === '#00e676' ? '#041e24' : '#ffffff';
    badge.textContent = badgeLabel;
    titleRow.appendChild(badge);

    const title = document.createElement('span');
    title.className = 'm3-popup-stop-title';
    title.textContent = titleText;
    titleRow.appendChild(title);

    header.appendChild(titleRow);
    if (onClose) {
      header.appendChild(createPopupCloseButton(onClose));
    }
    root.appendChild(header);

    const subtitle = document.createElement('div');
    subtitle.className = 'm3-popup-subtitle';
    subtitle.textContent = subtitleText;
    root.appendChild(subtitle);

    return root;
  }

  function buildCustomOriginPopupContent(name: string, onClose: () => void): HTMLDivElement {
    const root = buildEndpointPopupContent('A', '#10b981', $t.map.customStart, name, onClose);
    const actions = document.createElement('div');
    actions.className = 'm3-popup-actions';
    actions.appendChild(
      createPopupActionButton(
        'close',
        $t.map.clearStart,
        'm3-popup-btn-tonal-red',
        () => {
          clearCustomOrigin();
          onClose();
        }
      )
    );
    root.appendChild(actions);
    return root;
  }

  function createMapLibrePinElement(color: string, label: string): HTMLDivElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'm3-ml-pin-wrapper';

    const pin = document.createElement('div');
    pin.className = 'm3-map-pin-shape';
    pin.style.background = color;
    if (color === '#00e676') {
      pin.style.color = '#041e24';
    }

    const span = document.createElement('span');
    span.className = 'm3-map-pin-label';
    span.textContent = label;

    pin.appendChild(span);
    wrapper.appendChild(pin);
    return wrapper;
  }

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
        <div class="m3-vehicle-arrow" style="
          width: 28px;
          height: 28px;
          background: var(--md-sys-color-primary);
          border: 2.5px solid #ffffff;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4);
          transform: rotate(${Math.round(heading)}deg);
          transition: transform 0.1s linear;
        ">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="var(--md-sys-color-on-primary, #ffffff)">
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

    const initialCenter: [number, number] = $telemetry.currentLocation
      ? [$telemetry.currentLocation.lat, $telemetry.currentLocation.lng]
      : $customOrigin?.location
        ? [$customOrigin.location.lat, $customOrigin.location.lng]
        : $currentRoute?.points?.length
          ? [$currentRoute.points[0].lat, $currentRoute.points[0].lng]
          : $currentRoute?.destination && $currentRoute.destination.lat !== 0
            ? [$currentRoute.destination.lat, $currentRoute.destination.lng]
            : [-6.2088, 106.8456];

    map = L.map(mapContainer, {
      center: initialCenter,
      zoom: 16,
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true
    });

    const isLight = $appTheme === 'light';
    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      minZoom: 2,
      className: isLight ? 'osm-light-tiles' : 'osm-dark-tiles'
    }).addTo(map);

    if (!fullBleed) {
      L.control.zoom({ position: 'bottomright' }).addTo(map);
    }

    // Disengage auto-follow and respect user's manual pan/zoom immediately
    map.on('dragstart', () => {
      isFollowVehicle = false;
      hasUserMovedMap = true;
    });
    mapContainer?.addEventListener(
      'wheel',
      () => {
        hasUserMovedMap = true;
      },
      { passive: true }
    );

    // Allow clicking / tapping anywhere on map to drop target pin
    map.on('click', (e: L.LeafletMouseEvent) => {
      const { lat, lng } = e.latlng;
      const popupContent = buildMapClickPopupContent(lat, lng, () => map?.closePopup());

      if (map) {
        L.popup({ closeButton: false, offset: [0, -10] })
          .setLatLng(e.latlng)
          .setContent(popupContent)
          .openOn(map);
      }
    });

    updateMapLayers();
    updateApproachLayer();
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
    for (const marker of waypointMarkers) {
      map.removeLayer(marker);
    }
    waypointMarkers = [];

    const isCompassMode = $hudConfig.navigationMode === 'compass';

    if (isCompassMode) {
      // In Compass / Off-Road Mode: Only show destination pin and direct dashed line from vehicle
      if ($currentRoute && $currentRoute.destination && $currentRoute.destination.lat !== 0) {
        const dest = $currentRoute.destination;
        destMarker = L.marker([dest.lat, dest.lng], {
          icon: createCustomIcon('#00e676', '⚑')
        })
          .addTo(map)
          .bindPopup(
            buildEndpointPopupContent(
              '⚑',
              '#00e676',
              $t.map.offRoadWaypoint,
              $currentRoute.destinationName || $t.map.targetFallback,
              () => map?.closePopup()
            ),
            { closeButton: false }
          );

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

      const accentHex = getActiveAccentHex();

      // Outer Glow / Casing Polyline
      casingPolyline = L.polyline(latLngs, {
        color: accentHex,
        weight: 8,
        opacity: 0.35,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);

      // Core Active Route Line
      routePolyline = L.polyline(latLngs, {
        color: accentHex,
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
        .bindPopup(
          buildEndpointPopupContent(
            'A',
            '#10b981',
            $t.map.originLabel,
            $currentRoute.originName || $t.map.startingPoint,
            () => map?.closePopup()
          ),
          { closeButton: false }
        );

      // Intermediate Waypoint Stop Pins (1, 2, 3...)
      if ($currentRoute.waypoints?.length) {
        $currentRoute.waypoints.forEach((wp, idx) => {
          if (!map) return;
          const marker = L.marker([wp.lat, wp.lng], {
            icon: createCustomIcon('#f59e0b', String(idx + 1))
          }).addTo(map);
          marker.bindPopup(
            buildStopPopupContent(idx, wp.lat, wp.lng, () => map?.closePopup()),
            { closeButton: false }
          );
          waypointMarkers.push(marker);
        });
      }

      // Destination Pin (B)
      const destNode = $currentRoute.points[$currentRoute.points.length - 1];
      destMarker = L.marker([destNode.lat, destNode.lng], {
        icon: createCustomIcon('#ea4335', 'B')
      })
        .addTo(map)
        .bindPopup(
          buildEndpointPopupContent(
            'B',
            '#ea4335',
            $t.map.destinationLabel,
            $currentRoute.destinationName || $t.map.endPoint,
            () => map?.closePopup()
          ),
          { closeButton: false }
        );

      // Camera auto-fit is handled once on initial route load via shouldFitNewRoute
      // so interactive waypoint clicks and transport-mode tweaks never hijack the map view.
    } else if (!$currentRoute && $customOrigin) {
      originMarker = L.marker([$customOrigin.location.lat, $customOrigin.location.lng], {
        icon: createCustomIcon('#10b981', 'A')
      })
        .addTo(map)
        .bindPopup(
          buildCustomOriginPopupContent($customOrigin.name, () => map?.closePopup()),
          { closeButton: false }
        );
    } else if ($telemetry.currentLocation && !prevRoute && !hasUserMovedMap) {
      map.setView([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], 16);
    }
  }

  function shouldPanToVehicle(now: number, lat: number, lng: number): boolean {
    if (now - lastPanMs < PAN_THROTTLE_MS) return false;
    if (!Number.isFinite(lastPanLat) || !Number.isFinite(lastPanLng)) return true;
    const dLat = lat - lastPanLat;
    const dLng = lng - lastPanLng;
    return dLat * dLat + dLng * dLng >= 0.000015 * 0.000015;
  }

  function updateVehicleMarker() {
    if (!map || paused || !$telemetry.currentLocation) return;

    const { lat, lng } = $telemetry.currentLocation;
    const heading = $telemetry.heading || 0;

    if (!vehicleMarker) {
      vehicleMarker = L.marker([lat, lng], {
        icon: createVehicleIcon(heading),
        zIndexOffset: 1000
      }).addTo(map);
      vehicleArrowEl = (vehicleMarker.getElement()?.querySelector('.m3-vehicle-arrow') as HTMLElement | null) ?? null;
    } else {
      vehicleMarker.setLatLng([lat, lng]);
      if (!vehicleArrowEl || !vehicleArrowEl.isConnected) {
        vehicleArrowEl = (vehicleMarker.getElement()?.querySelector('.m3-vehicle-arrow') as HTMLElement | null) ?? null;
      }
      if (vehicleArrowEl) {
        vehicleArrowEl.style.transform = `rotate(${Math.round(heading)}deg)`;
      } else {
        vehicleMarker.setIcon(createVehicleIcon(heading));
        vehicleArrowEl = (vehicleMarker.getElement()?.querySelector('.m3-vehicle-arrow') as HTMLElement | null) ?? null;
      }
    }

    if (isFollowVehicle && ($isJourneyActive || $telemetry.isSimulating) && map) {
      const now = Date.now();
      if (shouldPanToVehicle(now, lat, lng)) {
        lastPanMs = now;
        lastPanLat = lat;
        lastPanLng = lng;
        map.panTo([lat, lng], {
          animate: true,
          duration: 0.28,
          easeLinearity: 1.0,
          noMoveStart: true
        });
      }
    }
  }

  function destroyLeafletMap() {
    if (map) {
      for (const marker of waypointMarkers) {
        map.removeLayer(marker);
      }
      waypointMarkers = [];
      if (approachPolyline) {
        map.removeLayer(approachPolyline);
        approachPolyline = null;
      }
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
    vehicleArrowEl = null;
    lastPanMs = 0;
    lastPanLat = NaN;
    lastPanLng = NaN;
    lastApproachRouteRef = null;
    lastApproachMode = 'none';
    lastApproachUpdateMs = 0;
  }

  function destroyMapLibreMap() {
    for (const marker of mlMarkers) {
      marker.remove();
    }
    mlMarkers = [];
    if (mlPopup) {
      mlPopup.remove();
      mlPopup = null;
    }
    if (mlMap) {
      mlMap.remove();
      mlMap = null;
    }
    mlLoaded = false;
    mlActivePackId = null;
    lastPanMs = 0;
    lastPanLat = NaN;
    lastPanLng = NaN;
    lastVehicleUpdateMs = 0;
    mlLastApproachRouteRef = null;
    mlLastApproachMode = 'none';
    mlLastApproachUpdateMs = 0;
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

    const accentHex = getActiveAccentHex();

    layers.push(
      {
        id: 'arahin-route-casing',
        type: 'line',
        source: 'arahin-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': accentHex,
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
          'line-color': $hudConfig.navigationMode === 'compass' ? '#00e676' : accentHex,
          'line-width': 4.5,
          'line-opacity': 0.95
        }
      },
      {
        id: 'arahin-approach-line',
        type: 'line',
        source: 'arahin-approach',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#f59e0b',
          'line-width': 4,
          'line-opacity': 0.92,
          'line-dasharray': [2, 2]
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
          'circle-color': accentHex,
          'circle-opacity': 0.25
        }
      },
      {
        id: 'arahin-vehicle-dot',
        type: 'circle',
        source: 'arahin-vehicle',
        paint: {
          'circle-radius': 7,
          'circle-color': accentHex,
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
        'arahin-approach': {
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

    // Disengage auto-follow and respect user's manual pan/zoom immediately
    mlMap.on('dragstart', () => {
      isFollowVehicle = false;
      hasUserMovedMap = true;
    });
    maplibreContainer?.addEventListener(
      'wheel',
      () => {
        hasUserMovedMap = true;
      },
      { passive: true }
    );

    mlMap.on('click', (e) => {
      if (seq !== mlInitSeq || !mlMap) return;
      if (mlPopup) {
        mlPopup.remove();
        mlPopup = null;
      }
      const popup = new maplibregl.Popup({ closeButton: false, offset: 12 });
      const content = buildMapClickPopupContent(e.lngLat.lat, e.lngLat.lng, () => {
        popup.remove();
        if (mlPopup === popup) mlPopup = null;
      });
      popup.setLngLat(e.lngLat).setDOMContent(content).addTo(mlMap);
      mlPopup = popup;
    });

    mlMap.on('load', () => {
      if (seq !== mlInitSeq || !mlMap) return;
      mlLoaded = true;
      updateMapLibreRoute();
      updateMapLibreApproach();
      updateMapLibreBreadcrumbs();
      updateMapLibreVehicle();
    });
  }

  function addMapLibreMarker(
    lng: number,
    lat: number,
    color: string,
    label: string,
    buildPopup: (onClose: () => void) => HTMLDivElement
  ) {
    if (!mlMap) return;
    const popup = new maplibregl.Popup({ closeButton: false, offset: 14 });
    const content = buildPopup(() => {
      popup.remove();
      if (mlPopup === popup) mlPopup = null;
    });
    popup.setDOMContent(content);

    const pinEl = createMapLibrePinElement(color, label);
    pinEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (!mlMap) return;
      if (mlPopup && mlPopup !== popup) {
        mlPopup.remove();
      }
      if (popup.isOpen()) {
        popup.remove();
        mlPopup = null;
      } else {
        popup.setLngLat([lng, lat]).addTo(mlMap);
        mlPopup = popup;
      }
    });

    const marker = new maplibregl.Marker({ element: pinEl, anchor: 'bottom' })
      .setLngLat([lng, lat])
      .addTo(mlMap);
    mlMarkers.push(marker);
  }

  function updateMapLibreRoute() {
    if (!mlMap || !mlLoaded) return;
    const src = mlMap.getSource('arahin-route') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    for (const marker of mlMarkers) {
      marker.remove();
    }
    mlMarkers = [];

    const isCompassMode = $hudConfig.navigationMode === 'compass';
    const coords: [number, number][] = [];

    if (isCompassMode) {
      if ($currentRoute?.destination && $currentRoute.destination.lat !== 0) {
        const dest = $currentRoute.destination;
        addMapLibreMarker(dest.lng, dest.lat, '#00e676', '⚑', (onClose) =>
          buildEndpointPopupContent(
            '⚑',
            '#00e676',
            $t.map.offRoadWaypoint,
            $currentRoute?.destinationName || $t.map.targetFallback,
            onClose
          )
        );
        if ($telemetry.currentLocation) {
          coords.push(
            [$telemetry.currentLocation.lng, $telemetry.currentLocation.lat],
            [dest.lng, dest.lat]
          );
        }
      }
    } else if ($currentRoute?.points?.length) {
      for (const p of $currentRoute.points) {
        coords.push([p.lng, p.lat]);
      }

      const originNode = $currentRoute.points[0];
      addMapLibreMarker(originNode.lng, originNode.lat, '#10b981', 'A', (onClose) =>
        buildEndpointPopupContent(
          'A',
          '#10b981',
          $t.map.originLabel,
          $currentRoute?.originName || $t.map.startingPoint,
          onClose
        )
      );

      for (const [idx, wp] of ($currentRoute.waypoints ?? []).entries()) {
        addMapLibreMarker(wp.lng, wp.lat, '#f59e0b', String(idx + 1), (onClose) =>
          buildStopPopupContent(idx, wp.lat, wp.lng, onClose)
        );
      }

      const destNode = $currentRoute.points[$currentRoute.points.length - 1];
      addMapLibreMarker(destNode.lng, destNode.lat, '#ea4335', 'B', (onClose) =>
        buildEndpointPopupContent(
          'B',
          '#ea4335',
          $t.map.destinationLabel,
          $currentRoute?.destinationName || $t.map.endPoint,
          onClose
        )
      );
    } else if (!$currentRoute && $customOrigin) {
      addMapLibreMarker($customOrigin.location.lng, $customOrigin.location.lat, '#10b981', 'A', (onClose) =>
        buildCustomOriginPopupContent($customOrigin.name, onClose)
      );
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
      mlMap.setPaintProperty('arahin-route-line', 'line-color', isCompassMode ? '#00e676' : getActiveAccentHex());
    }
  }

  function getApproachCoords(): LatLng[] {
    if (($recoveryState.approachRoute?.points?.length ?? 0) >= 2) {
      return $recoveryState.approachRoute!.points;
    }
    if ($recoveryState.targetPoint && $telemetry.currentLocation && $recoveryState.mode !== 'none') {
      return [$telemetry.currentLocation, $recoveryState.targetPoint];
    }
    return [];
  }

  function updateMapLibreApproach() {
    if (!mlMap || !mlLoaded) return;
    const mode = $recoveryState.mode;
    const approachRoute = $recoveryState.approachRoute;

    if (mode === 'none') {
      if (mlLastApproachMode === 'none') return;
      const src = mlMap.getSource('arahin-approach') as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData({ type: 'FeatureCollection', features: [] });
      }
      mlLastApproachMode = 'none';
      mlLastApproachRouteRef = null;
      mlLastApproachUpdateMs = 0;
      return;
    }

    const isRoadApproach =
      (mode === 'to_start_road' || mode === 'gpx_rejoin_road') &&
      (approachRoute?.points?.length ?? 0) >= 2;

    if (isRoadApproach) {
      if (mlLastApproachMode === mode && mlLastApproachRouteRef === approachRoute) {
        return;
      }
    } else {
      const now = Date.now();
      if (mlLastApproachMode === mode && now - mlLastApproachUpdateMs < VEHICLE_THROTTLE_MS) {
        return;
      }
      mlLastApproachUpdateMs = now;
    }

    const src = mlMap.getSource('arahin-approach') as maplibregl.GeoJSONSource | undefined;
    if (!src) return;

    const coords: [number, number][] = getApproachCoords().map((p) => [p.lng, p.lat]);
    if (coords.length < 2) {
      if (mlLastApproachMode !== 'none') {
        src.setData({ type: 'FeatureCollection', features: [] });
      }
      mlLastApproachMode = 'none';
      mlLastApproachRouteRef = null;
      return;
    }

    src.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: coords }
        }
      ]
    });
    mlLastApproachMode = mode;
    mlLastApproachRouteRef = isRoadApproach ? approachRoute : null;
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
    if (!mlMap || !mlLoaded || paused || !$telemetry.currentLocation) return;
    const now = Date.now();
    const { lat, lng } = $telemetry.currentLocation;

    if (now - lastVehicleUpdateMs >= VEHICLE_THROTTLE_MS) {
      const src = mlMap.getSource('arahin-vehicle') as maplibregl.GeoJSONSource | undefined;
      if (src) {
        lastVehicleUpdateMs = now;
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
      }
    }

    if (isFollowVehicle && ($isJourneyActive || $telemetry.isSimulating) && shouldPanToVehicle(now, lat, lng)) {
      lastPanMs = now;
      lastPanLat = lat;
      lastPanLng = lng;
      mlMap.easeTo({
        center: [lng, lat],
        duration: 260,
        easing: (t) => t
      });
    }
  }

  export function fitRoute() {
    hasUserMovedMap = false;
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

  export function recenterOnVehicle() {
    centerOnVehicle();
  }

  function centerOnVehicle() {
    if (!$telemetry.currentLocation) return;
    if (isOfflineVectorMode && mlMap) {
      mlMap.easeTo({
        center: [$telemetry.currentLocation.lng, $telemetry.currentLocation.lat],
        duration: 250
      });
    } else if (map) {
      map.panTo([$telemetry.currentLocation.lat, $telemetry.currentLocation.lng], { animate: true });
    }
  }

  function toggleFollow() {
    isFollowVehicle = !isFollowVehicle;
    if (isFollowVehicle) {
      centerOnVehicle();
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

  function zoomMap(delta: number) {
    if (map) {
      map.setZoom(map.getZoom() + delta);
    } else if (mlMap) {
      mlMap.zoomTo(mlMap.getZoom() + delta);
    }
  }

  onMount(() => {
    if (typeof ResizeObserver !== 'undefined' && mapViewportWrapper) {
      mapResizeObserver = new ResizeObserver(() => {
        map?.invalidateSize({ animate: false });
        mlMap?.resize();
      });
      mapResizeObserver.observe(mapViewportWrapper);
    }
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

  function updateApproachLayer() {
    if (!map) return;
    const mode = $recoveryState.mode;
    const approachRoute = $recoveryState.approachRoute;

    if (mode === 'none') {
      if (!approachPolyline) {
        lastApproachMode = 'none';
        lastApproachRouteRef = null;
        return;
      }
      map.removeLayer(approachPolyline);
      approachPolyline = null;
      lastApproachMode = 'none';
      lastApproachRouteRef = null;
      lastApproachUpdateMs = 0;
      return;
    }

    const isRoadApproach =
      (mode === 'to_start_road' || mode === 'gpx_rejoin_road') &&
      (approachRoute?.points?.length ?? 0) >= 2;

    if (isRoadApproach) {
      if (
        lastApproachMode === mode &&
        lastApproachRouteRef === approachRoute &&
        approachPolyline
      ) {
        return;
      }
    } else {
      const now = Date.now();
      if (
        lastApproachMode === mode &&
        approachPolyline &&
        now - lastApproachUpdateMs < VEHICLE_THROTTLE_MS
      ) {
        return;
      }
      lastApproachUpdateMs = now;
    }

    const coords = getApproachCoords();
    if (coords.length < 2) {
      if (approachPolyline) {
        map.removeLayer(approachPolyline);
        approachPolyline = null;
      }
      lastApproachMode = 'none';
      lastApproachRouteRef = null;
      return;
    }

    const latLngs = coords.map((p) => [p.lat, p.lng] as [number, number]);
    if (!approachPolyline) {
      approachPolyline = L.polyline(latLngs, {
        color: '#f59e0b',
        weight: 4,
        opacity: 0.92,
        dashArray: '8, 8',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);
    } else {
      approachPolyline.setLatLngs(latLngs);
    }
    lastApproachMode = mode;
    lastApproachRouteRef = isRoadApproach ? approachRoute : null;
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

  $: navMode = $hudConfig.navigationMode;

  $: {
    if ($isJourneyActive && !prevJourneyActive) {
      isFollowVehicle = true;
      if (!paused) {
        centerOnVehicle();
      }
    } else if (!$isJourneyActive && prevJourneyActive) {
      isFollowVehicle = false;
    }
    prevJourneyActive = $isJourneyActive;
  }

  $: if ($currentRoute !== prevRoute) {
    const hadRoute = prevRoute !== null;
    prevRoute = $currentRoute;
    if ($currentRoute && !$isJourneyActive) {
      isFollowVehicle = false;
      // Only auto-fit when loading a first route AND the user hasn't manually panned/zoomed.
      if (!hadRoute && !hasUserMovedMap) {
        shouldFitNewRoute = true;
      }
    }
  }

  $: if (map && $appTheme) {
    updateMapTheme();
  }

  $: if (map && ($currentRoute !== undefined || navMode !== undefined || $customOrigin !== undefined || $t !== undefined)) {
    updateMapLayers();
    updateApproachLayer();
  }

  $: if (!paused && map && $telemetry.currentLocation) {
    updateVehicleMarker();
  }

  $: if (!paused && map && ($breadcrumbs !== undefined || navMode !== undefined)) {
    updateBreadcrumbsLayer();
  }

  $: if (!paused && map && $recoveryState !== undefined) {
    updateApproachLayer();
  }

  $: if (!paused && map && $recoveryState.mode !== 'none' && $telemetry.currentLocation !== undefined) {
    updateApproachLayer();
  }

  $: if (mlMap && mlLoaded && ($currentRoute !== undefined || navMode !== undefined || $customOrigin !== undefined || $t !== undefined)) {
    updateMapLibreRoute();
  }

  $: if (!paused && mlMap && mlLoaded && $telemetry.currentLocation) {
    updateMapLibreVehicle();
  }

  $: if (!paused && mlMap && mlLoaded && ($breadcrumbs !== undefined || navMode !== undefined)) {
    updateMapLibreBreadcrumbs();
  }

  $: if (!paused && mlMap && mlLoaded && $recoveryState !== undefined) {
    updateMapLibreApproach();
  }

  $: if (!paused && mlMap && mlLoaded && $recoveryState.mode !== 'none' && $telemetry.currentLocation !== undefined) {
    updateMapLibreApproach();
  }

  $: if ($hudConfig.colorTheme !== undefined) {
    const accentHex = getActiveAccentHex();
    const isCompass = $hudConfig.navigationMode === 'compass';

    if (map && !isCompass) {
      casingPolyline?.setStyle({ color: accentHex });
      routePolyline?.setStyle({ color: accentHex });
    }

    if (mlMap && mlLoaded) {
      if (mlMap.getLayer('arahin-route-casing')) {
        mlMap.setPaintProperty('arahin-route-casing', 'line-color', accentHex);
      }
      if (mlMap.getLayer('arahin-route-line')) {
        mlMap.setPaintProperty('arahin-route-line', 'line-color', isCompass ? '#00e676' : accentHex);
      }
      if (mlMap.getLayer('arahin-vehicle-halo')) {
        mlMap.setPaintProperty('arahin-vehicle-halo', 'circle-color', accentHex);
      }
      if (mlMap.getLayer('arahin-vehicle-dot')) {
        mlMap.setPaintProperty('arahin-vehicle-dot', 'circle-color', accentHex);
      }
    }
  }

  $: if (shouldFitNewRoute && (map || (mlMap && mlLoaded))) {
    shouldFitNewRoute = false;
    fitRoute();
  }

  onDestroy(() => {
    mlInitSeq++;
    if (mapResizeObserver) {
      mapResizeObserver.disconnect();
      mapResizeObserver = null;
    }
    destroyLeafletMap();
    destroyMapLibreMap();
  });
</script>

<div class="m3-embed-map-card" class:full-bleed={fullBleed}>
  {#if !fullBleed}
    <div class="embed-map-header">
      <div class="header-left">
        <span class="material-symbols-outlined map-icon">
          {$hudConfig.navigationMode === 'compass' ? 'explore' : 'map'}
        </span>
        <span class="m3-card-title">
          {$hudConfig.navigationMode === 'compass' ? $t.map.tacticalTrailMap : $t.map.titleOverview}
        </span>
        {#if $currentRoute?.waypoints?.length}
          <span class="stops-count-badge">+{$currentRoute.waypoints.length} {$t.map.stopLabel}</span>
        {/if}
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
            title={isFollowVehicle ? $t.map.autoFollowing : $t.map.followVehicle}
          >
            <span class="material-symbols-outlined">
              {isFollowVehicle ? 'navigation' : 'near_me'}
            </span>
          </button>

          <button
            class="m3-mini-icon-btn"
            on:click={fitRoute}
            title={$t.map.fitFullRouteOrCenter}
          >
            <span class="material-symbols-outlined">fit_screen</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}

  <div class="map-viewport-wrapper" bind:this={mapViewportWrapper}>
    {#if hasGpsLoaded}
      {#if isOfflineVectorMode}
        <div class="maplibre-embed-container" bind:this={maplibreContainer}></div>
      {:else}
        <div class="leaflet-embed-container" bind:this={mapContainer}></div>
      {/if}
      {#if !$currentRoute && !fullBleed}
        <div class="map-overlay-placeholder">
          <span class="material-symbols-outlined placeholder-icon">near_me</span>
          <span>{$t.app.searchPlaceholder}</span>
        </div>
      {/if}

      {#if fullBleed}
        <div class="floating-map-controls">
          {#if isOfflineVectorMode}
            <span class="offline-vector-badge">{$t.offlineMaps.offlineVectorBadge}</span>
          {/if}
          {#if $currentRoute?.waypoints?.length}
            <span class="stops-count-badge">+{$currentRoute.waypoints.length} {$t.map.stopLabel}</span>
          {/if}
          {#if $telemetry.isSimulating}
            <span class="sim-pulse-badge">{$t.map.simLive}</span>
          {/if}
          <div class="floating-map-btn-stack">
            {#if $isJourneyActive || $telemetry.isSimulating}
              <button
                class="m3-mini-icon-btn floating-ctrl-btn {isFollowVehicle ? 'active-follow' : ''}"
                on:click={toggleFollow}
                title={isFollowVehicle ? $t.map.autoFollowing : $t.map.followVehicle}
                aria-label={isFollowVehicle ? $t.map.autoFollowing : $t.map.followVehicle}
              >
                <span class="material-symbols-outlined">
                  {isFollowVehicle ? 'navigation' : 'near_me'}
                </span>
              </button>
            {/if}
            <button
              class="m3-mini-icon-btn floating-ctrl-btn"
              on:click={fitRoute}
              title={$t.map.fitFullRouteOrCenter}
              aria-label={$t.map.fitFullRouteOrCenter}
            >
              <span class="material-symbols-outlined">fit_screen</span>
            </button>
            <button
              class="m3-mini-icon-btn floating-ctrl-btn"
              on:click={() => zoomMap(1)}
              title={$t.map.zoomIn}
              aria-label={$t.map.zoomIn}
            >
              <span class="material-symbols-outlined">add</span>
            </button>
            <button
              class="m3-mini-icon-btn floating-ctrl-btn"
              on:click={() => zoomMap(-1)}
              title={$t.map.zoomOut}
              aria-label={$t.map.zoomOut}
            >
              <span class="material-symbols-outlined">remove</span>
            </button>
          </div>
        </div>
      {/if}
    {:else}
      <div class="gps-loading-screen">
        <div class="gps-radar-pulse">
          <span class="material-symbols-outlined radar-icon">satellite_alt</span>
        </div>
        <div class="gps-loading-title">{$t.map.acquiringGps}</div>
        <div class="gps-loading-desc">
          {$t.map.gpsLoadingDesc}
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

  .m3-embed-map-card.full-bleed {
    padding: 0;
    border: none;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
    gap: 0;
    min-height: 0;
    width: 100%;
    height: 100%;
  }

  .m3-embed-map-card.full-bleed .map-viewport-wrapper {
    border: none;
    border-radius: 0;
    min-height: 0;
    height: 100%;
  }

  .m3-embed-map-card.full-bleed .leaflet-embed-container,
  .m3-embed-map-card.full-bleed .maplibre-embed-container,
  .m3-embed-map-card.full-bleed .gps-loading-screen {
    min-height: 0;
    height: 100%;
  }

  .floating-map-controls {
    position: absolute;
    bottom: 16px;
    left: 14px;
    z-index: 450;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    pointer-events: none;
  }

  .floating-map-btn-stack {
    display: flex;
    flex-direction: row;
    gap: 6px;
    pointer-events: auto;
  }

  .floating-ctrl-btn {
    width: 36px;
    height: 36px;
    background: rgba(19, 19, 20, 0.82);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    box-shadow: var(--md-elevation-2);
    cursor: pointer;
  }

  :global(:root[data-theme="light"]) .floating-ctrl-btn {
    background: rgba(255, 255, 255, 0.88);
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

  .stops-count-badge {
    font-family: var(--md-sys-typescale-font-mono);
    font-size: 9px;
    font-weight: 800;
    padding: 2px 6px;
    border-radius: var(--md-shape-corner-extra-small);
    background: rgba(245, 158, 11, 0.18);
    color: #f59e0b;
    border: 1px solid rgba(245, 158, 11, 0.42);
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
    background: color-mix(in srgb, var(--md-sys-color-primary) 12%, transparent);
    border: 1.5px solid color-mix(in srgb, var(--md-sys-color-primary) 40%, transparent);
    animation: radarPulse 2s infinite ease-out;
  }

  @keyframes radarPulse {
    0% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--md-sys-color-primary) 40%, transparent);
      transform: scale(0.96);
    }
    70% {
      box-shadow: 0 0 0 16px color-mix(in srgb, var(--md-sys-color-primary) 0%, transparent);
      transform: scale(1.04);
    }
    100% {
      box-shadow: 0 0 0 0 color-mix(in srgb, var(--md-sys-color-primary) 0%, transparent);
      transform: scale(0.96);
    }
  }

  .radar-icon {
    font-size: 30px;
    color: var(--md-sys-color-primary);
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

  /* MapLibre custom pin DOM structure */
  .map-viewport-wrapper :global(.m3-ml-pin-wrapper) {
    width: 26px;
    height: 26px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .map-viewport-wrapper :global(.m3-map-pin-shape) {
    width: 26px;
    height: 26px;
    border-radius: 50% 50% 50% 0;
    transform: rotate(-45deg);
    display: flex;
    align-items: center;
    justify-content: center;
    border: 2px solid #ffffff;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.4);
    color: #ffffff;
    font-weight: 800;
    font-size: 11px;
    font-family: 'Roboto', sans-serif;
  }

  .map-viewport-wrapper :global(.m3-map-pin-label) {
    transform: rotate(45deg);
    line-height: 1;
  }

  /* M3 Theme-aware Popup Shell (Leaflet & MapLibre) */
  .map-viewport-wrapper :global(.leaflet-popup-content-wrapper),
  .map-viewport-wrapper :global(.maplibregl-popup-content) {
    background: var(--md-sys-color-surface-container-high, #1e2430);
    color: var(--md-sys-color-on-surface, #f8fafc);
    border: 1px solid var(--md-sys-color-outline-variant, rgba(148, 163, 184, 0.25));
    border-radius: 14px;
    padding: 0;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.36);
  }

  .map-viewport-wrapper :global(.leaflet-popup-content) {
    margin: 0;
    width: auto !important;
  }

  .map-viewport-wrapper :global(.leaflet-popup-tip) {
    background: var(--md-sys-color-surface-container-high, #1e2430);
    border: 1px solid var(--md-sys-color-outline-variant, rgba(148, 163, 184, 0.25));
    box-shadow: none;
  }

  .map-viewport-wrapper :global(.maplibregl-popup-anchor-top .maplibregl-popup-tip),
  .map-viewport-wrapper :global(.maplibregl-popup-anchor-top-left .maplibregl-popup-tip),
  .map-viewport-wrapper :global(.maplibregl-popup-anchor-top-right .maplibregl-popup-tip) {
    border-bottom-color: var(--md-sys-color-surface-container-high, #1e2430);
  }

  .map-viewport-wrapper :global(.maplibregl-popup-anchor-bottom .maplibregl-popup-tip),
  .map-viewport-wrapper :global(.maplibregl-popup-anchor-bottom-left .maplibregl-popup-tip),
  .map-viewport-wrapper :global(.maplibregl-popup-anchor-bottom-right .maplibregl-popup-tip) {
    border-top-color: var(--md-sys-color-surface-container-high, #1e2430);
  }

  .map-viewport-wrapper :global(.maplibregl-popup-anchor-left .maplibregl-popup-tip) {
    border-right-color: var(--md-sys-color-surface-container-high, #1e2430);
  }

  .map-viewport-wrapper :global(.maplibregl-popup-anchor-right .maplibregl-popup-tip) {
    border-left-color: var(--md-sys-color-surface-container-high, #1e2430);
  }

  /* Redesigned M3 Popup Content */
  .map-viewport-wrapper :global(.m3-map-popup) {
    padding: 10px 11px 11px;
    min-width: 210px;
    max-width: 255px;
    font-family: var(--md-sys-typescale-font-brand, 'Roboto', sans-serif);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .map-viewport-wrapper :global(.m3-endpoint-popup) {
    min-width: 170px;
    gap: 5px;
  }

  .map-viewport-wrapper :global(.m3-popup-header) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .map-viewport-wrapper :global(.m3-popup-title-row) {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }

  .map-viewport-wrapper :global(.m3-popup-pin-icon) {
    font-size: 16px;
    color: var(--md-sys-color-primary);
    flex-shrink: 0;
  }

  .map-viewport-wrapper :global(.m3-popup-coords) {
    font-family: var(--md-sys-typescale-font-mono, monospace);
    font-size: 10.5px;
    font-weight: 600;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    background: var(--md-sys-color-surface-container, rgba(15, 23, 42, 0.4));
    border: 1px solid var(--md-sys-color-outline-variant, rgba(148, 163, 184, 0.22));
    padding: 2px 7px;
    border-radius: 6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .map-viewport-wrapper :global(.m3-stop-badge),
  .map-viewport-wrapper :global(.m3-endpoint-badge) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    font-size: 11px;
    font-weight: 800;
    flex-shrink: 0;
  }

  .map-viewport-wrapper :global(.m3-stop-badge) {
    background: #f59e0b;
    color: #1f1300;
  }

  .map-viewport-wrapper :global(.m3-popup-stop-title) {
    font-size: 12px;
    font-weight: 700;
    color: var(--md-sys-color-on-surface, #f8fafc);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .map-viewport-wrapper :global(.m3-popup-subtitle) {
    font-size: 11px;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    line-height: 1.35;
  }

  .map-viewport-wrapper :global(.m3-popup-close-btn) {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--md-sys-color-on-surface-variant, #94a3b8);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
    padding: 0;
    transition: background 0.15s ease, color 0.15s ease;
  }

  .map-viewport-wrapper :global(.m3-popup-close-btn:hover) {
    background: var(--md-sys-color-surface-container-highest, rgba(148, 163, 184, 0.2));
    color: var(--md-sys-color-on-surface, #f8fafc);
  }

  .map-viewport-wrapper :global(.m3-popup-close-icon) {
    font-size: 15px;
  }

  .map-viewport-wrapper :global(.m3-popup-actions) {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .map-viewport-wrapper :global(.m3-popup-btn) {
    height: 35px;
    padding: 0 11px;
    border-radius: 10px;
    border: 1px solid transparent;
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 8px;
    font-family: inherit;
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.15px;
    cursor: pointer;
    transition: transform 0.1s ease, filter 0.15s ease, background 0.15s ease, border-color 0.15s ease;
    text-align: left;
    width: 100%;
  }

  .map-viewport-wrapper :global(.m3-popup-btn:active) {
    transform: scale(0.98);
  }

  .map-viewport-wrapper :global(.m3-popup-btn:disabled) {
    opacity: 0.55;
    cursor: wait;
  }

  .map-viewport-wrapper :global(.m3-popup-btn-icon) {
    font-size: 17px;
    flex-shrink: 0;
  }

  .map-viewport-wrapper :global(.m3-popup-btn-label) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .map-viewport-wrapper :global(.m3-popup-btn-primary-cyan),
  .map-viewport-wrapper :global(.m3-popup-btn-primary-blue) {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    border-color: var(--md-sys-color-primary);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-primary-cyan:hover),
  .map-viewport-wrapper :global(.m3-popup-btn-primary-blue:hover) {
    filter: brightness(1.06);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-tonal-amber) {
    background: rgba(245, 158, 11, 0.16);
    color: #fbbf24;
    border-color: rgba(245, 158, 11, 0.42);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-tonal-amber:hover) {
    background: rgba(245, 158, 11, 0.25);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-outlined-blue) {
    background: color-mix(in srgb, var(--md-sys-color-primary) 14%, transparent);
    color: var(--md-sys-color-primary);
    border-color: color-mix(in srgb, var(--md-sys-color-primary) 42%, transparent);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-outlined-blue:hover) {
    background: color-mix(in srgb, var(--md-sys-color-primary) 24%, transparent);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-tonal-emerald) {
    background: rgba(0, 230, 118, 0.14);
    color: #00e676;
    border-color: rgba(0, 230, 118, 0.38);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-tonal-emerald:hover) {
    background: rgba(0, 230, 118, 0.24);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-tonal-red) {
    background: rgba(239, 68, 68, 0.16);
    color: #f87171;
    border-color: rgba(239, 68, 68, 0.42);
  }

  .map-viewport-wrapper :global(.m3-popup-btn-tonal-red:hover) {
    background: rgba(239, 68, 68, 0.26);
  }

  :global([data-theme='light']) .map-viewport-wrapper :global(.m3-popup-btn-tonal-amber) {
    background: rgba(245, 158, 11, 0.14);
    color: #b45309;
    border-color: rgba(217, 119, 6, 0.4);
  }

  :global([data-theme='light']) .map-viewport-wrapper :global(.m3-popup-btn-tonal-emerald) {
    background: rgba(16, 185, 129, 0.14);
    color: #047857;
    border-color: rgba(5, 150, 105, 0.38);
  }

  :global([data-theme='light']) .map-viewport-wrapper :global(.m3-popup-btn-tonal-red) {
    background: rgba(239, 68, 68, 0.12);
    color: #b91c1c;
    border-color: rgba(220, 38, 38, 0.38);
  }

  :global([data-theme='light']) .stops-count-badge {
    color: #b45309;
  }
</style>
