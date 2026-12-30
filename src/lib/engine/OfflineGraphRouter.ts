import { GeoMath } from './GeoMath';
import {
  ROAD_ELEV_BRIDGE,
  ROAD_ELEV_GROUND,
  ROAD_ELEV_TUNNEL,
  ROAD_ELEV_UPPER,
  type LatLng,
  type ManeuverType,
  type RoadElevation,
  type RoadIntersection,
  type RouteInfo,
  type RouteStep,
} from './types';

export interface OfflineRoadGraph {
  version: 1;
  id: string;
  name: string;
  createdAt: number;
  bounds: [number, number, number, number]; // [minLat, minLng, maxLat, maxLng]
  nodes: number[]; // flat [lat0, lng0, lat1, lng1, ...]
  // [fromNodeIdx, toNodeIdx, distMeters, speedKmh, nameIdx, oneway(0|1), elev?]
  edges: Array<[number, number, number, number, number, number, RoadElevation?]>;
  names: string[];
}

const MAX_SNAP_DISTANCE_METERS = 2500;
const FALLBACK_MAX_SPEED_KMH = 80;

const HIGHWAY_SPEEDS_KMH: Record<string, number> = {
  motorway: 80,
  motorway_link: 80,
  trunk: 65,
  trunk_link: 65,
  primary: 55,
  primary_link: 55,
  secondary: 45,
  secondary_link: 45,
  tertiary: 40,
  tertiary_link: 40,
  residential: 30,
  unclassified: 30,
  living_street: 30,
  service: 18,
  track: 18,
  path: 18,
  footway: 18,
  cycleway: 18,
};

function getHighwaySpeedKmh(highway: unknown): number {
  if (typeof highway !== 'string') return 35;
  return HIGHWAY_SPEEDS_KMH[highway.toLowerCase()] ?? 35;
}

function parseOneway(value: unknown): 'forward' | 'reverse' | 'both' {
  if (value === true || value === 1) return 'forward';
  if (value === -1) return 'reverse';
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'yes' || v === '1' || v === 'true') return 'forward';
    if (v === '-1') return 'reverse';
  }
  return 'both';
}

function isTruthyOsmTag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v !== 'no' && v !== 'false' && v !== '0' && v !== '';
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value !== 0;
  }
  return false;
}

/**
 * Maps OSM `layer`, `bridge`, and `tunnel` tags to the 4-level road elevation scale.
 */
export function parseOsmElevation(tags: Record<string, any> | undefined | null): RoadElevation {
  if (!tags) return ROAD_ELEV_GROUND;

  const rawLayer = tags.layer;
  let layerInt: number | null = null;
  if (typeof rawLayer === 'number' && Number.isFinite(rawLayer)) {
    layerInt = Math.trunc(rawLayer);
  } else if (typeof rawLayer === 'string') {
    const trimmed = rawLayer.trim();
    if (trimmed !== '') {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        layerInt = Math.trunc(parsed);
      }
    }
  }

  if (layerInt !== null && layerInt !== 0) {
    if (layerInt >= 2) return ROAD_ELEV_UPPER;
    if (layerInt === 1) return ROAD_ELEV_BRIDGE;
    return ROAD_ELEV_TUNNEL;
  }

  if (isTruthyOsmTag(tags.bridge)) return ROAD_ELEV_BRIDGE;
  if (isTruthyOsmTag(tags.tunnel)) return ROAD_ELEV_TUNNEL;
  return ROAD_ELEV_GROUND;
}

function getOrAddName(nameMap: Map<string, number>, names: string[], rawName: unknown): number {
  const str = typeof rawName === 'string' ? rawName.trim() : '';
  const existing = nameMap.get(str);
  if (existing !== undefined) return existing;
  const idx = names.length;
  names.push(str);
  nameMap.set(str, idx);
  return idx;
}

