import type {
  LatLng,
  RouteInfo,
  RoadIntersection,
  RouteStep,
  ManeuverType,
  LaneIndicator
} from '../engine/types';
import { PolylineDecoder } from '../engine/PolylineDecoder';
import { GeoMath } from '../engine/GeoMath';
import { GpxParser } from '../engine/GpxParser';
import { routeOffline, extractOfflineIntersections } from '../engine/OfflineGraphRouter';
import { offlineMapPackService } from './OfflineMapPackService';

export interface PlaceSuggestion {
  name: string;
  subtitle: string;
  latLng: LatLng;
  distanceMeters?: number;
}

export interface DemoPresetRoute {
  id: string;
  flag: string;
  label: string;
  badge: string;
  description: string;
  origin: LatLng;
  destination: LatLng;
  waypoints?: LatLng[];
  originName: string;
  destinationName: string;
  name: string;
  travelMode?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE';
}

function isAbortError(err: unknown): boolean {
  return (err instanceof Error || (typeof DOMException !== 'undefined' && err instanceof DOMException)) && err.name === 'AbortError';
}

const geocodeCache = new Map<string, string>();
const GOOGLE_ROUTES_API_KEY_STORAGE_KEY = 'arahin_google_routes_api_key';

/**
 * Retrieve the user's BYOK Google Routes API key from localStorage (SSR/Node safe).
 */
