import { json, type RequestEvent } from '@sveltejs/kit';

export interface RateLimitConfig {
  /**
   * Maximum allowed requests within the time window.
   */
  maxRequests: number;
  /**
   * Window duration in milliseconds (default: 60,000 ms / 1 minute).
   */
  windowMs: number;
  /**
   * Optional custom identifier prefix (e.g. 'route', 'geocode').
   */
  prefix?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetSeconds: number;
  response?: Response;
}

/**
 * High-performance sliding-window in-memory rate limiter.
 * Tracks timestamps of client requests within a rolling time window.
 */
export class SlidingWindowRateLimiter {
  private requests = new Map<string, number[]>();
  private lastCleanup = Date.now();
  private cleanupIntervalMs = 60_000; // 1 minute cleanup sweep

  constructor(private defaultConfig: RateLimitConfig) {}

  /**
   * Checks if a request from the given client key is allowed.
   */
  public check(clientKey: string, customConfig?: Partial<RateLimitConfig>): RateLimitResult {
    const now = Date.now();
    this.maybeCleanup(now);

    const maxRequests = customConfig?.maxRequests ?? this.defaultConfig.maxRequests;
    const windowMs = customConfig?.windowMs ?? this.defaultConfig.windowMs;
    const prefix = customConfig?.prefix ?? this.defaultConfig.prefix ?? 'default';
    const key = `${prefix}:${clientKey}`;

    const windowStart = now - windowMs;
    const timestamps = this.requests.get(key) || [];

    // Filter out timestamps outside the current rolling window
    const validTimestamps = timestamps.filter((t) => t > windowStart);

    if (validTimestamps.length >= maxRequests) {
      const oldestValid = validTimestamps[0];
      const resetMs = oldestValid + windowMs - now;
      const resetSeconds = Math.max(1, Math.ceil(resetMs / 1000));

      const headers = new Headers({
        'Retry-After': String(resetSeconds),
        'X-RateLimit-Limit': String(maxRequests),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(Math.ceil((now + resetMs) / 1000))
      });

      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        resetSeconds,
        response: json(
          {
            error: 'Rate limit exceeded. Please wait a moment before trying again.',
            retryAfterSeconds: resetSeconds
          },
          {
            status: 429,
            headers
          }
        )
      };
    }

    // Record this request
    validTimestamps.push(now);
    this.requests.set(key, validTimestamps);

    const remaining = Math.max(0, maxRequests - validTimestamps.length);
    const resetSeconds = Math.ceil(windowMs / 1000);

    return {
      allowed: true,
      limit: maxRequests,
      remaining,
      resetSeconds
    };
  }

  /**
   * Resets all tracked records (useful for unit tests).
   */
  public reset(): void {
    this.requests.clear();
    this.lastCleanup = Date.now();
  }

  /**
   * Periodic sweep to prune inactive client keys and prevent memory leaks.
   */
  private maybeCleanup(now: number): void {
    if (now - this.lastCleanup < this.cleanupIntervalMs) {
      return;
    }
    this.lastCleanup = now;
    const defaultWindow = this.defaultConfig.windowMs;

    for (const [key, timestamps] of this.requests.entries()) {
      const active = timestamps.filter((t) => now - t < defaultWindow);
      if (active.length === 0) {
        this.requests.delete(key);
      } else {
        this.requests.set(key, active);
      }
    }
  }
}

/**
 * Extracts a reliable client IP address from a SvelteKit RequestEvent.
 */
export function getClientIp(event: RequestEvent): string {
  try {
    const cfIp = event.request.headers.get('cf-connecting-ip');
    if (cfIp) return cfIp.trim();

    const xForwardedFor = event.request.headers.get('x-forwarded-for');
    if (xForwardedFor) {
      return xForwardedFor.split(',')[0].trim();
    }

    const clientAddr = event.getClientAddress?.();
    if (clientAddr) return clientAddr.trim();
  } catch {
    // Fallback in test environments or unsupported runtimes
  }
  return '127.0.0.1';
}

// ---------------------------------------------------------------------------
// Pre-configured Rate Limiters for SvelteKit API Endpoints
// Configured with generous limits for riders while protecting commercial quotas
// ---------------------------------------------------------------------------

// Route Calculation: 30 requests / minute per IP
export const routeRateLimiter = new SlidingWindowRateLimiter({
  maxRequests: 30,
  windowMs: 60_000,
  prefix: 'route'
});

// Geocoding Search: 40 requests / minute per IP
export const geocodeRateLimiter = new SlidingWindowRateLimiter({
  maxRequests: 40,
  windowMs: 60_000,
  prefix: 'geocode'
});

// Reverse Geocoding: 60 requests / minute per IP
export const reverseGeocodeRateLimiter = new SlidingWindowRateLimiter({
  maxRequests: 60,
  windowMs: 60_000,
  prefix: 'rev-geocode'
});

/**
 * Quick helper for checking Route API rate limits in endpoint handlers.
 */
export function checkRouteRateLimit(event: RequestEvent): RateLimitResult {
  const ip = getClientIp(event);
  return routeRateLimiter.check(ip);
}

/**
 * Quick helper for checking Geocode API rate limits in endpoint handlers.
 */
export function checkGeocodeRateLimit(event: RequestEvent): RateLimitResult {
  const ip = getClientIp(event);
  return geocodeRateLimiter.check(ip);
}

/**
 * Quick helper for checking Reverse Geocode API rate limits in endpoint handlers.
 */
export function checkReverseGeocodeRateLimit(event: RequestEvent): RateLimitResult {
  const ip = getClientIp(event);
  return reverseGeocodeRateLimiter.check(ip);
}