function computeBounds(nodes: number[]): [number, number, number, number] {
  if (nodes.length < 2) return [0, 0, 0, 0];
  let minLat = Infinity;
  let minLng = Infinity;
  let maxLat = -Infinity;
  let maxLng = -Infinity;

  for (let i = 0; i < nodes.length; i += 2) {
    const lat = nodes[i];
    const lng = nodes[i + 1];
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  return [minLat, minLng, maxLat, maxLng];
}

function nodeLatLng(nodes: number[], idx: number): LatLng {
  return { lat: nodes[idx * 2], lng: nodes[idx * 2 + 1] };
}

/**
 * Builds an OfflineRoadGraph from Overpass API JSON (`elements` with `node` and `way`).
 */
export function buildGraphFromOverpassJson(
  overpassData: any,
  id: string,
  name: string
): OfflineRoadGraph {
  const elements: any[] = Array.isArray(overpassData?.elements) ? overpassData.elements : [];

  const osmNodes = new Map<number | string, LatLng>();
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el && el.type === 'node' && typeof el.lat === 'number' && typeof el.lon === 'number') {
      osmNodes.set(el.id, { lat: el.lat, lng: el.lon });
    }
  }

  const osmToGraphIdx = new Map<number | string, number>();
  const nodes: number[] = [];
  const edges: OfflineRoadGraph['edges'] = [];
  const names: string[] = [];
  const nameMap = new Map<string, number>();

  const ensureNode = (osmId: number | string): number => {
    const existing = osmToGraphIdx.get(osmId);
    if (existing !== undefined) return existing;
    const coord = osmNodes.get(osmId);
    if (!coord) return -1;
    const idx = nodes.length / 2;
    nodes.push(coord.lat, coord.lng);
    osmToGraphIdx.set(osmId, idx);
    return idx;
  };

  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el || el.type !== 'way' || !el.tags?.highway || !Array.isArray(el.nodes) || el.nodes.length < 2) {
      continue;
    }

    const speedKmh = getHighwaySpeedKmh(el.tags.highway);
    const nameIdx = getOrAddName(nameMap, names, el.tags.name ?? el.tags.ref ?? '');
    const direction = parseOneway(el.tags.oneway);
    const elev = parseOsmElevation(el.tags);

    for (let j = 0; j < el.nodes.length - 1; j++) {
      const u = ensureNode(el.nodes[j]);
      const v = ensureNode(el.nodes[j + 1]);
      if (u < 0 || v < 0 || u === v) continue;

      const dist = GeoMath.calculateDistance(nodeLatLng(nodes, u), nodeLatLng(nodes, v));
      if (direction === 'forward') {
        edges.push([u, v, dist, speedKmh, nameIdx, 1, elev]);
      } else if (direction === 'reverse') {
        edges.push([v, u, dist, speedKmh, nameIdx, 1, elev]);
      } else {
        edges.push([u, v, dist, speedKmh, nameIdx, 0, elev]);
      }
    }
  }

  return {
    version: 1,
    id,
    name,
    createdAt: Date.now(),
    bounds: computeBounds(nodes),
    nodes,
    edges,
    names,
  };
}

/**
 * Builds an OfflineRoadGraph from a GeoJSON FeatureCollection of LineString / MultiLineString features.
 * Coordinates rounded to 5 decimal places are snapped into shared junction nodes.
 */
export function buildGraphFromGeoJson(
  geojson: any,
  id: string,
  name: string
): OfflineRoadGraph {
  const features: any[] = Array.isArray(geojson?.features)
    ? geojson.features
    : geojson?.type === 'Feature'
      ? [geojson]
      : [];

  const coordToIdx = new Map<string, number>();
  const nodes: number[] = [];
  const edges: OfflineRoadGraph['edges'] = [];
  const names: string[] = [];
  const nameMap = new Map<string, number>();

  const ensureCoordNode = (coord: any): number => {
    if (!Array.isArray(coord) || coord.length < 2) return -1;
    const lng = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return -1;

    const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    const existing = coordToIdx.get(key);
    if (existing !== undefined) return existing;

    const idx = nodes.length / 2;
    nodes.push(lat, lng);
    coordToIdx.set(key, idx);
    return idx;
  };

  const addLineCoords = (
    coords: any[],
    speedKmh: number,
    nameIdx: number,
    direction: 'forward' | 'reverse' | 'both',
    elev: RoadElevation
  ) => {
    for (let j = 0; j < coords.length - 1; j++) {
      const u = ensureCoordNode(coords[j]);
      const v = ensureCoordNode(coords[j + 1]);
      if (u < 0 || v < 0 || u === v) continue;

      const dist = GeoMath.calculateDistance(nodeLatLng(nodes, u), nodeLatLng(nodes, v));
      if (direction === 'forward') {
        edges.push([u, v, dist, speedKmh, nameIdx, 1, elev]);
      } else if (direction === 'reverse') {
        edges.push([v, u, dist, speedKmh, nameIdx, 1, elev]);
      } else {
        edges.push([u, v, dist, speedKmh, nameIdx, 0, elev]);
      }
    }
  };

  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    const geom = feat?.geometry;
    if (!geom) continue;

    const props = feat.properties ?? {};
    const speedKmh =
      typeof props.speedKmh === 'number' && props.speedKmh > 0
        ? props.speedKmh
        : getHighwaySpeedKmh(props.highway);
    const nameIdx = getOrAddName(nameMap, names, props.name ?? props.ref ?? '');
    const direction = parseOneway(props.oneway);
    const elev = parseOsmElevation(props);

    if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      addLineCoords(geom.coordinates, speedKmh, nameIdx, direction, elev);
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      for (let k = 0; k < geom.coordinates.length; k++) {
        if (Array.isArray(geom.coordinates[k])) {
          addLineCoords(geom.coordinates[k], speedKmh, nameIdx, direction, elev);
        }
      }
    }
  }

  return {
    version: 1,
    id,
    name,
    createdAt: Date.now(),
    bounds: computeBounds(nodes),
    nodes,
    edges,
    names,
  };
}

