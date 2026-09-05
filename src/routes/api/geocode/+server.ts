import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { checkGeocodeRateLimit } from '$lib/server/RateLimiter';

const geocodeCache = new Map<string, any>();

export const GET: RequestHandler = async (event) => {
  const rateLimit = checkGeocodeRateLimit(event);
  if (!rateLimit.allowed && rateLimit.response) {
    return rateLimit.response;
  }

  const { url } = event;
  const q = url.searchParams.get('q');
  if (!q) {
    return json({ error: 'Query parameter q is required' }, { status: 400 });
  }

  if (geocodeCache.has(q)) {
    return json(geocodeCache.get(q));
  }

  try {
    const fetchUrl = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=1`;
    // ponytail: 5s timeout prevents hanging requests on slow reverse DNS/geocoding
    const response = await fetch(fetchUrl, {
      headers: { 'User-Agent': 'Arahin-HUD-SvelteKit/1.0' },
      signal: AbortSignal.timeout(5000)
    });
    const data = await response.json();
    geocodeCache.set(q, data);
    return json(data);
  } catch (err: any) {
    return json({ error: err.message }, { status: 500 });
  }
};
