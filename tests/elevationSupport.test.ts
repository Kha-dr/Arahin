import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGraphFromOverpassJson,
  inferRouteSegmentElevations,
  parseOsmElevation,
  routeOffline,
  type OfflineRoadGraph,
} from '../src/lib/engine/OfflineGraphRouter';
import {
  AKT_FLAG_HAS_ELEVATION,
  AKT_HEADER_BYTES,
  AKT_MAGIC_0,
  AKT_MAGIC_1,
  AKT_MAX_POLYLINE_POINTS,
  AKT_VERSION,
  aktElevToWire,
  aktWireToElev,
  bakeTilesFromRoadGraph,
  crc16Ccitt,
  decodeAktTile,
  encodeAktTile,
  latLngToTile,
  tileKey,
  type AktPolyline,
} from '../src/lib/engine/KilasTileBaker';
import {
  AKR_FLAG_HAS_ELEVATION,
  decodeAkrRoute,
  encodeAkrRoute,
} from '../src/lib/engine/KilasRouteCodec';
import {
  ROAD_ELEV_BRIDGE,
  ROAD_ELEV_GROUND,
  ROAD_ELEV_TUNNEL,
  ROAD_ELEV_UPPER,
  type LatLng,
  type RoadElevation,
} from '../src/lib/engine/types';

describe('parseOsmElevation', () => {
  it('maps bridge, tunnel, and layer tags to the 4-level elevation scale', () => {
    assert.equal(parseOsmElevation({ bridge: 'yes' }), ROAD_ELEV_BRIDGE);
    assert.equal(parseOsmElevation({ tunnel: 'yes' }), ROAD_ELEV_TUNNEL);

    assert.equal(parseOsmElevation({ layer: '2' }), ROAD_ELEV_UPPER);
    assert.equal(parseOsmElevation({ layer: 2 }), ROAD_ELEV_UPPER);
    assert.equal(parseOsmElevation({ layer: '1' }), ROAD_ELEV_BRIDGE);
    assert.equal(parseOsmElevation({ layer: '-1' }), ROAD_ELEV_TUNNEL);
    assert.equal(parseOsmElevation({ layer: '0' }), ROAD_ELEV_GROUND);

    assert.equal(parseOsmElevation({ bridge: 'no' }), ROAD_ELEV_GROUND);
    assert.equal(parseOsmElevation({ tunnel: 'no' }), ROAD_ELEV_GROUND);
    assert.equal(parseOsmElevation({}), ROAD_ELEV_GROUND);
    assert.equal(parseOsmElevation(undefined), ROAD_ELEV_GROUND);

    // Explicit non-zero layer overrides bridge/tunnel tags
    assert.equal(parseOsmElevation({ layer: '-1', bridge: 'yes' }), ROAD_ELEV_TUNNEL);
    assert.equal(parseOsmElevation({ layer: '2', tunnel: 'yes' }), ROAD_ELEV_UPPER);
  });
});

describe('OfflineGraphRouter & KilasTileBaker elevation preservation', () => {
  it('preserves ground -> bridge -> ground segmentElevations through Overpass build + routeOffline', () => {
    const overpassData = {
      elements: [
        { type: 'node', id: 1, lat: -6.208, lon: 106.846 },
        { type: 'node', id: 2, lat: -6.208, lon: 106.847 },
        { type: 'node', id: 3, lat: -6.208, lon: 106.848 },
        { type: 'node', id: 4, lat: -6.208, lon: 106.849 },
        { type: 'way', id: 101, nodes: [1, 2], tags: { highway: 'primary', name: 'Approach' } },
        {
          type: 'way',
          id: 102,
          nodes: [2, 3],
          tags: { highway: 'primary', name: 'Flyover', bridge: 'yes' },
        },
        { type: 'way', id: 103, nodes: [3, 4], tags: { highway: 'primary', name: 'Exit' } },
      ],
    };

    const graph = buildGraphFromOverpassJson(overpassData, 'elev-overpass', 'Elev Overpass');
    const route = routeOffline(
      graph,
      { lat: -6.208, lng: 106.846 },
      { lat: -6.208, lng: 106.849 }
    );

    assert.ok(route !== null);
    assert.equal(route.points.length, 4);
    assert.deepEqual(route.segmentElevations, [
      ROAD_ELEV_GROUND,
      ROAD_ELEV_BRIDGE,
      ROAD_ELEV_GROUND,
    ]);
  });

  it('preserves stacked ground and overpass edges between the same nodes when baking .akt tiles', () => {
    const graph: OfflineRoadGraph = {
      version: 1,
      id: 'stacked-edges',
      name: 'Stacked',
      createdAt: 0,
      bounds: [-6.21, 106.845, -6.205, 106.85],
      nodes: [
        -6.2075, 106.846,
        -6.2075, 106.849,
      ],
      edges: [
        [0, 1, 330, 60, 0, 0, ROAD_ELEV_GROUND],
        [1, 0, 330, 30, 0, 0, ROAD_ELEV_GROUND], // opposite-direction ground duplicate
        [0, 1, 330, 60, 0, 0, ROAD_ELEV_BRIDGE], // stacked overpass on same node pair
      ],
      names: ['Jl. Bertingkat'],
    };

    const target = latLngToTile(-6.2075, 106.8475);
    const baked = bakeTilesFromRoadGraph(graph, [target]);
    const tile = baked.get(tileKey(target.tx, target.ty));
    assert.ok(tile !== undefined);
    assert.equal(tile.segmentCount, 2);

    const decoded = decodeAktTile(target.tx, target.ty, tile.bytes);
    assert.ok(decoded !== null);
    assert.equal(decoded.tier0.length, 2);

    const elevs = decoded.tier0.map((p) => p.elev).sort((a, b) => (a ?? 0) - (b ?? 0));
    assert.deepEqual(elevs, [ROAD_ELEV_GROUND, ROAD_ELEV_BRIDGE]);
  });
});