class BinaryMinHeap {
  private nodes: number[] = [];
  private scores: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, score: number): void {
    this.nodes.push(node);
    this.scores.push(score);
    this.bubbleUp(this.nodes.length - 1);
  }

  pop(): number {
    const top = this.nodes[0];
    const lastNode = this.nodes.pop()!;
    const lastScore = this.scores.pop()!;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.scores[0] = lastScore;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(i: number): void {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.scores[i] >= this.scores[parent]) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  private sinkDown(i: number): void {
    const n = this.nodes.length;
    while (true) {
      let smallest = i;
      const left = (i << 1) + 1;
      const right = left + 1;
      if (left < n && this.scores[left] < this.scores[smallest]) smallest = left;
      if (right < n && this.scores[right] < this.scores[smallest]) smallest = right;
      if (smallest === i) break;
      this.swap(i, smallest);
      i = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const tn = this.nodes[a];
    this.nodes[a] = this.nodes[b];
    this.nodes[b] = tn;
    const ts = this.scores[a];
    this.scores[a] = this.scores[b];
    this.scores[b] = ts;
  }
}

interface AdjEdge {
  to: number;
  dist: number;
  timeSec: number;
  nameIdx: number;
  elev: RoadElevation;
}

interface BuiltAdjacency {
  adj: AdjEdge[][];
  maxSpeedMs: number;
}

const adjacencyCache = new WeakMap<
  OfflineRoadGraph,
  { nodes: OfflineRoadGraph['nodes']; edges: OfflineRoadGraph['edges']; built: BuiltAdjacency }
>();

function buildAdjacency(graph: OfflineRoadGraph): BuiltAdjacency {
  const cached = adjacencyCache.get(graph);
  if (cached && cached.nodes === graph.nodes && cached.edges === graph.edges) {
    return cached.built;
  }

  const nodeCount = graph.nodes.length / 2;
  const adj: AdjEdge[][] = Array.from({ length: nodeCount }, () => []);
  let maxSpeedKmh = 0;

  for (let i = 0; i < graph.edges.length; i++) {
    const [from, to, dist, speedKmh, nameIdx, oneway, rawElev] = graph.edges[i];
    if (from < 0 || from >= nodeCount || to < 0 || to >= nodeCount) continue;
    const safeSpeed = speedKmh > 0 ? speedKmh : 35;
    if (safeSpeed > maxSpeedKmh) maxSpeedKmh = safeSpeed;
    const timeSec = dist / (safeSpeed / 3.6);
    const elev: RoadElevation = rawElev ?? ROAD_ELEV_GROUND;

    adj[from].push({ to, dist, timeSec, nameIdx, elev });
    if (oneway === 0) {
      adj[to].push({ to: from, dist, timeSec, nameIdx, elev });
    }
  }

  const maxSpeedMs = (maxSpeedKmh > 0 ? maxSpeedKmh : FALLBACK_MAX_SPEED_KMH) / 3.6;
  const built: BuiltAdjacency = { adj, maxSpeedMs };
  adjacencyCache.set(graph, { nodes: graph.nodes, edges: graph.edges, built });
  return built;
}

function findNearestNode(graph: OfflineRoadGraph, target: LatLng): number {
  const nodeCount = graph.nodes.length / 2;
  if (nodeCount === 0) return -1;

  // Quick bounding box check with ~2.5km margin (~0.025 deg lat)
  const [minLat, minLng, maxLat, maxLng] = graph.bounds;
  const latMargin = 0.025;
  const lngMargin = 0.025 / Math.max(0.1, Math.cos((target.lat * Math.PI) / 180));
  if (
    target.lat < minLat - latMargin ||
    target.lat > maxLat + latMargin ||
    target.lng < minLng - lngMargin ||
    target.lng > maxLng + lngMargin
  ) {
    return -1;
  }

  let bestIdx = -1;
  let bestDistSq = MAX_SNAP_DISTANCE_METERS * MAX_SNAP_DISTANCE_METERS;
  const candidate: LatLng = { lat: 0, lng: 0 };

  for (let i = 0; i < nodeCount; i++) {
    candidate.lat = graph.nodes[i * 2];
    candidate.lng = graph.nodes[i * 2 + 1];
    const dSq = GeoMath.calculateDistanceFastSq(target, candidate);
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
    }
  }

  return bestIdx;
}

