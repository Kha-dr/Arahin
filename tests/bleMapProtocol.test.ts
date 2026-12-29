import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLE_CHAR_MAP_SYNC_UUID,
  BLE_GATT_UUIDS,
  BlePacketProtocol,
  MAP_SYNC_OP_CLEAR,
  MAP_SYNC_OP_GET_STATS,
  MAP_SYNC_OP_PUT_CHUNK,
  MAP_SYNC_OP_PUT_COMMIT,
  MAP_SYNC_OP_PUT_SINGLE,
  MAP_SYNC_OP_PUT_START,
  MAP_SYNC_OP_QUERY,
  MAP_SYNC_OP_ROUTE_CLEAR,
  MAP_SYNC_OP_ROUTE_PUT_CHUNK,
  MAP_SYNC_OP_ROUTE_PUT_COMMIT,
  MAP_SYNC_OP_ROUTE_PUT_SINGLE,
  MAP_SYNC_OP_ROUTE_PUT_START,
  MAP_SYNC_RSP_QUERY,
  MAP_SYNC_RSP_ROUTE_ACK,
  MAP_SYNC_RSP_STATS,
  MAP_SYNC_RSP_TILE_ACK,
  decodeMapSyncResponse,
  encodeMapClear,
  encodeMapGetStats,
  encodeMapPoseCommand,
  encodeMapPutChunk,
  encodeMapPutCommit,
  encodeMapPutSingle,
  encodeMapPutStart,
  encodeMapQueryTiles,
  encodeRouteClear,
  encodeRoutePutChunk,
  encodeRoutePutCommit,
  encodeRoutePutSingle,
  encodeRoutePutStart
} from '../src/lib/engine/BlePacketProtocol';

