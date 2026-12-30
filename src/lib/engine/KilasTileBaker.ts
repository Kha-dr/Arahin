import type { OfflineRoadGraph } from './OfflineGraphRouter';
import { ROAD_ELEV_BRIDGE, ROAD_ELEV_GROUND, ROAD_ELEV_TUNNEL, ROAD_ELEV_UPPER, type LatLng, type RoadElevation } from './types';

export const AKT_GRID_STEPS_PER_DEG = 200;
export const AKT_MAGIC_0 = 0x4b; // 'K'
export const AKT_MAGIC_1 = 0x54; // 'T'
export const AKT_VERSION = 2;
export const AKT_HEADER_BYTES = 12;
export const AKT_FLAG_HAS_ELEVATION = 0x01;
export const AKT_FLAG_HAS_ONEWAY = 0x02;
export const AKT_FLAG_HAS_LANES = 0x04;
export const AKT_FLAG_COORD_U16 = 0x08;
export const AKT_FLAG_HAS_LAND = 0x10;
export const AKT_LAND_KIND_WATER = 0;
export const AKT_LAND_KIND_PARK = 1;
export const AKT_LAND_KIND_RAIL = 2;
export const AKT_COORD_MAX = 65535;
export const AKT_MAX_POLYLINE_POINTS = 63;
export const AKT_DEFAULT_MAX_TILE_BYTES = 7800;

const SIMPLIFY_EPSILON_Q = 200;
const LAND_SIMPLIFY_EPSILON_Q = 350;
const CORRIDOR_STEP_METERS = 250;
const EARTH_RADIUS_METERS = 6371000;

export type AktRoadTier = 0 | 1 | 2;

export interface AktPolyline {
  tier: AktRoadTier;
  points: Array<[number, number]>;
  elev?: RoadElevation;
  oneway?: boolean;
  lanes?: number;
}

export function aktElevToWire(elev: RoadElevation): number {
  switch (elev) {
    case ROAD_ELEV_BRIDGE:
      return 1;
    case ROAD_ELEV_UPPER:
      return 2;
    case ROAD_ELEV_TUNNEL:
      return 3;
    case ROAD_ELEV_GROUND:
    default:
      return 0;
  }
}

export function aktWireToElev(wire: number): RoadElevation {
  switch (wire & 0x03) {
    case 1:
      return ROAD_ELEV_BRIDGE;
    case 2:
      return ROAD_ELEV_UPPER;
    case 3:
      return ROAD_ELEV_TUNNEL;
    case 0:
    default:
      return ROAD_ELEV_GROUND;
  }
}

export type AktLandKind = 0 | 1 | 2;

export interface AktLandFeature {
  kind: AktLandKind;
  points: Array<[number, number]>;
}

export interface LandFeature {
  kind: AktLandKind;
  points: LatLng[];
}

export interface DecodedAktTile {
  tx: number;
  ty: number;
  version: number;
  tier0: AktPolyline[];
  tier1: AktPolyline[];
  tier2: AktPolyline[];
  land?: AktLandFeature[];
}

export interface BakedAktTile {
  tx: number;
  ty: number;
  key: string;
  bytes: Uint8Array;
  segmentCount: number;
}

export interface TileCoord {
  tx: number;
  ty: number;
}

export function latLngToTile(lat: number, lng: number): TileCoord {
  return {
    tx: Math.floor(lng * AKT_GRID_STEPS_PER_DEG),
    ty: Math.floor(lat * AKT_GRID_STEPS_PER_DEG),
  };
}

export function tileKey(tx: number, ty: number): string {
  return `${tx},${ty}`;
}

export function parseTileKey(key: string): TileCoord {
  const comma = key.indexOf(',');
  if (comma === -1) {
    throw new Error(`Invalid tile key: ${key}`);
  }
  const tx = Number(key.slice(0, comma));
  const ty = Number(key.slice(comma + 1));
  if (!Number.isInteger(tx) || !Number.isInteger(ty)) {
    throw new Error(`Invalid tile key coordinates: ${key}`);
  }
  return { tx, ty };
}

export function tileBounds(
  tx: number,
  ty: number
): { minLat: number; maxLat: number; minLng: number; maxLng: number } {
  return {
    minLat: ty / AKT_GRID_STEPS_PER_DEG,
    maxLat: (ty + 1) / AKT_GRID_STEPS_PER_DEG,
    minLng: tx / AKT_GRID_STEPS_PER_DEG,
    maxLng: (tx + 1) / AKT_GRID_STEPS_PER_DEG,
  };
}

/**
 * CRC-16/CCITT-FALSE (init 0xFFFF, poly 0x1021).
 */
export function crc16Ccitt(
  bytes: Uint8Array,
  offset = 0,
  length = bytes.length - offset
): number {
  let crc = 0xffff;
  const start = Math.max(0, offset);
  const end = Math.min(bytes.length, start + Math.max(0, length));
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc & 0xffff;
}

export function speedKmhToTier(speedKmh: number): AktRoadTier {
  if (speedKmh >= 55) return 0;
  if (speedKmh >= 40) return 1;
  return 2;
}

function clampCoord(n: number): number {
  if (n <= 0) return 0;
  if (n >= AKT_COORD_MAX) return AKT_COORD_MAX;
  return n | 0;
}

function clampLanes(n?: number): number {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return 0;
  if (n >= 15) return 15;
  return Math.round(n);
}

function packVertexKey(qx: number, qy: number): number {
  return qx * 65536 + qy;
}

function unpackVertexKey(vk: number): [number, number] {
  const qx = Math.floor(vk / 65536);
  const qy = vk - qx * 65536;
  return [qx, qy];
}

