import { crc16Ccitt } from './KilasTileBaker';
import { ROAD_ELEV_GROUND, type LatLng, type RoadElevation } from './types';

export const AKR_MAGIC_0 = 0x4b; // 'K'
export const AKR_MAGIC_1 = 0x52; // 'R'
export const AKR_VERSION = 0x01;
export const AKR_HEADER_BYTES = 16;
export const AKR_FLAG_APPROACH_LEADIN = 0x01;
export const AKR_FLAG_IS_BREADCRUMB = 0x02;
export const AKR_FLAG_HAS_ELEVATION = 0x04;
export const AKR_FLAG_HAS_WAYPOINTS = 0x08;
export const AKR_MAX_WAYPOINTS = 16;
export const AKR_DEFAULT_MAX_POINTS = 1500;
export const AKR_HARD_MAX_POINTS = 2048;

const EARTH_RADIUS_METERS = 6371000;
const METERS_PER_DEG = (Math.PI / 180) * EARTH_RADIUS_METERS;
const RETRY_SIMPLIFY_METERS = [6, 12, 25, 50] as const;
const MAX_I16_STEP = 32767;
const SAFE_SUBDIV_STEP = 32760;

export interface EncodeAkrOptions {
  maxPoints?: number;
  isApproachLeadIn?: boolean;
  isBreadcrumb?: boolean;
  simplifyMeters?: number;
  segmentElevations?: RoadElevation[];
  waypoints?: LatLng[];
}

export interface EncodedAkrRoute {
  bytes: Uint8Array;
  pointCount: number;
  flags: number;
}

export interface DecodedAkrRoute {
  points: LatLng[];
  flags: number;
  pointCount: number;
  segmentElevations?: RoadElevation[];
}

/**
 * CRC-16/CCITT-FALSE (init 0xFFFF, poly 0x1021) over `[start, end)`.
 */
export function akrCrc16(
  bytes: Uint8Array,
  start = 0,
  end = bytes.length
): number {
  const s = Math.max(0, start);
  const e = Math.min(bytes.length, end);
  return crc16Ccitt(bytes, s, Math.max(0, e - s));
}

function clampInt16Symmetric(value: number): number {
  if (value > MAX_I16_STEP) return MAX_I16_STEP;
  if (value < -MAX_I16_STEP) return -MAX_I16_STEP;
  return value | 0;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ox = px - ax;
    const oy = py - ay;
    return ox * ox + oy * oy;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ox = px - projX;
  const oy = py - projY;
  return ox * ox + oy * oy;
}

