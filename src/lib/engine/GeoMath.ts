import type { LatLng } from './types';

export class GeoMath {
  static readonly EARTH_RADIUS = 6371000.0;
  private static readonly DEG_TO_RAD = Math.PI / 180;

  /**
   * Fast equirectangular squared distance (in meters^2) for short-range local comparisons (<5 km).
   * Avoids sin/atan2/sqrt overhead when only relative ordering or threshold checks are needed.
   */
  static calculateDistanceFastSq(p1: LatLng, p2: LatLng): number {
    const dLat = (p2.lat - p1.lat) * this.DEG_TO_RAD;
    const dLon = (p2.lng - p1.lng) * this.DEG_TO_RAD;
    const midLat = (p1.lat + p2.lat) * 0.5 * this.DEG_TO_RAD;
    const x = dLon * Math.cos(midLat);
    const r = this.EARTH_RADIUS;
    return (x * x + dLat * dLat) * (r * r);
  }

  /**
   * Fast equirectangular distance (in meters) for short-range local approximations (<5 km).
   */
  static calculateDistanceFast(p1: LatLng, p2: LatLng): number {
    return Math.sqrt(this.calculateDistanceFastSq(p1, p2));
  }

  /**
   * Calculates Haversine great-circle distance between two coordinates in meters.
   */
  static calculateDistance(start: LatLng, end: LatLng): number {
    const lat1 = (start.lat * Math.PI) / 180;
    const lat2 = (end.lat * Math.PI) / 180;
    const dLat = ((end.lat - start.lat) * Math.PI) / 180;
    const dLon = ((end.lng - start.lng) * Math.PI) / 180;

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return this.EARTH_RADIUS * c;
  }

  /**
   * Calculates initial bearing/azimuth from start to end coordinate in degrees (0..360).
   */
  static calculateBearing(start: LatLng, end: LatLng): number {
    const lat1 = (start.lat * Math.PI) / 180;
    const lat2 = (end.lat * Math.PI) / 180;
    const lon1 = (start.lng * Math.PI) / 180;
    const lon2 = (end.lng * Math.PI) / 180;

    const dLon = lon2 - lon1;

    const y = Math.sin(dLon) * Math.cos(lat2);
    const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  /**
   * Offsets a coordinate by distance (meters) and bearing (degrees).
   */
  static offsetCoordinate(
    start: LatLng,
    distanceMeters: number,
    bearingDeg: number
  ): LatLng {
    const d = distanceMeters / this.EARTH_RADIUS;
    const brng = (bearingDeg * Math.PI) / 180;
    const lat1 = (start.lat * Math.PI) / 180;
    const lon1 = (start.lng * Math.PI) / 180;

    const lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng)
    );
    const lon2 =
      lon1 +
      Math.atan2(
        Math.sin(brng) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
      );

    return {
      lat: (lat2 * 180) / Math.PI,
      lng: (lon2 * 180) / Math.PI
    };
  }

  /**
   * Linearly interpolates between two LatLng coordinates.
   */
  static interpolate(start: LatLng, end: LatLng, fraction: number): LatLng {
    return {
      lat: start.lat + (end.lat - start.lat) * fraction,
      lng: start.lng + (end.lng - start.lng) * fraction
    };
  }

  /**
   * Smoothly interpolates an angle in degrees towards a target, taking the shortest circular arc.
   */
  static lerpAngle(currentDeg: number, targetDeg: number, factor: number): number {
    let diff = (targetDeg - currentDeg + 540) % 360 - 180;
    let result = (currentDeg + diff * Math.min(1.0, Math.max(0.0, factor)) + 360) % 360;
    return result;
  }

  /**
   * Densifies a polyline so that no adjacent points are further than maxDistanceMeters apart.
   * Prevents preview dropout on long straight road segments.
   */
  static densifyPolyline(points: LatLng[], maxDistanceMeters: number = 8): LatLng[] {
    if (!points || points.length < 2) return points || [];

    const dense: LatLng[] = [points[0]];

    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const dist = this.calculateDistance(p1, p2);

      if (dist > maxDistanceMeters) {
        const segments = Math.ceil(dist / maxDistanceMeters);
        for (let s = 1; s < segments; s++) {
          const frac = s / segments;
          dense.push(this.interpolate(p1, p2, frac));
        }
      }
      dense.push(p2);
    }

    return dense;
  }

  /**
   * Finds the interpolated coordinate and road bearing along a route at a given distance ahead.
   */
  static findLookAheadPosition(
    points: LatLng[],
    startIndex: number,
    offsetMeters: number
  ): { location: LatLng; bearing: number } | null {
    if (!points || points.length === 0 || offsetMeters <= 0) return null;

    let accumulated = 0;
    let currIdx = Math.max(0, Math.min(points.length - 1, startIndex));

    for (let i = currIdx; i < points.length - 1; i++) {
      const p1 = points[i];
      const p2 = points[i + 1];
      const segDist = this.calculateDistance(p1, p2);

      if (accumulated + segDist >= offsetMeters) {
        const remaining = offsetMeters - accumulated;
        const fraction = segDist > 0 ? remaining / segDist : 0;
        const location = this.interpolate(p1, p2, fraction);
        const segBearing = this.calculateBearing(p1, p2);
        const TURN_BLEND_METERS = 12;
        const distToEnd = segDist - remaining;
        let bearing = segBearing;

        // C0-continuous corner bearing blend (0->0.5 approaching vertex, 0.5->1.0 leaving vertex)
        if (remaining < TURN_BLEND_METERS && i > 0) {
          const prevBearing = this.calculateBearing(points[i - 1], p1);
          const t = 0.5 + 0.5 * (remaining / TURN_BLEND_METERS);
          bearing = this.lerpAngle(prevBearing, segBearing, t);
        } else if (distToEnd < TURN_BLEND_METERS && i < points.length - 2) {
          const nextBearing = this.calculateBearing(p2, points[i + 2]);
          const t = 0.5 * (1 - distToEnd / TURN_BLEND_METERS);
          bearing = this.lerpAngle(segBearing, nextBearing, t);
        }

        return { location, bearing };
      }

      accumulated += segDist;
    }

    // If offset exceeds remaining route, return last node
    const last = points[points.length - 1];
    const prev = points.length > 1 ? points[points.length - 2] : last;
    return {
      location: last,
      bearing: this.calculateBearing(prev, last)
    };
  }
}
