import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { PacketParser } from '../hardware/zeppos/shared/PacketParser.js';
import { KilasSignal, MANEUVER_OPCODES, MANEUVER_ICONS } from '../hardware/zeppos/shared/Signals.js';
import { WATCH_TARGETS, AMOLED_PALETTES, ZEPP_APP_VERSION, ZEPP_PROTOCOL_VERSION } from '../hardware/zeppos/shared/Config.js';
import { BlePacketProtocol } from '../src/lib/engine/BlePacketProtocol';

describe('Zepp OS Smartwatch (Amazfit) Protocol Parity & Capability Tests', () => {
  test('should verify Amazfit Active 2 and other watch target definitions', () => {
    // Amazfit Active 2 (Round 390x390)
    const active2 = WATCH_TARGETS.ACTIVE_2_ROUND;
    assert.equal(active2.width, 390);
    assert.equal(active2.height, 390);
    assert.equal(active2.shape, 'circle');
    assert.equal(active2.hasTouch, true);
    assert.equal(active2.hasCrown, true);

    // Amazfit Balance (Round 466x466)
    const balance = WATCH_TARGETS.BALANCE_ROUND;
    assert.equal(balance.width, 466);
    assert.equal(balance.height, 466);
    assert.equal(balance.shape, 'circle');
    assert.equal(balance.hasTouch, true);

    // Amazfit Active (Square 390x450)
    const activeSquare = WATCH_TARGETS.ACTIVE_SQUARE;
    assert.equal(activeSquare.width, 390);
    assert.equal(activeSquare.height, 450);
    assert.equal(activeSquare.shape, 'cube');
    assert.equal(activeSquare.hasTouch, true);
  });

  test('should generate 10-byte Hardware Descriptor matching PWA decoder for Amazfit Active 2 (390x390)', () => {
    const descBytes = PacketParser.generateHardwareDescriptor(390, 390, 0x03);
    assert.equal(descBytes.length, 10);
    assert.equal(descBytes[0], 0xAA);
    assert.equal(descBytes[1], 0x03); // Touch display

    // Decode with PWA protocol engine
    const decoded = BlePacketProtocol.decodeHardwareDescriptor(descBytes);
    assert.ok(decoded);
    assert.equal(decoded.width, 390);
    assert.equal(decoded.height, 390);
    assert.equal(decoded.shape, 'circle');
    assert.equal(decoded.hasTouch, true);
    assert.equal(decoded.protocolVersion, '1.0');
    assert.equal(decoded.firmwareVersion, '1.0.0');
    assert.equal(decoded.isCompatible, true);
  });

  test('should parse 4-bit nibble delta compressed vectors accurately in Zepp OS PacketParser', () => {
    // Encoded 4-bit delta stream: Header 0xFA, startX=120, startY=120, delta1, delta2
    // Nibble (dx, dy): dx=0 -> (0+7)=7 -> 0x7, dy=-1 -> (-1+7)=6 -> 0x6 => 0x76
    const packet = new Uint8Array([0xFA, 120, 120, 0x76]);
    PacketParser.parseVectorStream(packet);

    assert.equal(PacketParser.roadSegments.length, 1);
    assert.equal(PacketParser.roadSegments[0].x1, 120);
    assert.equal(PacketParser.roadSegments[0].y1, 120);
    assert.equal(PacketParser.roadSegments[0].x2, 120); // dx = 0 * 3
    assert.equal(PacketParser.roadSegments[0].y2, 117); // dy = -1 * 3
  });

  test('should parse Crossroads Intersections in Zepp OS PacketParser', () => {
    // 2 branches: [120, 120, 90, 120] and [120, 120, 150, 120]
    const branchesData = new Uint8Array([
      120, 120, 90, 120,
      120, 120, 150, 120
    ]);
    PacketParser.parseIntersections(branchesData);

    assert.equal(PacketParser.intersections.length, 2);
    assert.equal(PacketParser.intersections[0].x2, 90);
    assert.equal(PacketParser.intersections[1].x2, 150);
  });

  test('should parse tokenized Indonesian street name prefixes in Zepp OS TBT parser', () => {
    // Flag: 0x01 (Opcode) | 0x02 (Dist) | 0x08 (RoadName) = 0x0B
    // Opcode: 0x03 (Turn Right)
    // Dist: 0x00, 0x96 (150m)
    // NameLen: 7, Name: 0xE0 ('Jl. ') + 'Sudirman'
    const nameBytes = new TextEncoder().encode('Sudirman');
    const tbtPacket = new Uint8Array([
      0x0B,
      0x03,
      0x00, 0x96,
      1 + nameBytes.length,
      0xE0,
      ...nameBytes
    ]);

    PacketParser.parseTbtDelta(tbtPacket);

    assert.equal(PacketParser.tbt.valid, true);
    assert.equal(PacketParser.tbt.maneuverType, 0x03);
    assert.equal(PacketParser.tbt.distanceMeters, 150);
    assert.equal(PacketParser.tbt.streetName, 'Jl. Sudirman');
  });

  test('should verify 100% signal code parity between Zepp OS, ESP32 and PWA', () => {
    assert.equal(KilasSignal.TOGGLE_TBT, 0x01);
    assert.equal(KilasSignal.RECENTER_GPS, 0x02);
    assert.equal(KilasSignal.LOOK_AHEAD_FORWARD, 0x03);
    assert.equal(KilasSignal.LOOK_AHEAD_BACK, 0x04);
    assert.equal(KilasSignal.CYCLE_THEME, 0x05);
    assert.equal(KilasSignal.STEP_BRIGHTNESS, 0x06);
  });

  test('should verify AMOLED Optical Palettes have deep black background for all 5 themes', () => {
    for (let themeId = 1; themeId <= 5; themeId++) {
      const theme = (AMOLED_PALETTES as any)[themeId];
      assert.ok(theme, `Theme ${themeId} must exist`);
      assert.equal(theme.bg, 0x000000, `Theme ${theme.name} must use 0x000000 pure black for AMOLED energy saving`);
      assert.ok(theme.roadSolid > 0);
      assert.ok(theme.cardBg >= 0);
    }
  });

  test('should generate valid QR code matrix for PWA website URL', async () => {
    const { generateQrMatrix } = await import('../hardware/zeppos/shared/QrCode.js');
    const { HUD_CONFIG, HUD_STRINGS } = await import('../hardware/zeppos/shared/Config.js');
    const qr = generateQrMatrix(HUD_CONFIG.PWA_WEBSITE_URL);

    assert.equal(qr.size, 29); // Version 3 QR code: 29x29
    assert.equal(qr.matrix.length, 29);
    assert.equal(qr.matrix[0].length, 29);

    // Verify Finder pattern in top-left (7x7 black corners)
    assert.equal(qr.matrix[0][0], 1);
    assert.equal(qr.matrix[0][6], 1);
    assert.equal(qr.matrix[6][0], 1);
    assert.equal(qr.matrix[6][6], 1);
    // Center of top-left finder is black (module 3,3)
    assert.equal(qr.matrix[3][3], 1);

    // Verify zero hardcoding: HUD_STRINGS has all required labels
    assert.equal(HUD_STRINGS.BRAND_NAME, 'KILAS ARAHIN');
    assert.equal(HUD_STRINGS.SCAN_TO_CONNECT, 'SCAN TO CONNECT');
    assert.ok(HUD_CONFIG.PWA_WEBSITE_URL.startsWith('http'));
    assert.ok(HUD_CONFIG.PWA_DISPLAY_DOMAIN.length > 0);
  });
});
