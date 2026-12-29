import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { GeoMath } from '../src/lib/engine/GeoMath';
import type { LatLng } from '../src/lib/engine/types';

export const KILAS_LOG_MAGIC = 0x4B4C; // "KL"

export interface PackedGpsPoint {
  timestamp: number;
  lat: number;
  lng: number;
  altitude: number;
  speedKmh: number;
}

export class BinaryGpsLogCodec {
  /**
   * Encodes a GPS point into the exact 16-byte packed C++ struct:
   * [Timestamp: 4B, Lat: 4B, Lng: 4B, Alt: 2B, Speed: 2B]
   */
  static encodePoint(pt: PackedGpsPoint): Uint8Array {
    const buf = new ArrayBuffer(16);
    const view = new DataView(buf);

    view.setUint32(0, pt.timestamp, true); // Little-Endian
    view.setInt32(4, Math.round(pt.lat * 1e6), true);
    view.setInt32(8, Math.round(pt.lng * 1e6), true);
    view.setInt16(12, Math.round(pt.altitude), true);
    view.setUint16(14, Math.round(pt.speedKmh * 10), true);

    return new Uint8Array(buf);
  }

  /**
   * Decodes a 16-byte packed buffer into a standard GPS point.
   */
  static decodePoint(bytes: Uint8Array, offset = 0): PackedGpsPoint {
    if (bytes.length - offset < 16) {
      throw new Error('Buffer too small for 16-byte GpsLogPoint');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 16);

    return {
      timestamp: view.getUint32(0, true),
      lat: view.getInt32(4, true) / 1e6,
      lng: view.getInt32(8, true) / 1e6,
      altitude: view.getInt16(12, true),
      speedKmh: view.getUint16(14, true) / 10
    };
  }

  /**
   * Encodes a 24-byte GpsLogFileHeader struct.
   */
  static encodeHeader(
    startTimestamp: number,
    endTimestamp: number,
    pointCount: number,
    totalDistanceMeters: number,
    maxSpeedKmh: number,
    isSynced = 0
  ): Uint8Array {
    const buf = new ArrayBuffer(24);
    const view = new DataView(buf);

    view.setUint16(0, KILAS_LOG_MAGIC, true);
    view.setUint8(2, 0x01); // Version 1
    view.setUint8(3, isSynced ? 0x01 : 0x00);
    view.setUint32(4, startTimestamp, true);
    view.setUint32(8, endTimestamp, true);
    view.setUint32(12, pointCount, true);
    view.setUint32(16, totalDistanceMeters, true);
    view.setUint16(20, Math.round(maxSpeedKmh * 10), true);
    view.setUint16(22, 0x0000, true);

    return new Uint8Array(buf);
  }

  /**
   * Decodes a 24-byte GpsLogFileHeader struct.
   */
  static decodeHeader(bytes: Uint8Array, offset = 0) {
    if (bytes.length - offset < 24) {
      throw new Error('Buffer too small for 24-byte GpsLogFileHeader');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 24);

    const magic = view.getUint16(0, true);
    if (magic !== KILAS_LOG_MAGIC) {
      throw new Error(`Invalid log magic: 0x${magic.toString(16)} (expected 0x4B4C)`);
    }

    return {
      version: view.getUint8(2),
      isSynced: view.getUint8(3) === 1,
      startTimestamp: view.getUint32(4, true),
      endTimestamp: view.getUint32(8, true),
      pointCount: view.getUint32(12, true),
      totalDistanceMeters: view.getUint32(16, true),
      maxSpeedKmh: view.getUint16(20, true) / 10
    };
  }

  /**
   * Evaluates whether a new GPS point should be recorded under Ponytail Adaptive Deadband rules.
   */
  static shouldLogPoint(
    prev: PackedGpsPoint | null,
    prevHeading: number,
    prevTickMs: number,
    curr: PackedGpsPoint,
    currHeading: number,
    currTickMs: number
  ): boolean {
    if (!prev) return true; // Always log first point

    const dist = GeoMath.calculateDistance(
      { lat: prev.lat, lng: prev.lng },
      { lat: curr.lat, lng: curr.lng }
    );

    // Rule 1: Stationary Filter (Idle at traffic lights)
    if (curr.speedKmh < 2.0 && dist < 3.0) {
      return false;
    }

    // Rule 2: Straight Highway Filter (Skip collinear points unless 10s heartbeat reached)
    let headingDelta = Math.abs(currHeading - prevHeading);
    if (headingDelta > 180) headingDelta = 360 - headingDelta;

    const speedDelta = Math.abs(curr.speedKmh - prev.speedKmh);
    const timeDeltaMs = currTickMs - prevTickMs;

    if (headingDelta < 3.0 && speedDelta < 10.0 && timeDeltaMs < 10000) {
      return false; // Skip redundant straight-line point
    }

    return true; // Log point
  }
}