describe('Flat Map BLE Protocol', () => {
  it('exposes MAP_SYNC UUID and opcodes', () => {
    assert.equal(BLE_CHAR_MAP_SYNC_UUID, '19b10007-e8f2-537e-4f6c-d104768a1214');
    assert.equal(BLE_GATT_UUIDS.MAP_SYNC_CHAR, BLE_CHAR_MAP_SYNC_UUID);
    assert.equal(MAP_SYNC_OP_QUERY, 0x01);
    assert.equal(MAP_SYNC_OP_PUT_START, 0x02);
    assert.equal(MAP_SYNC_OP_PUT_CHUNK, 0x03);
    assert.equal(MAP_SYNC_OP_PUT_COMMIT, 0x04);
    assert.equal(MAP_SYNC_OP_PUT_SINGLE, 0x05);
    assert.equal(MAP_SYNC_OP_GET_STATS, 0x06);
    assert.equal(MAP_SYNC_OP_CLEAR, 0x07);
    assert.equal(MAP_SYNC_OP_ROUTE_PUT_START, 0x10);
    assert.equal(MAP_SYNC_OP_ROUTE_PUT_CHUNK, 0x11);
    assert.equal(MAP_SYNC_OP_ROUTE_PUT_COMMIT, 0x12);
    assert.equal(MAP_SYNC_OP_ROUTE_PUT_SINGLE, 0x13);
    assert.equal(MAP_SYNC_OP_ROUTE_CLEAR, 0x14);
    assert.equal(MAP_SYNC_RSP_QUERY, 0x81);
    assert.equal(MAP_SYNC_RSP_TILE_ACK, 0x82);
    assert.equal(MAP_SYNC_RSP_STATS, 0x83);
    assert.equal(MAP_SYNC_RSP_ROUTE_ACK, 0x84);
  });

  it('parses 0xAA byte 10 bit 6 as supportsMapStore (true vs false)', () => {
    const base = [0xAA, 0x04, 0x01, 0xD2, 0x01, 0xD2, 0x02, 0x01, 0x05, 0x00];

    const withMapStore = BlePacketProtocol.decodeHardwareDescriptor(new Uint8Array([...base, 0x47]));
    assert.ok(withMapStore?.capabilities);
    assert.equal(withMapStore.capabilities.supportsColorTheme, true);
    assert.equal(withMapStore.capabilities.supportsBrightness, true);
    assert.equal(withMapStore.capabilities.supportsRotation, true);
    assert.equal(withMapStore.capabilities.supportsMapStore, true);

    const withoutMapStore = BlePacketProtocol.decodeHardwareDescriptor(new Uint8Array([...base, 0x07]));
    assert.ok(withoutMapStore?.capabilities);
    assert.equal(withoutMapStore.capabilities.supportsMapStore, false);
  });

  it('encodes 15-byte 0xFF 0x08 Live Map Pose command with signed lat/lng, wrapped heading, clamped scale, and flags', () => {
    const pkt = encodeMapPoseCommand(-6.2088, 106.8456, -10, 2.5, {
      flatMap: true
    });
    assert.equal(pkt.length, 15);
    assert.equal(pkt[0], 0xFF);
    assert.equal(pkt[1], 0x08);

    const view = new DataView(pkt.buffer);
    assert.equal(view.getInt32(2, true), Math.round(-6.2088 * 1e7));
    assert.equal(view.getInt32(6, true), Math.round(106.8456 * 1e7));
    assert.equal(view.getUint16(10, true), 350);
    assert.equal(view.getUint16(12, true), 250);
    assert.equal(pkt[14], 1); // flatMap (1)

    const clamped = BlePacketProtocol.encodeMapPoseCommand(0, 0, 725, 0.01, {
      flatMap: false
    });
    const clampedView = new DataView(clamped.buffer);
    assert.equal(clampedView.getUint16(10, true), 5);
    assert.equal(clampedView.getUint16(12, true), 10);
    assert.equal(clamped[14], 0); // minimal (0)

    const maxScale = encodeMapPoseCommand(0, 0, 0, 999, {
      flatMap: true
    });
    assert.equal(new DataView(maxScale.buffer).getUint16(12, true), 65535);
    assert.equal(maxScale[14], 1); // flatMap (1)
  });

  it('encodes MAP_SYNC query tiles with 10-byte {tx, ty, crc16} entries and caps batch size at 40', () => {
    const pkt = encodeMapQueryTiles([
      { tx: -1242, ty: 21369, crc16: 0xbeef },
      { tx: 0, ty: -1 }
    ]);
    assert.equal(pkt.length, 2 + 2 * 10);
    assert.equal(pkt[0], MAP_SYNC_OP_QUERY);
    assert.equal(pkt[1], 2);
    const view = new DataView(pkt.buffer);
    assert.equal(view.getInt32(2, true), -1242);
    assert.equal(view.getInt32(6, true), 21369);
    assert.equal(view.getUint16(10, true), 0xbeef);
    assert.equal(view.getInt32(12, true), 0);
    assert.equal(view.getInt32(16, true), -1);
    assert.equal(view.getUint16(20, true), 0);

    const manyTiles = Array.from({ length: 60 }, (_, i) => ({
      tx: i,
      ty: -i,
      crc16: (i * 0x1111) & 0xffff
    }));
    const capped = encodeMapQueryTiles(manyTiles);
    assert.equal(capped[1], 40);
    assert.equal(capped.length, 2 + 40 * 10);
    const capView = new DataView(capped.buffer);
    assert.equal(capView.getUint16(2 + 39 * 10 + 8, true), (39 * 0x1111) & 0xffff);
  });

  it('encodes MAP_SYNC put single, start, chunk, commit, getStats, and clear', () => {
    const payload = new Uint8Array([0x4B, 0x54, 0x01, 0xAA]);
    const single = encodeMapPutSingle(-1242, 21369, payload);
    assert.equal(single.length, 11 + payload.length);
    assert.equal(single[0], MAP_SYNC_OP_PUT_SINGLE);
    const singleView = new DataView(single.buffer);
    assert.equal(singleView.getInt32(1, true), -1242);
    assert.equal(singleView.getInt32(5, true), 21369);
    assert.equal(singleView.getUint16(9, true), payload.length);
    assert.deepEqual(Array.from(single.slice(11)), Array.from(payload));

    const start = encodeMapPutStart(-1242, 21369, 2048);
    assert.equal(start.length, 11);
    assert.equal(start[0], MAP_SYNC_OP_PUT_START);
    const startView = new DataView(start.buffer);
    assert.equal(startView.getInt32(1, true), -1242);
    assert.equal(startView.getInt32(5, true), 21369);
    assert.equal(startView.getUint16(9, true), 2048);

    const chunkBytes = new Uint8Array([1, 2, 3, 4, 5]);
    const chunk = encodeMapPutChunk(480, chunkBytes);
    assert.equal(chunk.length, 3 + chunkBytes.length);
    assert.equal(chunk[0], MAP_SYNC_OP_PUT_CHUNK);
    assert.equal(new DataView(chunk.buffer).getUint16(1, true), 480);
    assert.deepEqual(Array.from(chunk.slice(3)), [1, 2, 3, 4, 5]);

    const commit = encodeMapPutCommit(-1242, 21369);
    assert.equal(commit.length, 9);
    assert.equal(commit[0], MAP_SYNC_OP_PUT_COMMIT);
    const commitView = new DataView(commit.buffer);
    assert.equal(commitView.getInt32(1, true), -1242);
    assert.equal(commitView.getInt32(5, true), 21369);

    assert.deepEqual(Array.from(encodeMapGetStats()), [MAP_SYNC_OP_GET_STATS]);
    assert.deepEqual(Array.from(encodeMapClear()), [MAP_SYNC_OP_CLEAR]);
  });

  it('decodes 0x81 query_result, 0x82 tile_ack, and 0x83 stats responses', () => {
    // 0x81 with count=10 -> bitmaskBytes=2, total=13 bytes, placed at non-zero subarray offset
    const backing = new Uint8Array(20);
    const qBuf = backing.subarray(3, 16);
    const qView = new DataView(qBuf.buffer, qBuf.byteOffset, qBuf.byteLength);
    qBuf[0] = MAP_SYNC_RSP_QUERY;
    qBuf[1] = 10;
    qBuf[2] = 0b10100101;
    qBuf[3] = 0b00000010;
    qBuf[4] = 1; // backend=SD
    qView.setUint32(5, 1234, true);
    qView.setUint32(9, 524288, true);

    const qRes = decodeMapSyncResponse(qBuf);
    assert.deepEqual(qRes, {
      type: 'query_result',
      count: 10,
      cachedBitmask: new Uint8Array([0b10100101, 0b00000010]),
      backend: 1,
      cachedTiles: 1234,
      freeKb: 524288
    });

    // 0x82 tile_ack (19 bytes)
    const ackBuf = new Uint8Array(19);
    const ackView = new DataView(ackBuf.buffer);
    ackBuf[0] = MAP_SYNC_RSP_TILE_ACK;
    ackBuf[1] = 0;
    ackView.setInt32(2, -1242, true);
    ackView.setInt32(6, 21369, true);
    ackBuf[10] = 2; // backend=Flash
    ackView.setUint32(11, 42, true);
    ackView.setUint32(15, 3800, true);

    assert.deepEqual(decodeMapSyncResponse(ackBuf), {
      type: 'tile_ack',
      status: 0,
      tx: -1242,
      ty: 21369,
      backend: 2,
      cachedTiles: 42,
      freeKb: 3800
    });

    // 0x83 stats (14 bytes)
    const statsBuf = new Uint8Array(14);
    const statsView = new DataView(statsBuf.buffer);
    statsBuf[0] = MAP_SYNC_RSP_STATS;
    statsBuf[1] = 0; // backend=none
    statsView.setUint32(2, 0, true);
    statsView.setUint32(6, 1024, true);
    statsView.setUint32(10, 4096, true);

    assert.deepEqual(decodeMapSyncResponse(statsBuf), {
      type: 'stats',
      backend: 0,
      cachedTiles: 0,
      freeKb: 1024,
      totalKb: 4096
    });
  });

  it('returns null for truncated, invalid-backend, out-of-range count, or unknown MAP_SYNC responses', () => {
    assert.equal(decodeMapSyncResponse(new Uint8Array([])), null);
    assert.equal(decodeMapSyncResponse(new Uint8Array([0x80, 0x00])), null);
    assert.equal(decodeMapSyncResponse(new Uint8Array([MAP_SYNC_RSP_QUERY, 1, 0x01])), null);
    assert.equal(decodeMapSyncResponse(new Uint8Array([MAP_SYNC_RSP_QUERY, 49, ...new Array(18).fill(0)])), null);
    assert.equal(decodeMapSyncResponse(new Uint8Array([MAP_SYNC_RSP_TILE_ACK, ...new Array(17).fill(0)])), null);
    assert.equal(decodeMapSyncResponse(new Uint8Array([MAP_SYNC_RSP_STATS, ...new Array(12).fill(0)])), null);

    // Invalid backend (> 2)
    const badBackendStats = new Uint8Array(14);
    badBackendStats[0] = MAP_SYNC_RSP_STATS;
    badBackendStats[1] = 3;
    assert.equal(decodeMapSyncResponse(badBackendStats), null);
  });

  it('encodes MAP_SYNC route put start, chunk, commit, single, and clear frames', () => {
    const start = encodeRoutePutStart(0x1234, 1500);
    assert.equal(start.length, 5);
    assert.equal(start[0], MAP_SYNC_OP_ROUTE_PUT_START);
    const startView = new DataView(start.buffer);
    assert.equal(startView.getUint16(1, true), 0x1234);
    assert.equal(startView.getUint16(3, true), 1500);

    const chunkPayload = new Uint8Array([0xAA, 0xBB, 0xCC, 0xDD]);
    const chunk = encodeRoutePutChunk(920, chunkPayload);
    assert.equal(chunk.length, 3 + chunkPayload.length);
    assert.equal(chunk[0], MAP_SYNC_OP_ROUTE_PUT_CHUNK);
    assert.equal(new DataView(chunk.buffer).getUint16(1, true), 920);
    assert.deepEqual(Array.from(chunk.slice(3)), [0xAA, 0xBB, 0xCC, 0xDD]);

    const commit = encodeRoutePutCommit(0x1234);
    assert.equal(commit.length, 3);
    assert.equal(commit[0], MAP_SYNC_OP_ROUTE_PUT_COMMIT);
    assert.equal(new DataView(commit.buffer).getUint16(1, true), 0x1234);

    const singlePayload = new Uint8Array([0x4B, 0x52, 0x01, 0x00, 0x02, 0x00]);
    const single = encodeRoutePutSingle(42, singlePayload);
    assert.equal(single.length, 5 + singlePayload.length);
    assert.equal(single[0], MAP_SYNC_OP_ROUTE_PUT_SINGLE);
    const singleView = new DataView(single.buffer);
    assert.equal(singleView.getUint16(1, true), 42);
    assert.equal(singleView.getUint16(3, true), singlePayload.length);
    assert.deepEqual(Array.from(single.slice(5)), Array.from(singlePayload));

    assert.deepEqual(Array.from(encodeRouteClear()), [MAP_SYNC_OP_ROUTE_CLEAR]);
  });

  it('decodes 0x84 route_ack (6B LE) and rejects truncated route_ack buffers', () => {
    const backing = new Uint8Array(12);
    const ackBuf = backing.subarray(2, 8);
    const view = new DataView(ackBuf.buffer, ackBuf.byteOffset, ackBuf.byteLength);
    ackBuf[0] = MAP_SYNC_RSP_ROUTE_ACK;
    ackBuf[1] = 0;
    view.setUint16(2, 0x0456, true);
    view.setUint16(4, 312, true);

    assert.deepEqual(decodeMapSyncResponse(ackBuf), {
      type: 'route_ack',
      status: 0,
      routeId: 0x0456,
      pointCount: 312
    });

    assert.equal(decodeMapSyncResponse(new Uint8Array([MAP_SYNC_RSP_ROUTE_ACK, 0, 1, 0, 2])), null);
  });
});
