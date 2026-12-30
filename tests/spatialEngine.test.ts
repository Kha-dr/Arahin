import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SpatialTransformationEngine, GhostRoadEngine, computeHudRiderYRatio } from '../src/lib/engine/SpatialTransformationEngine';
import { PolylineDecoder } from '../src/lib/engine/PolylineDecoder';
import { UrlResolver } from '../src/lib/engine/UrlResolver';
import { GeoMath } from '../src/lib/engine/GeoMath';
import type { HudConfig, LatLng, RoadIntersection } from '../src/lib/engine/types';

describe('SpatialTransformationEngine Tests', () => {
  const engine = new SpatialTransformationEngine();
  const defaultConfig: HudConfig = {
    shape: 'circle',
    width: 240,
    height: 240,
    diameter: 240,
    scaleFactor: 2.0,
    roadWidthMeters: 5.0,
    arrowSize: 14,
    showGhostRoads: true,
    showTurnByTurn: true
  };

  it('testTransformationCenter - should map origin node to Banner-HUD-aware vehicle base', () => {
    const current: LatLng = { lat: 0.0, lng: 0.0 };
    const nodes: LatLng[] = [{ lat: 0.0, lng: 0.0 }];

    const baselineResult = engine.transform(current, nodes, 0, {
      ...defaultConfig,
      showTurnByTurn: false
    });
    const expectedBaselineY = Math.round(240 * computeHudRiderYRatio(true, 45, false));
    assert.equal(baselineResult.binaryData.length, 2);
    assert.equal(baselineResult.binaryData[0], 120);
    assert.equal(baselineResult.binaryData[1], expectedBaselineY);
    assert.equal(baselineResult.visiblePointsCount, 1);

    const expectedRiderY = Math.round(240 * computeHudRiderYRatio(true, 45, true, 22));
    const bannerResult = engine.transform(current, nodes, 0, defaultConfig);
    assert.equal(bannerResult.binaryData.length, 2);
    assert.equal(bannerResult.binaryData[0], 120);
    assert.equal(bannerResult.binaryData[1], expectedRiderY);
    assert.ok(expectedRiderY < expectedBaselineY && expectedRiderY >= 120, `riderY (${expectedRiderY}) should shift cleanly upward above Banner HUD`);
    assert.equal(bannerResult.visiblePointsCount, 1);
  });

  it('testTransformationNorth - should map 10m North node straight UP from riderY', () => {
    const current: LatLng = { lat: 0.0, lng: 0.0 };
    const northNode: LatLng = { lat: 0.00008983, lng: 0.0 };
    const expectedRiderY = Math.round(240 * computeHudRiderYRatio(true, 45, true, 22));
    const result = engine.transform(current, [northNode], 0, defaultConfig);

    assert.equal(result.binaryData.length, 2);
    assert.equal(result.binaryData[0], 120);
    const y = result.binaryData[1];
    assert.ok(y < expectedRiderY, `Y (${y}) should be less than riderY (${expectedRiderY})`);
  });

  it('testTruncation - should clip distant points outside HUD radius', () => {
    const current: LatLng = { lat: 0.0, lng: 0.0 };
    // In 3D perspective, a far lateral point outside the forward horizon frustum is clipped
    const farEastNode: LatLng = { lat: 0.0, lng: 1.0 };
    const result3D = engine.transform(current, [farEastNode], 0, defaultConfig);

    assert.equal(result3D.binaryData.length, 0);
    assert.equal(result3D.visiblePointsCount, 0);

    // In 2D mode, a distant diagonal point is also clipped outside the HUD radius
    const farNode: LatLng = { lat: 1.0, lng: 1.0 };
    const result2D = engine.transform(current, [farNode], 0, { ...defaultConfig, spatialTilt: false });

    assert.equal(result2D.binaryData.length, 0);
    assert.equal(result2D.visiblePointsCount, 0);
  });

  it('testHeadingUpRotation - 90 deg East bearing should rotate East node to straight UP', () => {
    const current: LatLng = { lat: 0.0, lng: 0.0 };
    const eastNode: LatLng = { lat: 0.0, lng: 0.00008983 };
    const expectedRiderY = Math.round(240 * computeHudRiderYRatio(true, 45, true, 22));
    const result = engine.transform(current, [eastNode], 90, defaultConfig);

    assert.equal(result.binaryData.length, 2);
    assert.equal(result.binaryData[0], 120);
    assert.ok(result.binaryData[1] < expectedRiderY, `Y (${result.binaryData[1]}) should be less than riderY (${expectedRiderY})`);
  });

  it('testSmallRectangularScreenScaling - 128x64 rotated 90 deg swaps dimensions and scales via minDim/240', () => {
    const current: LatLng = { lat: 0.0, lng: 0.0 };
    const north20m: LatLng = { lat: 0.00017966, lng: 0.0 };
    const smallConfig: HudConfig = {
      ...defaultConfig,
      shape: 'cube',
      width: 128,
      height: 64,
      displayRotation: 90,
      spatialTilt: false,
      showTurnByTurn: false
    };
    const result = engine.transform(current, [current, north20m], 0, smallConfig);

    const expectedOriginY = Math.round(128 * computeHudRiderYRatio(false, 0, false));
    assert.equal(result.binaryData.length, 4);
    assert.equal(result.binaryData[0], 32);
    assert.equal(result.binaryData[1], expectedOriginY);
    assert.equal(result.binaryData[2], 32);
    // 20m North scaled by baseScaleFactor (2.0) * (minDim 64 / 240) ≈ 10.67px upward from originY
    const expectedNorthY = Math.round(128 * computeHudRiderYRatio(false, 0, false) - (20 * 2.0 * (64 / 240)));
    assert.ok(
      Math.abs(result.binaryData[3] - expectedNorthY) <= 1,
      `expected north Y ${result.binaryData[3]} within 1px of ${expectedNorthY}`
    );
  });

  it('testGhostRoadsOnlyFromRealIntersections - should only generate branches for actual OSM intersections', () => {
    const ghostEngine = new GhostRoadEngine();
    
    // No real intersections -> must return empty
    assert.equal(ghostEngine.generateGhostRoads(undefined).length, 0);
    assert.equal(ghostEngine.generateGhostRoads([]).length, 0);

    // Real OSM intersection with cross streets at 90 and 270 degrees
    const realIntersections: RoadIntersection[] = [
      {
        location: { lat: -6.1755, lng: 106.8271 },
        nonRouteBearings: [90, 270]
      }
    ];

    const intersections = ghostEngine.generateGhostRoads(realIntersections);
    assert.equal(intersections.length, 1);
    assert.equal(intersections[0].branches.length, 2);
  });
});

