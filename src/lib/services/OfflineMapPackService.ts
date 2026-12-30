import { writable, type Writable } from 'svelte/store';
import type { RangeResponse, Source } from 'pmtiles';
import type { LatLng } from '../engine/types';
import type { OfflineRoadGraph } from '../engine/OfflineGraphRouter';

export type RoutingMode = 'auto' | 'offline';
export type RoutingProviderMode = RoutingMode;

export interface PmtilesPackMeta {
  id: string;
  name: string;
  fileName: string;
  sizeBytes: number;
  addedAt: number;
}

export interface RoadGraphPackMeta {
  id: string;
  name: string;
  fileName: string;
  sizeBytes: number;
  nodeCount: number;
  edgeCount: number;
  bounds: [number, number, number, number];
  createdAt: number;
  cachedTilesCount?: number;
}

export interface OfflineMapPackState {
  opfsSupported: boolean;
  storagePersisted: boolean;
  routingMode: RoutingProviderMode;
  pmtilesPacks: PmtilesPackMeta[];
  activePmtilesId: string | null;
  graphPacks: RoadGraphPackMeta[];
  isDownloading: boolean;
  downloadProgress: number;
  downloadLabel: string;
  lastError: string | null;
}

interface PersistedIndex {
  routingMode: RoutingProviderMode;
  activePmtilesId: string | null;
  pmtilesPacks: PmtilesPackMeta[];
  graphPacks: RoadGraphPackMeta[];
}

export const OFFLINE_TILES_CACHE_NAME = 'arahin-offline-tiles-v1';

const STORAGE_INDEX_KEY = 'arahin_offline_map_packs_v1';
const PMTILES_DIR = 'arahin-pmtiles';
const GRAPHS_DIR = 'arahin-graphs';
const MAX_CACHED_GRAPHS = 2;
const MAX_OFFLINE_TILES = 600;
const AVG_OFFLINE_TILE_KB = 25;
const MAX_MERCATOR_LAT = 85.05112878;

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter'
];

const VALID_ROUTING_MODES: ReadonlySet<string> = new Set([
  'auto',
  'offline'
]);

function normalizeRoutingMode(mode: unknown): RoutingMode {
  return mode === 'offline' ? 'offline' : 'auto';
}

/**
 * Compute geographic bounding box [south, west, north, east] around a center point.
 */
export function computeBbox(
  center: LatLng,
  radiusKm: number
): [number, number, number, number] {
  const safeRadius = Math.max(0, radiusKm);
  const latDelta = safeRadius / 111.32;
  const cosLat = Math.max(0.01, Math.cos((center.lat * Math.PI) / 180));
  const lngDelta = safeRadius / (111.32 * cosLat);

  const south = Math.max(-90, center.lat - latDelta);
  const north = Math.min(90, center.lat + latDelta);
  const west = Math.max(-180, center.lng - lngDelta);
  const east = Math.min(180, center.lng + lngDelta);

  return [south, west, north, east];
}

function lngToTileX(lng: number, z: number): number {
  const n = 2 ** z;
  const clampedLng = Math.max(-180, Math.min(180, lng));
  const x = Math.floor(((clampedLng + 180) / 360) * n);
  return Math.max(0, Math.min(n - 1, x));
}

function latToTileY(lat: number, z: number): number {
  const n = 2 ** z;
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return Math.max(0, Math.min(n - 1, y));
}