describe('KilasTileBaker .akt elevation codec', () => {
  it('maps wire elevations bijectively with GROUND (1) <-> wire 0', () => {
    assert.equal(aktElevToWire(ROAD_ELEV_GROUND), 0);
    assert.equal(aktWireToElev(0), ROAD_ELEV_GROUND);
    assert.equal(aktElevToWire(ROAD_ELEV_BRIDGE), 1);
    assert.equal(aktWireToElev(1), ROAD_ELEV_BRIDGE);
    assert.equal(aktElevToWire(ROAD_ELEV_UPPER), 2);
    assert.equal(aktWireToElev(2), ROAD_ELEV_UPPER);
    assert.equal(aktElevToWire(ROAD_ELEV_TUNNEL), 3);
    assert.equal(aktWireToElev(3), ROAD_ELEV_TUNNEL);

    const allElevs: RoadElevation[] = [
      ROAD_ELEV_TUNNEL,
      ROAD_ELEV_GROUND,
      ROAD_ELEV_BRIDGE,
      ROAD_ELEV_UPPER,
    ];
    for (const elev of allElevs) {
      assert.equal(aktWireToElev(aktElevToWire(elev)), elev);
    }
  });

  it('round-trips all 4 elevation levels with AKT_FLAG_HAS_ELEVATION and zero extra bytes per polyline', () => {
    const polys: AktPolyline[] = [
      { tier: 0, points: [[10, 20], [30, 40]], elev: ROAD_ELEV_TUNNEL },
      { tier: 0, points: [[50, 60], [70, 80], [90, 100]], elev: ROAD_ELEV_GROUND },
      { tier: 1, points: [[110, 120], [130, 140]], elev: ROAD_ELEV_BRIDGE },
      { tier: 2, points: [[150, 160], [170, 180]], elev: ROAD_ELEV_UPPER },
    ];

    const encoded = encodeAktTile(polys);
    assert.notEqual(encoded[3] & AKT_FLAG_HAS_ELEVATION, 0);

    // 12B header + sum(1B count/elev + 2B * points.length) = zero extra bytes per polyline
    const expectedBytes =
      AKT_HEADER_BYTES + polys.reduce((sum, p) => sum + 1 + p.points.length * 2, 0);
    assert.equal(encoded.length, expectedBytes);

    const decoded = decodeAktTile(21369, -1242, encoded);
    assert.ok(decoded !== null);
    assert.deepEqual(decoded.tier0, [polys[0], polys[1]]);
    assert.deepEqual(decoded.tier1, [polys[2]]);
    assert.deepEqual(decoded.tier2, [polys[3]]);
  });

  it('splits >63-point polylines at AKT_MAX_POLYLINE_POINTS while preserving elevation', () => {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < 130; i++) {
      pts.push([i % 256, (i * 2) % 256]);
    }
    const encoded = encodeAktTile(
      [{ tier: 0, points: pts, elev: ROAD_ELEV_UPPER }],
      [],
      []
    );
    const decoded = decodeAktTile(1, 2, encoded);
    assert.ok(decoded !== null);
    // 130 points -> 63 (0..62), 63 (62..124), 6 (124..129)
    assert.equal(decoded.tier0.length, 3);
    assert.equal(decoded.tier0[0].points.length, AKT_MAX_POLYLINE_POINTS);
    assert.equal(decoded.tier0[1].points.length, AKT_MAX_POLYLINE_POINTS);
    assert.equal(decoded.tier0[2].points.length, 6);
    for (const chunk of decoded.tier0) {
      assert.equal(chunk.elev, ROAD_ELEV_UPPER);
    }
    assert.deepEqual(decoded.tier0[0].points[62], decoded.tier0[1].points[0]);
    assert.deepEqual(decoded.tier0[1].points[62], decoded.tier0[2].points[0]);
    assert.deepEqual(decoded.tier0[2].points[5], pts[129]);
  });

  it('decodes legacy .akt buffer (bytes[3] = 0x00, 64-point polyline) as ROAD_ELEV_GROUND', () => {
    const pointCount = 64;
    const bodyBytes = 1 + pointCount * 2;
    const buf = new Uint8Array(AKT_HEADER_BYTES + bodyBytes);
    buf[0] = AKT_MAGIC_0;
    buf[1] = AKT_MAGIC_1;
    buf[2] = AKT_VERSION;
    buf[3] = 0x00;
    buf[4] = 1; // tier0Count = 1
    buf[5] = 0;

    let cursor = AKT_HEADER_BYTES;
    buf[cursor++] = pointCount;
    for (let i = 0; i < pointCount; i++) {
      buf[cursor++] = i * 3;
      buf[cursor++] = i * 2;
    }

    const crc = crc16Ccitt(buf, AKT_HEADER_BYTES, bodyBytes);
    buf[10] = crc & 0xff;
    buf[11] = (crc >> 8) & 0xff;

    const decoded = decodeAktTile(10, -20, buf);
    assert.ok(decoded !== null);
    assert.equal(decoded.tier0.length, 1);
    assert.equal(decoded.tier0[0].points.length, 64);
    assert.equal(decoded.tier0[0].elev, ROAD_ELEV_GROUND);
    assert.deepEqual(decoded.tier0[0].points[63], [63 * 3, 63 * 2]);
  });
});

