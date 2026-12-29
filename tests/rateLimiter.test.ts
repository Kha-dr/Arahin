import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  SlidingWindowRateLimiter,
  routeRateLimiter,
  geocodeRateLimiter,
  reverseGeocodeRateLimiter,
  getClientIp,
  checkRouteRateLimit
} from '../src/lib/server/RateLimiter';

describe('SlidingWindowRateLimiter Tests', () => {
  let limiter: SlidingWindowRateLimiter;

  beforeEach(() => {
    limiter = new SlidingWindowRateLimiter({
      maxRequests: 3,
      windowMs: 50, // Short window for testing
      prefix: 'test'
    });
    limiter.reset();
  });

  test('allows requests within the limit', () => {
    const res1 = limiter.check('1.2.3.4');
    assert.equal(res1.allowed, true);
    assert.equal(res1.limit, 3);
    assert.equal(res1.remaining, 2);

    const res2 = limiter.check('1.2.3.4');
    assert.equal(res2.allowed, true);
    assert.equal(res2.remaining, 1);

    const res3 = limiter.check('1.2.3.4');
    assert.equal(res3.allowed, true);
    assert.equal(res3.remaining, 0);
  });

  test('blocks requests exceeding limit with 429 status and headers', async () => {
    limiter.check('1.2.3.4');
    limiter.check('1.2.3.4');
    limiter.check('1.2.3.4');

    const blocked = limiter.check('1.2.3.4');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.response);

    if (blocked.response) {
      assert.equal(blocked.response.status, 429);
      assert.ok(blocked.response.headers.get('Retry-After'));
      assert.equal(blocked.response.headers.get('X-RateLimit-Limit'), '3');
      assert.equal(blocked.response.headers.get('X-RateLimit-Remaining'), '0');

      const body = await blocked.response.json();
      assert.ok(body.error.includes('Rate limit exceeded'));
      assert.ok(body.retryAfterSeconds >= 1);
    }
  });

  test('isolates different IP addresses', () => {
    limiter.check('1.1.1.1');
    limiter.check('1.1.1.1');
    limiter.check('1.1.1.1');

    assert.equal(limiter.check('1.1.1.1').allowed, false);
    
    const res2 = limiter.check('2.2.2.2');
    assert.equal(res2.allowed, true);
    assert.equal(res2.remaining, 2);
  });

  test('allows new requests once sliding window expires', async () => {
    limiter.check('1.2.3.4');
    limiter.check('1.2.3.4');
    limiter.check('1.2.3.4');
    assert.equal(limiter.check('1.2.3.4').allowed, false);

    // Wait for window (50ms) to pass
    await new Promise((r) => setTimeout(r, 60));

    const afterWindow = limiter.check('1.2.3.4');
    assert.equal(afterWindow.allowed, true);
    assert.equal(afterWindow.remaining, 2);
  });
});

describe('getClientIp helper Tests', () => {
  test('extracts IP from cf-connecting-ip header if present', () => {
    const mockEvent: any = {
      request: {
        headers: new Headers({
          'cf-connecting-ip': '203.0.113.195'
        })
      }
    };
    assert.equal(getClientIp(mockEvent), '203.0.113.195');
  });

  test('extracts primary client IP from x-forwarded-for header', () => {
    const mockEvent: any = {
      request: {
        headers: new Headers({
          'x-forwarded-for': '198.51.100.22, 10.0.0.1'
        })
      }
    };
    assert.equal(getClientIp(mockEvent), '198.51.100.22');
  });

  test('falls back to getClientAddress method if available', () => {
    const mockEvent: any = {
      request: { headers: new Headers() },
      getClientAddress: () => '192.0.2.1'
    };
    assert.equal(getClientIp(mockEvent), '192.0.2.1');
  });

  test('defaults to 127.0.0.1 when no IP headers are present', () => {
    const mockEvent: any = {
      request: { headers: new Headers() }
    };
    assert.equal(getClientIp(mockEvent), '127.0.0.1');
  });
});

describe('Endpoint Rate Limiters Tests', () => {
  beforeEach(() => {
    routeRateLimiter.reset();
    geocodeRateLimiter.reset();
    reverseGeocodeRateLimiter.reset();
  });

  test('verifies route rate limiter has expected capacity', () => {
    const mockEvent: any = {
      request: { headers: new Headers({ 'x-forwarded-for': '10.10.10.10' }) }
    };

    const res = checkRouteRateLimit(mockEvent);
    assert.equal(res.allowed, true);
    assert.equal(res.limit, 30);
    assert.equal(res.remaining, 29);
  });
});
