import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { checkReverseGeocodeRateLimit } from '$lib/server/RateLimiter';

const reverseGeocodeCache = new Map<string, string>();

export const GET: RequestHandler = async (event) => {
  const rateLimit = checkReverseGeocodeRateLimit(event);
  if (!rateLimit.allowed && rateLimit.response) {
    return rateLimit.response;
  }

  const { url } = event;
  const latStr = url.searchParams.get('lat');
  const lngStr = url.searchParams.get('lng');

  if (!latStr || !lngStr) {
    return json({ error: 'lat and lng parameters are required' }, { status: 400 });
  }

  const lat = parseFloat(latStr);
  const lng = parseFloat(lngStr);
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;

  if (reverseGeocodeCache.has(key)) {
    return json({ name: reverseGeocodeCache.get(key) });
  }

  try {
    const fetchUrl = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=14&addressdetails=1`;
    // ponytail: 5s timeout prevents hanging reverse geocoding queries
    const response = await fetch(fetchUrl, {
      headers: { 'User-Agent': 'Arahin-HUD-SvelteKit/1.0' },
      signal: AbortSignal.timeout(5000)
    });

    if (response.ok) {
      const data = await response.json();
      if (data && data.address) {
        const addr = data.address;
        const main =
          addr.road ||
          addr.suburb ||
          addr.neighbourhood ||
          addr.village ||
          addr.commercial ||
          addr.amenity ||
          addr.building ||
          'Location';
        const secondary =
          addr.city ||
          addr.town ||
          addr.county ||
          addr.state_district ||
          addr.state ||
          '';
        const result = secondary ? `${main}, ${secondary}` : (data.display_name || '').split(',').slice(0, 2).join(',');
        reverseGeocodeCache.set(key, result);
        return json({ name: result });
      }
    }
  } catch (err: any) {
    return json({ error: err.message }, { status: 500 });
  }

  const fallback = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  reverseGeocodeCache.set(key, fallback);
  return json({ name: fallback });
};
