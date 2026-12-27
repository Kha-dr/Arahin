import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLE_GATT_UUIDS,
  BlePacketProtocol,
  OTA_CMD,
  OTA_RSP,
  OTA_STATUS
} from '../src/lib/engine/BlePacketProtocol';

describe('BLE OTA Protocol Helpers', () => {
  it('exposes OTA GATT UUID and protocol constants', () => {
    assert.equal(BLE_GATT_UUIDS.OTA_CHAR, '19b10006-e8f2-537e-4f6c-d104768a1214');
    assert.deepEqual(OTA_CMD, { BEGIN: 0x01, DATA: 0x02, END: 0x03, ABORT: 0x04 });
    assert.deepEqual(OTA_RSP, { BEGIN_ACK: 0x81, PROGRESS_ACK: 0x82, END_ACK: 0x83, ABORT_ACK: 0x84 });
    assert.deepEqual(OTA_STATUS, {
      OK: 0x00,
      ERR_STATE: 0x01,
      ERR_SIZE: 0x02,
      ERR_SEQ: 0x03,
      ERR_FLASH: 0x04,
      ERR_SHA256: 0x05,
      ERR_FINALIZE: 0x06
    });
  });

  it('encodes OTA BEGIN packet (39 bytes, big-endian size & chunk + 32B sha256)', () => {
    const sha = new Uint8Array(32);
    for (let i = 0; i < 32; i++) sha[i] = i;

    const pkt = BlePacketProtocol.encodeOtaBegin(0x00123456, 480, sha);
    assert.equal(pkt.length, 39);
    assert.equal(pkt[0], OTA_CMD.BEGIN);
    assert.deepEqual(Array.from(pkt.slice(1, 5)), [0x00, 0x12, 0x34, 0x56]);
    assert.deepEqual(Array.from(pkt.slice(5, 7)), [0x01, 0xE0]); // 480 = 0x01E0
    assert.deepEqual(Array.from(pkt.slice(7, 39)), Array.from(sha));
  });

  it('rejects OTA BEGIN when SHA-256 is not 32 bytes', () => {
    assert.throws(() => BlePacketProtocol.encodeOtaBegin(1024, 240, new Uint8Array(16)), RangeError);
    assert.throws(() => BlePacketProtocol.encodeOtaBegin(1024, 240, new Uint8Array(33)), RangeError);
  });

  it('encodes OTA DATA packet with big-endian sequence and payload', () => {
    const payload = new Uint8Array([0xDE, 0xAD, 0xBE, 0xEF]);
    const pkt = BlePacketProtocol.encodeOtaData(0x02AB, payload);
    assert.equal(pkt.length, 7);
    assert.equal(pkt[0], OTA_CMD.DATA);
    assert.equal(pkt[1], 0x02);
    assert.equal(pkt[2], 0xAB);
    assert.deepEqual(Array.from(pkt.slice(3)), [0xDE, 0xAD, 0xBE, 0xEF]);
  });

  it('encodes OTA END and ABORT 1-byte commands', () => {
    assert.deepEqual(Array.from(BlePacketProtocol.encodeOtaEnd()), [0x03]);
    assert.deepEqual(Array.from(BlePacketProtocol.encodeOtaAbort()), [0x04]);
  });

  it('decodes all 4 OTA response types correctly', () => {
    // BEGIN_ACK: [0x81, status=0x00, maxChunk=480 (0x01E0)]
    const beginAck = BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x81, 0x00, 0x01, 0xE0]));
    assert.deepEqual(beginAck, { type: 'begin_ack', status: OTA_STATUS.OK, maxChunk: 480 });

    // PROGRESS_ACK: [0x82, status=0x00, received=0x0010A000 (1089536)]
    const progressAck = BlePacketProtocol.decodeOtaResponse(
      new Uint8Array([0x82, 0x00, 0x00, 0x10, 0xA0, 0x00])
    );
    assert.deepEqual(progressAck, {
      type: 'progress_ack',
      status: OTA_STATUS.OK,
      receivedBytes: 0x0010A000
    });

    // PROGRESS_ACK unsigned u32 high bit test
    const highProgress = BlePacketProtocol.decodeOtaResponse(
      new Uint8Array([0x82, 0x03, 0x80, 0x00, 0x00, 0x01])
    );
    assert.deepEqual(highProgress, {
      type: 'progress_ack',
      status: OTA_STATUS.ERR_SEQ,
      receivedBytes: 0x80000001
    });

    // END_ACK: [0x83, status=0x05 (ERR_SHA256)]
    const endAck = BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x83, 0x05]));
    assert.deepEqual(endAck, { type: 'end_ack', status: OTA_STATUS.ERR_SHA256 });

    // ABORT_ACK: [0x84, status=0x00]
    const abortAck = BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x84, 0x00]));
    assert.deepEqual(abortAck, { type: 'abort_ack', status: OTA_STATUS.OK });
  });

  it('returns null for invalid, truncated, or unknown OTA responses', () => {
    assert.equal(BlePacketProtocol.decodeOtaResponse(new Uint8Array([])), null);
    assert.equal(BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x81])), null);
    assert.equal(BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x81, 0x00, 0x01])), null);
    assert.equal(BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x82, 0x00, 0x00, 0x01, 0x02])), null);
    assert.equal(BlePacketProtocol.decodeOtaResponse(new Uint8Array([0x99, 0x00, 0x00, 0x00])), null);
  });

  it('compares semantic versions accurately', () => {
    assert.equal(BlePacketProtocol.compareSemver('1.0.0', '1.0.0'), 0);
    assert.equal(BlePacketProtocol.compareSemver('v1.2.3', '1.2.3'), 0);
    assert.equal(BlePacketProtocol.compareSemver('1.2', '1.2.0'), 0);
    assert.equal(BlePacketProtocol.compareSemver('1.2.3', '1.2.4'), -1);
    assert.equal(BlePacketProtocol.compareSemver('1.9.0', '1.10.0'), -1);
    assert.equal(BlePacketProtocol.compareSemver('2.0.0', '1.99.99'), 1);
    assert.equal(BlePacketProtocol.compareSemver('1.3.0-beta.1', '1.2.9'), 1);
  });
});