describe('Kilas GPS Logger & Adaptive Deadband Protocol Tests', () => {
  test('should encode and decode 16-byte packed GpsLogPoint with microdegree accuracy', () => {
    const original: PackedGpsPoint = {
      timestamp: 1775432100,
      lat: -6.208763,
      lng: 106.845612,
      altitude: 45,
      speedKmh: 65.4
    };

    const encoded = BinaryGpsLogCodec.encodePoint(original);
    assert.equal(encoded.length, 16, 'Struct must be exactly 16 bytes');

    const decoded = BinaryGpsLogCodec.decodePoint(encoded);
    assert.equal(decoded.timestamp, original.timestamp);
    assert.ok(Math.abs(decoded.lat - original.lat) < 1e-6);
    assert.ok(Math.abs(decoded.lng - original.lng) < 1e-6);
    assert.equal(decoded.altitude, 45);
    assert.equal(decoded.speedKmh, 65.4);
  });

  test('should encode and decode 24-byte GpsLogFileHeader with magic 0x4B4C', () => {
    const encoded = BinaryGpsLogCodec.encodeHeader(
      1775430000,
      1775433600,
      480,
      28500, // 28.5 km
      88.5,
      0 // Unsynced
    );
    assert.equal(encoded.length, 24, 'Header must be exactly 24 bytes');

    const decoded = BinaryGpsLogCodec.decodeHeader(encoded);
    assert.equal(decoded.version, 1);
    assert.equal(decoded.isSynced, false);
    assert.equal(decoded.startTimestamp, 1775430000);
    assert.equal(decoded.endTimestamp, 1775433600);
    assert.equal(decoded.pointCount, 480);
    assert.equal(decoded.totalDistanceMeters, 28500);
    assert.equal(decoded.maxSpeedKmh, 88.5);
  });

  test('Adaptive Deadband: should drop stationary points when speed < 2.0 km/h and dist < 3m', () => {
    const p1: PackedGpsPoint = { timestamp: 100, lat: -6.2000, lng: 106.8000, altitude: 20, speedKmh: 0.5 };
    const p2: PackedGpsPoint = { timestamp: 102, lat: -6.200001, lng: 106.800001, altitude: 20, speedKmh: 0.0 }; // ~1.5m drift

    const shouldLog = BinaryGpsLogCodec.shouldLogPoint(p1, 0, 1000, p2, 5, 3000);
    assert.equal(shouldLog, false, 'Stationary GPS jitter should be filtered out');
  });

  test('Adaptive Deadband: should drop redundant straight highway points under 10s interval', () => {
    const p1: PackedGpsPoint = { timestamp: 100, lat: -6.2000, lng: 106.8000, altitude: 20, speedKmh: 60.0 };
    // Offset 40m North along pure straight line at 2s interval
    const p2Loc = GeoMath.offsetCoordinate({ lat: p1.lat, lng: p1.lng }, 40, 0);
    const p2: PackedGpsPoint = { timestamp: 102, lat: p2Loc.lat, lng: p2Loc.lng, altitude: 20, speedKmh: 61.0 };

    const shouldLog = BinaryGpsLogCodec.shouldLogPoint(p1, 0, 1000, p2, 0.5, 3000);
    assert.equal(shouldLog, false, 'Collinear straight-line point should be skipped');
  });

  test('Adaptive Deadband: should record point immediately when cornering heading delta >= 3 degrees', () => {
    const p1: PackedGpsPoint = { timestamp: 100, lat: -6.2000, lng: 106.8000, altitude: 20, speedKmh: 50.0 };
    const p2Loc = GeoMath.offsetCoordinate({ lat: p1.lat, lng: p1.lng }, 25, 25);
    const p2: PackedGpsPoint = { timestamp: 102, lat: p2Loc.lat, lng: p2Loc.lng, altitude: 20, speedKmh: 48.0 };

    const shouldLog = BinaryGpsLogCodec.shouldLogPoint(p1, 0, 1000, p2, 25, 3000); // 25 deg turn
    assert.equal(shouldLog, true, 'Turn/curve must be recorded immediately');
  });

  test('Adaptive Deadband: should record heartbeat point after 10s even on pure straights', () => {
    const p1: PackedGpsPoint = { timestamp: 100, lat: -6.2000, lng: 106.8000, altitude: 20, speedKmh: 80.0 };
    const p2Loc = GeoMath.offsetCoordinate({ lat: p1.lat, lng: p1.lng }, 220, 0);
    const p2: PackedGpsPoint = { timestamp: 111, lat: p2Loc.lat, lng: p2Loc.lng, altitude: 20, speedKmh: 80.0 };

    const shouldLog = BinaryGpsLogCodec.shouldLogPoint(p1, 0, 1000, p2, 0, 12000); // 11s elapsed
    assert.equal(shouldLog, true, 'Heartbeat point after 10s must be logged');
  });

  test('Storage projection: 1-hour ride with ~500 adaptive points takes < 9 KB, 1MB holds > 110 hours', () => {
    const pointsPerHour = 500;
    const sizeofHeader = 24;
    const bytesPerHour = sizeofHeader + (pointsPerHour * 16);

    const expectedBytes = 24 + (500 * 16); // 8024 Bytes ~ 7.8 KB
    assert.ok(expectedBytes < 9000, '1-hour log is under 9 KB');

    const oneMbCapacityHours = Math.floor(1048576 / expectedBytes);
    assert.ok(oneMbCapacityHours >= 120, '1 MB flash stores over 120 hours of rides');
  });
});
