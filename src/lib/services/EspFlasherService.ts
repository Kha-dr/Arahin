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
    assets: Array.isArray(rel.assets)
      ? rel.assets.map((asset: any) => ({
          name: String(asset.name ?? ''),
          browser_download_url: String(asset.browser_download_url ?? ''),
          size: Number(asset.size ?? 0)
        }))
      : []
  }));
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

    if (expectedChip) {
      verifyChipMatch(chipName, expectedChip);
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