function enumerateTilesWithMeta(
  bbox: [number, number, number, number],
  minZoom = 11,
  maxZoom = 15
): { tiles: Array<{ z: number; x: number; y: number }>; maxZoomUsed: number } {
  const safeMinZoom = Math.max(0, Math.min(19, Math.floor(minZoom)));
  const safeMaxZoom = Math.max(safeMinZoom, Math.min(19, Math.floor(maxZoom)));
  const [south, west, north, east] = bbox;

  if (
    !Number.isFinite(south) ||
    !Number.isFinite(west) ||
    !Number.isFinite(north) ||
    !Number.isFinite(east) ||
    north < south ||
    east < west
  ) {
    return { tiles: [], maxZoomUsed: safeMinZoom };
  }

  let effectiveMaxZoom = safeMaxZoom;
  while (effectiveMaxZoom > safeMinZoom) {
    let total = 0;
    for (let z = safeMinZoom; z <= effectiveMaxZoom; z++) {
      const xMin = lngToTileX(west, z);
      const xMax = lngToTileX(east, z);
      const yMin = latToTileY(north, z);
      const yMax = latToTileY(south, z);
      total += (xMax - xMin + 1) * (yMax - yMin + 1);
    }
    if (total <= MAX_OFFLINE_TILES) break;
    effectiveMaxZoom--;
  }

  const tiles: Array<{ z: number; x: number; y: number }> = [];
  for (let z = safeMinZoom; z <= effectiveMaxZoom && tiles.length < MAX_OFFLINE_TILES; z++) {
    const xMin = lngToTileX(west, z);
    const xMax = lngToTileX(east, z);
    const yMin = latToTileY(north, z);
    const yMax = latToTileY(south, z);
    for (let x = xMin; x <= xMax && tiles.length < MAX_OFFLINE_TILES; x++) {
      for (let y = yMin; y <= yMax && tiles.length < MAX_OFFLINE_TILES; y++) {
        tiles.push({ z, x, y });
      }
    }
  }

  return { tiles, maxZoomUsed: effectiveMaxZoom };
}

/**
 * Enumerate Web Mercator slippy-map XYZ tiles for a [south, west, north, east] bbox,
 * stepping down maxZoom as needed so total tile count stays capped at 600.
 */
export function enumerateTilesForBbox(
  bbox: [number, number, number, number],
  minZoom = 11,
  maxZoom = 15
): Array<{ z: number; x: number; y: number }> {
  return enumerateTilesWithMeta(bbox, minZoom, maxZoom).tiles;
}

/**
 * Estimate offline tile count, storage footprint (~25 KB/tile), and effective max zoom.
 */
export function estimateOfflineTiles(
  bbox: [number, number, number, number],
  minZoom = 11,
  maxZoom = 15
): { tileCount: number; estMb: number; maxZoomUsed: number } {
  const { tiles, maxZoomUsed } = enumerateTilesWithMeta(bbox, minZoom, maxZoom);
  const tileCount = tiles.length;
  const estMb = Math.round(((tileCount * AVG_OFFLINE_TILE_KB) / 1024) * 100) / 100;
  return { tileCount, estMb, maxZoomUsed };
}

/**
 * Zero-copy OPFS File/Blob PMTiles Source.
 * Slices only the requested byte range without loading the full archive into RAM.
 */
export class OpfsPmtilesSource implements Source {
  private readonly file: Blob;
  private readonly key: string;

  constructor(file: Blob, key?: string) {
    this.file = file;
    const defaultName =
      typeof File !== 'undefined' && file instanceof File ? file.name : 'archive.pmtiles';
    this.key = key ?? `opfs://${defaultName}`;
  }

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const data = await this.file.slice(offset, offset + length).arrayBuffer();
    return { data };
  }
}

function generateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

function createInitialState(): OfflineMapPackState {
  return {
    opfsSupported: false,
    storagePersisted: false,
    routingMode: 'auto',
    pmtilesPacks: [],
    activePmtilesId: null,
    graphPacks: [],
    isDownloading: false,
    downloadProgress: 0,
    downloadLabel: '',
    lastError: null
  };
}

export class OfflineMapPackService {
  public readonly state: Writable<OfflineMapPackState>;
  private currentState: OfflineMapPackState;
  private graphCache = new Map<string, OfflineRoadGraph>();

  constructor() {
    this.currentState = createInitialState();
    this.state = writable<OfflineMapPackState>(this.currentState);
  }

  private updateState(patch: Partial<OfflineMapPackState>): void {
    this.currentState = { ...this.currentState, ...patch };
    this.state.set(this.currentState);
  }

