import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, type TelemetrySyncData } from '../src/lib/engine/BlePacketProtocol';

describe('BLE Telemetry Sync & Log Transfer Protocol Tests', () => {
  it('should encode and decode live Telemetry & Battery Sync packet (Opcode 0x05)', () => {
    const telemetryInput: TelemetrySyncData = {
      phoneBattery: 88,
      hudBattery: 95,
      speedKmh: 64.5,
      tripDistMeters: 14250,
      elapsedSeconds: 1820,
      accuVolts: 14.2,
      clockHour: 14,
      clockMinute: 28
    };

    const packet = BlePacketProtocol.encodeTelemetrySync(telemetryInput);
    assert.equal(packet.length, 18);
    assert.equal(packet[0], 0xFF);
    assert.equal(packet[1], 0x05);
    assert.equal(packet[2], 88); // Phone Battery
    assert.equal(packet[3], 95); // HUD Battery
    assert.equal((packet[4] << 8) | packet[5], 645); // Speed * 10
    assert.equal(((packet[6] << 24) | (packet[7] << 16) | (packet[8] << 8) | packet[9]) >>> 0, 14250);
    assert.equal(((packet[10] << 24) | (packet[11] << 16) | (packet[12] << 8) | packet[13]) >>> 0, 1820);
    assert.equal((packet[14] << 8) | packet[15], 142); // 14.2V * 10
    assert.equal(packet[16], 14); // Hour
    assert.equal(packet[17], 28); // Minute

    const decoded = BlePacketProtocol.decodeTelemetrySync(packet);
    assert.ok(decoded);
    assert.equal(decoded.phoneBattery, 88);
    assert.equal(decoded.hudBattery, 95);
    assert.equal(decoded.speedKmh, 64.5);
    assert.equal(decoded.tripDistMeters, 14250);
    assert.equal(decoded.elapsedSeconds, 1820);
    assert.equal(decoded.accuVolts, 14.2);
    assert.equal(decoded.clockHour, 14);
    assert.equal(decoded.clockMinute, 28);
  });

  it('should encode and decode Track Upload Header packet (Opcode 0xFD 0x01)', () => {
    const routeId = 1042;
    const name = 'Sentul Highland Trail';
    const totalDist = 24500;
    const ptCount = 380;

    const packet = BlePacketProtocol.encodeTrackUploadHeader(routeId, name, totalDist, ptCount);
    assert.equal(packet[0], 0xFD);
    assert.equal(packet[1], 0x01);

    const decoded = BlePacketProtocol.decodeTrackUploadHeader(packet);
    assert.ok(decoded);
    assert.equal(decoded.routeId, 1042);
    assert.equal(decoded.name, 'Sentul Highland Trail');
    assert.equal(decoded.totalDistanceMeters, 24500);
    assert.equal(decoded.pointCount, 380);
  });

  it('should encode and decode Track Point Chunk packet (Opcode 0xFD 0x02)', () => {
    const routeId = 1042;
    const chunkIndex = 3;
    const points = [
      { lat: -6.589123, lng: 106.842345 },
      { lat: -6.589250, lng: 106.842500 },
      { lat: -6.589410, lng: 106.842750 }
    ];

    const packet = BlePacketProtocol.encodeTrackPointChunk(routeId, chunkIndex, points);
    assert.equal(packet[0], 0xFD);
    assert.equal(packet[1], 0x02);
    assert.equal(packet[6], 3); // 3 points

    const decoded = BlePacketProtocol.decodeTrackPointChunk(packet);
    assert.ok(decoded);
    assert.equal(decoded.routeId, 1042);
    assert.equal(decoded.chunkIndex, 3);
    assert.equal(decoded.points.length, 3);
    assert.ok(Math.abs(decoded.points[0].lat - (-6.589123)) < 1e-5);
    assert.ok(Math.abs(decoded.points[0].lng - 106.842345) < 1e-5);
  });

  it('should encode Track Upload Finalize packet (Opcode 0xFD 0x03)', () => {
    const packet = BlePacketProtocol.encodeTrackUploadFinalize(1042);
    assert.equal(packet.length, 4);
    assert.equal(packet[0], 0xFD);
    assert.equal(packet[1], 0x03);
    assert.equal((packet[2] << 8) | packet[3], 1042);
  });

  it('should encode and decode Ride Log Query request and response (Opcode 0xFE 0x01)', () => {
    const req = BlePacketProtocol.encodeQueryLogsRequest();
    assert.deepEqual(req, new Uint8Array([0xFE, 0x01]));

    const mockLogs = [
      {
        filename: 'ride_1728001122.bin',
        startTimestamp: 1728001122,
        pointCount: 450,
        totalDistanceMeters: 18500,
        isSynced: false
      },
      {
        filename: 'ride_1728005566.bin',
        startTimestamp: 1728005566,
        pointCount: 820,
        totalDistanceMeters: 34200,
        isSynced: true
      }
    ];

    // Build raw response byte buffer
    const buf = new Uint8Array(256);
    buf[0] = 0xFE;
    buf[1] = 0x01;
    buf[2] = mockLogs.length;

    let offset = 3;
    const view = new DataView(buf.buffer);
    const encoder = new TextEncoder();

    for (const log of mockLogs) {
      const fnBytes = encoder.encode(log.filename);
      buf[offset++] = fnBytes.length;
      buf.set(fnBytes, offset);
      offset += fnBytes.length;

      view.setUint32(offset, log.startTimestamp, false);
      view.setUint32(offset + 4, log.pointCount, false);
      view.setUint32(offset + 8, log.totalDistanceMeters, false);
      buf[offset + 12] = log.isSynced ? 1 : 0;
      offset += 13;
    }

    const decodedLogs = BlePacketProtocol.decodeQueryLogsResponse(buf.slice(0, offset));
    assert.equal(decodedLogs.length, 2);
    assert.equal(decodedLogs[0].filename, 'ride_1728001122.bin');
    assert.equal(decodedLogs[0].startTimestamp, 1728001122);
    assert.equal(decodedLogs[0].pointCount, 450);
    assert.equal(decodedLogs[0].totalDistanceMeters, 18500);
    assert.equal(decodedLogs[0].isSynced, false);

    assert.equal(decodedLogs[1].filename, 'ride_1728005566.bin');
    assert.equal(decodedLogs[1].isSynced, true);
  });

  it('should encode and decode Read Log Chunk request and response (Opcode 0xFE 0x02)', () => {
    const req = BlePacketProtocol.encodeReadLogChunkRequest('ride_01.bin', 512, 128);
    assert.equal(req[0], 0xFE);
    assert.equal(req[1], 0x02);
    assert.equal(((req[2] << 24) | (req[3] << 16) | (req[4] << 8) | req[5]) >>> 0, 512);

    const chunkData = new Uint8Array([0x12, 0x34, 0x56, 0x78]);
    const resp = BlePacketProtocol.encodeReadLogChunkResponse(512, chunkData);
    const decodedResp = BlePacketProtocol.decodeReadLogChunkResponse(resp);
    assert.ok(decodedResp);
    assert.equal(decodedResp.offset, 512);
    assert.deepEqual(decodedResp.data, chunkData);
  });

  it('should encode Mark Log Synced and Wipe Logs requests', () => {
    const markReq = BlePacketProtocol.encodeMarkLogSyncedRequest('ride_01.bin');
    assert.equal(markReq[0], 0xFE);
    assert.equal(markReq[1], 0x03);

    const wipeReq = BlePacketProtocol.encodeWipeLogsRequest();
    assert.deepEqual(wipeReq, new Uint8Array([0xFE, 0x04]));
  });

  it('should decode 42-byte SavedRouteHeader binary struct from ESP32 Flash', () => {
    const buf = new Uint8Array(42);
    const view = new DataView(buf.buffer);

    view.setUint16(0, 0x5452, true); // Magic 'TR'
    view.setUint16(2, 42, true);     // Route ID
    view.setUint16(4, 150, true);    // Point count
    view.setUint32(6, 12800, true);  // Distance meters

    const nameBytes = new TextEncoder().encode('Merapi Loop Trail');
    buf.set(nameBytes, 10);

    const decoded = BlePacketProtocol.decodeSavedRouteHeader(buf);
    assert.ok(decoded);
    assert.equal(decoded.magic, 0x5452);
    assert.equal(decoded.routeId, 42);
    assert.equal(decoded.pointCount, 150);
    assert.equal(decoded.totalDistanceMeters, 12800);
    assert.equal(decoded.name, 'Merapi Loop Trail');
  });
});