function splitPolylineChunks(poly: AktPolyline, tier: AktRoadTier): AktPolyline[] {
  const elev: RoadElevation = poly.elev ?? ROAD_ELEV_GROUND;
  const oneway = poly.oneway === true;
  const lanes = clampLanes(poly.lanes);
  const makeChunk = (points: Array<[number, number]>): AktPolyline => {
    const out: AktPolyline = { tier, points, elev };
    if (oneway) out.oneway = true;
    if (lanes > 0) out.lanes = lanes;
    return out;
  };
  if (poly.points.length < 2) return [];
  if (poly.points.length <= AKT_MAX_POLYLINE_POINTS) {
    return [makeChunk(poly.points)];
  }
  const chunks: AktPolyline[] = [];
  let start = 0;
  while (start < poly.points.length - 1) {
    const end = Math.min(poly.points.length, start + AKT_MAX_POLYLINE_POINTS);
    chunks.push(makeChunk(poly.points.slice(start, end)));
    if (end >= poly.points.length) break;
    start = end - 1;
  }
  return chunks;
}

function normalizeTierList(polys: AktPolyline[], tier: AktRoadTier): AktPolyline[] {
  const out: AktPolyline[] = [];
  for (const poly of polys) {
    for (const chunk of splitPolylineChunks(poly, tier)) {
      out.push(chunk);
    }
  }
  return out;
}

function writePolylines(
  buf: Uint8Array,
  offset: number,
  polylines: AktPolyline[]
): number {
  let cursor = offset;
  for (const poly of polylines) {
    const count = poly.points.length;
    const wireElev = aktElevToWire(poly.elev ?? ROAD_ELEV_GROUND);
    buf[cursor++] = (count & 0x3f) | ((wireElev & 0x03) << 6);
    buf[cursor++] = clampLanes(poly.lanes) & 0x0f;
    for (let i = 0; i < count; i++) {
      const qx = clampCoord(poly.points[i][0]);
      const qy = clampCoord(poly.points[i][1]);
      buf[cursor++] = qx & 0xff;
      buf[cursor++] = (qx >> 8) & 0xff;
      buf[cursor++] = qy & 0xff;
      buf[cursor++] = (qy >> 8) & 0xff;
    }
  }
  return cursor;
}

/**
 * Encodes polylines into `.akt` v1 binary format.
 * Accepts either `(tier0, tier1, tier2)` or a single mixed `AktPolyline[]` array.
 */
export function encodeAktTile(
  tier0OrAll: AktPolyline[],
  tier1?: AktPolyline[],
  tier2?: AktPolyline[],
  land?: AktLandFeature[]
): Uint8Array {
  let raw0: AktPolyline[];
  let raw1: AktPolyline[];
  let raw2: AktPolyline[];

  if (tier1 === undefined && tier2 === undefined) {
    raw0 = [];
    raw1 = [];
    raw2 = [];
    for (const p of tier0OrAll) {
      if (p.tier === 0) raw0.push(p);
      else if (p.tier === 1) raw1.push(p);
      else raw2.push(p);
    }
  } else {
    raw0 = tier0OrAll;
    raw1 = tier1 ?? [];
    raw2 = tier2 ?? [];
  }

  const t0 = normalizeTierList(raw0, 0);
  const t1 = normalizeTierList(raw1, 1);
  const t2 = normalizeTierList(raw2, 2);
  const validLand = (land ?? []).filter((f) => f.points.length >= 2 && f.points.length <= AKT_MAX_POLYLINE_POINTS);
  const hasLand = validLand.length > 0;

  let bodyBytes = 0;
  let hasOneway = false;
  for (const p of t0) {
    bodyBytes += 2 + p.points.length * 4;
    if (p.oneway === true) hasOneway = true;
  }
  for (const p of t1) {
    bodyBytes += 2 + p.points.length * 4;
    if (p.oneway === true) hasOneway = true;
  }
  for (const p of t2) {
    bodyBytes += 2 + p.points.length * 4;
    if (p.oneway === true) hasOneway = true;
  }

  let landBytes = 0;
  if (hasLand) {
    landBytes = 2;
    for (const f of validLand) {
      landBytes += 1 + f.points.length * 4;
    }
  }

  const totalPolylines = t0.length + t1.length + t2.length;
  const onewayMaskBytes = hasOneway ? Math.ceil(totalPolylines / 8) : 0;

  const out = new Uint8Array(AKT_HEADER_BYTES + bodyBytes + landBytes + onewayMaskBytes);
  let cursor = AKT_HEADER_BYTES;
  cursor = writePolylines(out, cursor, t0);
  cursor = writePolylines(out, cursor, t1);
  cursor = writePolylines(out, cursor, t2);

  if (hasLand) {
    out[cursor++] = validLand.length & 0xff;
    out[cursor++] = (validLand.length >> 8) & 0xff;
    for (const f of validLand) {
      const count = f.points.length;
      out[cursor++] = (count & 0x3f) | ((f.kind & 0x03) << 6);
      for (let i = 0; i < count; i++) {
        const qx = clampCoord(f.points[i][0]);
        const qy = clampCoord(f.points[i][1]);
        out[cursor++] = qx & 0xff;
        out[cursor++] = (qx >> 8) & 0xff;
        out[cursor++] = qy & 0xff;
        out[cursor++] = (qy >> 8) & 0xff;
      }
    }
  }

  if (hasOneway) {
    let idx = 0;
    for (const list of [t0, t1, t2]) {
      for (const p of list) {
        if (p.oneway === true) {
          out[cursor + (idx >> 3)] |= 1 << (idx & 7);
        }
        idx++;
      }
    }
  }

  const crc = crc16Ccitt(out, AKT_HEADER_BYTES, bodyBytes + landBytes + onewayMaskBytes);

  out[0] = AKT_MAGIC_0;
  out[1] = AKT_MAGIC_1;
  out[2] = AKT_VERSION;
  out[3] =
    AKT_FLAG_HAS_ELEVATION |
    AKT_FLAG_HAS_LANES |
    AKT_FLAG_COORD_U16 |
    (hasOneway ? AKT_FLAG_HAS_ONEWAY : 0) |
    (hasLand ? AKT_FLAG_HAS_LAND : 0);
  out[4] = t0.length & 0xff;
  out[5] = (t0.length >> 8) & 0xff;
  out[6] = t1.length & 0xff;
  out[7] = (t1.length >> 8) & 0xff;
  out[8] = t2.length & 0xff;
  out[9] = (t2.length >> 8) & 0xff;
  out[10] = crc & 0xff;
  out[11] = (crc >> 8) & 0xff;

  return out;
}

