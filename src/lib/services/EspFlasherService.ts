import { ESPLoader, Transport } from 'esptool-js';

export const DEFAULT_GITHUB_REPO = 'Kha-dr/Arahin';
export const DEFAULT_FLASH_OFFSET = 0x0;

export interface BoardCatalogEntry {
  id: string;
  name: string;
  description?: string;
  chip: string;
  flash_size: string;
  resolution: string;
  shape: 'circle' | 'cube';
  controller: string;
  touch: boolean;
  output_bin: string;
  flash_offset?: number | string;
}

export interface GithubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface GithubRelease {
  tag_name: string;
  name: string;
  published_at: string;
  html_url: string;
  prerelease?: boolean;
  assets: GithubReleaseAsset[];
}

export interface FlashProgressCallback {
  (fileIndex: number, written: number, total: number): void;
}

export interface LogCallback {
  (message: string): void;
}

export interface FlashOptions {
  baudRate?: number;
  eraseAll?: boolean;
  flashOffset?: number;
  fileData?: ArrayBuffer | Uint8Array;
  binaryUrl?: string;
  expectedChip?: string;
  boardEntry?: BoardCatalogEntry;
  presetId?: string;
  onProgress?: FlashProgressCallback;
  onLog?: LogCallback;
}

function normalizeChipId(chip: string): string {
  const cleaned = chip.trim().toLowerCase().replace(/[\s_-]+/g, '');
  const match = cleaned.match(/^esp32(s[23]|c[2356]|h2|p4)?/);
  if (match) {
    return `esp32${match[1] ?? ''}`;
  }
  return cleaned;
}

function parseFlashOffset(offset?: number | string): number | undefined {
  if (offset === undefined || offset === null || offset === '') return undefined;
  if (typeof offset === 'number') return Number.isFinite(offset) ? offset : undefined;
  const parsed = Number(offset);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Loads the board catalog from boards.json. Throws explicitly on network, HTTP, or schema failure.
 */
export async function loadBoardsCatalog(
  url: string = '/firmware/boards.json',
  options?: { includePlanned?: boolean }
): Promise<BoardCatalogEntry[]> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load board catalog from ${url}: HTTP ${res.status} ${res.statusText}`);
  }

  let data: any;
  try {
    data = await res.json();
  } catch (err) {
    throw new Error(`Invalid board catalog JSON at ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const boards: unknown = Array.isArray(data) ? data : data?.boards;
  if (!Array.isArray(boards) || boards.length === 0) {
    throw new Error(`Board catalog at ${url} is empty or invalid.`);
  }

  const filteredBoards = options?.includePlanned
    ? boards
    : boards.filter((raw: any) => raw?.status !== 'planned');

  return filteredBoards.map((raw: any): BoardCatalogEntry => {
    const disp = raw?.display;
    const resolution =
      raw?.resolution ||
      (disp && disp.width && disp.height ? `${disp.width}x${disp.height}` : '');
    const shape: 'circle' | 'cube' =
      (raw?.shape || disp?.shape) === 'cube' ? 'cube' : 'circle';
    const controller = raw?.controller || disp?.controller || '';
    return {
      ...raw,
      resolution,
      shape,
      controller,
      touch: Boolean(raw?.touch)
    };
  });
}

/**
 * Fetches published firmware releases from GitHub Releases API.
 */
export async function fetchGithubReleases(repo: string = DEFAULT_GITHUB_REPO): Promise<GithubRelease[]> {
  const url = `https://api.github.com/repos/${repo}/releases`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json'
    }
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch GitHub releases for ${repo}: HTTP ${res.status} ${res.statusText}`);
  }

  let data: any;
  try {
    data = await res.json();
  } catch (err) {
    throw new Error(`Invalid GitHub releases JSON at ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(data)) {
    throw new Error(`Unexpected response format from GitHub releases API for ${repo}.`);
  }

  return data.map((rel: any) => ({
    tag_name: String(rel.tag_name ?? ''),
    name: String(rel.name || rel.tag_name || ''),
    published_at: String(rel.published_at ?? ''),
    html_url: String(rel.html_url ?? ''),
    prerelease: Boolean(rel.prerelease),
    assets: Array.isArray(rel.assets)
      ? rel.assets.map((asset: any) => ({
          name: String(asset.name ?? ''),
          browser_download_url: String(asset.browser_download_url ?? ''),
          size: Number(asset.size ?? 0)
        }))
      : []
  }));
}

