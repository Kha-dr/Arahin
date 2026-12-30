import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { OfflineRoadGraph } from '../src/lib/engine/OfflineGraphRouter';
import {
  AKT_FLAG_HAS_ELEVATION,
  AKT_FLAG_HAS_LAND,
  AKT_FLAG_HAS_ONEWAY,
  AKT_GRID_STEPS_PER_DEG,
  AKT_HEADER_BYTES,
  AKT_LAND_KIND_PARK,
  AKT_LAND_KIND_RAIL,
  AKT_LAND_KIND_WATER,
  AKT_MAGIC_0,
  AKT_MAGIC_1,
  AKT_MAX_POLYLINE_POINTS,
  AKT_VERSION,
  bakeTilesFromRoadGraph,
  crc16Ccitt,
  decodeAktTile,
  encodeAktTile,
  extractLandFeaturesFromOverpassJson,
  latLngToTile,
  parseTileKey,
  selectCorridorTiles,
  selectStandbyTiles,
  speedKmhToTier,
  tileBounds,
  tileKey,
  type AktLandFeature,
  type AktPolyline,
} from '../src/lib/engine/KilasTileBaker';
import { ROAD_ELEV_GROUND } from '../src/lib/engine/types';

describe('KilasTileBaker grid & helpers', () => {
  it('maps positive and negative southern-hemisphere coordinates to 0.005° tiles', () => {
    // Jakarta Monas / Sudirman area: -6.2088, 106.8456
    const jakarta = latLngToTile(-6.2088, 106.8456);
    assert.equal(jakarta.tx, Math.floor(106.8456 * AKT_GRID_STEPS_PER_DEG)); // 21369
    assert.equal(jakarta.ty, Math.floor(-6.2088 * AKT_GRID_STEPS_PER_DEG)); // -1242

    const bounds = tileBounds(jakarta.tx, jakarta.ty);
    assert.ok(-6.2088 >= bounds.minLat && -6.2088 < bounds.maxLat);
    assert.ok(106.8456 >= bounds.minLng && 106.8456 < bounds.maxLng);
    assert.ok(Math.abs((bounds.maxLat - bounds.minLat) - 0.005) < 1e-12);
    assert.ok(Math.abs((bounds.maxLng - bounds.minLng) - 0.005) < 1e-12);

    const key = tileKey(jakarta.tx, jakarta.ty);
    assert.equal(key, `${jakarta.tx},${jakarta.ty}`);
    assert.deepEqual(parseTileKey(key), jakarta);
  });

  it('maps road speeds to tiers 0 (Major), 1 (Medium), 2 (Minor)', () => {
    assert.equal(speedKmhToTier(80), 0);
    assert.equal(speedKmhToTier(55), 0);
    assert.equal(speedKmhToTier(54), 1);
    assert.equal(speedKmhToTier(40), 1);
    assert.equal(speedKmhToTier(39), 2);
    assert.equal(speedKmhToTier(18), 2);
  });
});

