import { get, writable } from 'svelte/store';
import {
  bakeTilesFromRoadGraph,
  decodeAktTile,
  extractLandFeaturesFromOverpassJson,
  latLngToTile,
  selectCorridorTiles,
  selectStandbyTiles,
  tileBounds,
  tileKey,
  type BakedAktTile,
  type DecodedAktTile,
  type LandFeature,
  type TileCoord
} from '../engine/KilasTileBaker';
import {
  buildGraphFromOverpassJson,
  inferRouteSegmentElevations,
  type OfflineRoadGraph
} from '../engine/OfflineGraphRouter';
import type { LatLng, RoadElevation } from '../engine/types';
import { flatMapTiles, mergeFlatMapTiles } from '../stores/spatialStore';
import { bleService } from './BleService';
import { offlineMapPackService } from './OfflineMapPackService';

export interface KilasMapSyncState {
  isSyncing: boolean;
  phase: 'idle' | 'fetching' | 'baking' | 'querying' | 'uploading' | 'done' | 'error';
  mode: 'standby' | 'corridor' | 'region' | null;
  sentTiles: number;
  totalTiles: number;
  skippedTiles: number;
  label: string;
  lastError: string | null;
}

const initialSyncState: KilasMapSyncState = {
  isSyncing: false,
  phase: 'idle',
  mode: null,
  sentTiles: 0,
  totalTiles: 0,
  skippedTiles: 0,
  label: '',
  lastError: null
};

export const kilasMapSyncState = writable<KilasMapSyncState>(initialSyncState);

const MAX_BAKED_CACHE_TILES = 1200;
const MAX_RECENT_GRAPHS = 16;
const MAX_REGION_TILES = 1600;
const MAX_REGION_PREVIEW_TILES = 200;
const QUERY_BATCH_SIZE = 40;
const OVERPASS_COOLDOWN_MS = 15_000;
const MAX_OVERPASS_SPAN_DEG = 0.12;
const TILES_PER_OVERPASS_BUCKET = 24; // 24 * 0.005° = 0.12°

const tileCrc16 = (t: BakedAktTile): number =>
  t.bytes.length >= 12 ? t.bytes[10] | (t.bytes[11] << 8) : 0;

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

const OVERPASS_HIGHWAY_REGEX =
  '^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$';

function isPointInBounds(lat: number, lng: number, bounds: [number, number, number, number]): boolean {
  return lat >= bounds[0] && lat <= bounds[2] && lng >= bounds[1] && lng <= bounds[3];
}

function dedupeTiles(tiles: TileCoord[]): TileCoord[] {
  const seen = new Set<string>();
  const out: TileCoord[] = [];
  for (const t of tiles) {
    const k = tileKey(t.tx, t.ty);
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ tx: t.tx, ty: t.ty });
    }
  }
  return out;
}

function buildCorridorFingerprint(routePoints: LatLng[], uploadToKilas: boolean): string {
  const first = routePoints[0];
  const mid = routePoints[Math.floor(routePoints.length / 2)];
  const last = routePoints[routePoints.length - 1];
  return [
    routePoints.length,
    `${first.lat.toFixed(5)},${first.lng.toFixed(5)}`,
    `${mid.lat.toFixed(5)},${mid.lng.toFixed(5)}`,
    `${last.lat.toFixed(5)},${last.lng.toFixed(5)}`,
    uploadToKilas ? 'ble' : 'local'
  ].join(':');
}

export class KilasMapSyncService {
  private bakedCache = new Map<string, BakedAktTile>();
  private recentGraphs = new Map<string, OfflineRoadGraph>();
  private recentLand = new Map<string, LandFeature[]>();
  private overpassCooldowns = new Map<string, number>();
  private routeElevationHandler: ((points: LatLng[], elevs: RoadElevation[]) => void) | null = null;

  private cancelRequested = false;
  private activePromise: Promise<void> | null = null;
  private activeMode: 'standby' | 'corridor' | 'region' | null = null;
  private syncGeneration = 0;

  private lastStandbyFingerprint: string | null = null;
  private lastCorridorFingerprint: string | null = null;

  private updateState(patch: Partial<KilasMapSyncState>): void {
    kilasMapSyncState.update((prev) => ({ ...prev, ...patch }));
  }

  private cacheBakedTile(tile: BakedAktTile): void {
    this.bakedCache.set(tile.key, tile);
    while (this.bakedCache.size > MAX_BAKED_CACHE_TILES) {
      const oldestKey = this.bakedCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.bakedCache.delete(oldestKey);
    }
  }

