/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import { build, files, version } from '$service-worker';

const CACHE_NAME = `arahin-cache-${version}`;
const OFFLINE_TILES_CACHE = 'arahin-offline-tiles-v1';
const TILE_CACHE = 'arahin-tiles-v1';
const ASSETS = [...build, ...files];

const sw = self as unknown as ServiceWorkerGlobalScope;

// Precache all build chunks and static assets on install (production only)
sw.addEventListener('install', (event) => {
  sw.skipWaiting();
  if (import.meta.env.DEV) return;

  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS);
    })
  );
});

// Delete old cache versions on activate
sw.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      sw.clients.claim(),
      caches.keys().then((keys) => {
        return Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME && key !== OFFLINE_TILES_CACHE && key !== TILE_CACHE) {
              return caches.delete(key);
            }
          })
        );
      })
    ])
  );
});

// Fetch Strategy:
// - Development: Passthrough (no caching)
// - Static build & assets: Cache First
// - Page Navigation: Network First with Cache Fallback
// - Live API Routes (/api/*): Live Network
sw.addEventListener('fetch', (event) => {
  // Never intercept in development mode
  if (import.meta.env.DEV) return;
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  // Bypass service worker for internal API calls (always live)
  if (url.pathname.startsWith('/api')) {
    return;
  }

  // Check if request is for map tiles (OpenStreetMap)
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    event.respondWith(
      (async () => {
        const offlineCache = await caches.open(OFFLINE_TILES_CACHE);
        const offlineCached = await offlineCache.match(event.request);
        if (offlineCached) return offlineCached;

        const visitedCache = await caches.open(TILE_CACHE);
        try {
          const fresh = await fetch(event.request);
          if (fresh.ok) {
            visitedCache.put(event.request, fresh.clone());
          }
          return fresh;
        } catch {
          // Fallback to previously visited tile or transparent 1x1 png if offline
          const visitedCached = await visitedCache.match(event.request);
          return visitedCached || new Response('', { status: 200, headers: { 'Content-Type': 'image/png' } });
        }
      })()
    );
    return;
  }

  // Only handle same-origin or external assets (fonts / leaflet)
  const isInternal = url.origin === sw.location.origin;
  const isStaticAsset = ASSETS.includes(url.pathname);

  if (!isInternal && !url.hostname.includes('fonts.gstatic.com') && !url.hostname.includes('fonts.googleapis.com') && !url.hostname.includes('unpkg.com')) {
    return;
  }

  // Strategy for static files & build chunks: Cache First
  if (isStaticAsset || url.hostname.includes('fonts.gstatic.com') || url.hostname.includes('fonts.googleapis.com')) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        });
      })
    );
    return;
  }

  // Strategy for HTML page navigations: Network First, Fallback to Cache
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;
        const rootPage = await caches.match('/');
        if (rootPage) return rootPage;
        throw new Error('Offline and not cached');
      })
  );
});
