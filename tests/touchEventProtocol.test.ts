import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, TouchGestureCode, HARDWARE_DISPLAY_TYPES } from '../src/lib/engine/BlePacketProtocol';
import { GeoMath } from '../src/lib/engine/GeoMath';
import type { LatLng } from '../src/lib/engine/types';

describe('Touchscreen Protocol & Look-Ahead Scrubber Tests', () => {
  test('should encode Touch Event packet with Opcode 0xBB', () => {
    const packet = BlePacketProtocol.encodeTouchEvent(TouchGestureCode.SINGLE_TAP, 120, 120);
    assert.equal(packet.length, 6);
    assert.equal(packet[0], 0xBB);
    assert.equal(packet[1], TouchGestureCode.SINGLE_TAP);
    assert.equal(packet[2], 0x00);
    assert.equal(packet[3], 0x78); // 120
    assert.equal(packet[4], 0x00);
    assert.equal(packet[5], 0x78); // 120
  });

  test('should decode Single Tap touch event (Toggle TBT card)', () => {
    const raw = new Uint8Array([0xBB, 0x01, 0x00, 0x78, 0x00, 0x78]);
    const event = BlePacketProtocol.decodeTouchEvent(raw);
    assert.ok(event);
    assert.equal(event.gesture, TouchGestureCode.SINGLE_TAP);
    assert.equal(event.x, 120);
    assert.equal(event.y, 120);
  });

  test('should decode Double Tap touch event (Instant Re-Center)', () => {
    const raw = new Uint8Array([0xBB, 0x02, 0x00, 0x64, 0x00, 0x64]);
    const event = BlePacketProtocol.decodeTouchEvent(raw);
    assert.ok(event);
    assert.equal(event.gesture, TouchGestureCode.DOUBLE_TAP);
  });

  test('should decode Swipe Up and Swipe Down touch events (Look-Ahead Scrubbing)', () => {
    const swipeUp = new Uint8Array([0xBB, 0x05, 0x00, 0x50, 0x00, 0x50]);
    const upEvent = BlePacketProtocol.decodeTouchEvent(swipeUp);
    assert.ok(upEvent);
    assert.equal(upEvent.gesture, TouchGestureCode.SWIPE_UP);

    const swipeDown = new Uint8Array([0xBB, 0x06, 0x00, 0x50, 0x00, 0x50]);
    const downEvent = BlePacketProtocol.decodeTouchEvent(swipeDown);
    assert.ok(downEvent);
    assert.equal(downEvent.gesture, TouchGestureCode.SWIPE_DOWN);
  });

  test('should return null for malformed touch packets', () => {
    assert.equal(BlePacketProtocol.decodeTouchEvent(new Uint8Array([])), null);
    assert.equal(BlePacketProtocol.decodeTouchEvent(new Uint8Array([0xFF, 0x01])), null);
  });

  test('should verify GC9A01_TOUCH hardware descriptor has hasTouch = true', () => {
    const desc = HARDWARE_DISPLAY_TYPES[0x03];
    assert.ok(desc);
    assert.equal(desc.displayType, 'GC9A01_TOUCH');
    assert.equal(desc.shape, 'circle');
    assert.equal(desc.diameter, 240);
    assert.equal(desc.hasTouch, true);
  });

  test('should compute Look-Ahead coordinates and forward bearing along route', () => {
    // 3 points roughly 100m apart going North
    const origin: LatLng = { lat: -6.2000, lng: 106.8000 };
    const p1: LatLng = GeoMath.offsetCoordinate(origin, 100, 0); // 100m North
    const p2: LatLng = GeoMath.offsetCoordinate(p1, 100, 0);     // 200m North
    const p3: LatLng = GeoMath.offsetCoordinate(p2, 100, 90);    // 300m East

    const points = [origin, p1, p2, p3];

    // Look ahead 150m from start (should land midway between p1 and p2)
    const lookAhead150 = GeoMath.findLookAheadPosition(points, 0, 150);
    assert.ok(lookAhead150);
    assert.ok(lookAhead150.location.lat > origin.lat);
    assert.ok(Math.abs(lookAhead150.bearing - 0) < 5); // Bearing North

    // Look ahead 250m from start (should land between p2 and p3 heading East)
    const lookAhead250 = GeoMath.findLookAheadPosition(points, 0, 250);
    assert.ok(lookAhead250);
    assert.ok(Math.abs(lookAhead250.bearing - 90) < 5); // Bearing East

    // Look ahead beyond end of route (should cap at destination)
    const lookAheadBeyond = GeoMath.findLookAheadPosition(points, 0, 1000);
    assert.ok(lookAheadBeyond);
    assert.equal(lookAheadBeyond.location.lat, p3.lat);
    assert.equal(lookAheadBeyond.location.lng, p3.lng);
  });
});