describe('KilasTileBaker .akt v1 binary codec', () => {
  it('encodes empty tile as 12 bytes with 0xFFFF CRC', () => {
    const bytes = encodeAktTile([], [], []);
    assert.equal(bytes.length, AKT_HEADER_BYTES);
    assert.equal(bytes[0], AKT_MAGIC_0);
    assert.equal(bytes[1], AKT_MAGIC_1);
    assert.equal(bytes[2], AKT_VERSION);
    assert.equal(bytes[3], 0x01 | 0x04 | 0x08);
    // counts = 0
    assert.deepEqual(Array.from(bytes.slice(4, 10)), [0, 0, 0, 0, 0, 0]);
    // crc = 0xFFFF LE
    assert.equal(bytes[10], 0xff);
    assert.equal(bytes[11], 0xff);
    assert.equal(crc16Ccitt(bytes, 12, 0), 0xffff);

    const decoded = decodeAktTile(21369, -1242, bytes);
    assert.deepEqual(decoded, {
      tx: 21369,
      ty: -1242,
      version: AKT_VERSION,
      tier0: [],
      tier1: [],
      tier2: [],
    });
  });

  it('round-trips multi-tier polylines and detects CRC/header corruption', () => {
    const t0: AktPolyline[] = [{ tier: 0, points: [[0, 10], [128, 130], [255, 250]] }];
    const t1: AktPolyline[] = [{ tier: 1, points: [[20, 20], [80, 90]] }];
    const t2: AktPolyline[] = [
      { tier: 2, points: [[5, 5], [15, 25]] },
      { tier: 2, points: [[200, 100], [210, 110], [220, 120]] },
    ];

    const encoded = encodeAktTile(t0, t1, t2);
    const decoded = decodeAktTile(10, -20, encoded);
    assert.ok(decoded !== null);
    assert.deepEqual(decoded.tier0, t0.map((p) => ({ ...p, elev: ROAD_ELEV_GROUND })));
    assert.deepEqual(decoded.tier1, t1.map((p) => ({ ...p, elev: ROAD_ELEV_GROUND })));
    assert.deepEqual(decoded.tier2, t2.map((p) => ({ ...p, elev: ROAD_ELEV_GROUND })));

    // Corrupt a body byte -> CRC fails
    const badBody = new Uint8Array(encoded);
    badBody[badBody.length - 1] ^= 0x01;
    assert.equal(decodeAktTile(10, -20, badBody), null);

    // Corrupt magic
    const badMagic = new Uint8Array(encoded);
    badMagic[0] = 0x00;
    assert.equal(decodeAktTile(10, -20, badMagic), null);

    // Corrupt version
    const badVersion = new Uint8Array(encoded);
    badVersion[2] = AKT_VERSION + 1;
    assert.equal(decodeAktTile(10, -20, badVersion), null);

    // Truncated header
    assert.equal(decodeAktTile(10, -20, encoded.slice(0, 11)), null);
  });

  it('splits >63-point polylines into consecutive chunks sharing the junction point', () => {
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 130; i++) {
      pts.push([i % 256, (i * 2) % 256]);
    }
    const encoded = encodeAktTile([{ tier: 0, points: pts }], [], []);
    const decoded = decodeAktTile(1, 2, encoded);
    assert.ok(decoded !== null);
    // 131 points -> chunks of 63 (0..62), 63 (62..124), 7 (124..130)
    assert.equal(decoded.tier0.length, 3);
    assert.equal(decoded.tier0[0].points.length, AKT_MAX_POLYLINE_POINTS);
    assert.equal(decoded.tier0[1].points.length, AKT_MAX_POLYLINE_POINTS);
    assert.equal(decoded.tier0[2].points.length, 7);

    // Junction points match
    assert.deepEqual(decoded.tier0[0].points[62], decoded.tier0[1].points[0]);
    assert.deepEqual(decoded.tier0[1].points[62], decoded.tier0[2].points[0]);
    assert.deepEqual(decoded.tier0[2].points[6], pts[130]);
  });

  it('encodes/decodes AKT_FLAG_HAS_ONEWAY trailing bitmask across tiers and stays v1-compatible', () => {
    const t0: AktPolyline[] = [
      { tier: 0, points: [[0, 0], [10, 10]], oneway: true },
      { tier: 0, points: [[20, 20], [30, 30]] },
    ];
    const t1: AktPolyline[] = [
      { tier: 1, points: [[40, 40], [50, 50]], oneway: true },
    ];
    const t2: AktPolyline[] = [
      { tier: 2, points: [[60, 60], [70, 70]] },
      { tier: 2, points: [[80, 80], [90, 90]], oneway: true },
    ];

    const encoded = encodeAktTile(t0, t1, t2);
    assert.equal(encoded[3], AKT_FLAG_HAS_ELEVATION | AKT_FLAG_HAS_ONEWAY | 0x04 | 0x08);
    // 5 polylines * (2 + 2*4) = 50 body bytes + 1 bitmask byte (ceil(5/8) = 1)
    assert.equal(encoded.length, AKT_HEADER_BYTES + 50 + 1);
    // Bits set: idx 0, 2, 4 => 0b00010101 = 21
    assert.equal(encoded[encoded.length - 1], 0b00010101);

    const decoded = decodeAktTile(5, -6, encoded);
    assert.ok(decoded !== null);
    assert.equal(decoded.tier0[0].oneway, true);
    assert.equal(decoded.tier0[1].oneway, undefined);
    assert.equal(decoded.tier1[0].oneway, true);
    assert.equal(decoded.tier2[0].oneway, undefined);
    assert.equal(decoded.tier2[1].oneway, true);

    // Tile without oneway does not set flag or append trailing bytes
    const v2 = encodeAktTile([{ tier: 0, points: [[1, 2], [3, 4]] }], [], []);
    assert.equal(v2[3], AKT_FLAG_HAS_ELEVATION | 0x04 | 0x08);
    assert.equal(v2.length, AKT_HEADER_BYTES + 10);
    const decodedV2 = decodeAktTile(5, -6, v2);
    assert.ok(decodedV2 !== null);
    assert.equal(decodedV2.tier0[0].oneway, undefined);
  });

  it('encodes/decodes AKT_FLAG_HAS_LAND (water, park, rail) and omits section when empty', () => {
    const t0: AktPolyline[] = [{ tier: 0, points: [[100, 100], [5000, 5000]], oneway: true }];
    const land: AktLandFeature[] = [
      { kind: AKT_LAND_KIND_WATER, points: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] },
      { kind: AKT_LAND_KIND_PARK, points: [[2000, 2000], [3000, 2000], [2500, 3000]] },
      { kind: AKT_LAND_KIND_RAIL, points: [[500, 500], [4500, 4500]] },
    ];
    const enc = encodeAktTile(t0, [], [], land);
    assert.notEqual(enc[3] & AKT_FLAG_HAS_LAND, 0);
    assert.notEqual(enc[3] & AKT_FLAG_HAS_ONEWAY, 0);

    const dec = decodeAktTile(21369, -1242, enc);
    assert.ok(dec !== null);
    assert.equal(dec.tier0[0].oneway, true);
    assert.deepEqual(dec.land, land);

    const dry = encodeAktTile(t0, [], [], []);
    assert.equal(dry[3] & AKT_FLAG_HAS_LAND, 0);
    const decDry = decodeAktTile(21369, -1242, dry);
    assert.ok(decDry !== null);
    assert.equal(decDry.land, undefined);
  });

  it('extracts water, park, and rail features from Overpass JSON while ignoring buildings', () => {
    const features = extractLandFeaturesFromOverpassJson({
      elements: [
        { type: 'node', id: 1, lat: -6.208, lon: 106.846 },
        { type: 'node', id: 2, lat: -6.208, lon: 106.848 },
        { type: 'node', id: 3, lat: -6.207, lon: 106.847 },
        { type: 'way', nodes: [1, 2, 3, 1], tags: { natural: 'water' } },
        { type: 'way', nodes: [1, 2, 3, 1], tags: { leisure: 'park' } },
        { type: 'way', nodes: [1, 2], tags: { railway: 'subway' } },
        { type: 'way', nodes: [1, 2, 3, 1], tags: { building: 'yes' } },
      ],
    });
    assert.equal(features.length, 3);
    assert.equal(features[0].kind, AKT_LAND_KIND_WATER);
    assert.equal(features[1].kind, AKT_LAND_KIND_PARK);
    assert.equal(features[2].kind, AKT_LAND_KIND_RAIL);
  });

  it('preserves oneway direction when baking edges from OfflineRoadGraph', () => {
    const graph: OfflineRoadGraph = {
      version: 1,
      id: 'ow-graph',
      name: 'Oneway Test',
      createdAt: 0,
      bounds: [-6.21, 106.845, -6.205, 106.85],
      nodes: [
        -6.208, 106.846,
        -6.207, 106.849,
        -6.206, 106.846,
        -6.206, 106.849,
      ],
      edges: [
        // Reverse-order oneway edge (node 1 -> node 0)
        [1, 0, 350, 60, 0, 1, ROAD_ELEV_GROUND],
        // Bidirectional edge (node 2 <-> node 3)
        [2, 3, 330, 60, 0, 0, ROAD_ELEV_GROUND],
      ],
      names: ['Jl. Searah'],
    };

    const baked = bakeTilesFromRoadGraph(graph);
    const tile = baked.get(tileKey(21369, -1242));
    assert.ok(tile);
    assert.equal(tile.bytes[3] & AKT_FLAG_HAS_ONEWAY, AKT_FLAG_HAS_ONEWAY);

    const decoded = decodeAktTile(21369, -1242, tile.bytes);
    assert.ok(decoded);
    const onewayPoly = decoded.tier0.find((p) => p.oneway === true);
    const bidiPoly = decoded.tier0.find((p) => !p.oneway);
    assert.ok(onewayPoly);
    assert.ok(bidiPoly);
    // Direction preserved: start qx > end qx (east -> west)
    assert.ok(onewayPoly.points[0][0] > onewayPoly.points[onewayPoly.points.length - 1][0]);
  });
});