  private cacheRecentGraph(key: string, graph: OfflineRoadGraph): void {
    if (this.recentGraphs.has(key)) {
      this.recentGraphs.delete(key);
    }
    this.recentGraphs.set(key, graph);
    while (this.recentGraphs.size > MAX_RECENT_GRAPHS) {
      const oldestKey = this.recentGraphs.keys().next().value;
      if (oldestKey === undefined) break;
      this.recentGraphs.delete(oldestKey);
    }
  }

  setRouteElevationHandler(
    cb: ((points: LatLng[], elevs: RoadElevation[]) => void) | null
  ): void {
    this.routeElevationHandler = cb;
  }

  async inferElevationsForRoute(points: LatLng[]): Promise<RoadElevation[] | null> {
    if (!points || points.length < 2) return null;

    const graphsById = new Map<string, OfflineRoadGraph>();
    for (const g of this.recentGraphs.values()) {
      graphsById.set(g.id, g);
    }

    const probePoints: LatLng[] = [points[0]];
    if (points.length > 2) {
      probePoints.push(points[Math.floor(points.length / 2)]);
    }
    for (const pt of probePoints) {
      const packGraph = await offlineMapPackService.findGraphForPoint(pt).catch(() => null);
      if (packGraph) {
        this.cacheRecentGraph(packGraph.id, packGraph);
        graphsById.set(packGraph.id, packGraph);
      }
    }

    const graphs = Array.from(graphsById.values());
    if (graphs.length === 0) return null;

    return inferRouteSegmentElevations(points, graphs);
  }

  private hydratePreviewFromBaked(tiles: BakedAktTile[], maxCount?: number): void {
    if (tiles.length === 0) return;
    const currentFlat = get(flatMapTiles);
    const decoded: DecodedAktTile[] = [];
    const limit = maxCount !== undefined ? Math.min(tiles.length, maxCount) : tiles.length;
    for (let i = 0; i < limit; i++) {
      const t = tiles[i];
      if (currentFlat.has(t.key)) continue;
      const parsed = decodeAktTile(t.tx, t.ty, t.bytes);
      if (parsed) decoded.push(parsed);
    }
    if (decoded.length > 0) {
      mergeFlatMapTiles(decoded);
    }
  }

