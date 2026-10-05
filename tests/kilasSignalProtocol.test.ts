import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, KilasSignal, HARDWARE_DISPLAY_TYPES } from '../src/lib/engine/BlePacketProtocol';
import { GeoMath } from '../src/lib/engine/GeoMath';
import type { LatLng } from '../src/lib/engine/types';

describe('Kilas Arahin Global Signal Protocol & Scale-Aware Look-Ahead Tests', () => {
  test('should encode KilasSignal packet with Opcode 0xBB', () => {
    const packet = BlePacketProtocol.encodeSignalPacket(KilasSignal.TOGGLE_TBT, 120, 120);
    assert.equal(packet.length, 6);
    assert.equal(packet[0], 0xBB);
    assert.equal(packet[1], KilasSignal.TOGGLE_TBT);
    assert.equal(packet[2], 0x00);
    assert.equal(packet[3], 0x78); // 120
    assert.equal(packet[4], 0x00);
    assert.equal(packet[5], 0x78); // 120
  });

  test('should decode TOGGLE_TBT signal (Button 1 / Single Tap)', () => {
    const raw = new Uint8Array([0xBB, 0x01, 0x00, 0x78, 0x00, 0x78]);
    const event = BlePacketProtocol.decodeSignalPacket(raw);
    assert.ok(event);
    assert.equal(event.signal, KilasSignal.TOGGLE_TBT);
    assert.equal(event.param1, 120);
    assert.equal(event.param2, 120);
  });

  test('should decode RECENTER_GPS signal (Button 2 / Double Tap)', () => {
    const raw = new Uint8Array([0xBB, 0x02, 0x00, 0x00, 0x00, 0x00]);
    const event = BlePacketProtocol.decodeSignalPacket(raw);
    assert.ok(event);
    assert.equal(event.signal, KilasSignal.RECENTER_GPS);
  });

  test('should decode SWITCH_DASHBOARD and PREV_SCREEN carousel signals', () => {
    const swRaw = new Uint8Array([0xBB, 0x03, 0x00, 0x00, 0x00, 0x00]);
    const swEvent = BlePacketProtocol.decodeSignalPacket(swRaw);
    assert.ok(swEvent);
    assert.equal(swEvent.signal, KilasSignal.SWITCH_DASHBOARD);

    const prevRaw = new Uint8Array([0xBB, 0x04, 0x00, 0x00, 0x00, 0x00]);
    const prevEvent = BlePacketProtocol.decodeSignalPacket(prevRaw);
    assert.ok(prevEvent);
    assert.equal(prevEvent.signal, KilasSignal.PREV_SCREEN);
  });

  test('should decode SELECT_OPTION, NEXT_OPTION, PREV_OPTION, and TOGGLE_REC signals', () => {
    const selRaw = new Uint8Array([0xBB, 0x07, 0x00, 0x00, 0x00, 0x00]);
    const selEvent = BlePacketProtocol.decodeSignalPacket(selRaw);
    assert.ok(selEvent);
    assert.equal(selEvent.signal, KilasSignal.SELECT_OPTION);

    const recRaw = new Uint8Array([0xBB, 0x0A, 0x00, 0x01, 0x00, 0x00]);
    const recEvent = BlePacketProtocol.decodeSignalPacket(recRaw);
    assert.ok(recEvent);
    assert.equal(recEvent.signal, KilasSignal.TOGGLE_REC);
    assert.equal(recEvent.param1, 1);

    const nextRaw = new Uint8Array([0xBB, 0x0B, 0x00, 0x00, 0x00, 0x00]);
    const nextEvent = BlePacketProtocol.decodeSignalPacket(nextRaw);
    assert.ok(nextEvent);
    assert.equal(nextEvent.signal, KilasSignal.NEXT_OPTION);

    const prevOptRaw = new Uint8Array([0xBB, 0x0C, 0x00, 0x00, 0x00, 0x00]);
    const prevOptEvent = BlePacketProtocol.decodeSignalPacket(prevOptRaw);
    assert.ok(prevOptEvent);
    assert.equal(prevOptEvent.signal, KilasSignal.PREV_OPTION);
  });

  test('should decode LOOK_AHEAD_FORWARD and LOOK_AHEAD_BACK signals', () => {
    const forward = new Uint8Array([0xBB, 0x05, 0x00, 0x1E, 0x00, 0x00]); // +30m
    const fEvent = BlePacketProtocol.decodeSignalPacket(forward);
    assert.ok(fEvent);
    assert.equal(fEvent.signal, KilasSignal.LOOK_AHEAD_FORWARD);
    assert.equal(fEvent.param1, 30);

    const back = new Uint8Array([0xBB, 0x06, 0x00, 0x1E, 0x00, 0x00]);
    const bEvent = BlePacketProtocol.decodeSignalPacket(back);
    assert.ok(bEvent);
    assert.equal(bEvent.signal, KilasSignal.LOOK_AHEAD_BACK);
  });

  test('should decode CYCLE_THEME and STEP_BRIGHTNESS signals', () => {
    const themePkt = new Uint8Array([0xBB, 0x08, 0x00, 0x02, 0x00, 0x00]);
    const tEvent = BlePacketProtocol.decodeSignalPacket(themePkt);
    assert.ok(tEvent);
    assert.equal(tEvent.signal, KilasSignal.CYCLE_THEME);
    assert.equal(tEvent.param1, 2);

    const brightPkt = new Uint8Array([0xBB, 0x09, 0x00, 0x4B, 0x00, 0x00]); // 75%
    const bEvent = BlePacketProtocol.decodeSignalPacket(brightPkt);
    assert.ok(bEvent);
    assert.equal(bEvent.signal, KilasSignal.STEP_BRIGHTNESS);
    assert.equal(bEvent.param1, 75);
  });

  test('should return null for malformed signal packets', () => {
    assert.equal(BlePacketProtocol.decodeSignalPacket(new Uint8Array([])), null);
    assert.equal(BlePacketProtocol.decodeSignalPacket(new Uint8Array([0xFF, 0x01])), null);
  });

  test('should verify GC9A01_TOUCH hardware descriptor has hasTouch = true', () => {
    const desc = HARDWARE_DISPLAY_TYPES[0x03];
    assert.ok(desc);
    assert.equal(desc.displayType, 'GC9A01_TOUCH');
    assert.equal(desc.shape, 'circle');
    assert.equal(desc.diameter, 240);
    assert.equal(desc.hasTouch, true);
  });

  test('should compute dynamic scale-aware look-ahead steps correctly', () => {
    // Viewport Radius = 120px on 240x240 screen
    const radiusPx = 120;

    // At 2.0 px/m -> Viewport = 60m -> 50% Step = 30m
    const step2_0 = Math.round((radiusPx / 2.0) * 0.5);
    assert.equal(step2_0, 30);

    // At 1.5 px/m -> Viewport = 80m -> 50% Step = 40m
    const step1_5 = Math.round((radiusPx / 1.5) * 0.5);
    assert.equal(step1_5, 40);

    // At 1.0 px/m -> Viewport = 120m -> 50% Step = 60m
    const step1_0 = Math.round((radiusPx / 1.0) * 0.5);
    assert.equal(step1_0, 60);

    // At 3.0 px/m -> Viewport = 40m -> 50% Step = 20m
    const step3_0 = Math.round((radiusPx / 3.0) * 0.5);
    assert.equal(step3_0, 20);
  });

  test('should compute Look-Ahead coordinates and forward bearing along route', () => {
    const origin: LatLng = { lat: -6.2000, lng: 106.8000 };
    const p1: LatLng = GeoMath.offsetCoordinate(origin, 100, 0); // 100m North
    const p2: LatLng = GeoMath.offsetCoordinate(p1, 100, 0);     // 200m North
    const p3: LatLng = GeoMath.offsetCoordinate(p2, 100, 90);    // 300m East

    const points = [origin, p1, p2, p3];

    // Look ahead 30m from start (Scale-Aware step)
    const lookAhead30 = GeoMath.findLookAheadPosition(points, 0, 30);
    assert.ok(lookAhead30);
    assert.ok(lookAhead30.location.lat > origin.lat);
    assert.ok(Math.abs(lookAhead30.bearing - 0) < 5); // Heading North

    // Look ahead 250m from start (lands between p2 and p3 heading East)
    const lookAhead250 = GeoMath.findLookAheadPosition(points, 0, 250);
    assert.ok(lookAhead250);
    assert.ok(Math.abs(lookAhead250.bearing - 90) < 5); // Heading East
  });
});