export function getGoogleRoutesApiKey(): string {
  if (typeof localStorage === 'undefined') return '';
  try {
    return (localStorage.getItem(GOOGLE_ROUTES_API_KEY_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

/**
 * Persist or clear the user's BYOK Google Routes API key in localStorage (SSR/Node safe).
 */
export function setGoogleRoutesApiKey(key: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const trimmed = key.trim();
    if (trimmed) {
      localStorage.setItem(GOOGLE_ROUTES_API_KEY_STORAGE_KEY, trimmed);
    } else {
      localStorage.removeItem(GOOGLE_ROUTES_API_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or SSR access errors
  }
}

function mapGoogleManeuver(gManeuver?: string): ManeuverType {
  if (!gManeuver) return 'STRAIGHT';
  const m = gManeuver.toUpperCase();
  if (m.includes('SHARP_LEFT')) return 'TURN_SHARP_LEFT';
  if (m.includes('SHARP_RIGHT')) return 'TURN_SHARP_RIGHT';
  if (m.includes('SLIGHT_LEFT')) return 'TURN_SLIGHT_LEFT';
  if (m.includes('SLIGHT_RIGHT')) return 'TURN_SLIGHT_RIGHT';
  if (m.includes('UTURN')) return m.includes('RIGHT') ? 'UTURN_RIGHT' : 'UTURN_LEFT';
  if (m.includes('LEFT')) return 'TURN_LEFT';
  if (m.includes('RIGHT')) return 'TURN_RIGHT';
  if (m.includes('RAMP_LEFT')) return 'RAMP_LEFT';
  if (m.includes('RAMP_RIGHT')) return 'RAMP_RIGHT';
  if (m.includes('FORK_LEFT')) return 'FORK_LEFT';
  if (m.includes('FORK_RIGHT')) return 'FORK_RIGHT';
  if (m.includes('ROUNDABOUT')) return 'ROUNDABOUT';
  if (m.includes('MERGE')) return 'MERGE';
  if (m.includes('DEPART')) return 'DEPART';
  if (m.includes('DESTINATION')) return 'DESTINATION';
  return 'STRAIGHT';
}

function mapOsrmManeuver(type?: string, modifier?: string): ManeuverType {
  if (type === 'arrive') return 'DESTINATION';
  if (type === 'depart') return 'DEPART';
  if (type === 'roundabout' || type === 'rotary') return 'ROUNDABOUT';
  if (type === 'merge') return 'MERGE';
  if (type === 'fork') return modifier?.includes('right') ? 'FORK_RIGHT' : 'FORK_LEFT';
  if (type === 'on ramp' || type === 'off ramp' || type === 'ramp') {
    return modifier?.includes('right') ? 'RAMP_RIGHT' : 'RAMP_LEFT';
  }

  if (modifier === 'sharp left') return 'TURN_SHARP_LEFT';
  if (modifier === 'sharp right') return 'TURN_SHARP_RIGHT';
  if (modifier === 'slight left') return 'TURN_SLIGHT_LEFT';
  if (modifier === 'slight right') return 'TURN_SLIGHT_RIGHT';
  if (modifier === 'uturn') return 'UTURN_LEFT';
  if (modifier === 'left') return 'TURN_LEFT';
  if (modifier === 'right') return 'TURN_RIGHT';
  return 'STRAIGHT';
}

function mapOsrmLanes(intersections?: any[]): LaneIndicator[] | undefined {
  if (!intersections || intersections.length === 0) return undefined;
  for (const inter of intersections) {
    if (Array.isArray(inter.lanes) && inter.lanes.length > 0) {
      return inter.lanes.map((l: any) => {
        const directions: ('STRAIGHT' | 'LEFT' | 'RIGHT' | 'SLIGHT_LEFT' | 'SLIGHT_RIGHT' | 'UTURN')[] = [];
        if (Array.isArray(l.indications)) {
          for (const ind of l.indications) {
            if (ind === 'left') directions.push('LEFT');
            else if (ind === 'right') directions.push('RIGHT');
            else if (ind === 'slight left') directions.push('SLIGHT_LEFT');
            else if (ind === 'slight right') directions.push('SLIGHT_RIGHT');
            else if (ind === 'uturn') directions.push('UTURN');
            else directions.push('STRAIGHT');
          }
        } else {
          directions.push('STRAIGHT');
        }
        return {
          directions,
          isRecommended: Boolean(l.valid)
        };
      });
    }
  }
  return undefined;
}

function formatOsrmInstruction(type?: string, modifier?: string, name?: string): string {
  const road = name && name !== 'Unnamed Road' ? `onto ${name}` : '';
  if (type === 'depart') return 'Head towards destination';
  if (type === 'arrive') return 'Arrive at destination';
  if (type === 'roundabout' || type === 'rotary') return `Enter roundabout ${road}`.trim();
  if (type === 'merge') return `Merge ${road}`.trim();
  if (type === 'fork') return `Take the ${modifier || 'forward'} fork ${road}`.trim();
  if (type === 'on ramp' || type === 'off ramp' || type === 'ramp') return `Take the ramp ${road}`.trim();

  if (modifier === 'sharp left') return `Sharp left ${road}`.trim();
  if (modifier === 'sharp right') return `Sharp right ${road}`.trim();
  if (modifier === 'slight left') return `Slight left ${road}`.trim();
  if (modifier === 'slight right') return `Slight right ${road}`.trim();
  if (modifier === 'uturn') return `Make a U-turn ${road}`.trim();
  if (modifier === 'left') return `Turn left ${road}`.trim();
  if (modifier === 'right') return `Turn right ${road}`.trim();
  return `Continue straight ${road}`.trim();
}

export class RoutesService {
  /**
   * Live GPS-biased place autocomplete via Photon with Nominatim fallback.
   */
  async searchPlaces(
    query: string,
    nearLocation?: LatLng | null,
    limit: number = 5,
    signal?: AbortSignal
  ): Promise<PlaceSuggestion[]> {
    const trimmed = query.trim();
    if (trimmed.length < 2) return [];
    if (offlineMapPackService.getRoutingMode() === 'offline') return [];

    try {
      let photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=${limit}`;
      if (nearLocation) {
        photonUrl += `&lat=${nearLocation.lat}&lon=${nearLocation.lng}`;
      }

      const photonRes = await fetch(photonUrl, {
        headers: { Accept: 'application/json' },
        signal
      });

      if (photonRes.ok) {
        const data = await photonRes.json();
        const features = Array.isArray(data?.features) ? data.features : [];
        const suggestions: PlaceSuggestion[] = [];

        for (const feature of features) {
          const coords = feature?.geometry?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          const lat = Number(coords[1]);
          const lng = Number(coords[0]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

          const props = feature?.properties ?? {};
          const name: string = props.name || props.street || props.city || trimmed;
          const rawParts = [
            props.street && props.street !== name ? props.street : undefined,
            props.district || props.locality,
            props.city || props.county,
            props.state,
            props.country
          ];

          const seen = new Set<string>();
          const subtitleParts: string[] = [];
          for (const part of rawParts) {
            if (typeof part !== 'string') continue;
            const clean = part.trim();
            if (!clean) continue;
            const key = clean.toLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              subtitleParts.push(clean);
            }
          }

          const latLng: LatLng = { lat, lng };
          suggestions.push({
            name,
            subtitle: subtitleParts.slice(0, 3).join(', '),
            latLng,
            ...(nearLocation
              ? { distanceMeters: GeoMath.calculateDistance(nearLocation, latLng) }
              : {})
          });
        }

        if (suggestions.length > 0) {
          return suggestions;
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      console.warn('Photon place search failed, falling back to Nominatim:', err);
    }

    try {
      const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&q=${encodeURIComponent(trimmed)}&limit=${limit}`;
      const response = await fetch(nominatimUrl, {
        headers: { 'User-Agent': 'KilasArahin/1.0', Accept: 'application/json' },
        signal
      });

      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) {
          const suggestions: PlaceSuggestion[] = [];
          for (const item of data) {
            const lat = parseFloat(item?.lat);
            const lng = parseFloat(item?.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

            const displayParts =
              typeof item?.display_name === 'string'
                ? item.display_name
                    .split(',')
                    .map((s: string) => s.trim())
                    .filter(Boolean)
                : [];
            const name = displayParts[0] || item?.name || trimmed;
            const subtitle = displayParts.slice(1, 4).join(', ');
            const latLng: LatLng = { lat, lng };

            suggestions.push({
              name,
              subtitle,
              latLng,
              ...(nearLocation
                ? { distanceMeters: GeoMath.calculateDistance(nearLocation, latLng) }
                : {})
            });
          }
          return suggestions;
        }
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
      console.warn('Nominatim place search fallback error:', err);
    }

    return [];
  }

  /**
   * Geocode an address/place name directly via Nominatim, falling back to Photon.
   */
  async geocode(query: string): Promise<LatLng | null> {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`;
      const response = await fetch(url, {
        headers: { 'User-Agent': 'KilasArahin/1.0' },
        signal: AbortSignal.timeout(5000)
      });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data) && data.length > 0) {
          return {
            lat: parseFloat(data[0].lat),
            lng: parseFloat(data[0].lon)
          };
        }
      }
    } catch (err) {
      console.warn('Nominatim geocoding error, trying Photon fallback:', err);
    }

    try {
      const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1`;
      const photonRes = await fetch(photonUrl, {
        signal: AbortSignal.timeout(5000)
      });
      if (photonRes.ok) {
        const photonData = await photonRes.json();
        const coords = photonData?.features?.[0]?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length >= 2) {
          return {
            lat: Number(coords[1]),
            lng: Number(coords[0])
          };
        }
      }
    } catch (err) {
      console.warn('Photon geocoding fallback error:', err);
    }

    return null;
  }

  /**
   * Reverse geocode a LatLng coordinate directly via Nominatim.
   */
  async reverseGeocode(latLng: LatLng): Promise<string> {
    const key = `${latLng.lat.toFixed(4)},${latLng.lng.toFixed(4)}`;
    if (geocodeCache.has(key)) {
      return geocodeCache.get(key)!;
    }

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latLng.lat}&lon=${latLng.lng}&zoom=14&addressdetails=1`;
      const response = await fetch(url, {
        headers: { 'User-Agent': 'KilasArahin/1.0' },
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

    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (offlineMapPackService.getRoutingMode() === 'offline' || isBrowserOffline) {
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
    waypoints?: LatLng[],
    heading?: number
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

    const hasHeading = heading !== undefined && heading !== null && !isNaN(heading);
    const originLocation: Record<string, unknown> = {
      latLng: {
        latitude: origin.lat,
        longitude: origin.lng
      }
    };
    if (hasHeading) {
      originLocation.heading = Math.round(((heading % 360) + 360) % 360);
    }

    const effectiveTravelMode = travelMode === 'DRIVE' ? 'DRIVE' : travelMode === 'BICYCLE' ? 'BICYCLE' : 'TWO_WHEELER';

    const requestBody: any = {
      origin: {
        location: originLocation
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

    const steps: RouteStep[] = [];
    if (Array.isArray(route.legs)) {
      for (const leg of route.legs) {
        if (Array.isArray(leg.steps)) {
          for (const step of leg.steps) {
            const loc: LatLng = {
              lat: step.startLocation?.latLng?.latitude || origin.lat,
              lng: step.startLocation?.latLng?.longitude || origin.lng
            };
            const maneuver = mapGoogleManeuver(step.navigationInstruction?.maneuver);
            const instruction = step.navigationInstruction?.instructions || 'Continue straight';
            const streetName = instruction.replace(
              /^(Turn left onto|Turn right onto|Head|Continue onto|Take the ramp onto)\s+/i,
              ''
            );
            steps.push({
              instruction,
              streetName,
              maneuver,
              location: loc,
              distanceMeters: step.distanceMeters || 0
            });
          }
        }
      }
    }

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
      steps: steps.length > 0 ? steps : undefined,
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
    waypoints?: LatLng[],
    heading?: number
  ): Promise<RouteInfo> {
    const profile = travelMode === 'BICYCLE' ? 'bicycle' : 'driving';
    const allCoords = [origin, ...(Array.isArray(waypoints) ? waypoints : []), destination];
    const coordsStr = allCoords.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const baseUrl = `https://router.project-osrm.org/route/v1/${profile}/${coordsStr}?overview=full&geometries=polyline&steps=true`;

    const hasHeading = heading !== undefined && heading !== null && Number.isFinite(heading);
    let data: any;

    if (hasHeading) {
      const normHeading = Math.round(((heading! % 360) + 360) % 360);
      const bearingsParam = `${normHeading},45${';'.repeat(allCoords.length - 1)}`;
      const headedUrl = `${baseUrl}&bearings=${bearingsParam}&continue_straight=true`;

      const response = await fetch(headedUrl, {
        signal: AbortSignal.timeout(8000)
      });
      if (response.ok) {
        data = await response.json();
      }
      if (!response.ok || data?.code !== 'Ok' || !data?.routes?.length) {
        const fallbackResponse = await fetch(`${baseUrl}&continue_straight=true`, {
          signal: AbortSignal.timeout(8000)
        });
        if (!fallbackResponse.ok) {
          throw new Error(`OSRM API error: HTTP ${fallbackResponse.status}`);
        }
        data = await fallbackResponse.json();
        if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
          throw new Error(data.message || 'No route found in OSRM');
        }
      }
    } else {
      const response = await fetch(baseUrl, {
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        throw new Error(`OSRM API error: HTTP ${response.status}`);
      }

      data = await response.json();
      if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
        throw new Error(data.message || 'No route found in OSRM');
      }
    }

    const route = data.routes[0];
    const rawPoints = PolylineDecoder.decode(route.geometry);
    const points = GeoMath.densifyPolyline(rawPoints, 7.5);

    const intersections: RoadIntersection[] = [];
    const steps: RouteStep[] = [];
    for (const leg of route.legs || []) {
      for (const step of leg.steps || []) {
        if (step.maneuver) {
          const loc: LatLng = step.maneuver.location
            ? { lat: step.maneuver.location[1], lng: step.maneuver.location[0] }
            : origin;
          const maneuver = mapOsrmManeuver(step.maneuver.type, step.maneuver.modifier);
          const streetName = step.name || 'Unnamed Road';
          const instruction = formatOsrmInstruction(step.maneuver.type, step.maneuver.modifier, streetName);
          const lanes = mapOsrmLanes(step.intersections);
          steps.push({
            instruction,
            streetName,
            maneuver,
            location: loc,
            distanceMeters: Math.round(step.distance || 0),
            lanes
          });
        }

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
      steps: steps.length > 0 ? steps : undefined,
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
   * Master Route Fetcher (100% client-side):
   * - Offline mode / browser offline: local OPFS road-graph A* routing (zero network calls).
   * - Auto mode: BYOK Google Routes API (if configured & <=25 waypoints) -> OSRM -> BRouter -> offline OPFS graph fallback.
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
    const routingMode = offlineMapPackService.getRoutingMode();
    const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    // 1. Strict offline mode or browser offline: zero network fetch calls
    if (routingMode === 'offline' || isBrowserOffline) {
      if (typeof destination === 'string') {
        throw new Error('Offline routing requires destination coordinates.');
      }
      const graph = await offlineMapPackService.findGraphForPoint(origin);
      if (!graph) {
        throw new Error('No offline road graph downloaded for this area. Open Offline Maps to download one.');
      }
      const offlineRoute = routeOffline(graph, origin, destination, waypoints, heading);
      if (!offlineRoute) {
        throw new Error('No offline road path found between these points in the downloaded road graph.');
      }
      return this.formatOfflineRoute(offlineRoute, originNameHint, destNameHint);
    }

    // 2. Auto mode: BYOK Google Routes API -> OSRM -> BRouter -> offline OPFS graph
    const hasUnlimitedWaypoints = Array.isArray(waypoints) && waypoints.length > 25;
    const googleApiKey = getGoogleRoutesApiKey();

    if (googleApiKey && provider !== 'osrm' && !hasUnlimitedWaypoints) {
      try {
        return await this.fetchGoogleRoute(
          origin,
          destination,
          googleApiKey,
          originNameHint,
          destNameHint,
          travelMode,
          waypoints,
          heading
        );
      } catch (googleErr) {
        console.warn('Google Routes API failed, falling back to OSRM:', googleErr);
      }
    }

    if (typeof destination === 'string') {
      throw new Error('Google Place ID resolution requires a valid Google Routes API key.');
    }

    try {
      return await this.fetchOsrmRoute(origin, destination, originNameHint, destNameHint, travelMode, waypoints, heading);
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
      const offlineRoute = routeOffline(graph, origin, destination, waypoints, heading);
      if (offlineRoute) {
        return this.formatOfflineRoute(offlineRoute, originNameHint, destNameHint);
      }
    }

    throw new Error('Routing failed across all online and offline providers.');
  }

  static readonly PRESET_ROUTES: DemoPresetRoute[] = [
    {
      id: 'semanggi-overpass-uturn',
      flag: '🇮🇩',
      label: 'Semanggi Flyover',
      badge: 'Overpass · U-Turn · Underpass',
      description: 'Stacked flyover overpasses, cloverleaf loop U-turn, underpass dive, and frontage fork.',
      origin: { lat: -6.2248, lng: 106.8092 },
      waypoints: [
        { lat: -6.2211, lng: 106.8141 },
        { lat: -6.2317, lng: 106.8266 }
      ],
      destination: { lat: -6.2432, lng: 106.8435 },
      originName: 'Senayan / Jl. Sudirman',
      destinationName: 'Flyover Pancoran / Tegal Parang',
      name: 'Jakarta: Semanggi Flyover & U-Turn → Pancoran'
    },
    {
      id: 'antasari-underpass-bridge',
      flag: '🇮🇩',
      label: 'Antasari Underpass',
      badge: 'Flyover · Underpass · Bridge',
      description: 'Long elevated non-toll flyover directly over ground streets, ramp descent, underpass, and tight turn-back.',
      origin: { lat: -6.2712, lng: 106.8075 },
      waypoints: [
        { lat: -6.2565, lng: 106.8097 },
        { lat: -6.243, lng: 106.8256 }
      ],
      destination: { lat: -6.24, lng: 106.8168 },
      originName: 'Cipete / JLNT Antasari South',
      destinationName: 'Kapten Tendean',
      name: 'Jakarta: Antasari Flyover → Underpass'
    },
    {
      id: 'swindon-magic-roundabout',
      flag: '🇬🇧',
      label: 'Magic Roundabout',
      badge: '5-Ring Roundabout',
      description: '5 mini-roundabouts orbiting 1 central reverse roundabout with tight sequential turns.',
      origin: { lat: 51.5648, lng: -1.7778 },
      waypoints: [
        { lat: 51.5629, lng: -1.7717 },
        { lat: 51.5634, lng: -1.7689 }
      ],
      destination: { lat: 51.561, lng: -1.7745 },
      originName: 'Fleming Way',
      destinationName: 'County Rd',
      name: 'Swindon: Magic Roundabout'
    },
    {
      id: 'paris-12way-etoile',
      flag: '🇫🇷',
      label: 'Paris 12-Way',
      badge: '12-Arm · Tunnel · Bridge',
      description: '12-arm star roundabout, underpass tunnel, and Seine river bridge.',
      origin: { lat: 48.872, lng: 2.3016 },
      waypoints: [
        { lat: 48.8744, lng: 2.295 },
        { lat: 48.8641, lng: 2.3016 }
      ],
      destination: { lat: 48.8615, lng: 2.2975 },
      originName: 'Champs-Élysées',
      destinationName: 'Quai Branly',
      name: 'Paris: 12-Way Star → Pont de l’Alma'
    },
    {
      id: 'tomang-weird-fork',
      flag: '🇮🇩',
      label: 'Tomang 5-Way',
      badge: 'Weird Fork · Underpass',
      description: 'Chaotic multi-leg intersection, underpass/flyover split, and U-turn loop under overpass.',
      origin: { lat: -6.1672, lng: 106.7905 },
      waypoints: [
        { lat: -6.1763, lng: 106.7929 },
        { lat: -6.1912, lng: 106.7975 }
      ],
      destination: { lat: -6.2015, lng: 106.799 },
      originName: 'Grogol / Jl. Kyai Tapa',
      destinationName: 'Palmerah',
      name: 'Jakarta: Tomang 5-Way → Slipi U-Turn'
    },
    {
      id: 'tokyo-shuto-multi-exit',
      flag: '🇯🇵',
      label: 'Shuto Multi-Exit',
      badge: 'Multi-Exit · Stacked Deck',
      description: 'Multi-deck urban expressway with rapid consecutive exits, tight forks, and stacked bridges/tunnels.',
      origin: { lat: 35.6915, lng: 139.7545 },
      waypoints: [
        { lat: 35.6838, lng: 139.7768 },
        { lat: 35.682, lng: 139.7875 }
      ],
      destination: { lat: 35.6752, lng: 139.7732 },
      originName: 'Shuto C1 / Takebashi JCT',
      destinationName: 'Ginza / Kyobashi Exit',
      name: 'Tokyo: Shuto C1 Multi-Exit Highway',
      travelMode: 'DRIVE'
    }
  ];

  static getPresetRoutes(): DemoPresetRoute[] {
    return this.PRESET_ROUTES;
  }

  /**
   * Built-in preset demo routes with human readable place names.
   */
  static getPresetRoute(presetId: string): DemoPresetRoute {
    return this.PRESET_ROUTES.find((preset) => preset.id === presetId) ?? this.PRESET_ROUTES[0];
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
