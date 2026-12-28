import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, HARDWARE_DISPLAY_TYPES } from '../src/lib/engine/BlePacketProtocol';
import { translations } from '../src/lib/stores/localeStore';
import { checkFirmwareCompatibility } from '../src/lib/config/versionConfig';
import {
  EspFlasherService,
  loadBoardsCatalog,
  verifyChipMatch
} from '../src/lib/services/EspFlasherService';

describe('Flasher, Geometry Sync & Hardware Descriptor Tests', () => {
  test('should encode Screen Geometry packet with Opcode 0x04 for circular display', () => {
    const packet = BlePacketProtocol.encodeControlScreenGeometry('circle', 240, 240, 240);
    assert.equal(packet.length, 9);
    assert.equal(packet[0], 0xFF);
    assert.equal(packet[1], 0x04);
    assert.equal(packet[2], 0x00); // 0 = Circle

    // Width: 240 (0x00F0)
    assert.equal(packet[3], 0x00);
    assert.equal(packet[4], 0xF0);

    // Height: 240 (0x00F0)
    assert.equal(packet[5], 0x00);
    assert.equal(packet[6], 0xF0);

    // Diameter: 240 (0x00F0)
    assert.equal(packet[7], 0x00);
    assert.equal(packet[8], 0xF0);
  });

  test('should encode Screen Geometry packet with Opcode 0x04 for rectangular cube display', () => {
    const packet = BlePacketProtocol.encodeControlScreenGeometry('cube', 128, 64, 128);
    assert.equal(packet.length, 9);
    assert.equal(packet[0], 0xFF);
    assert.equal(packet[1], 0x04);
    assert.equal(packet[2], 0x01); // 1 = Cube/Rect

    // Width: 128 (0x0080)
    assert.equal(packet[3], 0x00);
    assert.equal(packet[4], 0x80);

    // Height: 64 (0x0040)
    assert.equal(packet[5], 0x00);
    assert.equal(packet[6], 0x40);
  });

  test('should decode Hardware Descriptor packet from ESP32 for GC9A01 Round LCD', () => {
    const rawPacket = new Uint8Array([0xAA, 0x00, 0x00, 0xF0, 0x00, 0xF0]);
    const descriptor = BlePacketProtocol.decodeHardwareDescriptor(rawPacket);
    assert.ok(descriptor);
    assert.equal(descriptor.displayType, 'GC9A01_ROUND');
    assert.equal(descriptor.shape, 'circle');
    assert.equal(descriptor.width, 240);
    assert.equal(descriptor.height, 240);
    assert.equal(descriptor.diameter, 240);
  });

  test('should decode Hardware Descriptor packet from ESP32 for SSD1306 OLED', () => {
    const rawPacket = new Uint8Array([0xAA, 0x01, 0x00, 0x80, 0x00, 0x40]);
    const descriptor = BlePacketProtocol.decodeHardwareDescriptor(rawPacket);
    assert.ok(descriptor);
    assert.equal(descriptor.displayType, 'SSD1306_OLED');
    assert.equal(descriptor.shape, 'cube');
    assert.equal(descriptor.width, 128);
    assert.equal(descriptor.height, 64);
  });

  test('should return null for malformed hardware descriptor packets', () => {
    assert.equal(BlePacketProtocol.decodeHardwareDescriptor(new Uint8Array([0x00, 0x01])), null);
    assert.equal(BlePacketProtocol.decodeHardwareDescriptor(new Uint8Array([])), null);
  });

  test('should decode 10-byte Hardware Descriptor with Protocol and Firmware Version bytes', () => {
    // Opcode 0xAA, Type 0x00 (GC9A01_ROUND), 240x240, Protocol 0x01, FW 1.0.0 (1, 0, 0)
    const rawPacket = new Uint8Array([0xAA, 0x00, 0x00, 0xF0, 0x00, 0xF0, 0x01, 0x01, 0x00, 0x00]);
    const descriptor = BlePacketProtocol.decodeHardwareDescriptor(rawPacket);
    assert.ok(descriptor);
    assert.equal(descriptor.displayType, 'GC9A01_ROUND');
    assert.equal(descriptor.protocolVersion, '1.0');
    assert.equal(descriptor.firmwareVersion, '1.0.0');
    assert.equal(descriptor.isCompatible, true);
  });

  test('should verify checkFirmwareCompatibility logic', () => {
    // Connected with compatible firmware
    const compatResult = checkFirmwareCompatibility('1.0.0', '1.0');
    assert.equal(compatResult.isCompatible, true);
    assert.equal(compatResult.status, 'compatible');

    // Not connected
    const disconnectedResult = checkFirmwareCompatibility(undefined, undefined);
    assert.equal(disconnectedResult.isCompatible, true);
    assert.equal(disconnectedResult.status, 'not_connected');

    // Incompatible old protocol
    const incompatibleResult = checkFirmwareCompatibility('0.8.0', '0.5');
    assert.equal(incompatibleResult.isCompatible, false);
    assert.equal(incompatibleResult.status, 'outdated');
  });

  test('should have complete flasher and pwa translations in both Indonesian and English', () => {
    assert.ok(translations.id.flasher.title.length > 0);
    assert.ok(translations.en.flasher.title.length > 0);
    assert.ok(translations.id.flasher.compatMatrixTitle.length > 0);
    assert.ok(translations.en.flasher.compatMatrixTitle.length > 0);
    assert.ok(translations.id.settings.systemInfoTitle.length > 0);
    assert.ok(translations.en.settings.systemInfoTitle.length > 0);
    assert.ok(translations.id.pwa.bannerTitle.length > 0);
    assert.ok(translations.en.pwa.bannerTitle.length > 0);
    assert.ok(translations.id.settings.hardwareLockedTitle.length > 0);
    assert.ok(translations.en.settings.hardwareLockedTitle.length > 0);
  });

  test('should decode 0x04 WAVESHARE_AMOLED_175 Hardware Descriptor (466x466 circle CO5300 + Touch)', () => {
    const entry = HARDWARE_DISPLAY_TYPES[0x04];
    assert.ok(entry);
    assert.equal(entry.displayType, 'WAVESHARE_AMOLED_175');
    assert.equal(entry.width, 466);
    assert.equal(entry.height, 466);
    assert.equal(entry.diameter, 466);
    assert.equal(entry.shape, 'circle');
    assert.equal(entry.hasTouch, true);
    assert.equal(entry.displayName, '1.75" Round AMOLED CO5300 + Touch (466×466)');

    // 466 = 0x01D2
    const rawPacket = new Uint8Array([0xAA, 0x04, 0x01, 0xD2, 0x01, 0xD2, 0x01, 0x01, 0x00, 0x00]);
    const descriptor = BlePacketProtocol.decodeHardwareDescriptor(rawPacket);
    assert.ok(descriptor);
    assert.equal(descriptor.displayType, 'WAVESHARE_AMOLED_175');
    assert.equal(descriptor.width, 466);
    assert.equal(descriptor.height, 466);
    assert.equal(descriptor.diameter, 466);
    assert.equal(descriptor.shape, 'circle');
    assert.equal(descriptor.hasTouch, true);
    assert.equal(descriptor.displayName, '1.75" Round AMOLED CO5300 + Touch (466×466)');
  });

  test('verifyChipMatch() should pass matching chip families and throw on mismatch', () => {
    assert.equal(verifyChipMatch('ESP32-S3', 'esp32s3'), true);
    assert.equal(verifyChipMatch('ESP32-S3 (QFN56)', 'esp32s3'), true);
    assert.equal(verifyChipMatch('ESP32', 'esp32'), true);
    assert.equal(verifyChipMatch('ESP32-D0WDQ6', 'esp32'), true);

    assert.throws(() => verifyChipMatch('ESP32-C3', 'esp32s3'), /mismatch/i);
    assert.throws(() => verifyChipMatch('ESP32-S3', 'esp32'), /mismatch/i);
    assert.throws(() => verifyChipMatch('ESP32', 'esp32s3'), /mismatch/i);
    assert.throws(() => verifyChipMatch('', 'esp32s3'));
  });

  test('EspFlasherService should reject missing or empty binary without silent fallback', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(null, { status: 404, statusText: 'Not Found' })) as typeof fetch;

      await assert.rejects(
        () =>
          EspFlasherService.resolveFirmwareBinary({
            binaryUrl: '/firmware/arahin_waveshare_s3_amoled_175.bin'
          }),
        /404|Failed to fetch/i
      );

      globalThis.fetch = (async () =>
        new Response(new Uint8Array(0), { status: 200 })) as typeof fetch;

      await assert.rejects(
        () =>
          EspFlasherService.resolveFirmwareBinary({
            binaryUrl: '/firmware/arahin_waveshare_s3_amoled_175.bin'
          }),
        /empty/i
      );

      await assert.rejects(
        () => loadBoardsCatalog('/firmware/boards.json'),
        /empty|invalid/i
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