describe('KilasRouteCodec .akr elevation codec', () => {
  it('omits AKR_FLAG_HAS_ELEVATION and adds 0 extra bytes for all-ground routes', () => {
    const points: LatLng[] = [
      { lat: -6.208, lng: 106.845 },
      { lat: -6.208, lng: 106.846 },
      { lat: -6.207, lng: 106.847 },
      { lat: -6.207, lng: 106.848 },
    ];
    const plain = encodeAkrRoute(points, { simplifyMeters: 0 });
    const allGround = encodeAkrRoute(points, {
      simplifyMeters: 0,
      segmentElevations: [ROAD_ELEV_GROUND, ROAD_ELEV_GROUND, ROAD_ELEV_GROUND],
    });

    assert.equal(allGround.flags & AKR_FLAG_HAS_ELEVATION, 0);
    assert.equal(allGround.bytes.length, plain.bytes.length);

    const decoded = decodeAkrRoute(allGround.bytes);
    assert.ok(decoded !== null);
    assert.equal(decoded.segmentElevations, undefined);
  });

  it('preserves collinear ground -> bridge -> ground ramp boundary vertices through RDP and validates elevation tail CRC16', () => {
    const points: LatLng[] = [
      { lat: -6.208, lng: 106.845 },
      { lat: -6.208, lng: 106.846 },
      { lat: -6.208, lng: 106.847 }, // bridge entry ramp boundary
      { lat: -6.208, lng: 106.848 }, // bridge exit ramp boundary
      { lat: -6.208, lng: 106.849 },
      { lat: -6.208, lng: 106.85 },
    ];
    const segmentElevations: RoadElevation[] = [
      ROAD_ELEV_GROUND,
      ROAD_ELEV_GROUND,
      ROAD_ELEV_BRIDGE,
      ROAD_ELEV_GROUND,
      ROAD_ELEV_GROUND,
    ];

    const encoded = encodeAkrRoute(points, {
      simplifyMeters: 10,
      segmentElevations,
    });
    assert.notEqual(encoded.flags & AKR_FLAG_HAS_ELEVATION, 0);

    const decoded = decodeAkrRoute(encoded.bytes);
    assert.ok(decoded !== null);
    assert.equal(decoded.pointCount, 4);
    assert.deepEqual(decoded.segmentElevations, [
      ROAD_ELEV_GROUND,
      ROAD_ELEV_BRIDGE,
      ROAD_ELEV_GROUND,
    ]);
    assert.ok(Math.abs(decoded.points[1].lng - 106.847) < 1e-5);
    assert.ok(Math.abs(decoded.points[2].lng - 106.848) < 1e-5);

    // Corrupting 1 byte in the elevation tail must fail CRC16
    const corrupted = new Uint8Array(encoded.bytes);
    corrupted[corrupted.length - 1] ^= 0x01;
    assert.equal(decodeAkrRoute(corrupted), null);
  });

  it('round-trips all 4 elevation values across multi-byte elevation tails', () => {
    const points: LatLng[] = [
      { lat: -6.208, lng: 106.845 },
      { lat: -6.208, lng: 106.846 },
      { lat: -6.208, lng: 106.847 },
      { lat: -6.208, lng: 106.848 },
      { lat: -6.208, lng: 106.849 },
      { lat: -6.208, lng: 106.85 },
      { lat: -6.208, lng: 106.851 },
    ];
    const segmentElevations: RoadElevation[] = [
      ROAD_ELEV_TUNNEL,
      ROAD_ELEV_GROUND,
      ROAD_ELEV_BRIDGE,
      ROAD_ELEV_UPPER,
      ROAD_ELEV_BRIDGE,
      ROAD_ELEV_TUNNEL,
    ];

    const encoded = encodeAkrRoute(points, {
      simplifyMeters: 0,
      segmentElevations,
    });
    const decoded = decodeAkrRoute(encoded.bytes);
    assert.ok(decoded !== null);
    assert.deepEqual(decoded.segmentElevations, segmentElevations);
  });
});

