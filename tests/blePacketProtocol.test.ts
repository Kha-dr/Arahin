import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, MANEUVER_OPCODES } from '../src/lib/engine/BlePacketProtocol';
import type { TbtGuidanceState } from '../src/lib/engine/types';

describe('BlePacketProtocol Tests', () => {
  test('should encode empty state into 5 zero bytes', () => {
    const packet = BlePacketProtocol.encodeTbtPacket(null);
    assert.equal(packet.length, 5);
    assert.deepEqual(Array.from(packet), [0, 0, 0, 0, 0]);
  });

  test('should encode turn right with distance and clean road name into minimal binary packet', () => {
    const state: TbtGuidanceState = {
      currentStep: {
        instruction: 'Turn right onto Jl. Thamrin',
        streetName: 'Turn right onto Jl. Thamrin',
        maneuver: 'TURN_RIGHT',
        location: { lat: -6.2, lng: 106.8 },
        distanceMeters: 500,
        lanes: [
          { directions: ['LEFT'], isRecommended: false },
          { directions: ['STRAIGHT'], isRecommended: false },
          { directions: ['RIGHT'], isRecommended: true }
        ]
      },
      nextStep: null,
      distanceToManeuverMeters: 500,
      stepIndex: 1,
      totalSteps: 2,
      isApproachingManeuver: true,
      showLanes: true
    };

    const packet = BlePacketProtocol.encodeTbtPacket(state);

    // Byte 0: Opcode for TURN_RIGHT (0x03)
    assert.equal(packet[0], MANEUVER_OPCODES.TURN_RIGHT);

    // Bytes 1..2: 500 meters in big-endian (500 = 0x01F4 -> high: 0x01, low: 0xF4)
    assert.equal(packet[1], 0x01);
    assert.equal(packet[2], 0xf4);

    // Byte 3: Lane bitmask (lane 3 is recommended -> bit 2 = 1 -> 0b00000100 = 4)
    assert.equal(packet[3], 0b00000100);

    // Byte 4: Length of clean road name "Jl. Thamrin" (11 bytes)
    assert.equal(packet[4], 11);

    // Bytes 5..: UTF-8 string bytes
    const decoder = new TextDecoder();
    const extractedName = decoder.decode(packet.slice(5));
    assert.equal(extractedName, 'Jl. Thamrin');

    // Total size should be only 16 bytes!
    assert.equal(packet.length, 16);
  });
});