function rdpSimplifyMeters(points: LatLng[], epsilonMeters: number): LatLng[] {
  const n = points.length;
  if (n <= 2 || epsilonMeters <= 0) return points.slice();

  let minLat = points[0].lat;
  let maxLat = points[0].lat;
  for (let i = 1; i < n; i++) {
    const lat = points[i].lat;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const refLat = points[0].lat;
  const refLng = points[0].lng;
  const cosLat = Math.cos((((minLat + maxLat) * 0.5) * Math.PI) / 180);

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = (points[i].lng - refLng) * METERS_PER_DEG * cosLat;
    ys[i] = (points[i].lat - refLat) * METERS_PER_DEG;
  }

  const epsSq = epsilonMeters * epsilonMeters;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: number[] = [0, n - 1];
  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    if (end - start <= 1) continue;

    const ax = xs[start];
    const ay = ys[start];
    const bx = xs[end];
    const by = ys[end];

    let maxDistSq = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const dSq = pointToSegmentDistSq(xs[i], ys[i], ax, ay, bx, by);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }

    if (maxIdx !== -1 && maxDistSq > epsSq) {
      keep[maxIdx] = 1;
      stack.push(start, maxIdx, maxIdx, end);
    }
  }

  const out: LatLng[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

function strideSample(points: LatLng[], maxPoints: number): LatLng[] {
  if (points.length <= maxPoints) return points;
  if (maxPoints <= 2) return [points[0], points[points.length - 1]];

  const out: LatLng[] = new Array(maxPoints);
  out[0] = points[0];
  const last = points.length - 1;
  for (let i = 1; i < maxPoints - 1; i++) {
    out[i] = points[Math.round((i * last) / (maxPoints - 1))];
  }
  out[maxPoints - 1] = points[last];
  return out;
}

interface ElevationRun {
  points: LatLng[];
  elev: RoadElevation;
}

function splitElevationRuns(points: LatLng[], segElevs: RoadElevation[]): ElevationRun[] {
  const runs: ElevationRun[] = [];
  let start = 0;
  for (let i = 1; i < segElevs.length; i++) {
    if (segElevs[i] !== segElevs[i - 1]) {
      runs.push({ points: points.slice(start, i + 1), elev: segElevs[i - 1] });
      start = i;
    }
  }
  runs.push({ points: points.slice(start), elev: segElevs[segElevs.length - 1] });
  return runs;
}

function countRunPoints(runs: ElevationRun[]): number {
  let total = 1;
  for (let i = 0; i < runs.length; i++) {
    total += runs[i].points.length - 1;
  }
  return total;
}

function recombineElevationRuns(runs: ElevationRun[]): {
  points: LatLng[];
  elevs: RoadElevation[];
} {
  const points: LatLng[] = [];
  const elevs: RoadElevation[] = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    const startIdx = r === 0 ? 0 : 1;
    for (let i = startIdx; i < run.points.length; i++) {
      points.push(run.points[i]);
    }
    for (let i = 0; i < run.points.length - 1; i++) {
      elevs.push(run.elev);
    }
  }
  return { points, elevs };
}

function strideSampleRuns(runs: ElevationRun[], maxPoints: number): ElevationRun[] {
  if (countRunPoints(runs) <= maxPoints) return runs;

  const maxSegs = Math.max(1, maxPoints - 1);
  if (runs.length <= maxSegs) {
    const budgets = runs.map(() => 1);
    const remaining = maxSegs - runs.length;
    const capacities = runs.map((r) => Math.max(0, r.points.length - 2));
    const totalCap = capacities.reduce((a, b) => a + b, 0);

    if (totalCap > 0 && remaining > 0) {
      const remainders: Array<{ idx: number; frac: number }> = [];
      let assigned = 0;
      for (let i = 0; i < runs.length; i++) {
        const share = (capacities[i] / totalCap) * remaining;
        const add = Math.min(capacities[i], Math.floor(share));
        budgets[i] += add;
        assigned += add;
        remainders.push({ idx: i, frac: share - add });
      }
      let leftover = remaining - assigned;
      remainders.sort((a, b) => b.frac - a.frac);
      for (const item of remainders) {
        if (leftover <= 0) break;
        if (budgets[item.idx] < runs[item.idx].points.length - 1) {
          budgets[item.idx]++;
          leftover--;
        }
      }
    }

    return runs.map((r, i) => ({
      points: strideSample(r.points, budgets[i] + 1),
      elev: r.elev,
    }));
  }

  const { points, elevs } = recombineElevationRuns(runs);
  const sampledPts = strideSample(points, maxPoints);
  const out: ElevationRun[] = [];
  const last = points.length - 1;
  for (let i = 0; i < sampledPts.length - 1; i++) {
    const origSegIdx =
      i === 0 ? 0 : Math.min(elevs.length - 1, Math.round((i * last) / (maxPoints - 1)));
    out.push({ points: [sampledPts[i], sampledPts[i + 1]], elev: elevs[origSegIdx] });
  }
  return out;
}

