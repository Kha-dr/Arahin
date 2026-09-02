import type { LatLng } from './types';

export type ResolvedDestination =
  | {
      type: 'coordinates';
      latLng: LatLng;
      originLatLng?: LatLng;
      waypoints?: LatLng[];
      destinationName?: string;
    }
  | { type: 'placeId'; placeId: string }
  | { type: 'query'; query: string };

export class UrlResolver {
  /**
   * Extracts the first URL found in a text string.
   */
  extractUrl(text: string): string | null {
    if (!text) return null;
    const urlPattern = /https?:\/\/[^\s]+/i;
    const match = text.match(urlPattern);
    return match ? match[0] : null;
  }

  /**
   * Fully decodes URL components (handling nested continue=, redirect=, etc.)
   */
  private fullyDecodeUrl(rawUrl: string): string {
    let current = rawUrl;
    for (let i = 0; i < 5; i++) {
      try {
        if (!current.includes('%')) break;
        const next = decodeURIComponent(current);
        if (next === current) break;
        current = next;
      } catch {
        break;
      }
    }
    return current;
  }

  /**
   * Parses coordinates or place info directly from a URL string without network request.
   */
  extractFromUrl(url: string): ResolvedDestination | null {
    if (!url) return null;

    const decodedUrl = this.fullyDecodeUrl(url);

    // Pattern 1: Multi-stop /maps/dir/Point1/Point2/.../Dest (Supports 2 or more stops + data coords)
    const dirMatch = decodedUrl.match(/\/maps\/dir\/([^?#]+)/i);
    if (dirMatch) {
      const rawSegments = dirMatch[1]
        .split('/')
        .filter((s) => s && !s.startsWith('data=') && !s.startsWith('@'));

      const dataCoords = [...decodedUrl.matchAll(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/g)].map((m) => ({
        lat: parseFloat(m[1]),
        lng: parseFloat(m[2])
      }));

      if (rawSegments.length > 0) {
        const parsedSegments = rawSegments.map((seg) => {
          const coordMatch = seg.match(/^(-?\d+\.\d+),(-?\d+\.\d+)$/);
          if (coordMatch) {
            return { lat: parseFloat(coordMatch[1]), lng: parseFloat(coordMatch[2]) };
          }
          const cleanName = decodeURIComponent(seg.replace(/\+/g, ' ')).trim();
          return { name: cleanName };
        });

        const lastSeg = parsedSegments[parsedSegments.length - 1];
        let finalDest: LatLng | null = null;
        let destinationName: string | undefined = undefined;

        if (lastSeg.lat !== undefined && lastSeg.lng !== undefined) {
          finalDest = { lat: lastSeg.lat, lng: lastSeg.lng };
        } else if (dataCoords.length > 0) {
          finalDest = dataCoords[dataCoords.length - 1];
          destinationName = lastSeg.name;
        }

        if (finalDest) {
          let originLatLng: LatLng | undefined = undefined;
          if (parsedSegments.length >= 2) {
            const firstSeg = parsedSegments[0];
            if (firstSeg.lat !== undefined && firstSeg.lng !== undefined) {
              originLatLng = { lat: firstSeg.lat, lng: firstSeg.lng };
            }
          }

          const waypoints: LatLng[] = [];
          for (let i = 1; i < parsedSegments.length - 1; i++) {
            const seg = parsedSegments[i];
            if (seg.lat !== undefined && seg.lng !== undefined) {
              waypoints.push({ lat: seg.lat, lng: seg.lng });
            }
          }

          return {
            type: 'coordinates',
            latLng: finalDest,
            originLatLng,
            waypoints: waypoints.length > 0 ? waypoints : undefined,
            destinationName
          };
        }
      }
    }

    // Pattern 2: Multiple !3d(lat)!4d(lng) matches (e.g. data parameter in Google Directions)
    const dataCoordMatches = [...decodedUrl.matchAll(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/g)];
    if (dataCoordMatches.length >= 2) {
      const orig = dataCoordMatches[0];
      const dest = dataCoordMatches[dataCoordMatches.length - 1];
      const origLat = parseFloat(orig[1]);
      const origLng = parseFloat(orig[2]);
      const destLat = parseFloat(dest[1]);
      const destLng = parseFloat(dest[2]);

      if (!isNaN(destLat) && !isNaN(destLng)) {
        return {
          type: 'coordinates',
          latLng: { lat: destLat, lng: destLng },
          originLatLng: !isNaN(origLat) && !isNaN(origLng) ? { lat: origLat, lng: origLng } : undefined
        };
      }
    } else if (dataCoordMatches.length === 1) {
      const lat = parseFloat(dataCoordMatches[0][1]);
      const lng = parseFloat(dataCoordMatches[0][2]);
      if (!isNaN(lat) && !isNaN(lng)) {
        return { type: 'coordinates', latLng: { lat, lng } };
      }
    }

    // Pattern 3: @lat,lng (Google Maps place coordinate format)
    const atPattern = /@(-?\d+\.\d+),(-?\d+\.\d+)/;
    const atMatch = decodedUrl.match(atPattern);
    if (atMatch) {
      const lat = parseFloat(atMatch[1]);
      const lng = parseFloat(atMatch[2]);
      if (!isNaN(lat) && !isNaN(lng)) {
        return { type: 'coordinates', latLng: { lat, lng } };
      }
    }

    // Pattern 4: query=lat,lng or q=lat,lng
    const queryPattern = /[?&](?:query|q)=(-?\d+\.\d+),(-?\d+\.\d+)/;
    const queryMatch = decodedUrl.match(queryPattern);
    if (queryMatch) {
      const lat = parseFloat(queryMatch[1]);
      const lng = parseFloat(queryMatch[2]);
      if (!isNaN(lat) && !isNaN(lng)) {
        return { type: 'coordinates', latLng: { lat, lng } };
      }
    }

    // Pattern 5: destination=lat,lng or dest=lat,lng or daddr=lat,lng
    const destPattern = /[?&](?:destination|dest|daddr)=(-?\d+\.\d+),(-?\d+\.\d+)/;
    const destMatch = decodedUrl.match(destPattern);
    if (destMatch) {
      const lat = parseFloat(destMatch[1]);
      const lng = parseFloat(destMatch[2]);
      if (!isNaN(lat) && !isNaN(lng)) {
        return { type: 'coordinates', latLng: { lat, lng } };
      }
    }

    // Pattern 6: query_place_id=...
    const placeIdPattern = /[?&]query_place_id=([^&]+)/;
    const placeIdMatch = decodedUrl.match(placeIdPattern);
    if (placeIdMatch) {
      return { type: 'placeId', placeId: placeIdMatch[1] };
    }

    // Pattern 7: !1s(0x...:0x...) (hex place ID in Google Maps URL)
    const dataPlaceIdPattern = /!1s(0x[a-fA-F0-9]+:0x[a-fA-F0-9]+)/;
    const dataPlaceIdMatch = decodedUrl.match(dataPlaceIdPattern);
    if (dataPlaceIdMatch) {
      return { type: 'placeId', placeId: dataPlaceIdMatch[1] };
    }

    // Pattern 8: ChIJ... (Standard Google Place ID format)
    const chijPattern = /(ChIJ[a-zA-Z0-9_-]{23})/;
    const chijMatch = decodedUrl.match(chijPattern);
    if (chijMatch) {
      return { type: 'placeId', placeId: chijMatch[1] };
    }

    // Pattern 9: /maps/place/Name/@lat,lng or /maps/search/query
    const placeNamePattern = /\/maps\/(?:place|search)\/([^/@?]+)/;
    const placeNameMatch = decodedUrl.match(placeNamePattern);
    if (placeNameMatch) {
      const cleanName = placeNameMatch[1].replace(/\+/g, ' ').trim();
      if (cleanName && !cleanName.includes('@')) {
        return { type: 'query', query: cleanName };
      }
    }

    // Pattern 10: q=place+name
    const qTextPattern = /[?&]q=([^&]+)/;
    const qTextMatch = decodedUrl.match(qTextPattern);
    if (qTextMatch) {
      const cleanQuery = decodeURIComponent(qTextMatch[1]).replace(/\+/g, ' ').trim();
      if (cleanQuery && !cleanQuery.includes(',')) {
        return { type: 'query', query: cleanQuery };
      }
    }

    return null;
  }

  /**
   * Resolves a Google Maps shared URL (including short links like maps.app.goo.gl).
   */
  async resolve(urlOrText: string): Promise<ResolvedDestination | null> {
    const rawUrl = this.extractUrl(urlOrText) || urlOrText.trim();
    if (!rawUrl) return null;

    // 1. Try immediate regex extraction without network call
    const immediate = this.extractFromUrl(rawUrl);
    if (immediate && (immediate.type !== 'query' || !rawUrl.startsWith('http'))) {
      return immediate;
    }

    // 2. If it's a URL (especially short links like maps.app.goo.gl or goo.gl/maps), resolve redirect
    if (rawUrl.startsWith('http')) {
      // Strategy A: Unshortener API (unshorten.me)
      try {
        const unshortenUrl = `https://unshorten.me/json/${encodeURIComponent(rawUrl)}`;
        const res = await fetch(unshortenUrl);
        if (res.ok) {
          const data = await res.json();
          if (data && data.resolved_url) {
            const extracted = this.extractFromUrl(data.resolved_url);
            if (extracted) return extracted;
          }
        }
      } catch (err) {
        console.warn('unshorten.me resolution error:', err);
      }

      // Strategy B: AllOrigins JSON proxy fallback
      try {
        const allOriginsUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(rawUrl)}`;
        const res = await fetch(allOriginsUrl);
        if (res.ok) {
          const data = await res.json();
          if (data && data.contents) {
            const extracted = this.extractFromUrl(data.contents);
            if (extracted) return extracted;
          }
        }
      } catch (err) {
        console.warn('AllOrigins proxy error:', err);
      }
    }

    // 3. Fallback: treat as plain address search query
    return { type: 'query', query: urlOrText.trim() };
  }
}