describe('KilasTileBaker graph baking', () => {
  it('deduplicates bidirectional edges and clips long highways across multiple tiles', () => {
    // 3 tiles horizontally at Jakarta lat -6.2075 (ty = -1242)
    // lng from 106.8425 (tx = 21368) to 106.8575 (tx = 21371) -> crosses 4 tiles!
    const graph: OfflineRoadGraph = {
      version: 1,
      id: 'test-graph',
      name: 'Test',
      createdAt: 0,
      bounds: [-6.21, 106.84, -6.205, 106.86],
      nodes: [
        -6.2075, 106.8425, // node 0
        -6.2075, 106.8575, // node 1
      ],
      edges: [
        // Bidirectional duplicate with different speeds: 80 km/h (tier 0) vs 30 km/h (tier 2)
        [0, 1, 1600, 30, 0, 0],
        [1, 0, 1600, 80, 0, 0],
      ],
      names: ['Jl. Protokol'],
    };

    const baked = bakeTilesFromRoadGraph(graph);
    assert.equal(baked.size, 4);

    for (const tx of [21368, 21369, 21370, 21371]) {
      const tile = baked.get(tileKey(tx, -1242));
      assert.ok(tile, `Missing tile ${tx},-1242`);
      const decoded = decodeAktTile(tx, -1242, tile.bytes);
      assert.ok(decoded !== null);
      // Kept higher-priority Tier 0 and deduplicated the Tier 2 opposite edge
      assert.equal(decoded.tier0.length, 1);
      assert.equal(decoded.tier1.length, 0);
      assert.equal(decoded.tier2.length, 0);
    }
  });

  it('orders tiers 0/1/2, trims tier 2 & 1 to respect maxTileBytes, and preserves tier 0', () => {
    // Build a dense single-tile graph at tx=21369, ty=-1242 (lng 106.845..106.850, lat -6.210..-6.205)
    const nodes: number[] = [];
    const edges: OfflineRoadGraph['edges'] = [];

    const addSegment = (
      lat0: number,
      lng0: number,
      lat1: number,
      lng1: number,
      speedKmh: number
    ) => {
      const i0 = nodes.length / 2;
      nodes.push(lat0, lng0);
      const i1 = nodes.length / 2;
      nodes.push(lat1, lng1);
      edges.push([i0, i1, 50, speedKmh, 0, 0]);
    };

    // 1 Tier 0 major road
    addSegment(-6.209, 106.8455, -6.206, 106.8495, 70);

    // 15 disconnected Tier 1 medium roads
    for (let i = 0; i < 15; i++) {
      const lat = -6.2095 + i * 0.00025;
      addSegment(lat, 106.8452, lat + 0.0001, 106.8465, 45);
    }

    // 40 disconnected Tier 2 minor roads
    for (let i = 0; i < 40; i++) {
      const lat = -6.2098 + i * 0.00011;
      addSegment(lat, 106.847, lat + 0.00005, 106.849, 25);
    }

    const graph: OfflineRoadGraph = {
      version: 1,
      id: 'dense',
      name: 'Dense',
      createdAt: 0,
      bounds: [-6.21, 106.845, -6.205, 106.85],
      nodes,
      edges,
      names: ['Road'],
    };

    const unbudgeted = bakeTilesFromRoadGraph(graph, [{ tx: 21369, ty: -1242 }]);
    const fullTile = unbudgeted.get('21369,-1242')!;
    const fullDecoded = decodeAktTile(21369, -1242, fullTile.bytes)!;
    assert.equal(fullDecoded.tier0.length, 1);
    assert.equal(fullDecoded.tier1.length, 15);
    assert.equal(fullDecoded.tier2.length, 40);

    // Cap at 60 bytes: header(12) + tier0(5) = 17, leaving 43 bytes (< 15*5=75 bytes of tier1)
    const budgeted = bakeTilesFromRoadGraph(
      graph,
      [{ tx: 21369, ty: -1242 }],
      { maxTileBytes: 60 }
    );
    const trimmedTile = budgeted.get('21369,-1242')!;
    assert.ok(trimmedTile.bytes.length <= 60);
    const trimmedDecoded = decodeAktTile(21369, -1242, trimmedTile.bytes)!;
    // Tier 0 is always preserved; Tier 2 was completely dropped before Tier 1
    assert.equal(trimmedDecoded.tier0.length, 1);
    assert.equal(trimmedDecoded.tier2.length, 0);
    assert.ok(trimmedDecoded.tier1.length > 0 && trimmedDecoded.tier1.length < 15);
  });

  it('emits 12-byte empty tiles for requested targetTiles within/near bounds with 0 roads', () => {
    const graph: OfflineRoadGraph = {
      version: 1,
      id: 'sparse',
      name: 'Sparse',
      createdAt: 0,
      bounds: [-6.21, 106.845, -6.20, 106.855],
      nodes: [-6.2075, 106.847, -6.2075, 106.849],
      edges: [[0, 1, 200, 60, 0, 1]],
      names: ['Main'],
    };

    const roadTile = latLngToTile(-6.2075, 106.847); // 21369,-1242
    const emptyTile = latLngToTile(-6.2025, 106.8525); // 21370,-1241

    const baked = bakeTilesFromRoadGraph(graph, [roadTile, emptyTile]);
    assert.equal(baked.size, 2);

    const bakedEmpty = baked.get(tileKey(emptyTile.tx, emptyTile.ty))!;
    assert.equal(bakedEmpty.bytes.length, 12);
    assert.equal(bakedEmpty.segmentCount, 0);
    const decodedEmpty = decodeAktTile(emptyTile.tx, emptyTile.ty, bakedEmpty.bytes);
    assert.deepEqual(decodedEmpty, {
      tx: emptyTile.tx,
      ty: emptyTile.ty,
      version: AKT_VERSION,
      tier0: [],
      tier1: [],
      tier2: [],
    });
  });
});