function subdivideLargeSteps(
  points: LatLng[],
  segElevs?: RoadElevation[]
): { points: LatLng[]; elevs?: RoadElevation[] } {
  if (points.length < 2) return { points, elevs: segElevs };

  const out: LatLng[] = [points[0]];
  const outElevs: RoadElevation[] | undefined = segElevs ? [] : undefined;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const elev = segElevs ? segElevs[i - 1] : ROAD_ELEV_GROUND;
    const dLatE5 = Math.round((Math.round(b.lat * 1e7) - Math.round(a.lat * 1e7)) / 100);
    const dLngE5 = Math.round((Math.round(b.lng * 1e7) - Math.round(a.lng * 1e7)) / 100);

    if (Math.abs(dLatE5) > MAX_I16_STEP || Math.abs(dLngE5) > MAX_I16_STEP) {
      const steps = Math.max(
        Math.ceil(Math.abs(dLatE5) / SAFE_SUBDIV_STEP),
        Math.ceil(Math.abs(dLngE5) / SAFE_SUBDIV_STEP)
      );
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        out.push({
          lat: a.lat + (b.lat - a.lat) * t,
          lng: a.lng + (b.lng - a.lng) * t,
        });
        if (outElevs) outElevs.push(elev);
      }
    }
    out.push(b);
    if (outElevs) outElevs.push(elev);
  }
  return { points: out, elevs: outElevs };
}

/**
 * Encodes a route polyline into `.akr` v1 binary format (16B LE header + 4B/vertex deltas + optional 2-bit/seg elevation tail).
 */