export function decodeAktTile(
  tx: number,
  ty: number,
  bytes: Uint8Array
): DecodedAktTile | null {
  if (bytes.length < AKT_HEADER_BYTES) return null;
  if (bytes[0] !== AKT_MAGIC_0 || bytes[1] !== AKT_MAGIC_1) return null;
  const version = bytes[2];
  if (version !== AKT_VERSION) return null;

  const flags = bytes[3];
  const hasElev = (flags & AKT_FLAG_HAS_ELEVATION) !== 0;
  const hasOneway = (flags & AKT_FLAG_HAS_ONEWAY) !== 0;
  const hasLanes = (flags & AKT_FLAG_HAS_LANES) !== 0;
  const coordU16 = (flags & AKT_FLAG_COORD_U16) !== 0;
  const hasLand = (flags & AKT_FLAG_HAS_LAND) !== 0;
  const tier0Count = bytes[4] | (bytes[5] << 8);
  const tier1Count = bytes[6] | (bytes[7] << 8);
  const tier2Count = bytes[8] | (bytes[9] << 8);
  const expectedCrc = bytes[10] | (bytes[11] << 8);

  const actualCrc = crc16Ccitt(bytes, AKT_HEADER_BYTES, bytes.length - AKT_HEADER_BYTES);
  if (actualCrc !== expectedCrc) return null;

  const maxPts = hasElev ? AKT_MAX_POLYLINE_POINTS : 64;
  const ptBytes = coordU16 ? 4 : 2;
  let cursor = AKT_HEADER_BYTES;
  const readTier = (count: number, tier: AktRoadTier): AktPolyline[] | null => {
    const list: AktPolyline[] = [];
    for (let i = 0; i < count; i++) {
      if (cursor >= bytes.length) return null;
      const rawByte = bytes[cursor++];
      const pointCount = hasElev ? rawByte & 0x3f : rawByte;
      const elev: RoadElevation = hasElev
        ? aktWireToElev((rawByte >> 6) & 0x03)
        : ROAD_ELEV_GROUND;
      let lanes = 0;
      if (hasLanes) {
        if (cursor >= bytes.length) return null;
        lanes = bytes[cursor++] & 0x0f;
      }
      if (pointCount < 2 || pointCount > maxPts) return null;
      if (cursor + pointCount * ptBytes > bytes.length) return null;
      const points: Array<[number, number]> = new Array(pointCount);
      for (let p = 0; p < pointCount; p++) {
        let qx: number;
        let qy: number;
        if (coordU16) {
          qx = bytes[cursor] | (bytes[cursor + 1] << 8);
          qy = bytes[cursor + 2] | (bytes[cursor + 3] << 8);
          cursor += 4;
        } else {
          qx = bytes[cursor] * 257;
          qy = bytes[cursor + 1] * 257;
          cursor += 2;
        }
        points[p] = [qx, qy];
      }
      const poly: AktPolyline = { tier, points, elev };
      if (lanes > 0) poly.lanes = lanes;
      list.push(poly);
    }
    return list;
  };

  const tier0 = readTier(tier0Count, 0);
  if (!tier0) return null;
  const tier1 = readTier(tier1Count, 1);
  if (!tier1) return null;
  const tier2 = readTier(tier2Count, 2);
  if (!tier2) return null;

  let land: AktLandFeature[] | undefined;
  if (hasLand) {
    if (cursor + 2 > bytes.length) return null;
    const landCount = bytes[cursor] | (bytes[cursor + 1] << 8);
    cursor += 2;
    land = [];
    for (let i = 0; i < landCount; i++) {
      if (cursor >= bytes.length) return null;
      const meta = bytes[cursor++];
      const pointCount = meta & 0x3f;
      const kind = ((meta >> 6) & 0x03) as AktLandKind;
      if (pointCount < 2 || pointCount > AKT_MAX_POLYLINE_POINTS) return null;
      if (cursor + pointCount * 4 > bytes.length) return null;
      const points: Array<[number, number]> = new Array(pointCount);
      for (let p = 0; p < pointCount; p++) {
        const qx = bytes[cursor] | (bytes[cursor + 1] << 8);
        const qy = bytes[cursor + 2] | (bytes[cursor + 3] << 8);
        cursor += 4;
        points[p] = [qx, qy];
      }
      land.push({ kind, points });
    }
  }

  if (hasOneway) {
    const totalPolylines = tier0.length + tier1.length + tier2.length;
    const maskBytes = Math.ceil(totalPolylines / 8);
    if (cursor + maskBytes <= bytes.length) {
      let idx = 0;
      for (const list of [tier0, tier1, tier2]) {
        for (const poly of list) {
          if ((bytes[cursor + (idx >> 3)] & (1 << (idx & 7))) !== 0) {
            poly.oneway = true;
          }
          idx++;
        }
      }
      cursor += maskBytes;
    }
  }

  if (cursor !== bytes.length) return null;

  return land ? { tx, ty, version, tier0, tier1, tier2, land } : { tx, ty, version, tier0, tier1, tier2 };
}

interface ClippedSegment {
  qx0: number;
  qy0: number;
  qx1: number;
  qy1: number;
  elev?: RoadElevation;
  oneway?: boolean;
}

/**
 * Liang-Barsky line-box clipping in (lng, lat) coordinates.
 */
function clipSegmentToBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;

  const tests: Array<[number, number]> = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dy, y0 - minY],
    [dy, maxY - y0],
  ];

  for (let i = 0; i < 4; i++) {
    const p = tests[i][0];
    const q = tests[i][1];
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  if (t0 > t1) return null;
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

function quantizeInTile(
  lat: number,
  lng: number,
  minLat: number,
  minLng: number
): [number, number] {
  const qx = clampCoord(Math.round((lng - minLng) * AKT_GRID_STEPS_PER_DEG * AKT_COORD_MAX));
  const qy = clampCoord(Math.round((lat - minLat) * AKT_GRID_STEPS_PER_DEG * AKT_COORD_MAX));
  return [qx, qy];
}

/**
 * Collects all `(tx, ty)` grid cells intersected by segment `(x0, y0) -> (x1, y1)`.
 */
function findCrossedTiles(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minTx: number,
  maxTx: number,
  minTy: number,
  maxTy: number
): TileCoord[] {
  const spanCount = (maxTx - minTx + 1) * (maxTy - minTy + 1);
  if (spanCount <= 256) {
    const cells: TileCoord[] = [];
    for (let tx = minTx; tx <= maxTx; tx++) {
      for (let ty = minTy; ty <= maxTy; ty++) {
        cells.push({ tx, ty });
      }
    }
    return cells;
  }

  const ts: number[] = [0, 1];
  const dx = x1 - x0;
  const dy = y1 - y0;
  if (dx !== 0) {
    for (let tx = minTx + 1; tx <= maxTx; tx++) {
      const t = (tx / AKT_GRID_STEPS_PER_DEG - x0) / dx;
      if (t > 0 && t < 1) ts.push(t);
    }
  }
  if (dy !== 0) {
    for (let ty = minTy + 1; ty <= maxTy; ty++) {
      const t = (ty / AKT_GRID_STEPS_PER_DEG - y0) / dy;
      if (t > 0 && t < 1) ts.push(t);
    }
  }
  ts.sort((a, b) => a - b);

  const seen = new Set<string>();
  const cells: TileCoord[] = [];
  for (let i = 0; i < ts.length - 1; i++) {
    if (ts[i + 1] - ts[i] < 1e-12) continue;
    const tMid = (ts[i] + ts[i + 1]) * 0.5;
    const lng = x0 + dx * tMid;
    const lat = y0 + dy * tMid;
    const base = latLngToTile(lat, lng);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const tx = base.tx + ox;
        const ty = base.ty + oy;
        if (tx < minTx || tx > maxTx || ty < minTy || ty > maxTy) continue;
        const k = tileKey(tx, ty);
        if (!seen.has(k)) {
          seen.add(k);
          cells.push({ tx, ty });
        }
      }
    }
  }
  return cells;
}

