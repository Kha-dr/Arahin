import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GpxParser } from '../src/lib/engine/GpxParser';
import { GeoMath } from '../src/lib/engine/GeoMath';
import type { LatLng } from '../src/lib/engine/types';

describe('GpxParser & Trail Engine Tests', () => {
  const sampleGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Wikiloc - https://www.wikiloc.com" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Merapi Volcano Trail</name>
    <time>2026-10-04T08:30:00Z</time>
  </metadata>
  <trk>
    <name>Merapi Volcano Trail</name>
    <trkseg>
      <trkpt lat="-7.540718" lon="110.445724">
        <ele>1200.5</ele>
      </trkpt>
      <trkpt lat="-7.541500" lon="110.446800">
        <ele>1240.2</ele>
      </trkpt>
      <trkpt lat="-7.543200" lon="110.448500">
        <ele>1310.0</ele>
      </trkpt>
      <trkpt lat="-7.545000" lon="110.450000">
        <ele>1390.8</ele>
      </trkpt>
    </trkseg>
  </trk>
</gpx>`;

  it('should parse standard GPX track with trkpt elements into RouteInfo', () => {
    const route = GpxParser.parse(sampleGpx, 'merapi_trail.gpx');

    assert.ok(route);
    assert.equal(route.source, 'custom');
    assert.ok(route.points.length >= 4);
    assert.ok(Math.abs(route.origin.lat - (-7.540718)) < 0.0001);
    assert.ok(Math.abs(route.origin.lng - 110.445724) < 0.0001);
    assert.ok(Math.abs(route.destination.lat - (-7.545)) < 0.0001);
    assert.ok(Math.abs(route.destination.lng - 110.45) < 0.0001);
    assert.ok(route.distanceMeters > 500, `Distance (${route.distanceMeters}) should be > 500m`);
    assert.ok(route.summary.includes('Merapi Volcano Trail'));
    assert.equal(route.steps?.length, 2);
  });

  it('should parse GPX route with rtept elements', () => {
    const routeGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <rte>
    <name>Canyon Shortcut</name>
    <rtept lat="-6.850000" lon="107.600000" />
    <rtept lat="-6.860000" lon="107.610000" />
    <rtept lat="-6.870000" lon="107.620000" />
  </rte>
</gpx>`;

    const route = GpxParser.parse(routeGpx, 'canyon.gpx');
    assert.ok(route);
    assert.equal(route.source, 'custom');
    assert.ok(Math.abs(route.origin.lat - (-6.85)) < 0.0001);
    assert.ok(Math.abs(route.destination.lat - (-6.87)) < 0.0001);
  });

  it('should serialize LatLng array to valid GPX XML string', () => {
    const points: LatLng[] = [
      { lat: -6.175392, lng: 106.827153 },
      { lat: -6.185000, lng: 106.825000 },
      { lat: -6.218569, lng: 106.802613 }
    ];

    const xml = GpxParser.serialize(points, 'Monas to GBK Ride');
    assert.ok(xml.includes('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(xml.includes('<name>Monas to GBK Ride</name>'));
    assert.ok(xml.includes('lat="-6.175392" lon="106.827153"'));
    assert.ok(xml.includes('lat="-6.218569" lon="106.802613"'));
  });

  it('should roundtrip serialize and parse coordinates identically', () => {
    const originalPoints: LatLng[] = [
      { lat: -6.175392, lng: 106.827153 },
      { lat: -6.185000, lng: 106.825000 },
      { lat: -6.200000, lng: 106.815000 },
      { lat: -6.218569, lng: 106.802613 }
    ];

    const xml = GpxParser.serialize(originalPoints, 'Roundtrip Test');
    const parsed = GpxParser.parse(xml, 'roundtrip.gpx');

    assert.ok(Math.abs(parsed.origin.lat - originalPoints[0].lat) < 0.0001);
    assert.ok(Math.abs(parsed.origin.lng - originalPoints[0].lng) < 0.0001);
    assert.ok(Math.abs(parsed.destination.lat - originalPoints[originalPoints.length - 1].lat) < 0.0001);
    assert.ok(Math.abs(parsed.destination.lng - originalPoints[originalPoints.length - 1].lng) < 0.0001);
  });

  it('should test breadcrumb backtrack reversal logic', () => {
    const breadcrumbs: LatLng[] = [
      { lat: -7.500000, lng: 110.400000 }, // Trailhead (Start)
      { lat: -7.510000, lng: 110.410000 },
      { lat: -7.520000, lng: 110.420000 },
      { lat: -7.530000, lng: 110.430000 }  // Deep inside jungle (Current Location)
    ];

    const reversed = [...breadcrumbs].reverse();
    assert.equal(reversed.length, 4);
    assert.deepEqual(reversed[0], { lat: -7.530000, lng: 110.430000 }); // Backtrack Origin = Current Location
    assert.deepEqual(reversed[3], { lat: -7.500000, lng: 110.400000 }); // Backtrack Destination = Trailhead

    const densified = GeoMath.densifyPolyline(reversed, 7.5);
    assert.ok(densified.length > 4);
  });

  it('should throw error on invalid empty GPX string', () => {
    assert.throws(() => {
      GpxParser.parse('');
    }, /empty or invalid/i);

    assert.throws(() => {
      GpxParser.parse('<gpx><trk></trk></gpx>');
    }, /at least 2 valid/i);
  });
});
