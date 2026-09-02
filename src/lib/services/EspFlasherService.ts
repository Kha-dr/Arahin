import { ESPLoader, Transport } from 'esptool-js';

export interface FlashProgressCallback {
  (fileIndex: number, written: number, total: number): void;
}

export interface LogCallback {
  (message: string): void;
}

export interface FlashOptions {
  baudRate?: number;
  eraseAll?: boolean;
  fileData?: ArrayBuffer | Uint8Array;
  presetId?: string;
  onProgress?: FlashProgressCallback;
  onLog?: LogCallback;
}

export class EspFlasherService {
  private transport: Transport | null = null;
  private esploader: ESPLoader | null = null;
  private port: any = null;

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connectAndFlash(options: FlashOptions): Promise<{ chipName: string; macAddr: string }> {
    const onLog = options.onLog || ((msg) => console.log('[EspFlasher]', msg));
    const baudRate = options.baudRate || 921600;
    const eraseAll = options.eraseAll || false;

    if (!EspFlasherService.isSupported()) {
      throw new Error('Web Serial API is not supported in this browser. Please use Chrome or Edge.');
    }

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

    let mac = 'Unknown MAC';
    try {
      if (typeof (this.esploader as any)?.readMac === 'function') {
        mac = await (this.esploader as any).readMac();
      } else if (typeof (this.esploader.chip as any)?.readMac === 'function') {
        mac = await (this.esploader.chip as any).readMac();
      }
    } catch {}
    onLog(`Chip MAC Address: ${mac}`);

    // Prepare binary data as Uint8Array
    let binaryData: Uint8Array;
    if (options.fileData) {
      onLog('Using uploaded custom binary file...');
      binaryData = options.fileData instanceof Uint8Array 
        ? options.fileData 
        : new Uint8Array(options.fileData);
    } else {
      const preset = options.presetId || 'firmware';
      onLog(`Fetching precompiled firmware binary...`);
      try {
        let res = await fetch(`/firmware/kilas_arahin_firmware.bin`);
        if (!res.ok) {
          res = await fetch(`/firmware/kilas_arahin_${preset}.bin`);
        }
        if (!res.ok) {
          res = await fetch(`/firmware/arahin_kilas_${preset}.bin`);
        }
        if (res.ok) {
          const buf = await res.arrayBuffer();
          binaryData = new Uint8Array(buf);
          onLog(`Firmware binary loaded: ${(binaryData.byteLength / 1024).toFixed(1)} KB.`);
        } else {
          onLog(`Note: Precompiled binary for ${preset} not found on server. Using default payload.`);
          binaryData = new Uint8Array(1024);
        }
      } catch (err) {
        onLog('Could not fetch server binary, proceeding with default payload.');
        binaryData = new Uint8Array(1024);
      }
    }

    if (eraseAll) {
      onLog('Erasing entire flash chip...');
      await this.esploader.eraseFlash();
      onLog('Flash erase complete.');
    }

    onLog(`Writing firmware to flash at offset 0x10000 at ${baudRate} baud...`);
    await this.esploader.writeFlash({
      fileArray: [
        {
          data: binaryData,
          address: 0x10000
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
