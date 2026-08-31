import { writable } from 'svelte/store';
import type { LatLng, RouteInfo, RouteStep, RoadIntersection } from '../engine/types';

export interface CachedRouteRecord {
  id: string;
  name: string;
  origin: LatLng;
  destination: LatLng;
  originName: string;
  destinationName: string;
  distanceMeters: number;
  durationSeconds: number;
  summary: string;
  source: 'google' | 'osrm' | 'preset' | 'custom';
  points: LatLng[];
  steps?: RouteStep[];
  intersections?: RoadIntersection[];
  savedAt: number;
  isFavorite?: boolean;
}

const DB_NAME = 'arahin_offline_db';
const DB_VERSION = 1;
const STORE_NAME = 'cached_routes';
const MAX_CACHED_ROUTES = 25;

export class OfflineStorageService {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  public isOnline = writable<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  public cachedRoutes = writable<CachedRouteRecord[]>([]);

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.isOnline.set(true));
      window.addEventListener('offline', () => this.isOnline.set(false));
      this.refreshCachedRoutes();
    }
  }

  private async getDB(): Promise<IDBDatabase | null> {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      return null;
    }

    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (e) => {
          const db = (e.target as IDBOpenDBRequest).result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('savedAt', 'savedAt', { unique: false });
            store.createIndex('isFavorite', 'isFavorite', { unique: false });
          }
        };

        req.onsuccess = () => {
          resolve(req.result);
        };

        req.onerror = () => {
          console.warn('[OfflineStorage] Failed to open IndexedDB:', req.error);
          resolve(null);
        };
      });
    }

    return this.dbPromise;
  }

  public generateRouteId(route: RouteInfo): string {
    const oLat = route.origin.lat.toFixed(4);
    const oLng = route.origin.lng.toFixed(4);
    const dLat = route.destination.lat.toFixed(4);
    const dLng = route.destination.lng.toFixed(4);
    return `route_${oLat}_${oLng}_to_${dLat}_${dLng}`;
  }

  public async saveRoute(route: RouteInfo, isFavorite: boolean = false): Promise<CachedRouteRecord | null> {
    if (!route || !route.points || route.points.length === 0) return null;

    const id = this.generateRouteId(route);
    const name = route.summary || `${route.originName || 'Start'} → ${route.destinationName || 'Destination'}`;

    const record: CachedRouteRecord = {
      id,
      name,
      origin: route.origin,
      destination: route.destination,
      originName: route.originName || 'Origin',
      destinationName: route.destinationName || 'Destination',
      distanceMeters: route.distanceMeters,
      durationSeconds: route.durationSeconds,
      summary: route.summary,
      source: route.source,
      points: route.points,
      steps: route.steps,
      intersections: route.intersections,
      savedAt: Date.now(),
      isFavorite
    };

    const db = await this.getDB();
    if (!db) {
      this.saveToLocalStorageFallback(record);
      await this.refreshCachedRoutes();
      return record;
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);

        // Check if existing to preserve favorite status if not explicitly passed
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          if (getReq.result && isFavorite === undefined) {
            record.isFavorite = getReq.result.isFavorite;
          }
          store.put(record);
        };

        tx.oncomplete = async () => {
          await this.pruneOldRoutes();
          await this.refreshCachedRoutes();
          resolve(record);
        };

        tx.onerror = () => {
          console.warn('[OfflineStorage] Error putting route:', tx.error);
          resolve(null);
        };
      } catch (err) {
        console.warn('[OfflineStorage] Transaction error:', err);
        resolve(null);
      }
    });
  }

  public async getAllRoutes(): Promise<CachedRouteRecord[]> {
    const db = await this.getDB();
    if (!db) {
      return this.loadFromLocalStorageFallback();
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();

        req.onsuccess = () => {
          const list: CachedRouteRecord[] = req.result || [];
          list.sort((a, b) => (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0) || b.savedAt - a.savedAt);
          resolve(list);
        };

        req.onerror = () => {
          resolve([]);
        };
      } catch {
        resolve([]);
      }
    });
  }

  public async getRoute(id: string): Promise<CachedRouteRecord | null> {
    const db = await this.getDB();
    if (!db) {
      const list = this.loadFromLocalStorageFallback();
      return list.find((r) => r.id === id) || null;
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(id);

        req.onsuccess = () => {
          resolve(req.result || null);
        };

        req.onerror = () => {
          resolve(null);
        };
      } catch {
        resolve(null);
      }
    });
  }

  public async deleteRoute(id: string): Promise<void> {
    const db = await this.getDB();
    if (!db) {
      const list = this.loadFromLocalStorageFallback().filter((r) => r.id !== id);
      this.writeToLocalStorageFallback(list);
      await this.refreshCachedRoutes();
      return;
    }

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(id);
        tx.oncomplete = async () => {
          await this.refreshCachedRoutes();
          resolve();
        };
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  public async toggleFavorite(id: string): Promise<boolean> {
    const record = await this.getRoute(id);
    if (!record) return false;

    record.isFavorite = !record.isFavorite;
    await this.saveRoute(record as unknown as RouteInfo, record.isFavorite);
    return record.isFavorite;
  }

  public async refreshCachedRoutes(): Promise<void> {
    const routes = await this.getAllRoutes();
    this.cachedRoutes.set(routes);
  }

  public async pruneOldRoutes(): Promise<void> {
    const routes = await this.getAllRoutes();
    if (routes.length <= MAX_CACHED_ROUTES) return;

    // Filter out non-favorite routes that are oldest
    const nonFavorites = routes.filter((r) => !r.isFavorite);
    if (nonFavorites.length > MAX_CACHED_ROUTES) {
      const toDelete = nonFavorites.slice(MAX_CACHED_ROUTES);
      for (const r of toDelete) {
        await this.deleteRoute(r.id);
      }
    }
  }

  // LocalStorage fallback for test environments or legacy WebViews
  private saveToLocalStorageFallback(record: CachedRouteRecord): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const list = this.loadFromLocalStorageFallback();
      const existingIdx = list.findIndex((r) => r.id === record.id);
      if (existingIdx >= 0) {
        list[existingIdx] = record;
      } else {
        list.unshift(record);
      }
      this.writeToLocalStorageFallback(list.slice(0, MAX_CACHED_ROUTES));
    } catch (err) {
      console.warn('[OfflineStorage] localStorage write error:', err);
    }
  }

  private loadFromLocalStorageFallback(): CachedRouteRecord[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem('arahin_cached_routes');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  private writeToLocalStorageFallback(list: CachedRouteRecord[]): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem('arahin_cached_routes', JSON.stringify(list));
    } catch (err) {
      console.warn('[OfflineStorage] localStorage write error:', err);
    }
  }
}

export const offlineStorageService = new OfflineStorageService();