interface LegResult {
  nodeIndices: number[];
  edgeDists: number[];
  edgeTimes: number[];
  edgeNameIndices: number[];
  edgeElevs: RoadElevation[];
}

function runAStarLeg(
  graph: OfflineRoadGraph,
  adj: AdjEdge[][],
  maxSpeedMs: number,
  startIdx: number,
  goalIdx: number,
  initialHeading?: number
): LegResult | null {
  if (startIdx === goalIdx) {
    return {
      nodeIndices: [startIdx],
      edgeDists: [],
      edgeTimes: [],
      edgeNameIndices: [],
      edgeElevs: [],
    };
  }

  const nodeCount = graph.nodes.length / 2;
  const gScore = new Float64Array(nodeCount);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(nodeCount);
  cameFrom.fill(-1);
  const cameDist = new Float64Array(nodeCount);
  const cameTime = new Float64Array(nodeCount);
  const cameNameIdx = new Int32Array(nodeCount);
  cameNameIdx.fill(-1);
  const cameElev = new Uint8Array(nodeCount);
  cameElev.fill(ROAD_ELEV_GROUND);
  const closed = new Uint8Array(nodeCount);

  const goalCoord = nodeLatLng(graph.nodes, goalIdx);
  const hasInitialHeading = initialHeading !== undefined && Number.isFinite(initialHeading);
  const startCoord = hasInitialHeading ? nodeLatLng(graph.nodes, startIdx) : null;
  const normInitialHeading = hasInitialHeading ? ((initialHeading! % 360) + 360) % 360 : 0;
  const nextCoord: LatLng = { lat: 0, lng: 0 };
  const heap = new BinaryMinHeap();

  gScore[startIdx] = 0;
  const h0 = GeoMath.calculateDistanceFast(nodeLatLng(graph.nodes, startIdx), goalCoord) / maxSpeedMs;
  heap.push(startIdx, h0);

  while (heap.size > 0) {
    const current = heap.pop();
    if (current === goalIdx) {
      // Reconstruct path
      const revNodes: number[] = [];
      const revDists: number[] = [];
      const revTimes: number[] = [];
      const revNames: number[] = [];
      const revElevs: RoadElevation[] = [];

      let curr = goalIdx;
      while (curr !== -1) {
        revNodes.push(curr);
        const prev = cameFrom[curr];
        if (prev !== -1) {
          revDists.push(cameDist[curr]);
          revTimes.push(cameTime[curr]);
          revNames.push(cameNameIdx[curr]);
          revElevs.push(cameElev[curr] as RoadElevation);
        }
        curr = prev;
      }

      revNodes.reverse();
      revDists.reverse();
      revTimes.reverse();
      revNames.reverse();
      revElevs.reverse();

      return {
        nodeIndices: revNodes,
        edgeDists: revDists,
        edgeTimes: revTimes,
        edgeNameIndices: revNames,
        edgeElevs: revElevs,
      };
    }

    if (closed[current]) continue;
    closed[current] = 1;

    const neighbors = adj[current];
    const currentG = gScore[current];

    for (let i = 0; i < neighbors.length; i++) {
      const edge = neighbors[i];
      const next = edge.to;
      if (closed[next]) continue;

      nextCoord.lat = graph.nodes[next * 2];
      nextCoord.lng = graph.nodes[next * 2 + 1];

      let departurePenaltySec = 0;
      if (current === startIdx && startCoord) {
        const edgeBearing = GeoMath.calculateBearing(startCoord, nextCoord);
        const angleDiff = Math.abs(((edgeBearing - normInitialHeading + 540) % 360) - 180);
        if (angleDiff > 120) {
          departurePenaltySec = 45;
        } else if (angleDiff > 90) {
          departurePenaltySec = 15;
        }
      }

      const tentativeG = currentG + edge.timeSec + departurePenaltySec;
      if (tentativeG < gScore[next]) {
        gScore[next] = tentativeG;
        cameFrom[next] = current;
        cameDist[next] = edge.dist;
        cameTime[next] = edge.timeSec;
        cameNameIdx[next] = edge.nameIdx;
        cameElev[next] = edge.elev;

        const h = GeoMath.calculateDistanceFast(nextCoord, goalCoord) / maxSpeedMs;
        heap.push(next, tentativeG + h);
      }
    }
  }

  return null;
}