  private isOpfsAvailable(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof navigator.storage !== 'undefined' &&
      typeof navigator.storage.getDirectory === 'function'
    );
  }

  private persistIndex(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const payload: PersistedIndex = {
        routingMode: this.currentState.routingMode,
        activePmtilesId: this.currentState.activePmtilesId,
        pmtilesPacks: this.currentState.pmtilesPacks,
        graphPacks: this.currentState.graphPacks
      };
      localStorage.setItem(STORAGE_INDEX_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or SSR access errors
    }
  }

  private loadIndex(): Partial<PersistedIndex> {
    if (typeof localStorage === 'undefined') return {};
    try {
      const raw = localStorage.getItem(STORAGE_INDEX_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Partial<PersistedIndex>;
      const routingMode: RoutingMode = normalizeRoutingMode(parsed.routingMode);
      const pmtilesPacks = Array.isArray(parsed.pmtilesPacks) ? parsed.pmtilesPacks : [];
      const graphPacks = Array.isArray(parsed.graphPacks) ? parsed.graphPacks : [];
      const activePmtilesId =
        typeof parsed.activePmtilesId === 'string' &&
        pmtilesPacks.some((p) => p.id === parsed.activePmtilesId)
          ? parsed.activePmtilesId
          : null;
      return { routingMode, activePmtilesId, pmtilesPacks, graphPacks };
    } catch {
      return {};
    }
  }

  private async getSubDir(dirName: string, create = true): Promise<FileSystemDirectoryHandle> {
    if (!this.isOpfsAvailable()) {
      throw new Error('Origin Private File System (OPFS) is not supported in this environment.');
    }
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(dirName, { create });
  }

  private async readFileFromOpfs(dirName: string, fileName: string): Promise<File | null> {
    if (!this.isOpfsAvailable()) return null;
    try {
      const dir = await this.getSubDir(dirName, false);
      const handle = await dir.getFileHandle(fileName);
      return await handle.getFile();
    } catch {
      return null;
    }
  }

  private async removeFileFromOpfs(dirName: string, fileName: string): Promise<void> {
    if (!this.isOpfsAvailable()) return;
    try {
      const dir = await this.getSubDir(dirName, false);
      await dir.removeEntry(fileName);
    } catch {
      // Ignore missing entry
    }
  }

  private cacheGraph(id: string, graph: OfflineRoadGraph): void {
    if (this.graphCache.has(id)) {
      this.graphCache.delete(id);
    }
    this.graphCache.set(id, graph);
    if (this.graphCache.size > MAX_CACHED_GRAPHS) {
      const oldestKey = this.graphCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.graphCache.delete(oldestKey);
      }
    }
  }

  async init(): Promise<void> {
    const opfsSupported = this.isOpfsAvailable();
    const saved = this.loadIndex();
    let storagePersisted = false;

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.storage !== 'undefined' &&
      typeof navigator.storage.persist === 'function'
    ) {
      try {
        storagePersisted = await navigator.storage.persist();
      } catch {
        storagePersisted = false;
      }
    }

    this.updateState({
      opfsSupported,
      storagePersisted,
      routingMode: saved.routingMode ?? this.currentState.routingMode,
      activePmtilesId: saved.activePmtilesId ?? null,
      pmtilesPacks: saved.pmtilesPacks ?? [],
      graphPacks: saved.graphPacks ?? [],
      lastError: null
    });
  }

  getRoutingMode(): RoutingMode {
    return this.currentState.routingMode;
  }

  setRoutingMode(mode: RoutingMode): void {
    const normalized = VALID_ROUTING_MODES.has(mode) ? mode : 'auto';
    this.updateState({ routingMode: normalized });
    this.persistIndex();
  }

  setActivePmtiles(id: string | null): void {
    const validId =
      id !== null && this.currentState.pmtilesPacks.some((p) => p.id === id) ? id : null;
    this.updateState({ activePmtilesId: validId });
    this.persistIndex();
  }

  private createProgressThrottler(initialPct: number = 0) {
    let lastTime = Date.now();
    let lastPct = initialPct;
    return (pct: number, label?: string): void => {
      const clamped = Math.min(100, Math.max(0, Math.round(pct)));
      const now = Date.now();
      const isBoundary = (clamped === 0 && lastPct !== 0) || (clamped === 100 && lastPct < 100);
      if (!isBoundary && now - lastTime < 100 && clamped - lastPct < 2) {
        return;
      }
      if (!isBoundary && clamped === lastPct && label === undefined) {
        return;
      }
      lastTime = now;
      lastPct = clamped;
      if (label !== undefined) {
        this.updateState({ downloadProgress: clamped, downloadLabel: label });
      } else {
        this.updateState({ downloadProgress: clamped });
      }
    };
  }

  async importPmtilesFile(file: File): Promise<PmtilesPackMeta> {
    const id = generateId('pmtiles');
    const fileName = `${id}.pmtiles`;
    const name = file.name.replace(/\.pmtiles$/i, '') || 'Offline Map';

    this.updateState({
      isDownloading: true,
      downloadProgress: 0,
      downloadLabel: `Importing ${name}...`,
      lastError: null
    });

    let writableStream: FileSystemWritableFileStream | null = null;
    try {
      const dir = await this.getSubDir(PMTILES_DIR, true);
      const handle = await dir.getFileHandle(fileName, { create: true });
      writableStream = await handle.createWritable();

      let written = 0;
      const total = file.size || 0;
      const reportProgress = this.createProgressThrottler(0);

      if (typeof file.stream === 'function') {
        const reader = file.stream().getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            await writableStream.write(value);
            written += value.byteLength;
            if (total > 0) {
              reportProgress((written / total) * 100);
            }
          }
        }
      } else {
        const buf = await file.arrayBuffer();
        await writableStream.write(buf);
        written = buf.byteLength;
      }

      await writableStream.close();
      writableStream = null;

      const meta: PmtilesPackMeta = {
        id,
        name,
        fileName,
        sizeBytes: written || file.size,
        addedAt: Date.now()
      };

      const pmtilesPacks = [...this.currentState.pmtilesPacks, meta];
      const activePmtilesId = this.currentState.activePmtilesId ?? meta.id;

      this.updateState({
        pmtilesPacks,
        activePmtilesId,
        isDownloading: false,
        downloadProgress: 100,
        downloadLabel: ''
      });
      this.persistIndex();
      return meta;
    } catch (err) {
      if (writableStream) {
        try {
          await writableStream.abort();
        } catch {
          // Ignore abort errors
        }
      }
      await this.removeFileFromOpfs(PMTILES_DIR, fileName);
      const message = err instanceof Error ? err.message : 'Failed to import PMTiles file';
      this.updateState({
        isDownloading: false,
        downloadProgress: 0,
        downloadLabel: '',
        lastError: message
      });
      throw err;
    }
  }

  async downloadPmtilesFromUrl(url: string, name: string): Promise<PmtilesPackMeta> {
    const id = generateId('pmtiles');
    const fileName = `${id}.pmtiles`;
    const packName = name.trim() || 'Offline Map';

    this.updateState({
      isDownloading: true,
      downloadProgress: 0,
      downloadLabel: `Downloading ${packName}...`,
      lastError: null
    });

    let writableStream: FileSystemWritableFileStream | null = null;
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} while downloading PMTiles`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;

      const dir = await this.getSubDir(PMTILES_DIR, true);
      const handle = await dir.getFileHandle(fileName, { create: true });
      writableStream = await handle.createWritable();

      let receivedBytes = 0;
      const reportProgress = this.createProgressThrottler(0);

      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            await writableStream.write(value);
            receivedBytes += value.byteLength;
            if (totalBytes > 0) {
              reportProgress((receivedBytes / totalBytes) * 100);
            }
          }
        }
      } else {
        const buf = await response.arrayBuffer();
        await writableStream.write(buf);
        receivedBytes = buf.byteLength;
      }

      await writableStream.close();
      writableStream = null;

      const meta: PmtilesPackMeta = {
        id,
        name: packName,
        fileName,
        sizeBytes: receivedBytes,
        addedAt: Date.now()
      };

      const pmtilesPacks = [...this.currentState.pmtilesPacks, meta];
      const activePmtilesId = this.currentState.activePmtilesId ?? meta.id;

      this.updateState({
        pmtilesPacks,
        activePmtilesId,
        isDownloading: false,
        downloadProgress: 100,
        downloadLabel: ''
      });
      this.persistIndex();
      return meta;
    } catch (err) {
      if (writableStream) {
        try {
          await writableStream.abort();
        } catch {
          // Ignore abort errors
        }
      }
      await this.removeFileFromOpfs(PMTILES_DIR, fileName);
      const message = err instanceof Error ? err.message : 'Failed to download PMTiles';
      this.updateState({
        isDownloading: false,
        downloadProgress: 0,
        downloadLabel: '',
        lastError: message
      });
      throw err;
    }
  }

  async deletePmtilesPack(id: string): Promise<void> {
    const target = this.currentState.pmtilesPacks.find((p) => p.id === id);
    if (target) {
      await this.removeFileFromOpfs(PMTILES_DIR, target.fileName);
    }

    const pmtilesPacks = this.currentState.pmtilesPacks.filter((p) => p.id !== id);
    const activePmtilesId =
      this.currentState.activePmtilesId === id
        ? (pmtilesPacks[0]?.id ?? null)
        : this.currentState.activePmtilesId;

    this.updateState({ pmtilesPacks, activePmtilesId });
    this.persistIndex();
  }

  async getPmtilesFile(id: string): Promise<File | null> {
    const meta = this.currentState.pmtilesPacks.find((p) => p.id === id);
    if (!meta) return null;
    return this.readFileFromOpfs(PMTILES_DIR, meta.fileName);
  }

  async downloadAreaMapTiles(
    bbox: [number, number, number, number],
    minZoom = 11,
    maxZoom = 15,
    forceRefresh = false
  ): Promise<number> {
    if (typeof caches === 'undefined' || typeof fetch === 'undefined') {
      return 0;
    }

    const tiles = enumerateTilesForBbox(bbox, minZoom, maxZoom);
    if (tiles.length === 0) return 0;

    const manageDownloadingFlag = !this.currentState.isDownloading;
    if (manageDownloadingFlag) {
      this.updateState({
        isDownloading: true,
        downloadProgress: 0,
        downloadLabel: `Caching map visuals (0/${tiles.length} tiles)...`,
        lastError: null
      });
    }

    let cache: Cache;
    try {
      cache = await caches.open(OFFLINE_TILES_CACHE_NAME);
    } catch {
      if (manageDownloadingFlag) {
        this.updateState({
          isDownloading: false,
          downloadProgress: 0,
          downloadLabel: ''
        });
      }
      return 0;
    }

    let nextIndex = 0;
    let processed = 0;
    let cachedCount = 0;
    const concurrency = Math.min(4, tiles.length);
    const reportProgress = this.createProgressThrottler(0);

    const worker = async () => {
      while (nextIndex < tiles.length) {
        const i = nextIndex++;
        const { z, x, y } = tiles[i];
        const url = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
        try {
          const existing = await cache.match(url);
          if (!forceRefresh && existing) {
            cachedCount++;
          } else {
            let refreshed = false;
            try {
              const response = await fetch(url);
              if (response.ok) {
                await cache.put(url, response);
                cachedCount++;
                refreshed = true;
              }
            } catch {
              // Fall back to existing cached response if fetch fails/offline
            }
            if (!refreshed && existing) {
              cachedCount++;
            }
          }
        } catch {
          // Skip individual tile failures so offline/partial networks still cache available tiles
        } finally {
          processed++;
          reportProgress(
            Math.min(99, Math.round((processed / tiles.length) * 100)),
            `Caching map visuals (${processed}/${tiles.length} tiles)...`
          );
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    } finally {
      if (manageDownloadingFlag) {
        this.updateState({
          isDownloading: false,
          downloadProgress: 100,
          downloadLabel: ''
        });
      }
    }

    return cachedCount;
  }

  private async fetchOverpassRoadJson(
    bbox: [number, number, number, number]
  ): Promise<unknown> {
    const [s, w, n, e] = bbox;
    const query = `[out:json][timeout:25];(way["highway"~"motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|track|path"](${s},${w},${n},${e});way["natural"~"water|bay"](${s},${w},${n},${e});way["waterway"~"river|canal|riverbank"](${s},${w},${n},${e});way["leisure"~"park|garden|pitch|recreation_ground"](${s},${w},${n},${e});way["landuse"~"forest|grass|park"](${s},${w},${n},${e});way["railway"~"rail|subway|light_rail"](${s},${w},${n},${e}););(._;>;);out body;`;
    let lastFetchError: Error | null = null;

    for (const endpoint of OVERPASS_ENDPOINTS) {
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
          },
          body: `data=${encodeURIComponent(query)}`
        });
        if (!response.ok) {
          throw new Error(`Overpass HTTP ${response.status}`);
        }
        return await response.json();
      } catch (err) {
        lastFetchError = err instanceof Error ? err : new Error(String(err));
      }
    }

    throw lastFetchError ?? new Error('All Overpass API endpoints failed');
  }

  async downloadAreaRoadGraph(
    center: LatLng,
    radiusKm: number,
    name: string,
    includeMapTiles = false
  ): Promise<RoadGraphPackMeta> {
    const id = generateId('graph');
    const fileName = `${id}.json`;
    const packName = name.trim() || 'Offline Road Graph';
    const bbox = computeBbox(center, radiusKm);

    this.updateState({
      isDownloading: true,
      downloadProgress: 10,
      downloadLabel: `Fetching roads for ${packName}...`,
      lastError: null
    });

    try {
      const overpassJson = await this.fetchOverpassRoadJson(bbox);

      this.updateState({
        downloadProgress: 65,
        downloadLabel: `Compiling road graph for ${packName}...`
      });

      const { buildGraphFromOverpassJson } = await import('../engine/OfflineGraphRouter');
      const graph = buildGraphFromOverpassJson(overpassJson, id, packName);

      this.updateState({
        downloadProgress: 85,
        downloadLabel: `Saving ${packName} to offline storage...`
      });

      const meta = await this.saveRoadGraphToOpfs(graph, fileName);

      if (includeMapTiles) {
        const cachedTilesCount = await this.downloadAreaMapTiles(bbox, 11, 15);
        meta.cachedTilesCount = cachedTilesCount;
        const graphPacks = this.currentState.graphPacks.map((g) =>
          g.id === meta.id ? { ...g, cachedTilesCount } : g
        );
        this.updateState({ graphPacks });
        this.persistIndex();
      }

      this.updateState({
        isDownloading: false,
        downloadProgress: 100,
        downloadLabel: ''
      });
      return meta;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to download road graph';
      this.updateState({
        isDownloading: false,
        downloadProgress: 0,
        downloadLabel: '',
        lastError: message
      });
      throw err;
    }
  }

  async refreshRoadGraphPack(id: string): Promise<RoadGraphPackMeta> {
    const existing = this.currentState.graphPacks.find((g) => g.id === id);
    if (!existing) {
      throw new Error('Offline road graph pack not found');
    }

    const bbox = existing.bounds;

    this.updateState({
      isDownloading: true,
      downloadProgress: 10,
      downloadLabel: `Fetching roads for ${existing.name}...`,
      lastError: null
    });

    try {
      const overpassJson = await this.fetchOverpassRoadJson(bbox);

      this.updateState({
        downloadProgress: 65,
        downloadLabel: `Compiling road graph for ${existing.name}...`
      });

      const { buildGraphFromOverpassJson } = await import('../engine/OfflineGraphRouter');
      const graph = buildGraphFromOverpassJson(overpassJson, existing.id, existing.name);

      this.updateState({
        downloadProgress: 85,
        downloadLabel: `Saving ${existing.name} to offline storage...`
      });

      const meta = await this.saveRoadGraphToOpfs(graph, existing.fileName);

      if ((existing.cachedTilesCount ?? 0) > 0) {
        const cachedTilesCount = await this.downloadAreaMapTiles(bbox, 11, 15, true);
        meta.cachedTilesCount = cachedTilesCount;
        const graphPacks = this.currentState.graphPacks.map((g) =>
          g.id === meta.id ? { ...g, cachedTilesCount } : g
        );
        this.updateState({ graphPacks });
      }

      this.updateState({
        isDownloading: false,
        downloadProgress: 100,
        downloadLabel: ''
      });
      this.persistIndex();
      return meta;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to refresh road graph';
      this.updateState({
        isDownloading: false,
        downloadProgress: 0,
        downloadLabel: '',
        lastError: message
      });
      throw err;
    }
  }

  async importRoadGraphFile(file: File): Promise<RoadGraphPackMeta> {
    const id = generateId('graph');
    const fileName = `${id}.json`;
    const packName = file.name.replace(/\.(geo)?json$/i, '') || 'Imported Road Graph';

    this.updateState({
      isDownloading: true,
      downloadProgress: 15,
      downloadLabel: `Importing ${packName}...`,
      lastError: null
    });

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const lowerName = file.name.toLowerCase();

      let graph: OfflineRoadGraph;

      if (
        lowerName.endsWith('.geojson') ||
        parsed.type === 'FeatureCollection' ||
        parsed.type === 'Feature'
      ) {
        const { buildGraphFromGeoJson } = await import('../engine/OfflineGraphRouter');
        graph = buildGraphFromGeoJson(parsed, id, packName);
      } else if (
        parsed.version === 1 &&
        Array.isArray(parsed.nodes) &&
        Array.isArray(parsed.edges) &&
        Array.isArray(parsed.bounds)
      ) {
        graph = {
          ...(parsed as unknown as OfflineRoadGraph),
          id,
          name: typeof parsed.name === 'string' && parsed.name ? parsed.name : packName,
          createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now()
        };
      } else if (Array.isArray(parsed.elements)) {
        const { buildGraphFromOverpassJson } = await import('../engine/OfflineGraphRouter');
        graph = buildGraphFromOverpassJson(parsed, id, packName);
      } else {
        throw new Error('Unsupported road graph file format. Expected GeoJSON, Overpass JSON, or Arahin graph JSON.');
      }

      this.updateState({
        downloadProgress: 80,
        downloadLabel: `Saving ${packName}...`
      });

      const meta = await this.saveRoadGraphToOpfs(graph, fileName);

      this.updateState({
        isDownloading: false,
        downloadProgress: 100,
        downloadLabel: ''
      });
      return meta;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to import road graph file';
      this.updateState({
        isDownloading: false,
        downloadProgress: 0,
        downloadLabel: '',
        lastError: message
      });
      throw err;
    }
  }

  private async saveRoadGraphToOpfs(
    graph: OfflineRoadGraph,
    fileName: string
  ): Promise<RoadGraphPackMeta> {
    const serialized = JSON.stringify(graph);
    const bytes = new TextEncoder().encode(serialized);

    const dir = await this.getSubDir(GRAPHS_DIR, true);
    const handle = await dir.getFileHandle(fileName, { create: true });
    const writableStream = await handle.createWritable();
    try {
      await writableStream.write(bytes);
      await writableStream.close();
    } catch (err) {
      try {
        await writableStream.abort();
      } catch {
        // Ignore abort errors
      }
      await this.removeFileFromOpfs(GRAPHS_DIR, fileName);
      throw err;
    }

    const meta: RoadGraphPackMeta = {
      id: graph.id,
      name: graph.name,
      fileName,
      sizeBytes: bytes.byteLength,
      nodeCount: Math.floor(graph.nodes.length / 2),
      edgeCount: graph.edges.length,
      bounds: graph.bounds,
      createdAt: graph.createdAt
    };

    this.cacheGraph(graph.id, graph);
    const exists = this.currentState.graphPacks.some((g) => g.id === meta.id);
    const graphPacks = exists
      ? this.currentState.graphPacks.map((g) => (g.id === meta.id ? meta : g))
      : [...this.currentState.graphPacks, meta];
    this.updateState({ graphPacks });
    this.persistIndex();
    return meta;
  }

  async loadRoadGraph(id: string): Promise<OfflineRoadGraph | null> {
    const cached = this.graphCache.get(id);
    if (cached) {
      this.cacheGraph(id, cached);
      return cached;
    }

    const meta = this.currentState.graphPacks.find((g) => g.id === id);
    if (!meta) return null;

    const file = await this.readFileFromOpfs(GRAPHS_DIR, meta.fileName);
    if (!file) return null;

    try {
      const text = await file.text();
      const graph = JSON.parse(text) as OfflineRoadGraph;
      this.cacheGraph(id, graph);
      return graph;
    } catch {
      return null;
    }
  }

  async findGraphForPoint(pt: LatLng): Promise<OfflineRoadGraph | null> {
    const matches = this.currentState.graphPacks.filter((pack) => {
      const [minLat, minLng, maxLat, maxLng] = pack.bounds;
      return pt.lat >= minLat && pt.lat <= maxLat && pt.lng >= minLng && pt.lng <= maxLng;
    });

    if (matches.length === 0) return null;

    // Prefer the most specific (smallest area) matching pack
    matches.sort((a, b) => {
      const areaA = Math.abs(a.bounds[2] - a.bounds[0]) * Math.abs(a.bounds[3] - a.bounds[1]);
      const areaB = Math.abs(b.bounds[2] - b.bounds[0]) * Math.abs(b.bounds[3] - b.bounds[1]);
      return areaA - areaB;
    });

    for (const pack of matches) {
      const loaded = await this.loadRoadGraph(pack.id);
      if (loaded) return loaded;
    }
    return null;
  }

  async deleteRoadGraphPack(id: string): Promise<void> {
    const target = this.currentState.graphPacks.find((g) => g.id === id);
    if (target) {
      await this.removeFileFromOpfs(GRAPHS_DIR, target.fileName);
    }
    this.graphCache.delete(id);
    const graphPacks = this.currentState.graphPacks.filter((g) => g.id !== id);
    this.updateState({ graphPacks });
    this.persistIndex();
  }
}

export const offlineMapPackService = new OfflineMapPackService();
