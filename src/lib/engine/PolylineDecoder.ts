import type { LatLng } from './types';

export class PolylineDecoder {
  /**
   * Decodes a Google Encoded Polyline string into a list of LatLng coordinates.
   *
   * @param encoded The encoded polyline string.
   * @param precision Precision factor (default 5 for 1e5).
   * @returns Array of { lat, lng } points.
   */
  static decode(encoded: string, precision: number = 5): LatLng[] {
    if (!encoded) return [];

    const factor = Math.pow(10, precision);
    const coordinates: LatLng[] = [];
    let index = 0;
    let lat = 0;
    let lng = 0;

    while (index < encoded.length) {
      let b: number;
      let shift = 0;
      let result = 0;

      // Decode latitude delta
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);

      const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
      lat += dlat;

      // Decode longitude delta
      shift = 0;
      result = 0;
      do {
        b = encoded.charCodeAt(index++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);

      const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
      lng += dlng;

      coordinates.push({
        lat: lat / factor,
        lng: lng / factor
      });
    }

    return coordinates;
  }
}