function classifyTurnManeuver(inBearing: number, outBearing: number): ManeuverType {
  const delta = ((outBearing - inBearing + 540) % 360) - 180;
  const absDelta = Math.abs(delta);
  if (absDelta < 20) return 'STRAIGHT';
  if (delta > 0) {
    if (delta < 55) return 'TURN_SLIGHT_RIGHT';
    if (delta < 125) return 'TURN_RIGHT';
    return 'TURN_SHARP_RIGHT';
  } else {
    if (delta > -55) return 'TURN_SLIGHT_LEFT';
    if (delta > -125) return 'TURN_LEFT';
    return 'TURN_SHARP_LEFT';
  }
}

function formatInstruction(maneuver: ManeuverType, streetName: string): string {
  const road = streetName || 'unnamed road';
  switch (maneuver) {
    case 'DEPART':
      return streetName ? `Head on ${streetName}` : 'Depart';
    case 'DESTINATION':
      return 'Arrive at destination';
    case 'TURN_LEFT':
      return `Turn left onto ${road}`;
    case 'TURN_RIGHT':
      return `Turn right onto ${road}`;
    case 'TURN_SLIGHT_LEFT':
      return `Keep slight left onto ${road}`;
    case 'TURN_SLIGHT_RIGHT':
      return `Keep slight right onto ${road}`;
    case 'TURN_SHARP_LEFT':
      return `Turn sharp left onto ${road}`;
    case 'TURN_SHARP_RIGHT':
      return `Turn sharp right onto ${road}`;
    default:
      return `Continue onto ${road}`;
  }
}

function buildSteps(
  points: LatLng[],
  edgeDists: number[],
  edgeNameIndices: number[],
  names: string[]
): RouteStep[] {
  if (points.length === 0) return [];
  if (points.length === 1 || edgeDists.length === 0) {
    return [
      {
        instruction: 'Arrive at destination',
        streetName: '',
        maneuver: 'DESTINATION',
        location: points[0],
        distanceMeters: 0,
      },
    ];
  }

  const getName = (idx: number) => (idx >= 0 && idx < names.length ? names[idx] : '');
  const firstStreet = getName(edgeNameIndices[0]);

  const steps: RouteStep[] = [
    {
      instruction: formatInstruction('DEPART', firstStreet),
      streetName: firstStreet,
      maneuver: 'DEPART',
      location: points[0],
      distanceMeters: 0,
    },
  ];

  let currentStepDist = edgeDists[0];
  let currentStreet = firstStreet;

  for (let i = 1; i < edgeDists.length; i++) {
    const prevPt = points[i - 1];
    const currPt = points[i];
    const nextPt = points[i + 1];

    const inBearing = GeoMath.calculateBearing(prevPt, currPt);
    const outBearing = GeoMath.calculateBearing(currPt, nextPt);
    const maneuver = classifyTurnManeuver(inBearing, outBearing);
    const nextStreet = getName(edgeNameIndices[i]);

    const streetChanged = nextStreet !== '' && nextStreet !== currentStreet;
    if (maneuver !== 'STRAIGHT' || streetChanged) {
      steps[steps.length - 1].distanceMeters = Math.round(currentStepDist);
      steps.push({
        instruction: formatInstruction(maneuver, nextStreet),
        streetName: nextStreet,
        maneuver,
        location: currPt,
        distanceMeters: 0,
      });
      currentStepDist = edgeDists[i];
      currentStreet = nextStreet;
    } else {
      currentStepDist += edgeDists[i];
    }
  }

  steps[steps.length - 1].distanceMeters = Math.round(currentStepDist);

  steps.push({
    instruction: 'Arrive at destination',
    streetName: currentStreet,
    maneuver: 'DESTINATION',
    location: points[points.length - 1],
    distanceMeters: 0,
  });

  return steps;
}