export function encodeAkrRoute(
  points: LatLng[],
  options?: EncodeAkrOptions
): EncodedAkrRoute {
  const valid = points.filter(
    (p): p is LatLng => Boolean(p) && Number.isFinite(p.lat) && Number.isFinite(p.lng)
  );
  if (valid.length < 2) {
    return { bytes: new Uint8Array(0), pointCount: 0, flags: 0 };
  }

  const rawMax = options?.maxPoints ?? AKR_DEFAULT_MAX_POINTS;
  const maxPoints = Math.min(
    AKR_HARD_MAX_POINTS,
    Math.max(2, Number.isFinite(rawMax) ? Math.floor(rawMax) : AKR_DEFAULT_MAX_POINTS)
  );
  let flags =
    (options?.isApproachLeadIn ? AKR_FLAG_APPROACH_LEADIN : 0) |
    (options?.isBreadcrumb ? AKR_FLAG_IS_BREADCRUMB : 0);

  const inputElevs = options?.segmentElevations;
  const hasInputElev =
    valid.length === points.length &&
    Array.isArray(inputElevs) &&
    inputElevs.length === valid.length - 1 &&
    inputElevs.some((e) => e !== ROAD_ELEV_GROUND);

  const startEps =
    options?.simplifyMeters !== undefined && Number.isFinite(options.simplifyMeters)
      ? Math.max(0, options.simplifyMeters)
      : 3.0;

  let finalPts: LatLng[];
  let finalElevs: RoadElevation[] | undefined;

  if (hasInputElev && inputElevs) {
    let runs = splitElevationRuns(valid, inputElevs).map((r) => ({
      points: rdpSimplifyMeters(r.points, startEps),
      elev: r.elev,
    }));

    if (countRunPoints(runs) > maxPoints) {
      for (const eps of RETRY_SIMPLIFY_METERS) {
        if (eps <= startEps) continue;
        runs = runs.map((r) => ({
          points: rdpSimplifyMeters(r.points, eps),
          elev: r.elev,
        }));
        if (countRunPoints(runs) <= maxPoints) break;
      }
    }

    if (countRunPoints(runs) > maxPoints) {
      runs = strideSampleRuns(runs, maxPoints);
    }

    let recombined = recombineElevationRuns(runs);
    let sub = subdivideLargeSteps(recombined.points, recombined.elevs);
    while (sub.points.length > maxPoints && recombined.points.length > 2) {
      const excess = sub.points.length - maxPoints;
      const nextLen = Math.max(2, recombined.points.length - Math.max(1, excess));
      runs = strideSampleRuns(runs, nextLen);
      recombined = recombineElevationRuns(runs);
      sub = subdivideLargeSteps(recombined.points, recombined.elevs);
    }
    if (sub.points.length > maxPoints && sub.elevs) {
      const trimmed = recombineElevationRuns(
        strideSampleRuns(splitElevationRuns(sub.points, sub.elevs), maxPoints)
      );
      finalPts = trimmed.points;
      finalElevs = trimmed.elevs;
    } else {
      finalPts = sub.points;
      finalElevs = sub.elevs;
    }
  } else {
    let simplified = rdpSimplifyMeters(valid, startEps);
    if (simplified.length > maxPoints) {
      for (const eps of RETRY_SIMPLIFY_METERS) {
        if (eps <= startEps) continue;
        simplified = rdpSimplifyMeters(simplified, eps);
        if (simplified.length <= maxPoints) break;
      }
    }
    if (simplified.length > maxPoints) {
      simplified = strideSample(simplified, maxPoints);
    }

    let sub = subdivideLargeSteps(simplified);
    while (sub.points.length > maxPoints && simplified.length > 2) {
      const excess = sub.points.length - maxPoints;
      const nextLen = Math.max(2, simplified.length - Math.max(1, excess));
      simplified = strideSample(simplified, nextLen);
      sub = subdivideLargeSteps(simplified);
    }
    finalPts = sub.points.length > maxPoints ? strideSample(sub.points, maxPoints) : sub.points;
  }

  const emitElev =
    Boolean(finalElevs) &&
    finalElevs!.length === finalPts.length - 1 &&
    finalElevs!.some((e) => e !== ROAD_ELEV_GROUND);

  if (emitElev) {
    flags |= AKR_FLAG_HAS_ELEVATION;
  }

  const inputWps = options?.waypoints;
  const wpIndices: number[] = [];
  if (Array.isArray(inputWps) && inputWps.length > 0 && finalPts.length >= 3) {
    for (const wp of inputWps) {
      if (!wp || !Number.isFinite(wp.lat) || !Number.isFinite(wp.lng)) continue;
      if (wpIndices.length >= AKR_MAX_WAYPOINTS) break;
      const cosLat = Math.max(0.01, Math.cos((wp.lat * Math.PI) / 180));
      let bestIdx = 0;
      let bestD2 = Infinity;
      for (let i = 1; i < finalPts.length - 1; i++) {
        const dx = (finalPts[i].lng - wp.lng) * cosLat;
        const dy = finalPts[i].lat - wp.lat;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
      if (bestIdx > 0 && bestIdx < finalPts.length - 1) {
        wpIndices.push(bestIdx);
      }
    }
  }
  const emitWps = wpIndices.length > 0;
  if (emitWps) {
    flags |= AKR_FLAG_HAS_WAYPOINTS;
  }

  const pointCount = finalPts.length;
  const segCount = pointCount - 1;
  const deltaBytesLen = segCount * 4;
  const elevBytesLen = emitElev ? Math.ceil(segCount / 4) : 0;
  const wpBytesLen = emitWps ? 1 + wpIndices.length * 2 : 0;
  const elevOffset = AKR_HEADER_BYTES + deltaBytesLen;
  const wpOffset = elevOffset + elevBytesLen;
  const totalBytes = wpOffset + wpBytesLen;
  const bytes = new Uint8Array(totalBytes);
  const view = new DataView(bytes.buffer);

  let accLatE7 = Math.round(finalPts[0].lat * 1e7);
  let accLngE7 = Math.round(finalPts[0].lng * 1e7);
  const anchorLatE7 = accLatE7;
  const anchorLngE7 = accLngE7;

  for (let i = 1; i < pointCount; i++) {
    const tLatE7 = Math.round(finalPts[i].lat * 1e7);
    const tLngE7 = Math.round(finalPts[i].lng * 1e7);
    const dLat = clampInt16Symmetric(Math.round((tLatE7 - accLatE7) / 100));
    const dLng = clampInt16Symmetric(Math.round((tLngE7 - accLngE7) / 100));
    accLatE7 += dLat * 100;
    accLngE7 += dLng * 100;

    const offset = AKR_HEADER_BYTES + (i - 1) * 4;
    view.setInt16(offset, dLat, true);
    view.setInt16(offset + 2, dLng, true);
  }

  if (emitElev && finalElevs) {
    for (let i = 0; i < segCount; i++) {
      bytes[elevOffset + (i >> 2)] |= (finalElevs[i] & 0x03) << ((i & 3) * 2);
    }
  }

  if (emitWps) {
    bytes[wpOffset] = wpIndices.length & 0xff;
    for (let i = 0; i < wpIndices.length; i++) {
      view.setUint16(wpOffset + 1 + i * 2, wpIndices[i], true);
    }
  }

  const crc = akrCrc16(bytes, AKR_HEADER_BYTES, totalBytes);

  bytes[0] = AKR_MAGIC_0;
  bytes[1] = AKR_MAGIC_1;
  bytes[2] = AKR_VERSION;
  bytes[3] = flags;
  view.setUint16(4, pointCount, true);
  view.setInt32(6, anchorLatE7, true);
  view.setInt32(10, anchorLngE7, true);
  view.setUint16(14, crc, true);

  return { bytes, pointCount, flags };
}

/**
 * Decodes a `.akr` v1 binary route buffer back into `LatLng[]` points.
 */
export function decodeAkrRoute(bytes: Uint8Array): DecodedAkrRoute | null {
  if (!bytes || bytes.length < AKR_HEADER_BYTES) return null;
  if (bytes[0] !== AKR_MAGIC_0 || bytes[1] !== AKR_MAGIC_1) return null;
  if (bytes[2] !== AKR_VERSION) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = bytes[3];
  const pointCount = view.getUint16(4, true);
  if (pointCount < 2 || pointCount > AKR_HARD_MAX_POINTS) return null;

  const hasElev = (flags & AKR_FLAG_HAS_ELEVATION) !== 0;
  const hasWps = (flags & AKR_FLAG_HAS_WAYPOINTS) !== 0;
  const segCount = pointCount - 1;
  const deltaBytesLen = segCount * 4;
  const elevBytesLen = hasElev ? Math.ceil(segCount / 4) : 0;
  const wpOffset = AKR_HEADER_BYTES + deltaBytesLen + elevBytesLen;
  let wpBytesLen = 0;
  if (hasWps) {
    if (bytes.length < wpOffset + 1) return null;
    const wpCount = bytes[wpOffset];
    if (wpCount > AKR_MAX_WAYPOINTS) return null;
    wpBytesLen = 1 + wpCount * 2;
  }
  const expectedLen = wpOffset + wpBytesLen;
  if (bytes.length !== expectedLen) return null;

  const expectedCrc = view.getUint16(14, true);
  const actualCrc = akrCrc16(bytes, AKR_HEADER_BYTES, bytes.length);
  if (actualCrc !== expectedCrc) return null;

  let latE7 = view.getInt32(6, true);
  let lngE7 = view.getInt32(10, true);

  const points: LatLng[] = new Array(pointCount);
  points[0] = { lat: latE7 / 1e7, lng: lngE7 / 1e7 };

  for (let i = 1; i < pointCount; i++) {
    const offset = AKR_HEADER_BYTES + (i - 1) * 4;
    const dLat = view.getInt16(offset, true);
    const dLng = view.getInt16(offset + 2, true);
    latE7 += dLat * 100;
    lngE7 += dLng * 100;
    points[i] = { lat: latE7 / 1e7, lng: lngE7 / 1e7 };
  }

  if (hasElev) {
    const elevOffset = AKR_HEADER_BYTES + deltaBytesLen;
    const segmentElevations: RoadElevation[] = new Array(segCount);
    for (let i = 0; i < segCount; i++) {
      segmentElevations[i] = ((bytes[elevOffset + (i >> 2)] >> ((i & 3) * 2)) & 0x03) as RoadElevation;
    }
    return { points, flags, pointCount, segmentElevations };
  }

  return { points, flags, pointCount };
}
