import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { LatLng, RoadIntersection, RouteInfo, RouteStep, ManeuverType, LaneIndicator } from '$lib/engine/types';
import { checkRouteRateLimit } from '$lib/server/RateLimiter';
// Server-side protected Google Routes API Key (from .env)
const SERVER_GOOGLE_API_KEY = (process.env.GOOGLE_ROUTES_API_KEY || '').trim();

// Polyline Decoder
function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  while (index < encoded.length) {
    let b: number;
    let shift = 0;
    let result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

    points.push({
      lat: lat / 1e5,
      lng: lng / 1e5
    });
  }

  return points;
}

// Haversine Distance & Densifier
function calculateDistance(start: LatLng, end: LatLng): number {
  const R = 6371000;
  const dLat = ((end.lat - start.lat) * Math.PI) / 180;
  const dLon = ((end.lng - start.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((start.lat * Math.PI) / 180) *
      Math.cos((end.lat * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function densifyPolyline(points: LatLng[], maxIntervalMeters: number = 7.5): LatLng[] {
  if (points.length < 2) return points;
  const result: LatLng[] = [points[0]];

  for (let i = 0; i < points.length - 1; i++) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const dist = calculateDistance(p1, p2);

    if (dist > maxIntervalMeters) {
      const segments = Math.ceil(dist / maxIntervalMeters);
      for (let s = 1; s < segments; s++) {
        const t = s / segments;
        result.push({
          lat: p1.lat + (p2.lat - p1.lat) * t,
          lng: p1.lng + (p2.lng - p1.lng) * t
        });
      }
    }
    result.push(p2);
  }
  return result;
}

const reverseGeocodeCache = new Map<string, string>();

async function reverseGeocode(latLng: LatLng): Promise<string> {
  const key = `${latLng.lat.toFixed(4)},${latLng.lng.toFixed(4)}`;
  if (reverseGeocodeCache.has(key)) {
    return reverseGeocodeCache.get(key)!;
  }

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latLng.lat}&lon=${latLng.lng}&zoom=14&addressdetails=1`;
    // ponytail: 4s timeout prevents slow Nominatim reverse geocode from blocking route response
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Arahin-HUD-SvelteKit/1.0' },
      signal: AbortSignal.timeout(4000)
    });
    if (res.ok) {
      const data = (await res.json()) as any;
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
        reverseGeocodeCache.set(key, result);
        return result;
      }
    }
  } catch (err) {
    console.warn('[SvelteKit Server] Reverse geocoding error:', err);
  }

  const fallback = `${latLng.lat.toFixed(4)}, ${latLng.lng.toFixed(4)}`;
  reverseGeocodeCache.set(key, fallback);
  return fallback;
}

async function geocodeQuery(query: string): Promise<LatLng | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=1`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Arahin-HUD-SvelteKit/1.0' },
      signal: AbortSignal.timeout(4000)
    });
    if (res.ok) {
      const data = (await res.json()) as any;
      if (Array.isArray(data) && data.length > 0) {
        return {
          lat: parseFloat(data[0].lat),
          lng: parseFloat(data[0].lon)
        };
      }
    }
  } catch (err) {
    console.warn('[SvelteKit Server] Geocoding fallback error:', err);
  }
  return null;
}