/**
 * Extracts RoadIntersection records from degree >= 3 graph nodes along a route polyline.
 */
export function extractOfflineIntersections(
  graph: OfflineRoadGraph,
  points: LatLng[]
): RoadIntersection[] {
  const nodeCount = graph.nodes.length / 2;
  if (nodeCount === 0 || points.length < 2) return [];

  // Build undirected neighbor graph for geometric crossroad detection
  const neighbors: Set<number>[] = Array.from({ length: nodeCount }, () => new Set<number>());
  for (let i = 0; i < graph.edges.length; i++) {
    const [from, to] = graph.edges[i];
    if (from < 0 || from >= nodeCount || to < 0 || to >= nodeCount || from === to) continue;
    neighbors[from].add(to);
    neighbors[to].add(from);
  }

  // Index nodes by rounded coordinate key for fast O(1) route-point matching
  const coordKeyToNode = new Map<string, number>();
  for (let i = 0; i < nodeCount; i++) {
    const key = `${graph.nodes[i * 2].toFixed(5)},${graph.nodes[i * 2 + 1].toFixed(5)}`;
    if (!coordKeyToNode.has(key)) {
      coordKeyToNode.set(key, i);
    }
  }

  const matchedNodes: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const key = `${pt.lat.toFixed(5)},${pt.lng.toFixed(5)}`;
    const idx = coordKeyToNode.get(key);
    if (idx !== undefined) {
      if (matchedNodes.length === 0 || matchedNodes[matchedNodes.length - 1] !== idx) {
        matchedNodes.push(idx);
      }
    }
  }

  const intersections: RoadIntersection[] = [];
  const seenNodes = new Set<number>();

  for (let i = 0; i < matchedNodes.length; i++) {
    const u = matchedNodes[i];
    if (seenNodes.has(u)) continue;
    if (neighbors[u].size < 3) continue;

    const prevNode = i > 0 ? matchedNodes[i - 1] : -1;
    const nextNode = i < matchedNodes.length - 1 ? matchedNodes[i + 1] : -1;
    const uCoord = nodeLatLng(graph.nodes, u);

    const nonRouteBearings: number[] = [];
    const geometryBranches: LatLng[][] = [];

    for (const nb of neighbors[u]) {
      if (nb === prevNode || nb === nextNode) continue;
      const nbCoord = nodeLatLng(graph.nodes, nb);
      nonRouteBearings.push(GeoMath.calculateBearing(uCoord, nbCoord));
      geometryBranches.push([uCoord, nbCoord]);
    }

    if (nonRouteBearings.length > 0) {
      seenNodes.add(u);
      intersections.push({
        location: uCoord,
        nonRouteBearings,
        geometryBranches,
      });
    }
  }

  return intersections;
}

/**
 * Computes an offline route using Binary Min-Heap A* over an OfflineRoadGraph.
 * Supports unlimited waypoints by chaining legs `[origin, ...waypoints, destination]`.
 */