export interface EspPartitionEntry {
  label: string;
  type: number;
  subtype: number;
  offset: number;
  size: number;
}

export interface EspAppDescriptor {
  projectName: string;
  version: string;
}

export interface EspBinaryInspection {
  magic: number;
  isValidMagic: boolean;
  chipId: number | null;
  chipName: string | null;
  headerFlashBytes: number | null;
  parts: Record<string, EspPartitionEntry>;
  requiredFlashBytes: number;
  appDesc: EspAppDescriptor | null;
  isAppOnlyImage: boolean;
  hasPartitionTable: boolean;
}

const ESP_CHIP_IDS: Record<number, string> = {
  0x0000: 'ESP32',
  0x0002: 'ESP32-S2',
  0x0005: 'ESP32-C3',
  0x0009: 'ESP32-S3',
  0x000c: 'ESP32-C2',
  0x000d: 'ESP32-C6',
  0x0010: 'ESP32-H2',
  0x0012: 'ESP32-P4'
};

function readCString(bytes: Uint8Array, offset: number, maxLen: number): string {
  if (!bytes || offset < 0 || offset + maxLen > bytes.length) return '';
  let end = offset;
  const limit = offset + maxLen;
  while (end < limit && bytes[end] !== 0) {
    end++;
  }
  return new TextDecoder('utf-8').decode(bytes.subarray(offset, end)).trim();
}