  private async fetchOverpassRoadGraph(
    south: number,
    west: number,
    north: number,
    east: number
  ): Promise<OfflineRoadGraph | null> {
    if (typeof navigator === 'undefined' || !navigator.onLine) {
      return null;
    }

    const s = Math.max(-85, Math.min(85, south));
    const w = Math.max(-180, Math.min(180, west));
    const n = Math.min(85, Math.max(s, Math.min(north, s + MAX_OVERPASS_SPAN_DEG)));
    const e = Math.min(180, Math.max(w, Math.min(east, w + MAX_OVERPASS_SPAN_DEG)));
    if (n <= s || e <= w) return null;

    const bboxKey = `${s.toFixed(3)},${w.toFixed(3)},${n.toFixed(3)},${e.toFixed(3)}`;
    const now = Date.now();
    const lastAttempt = this.overpassCooldowns.get(bboxKey);
    if (lastAttempt !== undefined && now - lastAttempt < OVERPASS_COOLDOWN_MS) {
      return null;
    }
    this.overpassCooldowns.set(bboxKey, now);
    if (this.overpassCooldowns.size > 200) {
      for (const [k, ts] of this.overpassCooldowns) {
        if (now - ts >= OVERPASS_COOLDOWN_MS) {
          this.overpassCooldowns.delete(k);
        }
      }
    }

    const query = `[out:json][timeout:12];(way["highway"~"${OVERPASS_HIGHWAY_REGEX}"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});way["natural"~"water|bay"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});way["waterway"~"river|canal|riverbank"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});way["leisure"~"park|garden|pitch|recreation_ground"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});way["landuse"~"forest|grass|park"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)});way["railway"~"rail|subway|light_rail"](${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}););(._;>;);out body;`;

    for (const endpoint of OVERPASS_ENDPOINTS) {
      if (this.cancelRequested) return null;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 14_000) : null;
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: controller?.signal
        });
        if (!res.ok) continue;
        const json = await res.json();
        const graph = buildGraphFromOverpassJson(json, `overpass_${bboxKey}`, 'Online Overpass Cache');
        this.recentLand.set(bboxKey, extractLandFeaturesFromOverpassJson(json));
        if (this.recentLand.size > MAX_RECENT_GRAPHS) {
          const oldest = this.recentLand.keys().next().value;
          if (oldest !== undefined) this.recentLand.delete(oldest);
        }
        this.cacheRecentGraph(bboxKey, graph);
        return graph;
      } catch {
        // Silent fallback so Minimal 2D continues smoothly offline or on network error.
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }

    return null;
  }

  async bakeAndHydrateTiles(
    targetTiles: Array<{ tx: number; ty: number }>,
    explicitGraph?: OfflineRoadGraph | null,
    allowOnlineFetch = true
  ): Promise<BakedAktTile[]> {
    const orderedTiles = dedupeTiles(targetTiles);
    if (orderedTiles.length === 0) return [];

    const uncached: TileCoord[] = [];
    for (const t of orderedTiles) {
      if (!this.bakedCache.has(tileKey(t.tx, t.ty))) {
        uncached.push(t);
      }
    }

    const stillMissing: TileCoord[] = [];

    if (uncached.length > 0) {
      if (explicitGraph) {
        const bakedMap = bakeTilesFromRoadGraph(explicitGraph, uncached);
        for (const t of uncached) {
          const tile = bakedMap.get(tileKey(t.tx, t.ty));
          if (tile) {
            this.cacheBakedTile(tile);
          } else {
            stillMissing.push(t);
          }
        }
      } else {
        const loadedGraphs: OfflineRoadGraph[] = [];
        const graphGroups = new Map<OfflineRoadGraph, TileCoord[]>();

        for (const t of uncached) {
          if (this.cancelRequested) break;
          const b = tileBounds(t.tx, t.ty);
          const center: LatLng = {
            lat: (b.minLat + b.maxLat) * 0.5,
            lng: (b.minLng + b.maxLng) * 0.5
          };

          let matched = loadedGraphs.find((g) => isPointInBounds(center.lat, center.lng, g.bounds)) ?? null;
          if (!matched) {
            matched = await offlineMapPackService.findGraphForPoint(center);
            if (matched) {
              this.cacheRecentGraph(matched.id, matched);
              if (!loadedGraphs.includes(matched)) {
                loadedGraphs.push(matched);
              }
            }
          }

          if (matched) {
            let list = graphGroups.get(matched);
            if (!list) {
              list = [];
              graphGroups.set(matched, list);
            }
            list.push(t);
          } else {
            stillMissing.push(t);
          }
        }

        for (const [graph, subset] of graphGroups) {
          if (this.cancelRequested) break;
          const bakedMap = bakeTilesFromRoadGraph(graph, subset);
          for (const t of subset) {
            const tile = bakedMap.get(tileKey(t.tx, t.ty));
            if (tile) {
              this.cacheBakedTile(tile);
            } else {
              stillMissing.push(t);
            }
          }
        }
      }

      if (stillMissing.length > 0 && allowOnlineFetch && !this.cancelRequested) {
        const buckets = new Map<string, TileCoord[]>();
        for (const t of stillMissing) {
          const bx = Math.floor(t.tx / TILES_PER_OVERPASS_BUCKET);
          const by = Math.floor(t.ty / TILES_PER_OVERPASS_BUCKET);
          const bk = `${bx},${by}`;
          let list = buckets.get(bk);
          if (!list) {
            list = [];
            buckets.set(bk, list);
          }
          list.push(t);
        }

        for (const subset of buckets.values()) {
          if (this.cancelRequested) break;
          let minLat = Infinity;
          let minLng = Infinity;
          let maxLat = -Infinity;
          let maxLng = -Infinity;
          for (const t of subset) {
            const b = tileBounds(t.tx, t.ty);
            if (b.minLat < minLat) minLat = b.minLat;
            if (b.minLng < minLng) minLng = b.minLng;
            if (b.maxLat > maxLat) maxLat = b.maxLat;
            if (b.maxLng > maxLng) maxLng = b.maxLng;
          }

          if (get(kilasMapSyncState).isSyncing) {
            this.updateState({ phase: 'fetching' });
          }
          const graph = await this.fetchOverpassRoadGraph(minLat, minLng, maxLat, maxLng);
          if (get(kilasMapSyncState).isSyncing && !this.cancelRequested) {
            this.updateState({ phase: 'baking' });
          }
          if (!graph || this.cancelRequested) continue;

          const landKey = graph.id.startsWith('overpass_') ? graph.id.slice('overpass_'.length) : '';
          const landFeatures = landKey ? this.recentLand.get(landKey) : undefined;
          const bakedMap = bakeTilesFromRoadGraph(graph, subset, { landFeatures });
          for (const tile of bakedMap.values()) {
            this.cacheBakedTile(tile);
          }
        }
      }
    }

    const result: BakedAktTile[] = [];
    for (const t of orderedTiles) {
      const cached = this.bakedCache.get(tileKey(t.tx, t.ty));
      if (cached) {
        result.push(cached);
      }
    }
    this.hydratePreviewFromBaked(result);

    return result;
  }

  async uploadTilesToKilas(
    tiles: BakedAktTile[],
    mode: 'standby' | 'corridor' | 'region',
    label: string,
    forceOverwrite = false
  ): Promise<boolean> {
    if (!bleService.isConnected()) {
      this.updateState({
        isSyncing: false,
        phase: 'idle',
        mode: null,
        label
      });
      return false;
    }

    if (tiles.length === 0) {
      this.updateState({
        isSyncing: false,
        phase: 'done',
        mode,
        sentTiles: 0,
        totalTiles: 0,
        skippedTiles: 0,
        label,
        lastError: null
      });
      return true;
    }

    this.updateState({
      isSyncing: true,
      phase: 'querying',
      mode,
      sentTiles: 0,
      totalTiles: tiles.length,
      skippedTiles: 0,
      label,
      lastError: null
    });

    let missingTiles: BakedAktTile[] = [];
    if (forceOverwrite) {
      missingTiles = [...tiles];
    } else {
      for (let offset = 0; offset < tiles.length; offset += QUERY_BATCH_SIZE) {
        if (this.cancelRequested) {
          this.updateState({ isSyncing: false, phase: 'idle', mode: null });
          return false;
        }

        const batch = tiles.slice(offset, offset + QUERY_BATCH_SIZE);
        const queryRes = await bleService.queryMapTiles(
          batch.map((t) => ({ tx: t.tx, ty: t.ty, crc16: tileCrc16(t) }))
        );

        if (this.cancelRequested) {
          this.updateState({ isSyncing: false, phase: 'idle', mode: null });
          return false;
        }

        if (!queryRes) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode,
            lastError: 'Kilas did not respond to tile query'
          });
          return false;
        }

        for (const idx of queryRes.missingIndices) {
          if (idx >= 0 && idx < batch.length) {
            missingTiles.push(batch[idx]);
          }
        }
      }
    }

    const skippedTiles = tiles.length - missingTiles.length;
    const totalTiles = missingTiles.length;
    let sentTiles = 0;

    this.updateState({
      phase: 'uploading',
      sentTiles: 0,
      totalTiles,
      skippedTiles
    });

    if (totalTiles === 0) {
      await bleService.refreshMapStats().catch(() => null);
      this.updateState({
        isSyncing: false,
        phase: 'done',
        mode,
        sentTiles: 0,
        totalTiles: 0,
        skippedTiles,
        lastError: null
      });
      return true;
    }

    for (const tile of missingTiles) {
      if (this.cancelRequested) {
        this.updateState({ isSyncing: false, phase: 'idle', mode: null });
        return false;
      }

      const ok = await bleService.putMapTile(tile.tx, tile.ty, tile.bytes);
      if (this.cancelRequested) {
        this.updateState({ isSyncing: false, phase: 'idle', mode: null });
        return false;
      }

      if (!ok) {
        this.updateState({
          isSyncing: false,
          phase: 'error',
          mode,
          lastError: bleService.isConnected()
            ? `Failed to upload tile ${tile.key}`
            : 'Kilas disconnected during map sync'
        });
        return false;
      }

      sentTiles += 1;
      this.updateState({ sentTiles });
    }

    await bleService.refreshMapStats().catch(() => null);
    this.updateState({
      isSyncing: false,
      phase: 'done',
      mode,
      sentTiles,
      totalTiles,
      skippedTiles,
      lastError: null
    });
    return true;
  }

  cancelSync(): void {
    this.cancelRequested = true;
    if (this.activePromise) {
      this.updateState({ isSyncing: false, phase: 'idle', mode: null });
    }
  }

  resetSyncMemory(): void {
    this.lastStandbyFingerprint = null;
    this.lastCorridorFingerprint = null;
  }

  invalidateBakedCache(): void {
    this.bakedCache.clear();
    this.recentGraphs.clear();
    this.lastStandbyFingerprint = null;
    this.lastCorridorFingerprint = null;
    flatMapTiles.set(new Map());
  }

  private async cancelActiveAndWait(): Promise<void> {
    while (this.activePromise) {
      const pending = this.activePromise;
      this.cancelSync();
      try {
        await pending;
      } catch {
        // Ignore errors from cancelled job
      }
    }
  }

  async syncStandbyPosition(center: LatLng, uploadToKilas: boolean): Promise<void> {
    if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) return;

    const cell = latLngToTile(center.lat, center.lng);
    const fingerprint = `${cell.tx},${cell.ty}:${uploadToKilas ? 'ble' : 'local'}`;
    if (fingerprint === this.lastStandbyFingerprint) return;

    if (this.activeMode === 'region') {
      return;
    }

    if (this.activeMode === 'standby' || this.activeMode === 'corridor') {
      await this.cancelActiveAndWait();
    }

    const gen = ++this.syncGeneration;
    this.cancelRequested = false;
    this.activeMode = 'standby';
    this.lastStandbyFingerprint = fingerprint;

    const run = (async () => {
      try {
        const label = 'Local 555m map';
        this.updateState({
          isSyncing: true,
          phase: 'baking',
          mode: 'standby',
          sentTiles: 0,
          totalTiles: 0,
          skippedTiles: 0,
          label,
          lastError: null
        });

        const tiles = selectStandbyTiles(center, 1);
        const baked = await this.bakeAndHydrateTiles(tiles, undefined, true);
        if (this.cancelRequested || gen !== this.syncGeneration) {
          this.lastStandbyFingerprint = null;
          return;
        }

        if (uploadToKilas && bleService.isConnected()) {
          const uploaded = await this.uploadTilesToKilas(baked, 'standby', label);
          if (!uploaded && (this.cancelRequested || !bleService.isConnected())) {
            this.lastStandbyFingerprint = null;
          }
        } else {
          this.updateState({
            isSyncing: false,
            phase: 'done',
            mode: 'standby',
            sentTiles: 0,
            totalTiles: 0,
            skippedTiles: baked.length,
            label,
            lastError: null
          });
        }
      } catch (err) {
        this.lastStandbyFingerprint = null;
        if (gen === this.syncGeneration) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode: 'standby',
            lastError: err instanceof Error ? err.message : 'Standby map sync failed'
          });
        }
      } finally {
        if (gen === this.syncGeneration) {
          this.activeMode = null;
          this.activePromise = null;
        }
      }
    })();

    this.activePromise = run;
    await run;
  }

  async syncRouteCorridor(
    routePoints: LatLng[],
    uploadToKilas: boolean,
    onRouteElevationsInferred?: (points: LatLng[], elevs: RoadElevation[]) => void
  ): Promise<void> {
    if (!routePoints || routePoints.length < 2) return;

    const fingerprint = buildCorridorFingerprint(routePoints, uploadToKilas);
    if (fingerprint === this.lastCorridorFingerprint) return;

    if (this.activeMode === 'region') {
      return;
    }

    if (this.activeMode === 'standby' || this.activeMode === 'corridor') {
      await this.cancelActiveAndWait();
    }

    const gen = ++this.syncGeneration;
    this.cancelRequested = false;
    this.activeMode = 'corridor';
    this.lastCorridorFingerprint = fingerprint;

    const run = (async () => {
      try {
        const label = 'Route corridor';
        this.updateState({
          isSyncing: true,
          phase: 'baking',
          mode: 'corridor',
          sentTiles: 0,
          totalTiles: 0,
          skippedTiles: 0,
          label,
          lastError: null
        });

        const tiles = selectCorridorTiles(routePoints, 1, 450);
        const baked = await this.bakeAndHydrateTiles(tiles, undefined, true);
        if (this.cancelRequested || gen !== this.syncGeneration) {
          this.lastCorridorFingerprint = null;
          return;
        }

        const elevHandler = onRouteElevationsInferred ?? this.routeElevationHandler;
        if (elevHandler) {
          const elevs = await this.inferElevationsForRoute(routePoints);
          if (this.cancelRequested || gen !== this.syncGeneration) {
            this.lastCorridorFingerprint = null;
            return;
          }
          if (elevs) {
            elevHandler(routePoints, elevs);
          }
        }

        if (uploadToKilas && bleService.isConnected()) {
          const uploaded = await this.uploadTilesToKilas(baked, 'corridor', label);
          if (!uploaded && (this.cancelRequested || !bleService.isConnected())) {
            this.lastCorridorFingerprint = null;
          }
        } else {
          this.updateState({
            isSyncing: false,
            phase: 'done',
            mode: 'corridor',
            sentTiles: 0,
            totalTiles: 0,
            skippedTiles: baked.length,
            label,
            lastError: null
          });
        }
      } catch (err) {
        this.lastCorridorFingerprint = null;
        if (gen === this.syncGeneration) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode: 'corridor',
            lastError: err instanceof Error ? err.message : 'Corridor map sync failed'
          });
        }
      } finally {
        if (gen === this.syncGeneration) {
          this.activeMode = null;
          this.activePromise = null;
        }
      }
    })();

    this.activePromise = run;
    await run;
  }

  async syncOfflinePackToKilas(
    packId: string,
    opts?: { forceOverwrite?: boolean }
  ): Promise<boolean> {
    await this.cancelActiveAndWait();

    const gen = ++this.syncGeneration;
    this.cancelRequested = false;
    this.activeMode = 'region';

    let success = false;
    const run = (async () => {
      try {
        this.updateState({
          isSyncing: true,
          phase: 'baking',
          mode: 'region',
          sentTiles: 0,
          totalTiles: 0,
          skippedTiles: 0,
          label: 'Loading offline road graph...',
          lastError: null
        });

        const graph = await offlineMapPackService.loadRoadGraph(packId);
        if (this.cancelRequested || gen !== this.syncGeneration) return;

        if (!graph) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode: 'region',
            label: '',
            lastError: 'Offline road graph not found'
          });
          return;
        }

        const [minLat, minLng, maxLat, maxLng] = graph.bounds;
        if (
          !Number.isFinite(minLat) ||
          !Number.isFinite(minLng) ||
          !Number.isFinite(maxLat) ||
          !Number.isFinite(maxLng) ||
          maxLat <= minLat ||
          maxLng <= minLng
        ) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode: 'region',
            label: graph.name,
            lastError: 'Offline road graph has invalid bounds'
          });
          return;
        }
        const minTile = latLngToTile(minLat, minLng);
        const maxTile = latLngToTile(maxLat, maxLng);
        const centerTile = latLngToTile((minLat + maxLat) * 0.5, (minLng + maxLng) * 0.5);

        const allTiles: TileCoord[] = [];
        for (let tx = minTile.tx; tx <= maxTile.tx; tx++) {
          for (let ty = minTile.ty; ty <= maxTile.ty; ty++) {
            allTiles.push({ tx, ty });
          }
        }

        allTiles.sort((a, b) => {
          const da = (a.tx - centerTile.tx) ** 2 + (a.ty - centerTile.ty) ** 2;
          const db = (b.tx - centerTile.tx) ** 2 + (b.ty - centerTile.ty) ** 2;
          return da - db;
        });

        const cappedTiles = allTiles.slice(0, MAX_REGION_TILES);
        const bakedMap = bakeTilesFromRoadGraph(graph, cappedTiles);
        const bakedList: BakedAktTile[] = [];
        for (const t of cappedTiles) {
          const tile = bakedMap.get(tileKey(t.tx, t.ty));
          if (tile) {
            this.cacheBakedTile(tile);
            bakedList.push(tile);
          }
        }

        this.hydratePreviewFromBaked(bakedList, MAX_REGION_PREVIEW_TILES);

        if (this.cancelRequested || gen !== this.syncGeneration) return;

        if (!bleService.isConnected()) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode: 'region',
            label: graph.name,
            lastError: 'Kilas is not connected'
          });
          return;
        }

        success = await this.uploadTilesToKilas(
          bakedList,
          'region',
          graph.name,
          Boolean(opts?.forceOverwrite)
        );
      } catch (err) {
        if (gen === this.syncGeneration) {
          this.updateState({
            isSyncing: false,
            phase: 'error',
            mode: 'region',
            lastError: err instanceof Error ? err.message : 'Offline region sync failed'
          });
        }
      } finally {
        if (gen === this.syncGeneration) {
          this.activeMode = null;
          this.activePromise = null;
        }
      }
    })();

    this.activePromise = run;
    await run;
    return success;
  }
}

export const kilasMapSyncService = new KilasMapSyncService();