export function routeOffline(
  graph: OfflineRoadGraph,
  origin: LatLng,
  destination: LatLng,
  waypoints?: LatLng[],
  heading?: number
): RouteInfo | null {
  if (!graph || graph.nodes.length < 2) return null;

  const targets: LatLng[] = [origin, ...(waypoints ?? []), destination];
  const snappedIndices: number[] = [];

  for (let i = 0; i < targets.length; i++) {
    const idx = findNearestNode(graph, targets[i]);
    if (idx < 0) return null;
    snappedIndices.push(idx);
  }

  const { adj, maxSpeedMs } = buildAdjacency(graph);

  const combinedNodeIndices: number[] = [];
  const combinedEdgeDists: number[] = [];
  const combinedEdgeTimes: number[] = [];
  const combinedEdgeNames: number[] = [];
  const combinedEdgeElevs: RoadElevation[] = [];

  for (let i = 0; i < snappedIndices.length - 1; i++) {
    const leg = runAStarLeg(
      graph,
      adj,
      maxSpeedMs,
      snappedIndices[i],
      snappedIndices[i + 1],
      i === 0 ? heading : undefined
    );
    if (!leg) return null;

    if (i === 0) {
      combinedNodeIndices.push(...leg.nodeIndices);
    } else {
      combinedNodeIndices.push(...leg.nodeIndices.slice(1));
    }
    combinedEdgeDists.push(...leg.edgeDists);
    combinedEdgeTimes.push(...leg.edgeTimes);
    combinedEdgeNames.push(...leg.edgeNameIndices);
    combinedEdgeElevs.push(...leg.edgeElevs);
  }

  const points: LatLng[] = combinedNodeIndices.map((idx) => nodeLatLng(graph.nodes, idx));

  let distanceMeters = 0;
  let durationSeconds = 0;
  for (let i = 0; i < combinedEdgeDists.length; i++) {
    distanceMeters += combinedEdgeDists[i];
    durationSeconds += combinedEdgeTimes[i];
  }

  const steps = buildSteps(points, combinedEdgeDists, combinedEdgeNames, graph.names);
  const intersections = extractOfflineIntersections(graph, points);

  return {
    points,
    origin,
    destination,
    originName: 'Offline Origin',
    destinationName: 'Offline Destination',
    distanceMeters,
    durationSeconds,
    summary: graph.name || 'Offline Route',
    source: 'custom',
    intersections,
    steps,
    waypoints: waypoints && waypoints.length > 0 ? waypoints : undefined,
    segmentElevations:
      combinedEdgeElevs.length === points.length - 1 ? combinedEdgeElevs : undefined,
  };
}

/**
 * Infers per-segment road elevations for an external route polyline against local road graphs.
 * Returns null if no non-ground edges exist or no route segments match non-ground infrastructure.
 */
