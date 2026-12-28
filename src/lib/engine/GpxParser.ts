import type { LatLng, RouteInfo, RouteStep } from './types';
import { GeoMath } from './GeoMath';

export class GpxParser {
  /**
   * Parses a GPX (GPS Exchange Format) XML string into a standard RouteInfo object.
   * Works in both browser (DOMParser) and Node.js (RegExp fallback).
   */
  static parse(gpxText: string, fileNameHint = 'Imported GPX Trail'): RouteInfo {
    if (!gpxText || typeof gpxText !== 'string' || gpxText.trim().length === 0) {
      throw new Error('GPX file content is empty or invalid.');
    }

    const points: LatLng[] = [];
    let trackName = fileNameHint.replace(/\.gpx$/i, '');

    // 1. Try DOMParser (standard in browsers)
    if (typeof DOMParser !== 'undefined') {
      try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(gpxText, 'text/xml');

        // Extract track name if available
        const nameNode = doc.querySelector('trk > name, rte > name, gpx > metadata > name');
        if (nameNode && nameNode.textContent?.trim()) {
          trackName = nameNode.textContent.trim();
        }

        // Query trkpt (tracks), rtept (routes), or wpt (waypoints)
        const pointNodes = doc.querySelectorAll('trkpt, rtept, wpt');
        pointNodes.forEach((node) => {
          const latStr = node.getAttribute('lat');
          const lonStr = node.getAttribute('lon') || node.getAttribute('lng');
          if (latStr && lonStr) {
            const lat = parseFloat(latStr);
            const lng = parseFloat(lonStr);
            if (!isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0)) {
              points.push({ lat, lng });
            }
          }
        });
      } catch (err) {
        console.warn('[GpxParser] DOMParser failed, using regex fallback:', err);
      }
    }

    // 2. Regex fallback (for Node / Headless environments)
    if (points.length === 0) {
      const nameMatch = gpxText.match(/<(?:trk|rte|metadata)>[\s\S]*?<name>([^<]+)<\/name>/i);
      if (nameMatch && nameMatch[1]?.trim()) {
        trackName = nameMatch[1].trim();
      }

      const ptRegex = /<(?:trkpt|rtept|wpt)[^>]*?lat=["'](-?\d+\.?\d*)["'][^>]*?lon=["'](-?\d+\.?\d*)["'][^>]*?>/gi;
      let match: RegExpExecArray | null;
      while ((match = ptRegex.exec(gpxText)) !== null) {
        const lat = parseFloat(match[1]);
        const lng = parseFloat(match[2]);
        if (!isNaN(lat) && !isNaN(lng)) {
          points.push({ lat, lng });
        }
      }

      // Also check lon-first attribute ordering
      if (points.length === 0) {
        const ptRegexLonFirst = /<(?:trkpt|rtept|wpt)[^>]*?lon=["'](-?\d+\.?\d*)["'][^>]*?lat=["'](-?\d+\.?\d*)["'][^>]*?>/gi;
        while ((match = ptRegexLonFirst.exec(gpxText)) !== null) {
          const lng = parseFloat(match[1]);
          const lat = parseFloat(match[2]);
          if (!isNaN(lat) && !isNaN(lng)) {
            points.push({ lat, lng });
          }
        }
      }
    }

    if (points.length < 2) {
      throw new Error('GPX file must contain at least 2 valid coordinate track points.');
    }

    // Calculate total distance along track points
    let distanceMeters = 0;
    for (let i = 0; i < points.length - 1; i++) {
      distanceMeters += GeoMath.calculateDistance(points[i], points[i + 1]);
    }
    distanceMeters = Math.round(distanceMeters);

    // Estimate duration assuming average trail speed of 25 km/h (~7 m/s)
    const durationSeconds = Math.round(distanceMeters / 7);

    const origin = points[0];
    const destination = points[points.length - 1];
    const densifiedPoints = GeoMath.densifyPolyline(points, 7.5);

    const steps: RouteStep[] = [
      {
        instruction: `Start on ${trackName}`,
        streetName: trackName,
        maneuver: 'DEPART',
        location: origin,
        distanceMeters: Math.round(distanceMeters)
      },
      {
        instruction: `Arrive at ${trackName} Destination`,
        streetName: trackName,
        maneuver: 'DESTINATION',
        location: destination,
        distanceMeters: 0
      }
    ];

    return {
      points: densifiedPoints,
      origin,
      destination,
      originName: `Start: ${trackName}`,
      destinationName: `End: ${trackName}`,
      distanceMeters,
      durationSeconds,
      summary: `GPX Trail: ${trackName} (${(distanceMeters / 1000).toFixed(1)} km)`,
      source: 'custom',
      steps
    };
  }

  /**
   * Serializes a list of LatLng coordinates into a standard GPX 1.1 XML string.
   */
  static serialize(
    points: LatLng[],
    trackName = 'Arahin Ride Track',
    creator = 'Arahin Navigation (https://arahin.khadr.dev)'
  ): string {
    if (!points || points.length === 0) {
      throw new Error('Cannot export empty points array to GPX.');
    }

    const isoTime = new Date().toISOString();
    const cleanName = trackName.replace(/[<>&'"]/g, '');

    let xml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
    xml += `<gpx version="1.1" creator="${creator}" xmlns="http://www.topografix.com/GPX/1/1">\n`;
    xml += `  <metadata>\n`;
    xml += `    <name>${cleanName}</name>\n`;
    xml += `    <time>${isoTime}</time>\n`;
    xml += `  </metadata>\n`;
    xml += `  <trk>\n`;
    xml += `    <name>${cleanName}</name>\n`;
    xml += `    <trkseg>\n`;

    for (const pt of points) {
      xml += `      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lng.toFixed(6)}"></trkpt>\n`;
    }

    xml += `    </trkseg>\n`;
    xml += `  </trk>\n`;
    xml += `</gpx>`;

    return xml;
  }
}
