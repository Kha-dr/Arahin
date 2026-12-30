import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BlePacketProtocol, HARDWARE_DISPLAY_TYPES } from '../src/lib/engine/BlePacketProtocol';
import { translations } from '../src/lib/stores/localeStore';
import { checkFirmwareCompatibility } from '../src/lib/config/versionConfig';
import {
  EspFlasherService,
  inspectEspBinary,
  loadBoardsCatalog,
  parseEspAppDescriptor,
  parseEspPartitionTable,
  verifyChipMatch,
  verifyFirmwareCompatibility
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

  function writeCString(buf: Uint8Array, offset: number, value: string): void {
    for (let i = 0; i < value.length; i++) {
      buf[offset + i] = value.charCodeAt(i);
    }
    buf[offset + value.length] = 0;
  }

  function writePartitionEntry(
    buf: Uint8Array,
    offset: number,
    label: string,
    type: number,
    subtype: number,
    partOffset: number,
    partSize: number
  ): void {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    buf[offset] = 0xaa;
    buf[offset + 1] = 0x50;
    buf[offset + 2] = type;
    buf[offset + 3] = subtype;
    view.setUint32(offset + 4, partOffset, true);
    view.setUint32(offset + 8, partSize, true);
    writeCString(buf, offset + 12, label);
  }

  function writeAppDescriptor(
    buf: Uint8Array,
    offset: number,
    projectName: string,
    version: string
  ): void {
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    view.setUint32(offset, 0xabcd5432, true);
    writeCString(buf, offset + 0x10, version);
    writeCString(buf, offset + 0x30, projectName);
  }

  test('parseEspPartitionTable() parses entries and stops at 0xEB 0xEB sentinel', () => {
    const table = new Uint8Array(128);
    writePartitionEntry(table, 0, 'nvs', 0x01, 0x02, 0x9000, 0x5000);
    writePartitionEntry(table, 32, 'ota_0', 0x00, 0x10, 0x20000, 0x300000);
    table[64] = 0xeb;
    table[65] = 0xeb;
    writePartitionEntry(table, 96, 'ignored', 0x01, 0x02, 0x400000, 0x10000);

    const parts = parseEspPartitionTable(table);
    assert.deepEqual(Object.keys(parts), ['nvs', 'ota_0']);
    assert.equal(parts.ota_0.offset, 0x20000);
    assert.equal(parts.ota_0.size, 0x300000);
  });

  test('parseEspAppDescriptor() reads magic, version, and project name', () => {
    const buf = new Uint8Array(0x100);
    writeAppDescriptor(buf, 0x20, 'arahin', '1.1.3');
    assert.deepEqual(parseEspAppDescriptor(buf, 0x20), {
      projectName: 'arahin',
      version: '1.1.3'
    });
    assert.equal(parseEspAppDescriptor(buf, 0x0), null);
  });

  test('inspectEspBinary() inspects valid merged factory image with partition table & appDesc', () => {
    const fw = new Uint8Array(0x20100);
    const view = new DataView(fw.buffer);
    fw[0] = 0xe9; // valid magic
    fw[3] = 0x40; // spiSizeNibble = 4 -> 16 MB
    view.setUint16(12, 0x0009, true); // ESP32-S3

    writePartitionEntry(fw, 0x8000, 'nvs', 0x01, 0x02, 0x9000, 0x5000);
    writePartitionEntry(fw, 0x8020, 'ota_0', 0x00, 0x10, 0x20000, 0xfe0000);
    fw[0x8040] = 0xeb;
    fw[0x8041] = 0xeb;
    writeAppDescriptor(fw, 0x20020, 'arahin', '1.1.3');

    const info = inspectEspBinary(fw);
    assert.equal(info.isValidMagic, true);
    assert.equal(info.chipId, 0x0009);
    assert.equal(info.chipName, 'ESP32-S3');
    assert.equal(info.headerFlashBytes, 16 * 1024 * 1024);
    assert.equal(info.hasPartitionTable, true);
    assert.equal(info.isAppOnlyImage, false);
    assert.equal(info.requiredFlashBytes, 0x1000000);
    assert.deepEqual(info.appDesc, { projectName: 'arahin', version: '1.1.3' });
  });

  test('inspectEspBinary() detects invalid magic and OTA/app-only images', () => {
    const invalid = new Uint8Array(64);
    invalid[0] = 0xff;
    const invalidInfo = inspectEspBinary(invalid);
    assert.equal(invalidInfo.isValidMagic, false);
    assert.equal(invalidInfo.magic, 0xff);

    const ota = new Uint8Array(0x1000);
    const otaView = new DataView(ota.buffer);
    ota[0] = 0xe9;
    ota[3] = 0x20; // 4 MB
    otaView.setUint16(12, 0x0009, true); // ESP32-S3
    writeAppDescriptor(ota, 0x20, 'arahin', '1.1.3');

    const otaInfo = inspectEspBinary(ota);
    assert.equal(otaInfo.isValidMagic, true);
    assert.equal(otaInfo.hasPartitionTable, false);
    assert.equal(otaInfo.isAppOnlyImage, true);
    assert.deepEqual(otaInfo.appDesc, { projectName: 'arahin', version: '1.1.3' });
  });

  test('verifyFirmwareCompatibility() enforces chip, flash size, magic, and OTA-at-0x0 checks', () => {
    const fw = new Uint8Array(0x20100);
    const view = new DataView(fw.buffer);
    fw[0] = 0xe9;
    fw[3] = 0x40; // 16 MB
    view.setUint16(12, 0x0009, true); // ESP32-S3
    writePartitionEntry(fw, 0x8000, 'ota_0', 0x00, 0x10, 0x20000, 0xfe0000);
    writeAppDescriptor(fw, 0x20020, 'arahin', '1.1.3');
    const factory = inspectEspBinary(fw);

    // Valid match
    const ok = verifyFirmwareCompatibility(factory, {
      chipName: 'ESP32-S3 (QFN56)',
      flashSizeBytes: 16 * 1024 * 1024,
      expectedChip: 'esp32s3',
      flashOffset: 0x0
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.errors.length, 0);
    assert.equal(ok.warnings.length, 0);

    // Chip mismatch
    const chipMismatch = verifyFirmwareCompatibility(factory, {
      chipName: 'ESP32-C3',
      flashSizeBytes: 16 * 1024 * 1024,
      flashOffset: 0x0
    });
    assert.equal(chipMismatch.ok, false);
    assert.match(chipMismatch.errors.join(' '), /chip mismatch/i);

    // Flash too small
    const tooSmall = verifyFirmwareCompatibility(factory, {
      chipName: 'ESP32-S3',
      flashSizeBytes: 8 * 1024 * 1024,
      flashOffset: 0x0
    });
    assert.equal(tooSmall.ok, false);
    assert.match(tooSmall.errors.join(' '), /flash too small/i);

    // OTA image rejected at 0x0
    const ota = new Uint8Array(0x1000);
    ota[0] = 0xe9;
    new DataView(ota.buffer).setUint16(12, 0x0009, true);
    writeAppDescriptor(ota, 0x20, 'other_app', '0.9.0');
    const otaInfo = inspectEspBinary(ota);
    const otaAtZero = verifyFirmwareCompatibility(otaInfo, {
      chipName: 'ESP32-S3',
      flashOffset: 0x0
    });
    assert.equal(otaAtZero.ok, false);
    assert.match(otaAtZero.errors.join(' '), /OTA\/app-only/i);
    assert.equal(otaAtZero.warnings.length, 1);
    assert.match(otaAtZero.warnings[0], /other_app/i);
  });
});
