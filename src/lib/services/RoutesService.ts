import { get } from 'svelte/store';
import type { LatLng, RouteInfo, RoadIntersection, RouteStep, ManeuverType } from '../engine/types';
import { PolylineDecoder } from '../engine/PolylineDecoder';
import { GeoMath } from '../engine/GeoMath';
import { GpxParser } from '../engine/GpxParser';
import { routeOffline, extractOfflineIntersections } from '../engine/OfflineGraphRouter';
import { offlineMapPackService } from './OfflineMapPackService';

const geocodeCache = new Map<string, string>();

export class RoutesService {
  /**
   * Geocode an address/place name using SvelteKit endpoint /api/geocode or fallback to Nominatim.
   */
  async geocode(query: string): Promise<LatLng | null> {
    try {
      // ponytail: Native 5s timeout prevents hanging on slow geocoding queries
      const serverRes = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`, {
        signal: AbortSignal.timeout(5000)
      });
      if (serverRes.ok) {
        const data = await serverRes.json();
        if (Array.isArray(data) && data.length > 0) {
          return {
            lat: parseFloat(data[0].lat),
            lng: parseFloat(data[0].lon)
          };
        }
      }
    } catch {
      // SvelteKit endpoint fallback
    }

    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`;
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Arahin-HUD-Engine/1.0' },
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) return null;
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) {
        return {
          lat: parseFloat(data[0].lat),
          lng: parseFloat(data[0].lon)
        };
      }
    } catch (err) {
      console.warn('Geocoding error:', err);
    }
    return null;
  }

  /**
   * Reverse geocode a LatLng coordinate to a human-readable place name.
   */
  async reverseGeocode(latLng: LatLng): Promise<string> {
    const key = `${latLng.lat.toFixed(4)},${latLng.lng.toFixed(4)}`;
    if (geocodeCache.has(key)) {
      return geocodeCache.get(key)!;
    }

    try {
      const serverRes = await fetch(`/api/reverse-geocode?lat=${latLng.lat}&lng=${latLng.lng}`, {
        signal: AbortSignal.timeout(5000)
      });
      if (serverRes.ok) {
        const data = await serverRes.json();
        if (data && data.name) {
          geocodeCache.set(key, data.name);
          return data.name;
        }
      }
    } catch {
      // SvelteKit endpoint fallback
    }

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latLng.lat}&lon=${latLng.lng}&zoom=14&addressdetails=1`;
      const response = await fetch(url, {
        headers: { 'User-Agent': 'Arahin-HUD-Engine/1.0' },
        signal: AbortSignal.timeout(5000)
      });
      if (response.ok) {
        const data = await response.json();
        if (data && data.address) {
          const addr = data.address;
          const main =
            addr.road ||
            addr.suburb ||
            addr.neighbourhood ||
            addr.village ||
            addr.commercial ||
            addr.amenity ||
            addr.building ||
            'Location';
          const secondary =
            addr.city ||
            addr.town ||
            addr.county ||
            addr.state_district ||
            addr.state ||
            '';
          const result = secondary ? `${main}, ${secondary}` : (data.display_name || '').split(',').slice(0, 2).join(',');
          geocodeCache.set(key, result);
          return result;
        }
      }
    } catch (err) {
      console.warn('Reverse geocoding error:', err);
    }

    const fallback = `${latLng.lat.toFixed(4)}, ${latLng.lng.toFixed(4)}`;
    geocodeCache.set(key, fallback);
    return fallback;
  }

  /**
   * Extract real OpenStreetMap road intersections along a polyline.
   */
  async fetchRoadIntersectionsFromPoints(polylinePoints: LatLng[]): Promise<RoadIntersection[]> {
    if (!polylinePoints || polylinePoints.length < 2) return [];

    const packState = get(offlineMapPackService.state);
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (packState.routingMode === 'offline' || isBrowserOffline) {
      const graph = await offlineMapPackService.findGraphForPoint(polylinePoints[0]);
      if (!graph) return [];
      return extractOfflineIntersections(graph, polylinePoints);
    }

    try {
      const sampleCount = Math.min(16, Math.max(2, Math.floor(polylinePoints.length / 10)));
      const step = Math.max(1, Math.floor(polylinePoints.length / sampleCount));
      const sampled: LatLng[] = [];

      for (let i = 0; i < polylinePoints.length; i += step) {
        sampled.push(polylinePoints[i]);
      }
      const lastPoint = polylinePoints[polylinePoints.length - 1];
      if (sampled[sampled.length - 1] !== lastPoint) {
        sampled.push(lastPoint);
      }

      const coordsStr = sampled.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
      const url = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=false&steps=true`;

      // ponytail: 4s timeout so auxiliary crossroads graph never delays main route display
      const response = await fetch(url, {
        signal: AbortSignal.timeout(4000)
      });
      if (!response.ok) return [];
      const data = await response.json();
      if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) return [];

      const intersections: RoadIntersection[] = [];
      for (const leg of data.routes[0].legs || []) {
        for (const step of leg.steps || []) {
          if (Array.isArray(step.intersections)) {
            for (const inter of step.intersections) {
              if (Array.isArray(inter.bearings) && inter.location) {
                const inIdx = inter.in !== undefined ? inter.in : -1;
                const outIdx = inter.out !== undefined ? inter.out : -1;
                const nonRouteBearings: number[] = [];

                inter.bearings.forEach((b: number, idx: number) => {
                  if (idx !== inIdx && idx !== outIdx) {
                    nonRouteBearings.push(b);
                  }
                });

                if (nonRouteBearings.length > 0) {
                  intersections.push({
                    location: { lat: inter.location[1], lng: inter.location[0] },
                    nonRouteBearings
                  });
                }
              }
            }
          }
        }
      }

      return intersections;
    } catch (err) {
      console.warn('Could not fetch real road graph intersections for route:', err);
      return [];
    }
  }

  /**
   * Fetch route from Google Routes API v2 directly from the browser.
   */
  async fetchGoogleRoute(
    origin: LatLng,
    destination: LatLng | string,
    apiKey: string,
    originNameHint?: string,
    destNameHint?: string,
    travelMode?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE',
    waypoints?: LatLng[]
  ): Promise<RouteInfo> {
    const destPayload =
      typeof destination === 'string'
        ? { placeId: destination }
        : {
            location: {
              latLng: {
                latitude: destination.lat,
                longitude: destination.lng
              }
            }
          };

    const effectiveTravelMode = travelMode === 'DRIVE' ? 'DRIVE' : travelMode === 'BICYCLE' ? 'BICYCLE' : 'TWO_WHEELER';

    const requestBody: any = {
      origin: {
        location: {
          latLng: {
            latitude: origin.lat,
            longitude: origin.lng
          }
        }
      },
      destination: destPayload,
      travelMode: effectiveTravelMode,
      routingPreference: 'TRAFFIC_UNAWARE'
    };

    if (Array.isArray(waypoints) && waypoints.length > 0) {
      requestBody.intermediates = waypoints.map((w) => ({
        location: {
          latLng: {
            latitude: w.lat,
            longitude: w.lng
          }
        }
      }));
    }

    const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask':
          'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.description,routes.legs'
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(8000)
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Google Routes API error (${response.status}): ${errorText}`);
    }

    const data = await response.json();
    const route = data.routes?.[0];
    if (!route || !route.polyline?.encodedPolyline) {
      throw new Error('No route or encoded polyline returned by Google Routes API');
    }

    const rawPoints = PolylineDecoder.decode(route.polyline.encodedPolyline);
    const points = GeoMath.densifyPolyline(rawPoints, 7.5);
    const durationSeconds = parseInt(route.duration?.replace('s', '') || '0', 10);
    const destLatLng: LatLng = typeof destination === 'object' ? destination : (points[points.length - 1] || origin);

    const [originName, destinationName, intersections] = await Promise.all([
      originNameHint ? Promise.resolve(originNameHint) : this.reverseGeocode(origin),
      destNameHint ? Promise.resolve(destNameHint) : this.reverseGeocode(destLatLng),
      this.fetchRoadIntersectionsFromPoints(rawPoints)
    ]);

    return {
      points,
      origin,
      destination: destLatLng,
      originName,
      destinationName,
      distanceMeters: route.distanceMeters || 0,
      durationSeconds,
      summary: route.description || `${originName} → ${destinationName}`,
      source: 'google',
      intersections,
      waypoints: Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : undefined
    };
  }

  /**
   * Fetch route from free Open Source Routing Machine (OSRM) directly from the browser.
   */
  async fetchOsrmRoute(
    origin: LatLng,
    destination: LatLng,
    originNameHint?: string,
    destNameHint?: string,
    travelMode?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE',
    waypoints?: LatLng[]
  ): Promise<RouteInfo> {
    const profile = travelMode === 'BICYCLE' ? 'bicycle' : 'driving';
    const allCoords = [origin, ...(Array.isArray(waypoints) ? waypoints : []), destination];
    const coordsStr = allCoords.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/${profile}/${coordsStr}?overview=full&geometries=polyline&steps=true`;

    const response = await fetch(url, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) {
      throw new Error(`OSRM API error: HTTP ${response.status}`);
    }

    const data = await response.json();
    if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
      throw new Error(data.message || 'No route found in OSRM');
    }

    const route = data.routes[0];
    const rawPoints = PolylineDecoder.decode(route.geometry);
    const points = GeoMath.densifyPolyline(rawPoints, 7.5);

    const intersections: RoadIntersection[] = [];
    for (const leg of route.legs || []) {
      for (const step of leg.steps || []) {
        if (Array.isArray(step.intersections)) {
          for (const inter of step.intersections) {
            if (Array.isArray(inter.bearings) && inter.location) {
              const inIdx = inter.in !== undefined ? inter.in : -1;
              const outIdx = inter.out !== undefined ? inter.out : -1;
              const nonRouteBearings: number[] = [];

              inter.bearings.forEach((b: number, idx: number) => {
                if (idx !== inIdx && idx !== outIdx) {
                  nonRouteBearings.push(b);
                }
              });

              if (nonRouteBearings.length > 0) {
                intersections.push({
                  location: { lat: inter.location[1], lng: inter.location[0] },
                  nonRouteBearings
                });
              }
            }
          }
        }
      }
    }

    const [originName, destinationName] = await Promise.all([
      originNameHint ? Promise.resolve(originNameHint) : this.reverseGeocode(origin),
      destNameHint ? Promise.resolve(destNameHint) : this.reverseGeocode(destination)
    ]);

    return {
      points,
      origin,
      destination,
      originName,
      destinationName,
      distanceMeters: Math.round(route.distance),
      durationSeconds: Math.round(route.duration),
      summary: route.legs?.[0]?.summary ? `${route.legs[0].summary}` : `${originName} → ${destinationName}`,
      source: 'osrm',
      intersections,
      waypoints: Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : undefined
    };
  }

  /**
   * Build turn-by-turn steps from raw polyline geometry (used for BRouter GeoJSON routes).
   */
  private buildGeometricSteps(rawPoints: LatLng[]): RouteStep[] {
    if (rawPoints.length < 2) return [];
    const steps: RouteStep[] = [
      {
        instruction: 'Depart on route',
        streetName: 'Route',
        maneuver: 'DEPART',
        location: rawPoints[0],
        distanceMeters: 0
      }
    ];

    let accumDist = 0;
    for (let i = 1; i < rawPoints.length - 1; i++) {
      const segDist = GeoMath.calculateDistance(rawPoints[i - 1], rawPoints[i]);
      accumDist += segDist;

      const b1 = GeoMath.calculateBearing(rawPoints[i - 1], rawPoints[i]);
      const b2 = GeoMath.calculateBearing(rawPoints[i], rawPoints[i + 1]);
      let delta = b2 - b1;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;

      const absDelta = Math.abs(delta);
      if (absDelta >= 35 && accumDist >= 25) {
        let maneuver: ManeuverType;
        let instruction: string;
        if (absDelta >= 120) {
          maneuver = delta > 0 ? 'TURN_SHARP_RIGHT' : 'TURN_SHARP_LEFT';
          instruction = delta > 0 ? 'Turn sharp right' : 'Turn sharp left';
        } else if (absDelta >= 55) {
          maneuver = delta > 0 ? 'TURN_RIGHT' : 'TURN_LEFT';
          instruction = delta > 0 ? 'Turn right' : 'Turn left';
        } else {
          maneuver = delta > 0 ? 'TURN_SLIGHT_RIGHT' : 'TURN_SLIGHT_LEFT';
          instruction = delta > 0 ? 'Keep right' : 'Keep left';
        }

        steps[steps.length - 1].distanceMeters = Math.round(accumDist);
        steps.push({
          instruction,
          streetName: 'Road',
          maneuver,
          location: rawPoints[i],
          distanceMeters: 0
        });
        accumDist = 0;
      }
    }

    accumDist += GeoMath.calculateDistance(rawPoints[rawPoints.length - 2], rawPoints[rawPoints.length - 1]);
    steps[steps.length - 1].distanceMeters = Math.round(accumDist);
    steps.push({
      instruction: 'Arrive at destination',
      streetName: 'Destination',
      maneuver: 'DESTINATION',
      location: rawPoints[rawPoints.length - 1],
      distanceMeters: 0
    });

    return steps;
  }

  /**
   * Fetch route from public BRouter API (unlimited waypoints, GeoJSON output).
   */
  async fetchBrouterRoute(
    origin: LatLng,
    destination: LatLng,
    originNameHint?: string,
    destNameHint?: string,
    travelMode?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE',
    waypoints?: LatLng[]
  ): Promise<RouteInfo> {
    const profile = travelMode === 'BICYCLE' ? 'fastbike' : 'car-fast';
    const allCoords = [origin, ...(Array.isArray(waypoints) ? waypoints : []), destination];
    const lonlats = allCoords.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join('|');
    const url = `https://brouter.de/brouter?lonlats=${lonlats}&profile=${profile}&alternativeidx=0&format=geojson`;

    const response = await fetch(url, {
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      throw new Error(`BRouter API error: HTTP ${response.status}`);
    }

    const data = await response.json();
    const feature = data?.features?.[0];
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) {
      throw new Error('No route geometry returned by BRouter');
    }

    const rawPoints: LatLng[] = coords.map((c: number[]) => ({ lat: c[1], lng: c[0] }));
    const points = GeoMath.densifyPolyline(rawPoints, 7.5);

    const props = feature.properties || {};
    let distanceMeters = Number(props['track-length']);
    if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
      distanceMeters = 0;
      for (let i = 0; i < rawPoints.length - 1; i++) {
        distanceMeters += GeoMath.calculateDistance(rawPoints[i], rawPoints[i + 1]);
      }
    }

    let durationSeconds = Number(props['total-time']);
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      durationSeconds = Math.round(distanceMeters / 11.11);
    }

    const steps = this.buildGeometricSteps(rawPoints);

    const [originName, destinationName] = await Promise.all([
      originNameHint ? Promise.resolve(originNameHint) : this.reverseGeocode(origin),
      destNameHint ? Promise.resolve(destNameHint) : this.reverseGeocode(destination)
    ]);

    return {
      points,
      origin,
      destination,
      originName,
      destinationName,
      distanceMeters: Math.round(distanceMeters),
      durationSeconds: Math.round(durationSeconds),
      summary: `${originName} → ${destinationName}`,
      source: 'brouter',
      intersections: [],
      steps,
      waypoints: Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : undefined
    };
  }

  private formatOfflineRoute(
    offlineRoute: RouteInfo,
    originNameHint?: string,
    destNameHint?: string
  ): RouteInfo {
    return {
      ...offlineRoute,
      points: GeoMath.densifyPolyline(offlineRoute.points, 7.5),
      originName: originNameHint || offlineRoute.originName,
      destinationName: destNameHint || offlineRoute.destinationName,
      source: 'offline'
    };
  }

  /**
   * Master Route Fetcher:
   * - Offline mode / browser offline: 100% local OPFS road-graph A* routing (zero network calls).
   * - Open-source mode or >25 waypoints: OSRM -> BRouter -> offline OPFS graph fallback.
   * - Auto / Google mode: /api/route -> OSRM -> BRouter -> offline OPFS graph fallback.
   */
  async getRoute(
    origin: LatLng,
    destination: LatLng | string,
    originNameHint?: string,
    destNameHint?: string,
    heading?: number,
    provider?: 'google' | 'osrm',
    travelMode?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE',
    waypoints?: LatLng[]
  ): Promise<RouteInfo> {
    const packState = get(offlineMapPackService.state);
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    // 1. Strict offline mode or browser offline: zero network fetch calls
    if (packState.routingMode === 'offline' || isBrowserOffline) {
      if (typeof destination === 'string') {
        throw new Error('Offline routing requires destination coordinates.');
      }
      const graph = await offlineMapPackService.findGraphForPoint(origin);
      if (!graph) {
        throw new Error('No offline road graph downloaded for this area. Open Offline Maps to download one.');
      }
      const offlineRoute = routeOffline(graph, origin, destination, waypoints);
      if (!offlineRoute) {
        throw new Error('No offline road path found between these points in the downloaded road graph.');
      }
      return this.formatOfflineRoute(offlineRoute, originNameHint, destNameHint);
    }

    const hasUnlimitedWaypoints = Array.isArray(waypoints) && waypoints.length > 25;

    // 2. Open-source mode or >25 waypoints (bypasses Google Routes 25-intermediate limit)
    if (packState.routingMode === 'opensource' || hasUnlimitedWaypoints) {
      if (typeof destination === 'string') {
        throw new Error('Open-source routing requires destination coordinates.');
      }
      try {
        return await this.fetchOsrmRoute(origin, destination, originNameHint, destNameHint, travelMode, waypoints);
      } catch (osrmErr) {
        console.warn('OSRM routing failed, falling back to BRouter:', osrmErr);
      }

      try {
        return await this.fetchBrouterRoute(origin, destination, originNameHint, destNameHint, travelMode, waypoints);
      } catch (brouterErr) {
        console.warn('BRouter routing failed, trying offline OPFS graph fallback:', brouterErr);
      }

      const graph = await offlineMapPackService.findGraphForPoint(origin);
      if (graph) {
        const offlineRoute = routeOffline(graph, origin, destination, waypoints);
        if (offlineRoute) {
          return this.formatOfflineRoute(offlineRoute, originNameHint, destNameHint);
        }
      }

      throw new Error('Routing failed across OSRM, BRouter, and offline road graph.');
    }

    // 3. Default ('auto' or 'google'): SvelteKit /api/route -> OSRM -> BRouter -> offline OPFS graph
    try {
      const serverRes = await fetch('/api/route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin, destination, originNameHint, destNameHint, heading, provider, travelMode, waypoints }),
        signal: AbortSignal.timeout(8000)
      });
      if (serverRes.ok) {
        const routeData = (await serverRes.json()) as RouteInfo;
        if (routeData && routeData.points && routeData.points.length > 0) {
          return routeData;
        }
      }
    } catch (err) {
      console.warn('Server route endpoint unavailable or timed out, falling back to direct OSRM:', err);
    }

    if (typeof destination === 'string') {
      throw new Error('Google Place ID resolution requires server /api/route endpoint.');
    }

    try {
      return await this.fetchOsrmRoute(origin, destination, originNameHint, destNameHint, travelMode, waypoints);
    } catch (osrmErr) {
      console.warn('Direct OSRM failed, falling back to BRouter:', osrmErr);
    }

    try {
      return await this.fetchBrouterRoute(origin, destination, originNameHint, destNameHint, travelMode, waypoints);
    } catch (brouterErr) {
      console.warn('BRouter fallback failed, trying offline OPFS graph fallback:', brouterErr);
    }

    const graph = await offlineMapPackService.findGraphForPoint(origin);
    if (graph) {
      const offlineRoute = routeOffline(graph, origin, destination, waypoints);
      if (offlineRoute) {
        return this.formatOfflineRoute(offlineRoute, originNameHint, destNameHint);
      }
    }

    throw new Error('Routing failed across all online and offline providers.');
  }

  /**
   * Built-in preset demo routes with human readable place names.
   */
  static getPresetRoute(presetId: string): {
    origin: LatLng;
    destination: LatLng;
    originName: string;
    destinationName: string;
    name: string;
  } {
    switch (presetId) {
      case 'monas-to-gbk':
        return {
          origin: { lat: -6.175392, lng: 106.827153 },
          destination: { lat: -6.218569, lng: 106.802613 },
          originName: 'Monumen Nasional (Monas)',
          destinationName: 'Gelora Bung Karno (GBK)',
          name: 'Jakarta: Monas → GBK Senayan'
        };
      case 'eiffel-to-louvre':
        return {
          origin: { lat: 48.85837, lng: 2.294481 },
          destination: { lat: 48.860611, lng: 2.337644 },
          originName: 'Eiffel Tower',
          destinationName: 'Louvre Museum',
          name: 'Paris: Eiffel Tower → Louvre'
        };
      case 'shibuya-to-shinjuku':
        return {
          origin: { lat: 35.6595, lng: 139.7005 },
          destination: { lat: 35.6909, lng: 139.7002 },
          originName: 'Shibuya Crossing',
          destinationName: 'Shinjuku Station',
          name: 'Tokyo: Shibuya → Shinjuku'
        };
      case 'golden-gate':
        return {
          origin: { lat: 37.8085, lng: -122.4764 },
          destination: { lat: 37.8324, lng: -122.4795 },
          originName: 'Presidio of San Francisco',
          destinationName: 'Marin Headlands',
          name: 'San Francisco: Golden Gate Bridge'
        };
      default:
        return {
          origin: { lat: -6.175392, lng: 106.827153 },
          destination: { lat: -6.218569, lng: 106.802613 },
          originName: 'Monas',
          destinationName: 'GBK Senayan',
          name: 'Jakarta Default Route'
        };
    }
  }
  /**
   * Parse a GPX file XML string into a standard RouteInfo object.
   */
  parseGpx(gpxText: string, fileNameHint?: string): RouteInfo {
    return GpxParser.parse(gpxText, fileNameHint);
  }

  /**
   * Serialize route coordinates into standard GPX 1.1 XML string.
   */
  serializeGpx(points: LatLng[], trackName?: string): string {
    return GpxParser.serialize(points, trackName);
  }
}