export function inferRouteSegmentElevations(
  points: LatLng[],
  graphs: OfflineRoadGraph[]
): RoadElevation[] | null {
  if (points.length < 2 || graphs.length === 0) return null;

  const activeSeeds = new Set<string>();
  for (let g = 0; g < graphs.length; g++) {
    const graph = graphs[g];
    const nodeCount = Math.floor(graph.nodes.length / 2);
    for (let i = 0; i < graph.edges.length; i++) {
      const edge = graph.edges[i];
      const elev: RoadElevation = edge[6] ?? ROAD_ELEV_GROUND;
      if (elev === ROAD_ELEV_GROUND) continue;
      const u = edge[0];
      const v = edge[1];
      if (u < 0 || u >= nodeCount || v < 0 || v >= nodeCount) continue;
      const aLat = graph.nodes[u * 2];
      const aLng = graph.nodes[u * 2 + 1];
      const bLat = graph.nodes[v * 2];
      const bLng = graph.nodes[v * 2 + 1];
      activeSeeds.add(`${Math.floor(aLat * 1000)}:${Math.floor(aLng * 1000)}`);
      activeSeeds.add(`${Math.floor(bLat * 1000)}:${Math.floor(bLng * 1000)}`);
    }
  }

  if (activeSeeds.size === 0) return null;

  const activeCells = new Set<string>();
  for (const seed of activeSeeds) {
    const colon = seed.indexOf(':');
    const cLat = Number(seed.slice(0, colon));
    const cLng = Number(seed.slice(colon + 1));
    for (let dLat = -1; dLat <= 1; dLat++) {
      for (let dLng = -1; dLng <= 1; dLng++) {
        activeCells.add(`${cLat + dLat}:${cLng + dLng}`);
      }
    }
  }

  interface IndexedEdge {
    aLat: number;
    aLng: number;
    bLat: number;
    bLng: number;
    elev: RoadElevation;
  }

  const cellEdges = new Map<string, IndexedEdge[]>();
  const pushCellEdge = (cellKey: string, item: IndexedEdge) => {
    let list = cellEdges.get(cellKey);
    if (!list) {
      list = [];
      cellEdges.set(cellKey, list);
    }
    list.push(item);
  };

  for (let g = 0; g < graphs.length; g++) {
    const graph = graphs[g];
    const nodeCount = Math.floor(graph.nodes.length / 2);
    for (let i = 0; i < graph.edges.length; i++) {
      const edge = graph.edges[i];
      const u = edge[0];
      const v = edge[1];
      if (u < 0 || u >= nodeCount || v < 0 || v >= nodeCount) continue;
      const aLat = graph.nodes[u * 2];
      const aLng = graph.nodes[u * 2 + 1];
      const bLat = graph.nodes[v * 2];
      const bLng = graph.nodes[v * 2 + 1];
      const keyA = `${Math.floor(aLat * 1000)}:${Math.floor(aLng * 1000)}`;
      const keyB = `${Math.floor(bLat * 1000)}:${Math.floor(bLng * 1000)}`;
      const inA = activeCells.has(keyA);
      const inB = activeCells.has(keyB);
      if (!inA && !inB) continue;
      const item: IndexedEdge = {
        aLat,
        aLng,
        bLat,
        bLng,
        elev: edge[6] ?? ROAD_ELEV_GROUND,
      };
      if (inA) pushCellEdge(keyA, item);
      if (inB && keyB !== keyA) pushCellEdge(keyB, item);
    }
  }

  const METERS_PER_DEG = (Math.PI / 180) * 6371000;
  const result: RoadElevation[] = new Array(points.length - 1);
  let hasNonGround = false;
  let prevElev: RoadElevation = ROAD_ELEV_GROUND;

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const mLat = (p0.lat + p1.lat) * 0.5;
    const mLng = (p0.lng + p1.lng) * 0.5;
    const cellKey = `${Math.floor(mLat * 1000)}:${Math.floor(mLng * 1000)}`;
    const candidates = cellEdges.get(cellKey);

    if (!candidates || candidates.length === 0) {
      result[i] = ROAD_ELEV_GROUND;
      prevElev = ROAD_ELEV_GROUND;
      continue;
    }

    const cosLat = Math.cos((mLat * Math.PI) / 180);
    const sdx = (p1.lng - p0.lng) * METERS_PER_DEG * cosLat;
    const sdy = (p1.lat - p0.lat) * METERS_PER_DEG;
    const sLen = Math.hypot(sdx, sdy);

    if (sLen < 1e-6) {
      result[i] = ROAD_ELEV_GROUND;
      prevElev = ROAD_ELEV_GROUND;
      continue;
    }

    const usx = sdx / sLen;
    const usy = sdy / sLen;

    let bestScore = Infinity;
    let bestElev: RoadElevation = ROAD_ELEV_GROUND;

    for (let j = 0; j < candidates.length; j++) {
      const c = candidates[j];
      const ax = (c.aLng - mLng) * METERS_PER_DEG * cosLat;
      const ay = (c.aLat - mLat) * METERS_PER_DEG;
      const bx = (c.bLng - mLng) * METERS_PER_DEG * cosLat;
      const by = (c.bLat - mLat) * METERS_PER_DEG;
      const edx = bx - ax;
      const edy = by - ay;
      const eLen = Math.hypot(edx, edy);
      if (eLen < 1e-6) continue;

      const alignment = Math.abs((usx * edx + usy * edy) / eLen);
      if (alignment < 0.85) continue;

      const t = Math.max(0, Math.min(1, -(ax * edx + ay * edy) / (eLen * eLen)));
      const px = ax + t * edx;
      const py = ay + t * edy;
      const distMeters = Math.hypot(px, py);

      const score = distMeters - (c.elev === prevElev && prevElev !== ROAD_ELEV_GROUND ? 3.5 : 0);
      if (distMeters <= 14 && score < bestScore) {
        bestScore = score;
        bestElev = c.elev;
      }
    }

    result[i] = bestElev;
    prevElev = bestElev;
    if (bestElev !== ROAD_ELEV_GROUND) {
      hasNonGround = true;
    }
  }

  for (let i = 1; i < result.length - 1; i++) {
    if (result[i - 1] === result[i + 1] && result[i] !== result[i - 1]) {
      result[i] = result[i - 1];
    }
  }

  return hasNonGround ? result : null;
}
