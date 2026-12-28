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

  test('should strip Indonesian "ke" prefix and return pure road name', () => {
    const state: TbtGuidanceState = {
      currentStep: {
        instruction: 'Belok kanan ke Jl. Sudirman',
        streetName: 'ke Jl. Sudirman',
        maneuver: 'TURN_RIGHT',
        location: { lat: -6.2, lng: 106.8 },
        distanceMeters: 250,
      },
      nextStep: null,
      distanceToManeuverMeters: 250,
      stepIndex: 1,
      totalSteps: 2,
      isApproachingManeuver: true,
      showLanes: false
    };

    const packet = BlePacketProtocol.encodeTbtPacket(state);
    const decoder = new TextDecoder();
    const extractedName = decoder.decode(packet.slice(5));
    assert.equal(extractedName, 'Jl. Sudirman');
    // Lane mask should be 0 when showLanes is false
    assert.equal(packet[3], 0);
  });

  test('should encode real road intersections into 4-byte segment vectors', () => {
    const segments = [
      { x1: 120, y1: 120, x2: 80, y2: 120 }, // Left cross-street branch
      { x1: 120, y1: 120, x2: 160, y2: 120 } // Right cross-street branch
    ];

    const packet = BlePacketProtocol.encodeIntersectionsPacket(segments);
    assert.equal(packet.length, 8);
    assert.deepEqual(Array.from(packet), [120, 120, 80, 120, 120, 120, 160, 120]);
  });

  test('should return 0 bytes when no intersections are provided', () => {
    const packet = BlePacketProtocol.encodeIntersectionsPacket(null);
    assert.equal(packet.length, 0);

    const emptyPacket = BlePacketProtocol.encodeIntersectionsPacket([]);
    assert.equal(emptyPacket.length, 0);
  });

  describe('TBT Delta Compression Tests', () => {
    test('initial frame should send full sync with all fields', () => {
      const state: TbtGuidanceState = {
        currentStep: {
          instruction: 'Turn right onto Jl. Thamrin',
          streetName: 'Jl. Thamrin',
          maneuver: 'TURN_RIGHT',
          location: { lat: -6.2, lng: 106.8 },
          distanceMeters: 500,
          lanes: [{ directions: ['RIGHT'], isRecommended: true }]
        },
        nextStep: null,
        distanceToManeuverMeters: 500,
        stepIndex: 1,
        totalSteps: 2,
        isApproachingManeuver: true,
        showLanes: true
      };

      const result = BlePacketProtocol.encodeTbtDeltaPacket(state, null);
      // Byte 0 flags: FULL_SYNC (0x80) | OPCODE (0x01) | DIST (0x02) | LANES (0x04) | ROAD (0x08) = 0x8F
      assert.equal(result.flags, 0x8F);
      assert.equal(result.packet[0], 0x8F);
      assert.ok(result.packet.length > 5);
      assert.ok(result.newState !== null);
    });

    test('subsequent tick with only distance changed should transmit ONLY 3 bytes', () => {
      const state1: TbtGuidanceState = {
        currentStep: {
          instruction: 'Turn right onto Jl. Thamrin',
          streetName: 'Jl. Thamrin',
          maneuver: 'TURN_RIGHT',
          location: { lat: -6.2, lng: 106.8 },
          distanceMeters: 500,
          lanes: [{ directions: ['RIGHT'], isRecommended: true }]
        },
        nextStep: null,
        distanceToManeuverMeters: 500,
        stepIndex: 1,
        totalSteps: 2,
        isApproachingManeuver: true,
        showLanes: true
      };

      const syncResult = BlePacketProtocol.encodeTbtDeltaPacket(state1, null);

      // Next GPS tick: Vehicle moved 20m closer (500m -> 480m), street name & opcode unchanged
      const state2: TbtGuidanceState = {
        ...state1,
        distanceToManeuverMeters: 480
      };

      const deltaResult = BlePacketProtocol.encodeTbtDeltaPacket(state2, syncResult.newState);
      // Flags: HAS_DISTANCE (0x02)
      assert.equal(deltaResult.flags, 0x02);
      // Exactly 3 bytes: [0x02, (480 >> 8), (480 & 0xff)] -> [0x02, 0x01, 0xE0]
      assert.equal(deltaResult.packet.length, 3);
      assert.deepEqual(Array.from(deltaResult.packet), [0x02, 0x01, 0xe0]);
      assert.deepEqual(deltaResult.changedFields, ['DISTANCE']);

      // With alwaysIncludeOpcode=true (live BLE self-healing), opcode is attached (+1 byte)
      const selfHeal = BlePacketProtocol.encodeTbtDeltaPacket(state2, syncResult.newState, false, false, true);
      assert.equal(selfHeal.flags, 0x03);
      assert.deepEqual(Array.from(selfHeal.packet), [0x03, 0x03, 0x01, 0xe0]);
    });

    test('subsequent tick with no change should return 0 bytes', () => {
      const state: TbtGuidanceState = {
        currentStep: {
          instruction: 'Turn right onto Jl. Thamrin',
          streetName: 'Jl. Thamrin',
          maneuver: 'TURN_RIGHT',
          location: { lat: -6.2, lng: 106.8 },
          distanceMeters: 500
        },
        nextStep: null,
        distanceToManeuverMeters: 500,
        stepIndex: 1,
        totalSteps: 2,
        isApproachingManeuver: true,
        showLanes: false
      };

      const syncResult = BlePacketProtocol.encodeTbtDeltaPacket(state, null);
      // Send same state again
      const deltaResult = BlePacketProtocol.encodeTbtDeltaPacket(state, syncResult.newState);
      assert.equal(deltaResult.packet.length, 0);
      assert.equal(deltaResult.flags, 0);
      assert.equal(deltaResult.changedFields.length, 0);
    });
  });

  describe('Single Combined BLE Frame Tests', () => {
    test('should pack Vector (Section A), Intersections (Section B), and TBT (Section C) with 3-byte header', () => {
      const vec = new Uint8Array([120, 120, 120, 100]); // 4 bytes
      const inter = new Uint8Array([120, 120, 80, 120]); // 4 bytes
      const tbt = new Uint8Array([0x02, 0x01, 0xF4]);    // 3 bytes

      const frame = BlePacketProtocol.encodeCombinedFrame(vec, inter, tbt);

      // Header: [LenA, LenB, LenC] = [4, 4, 3]
      assert.equal(frame[0], 4);
      assert.equal(frame[1], 4);
      assert.equal(frame[2], 3);

      // Total length: 3 + 4 + 4 + 3 = 14 bytes
      assert.equal(frame.length, 14);

      // Section A payload at [3..6]
      assert.deepEqual(Array.from(frame.slice(3, 7)), [120, 120, 120, 100]);
      // Section B payload at [7..10]
      assert.deepEqual(Array.from(frame.slice(7, 11)), [120, 120, 80, 120]);
      // Section C payload at [11..13]
      assert.deepEqual(Array.from(frame.slice(11, 14)), [0x02, 0x01, 0xF4]);
    });
  });

  describe('Ultra Binary Compression & Deadband Tests', () => {
    test('should encode road vectors into 4-bit nibble relative delta bytes with ~50% compression', () => {
      // 5 points (10 bytes): (120, 120), (122, 123), (124, 125), (126, 127), (128, 129)
      const absCoords = new Uint8Array([120, 120, 122, 123, 124, 125, 126, 127, 128, 129]);
      const relativeBytes = BlePacketProtocol.encodeRelativeVector(absCoords);

      // 2 bytes for anchor (120, 120) + 4 bytes for 4 delta points = 6 bytes (40% reduction!)
      assert.equal(relativeBytes.length, 6);
      assert.equal(relativeBytes[0], 120);
      assert.equal(relativeBytes[1], 120);

      // Decode back
      const decoded = BlePacketProtocol.decodeRelativeVector(relativeBytes);
      assert.deepEqual(Array.from(decoded), Array.from(absCoords));
    });

    test('should tokenize common road prefixes into 1-byte opcodes', () => {
      const tokenized = BlePacketProtocol.tokenizeRoadName('Jl. Sudirman');
      // 'Jl. ' is tokenized to 0xE0
      assert.equal(tokenized[0], 0xE0);

      const detokenized = BlePacketProtocol.detokenizeRoadName(tokenized);
      assert.equal(detokenized, 'Jl. Sudirman');
    });

    test('should encode 1-byte adaptive distance when distance <= 255m in Ultra mode', () => {
      const state1: TbtGuidanceState = {
        currentStep: {
          instruction: 'Turn right',
          streetName: 'Jl. Thamrin',
          maneuver: 'TURN_RIGHT',
          location: { lat: -6.2, lng: 106.8 },
          distanceMeters: 500
        },
        nextStep: null,
        distanceToManeuverMeters: 500,
        stepIndex: 1,
        totalSteps: 2,
        isApproachingManeuver: true,
        showLanes: false
      };

      const syncResult = BlePacketProtocol.encodeTbtDeltaPacket(state1, null, false, true);

      // Approaching turn: 150m (<= 255m)
      const state2: TbtGuidanceState = {
        ...state1,
        distanceToManeuverMeters: 150
      };

      const deltaResult = BlePacketProtocol.encodeTbtDeltaPacket(state2, syncResult.newState, false, true);
      // Flags: HAS_DISTANCE (0x02) | HAS_DIST_8BIT (0x10) = 0x12
      assert.equal(deltaResult.flags, 0x12);
      // Exactly 2 bytes total! [0x12, 150]
      assert.equal(deltaResult.packet.length, 2);
      assert.deepEqual(Array.from(deltaResult.packet), [0x12, 150]);
    });

    test('should identify spatial deadband within 1.5m and 2 degrees', () => {
      const loc1 = { lat: -6.200000, lng: 106.800000 };
      const loc2 = { lat: -6.200005, lng: 106.800000 }; // ~0.5m displacement

      const isDeadband = BlePacketProtocol.isSpatialDeadband(loc1, loc2, 90, 91, 1.5, 2.0);
      assert.equal(isDeadband, true);

      // Larger movement (5 meters) -> not deadband
      const loc3 = { lat: -6.200050, lng: 106.800000 };
      const isMoving = BlePacketProtocol.isSpatialDeadband(loc1, loc3, 90, 91, 1.5, 2.0);
      assert.equal(isMoving, false);
    });
  });

  describe('Control Command Packet Tests', () => {
    test('should encode brightness command with clamping', () => {
      const cmd1 = BlePacketProtocol.encodeControlBrightness(75);
      assert.deepEqual(Array.from(cmd1), [0xFF, 0x01, 75]);

      const cmdOver = BlePacketProtocol.encodeControlBrightness(150);
      assert.deepEqual(Array.from(cmdOver), [0xFF, 0x01, 100]);

      const cmdUnder = BlePacketProtocol.encodeControlBrightness(-20);
      assert.deepEqual(Array.from(cmdUnder), [0xFF, 0x01, 0]);
    });

    test('should encode color theme commands accurately', () => {
      assert.deepEqual(Array.from(BlePacketProtocol.encodeControlTheme('white')), [0xFF, 0x02, 0x01]);
      assert.deepEqual(Array.from(BlePacketProtocol.encodeControlTheme('cyan')), [0xFF, 0x02, 0x02]);
      assert.deepEqual(Array.from(BlePacketProtocol.encodeControlTheme('amber')), [0xFF, 0x02, 0x03]);
      assert.deepEqual(Array.from(BlePacketProtocol.encodeControlTheme('emerald')), [0xFF, 0x02, 0x04]);
      assert.deepEqual(Array.from(BlePacketProtocol.encodeControlTheme('monochrome')), [0xFF, 0x02, 0x05]);
    });

    test('should encode road width control command with clamping', () => {
      const cmd = BlePacketProtocol.encodeControlRoadWidth(10);
      assert.deepEqual(Array.from(cmd), [0xFF, 0x03, 10]);

      const cmdMax = BlePacketProtocol.encodeControlRoadWidth(50);
      assert.deepEqual(Array.from(cmdMax), [0xFF, 0x03, 30]);
    });

    test('should encode HUD view control command (0x06) with 8th tiltDeg byte', () => {
      const cmd3d = BlePacketProtocol.encodeControlHudView({
        riderY240: 154,
        arrowSizePx: 14,
        bleCompression: true,
        showTurnByTurn: true,
        showGhostRoads: true,
        is3D: true,
        headingDeg: 270,
        ghostRoadStyle: 'outline',
        displayRotation: 90,
        tiltAngle: 52
      });
      assert.equal(cmd3d.length, 8);
      assert.equal(cmd3d[0], 0xFF);
      assert.equal(cmd3d[1], 0x06);
      assert.equal(cmd3d[2], 154);
      assert.equal(cmd3d[3], 14);
      assert.equal(cmd3d[4], 1 | 2 | 4 | 8 | (1 << 4) | (1 << 6));
      assert.equal((cmd3d[5] << 8) | cmd3d[6], 270);
      assert.equal(cmd3d[7], 52);

      // Default tiltAngle when 3D is 45, clamped at 65, and 0 when 2D
      const cmdDefault3d = BlePacketProtocol.encodeControlHudView({
        riderY240: 154,
        arrowSizePx: 14,
        bleCompression: false,
        showTurnByTurn: true,
        showGhostRoads: false,
        is3D: true,
        headingDeg: 0
      });
      assert.equal(cmdDefault3d.length, 8);
      assert.equal(cmdDefault3d[7], 45);

      const cmdClamped3d = BlePacketProtocol.encodeControlHudView({
        riderY240: 154,
        arrowSizePx: 14,
        bleCompression: false,
        showTurnByTurn: true,
        showGhostRoads: false,
        is3D: true,
        headingDeg: 0,
        tiltAngle: 90
      });
      assert.equal(cmdClamped3d[7], 65);

      const cmd2d = BlePacketProtocol.encodeControlHudView({
        riderY240: 120,
        arrowSizePx: 14,
        bleCompression: false,
        showTurnByTurn: true,
        showGhostRoads: false,
        is3D: false,
        headingDeg: 45,
        tiltAngle: 45
      });
      assert.equal(cmd2d.length, 8);
      assert.equal(cmd2d[7], 0);
    });
  });
});