describe('inferRouteSegmentElevations', () => {
  it('distinguishes a ground frontage lane 8m parallel to a flyover from the flyover itself', () => {
    // 0.000072 deg lat ≈ 8.0m separation within the same 0.001° grid cell (-6209:106845)
    const graph: OfflineRoadGraph = {
      version: 1,
      id: 'frontage-flyover',
      name: 'Frontage + Flyover',
      createdAt: 0,
      bounds: [-6.209, 106.845, -6.208, 106.847],
      nodes: [
        -6.2085, 106.8451, // 0: flyover west
        -6.2085, 106.8459, // 1: flyover east
        -6.208428, 106.8451, // 2: frontage west (8m north)
        -6.208428, 106.8459, // 3: frontage east (8m north)
        -6.208428, 106.8465, // 4: downstream bridge ramp west->east
      ],
      edges: [
        [0, 1, 88, 70, 0, 1, ROAD_ELEV_BRIDGE],
        [2, 3, 88, 40, 1, 1, ROAD_ELEV_GROUND],
        [3, 4, 66, 60, 0, 1, ROAD_ELEV_BRIDGE],
      ],
      names: ['Flyover', 'Frontage'],
    };

    const flyoverRoute: LatLng[] = [
      { lat: -6.2085, lng: 106.8452 },
      { lat: -6.2085, lng: 106.8458 },
    ];
    assert.deepEqual(inferRouteSegmentElevations(flyoverRoute, [graph]), [ROAD_ELEV_BRIDGE]);

    const frontageOnlyRoute: LatLng[] = [
      { lat: -6.208428, lng: 106.8452 },
      { lat: -6.208428, lng: 106.8458 },
    ];
    assert.equal(inferRouteSegmentElevations(frontageOnlyRoute, [graph]), null);

    const frontageThenBridgeRoute: LatLng[] = [
      { lat: -6.208428, lng: 106.8452 },
      { lat: -6.208428, lng: 106.8459 },
      { lat: -6.208428, lng: 106.8464 },
    ];
    assert.deepEqual(inferRouteSegmentElevations(frontageThenBridgeRoute, [graph]), [
      ROAD_ELEV_GROUND,
      ROAD_ELEV_BRIDGE,
    ]);
  });

  it('returns null fast when graph contains only ground roads', () => {
    const groundOnlyGraph: OfflineRoadGraph = {
      version: 1,
      id: 'ground-only',
      name: 'Ground Only',
      createdAt: 0,
      bounds: [-6.21, 106.84, -6.205, 106.85],
      nodes: [
        -6.208, 106.845,
        -6.208, 106.847,
      ],
      edges: [[0, 1, 220, 50, 0, 0, ROAD_ELEV_GROUND]],
      names: ['Jl. Datar'],
    };

    const route: LatLng[] = [
      { lat: -6.208, lng: 106.845 },
      { lat: -6.208, lng: 106.847 },
    ];
    assert.equal(inferRouteSegmentElevations(route, [groundOnlyGraph]), null);
  });
});