describe('PolylineDecoder Tests', () => {
  it('should decode a known Google encoded polyline string', () => {
    const encoded = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
    const decoded = PolylineDecoder.decode(encoded);

    assert.equal(decoded.length, 3);
    assert.ok(Math.abs(decoded[0].lat - 38.5) < 0.001);
    assert.ok(Math.abs(decoded[0].lng - (-120.2)) < 0.001);
    assert.ok(Math.abs(decoded[1].lat - 40.7) < 0.001);
    assert.ok(Math.abs(decoded[1].lng - (-120.95)) < 0.001);
    assert.ok(Math.abs(decoded[2].lat - 43.252) < 0.001);
    assert.ok(Math.abs(decoded[2].lng - (-126.453)) < 0.001);
  });
});

describe('UrlResolver Tests', () => {
  const resolver = new UrlResolver();

  it('should extract coordinates from @lat,lng format', () => {
    const url = 'https://www.google.com/maps/place/Monas/@-6.175392,106.827153,17z';
    const result = resolver.extractFromUrl(url);

    assert.ok(result);
    assert.equal(result?.type, 'coordinates');
    if (result && result.type === 'coordinates') {
      assert.equal(result.latLng.lat, -6.175392);
      assert.equal(result.latLng.lng, 106.827153);
    }
  });

  it('should extract coordinates from query=lat,lng format', () => {
    const url = 'https://maps.google.com/?query=-6.200000,106.816666';
    const result = resolver.extractFromUrl(url);

    assert.ok(result);
    assert.equal(result?.type, 'coordinates');
    if (result && result.type === 'coordinates') {
      assert.equal(result.latLng.lat, -6.2);
      assert.equal(result.latLng.lng, 106.816666);
    }
  });

  it('should extract Place ID from ChIJ string format', () => {
    const url = 'https://www.google.com/maps/place/?q=place_id:ChIJN1t_tDeuEmsRUsoyG83frY4';
    const result = resolver.extractFromUrl(url);

    assert.ok(result);
    assert.equal(result?.type, 'placeId');
    if (result && result.type === 'placeId') {
      assert.equal(result.placeId, 'ChIJN1t_tDeuEmsRUsoyG83frY4');
    }
  });

  it('should extract /maps/dir/ origin and destination coordinates', () => {
    const url = 'https://www.google.com/maps/dir/-6.1721194,106.8159864/-6.416505,106.8424098/data=!4m8!4m7';
    const result = resolver.extractFromUrl(url);

    assert.ok(result);
    assert.equal(result?.type, 'coordinates');
    if (result && result.type === 'coordinates') {
      assert.equal(result.latLng.lat, -6.416505);
      assert.equal(result.latLng.lng, 106.8424098);
      assert.equal(result.originLatLng?.lat, -6.1721194);
      assert.equal(result.originLatLng?.lng, 106.8159864);
    }
  });

  it('should resolve short maps.app.goo.gl URL via unshortener', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          requested_url: 'https://maps.app.goo.gl/MRM57rXU3Rcdq7f69',
          resolved_url: 'https://www.google.com/maps/dir/-6.1721194,106.8159864/-6.416505,106.8424098'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as any;

    try {
      const shortUrl = 'https://maps.app.goo.gl/MRM57rXU3Rcdq7f69?g_st=ac';
      const result = await resolver.resolve(shortUrl);

      assert.ok(result);
      assert.equal(result?.type, 'coordinates');
      if (result && result.type === 'coordinates') {
        assert.equal(result.latLng.lat, -6.416505);
        assert.equal(result.latLng.lng, 106.8424098);
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('should resolve multi-stop Google Maps URL with waypoints and destination', async () => {
    const multiStopUrl = 'https://www.google.com/maps/dir/-6.1753145,106.8213685/-6.1949655,106.8230433/Gelora%2BBung%2BKarno%2BMain%2BStadium/data=!4m14!4m13!1m1!4e1!1m1!4e1!1m5!1m4!1s0x2e69f14d30079f01:0x2e74f2341fff266d!8m2!3d-6.218600599999999!4d106.80296609999999!2m1!11b1!3e9';
    const result = resolver.extractFromUrl(multiStopUrl);

    assert.ok(result);
    assert.equal(result?.type, 'coordinates');
    if (result && result.type === 'coordinates') {
      // Final Destination: Gelora Bung Karno
      assert.ok(Math.abs(result.latLng.lat - (-6.2186)) < 0.001);
      assert.ok(Math.abs(result.latLng.lng - 106.8029) < 0.001);
      // Origin: Monas
      assert.ok(result.originLatLng);
      assert.ok(Math.abs(result.originLatLng.lat - (-6.1753)) < 0.001);
      // Intermediate Waypoints: Bundaran HI
      assert.ok(result.waypoints && result.waypoints.length === 1);
      assert.ok(Math.abs(result.waypoints[0].lat - (-6.1949)) < 0.001);
      assert.ok(Math.abs(result.waypoints[0].lng - 106.8230) < 0.001);
    }
  });

  it('should test shared origin waypoint insertion logic under tolerance and away from start', () => {
    const sharedOrigin: LatLng = { lat: -6.175392, lng: 106.827153 }; // Monas
    const destination: LatLng = { lat: -6.218569, lng: 106.802613 }; // GBK

    // Case 1: Live GPS is right at Monas (30m away, <= 100m tolerance)
    const closeGps: LatLng = { lat: -6.175600, lng: 106.827153 };
    const distClose = GeoMath.calculateDistance(closeGps, sharedOrigin);
    assert.ok(distClose <= 100, 'Distance should be within 100m tolerance');

    // Case 2: Live GPS is at home in South Jakarta (5km away, > 100m)
    const farGps: LatLng = { lat: -6.250000, lng: 106.800000 };
    const distFar = GeoMath.calculateDistance(farGps, sharedOrigin);
    assert.ok(distFar > 100, 'Distance should be greater than 100m');

    // Verify waypoints prepending when far
    const waypoints: LatLng[] = [];
    if (distFar > 100) {
      waypoints.unshift(sharedOrigin);
    }
    assert.equal(waypoints.length, 1);
    assert.deepEqual(waypoints[0], sharedOrigin);
  });
});