function pointToSegmentDist(
  p: [number, number],
  a: [number, number],
  b: [number, number]
): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(p[0] - a[0], p[1] - a[1]);
  }
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyDouglasPeucker(
  points: Array<[number, number]>,
  epsilon: number
): Array<[number, number]> {
  if (points.length <= 2) return points;

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;

    let maxDist = -1;
    let maxIdx = -1;
    const a = points[start];
    const b = points[end];
    for (let i = start + 1; i < end; i++) {
      const d = pointToSegmentDist(points[i], a, b);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }

    if (maxDist > epsilon && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

function chainSegmentsForElev(
  segments: ClippedSegment[],
  tier: AktRoadTier,
  elev: RoadElevation
): AktPolyline[] {
  if (segments.length === 0) return [];

  // Deduplicate identical undirected quantized segments within the same tier and elevation.
  const uniqueSegs: ClippedSegment[] = [];
  const segSeen = new Set<string>();
  for (const s of segments) {
    const k0 = packVertexKey(s.qx0, s.qy0);
    const k1 = packVertexKey(s.qx1, s.qy1);
    if (k0 === k1) continue;
    const lo = Math.min(k0, k1);
    const hi = Math.max(k0, k1);
    const sk = `${lo}:${hi}`;
    if (!segSeen.has(sk)) {
      segSeen.add(sk);
      uniqueSegs.push(s);
    }
  }

  if (uniqueSegs.length === 0) return [];

  const adj = new Map<number, number[]>();
  const addAdj = (vk: number, segIdx: number) => {
    let list = adj.get(vk);
    if (!list) {
      list = [];
      adj.set(vk, list);
    }
    list.push(segIdx);
  };

  for (let i = 0; i < uniqueSegs.length; i++) {
    const s = uniqueSegs[i];
    addAdj(packVertexKey(s.qx0, s.qy0), i);
    addAdj(packVertexKey(s.qx1, s.qy1), i);
  }

  const used = new Uint8Array(uniqueSegs.length);
  const polylines: AktPolyline[] = [];

  const otherVertex = (segIdx: number, vk: number): number => {
    const s = uniqueSegs[segIdx];
    const v0 = packVertexKey(s.qx0, s.qy0);
    const v1 = packVertexKey(s.qx1, s.qy1);
    return v0 === vk ? v1 : v0;
  };

  const traceChain = (startVk: number, firstSegIdx: number) => {
    used[firstSegIdx] = 1;
    const pts: Array<[number, number]> = [unpackVertexKey(startVk)];
    let currVk = otherVertex(firstSegIdx, startVk);
    pts.push(unpackVertexKey(currVk));

    while (true) {
      const neighbors = adj.get(currVk);
      if (!neighbors || neighbors.length !== 2) break;
      const nextSeg = !used[neighbors[0]]
        ? neighbors[0]
        : !used[neighbors[1]]
          ? neighbors[1]
          : -1;
      if (nextSeg === -1) break;
      used[nextSeg] = 1;
      currVk = otherVertex(nextSeg, currVk);
      pts.push(unpackVertexKey(currVk));
    }

    const simplified = simplifyDouglasPeucker(pts, SIMPLIFY_EPSILON_Q);
    if (simplified.length >= 2) {
      polylines.push({ tier, points: simplified, elev });
    }
  };

  // Pass 1: trace from non-degree-2 vertices (endpoints and junctions).
  for (const [vk, list] of adj) {
    if (list.length === 2) continue;
    for (const segIdx of list) {
      if (!used[segIdx]) {
        traceChain(vk, segIdx);
      }
    }
  }

  // Pass 2: trace closed degree-2 loops.
  for (let i = 0; i < uniqueSegs.length; i++) {
    if (!used[i]) {
      const s = uniqueSegs[i];
      traceChain(packVertexKey(s.qx0, s.qy0), i);
    }
  }

  return polylines;
}

function chainDirectedSegmentsForElev(
  segments: ClippedSegment[],
  tier: AktRoadTier,
  elev: RoadElevation
): AktPolyline[] {
  if (segments.length === 0) return [];

  const uniqueSegs: ClippedSegment[] = [];
  const segSeen = new Set<string>();
  for (const s of segments) {
    const k0 = packVertexKey(s.qx0, s.qy0);
    const k1 = packVertexKey(s.qx1, s.qy1);
    if (k0 === k1) continue;
    const sk = `${k0}>${k1}`;
    if (!segSeen.has(sk)) {
      segSeen.add(sk);
      uniqueSegs.push(s);
    }
  }
  if (uniqueSegs.length === 0) return [];

  const outAdj = new Map<number, number[]>();
  const inDeg = new Map<number, number>();
  for (let i = 0; i < uniqueSegs.length; i++) {
    const s = uniqueSegs[i];
    const v0 = packVertexKey(s.qx0, s.qy0);
    const v1 = packVertexKey(s.qx1, s.qy1);
    let list = outAdj.get(v0);
    if (!list) {
      list = [];
      outAdj.set(v0, list);
    }
    list.push(i);
    inDeg.set(v1, (inDeg.get(v1) ?? 0) + 1);
  }

  const used = new Uint8Array(uniqueSegs.length);
  const polylines: AktPolyline[] = [];

  const trace = (firstSegIdx: number) => {
    const first = uniqueSegs[firstSegIdx];
    used[firstSegIdx] = 1;
    const pts: Array<[number, number]> = [
      [first.qx0, first.qy0],
      [first.qx1, first.qy1],
    ];
    let currVk = packVertexKey(first.qx1, first.qy1);

    while (true) {
      const outs = outAdj.get(currVk);
      if (!outs || outs.length !== 1 || (inDeg.get(currVk) ?? 0) !== 1) break;
      const nextSeg = outs[0];
      if (used[nextSeg]) break;
      used[nextSeg] = 1;
      const ns = uniqueSegs[nextSeg];
      currVk = packVertexKey(ns.qx1, ns.qy1);
      pts.push([ns.qx1, ns.qy1]);
    }

    const simplified = simplifyDouglasPeucker(pts, SIMPLIFY_EPSILON_Q);
    if (simplified.length >= 2) {
      polylines.push({ tier, points: simplified, elev, oneway: true });
    }
  };

  for (let i = 0; i < uniqueSegs.length; i++) {
    if (used[i]) continue;
    const v0 = packVertexKey(uniqueSegs[i].qx0, uniqueSegs[i].qy0);
    const outs = outAdj.get(v0)?.length ?? 0;
    if (outs !== 1 || (inDeg.get(v0) ?? 0) !== 1) {
      trace(i);
    }
  }
  for (let i = 0; i < uniqueSegs.length; i++) {
    if (!used[i]) trace(i);
  }

  return polylines;
}

function chainSegments(
  segments: ClippedSegment[],
  tier: AktRoadTier
): AktPolyline[] {
  if (segments.length === 0) return [];

  const bidiByElev: [ClippedSegment[], ClippedSegment[], ClippedSegment[], ClippedSegment[]] = [
    [],
    [],
    [],
    [],
  ];
  const onewayByElev: [ClippedSegment[], ClippedSegment[], ClippedSegment[], ClippedSegment[]] = [
    [],
    [],
    [],
    [],
  ];
  for (const s of segments) {
    const elev = s.elev ?? ROAD_ELEV_GROUND;
    if (s.oneway) {
      onewayByElev[elev].push(s);
    } else {
      bidiByElev[elev].push(s);
    }
  }

  const polylines: AktPolyline[] = [];
  for (let e = 0; e < 4; e++) {
    if (bidiByElev[e].length > 0) {
      polylines.push(...chainSegmentsForElev(bidiByElev[e], tier, e as RoadElevation));
    }
    if (onewayByElev[e].length > 0) {
      polylines.push(...chainDirectedSegmentsForElev(onewayByElev[e], tier, e as RoadElevation));
    }
  }
  return polylines;
}

function polylineByteSize(poly: AktPolyline): number {
  return 2 + poly.points.length * 4;
}

function onewayBitmaskBytes(
  t0: AktPolyline[],
  t1: AktPolyline[],
  t2: AktPolyline[]
): number {
  const hasOneway =
    t0.some((p) => p.oneway === true) ||
    t1.some((p) => p.oneway === true) ||
    t2.some((p) => p.oneway === true);
  return hasOneway ? Math.ceil((t0.length + t1.length + t2.length) / 8) : 0;
}

function trimPolylinesToBudget(
  tier0: AktPolyline[],
  tier1: AktPolyline[],
  tier2: AktPolyline[],
  maxTileBytes: number
): { tier0: AktPolyline[]; tier1: AktPolyline[]; tier2: AktPolyline[] } {
  const t0 = normalizeTierList(tier0, 0);
  const t1 = normalizeTierList(tier1, 1);
  const t2 = normalizeTierList(tier2, 2);

  let bodyBytes = AKT_HEADER_BYTES;
  for (const p of t0) bodyBytes += polylineByteSize(p);
  for (const p of t1) bodyBytes += polylineByteSize(p);
  for (const p of t2) bodyBytes += polylineByteSize(p);

  if (bodyBytes + onewayBitmaskBytes(t0, t1, t2) <= maxTileBytes) {
    return { tier0: t0, tier1: t1, tier2: t2 };
  }

  let totalBytes = bodyBytes + onewayBitmaskBytes(t0, t1, t2);

  const trimTier = (list: AktPolyline[]) => {
    if (totalBytes <= maxTileBytes || list.length === 0) return list;
    // Drop shortest minor/medium polylines first to preserve longer roads.
    const indexed = list.map((poly, idx) => ({ poly, idx, len: poly.points.length }));
    indexed.sort((a, b) => a.len - b.len);
    const dropped = new Uint8Array(list.length);
    for (const item of indexed) {
      if (totalBytes <= maxTileBytes) break;
      dropped[item.idx] = 1;
      totalBytes -= polylineByteSize(item.poly);
    }
    return list.filter((_, idx) => !dropped[idx]);
  };

  const kept2 = trimTier(t2);
  const kept1 = trimTier(t1);
  return { tier0: t0, tier1: kept1, tier2: kept2 };
}

function countSegments(polylines: AktPolyline[]): number {
  let count = 0;
  for (const p of polylines) {
    if (p.points.length >= 2) count += p.points.length - 1;
  }
  return count;
}

function isTileNearGraphBounds(
  tx: number,
  ty: number,
  bounds: [number, number, number, number]
): boolean {
  const [minLat, minLng, maxLat, maxLng] = bounds;
  if (
    !Number.isFinite(minLat) ||
    !Number.isFinite(minLng) ||
    !Number.isFinite(maxLat) ||
    !Number.isFinite(maxLng) ||
    maxLat <= minLat ||
    maxLng <= minLng
  ) {
    return true;
  }
  const minTile = latLngToTile(minLat, minLng);
  const maxTile = latLngToTile(maxLat, maxLng);
  const margin = 2;
  return (
    tx >= minTile.tx - margin &&
    tx <= maxTile.tx + margin &&
    ty >= minTile.ty - margin &&
    ty <= maxTile.ty + margin
  );
}

/**
 * Extracts minimal water, park, and rail features from raw Overpass JSON.
 */
export function extractLandFeaturesFromOverpassJson(overpassJson: unknown): LandFeature[] {
  if (!overpassJson || typeof overpassJson !== 'object') return [];
  const elements = (overpassJson as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return [];

  const nodes = new Map<number, LatLng>();
  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    const e = el as { type?: string; id?: number; lat?: number; lon?: number };
    if (e.type === 'node' && typeof e.id === 'number' && typeof e.lat === 'number' && typeof e.lon === 'number') {
      nodes.set(e.id, { lat: e.lat, lng: e.lon });
    }
  }

  const features: LandFeature[] = [];
  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    const e = el as { type?: string; nodes?: number[]; tags?: Record<string, string> };
    if (e.type !== 'way' || !Array.isArray(e.nodes) || e.nodes.length < 2 || !e.tags) continue;

    let kind: AktLandKind | null = null;
    const t = e.tags;
    if (
      t.natural === 'water' ||
      t.natural === 'bay' ||
      t.waterway === 'riverbank' ||
      t.waterway === 'river' ||
      t.waterway === 'canal'
    ) {
      kind = AKT_LAND_KIND_WATER;
    } else if (
      t.leisure === 'park' ||
      t.leisure === 'garden' ||
      t.leisure === 'pitch' ||
      t.leisure === 'recreation_ground' ||
      t.landuse === 'forest' ||
      t.landuse === 'grass' ||
      t.landuse === 'park'
    ) {
      kind = AKT_LAND_KIND_PARK;
    } else if (t.railway === 'rail' || t.railway === 'subway' || t.railway === 'light_rail') {
      kind = AKT_LAND_KIND_RAIL;
    }
    if (kind === null) continue;

    const pts: LatLng[] = [];
    for (const nid of e.nodes) {
      const pt = nodes.get(nid);
      if (pt) pts.push(pt);
    }
    if (pts.length >= 2) {
      features.push({ kind, points: pts });
    }
  }
  return features;
}

function clipPolygonToBox(
  poly: Array<[number, number]>,
  minLng: number,
  maxLng: number,
  minLat: number,
  maxLat: number
): Array<[number, number]> {
  const clipEdge = (
    input: Array<[number, number]>,
    inside: (p: [number, number]) => boolean,
    intersect: (a: [number, number], b: [number, number]) => [number, number]
  ): Array<[number, number]> => {
    if (input.length === 0) return [];
    const output: Array<[number, number]> = [];
    let prev = input[input.length - 1];
    let prevIn = inside(prev);
    for (const curr of input) {
      const currIn = inside(curr);
      if (currIn) {
        if (!prevIn) output.push(intersect(prev, curr));
        output.push(curr);
      } else if (prevIn) {
        output.push(intersect(prev, curr));
      }
      prev = curr;
      prevIn = currIn;
    }
    return output;
  };

  let out = poly;
  out = clipEdge(out, (p) => p[0] >= minLng, (a, b) => {
    const t = (minLng - a[0]) / ((b[0] - a[0]) || 1e-12);
    return [minLng, a[1] + t * (b[1] - a[1])];
  });
  out = clipEdge(out, (p) => p[0] <= maxLng, (a, b) => {
    const t = (maxLng - a[0]) / ((b[0] - a[0]) || 1e-12);
    return [maxLng, a[1] + t * (b[1] - a[1])];
  });
  out = clipEdge(out, (p) => p[1] >= minLat, (a, b) => {
    const t = (minLat - a[1]) / ((b[1] - a[1]) || 1e-12);
    return [a[0] + t * (b[0] - a[0]), minLat];
  });
  out = clipEdge(out, (p) => p[1] <= maxLat, (a, b) => {
    const t = (maxLat - a[1]) / ((b[1] - a[1]) || 1e-12);
    return [a[0] + t * (b[0] - a[0]), maxLat];
  });
  return out;
}

function bakeLandForTile(
  tx: number,
  ty: number,
  landFeatures: LandFeature[]
): AktLandFeature[] {
  const b = tileBounds(tx, ty);
  const out: AktLandFeature[] = [];
  for (const feat of landFeatures) {
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const p of feat.points) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lng < minLng) minLng = p.lng;
      if (p.lng > maxLng) maxLng = p.lng;
    }
    if (maxLat < b.minLat || minLat > b.maxLat || maxLng < b.minLng || minLng > b.maxLng) continue;

    if (feat.kind === AKT_LAND_KIND_RAIL || feat.points.length < 3 ||
        Math.abs(feat.points[0].lat - feat.points[feat.points.length - 1].lat) > 1e-6 ||
        Math.abs(feat.points[0].lng - feat.points[feat.points.length - 1].lng) > 1e-6) {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < feat.points.length - 1; i++) {
        const a = feat.points[i];
        const c = feat.points[i + 1];
        const clipped = clipSegmentToBox(a.lng, a.lat, c.lng, c.lat, b.minLng, b.maxLng, b.minLat, b.maxLat);
        if (!clipped) continue;
        const p0 = quantizeInTile(clipped[1], clipped[0], b.minLat, b.minLng);
        const p1 = quantizeInTile(clipped[3], clipped[2], b.minLat, b.minLng);
        if (pts.length === 0) pts.push(p0);
        else {
          const prev = pts[pts.length - 1];
          if (prev[0] !== p0[0] || prev[1] !== p0[1]) {
            const simp = simplifyDouglasPeucker(pts, LAND_SIMPLIFY_EPSILON_Q).slice(0, AKT_MAX_POLYLINE_POINTS);
            if (simp.length >= 2) out.push({ kind: feat.kind, points: simp });
            pts.length = 0;
            pts.push(p0);
          }
        }
        pts.push(p1);
      }
      if (pts.length >= 2) {
        const simp = simplifyDouglasPeucker(pts, LAND_SIMPLIFY_EPSILON_Q).slice(0, AKT_MAX_POLYLINE_POINTS);
        if (simp.length >= 2) out.push({ kind: feat.kind, points: simp });
      }
    } else {
      const ring = feat.points.slice(0, -1).map((p): [number, number] => [p.lng, p.lat]);
      const clipped = clipPolygonToBox(ring, b.minLng, b.maxLng, b.minLat, b.maxLat);
      if (clipped.length < 3) continue;
      const qPts = clipped.map((p) => quantizeInTile(p[1], p[0], b.minLat, b.minLng));
      const simp = simplifyDouglasPeucker(qPts, LAND_SIMPLIFY_EPSILON_Q).slice(0, AKT_MAX_POLYLINE_POINTS);
      if (simp.length >= 3) out.push({ kind: feat.kind, points: simp });
    }
  }
  return out;
}

