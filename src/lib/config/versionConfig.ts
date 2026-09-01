export const APP_VERSION = '1.0.0';
export const PROTOCOL_VERSION = '1.0';
export const TARGET_FIRMWARE_VERSION = '1.0.0';
export const MIN_COMPATIBLE_FIRMWARE = '1.0.0';

export interface FirmwareVersionInfo {
  firmwareVersion: string;
  protocolVersion: string;
  releaseDate: string;
  compatibleAppVersions: string;
  targetBoards: string[];
  features: string[];
}

export const FIRMWARE_RELEASE_INFO: FirmwareVersionInfo = {
  firmwareVersion: '1.0.0',
  protocolVersion: '1.0',
  releaseDate: '2026-09-01',
  compatibleAppVersions: '>= 1.0.0',
  targetBoards: ['ESP32-WROOM (VSPI)', 'ESP32-WROVER', 'ESP32-S3', 'ESP32-C3'],
  features: [
    'Unified KilasArahin C++ SDK Architecture',
    'Hardware display auto-geometry sync (GC9A01, SSD1306, ST7789)',
    'Scale-aware Look-Ahead scrubbing with 5s auto-recenter',
    '2-Way BLE signal protocol (0xBB) for Touch, Button & Rotary inputs',
    'High-speed 921,600 baud Web Serial Flasher support'
  ]
};

export function checkFirmwareCompatibility(fwVer?: string, protoVer?: string): {
  isCompatible: boolean;
  status: 'compatible' | 'outdated' | 'unknown' | 'not_connected';
  message: string;
} {
  if (!fwVer && !protoVer) {
    return {
      isCompatible: true,
      status: 'not_connected',
      message: 'No hardware connected'
    };
  }

  // Check protocol version match
  if (protoVer && protoVer.startsWith('1.')) {
    return {
      isCompatible: true,
      status: 'compatible',
      message: `Compatible (Protocol v${protoVer}, Firmware v${fwVer || '1.0.0'})`
    };
  }

  return {
    isCompatible: false,
    status: 'outdated',
    message: `Incompatible firmware (v${fwVer || 'legacy'}). Please flash v${TARGET_FIRMWARE_VERSION}.`
  };
}