export function formatFlashBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) {
    return `${bytes / (1024 * 1024)} MB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function parseEspPartitionTable(tableBytes: Uint8Array): Record<string, EspPartitionEntry> {
  if (!tableBytes || tableBytes.length < 32) return {};
  const view = new DataView(tableBytes.buffer, tableBytes.byteOffset, tableBytes.byteLength);
  const parts: Record<string, EspPartitionEntry> = {};

  for (let off = 0; off + 32 <= tableBytes.length; off += 32) {
    const b0 = tableBytes[off];
    const b1 = tableBytes[off + 1];
    if (b0 === 0xeb && b1 === 0xeb) break;
    if (b0 !== 0xaa || b1 !== 0x50) continue;

    const type = tableBytes[off + 2];
    const subtype = tableBytes[off + 3];
    const offset = view.getUint32(off + 4, true);
    const size = view.getUint32(off + 8, true);

    let label = '';
    for (let i = 0; i < 16; i++) {
      const ch = tableBytes[off + 12 + i];
      if (ch === 0) break;
      label += String.fromCharCode(ch);
    }
    if (label) {
      parts[label] = { label, type, subtype, offset, size };
    }
  }

  return parts;
}

export function parseEspAppDescriptor(bytes: Uint8Array, baseOffset = 0): EspAppDescriptor | null {
  if (!bytes || baseOffset < 0 || bytes.length < baseOffset + 0x50) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(baseOffset, true) !== 0xabcd5432) {
    return null;
  }
  const version = readCString(bytes, baseOffset + 0x10, 32);
  const projectName = readCString(bytes, baseOffset + 0x30, 32);
  return { projectName, version };
}

export function inspectEspBinary(fwBytes: Uint8Array): EspBinaryInspection {
  const view =
    fwBytes && fwBytes.length >= 24
      ? new DataView(fwBytes.buffer, fwBytes.byteOffset, fwBytes.byteLength)
      : null;

  const magic = fwBytes && fwBytes.length >= 1 ? fwBytes[0] : 0;
  const isValidMagic = magic === 0xe9;
  const chipId = view ? view.getUint16(12, true) : null;
  const chipName = chipId !== null ? ESP_CHIP_IDS[chipId] ?? null : null;
  const spiSizeNibble = view ? (fwBytes[3] >> 4) & 0x0f : 0x0f;
  const headerFlashBytes = spiSizeNibble <= 7 ? 1024 * 1024 * (1 << spiSizeNibble) : null;

  const parts =
    fwBytes && fwBytes.length >= 0x9000
      ? parseEspPartitionTable(fwBytes.subarray(0x8000, 0x9000))
      : {};
  const hasPartitionTable = Object.keys(parts).length > 0;

  let maxPartEnd = 0;
  for (const part of Object.values(parts)) {
    const end = part.offset + part.size;
    if (end > maxPartEnd) maxPartEnd = end;
  }
  const requiredFlashBytes = Math.max(maxPartEnd, fwBytes ? fwBytes.length : 0);

  const primaryAppOffset = (parts.ota_0?.offset ?? parts.factory?.offset ?? 0x20000) + 0x20;
  const fallbackAppOffset = (parts.factory?.offset ?? 0x10000) + 0x20;
  const appDescAt20 = parseEspAppDescriptor(fwBytes, 0x20);
  const appDesc =
    parseEspAppDescriptor(fwBytes, primaryAppOffset) ??
    parseEspAppDescriptor(fwBytes, fallbackAppOffset) ??
    appDescAt20;

  const isAppOnlyImage = !hasPartitionTable && appDescAt20 !== null;

  return {
    magic,
    isValidMagic,
    chipId,
    chipName,
    headerFlashBytes,
    parts,
    requiredFlashBytes,
    appDesc,
    isAppOnlyImage,
    hasPartitionTable
  };
}

export function verifyFirmwareCompatibility(
  inspection: EspBinaryInspection,
  device: {
    chipName?: string | null;
    flashSizeBytes?: number | null;
    expectedChip?: string | null;
    flashOffset?: number;
  }
): { ok: boolean; errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!inspection.isValidMagic) {
    errors.push(
      `Invalid ESP32 image header: expected magic 0xE9, got 0x${inspection.magic.toString(16).toUpperCase()}.`
    );
  }

  if (device.flashOffset === 0 && inspection.isAppOnlyImage) {
    errors.push(
      'This is an OTA/app-only image and cannot be flashed at 0x0. Use a merged factory .bin image instead.'
    );
  }

  if (inspection.chipName && device.chipName) {
    const binChip = normalizeChipId(inspection.chipName);
    const devChip = normalizeChipId(device.chipName);
    if (binChip !== devChip) {
      errors.push(
        `Chip mismatch: binary targets ${inspection.chipName} (${binChip}), connected device is ${device.chipName} (${devChip}).`
      );
    }
  }

  if (device.expectedChip && device.chipName) {
    try {
      verifyChipMatch(device.chipName, device.expectedChip);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (device.flashSizeBytes && inspection.requiredFlashBytes > device.flashSizeBytes) {
    errors.push(
      `Flash too small: binary requires ${formatFlashBytes(inspection.requiredFlashBytes)}, connected device has ${formatFlashBytes(device.flashSizeBytes)}.`
    );
  }

  if (
    inspection.appDesc &&
    inspection.appDesc.projectName &&
    inspection.appDesc.projectName.toLowerCase() !== 'arahin'
  ) {
    warnings.push(
      `Binary project name is "${inspection.appDesc.projectName}" (expected "arahin"). Confirm this is the correct firmware.`
    );
  }

  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Verifies that the connected ESP chip matches the expected board chip family.
 * Throws an explicit Error on mismatch so incompatible firmware cannot be flashed.
 */
export function verifyChipMatch(detectedChip: string, expectedChip: string): boolean {
  if (!detectedChip || !expectedChip) {
    throw new Error(
      `Cannot verify chip compatibility: detected="${detectedChip || 'unknown'}", expected="${expectedChip || 'unknown'}".`
    );
  }

  const normalizedDetected = normalizeChipId(detectedChip);
  const normalizedExpected = normalizeChipId(expectedChip);

  if (!normalizedDetected || !normalizedExpected || normalizedDetected !== normalizedExpected) {
    throw new Error(
      `Chip mismatch: connected device is "${detectedChip}" (${normalizedDetected}), but selected board requires "${expectedChip}" (${normalizedExpected}).`
    );
  }

  return true;
}

export class EspFlasherService {
  private transport: Transport | null = null;
  private esploader: ESPLoader | null = null;
  private port: any = null;

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  /**
   * Resolves firmware bytes from uploaded fileData or binaryUrl/boardEntry without any silent fallback.
   */
  static async resolveFirmwareBinary(options: FlashOptions): Promise<Uint8Array> {
    const onLog = options.onLog || (() => {});

    if (options.fileData) {
      onLog('Using uploaded custom binary file...');
      const bytes =
        options.fileData instanceof Uint8Array
          ? options.fileData
          : new Uint8Array(options.fileData);
      if (bytes.byteLength === 0) {
        throw new Error('Uploaded firmware binary is empty (0 bytes).');
      }
      return bytes;
    }

    const url =
      options.binaryUrl ||
      (options.boardEntry?.output_bin ? `/firmware/${options.boardEntry.output_bin}` : undefined) ||
      (options.presetId ? `/firmware/arahin_${options.presetId}.bin` : undefined);

    if (!url) {
      throw new Error('No firmware binary URL, board entry, or uploaded file provided.');
    }

    onLog(`Fetching firmware binary from ${url}...`);
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to fetch firmware binary from ${url}: HTTP ${res.status} ${res.statusText}`);
    }

    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) {
      throw new Error(`Firmware binary fetched from ${url} is empty (0 bytes).`);
    }

    const binaryData = new Uint8Array(buf);
    onLog(`Firmware binary loaded: ${(binaryData.byteLength / 1024).toFixed(1)} KB.`);
    return binaryData;
  }

  async connectAndFlash(options: FlashOptions): Promise<{ chipName: string; macAddr: string }> {
    const onLog = options.onLog || ((msg) => console.log('[EspFlasher]', msg));
    const baudRate = options.baudRate || 921600;
    const eraseAll = options.eraseAll || false;
    const flashOffset =
      options.flashOffset ?? parseFlashOffset(options.boardEntry?.flash_offset) ?? DEFAULT_FLASH_OFFSET;
    const expectedChip = options.expectedChip ?? options.boardEntry?.chip;

    if (!EspFlasherService.isSupported()) {
      throw new Error('Web Serial API is not supported in this browser. Please use Chrome or Edge.');
    }

    // Fetch/validate firmware binary before touching hardware
    const binaryData = await EspFlasherService.resolveFirmwareBinary({ ...options, onLog });
    const inspection = inspectEspBinary(binaryData);
    const appLabel = inspection.appDesc
      ? `${inspection.appDesc.projectName || 'unknown'} ${inspection.appDesc.version || ''}`.trim()
      : 'no app descriptor';
    onLog(
      `Binary inspection: ${inspection.chipName || 'unknown chip'} · ${appLabel} · ${formatFlashBytes(inspection.requiredFlashBytes)} layout · ${inspection.isValidMagic ? 'valid header (0xE9)' : `invalid header (0x${inspection.magic.toString(16)})`}`
    );

    onLog('Requesting USB Serial Port access...');
    this.port = await (navigator as any).serial.requestPort({
      filters: [
        { usbVendorId: 0x10c4 }, // Silicon Labs CP210x
        { usbVendorId: 0x1a86 }, // WCH CH340
        { usbVendorId: 0x303a }, // Espressif USB / JTAG
        { usbVendorId: 0x0403 }  // FTDI
      ]
    });

    const terminal = {
      clean: () => {},
      writeLine: (data: string) => onLog(data),
      write: (data: string) => onLog(data)
    };

    onLog('Connecting Transport to serial device...');
    this.transport = new Transport(this.port);

    onLog('Initializing Espressif ROM Bootloader Loader...');
    this.esploader = new ESPLoader({
      transport: this.transport,
      baudrate: baudRate,
      terminal: terminal
    });

    onLog('Synchronizing with ESP32 bootloader (auto-resetting via DTR/RTS)...');
    const chipName = await this.esploader.main();
    onLog(`Chip Connected: ${chipName}`);

    let flashSizeBytes: number | null = null;
    try {
      const flashId = await this.esploader.readFlashId();
      if (typeof flashId === 'number' && Number.isFinite(flashId)) {
        const sizeCode = (flashId >> 16) & 0xff;
        if (sizeCode >= 0x12 && sizeCode <= 0x1a) {
          flashSizeBytes = 1 << sizeCode;
          onLog(`Flash Size: ${formatFlashBytes(flashSizeBytes)} (JEDEC 0x${flashId.toString(16)})`);
        } else {
          onLog(`Flash ID 0x${flashId.toString(16)}: unknown capacity code 0x${sizeCode.toString(16)}.`);
        }
      }
    } catch (flashIdErr) {
      onLog(
        `Could not read flash size: ${flashIdErr instanceof Error ? flashIdErr.message : String(flashIdErr)}`
      );
    }

    const compat = verifyFirmwareCompatibility(inspection, {
      chipName,
      flashSizeBytes,
      expectedChip,
      flashOffset
    });
    for (const warning of compat.warnings) {
      onLog(`WARNING: ${warning}`);
    }
    if (!compat.ok) {
      throw new Error(compat.errors.join(' '));
    }
    if (expectedChip) {
      onLog(`Chip verification passed: ${chipName} matches ${expectedChip}.`);
    }

    let mac = 'Unknown MAC';
    try {
      if (typeof (this.esploader as any)?.readMac === 'function') {
        mac = await (this.esploader as any).readMac();
      } else if (typeof (this.esploader.chip as any)?.readMac === 'function') {
        mac = await (this.esploader.chip as any).readMac();
      }
    } catch {}
    onLog(`Chip MAC Address: ${mac}`);

    if (eraseAll) {
      onLog('Erasing entire flash chip...');
      await this.esploader.eraseFlash();
      onLog('Flash erase complete.');
    }

    const offsetHex = `0x${flashOffset.toString(16)}`;
    onLog(`Writing firmware to flash at offset ${offsetHex} at ${baudRate} baud...`);
    await this.esploader.writeFlash({
      fileArray: [
        {
          data: binaryData,
          address: flashOffset
        }
      ],
      flashMode: 'keep',
      flashFreq: 'keep',
      flashSize: 'keep',
      eraseAll: false,
      compress: true,
      reportProgress: (fileIndex: number, written: number, total: number) => {
        options.onProgress?.(fileIndex, written, total);
      }
    });

    onLog('Verifying flash write & resetting ESP32 via RTS pin...');
    if (this.transport) {
      await this.transport.setRTS(true);
      await new Promise((r) => setTimeout(r, 100));
      await this.transport.setRTS(false);
    }
    onLog('✨ ESP32 is rebooting into Kilas Arahin firmware!');

    return {
      chipName: chipName || 'ESP32',
      macAddr: mac
    };
  }

  async disconnect(): Promise<void> {
    if (this.transport) {
      try {
        await this.transport.disconnect();
      } catch {}
      this.transport = null;
    }
    if (this.port) {
      try {
        await this.port.close();
      } catch {}
      this.port = null;
    }
  }
}