export function bakeTilesFromRoadGraph(
  graph: OfflineRoadGraph,
  targetTiles?: TileCoord[],
  options?: { maxTileBytes?: number; landFeatures?: LandFeature[] }
): Map<string, BakedAktTile> {
  const maxTileBytes = options?.maxTileBytes ?? AKT_DEFAULT_MAX_TILE_BYTES;
  const result = new Map<string, BakedAktTile>();

  let targetSet: Set<string> | null = null;
  if (targetTiles) {
    targetSet = new Set<string>();
    for (const t of targetTiles) {
      targetSet.add(tileKey(t.tx, t.ty));
    }
    if (targetSet.size === 0) return result;
  }

  // Step 1: Deduplicate bidirectional edges per elevation, keeping highest priority (lowest tier number).
  const dedupEdges = new Map<
    string,
    { from: number; to: number; tier: AktRoadTier; elev: RoadElevation; oneway: boolean }
  >();
  const nodeCount = Math.floor(graph.nodes.length / 2);

  for (const edge of graph.edges) {
    const from = edge[0];
    const to = edge[1];
    const speedKmh = edge[3];
    const isOneway = edge[5] === 1;
    const elev: RoadElevation = edge[6] ?? ROAD_ELEV_GROUND;
    if (from === to || from < 0 || to < 0 || from >= nodeCount || to >= nodeCount) {
      continue;
    }
    const a = from < to ? from : to;
    const b = from < to ? to : from;
    const ek = `${a}:${b}:${elev}`;
    const tier = speedKmhToTier(speedKmh);
    const existing = dedupEdges.get(ek);
    if (!existing) {
      dedupEdges.set(ek, { from, to, tier, elev, oneway: isOneway });
    } else {
      if (tier < existing.tier) existing.tier = tier;
      if (!isOneway) {
        existing.oneway = false;
      } else if (existing.oneway && (existing.from !== from || existing.to !== to)) {
        existing.oneway = false;
      }
    }
  }

  // Step 2: Clip each edge against every 0.005° tile it crosses.
  const tileBuckets = new Map<
    string,
    { tx: number; ty: number; tiers: [ClippedSegment[], ClippedSegment[], ClippedSegment[]] }
  >();

  const getBucket = (tx: number, ty: number) => {
    const k = tileKey(tx, ty);
    let bucket = tileBuckets.get(k);
    if (!bucket) {
      bucket = { tx, ty, tiers: [[], [], []] };
      tileBuckets.set(k, bucket);
    }
    return bucket;
  };

  for (const { from, to, tier, elev, oneway } of dedupEdges.values()) {
    const lat0 = graph.nodes[from * 2];
    const lng0 = graph.nodes[from * 2 + 1];
    const lat1 = graph.nodes[to * 2];
    const lng1 = graph.nodes[to * 2 + 1];
    if (
      !Number.isFinite(lat0) ||
      !Number.isFinite(lng0) ||
      !Number.isFinite(lat1) ||
      !Number.isFinite(lng1)
    ) {
      continue;
    }

    const tA = latLngToTile(lat0, lng0);
    const tB = latLngToTile(lat1, lng1);
    const minTx = Math.min(tA.tx, tB.tx);
    const maxTx = Math.max(tA.tx, tB.tx);
    const minTy = Math.min(tA.ty, tB.ty);
    const maxTy = Math.max(tA.ty, tB.ty);

    let candidates: TileCoord[];
    const bboxCount = (maxTx - minTx + 1) * (maxTy - minTy + 1);
    if (targetTiles && targetTiles.length < bboxCount) {
      candidates = targetTiles.filter(
        (t) => t.tx >= minTx && t.tx <= maxTx && t.ty >= minTy && t.ty <= maxTy
      );
    } else {
      candidates = findCrossedTiles(lng0, lat0, lng1, lat1, minTx, maxTx, minTy, maxTy);
    }

    for (const { tx, ty } of candidates) {
      const k = tileKey(tx, ty);
      if (targetSet && !targetSet.has(k)) continue;

      const bounds = tileBounds(tx, ty);
      const clipped = clipSegmentToBox(
        lng0,
        lat0,
        lng1,
        lat1,
        bounds.minLng,
        bounds.maxLng,
        bounds.minLat,
        bounds.maxLat
      );
      if (!clipped) continue;

      const [qx0, qy0] = quantizeInTile(clipped[1], clipped[0], bounds.minLat, bounds.minLng);
      const [qx1, qy1] = quantizeInTile(clipped[3], clipped[2], bounds.minLat, bounds.minLng);
      if (qx0 === qx1 && qy0 === qy1) continue;

      getBucket(tx, ty).tiers[tier].push({ qx0, qy0, qx1, qy1, elev, oneway });
    }
  }

  // Step 3: Chain, simplify, budget-trim, and encode each tile.
  for (const [k, bucket] of tileBuckets) {
    const raw0 = chainSegments(bucket.tiers[0], 0);
    const raw1 = chainSegments(bucket.tiers[1], 1);
    const raw2 = chainSegments(bucket.tiers[2], 2);

    const trimmed = trimPolylinesToBudget(raw0, raw1, raw2, maxTileBytes);
    const segmentCount =
      countSegments(trimmed.tier0) +
      countSegments(trimmed.tier1) +
      countSegments(trimmed.tier2);
    let landForTile = options?.landFeatures?.length
      ? bakeLandForTile(bucket.tx, bucket.ty, options.landFeatures)
      : [];
    if (landForTile.length > 0) {
      let estBytes =
        AKT_HEADER_BYTES +
        trimmed.tier0.reduce((s, p) => s + polylineByteSize(p), 0) +
        trimmed.tier1.reduce((s, p) => s + polylineByteSize(p), 0) +
        trimmed.tier2.reduce((s, p) => s + polylineByteSize(p), 0) +
        onewayBitmaskBytes(trimmed.tier0, trimmed.tier1, trimmed.tier2) +
        2;
      const kept: AktLandFeature[] = [];
      for (const f of landForTile) {
        const cost = 1 + f.points.length * 4;
        if (estBytes + cost > maxTileBytes) break;
        estBytes += cost;
        kept.push(f);
      }
      landForTile = kept;
    }
    const bytes = encodeAktTile(trimmed.tier0, trimmed.tier1, trimmed.tier2, landForTile);

    result.set(k, {
      tx: bucket.tx,
      ty: bucket.ty,
      key: k,
      bytes,
      segmentCount,
    });
  }

  // Step 4: Emit 12-byte empty tiles for requested targetTiles within/near bounds that had 0 segments.
  if (targetTiles) {
    const emptyBytes = encodeAktTile([], [], []);
    for (const { tx, ty } of targetTiles) {
      const k = tileKey(tx, ty);
      if (result.has(k)) continue;
      if (!isTileNearGraphBounds(tx, ty, graph.bounds)) continue;
      result.set(k, {
        tx,
        ty,
        key: k,
        bytes: new Uint8Array(emptyBytes),
        segmentCount: 0,
      });
    }
  }

  return result;
}

