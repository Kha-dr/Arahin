import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AKR_FLAG_APPROACH_LEADIN,
  AKR_FLAG_IS_BREADCRUMB,
  AKR_HEADER_BYTES,
  AKR_MAGIC_0,
  AKR_MAGIC_1,
  AKR_VERSION,
  akrCrc16,
  decodeAkrRoute,
  encodeAkrRoute
} from '../src/lib/engine/KilasRouteCodec';
import { GeoMath } from '../src/lib/engine/GeoMath';
import type { LatLng } from '../src/lib/engine/types';

describe('KilasRouteCodec (.akr v1)', () => {
  it('round-trips a multi-point route within ~1.5m per point with exact header and CRC16', () => {
    const route: LatLng[] = [
      { lat: -6.175392, lng: 106.827153 },
      { lat: -6.176123, lng: 106.829411 },
      { lat: -6.178845, lng: 106.831922 },
      { lat: -6.181234, lng: 106.830105 },
      { lat: -6.184567, lng: 106.834876 }
    ];

    const encoded = encodeAkrRoute(route, { simplifyMeters: 0 });
    assert.equal(encoded.pointCount, route.length);
    assert.equal(encoded.flags, 0);
    assert.equal(encoded.bytes.length, AKR_HEADER_BYTES + (route.length - 1) * 4);

    // Exact 16-byte LE header
    const view = new DataView(encoded.bytes.buffer, encoded.bytes.byteOffset, encoded.bytes.byteLength);
    assert.equal(encoded.bytes[0], AKR_MAGIC_0);
    assert.equal(encoded.bytes[1], AKR_MAGIC_1);
    assert.equal(encoded.bytes[2], AKR_VERSION);
    assert.equal(encoded.bytes[3], 0);
    assert.equal(view.getUint16(4, true), route.length);
    assert.equal(view.getInt32(6, true), Math.round(route[0].lat * 1e7));
    assert.equal(view.getInt32(10, true), Math.round(route[0].lng * 1e7));
    assert.equal(view.getUint16(14, true), akrCrc16(encoded.bytes, AKR_HEADER_BYTES));

    const decoded = decodeAkrRoute(encoded.bytes);
    assert.ok(decoded !== null);
    assert.equal(decoded.pointCount, route.length);
    assert.equal(decoded.flags, 0);
    assert.equal(decoded.points.length, route.length);

    for (let i = 0; i < route.length; i++) {
      const errM = GeoMath.calculateDistance(route[i], decoded.points[i]);
      assert.ok(errM <= 1.5, `point ${i} error ${errM.toFixed(3)}m exceeded 1.5m`);
    }
  });

  it('encodes and decodes isApproachLeadIn (0x01) and isBreadcrumb (0x02) flags', () => {
    const pts: LatLng[] = [
      { lat: -6.2, lng: 106.8 },
      { lat: -6.201, lng: 106.802 }
    ];

    const leadIn = encodeAkrRoute(pts, { isApproachLeadIn: true });
    assert.equal(leadIn.flags, AKR_FLAG_APPROACH_LEADIN);
    assert.equal(leadIn.bytes[3], 0x01);
    assert.equal(decodeAkrRoute(leadIn.bytes)?.flags, 0x01);

    const crumb = encodeAkrRoute(pts, { isBreadcrumb: true });
    assert.equal(crumb.flags, AKR_FLAG_IS_BREADCRUMB);
    assert.equal(crumb.bytes[3], 0x02);
    assert.equal(decodeAkrRoute(crumb.bytes)?.flags, 0x02);

    const both = encodeAkrRoute(pts, { isApproachLeadIn: true, isBreadcrumb: true });
    assert.equal(both.flags, 0x03);
    assert.equal(both.bytes[3], 0x03);
    assert.equal(decodeAkrRoute(both.bytes)?.flags, 0x03);
  });

  it('encodes a 100km curved route without cumulative drift and respects maxPoints', () => {
    const count = 2000;
    const maxPoints = 900;
    const route: LatLng[] = [];
    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      route.push({
        lat: -6.2 + t * 0.9, // ~100km northward
        lng: 106.8 + Math.sin(t * Math.PI * 4) * 0.05
      });
    }

    const encoded = encodeAkrRoute(route, { maxPoints });
    assert.ok(encoded.pointCount <= maxPoints, `pointCount ${encoded.pointCount} > ${maxPoints}`);
    assert.ok(encoded.pointCount >= 2);

    const decoded = decodeAkrRoute(encoded.bytes);
    assert.ok(decoded !== null);
    assert.equal(decoded.pointCount, encoded.pointCount);

    const startErr = GeoMath.calculateDistance(route[0], decoded.points[0]);
    const endErr = GeoMath.calculateDistance(route[route.length - 1], decoded.points[decoded.points.length - 1]);
    assert.ok(startErr <= 2.0, `start error ${startErr.toFixed(3)}m > 2m`);
    assert.ok(endErr <= 2.0, `end error ${endErr.toFixed(3)}m > 2m`);
  });

  it('automatically subdivides >36km straight jumps so int16 deltas never overflow and endpoints match', () => {
    const start: LatLng = { lat: -6.2, lng: 106.8 };
    const end: LatLng = { lat: -5.2, lng: 107.6 }; // ~142km diagonal jump

    const encoded = encodeAkrRoute([start, end]);
    assert.ok(encoded.pointCount > 2, 'expected >36km jump to subdivide into >2 vertices');

    const view = new DataView(encoded.bytes.buffer, encoded.bytes.byteOffset, encoded.bytes.byteLength);
    for (let offset = AKR_HEADER_BYTES; offset < encoded.bytes.length; offset += 4) {
      const dLat = view.getInt16(offset, true);
      const dLng = view.getInt16(offset + 2, true);
      assert.ok(Math.abs(dLat) <= 32767);
      assert.ok(Math.abs(dLng) <= 32767);
    }

    const decoded = decodeAkrRoute(encoded.bytes);
    assert.ok(decoded !== null);
    assert.ok(GeoMath.calculateDistance(start, decoded.points[0]) <= 1.5);
    assert.ok(GeoMath.calculateDistance(end, decoded.points[decoded.points.length - 1]) <= 1.5);
  });

  it('returns null from decodeAkrRoute on CRC16 corruption, bad magic, bad version, or truncated buffer', () => {
    const valid = encodeAkrRoute([
      { lat: -6.2, lng: 106.8 },
      { lat: -6.205, lng: 106.805 },
      { lat: -6.21, lng: 106.81 }
    ]).bytes;

    // CRC16 corruption in payload
    const badPayload = valid.slice();
    badPayload[AKR_HEADER_BYTES] ^= 0x01;
    assert.equal(decodeAkrRoute(badPayload), null);

    // CRC16 corruption in header CRC field
    const badCrc = valid.slice();
    badCrc[14] ^= 0xff;
    assert.equal(decodeAkrRoute(badCrc), null);

    // Bad magic
    const badMagic0 = valid.slice();
    badMagic0[0] = 0x00;
    assert.equal(decodeAkrRoute(badMagic0), null);

    const badMagic1 = valid.slice();
    badMagic1[1] = 0x00;
    assert.equal(decodeAkrRoute(badMagic1), null);

    // Bad version
    const badVersion = valid.slice();
    badVersion[2] = AKR_VERSION + 1;
    assert.equal(decodeAkrRoute(badVersion), null);

    // Truncated buffer (shorter than expected payload and shorter than header)
    assert.equal(decodeAkrRoute(valid.slice(0, valid.length - 1)), null);
    assert.equal(decodeAkrRoute(valid.slice(0, AKR_HEADER_BYTES - 1)), null);
    assert.equal(decodeAkrRoute(new Uint8Array(0)), null);
  });
});