describe('KilasTileBaker tile selectors', () => {
  it('selectStandbyTiles returns center-first neighborhoods for radius 0 and 1', () => {
    const center = { lat: -6.2088, lng: 106.8456 };
    const expectedCenter = latLngToTile(center.lat, center.lng);

    const r0 = selectStandbyTiles(center, 0);
    assert.deepEqual(r0, [expectedCenter]);

    const r1 = selectStandbyTiles(center, 1);
    assert.equal(r1.length, 9);
    assert.deepEqual(r1[0], expectedCenter);
    const uniqueKeys = new Set(r1.map((t) => tileKey(t.tx, t.ty)));
    assert.equal(uniqueKeys.size, 9);
  });

  it('selectCorridorTiles interpolates long segments, deduplicates, and adds buffer ring', () => {
    // ~2.2 km straight east along Jakarta lat -6.2075 (crosses ~4 tiles)
    const start = { lat: -6.2075, lng: 106.8425 };
    const end = { lat: -6.2075, lng: 106.8625 };

    const coreOnly = selectCorridorTiles([start, end], 0);
    const startTile = latLngToTile(start.lat, start.lng);
    const endTile = latLngToTile(end.lat, end.lng);
    // Should include every tile from startTile.tx through endTile.tx without skipping
    assert.equal(coreOnly.length, endTile.tx - startTile.tx + 1);
    assert.deepEqual(coreOnly[0], startTile);
    assert.deepEqual(coreOnly[coreOnly.length - 1], endTile);

    const buffered = selectCorridorTiles([start, end], 1);
    // 5 core tiles along same row * 3 rows (ty-1, ty, ty+1) + 1 col left + 1 col right = 7 * 3 = 21
    assert.equal(buffered.length, (endTile.tx - startTile.tx + 3) * 3);
    const dedupCheck = new Set(buffered.map((t) => tileKey(t.tx, t.ty)));
    assert.equal(dedupCheck.size, buffered.length);

    // Respects maxTiles cap
    const capped = selectCorridorTiles([start, end], 1, 7);
    assert.equal(capped.length, 7);
  });
});