function buildRingOffsets(radiusCells: number): Array<[number, number]> {
  const r = Math.max(0, Math.floor(radiusCells));
  const offsets: Array<[number, number]> = [];
  for (let dx = -r; dx <= r; dx++) {
    for (let dy = -r; dy <= r; dy++) {
      offsets.push([dx, dy]);
    }
  }
  offsets.sort((a, b) => {
    const ringA = Math.max(Math.abs(a[0]), Math.abs(a[1]));
    const ringB = Math.max(Math.abs(b[0]), Math.abs(b[1]));
    if (ringA !== ringB) return ringA - ringB;
    const distA = a[0] * a[0] + a[1] * a[1];
    const distB = b[0] * b[0] + b[1] * b[1];
    if (distA !== distB) return distA - distB;
    if (a[1] !== b[1]) return a[1] - b[1];
    return a[0] - b[0];
  });
  return offsets;
}

export function selectStandbyTiles(center: LatLng, radiusCells = 1): TileCoord[] {
  const origin = latLngToTile(center.lat, center.lng);
  const offsets = buildRingOffsets(radiusCells);
  return offsets.map(([dx, dy]) => ({ tx: origin.tx + dx, ty: origin.ty + dy }));
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a =
    Math.sin(dLat * 0.5) * Math.sin(dLat * 0.5) +
    Math.cos(lat1 * toRad) *
      Math.cos(lat2 * toRad) *
      Math.sin(dLng * 0.5) *
      Math.sin(dLng * 0.5);
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function selectCorridorTiles(
  routePoints: LatLng[],
  bufferCells = 1,
  maxTiles = 600
): TileCoord[] {
  if (routePoints.length === 0 || maxTiles <= 0) return [];

  const offsets = buildRingOffsets(bufferCells);
  const seen = new Set<string>();
  const tiles: TileCoord[] = [];
  let lastCenterKey = '';

  const addNeighborhood = (lat: number, lng: number): boolean => {
    const center = latLngToTile(lat, lng);
    const ck = tileKey(center.tx, center.ty);
    if (ck === lastCenterKey) return false;
    lastCenterKey = ck;

    for (let i = 0; i < offsets.length; i++) {
      const tx = center.tx + offsets[i][0];
      const ty = center.ty + offsets[i][1];
      const k = tileKey(tx, ty);
      if (!seen.has(k)) {
        seen.add(k);
        tiles.push({ tx, ty });
        if (tiles.length >= maxTiles) return true;
      }
    }
    return false;
  };

  if (addNeighborhood(routePoints[0].lat, routePoints[0].lng)) {
    return tiles;
  }

  for (let i = 0; i < routePoints.length - 1; i++) {
    const p0 = routePoints[i];
    const p1 = routePoints[i + 1];
    const dist = haversineMeters(p0.lat, p0.lng, p1.lat, p1.lng);
    const steps = Math.max(1, Math.ceil(dist / CORRIDOR_STEP_METERS));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const lat = p0.lat + (p1.lat - p0.lat) * t;
      const lng = p0.lng + (p1.lng - p0.lng) * t;
      if (addNeighborhood(lat, lng)) {
        return tiles;
      }
    }
  }

  return tiles;
}