async function fetchRoadIntersectionsFromPoints(polylinePoints: LatLng[]): Promise<RoadIntersection[]> {
  if (!polylinePoints || polylinePoints.length < 2) return [];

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

    const response = await fetch(url, {
      signal: AbortSignal.timeout(4000)
    });
    if (!response.ok) return [];
    const data = (await response.json()) as any;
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
    console.warn('[SvelteKit Server] Could not fetch road graph intersections:', err);
    return [];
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
  if (type === 'on ramp' || type === 'off ramp' || type === 'ramp') return modifier?.includes('right') ? 'RAMP_RIGHT' : 'RAMP_LEFT';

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
  if (type === 'depart') return `Head towards destination`;
  if (type === 'arrive') return `Arrive at destination`;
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

async function fetchGoogleRoute(
  origin: LatLng,
  destination: LatLng | string,
  heading?: number,
  originNameHint?: string,
  destNameHint?: string,
  travelMode?: string,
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

  const hasHeading = heading !== undefined && heading !== null && !isNaN(heading);
  const originLocation: any = {
    latLng: {
      latitude: origin.lat,
      longitude: origin.lng
    }
  };

  if (hasHeading) {
    originLocation.heading = Math.round(((heading % 360) + 360) % 360);
  }

  const effectiveTravelMode =
    travelMode === 'DRIVE' ? 'DRIVE' : travelMode === 'BICYCLE' ? 'BICYCLE' : 'TWO_WHEELER';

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
      'X-Goog-Api-Key': SERVER_GOOGLE_API_KEY,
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

  const data = (await response.json()) as any;
  const route = data.routes?.[0];
  if (!route || !route.polyline?.encodedPolyline) {
    throw new Error('No route or encoded polyline returned by Google Routes API');
  }

  const rawPoints = decodePolyline(route.polyline.encodedPolyline);
  const points = densifyPolyline(rawPoints, 7.5);
  const durationSeconds = parseInt(route.duration?.replace('s', '') || '0', 10);
  const destLatLng: LatLng = typeof destination === 'object' ? destination : points[points.length - 1] || origin;

  const [originName, destinationName, intersections] = await Promise.all([
    originNameHint ? Promise.resolve(originNameHint) : reverseGeocode(origin),
    destNameHint ? Promise.resolve(destNameHint) : reverseGeocode(destLatLng),
    fetchRoadIntersectionsFromPoints(rawPoints)
  ]);

  const steps: RouteStep[] = [];
  if (route.legs) {
    for (const leg of route.legs) {
      if (Array.isArray(leg.steps)) {
        for (const step of leg.steps) {
          const loc: LatLng = {
            lat: step.startLocation?.latLng?.latitude || origin.lat,
            lng: step.startLocation?.latLng?.longitude || origin.lng
          };
          const maneuver = mapGoogleManeuver(step.navigationInstruction?.maneuver);
          const instruction = step.navigationInstruction?.instructions || 'Continue straight';
          const streetName = instruction.replace(/^(Turn left onto|Turn right onto|Head|Continue onto|Take the ramp onto)\s+/i, '');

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
    steps,
    waypoints: Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : undefined
  };
}

async function fetchOsrmRoute(
  origin: LatLng,
  destination: LatLng,
  heading?: number,
  originNameHint?: string,
  destNameHint?: string,
  travelMode?: string,
  waypoints?: LatLng[]
): Promise<RouteInfo> {
  const hasHeading = heading !== undefined && heading !== null && !isNaN(heading);
  const safeHeading = hasHeading ? Math.round(((heading % 360) + 360) % 360) : null;

  const profile = travelMode === 'BICYCLE' ? 'bicycle' : 'driving';
  const allCoords = [origin, ...(Array.isArray(waypoints) ? waypoints : []), destination];
  const coordsStr = allCoords.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');

  // 1. Try with vehicle heading constraint (forces forward routing, prevents 180-deg U-turns on one-ways)
  let url = `https://router.project-osrm.org/route/v1/${profile}/${coordsStr}?overview=full&geometries=polyline&steps=true`;
  if (safeHeading !== null && (!waypoints || waypoints.length === 0)) {
    url += `&bearings=${safeHeading},60;`;
  }

  let response = await fetch(url, {
    signal: AbortSignal.timeout(8000)
  });
  let data = response.ok ? ((await response.json()) as any) : null;

  // 2. Fallback to unconstrained route if strict bearing yielded NoRoute (e.g. at dead-end cul-de-sac)
  if ((!data || data.code !== 'Ok' || !data.routes || data.routes.length === 0) && safeHeading !== null) {
    const unconstrainedUrl = `https://router.project-osrm.org/route/v1/${profile}/${coordsStr}?overview=full&geometries=polyline&steps=true`;
    response = await fetch(unconstrainedUrl, {
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      data = (await response.json()) as any;
    }
  }

  if (!data || data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
    throw new Error(data?.message || 'No route found in OSRM');
  }

  const route = data.routes[0];
  const rawPoints = decodePolyline(route.geometry);
  const points = densifyPolyline(rawPoints, 7.5);

  const intersections: RoadIntersection[] = [];
  const steps: RouteStep[] = [];

  if (route.legs) {
    for (const leg of route.legs) {
      if (Array.isArray(leg.steps)) {
        for (const step of leg.steps) {
          const loc: LatLng = step.maneuver?.location
            ? { lat: step.maneuver.location[1], lng: step.maneuver.location[0] }
            : origin;

          const maneuver = mapOsrmManeuver(step.maneuver?.type, step.maneuver?.modifier);
          const streetName = step.name || 'Unnamed Road';
          const instruction = formatOsrmInstruction(step.maneuver?.type, step.maneuver?.modifier, streetName);
          const lanes = mapOsrmLanes(step.intersections);

          steps.push({
            instruction,
            streetName,
            maneuver,
            location: loc,
            distanceMeters: Math.round(step.distance || 0),
            lanes
          });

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
    }
  }

  const [originName, destinationName] = await Promise.all([
    originNameHint ? Promise.resolve(originNameHint) : reverseGeocode(origin),
    destNameHint ? Promise.resolve(destNameHint) : reverseGeocode(destination)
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
    steps,
    waypoints: Array.isArray(waypoints) && waypoints.length > 0 ? waypoints : undefined
  };
}

export const POST: RequestHandler = async (event) => {
  const rateLimit = checkRouteRateLimit(event);
  if (!rateLimit.allowed && rateLimit.response) {
    return rateLimit.response;
  }

  try {
    const payload = await event.request.json();
    const { origin, destination, heading, originNameHint, destNameHint, provider, travelMode, waypoints } = payload;

    if (!origin || !destination) {
      return json({ error: 'Origin and Destination are required' }, { status: 400 });
    }

    const hasTooManyWaypointsForGoogle = Array.isArray(waypoints) && waypoints.length > 25;

    // If Google is preferred and API key is available, use Google Routes API.
    // Google Routes v2 caps intermediates at 25; skip Google and route via OSRM when >25 waypoints.
    if (!hasTooManyWaypointsForGoogle && provider !== 'osrm' && SERVER_GOOGLE_API_KEY && SERVER_GOOGLE_API_KEY.length > 10) {
      try {
        const googleResult = await fetchGoogleRoute(origin, destination, heading, originNameHint, destNameHint, travelMode, waypoints);
        return json(googleResult);
      } catch (err: any) {
        console.warn(`[SvelteKit Server] Google Routes API error: ${err.message}. Falling back to OSRM.`);
      }
    }

    let effectiveDestination: LatLng | null = typeof destination === 'object' ? destination : null;

    if (!effectiveDestination && typeof destination === 'string') {
      effectiveDestination = await geocodeQuery(destination);
      if (!effectiveDestination) {
        return json(
          { error: `Could not find coordinates for: "${destination}". Please enter coordinates or a specific place name.` },
          { status: 400 }
        );
      }
    }

    if (!effectiveDestination) {
      return json({ error: 'Valid destination coordinates are required.' }, { status: 400 });
    }

    const osrmResult = await fetchOsrmRoute(origin, effectiveDestination, heading, originNameHint, destNameHint, travelMode, waypoints);
    return json(osrmResult);
  } catch (err: any) {
    return json({ error: err.message || 'Routing failed' }, { status: 500 });
  }
};
