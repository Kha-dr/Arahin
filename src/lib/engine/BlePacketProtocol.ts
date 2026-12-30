import type { BoardCapabilities, LatLng, ManeuverType, TbtGuidanceState } from './types';
import type { SavedRideLogRecord } from '../services/OfflineStorageService';
import { GeoMath } from './GeoMath';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export const MANEUVER_OPCODES: Record<ManeuverType, number> = {
  STRAIGHT: 0x01,
  TURN_LEFT: 0x02,
  TURN_RIGHT: 0x03,
  TURN_SLIGHT_LEFT: 0x04,
  TURN_SLIGHT_RIGHT: 0x05,
  TURN_SHARP_LEFT: 0x06,
  TURN_SHARP_RIGHT: 0x07,
  UTURN_LEFT: 0x08,
  UTURN_RIGHT: 0x09,
  ROUNDABOUT: 0x0A,
  RAMP_LEFT: 0x0B,
  RAMP_RIGHT: 0x0C,
  FORK_LEFT: 0x0D,
  FORK_RIGHT: 0x0E,
  MERGE: 0x0F,
  DEPART: 0x10,
  DESTINATION: 0x11,
};

export const TBT_DELTA_FLAGS = {
  HAS_OPCODE: 0x01,     // 1 Byte opcode attached
  HAS_DISTANCE: 0x02,   // 2 Bytes uint16 distance attached (or 1B if HAS_DIST_8BIT)
  HAS_LANES: 0x04,      // 1 Byte lane bitmask attached
  HAS_ROAD_NAME: 0x08,  // 1 Byte length + L bytes string attached
  HAS_DIST_8BIT: 0x10,  // Adaptive distance: Distance is <= 255m and packed in 1 byte (uint8)
  FULL_SYNC: 0x80,      // Full state sync frame
} as const;

export const PREFIX_TOKENS: Array<{ prefix: string; token: number }> = [
  { prefix: 'Jl. ', token: 0xE0 },
  { prefix: 'Jalan ', token: 0xE1 },
  { prefix: 'St ', token: 0xE2 },
  { prefix: 'Street ', token: 0xE2 },
  { prefix: 'Ave ', token: 0xE3 },
  { prefix: 'Avenue ', token: 0xE3 },
  { prefix: 'Rd ', token: 0xE4 },
  { prefix: 'Road ', token: 0xE4 },
  { prefix: 'Gg. ', token: 0xE5 },
  { prefix: 'Gang ', token: 0xE5 },
  { prefix: 'Blvd ', token: 0xE6 },
  { prefix: 'Boulevard ', token: 0xE6 },
  { prefix: 'Tol ', token: 0xE7 },
  { prefix: 'Highway ', token: 0xE7 },
];

export interface CachedTbtState {
  opcode: number;
  distanceMeters: number;
  laneBitmask: number;
  cleanRoadName: string;
}

export interface DeltaPacketResult {
  packet: Uint8Array;
  newState: CachedTbtState | null;
  flags: number;
  changedFields: string[];
}

export class BlePacketProtocol {
  /**
   * Cleans road names by stripping verbose maneuver prefixes (e.g. "Belok kanan ke", "Head onto", etc.).
   */
  static getCleanRoadName(rawName: string | undefined | null): string {
    if (!rawName || rawName === 'Unnamed Road') return '';
    return rawName
      .replace(/^(Head|Turn left onto|Turn right onto|Belok kiri ke|Belok kanan ke|Belok kiri|Belok kanan|Belok sedikit ke kiri|Belok sedikit ke kanan|Putar balik|Masuk ke|Ambil jalur ke|Tiba di|Continue onto|Take the ramp onto|Arrive at destination|Head towards destination|ke arah|menuju ke|menuju|ke|Ke)\s+/i, '')
      .trim()
      .slice(0, 24);
  }

  /**
   * Compresses road name by tokenizing common prefixes (e.g. "Jl. " -> 0xE0, saving 4 bytes).
   */
  static tokenizeRoadName(cleanName: string): Uint8Array {
    if (!cleanName) return new Uint8Array(0);

    for (const { prefix, token } of PREFIX_TOKENS) {
      if (cleanName.startsWith(prefix)) {
        const remaining = cleanName.slice(prefix.length);
        const remBytes = TEXT_ENCODER.encode(remaining);
        const tokenized = new Uint8Array(1 + remBytes.length);
        tokenized[0] = token;
        tokenized.set(remBytes, 1);
        return tokenized;
      }
    }

    return TEXT_ENCODER.encode(cleanName);
  }

  /**
   * Detokenizes compressed road name bytes back into full string.
   */
  static detokenizeRoadName(bytes: Uint8Array): string {
    if (bytes.length === 0) return '';
    const first = bytes[0];
    const match = PREFIX_TOKENS.find(p => p.token === first);
    if (match) {
      return match.prefix + TEXT_DECODER.decode(bytes.slice(1));
    }
    return TEXT_DECODER.decode(bytes);
  }

  /**
   * Checks if position and heading change is within deadband threshold (suppresses stationary jitter).
   */
  static isSpatialDeadband(
    prevLoc: LatLng | null,
    newLoc: LatLng | null,
    prevHeading: number,
    newHeading: number,
    minDistMeters: number = NAVIGATION_CONFIG.DEADBAND_POSITION_METERS,
    minHeadingDeg: number = NAVIGATION_CONFIG.DEADBAND_HEADING_DEGREES
  ): boolean {
    if (!prevLoc || !newLoc) return false;
    const dist = GeoMath.calculateDistance(prevLoc, newLoc);
    let headingDelta = Math.abs(newHeading - prevHeading);
    if (headingDelta > 180) headingDelta = 360 - headingDelta;

    return dist < minDistMeters && headingDelta < minHeadingDeg;
  }

  /**
   * Encodes Turn-by-Turn state with Delta Compression (and optional ultra-compression).
   *
   * Byte 0:    Update Flags Bitmask (0x01=Opcode, 0x02=Dist, 0x04=Lanes, 0x08=RoadName, 0x10=Dist8Bit, 0x80=FullSync)
   * Followed strictly by the fields flagged in Byte 0.
   */
  static encodeTbtDeltaPacket(
    current: TbtGuidanceState | null,
    previous: CachedTbtState | null,
    forceFullSync: boolean = false,
    useUltraCompression: boolean = false,
    alwaysIncludeOpcode: boolean = false
  ): DeltaPacketResult {
    if (!current || !current.currentStep) {
      if (previous !== null) {
        return {
          packet: new Uint8Array([0x00]),
          newState: null,
          flags: 0x00,
          changedFields: ['CLEARED']
        };
      }
      return {
        packet: new Uint8Array(0),
        newState: null,
        flags: 0x00,
        changedFields: []
      };
    }

    const opcode = MANEUVER_OPCODES[current.currentStep.maneuver] || 0x01;
    const distanceMeters = Math.min(65535, Math.max(0, Math.round(current.distanceToManeuverMeters)));

    let laneBitmask = 0;
    if (current.currentStep.lanes && current.showLanes) {
      current.currentStep.lanes.slice(0, 8).forEach((lane, idx) => {
        if (lane.isRecommended) {
          laneBitmask |= (1 << idx);
        }
      });
    }

    const cleanRoadName = this.getCleanRoadName(current.currentStep.streetName);

    const currentState: CachedTbtState = {
      opcode,
      distanceMeters,
      laneBitmask,
      cleanRoadName
    };

    let flags = 0;
    const changedFields: string[] = [];

    if (!previous || forceFullSync) {
      flags = TBT_DELTA_FLAGS.FULL_SYNC |
              TBT_DELTA_FLAGS.HAS_OPCODE |
              TBT_DELTA_FLAGS.HAS_DISTANCE |
              TBT_DELTA_FLAGS.HAS_LANES |
              TBT_DELTA_FLAGS.HAS_ROAD_NAME;
      changedFields.push('FULL_SYNC', 'OPCODE', 'DISTANCE', 'LANES', 'ROAD_NAME');
    } else {
      if (opcode !== previous.opcode) {
        flags |= TBT_DELTA_FLAGS.HAS_OPCODE;
        changedFields.push('OPCODE');
      }
      if (distanceMeters !== previous.distanceMeters) {
        flags |= TBT_DELTA_FLAGS.HAS_DISTANCE;
        changedFields.push('DISTANCE');
      }
      if (laneBitmask !== previous.laneBitmask) {
        flags |= TBT_DELTA_FLAGS.HAS_LANES;
        changedFields.push('LANES');
      }
      if (cleanRoadName !== previous.cleanRoadName) {
        flags |= TBT_DELTA_FLAGS.HAS_ROAD_NAME;
        changedFields.push('ROAD_NAME');
      }
    }

    if (flags === 0) {
      return {
        packet: new Uint8Array(0),
        newState: currentState,
        flags: 0,
        changedFields: []
      };
    }

    if (alwaysIncludeOpcode && !(flags & TBT_DELTA_FLAGS.HAS_OPCODE)) {
      flags |= TBT_DELTA_FLAGS.HAS_OPCODE;
      changedFields.push('OPCODE');
    }

    // Ultra Compression: 1-byte distance when distance <= 255m
    const is8BitDist = useUltraCompression && (flags & TBT_DELTA_FLAGS.HAS_DISTANCE) && distanceMeters <= 255;
    if (is8BitDist) {
      flags |= TBT_DELTA_FLAGS.HAS_DIST_8BIT;
    }

    // Ultra Compression: Tokenize road name prefix
    const roadNameBytes = (flags & TBT_DELTA_FLAGS.HAS_ROAD_NAME)
      ? (useUltraCompression ? this.tokenizeRoadName(cleanRoadName) : TEXT_ENCODER.encode(cleanRoadName))
      : new Uint8Array(0);

    // Calculate dynamic buffer size
    let payloadSize = 1; // Flags byte
    if (flags & TBT_DELTA_FLAGS.HAS_OPCODE) payloadSize += 1;
    if (flags & TBT_DELTA_FLAGS.HAS_DISTANCE) {
      payloadSize += is8BitDist ? 1 : 2;
    }
    if (flags & TBT_DELTA_FLAGS.HAS_LANES) payloadSize += 1;
    if (flags & TBT_DELTA_FLAGS.HAS_ROAD_NAME) payloadSize += 1 + roadNameBytes.length;

    const packet = new Uint8Array(payloadSize);
    let offset = 0;

    packet[offset++] = flags;

    if (flags & TBT_DELTA_FLAGS.HAS_OPCODE) {
      packet[offset++] = opcode;
    }

    if (flags & TBT_DELTA_FLAGS.HAS_DISTANCE) {
      if (is8BitDist) {
        packet[offset++] = distanceMeters & 0xff; // 1 byte
      } else {
        packet[offset++] = (distanceMeters >> 8) & 0xff; // High byte
        packet[offset++] = distanceMeters & 0xff;        // Low byte
      }
    }

    if (flags & TBT_DELTA_FLAGS.HAS_LANES) {
      packet[offset++] = laneBitmask;
    }

    if (flags & TBT_DELTA_FLAGS.HAS_ROAD_NAME) {
      packet[offset++] = roadNameBytes.length;
      packet.set(roadNameBytes, offset);
    }

    return {
      packet,
      newState: currentState,
      flags,
      changedFields
    };
  }

  /**
   * Encodes standard static full Turn-by-Turn navigation state packet.
   */
  static encodeTbtPacket(state: TbtGuidanceState | null): Uint8Array {
    if (!state || !state.currentStep) {
      return new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00]);
    }

    const maneuverOpcode = MANEUVER_OPCODES[state.currentStep.maneuver] || 0x01;
    const distanceMeters = Math.min(65535, Math.max(0, Math.round(state.distanceToManeuverMeters)));

    let laneBitmask = 0;
    if (state.currentStep.lanes && state.showLanes) {
      state.currentStep.lanes.slice(0, 8).forEach((lane, idx) => {
        if (lane.isRecommended) {
          laneBitmask |= (1 << idx);
        }
      });
    }

    const cleanRoadName = this.getCleanRoadName(state.currentStep.streetName);
    const roadNameBytes = TEXT_ENCODER.encode(cleanRoadName);

    const packet = new Uint8Array(5 + roadNameBytes.length);
    packet[0] = maneuverOpcode;
    packet[1] = (distanceMeters >> 8) & 0xff;
    packet[2] = distanceMeters & 0xff;
    packet[3] = laneBitmask;
    packet[4] = roadNameBytes.length;
    packet.set(roadNameBytes, 5);

    return packet;
  }

  /**
   * Encodes real road intersection cross-street branches into a minimal binary stream.
   * Format: [X1_start, Y1_start, X1_end, Y1_end, X2_start, Y2_start, X2_end, Y2_end, ...]
   * Total size: Exactly 4 bytes per branch (e.g. 2 side roads = 8 bytes, 0 bytes if disabled).
   */
  static encodeIntersectionsPacket(segments: Array<{ x1: number; y1: number; x2: number; y2: number }> | null, maxBranches: number = 8): Uint8Array {
    if (!segments || segments.length === 0) {
      return new Uint8Array(0);
    }

    const validSegments = segments.slice(0, maxBranches);
    const bytes = new Uint8Array(validSegments.length * 4);

    for (let i = 0; i < validSegments.length; i++) {
      const seg = validSegments[i];
      const offset = i * 4;
      bytes[offset] = Math.min(255, Math.max(0, Math.round(seg.x1)));
      bytes[offset + 1] = Math.min(255, Math.max(0, Math.round(seg.y1)));
      bytes[offset + 2] = Math.min(255, Math.max(0, Math.round(seg.x2)));
      bytes[offset + 3] = Math.min(255, Math.max(0, Math.round(seg.y2)));
    }

    return bytes;
  }

  /**
   * Encodes active HUD streams into a 2-section Combined Frame.
   * Frame Layout:
   *   Byte 0: Length of Section B (Intersections, uint8, max 255)
   *   Byte 1: Length of Section C (TBT Delta, uint8, max 255)
   *   Payload: Section B bytes + Section C bytes
   */
  static encodeCombinedFrame(
    intersectionsBytes: Uint8Array,
    tbtBytes: Uint8Array
  ): Uint8Array {
    const lenB = Math.min(255, intersectionsBytes.length);
    const lenC = Math.min(255, tbtBytes.length);

    const frame = new Uint8Array(2 + lenB + lenC);
    frame[0] = lenB;
    frame[1] = lenC;

    frame.set(intersectionsBytes.subarray(0, lenB), 2);
    frame.set(tbtBytes.subarray(0, lenC), 2 + lenB);

    return frame;
  }

  /**
   * Encodes a Hardware Control command packet for ESP32 display.
   * [0xFF, Opcode, Value]
   * Opcode 0x01: Brightness (0..100)
   * Opcode 0x02: Color Theme (0x01=White, 0x02=Cyan, 0x03=Amber, 0x04=Emerald, 0x05=Monochrome, 0x06=GTA 6 Pink)
   * Opcode 0x03: Road Stroke Width (1..30 px)
   */
  static encodeControlBrightness(brightnessPct: number): Uint8Array {
    return new Uint8Array([0xFF, 0x01, Math.min(100, Math.max(0, Math.round(brightnessPct)))]);
  }

  static encodeControlTheme(themeId: string): Uint8Array {
    const opcodeMap: Record<string, number> = {
      white: 0x01,
      cyan: 0x02,
      amber: 0x03,
      emerald: 0x04,
      monochrome: 0x05,
      gta6_pink: 0x06
    };
    return new Uint8Array([0xFF, 0x02, opcodeMap[themeId] || 0x01]);
  }

  static encodeControlRoadWidth(widthPx: number): Uint8Array {
    const clampedWidth = Math.min(30, Math.max(1, Math.round(widthPx)));
    return new Uint8Array([0xFF, 0x03, clampedWidth]);
  }

  /**
   * Encodes HUD View & Perspective settings (Opcode 0x06 on Control Characteristic).
   * Format: [0xFF, 0x06, riderY240 (60..210), arrowSizePx (6..28), flags, heading_H, heading_L, tiltDeg (0..65), (optional) tbtHeightPct (15..35)]
   */
  static encodeControlHudView(params: {
    riderY240: number;
    arrowSizePx: number;
    bleCompression?: boolean;
    showTurnByTurn: boolean;
    showGhostRoads: boolean;
    is3D: boolean;
    headingDeg: number;
    displayRotation?: 0 | 90 | 180 | 270;
    tiltAngle?: number;
    tbtHeightPercent?: number;
  }): Uint8Array {
    const riderY = Math.min(210, Math.max(60, Math.round(params.riderY240)));
    const arrowSize = Math.min(28, Math.max(6, Math.round(params.arrowSizePx)));
    const rotBits = ((Math.round((params.displayRotation || 0) / 90)) & 0x03);
    const flags =
      (params.showTurnByTurn ? 2 : 0) |
      (params.showGhostRoads ? 4 : 0) |
      (params.is3D ? 8 : 0) |
      (rotBits << 6);
    const heading = ((Math.round(params.headingDeg) % 360) + 360) % 360;
    const tiltByte = params.is3D ? Math.min(65, Math.max(0, Math.round(params.tiltAngle ?? 45))) : 0;

    if (params.tbtHeightPercent !== undefined) {
      const tbtPct = Math.min(35, Math.max(15, Math.round(params.tbtHeightPercent)));
      return new Uint8Array([
        0xFF,
        0x06,
        riderY,
        arrowSize,
        flags,
        (heading >> 8) & 0xFF,
        heading & 0xFF,
        tiltByte,
        tbtPct
      ]);
    }

    return new Uint8Array([
      0xFF,
      0x06,
      riderY,
      arrowSize,
      flags,
      (heading >> 8) & 0xFF,
      heading & 0xFF,
      tiltByte
    ]);
  }

  /**
   * Encodes Dashboard & Navigation Mode State + Destination Compass Vector (Opcode 0x07).
   * Format: [0xFF, 0x07, dashCode, navCode, brg_H, brg_L, dist_H, dist_L, (optional) nameLen, ...nameUtf8]
   */
  static encodeControlModeState(params: {
    dashboardMode?: 'hud' | 'bike_computer' | 'options';
    navigationMode?: 'route' | 'compass';
    destBearingDeg?: number;
    destDistMeters?: number;
    destName?: string;
  }): Uint8Array {
    const dashCode = params.dashboardMode === 'bike_computer' ? 1 : params.dashboardMode === 'options' ? 2 : 0;
    const navCode = params.navigationMode === 'compass' ? 1 : 0;
    const brg = ((Math.round(params.destBearingDeg || 0) % 360) + 360) % 360;
    const dist = Math.min(65535, Math.max(0, Math.round(params.destDistMeters || 0)));
    const rawName = (params.destName || '').trim();
    const encodedName = rawName ? TEXT_ENCODER.encode(rawName).slice(0, 47) : null;

    const totalLen = encodedName && encodedName.length > 0 ? 9 + encodedName.length : 8;
    const out = new Uint8Array(totalLen);
    out[0] = 0xFF;
    out[1] = 0x07;
    out[2] = dashCode;
    out[3] = navCode;
    out[4] = (brg >> 8) & 0xFF;
    out[5] = brg & 0xFF;
    out[6] = (dist >> 8) & 0xFF;
    out[7] = dist & 0xFF;
    if (encodedName && encodedName.length > 0) {
      out[8] = encodedName.length;
      out.set(encodedName, 9);
    }
    return out;
  }

  /**
   * Encodes Screen Geometry (Opcode 0x04) to dynamically configure ESP32 HUD clipping and bezel.
   * Format: [0xFF, 0x04, Shape (0=Circle, 1=Cube), Width_H, Width_L, Height_H, Height_L, Diameter_H, Diameter_L]
   */
  static encodeControlScreenGeometry(
    shape: 'circle' | 'cube',
    width: number = 240,
    height: number = 240,
    diameter: number = 240
  ): Uint8Array {
    const shapeCode = shape === 'circle' ? 0x00 : 0x01;
    const w = Math.min(65535, Math.max(32, Math.round(width)));
    const h = Math.min(65535, Math.max(32, Math.round(height)));
    const d = Math.min(65535, Math.max(32, Math.round(diameter)));

    return new Uint8Array([
      0xFF,
      0x04,
      shapeCode,
      (w >> 8) & 0xFF,
      w & 0xFF,
      (h >> 8) & 0xFF,
      h & 0xFF,
      (d >> 8) & 0xFF,
      d & 0xFF
    ]);
  }

  /**
   * Decodes incoming Hardware Descriptor Packet [0xAA, TypeByte, Width_H, Width_L, Height_H, Height_L, (Opt) ProtoVer, FwMajor, FwMinor, FwPatch, (Opt) CapFlags]
   */
  static decodeHardwareDescriptor(bytes: Uint8Array): HardwareDisplayDescriptor | null {
    if (!bytes || bytes.length < 2 || bytes[0] !== 0xAA) {
      return null;
    }

    const typeCode = bytes[1];
    const known = HARDWARE_DISPLAY_TYPES[typeCode];

    let protocolVersion = '1.0';
    let firmwareVersion = '1.0.0';

    if (bytes.length >= 10) {
      protocolVersion = `${bytes[6]}.0`;
      firmwareVersion = `${bytes[7]}.${bytes[8]}.${bytes[9]}`;
    }

    const capFlags = bytes.length >= 11 ? bytes[10] : undefined;
    const capabilities: BoardCapabilities | undefined =
      capFlags !== undefined
        ? {
            supportsColorTheme: (capFlags & 0x01) !== 0,
            supportsBrightness: (capFlags & 0x02) !== 0,
            supportsRotation: (capFlags & 0x04) !== 0,
            supportsMapStore: (capFlags & 0x40) !== 0
          }
        : undefined;

    const transmittedWidth = bytes.length >= 6 ? ((bytes[2] << 8) | bytes[3]) : 0;
    const transmittedHeight = bytes.length >= 6 ? ((bytes[4] << 8) | bytes[5]) : 0;

    if (known) {
      return {
        ...known,
        hardwareTypeId: typeCode,
        width: transmittedWidth > 0 ? transmittedWidth : known.width,
        height: transmittedHeight > 0 ? transmittedHeight : known.height,
        protocolVersion,
        firmwareVersion,
        isCompatible: true,
        ...(capFlags !== undefined ? { capFlags, capabilities } : {})
      };
    }

    if (bytes.length >= 6) {
      const width = (bytes[2] << 8) | bytes[3];
      const height = (bytes[4] << 8) | bytes[5];
      return {
        displayType: 'CUSTOM',
        hardwareTypeId: typeCode,
        shape: width === height ? 'circle' : 'cube',
        width,
        height,
        diameter: Math.min(width, height),
        displayName: `Custom Display (${width}×${height})`,
        hasTouch: false,
        protocolVersion,
        firmwareVersion,
        isCompatible: true,
        ...(capFlags !== undefined ? { capFlags, capabilities } : {})
      };
    }

    return null;
  }

  /**
   * Decodes an Input Signal Event packet from the ESP32 (Opcode 0xBB).
   * Packet Format: [0xBB, SignalCode (1B), Param1_H (1B), Param1_L (1B), Param2_H (1B), Param2_L (1B)]
   */
  static decodeSignalPacket(data: Uint8Array): KilasSignalPacket | null {
    if (data.length < 2 || data[0] !== 0xBB) {
      return null;
    }

    const signal: KilasSignal = data[1];
    let param1 = 0;
    let param2 = 0;

    if (data.length >= 6) {
      param1 = (data[2] << 8) | data[3];
      param2 = (data[4] << 8) | data[5];
    } else if (data.length >= 4) {
      param1 = data[2];
      param2 = data[3];
    } else if (data.length >= 3) {
      param1 = data[2];
    }

    return { signal, param1, param2 };
  }

  /**
   * Compatibility alias for decoding touch/signal packets (Opcode 0xBB).
   */
  static decodeTouchEvent(data: Uint8Array): KilasSignalPacket | null {
    return BlePacketProtocol.decodeSignalPacket(data);
  }

  /**
   * Encodes an Input Signal Event packet (Opcode 0xBB).
   */
  static encodeSignalPacket(signal: KilasSignal, param1: number = 0, param2: number = 0): Uint8Array {
    const packet = new Uint8Array(6);
    packet[0] = 0xBB;
    packet[1] = signal;
    packet[2] = (param1 >> 8) & 0xFF;
    packet[3] = param1 & 0xFF;
    packet[4] = (param2 >> 8) & 0xFF;
    packet[5] = param2 & 0xFF;
    return packet;
  }

  /**
   * Compatibility alias for encoding touch/signal packets (Opcode 0xBB).
   */
  static encodeTouchEvent(gesture: KilasSignal, x: number = 0, y: number = 0): Uint8Array {
    return BlePacketProtocol.encodeSignalPacket(gesture, x, y);
  }

  /**
   * Encodes periodic live Telemetry & Battery synchronization packet (Opcode 0x05 on Control Characteristic).
   * Format: [0xFF, 0x05, PhoneBat, HudBat, Spd_H, Spd_L, Dist_B3..B0, Time_B3..B0, Accu_H, Accu_L, Hr, Min]
   */
  static encodeTelemetrySync(data: TelemetrySyncData): Uint8Array {
    const packet = new Uint8Array(18);
    packet[0] = 0xFF;
    packet[1] = 0x05;
    packet[2] = Math.min(100, Math.max(0, Math.round(data.phoneBattery)));
    packet[3] = Math.min(100, Math.max(0, Math.round(data.hudBattery ?? 100)));

    const spdX10 = Math.min(65535, Math.max(0, Math.round(data.speedKmh * 10)));
    packet[4] = (spdX10 >> 8) & 0xFF;
    packet[5] = spdX10 & 0xFF;

    const dist = Math.min(0xFFFFFFFF, Math.max(0, Math.round(data.tripDistMeters)));
    packet[6] = (dist >> 24) & 0xFF;
    packet[7] = (dist >> 16) & 0xFF;
    packet[8] = (dist >> 8) & 0xFF;
    packet[9] = dist & 0xFF;

    const elapsed = Math.min(0xFFFFFFFF, Math.max(0, Math.round(data.elapsedSeconds)));
    packet[10] = (elapsed >> 24) & 0xFF;
    packet[11] = (elapsed >> 16) & 0xFF;
    packet[12] = (elapsed >> 8) & 0xFF;
    packet[13] = elapsed & 0xFF;

    const accuX10 = Math.min(65535, Math.max(0, Math.round((data.accuVolts ?? 0) * 10)));
    packet[14] = (accuX10 >> 8) & 0xFF;
    packet[15] = accuX10 & 0xFF;

    const d = new Date();
    packet[16] = data.clockHour !== undefined ? data.clockHour : d.getHours();
    packet[17] = data.clockMinute !== undefined ? data.clockMinute : d.getMinutes();

    return packet;
  }

  /**
   * Decodes live Telemetry & Battery synchronization packet (Opcode 0x05).
   */
  static decodeTelemetrySync(bytes: Uint8Array): TelemetrySyncData | null {
    if (!bytes || bytes.length < 16 || bytes[0] !== 0xFF || bytes[1] !== 0x05) {
      return null;
    }

    const phoneBattery = bytes[2];
    const hudBattery = bytes[3];
    const speedKmh = ((bytes[4] << 8) | bytes[5]) / 10;
    const tripDistMeters = ((bytes[6] << 24) | (bytes[7] << 16) | (bytes[8] << 8) | bytes[9]) >>> 0;
    const elapsedSeconds = ((bytes[10] << 24) | (bytes[11] << 16) | (bytes[12] << 8) | bytes[13]) >>> 0;
    const accuVolts = ((bytes[14] << 8) | bytes[15]) / 10;
    const clockHour = bytes.length >= 18 ? bytes[16] : undefined;
    const clockMinute = bytes.length >= 18 ? bytes[17] : undefined;

    return {
      phoneBattery,
      hudBattery,
      speedKmh,
      tripDistMeters,
      elapsedSeconds,
      accuVolts: accuVolts > 0 ? accuVolts : undefined,
      clockHour,
      clockMinute
    };
  }

  /**
   * Encodes Track Upload Header packet (Opcode 0xFD 0x01) for standalone GPX storage in ESP32 Flash.
   */
  static encodeTrackUploadHeader(
    routeId: number,
    name: string,
    totalDistanceMeters: number,
    pointCount: number
  ): Uint8Array {
    const cleanName = name.slice(0, 31);
    const nameBytes = TEXT_ENCODER.encode(cleanName);

    const packet = new Uint8Array(11 + nameBytes.length);
    packet[0] = 0xFD;
    packet[1] = 0x01;
    packet[2] = (routeId >> 8) & 0xFF;
    packet[3] = routeId & 0xFF;
    packet[4] = (pointCount >> 8) & 0xFF;
    packet[5] = pointCount & 0xFF;

    const dist = Math.round(totalDistanceMeters);
    packet[6] = (dist >> 24) & 0xFF;
    packet[7] = (dist >> 16) & 0xFF;
    packet[8] = (dist >> 8) & 0xFF;
    packet[9] = dist & 0xFF;

    packet[10] = nameBytes.length;
    packet.set(nameBytes, 11);

    return packet;
  }

  /**
   * Decodes Track Upload Header packet (Opcode 0xFD 0x01).
   */
  static decodeTrackUploadHeader(bytes: Uint8Array): {
    routeId: number;
    pointCount: number;
    totalDistanceMeters: number;
    name: string;
  } | null {
    if (!bytes || bytes.length < 11 || bytes[0] !== 0xFD || bytes[1] !== 0x01) {
      return null;
    }

    const routeId = (bytes[2] << 8) | bytes[3];
    const pointCount = (bytes[4] << 8) | bytes[5];
    const totalDistanceMeters = ((bytes[6] << 24) | (bytes[7] << 16) | (bytes[8] << 8) | bytes[9]) >>> 0;
    const nameLen = bytes[10];
    const nameBytes = bytes.slice(11, 11 + nameLen);
    const name = TEXT_DECODER.decode(nameBytes);

    return { routeId, pointCount, totalDistanceMeters, name };
  }

  /**
   * Encodes a chunk of route coordinates for Track Upload (Opcode 0xFD 0x02).
   * 8 bytes per point: Lat * 1e6 (4B int32 BE), Lng * 1e6 (4B int32 BE)
   */
  static encodeTrackPointChunk(
    routeId: number,
    chunkIndex: number,
    points: Array<{ lat: number; lng: number }>
  ): Uint8Array {
    const ptCount = points.length;
    const packet = new Uint8Array(7 + ptCount * 8);

    packet[0] = 0xFD;
    packet[1] = 0x02;
    packet[2] = (routeId >> 8) & 0xFF;
    packet[3] = routeId & 0xFF;
    packet[4] = (chunkIndex >> 8) & 0xFF;
    packet[5] = chunkIndex & 0xFF;
    packet[6] = ptCount;

    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    for (let i = 0; i < ptCount; i++) {
      const offset = 7 + i * 8;
      view.setInt32(offset, Math.round(points[i].lat * 1e6), false); // Big-endian
      view.setInt32(offset + 4, Math.round(points[i].lng * 1e6), false);
    }

    return packet;
  }

  /**
   * Decodes a chunk of route coordinates for Track Upload (Opcode 0xFD 0x02).
   */
  static decodeTrackPointChunk(bytes: Uint8Array): {
    routeId: number;
    chunkIndex: number;
    points: Array<{ lat: number; lng: number }>;
  } | null {
    if (!bytes || bytes.length < 7 || bytes[0] !== 0xFD || bytes[1] !== 0x02) {
      return null;
    }

    const routeId = (bytes[2] << 8) | bytes[3];
    const chunkIndex = (bytes[4] << 8) | bytes[5];
    const ptCount = bytes[6];
    const points: Array<{ lat: number; lng: number }> = [];

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < ptCount; i++) {
      const offset = 7 + i * 8;
      if (offset + 8 <= bytes.length) {
        const lat = view.getInt32(offset, false) / 1e6;
        const lng = view.getInt32(offset + 4, false) / 1e6;
        points.push({ lat, lng });
      }
    }

    return { routeId, chunkIndex, points };
  }

  /**
   * Encodes Track Upload Finalize packet (Opcode 0xFD 0x03).
   */
  static encodeTrackUploadFinalize(routeId: number): Uint8Array {
    return new Uint8Array([0xFD, 0x03, (routeId >> 8) & 0xFF, routeId & 0xFF]);
  }

  /**
   * Encodes a request to list available ride logs on ESP32 Flash (Opcode 0xFE 0x01).
   */
  static encodeQueryLogsRequest(): Uint8Array {
    return new Uint8Array([0xFE, 0x01]);
  }

  /**
   * Decodes the list of available ride logs from ESP32 Flash (Opcode 0xFE 0x01 response).
   */
  static decodeQueryLogsResponse(bytes: Uint8Array): Array<{
    filename: string;
    startTimestamp: number;
    pointCount: number;
    totalDistanceMeters: number;
    isSynced: boolean;
  }> {
    if (!bytes || bytes.length < 3 || bytes[0] !== 0xFE || bytes[1] !== 0x01) {
      return [];
    }

    const count = bytes[2];
    const list: Array<{
      filename: string;
      startTimestamp: number;
      pointCount: number;
      totalDistanceMeters: number;
      isSynced: boolean;
    }> = [];

    let offset = 3;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    for (let i = 0; i < count; i++) {
      if (offset + 1 >= bytes.length) break;
      const fnLen = bytes[offset++];
      if (offset + fnLen + 13 > bytes.length) break;

      const fnBytes = bytes.slice(offset, offset + fnLen);
      const filename = TEXT_DECODER.decode(fnBytes);
      offset += fnLen;

      const startTimestamp = view.getUint32(offset, false);
      const pointCount = view.getUint32(offset + 4, false);
      const totalDistanceMeters = view.getUint32(offset + 8, false);
      const isSynced = bytes[offset + 12] === 1;
      offset += 13;

      list.push({
        filename,
        startTimestamp,
        pointCount,
        totalDistanceMeters,
        isSynced
      });
    }

    return list;
  }

  /**
   * Encodes a request to read a chunk from a specific ride log (Opcode 0xFE 0x02).
   */
  static encodeReadLogChunkRequest(filename: string, byteOffset: number, maxLen = 256): Uint8Array {
    const fnBytes = TEXT_ENCODER.encode(filename);
    const packet = new Uint8Array(9 + fnBytes.length);

    packet[0] = 0xFE;
    packet[1] = 0x02;
    packet[2] = (byteOffset >> 24) & 0xFF;
    packet[3] = (byteOffset >> 16) & 0xFF;
    packet[4] = (byteOffset >> 8) & 0xFF;
    packet[5] = byteOffset & 0xFF;
    packet[6] = (maxLen >> 8) & 0xFF;
    packet[7] = maxLen & 0xFF;
    packet[8] = fnBytes.length;
    packet.set(fnBytes, 9);

    return packet;
  }

  /**
   * Encodes a response chunk containing binary log data from ESP32 (Opcode 0xFE 0x02).
   */
  static encodeReadLogChunkResponse(offset: number, data: Uint8Array): Uint8Array {
    const packet = new Uint8Array(8 + data.length);
    packet[0] = 0xFE;
    packet[1] = 0x02;
    packet[2] = (offset >> 24) & 0xFF;
    packet[3] = (offset >> 16) & 0xFF;
    packet[4] = (offset >> 8) & 0xFF;
    packet[5] = offset & 0xFF;
    packet[6] = (data.length >> 8) & 0xFF;
    packet[7] = data.length & 0xFF;
    packet.set(data, 8);
    return packet;
  }

  /**
   * Decodes a response chunk containing binary log data from ESP32 (Opcode 0xFE 0x02).
   */
  static decodeReadLogChunkResponse(bytes: Uint8Array): { offset: number; data: Uint8Array } | null {
    if (!bytes || bytes.length < 8 || bytes[0] !== 0xFE || bytes[1] !== 0x02) {
      return null;
    }

    const offset = ((bytes[2] << 24) | (bytes[3] << 16) | (bytes[4] << 8) | bytes[5]) >>> 0;
    const len = (bytes[6] << 8) | bytes[7];
    const data = bytes.slice(8, 8 + len);

    return { offset, data };
  }

  /**
   * Encodes a request to mark a ride log as synced on the ESP32 (Opcode 0xFE 0x03).
   */
  static encodeMarkLogSyncedRequest(filename: string): Uint8Array {
    const fnBytes = TEXT_ENCODER.encode(filename);
    const packet = new Uint8Array(3 + fnBytes.length);
    packet[0] = 0xFE;
    packet[1] = 0x03;
    packet[2] = fnBytes.length;
    packet.set(fnBytes, 3);
    return packet;
  }

  /**
   * Encodes a request to wipe all ride logs from ESP32 Flash (Opcode 0xFE 0x04).
   */
  static encodeWipeLogsRequest(): Uint8Array {
    return new Uint8Array([0xFE, 0x04]);
  }

  /**
   * Unpacks a 24-byte binary GpsLogFileHeader struct directly from ESP32 Flash LittleFS log files.
   */
  static decodeGpsLogHeader(buffer: ArrayBuffer | Uint8Array): GpsLogFileHeaderRecord | null {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 24) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint16(0, true); // Little-endian (ESP32)
    if (magic !== 0x4B4C) {
      return null;
    }

    return {
      magic,
      version: view.getUint8(2),
      isSynced: view.getUint8(3) === 1,
      startTimestamp: view.getUint32(4, true),
      endTimestamp: view.getUint32(8, true),
      pointCount: view.getUint32(12, true),
      totalDistanceMeters: view.getUint32(16, true),
      maxSpeedKmh: view.getUint16(20, true) / 10.0
    };
  }

  /**
   * Unpacks an array of 16-byte packed GpsLogPoint structs directly from binary log streams.
   */
  static decodeGpsLogPoints(
    buffer: ArrayBuffer | Uint8Array,
    byteOffset = 24
  ): Array<{ timestamp: number; lat: number; lng: number; altitude: number; speedKmh: number }> {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const points: Array<{ timestamp: number; lat: number; lng: number; altitude: number; speedKmh: number }> = [];

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const totalBytes = bytes.byteLength;

    for (let offset = byteOffset; offset + 16 <= totalBytes; offset += 16) {
      const timestamp = view.getUint32(offset, true);
      const lat = view.getInt32(offset + 4, true) / 1e6;
      const lng = view.getInt32(offset + 8, true) / 1e6;
      const altitude = view.getInt16(offset + 12, true);
      const speedKmh = view.getUint16(offset + 14, true) / 10.0;

      points.push({ timestamp, lat, lng, altitude, speedKmh });
    }

    return points;
  }

  /**
   * Unpacks a 42-byte SavedRouteHeader struct from ESP32 Flash `/tracks/` binary files.
   */
  static decodeSavedRouteHeader(buffer: ArrayBuffer | Uint8Array): SavedRouteHeaderRecord | null {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 42) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint16(0, true);
    if (magic !== 0x5452) {
      return null;
    }

    const routeId = view.getUint16(2, true);
    const pointCount = view.getUint16(4, true);
    const totalDistanceMeters = view.getUint32(6, true);
    const nameBytes = bytes.slice(10, 42);

    // Find null terminator
    let nullIdx = nameBytes.indexOf(0);
    if (nullIdx === -1) nullIdx = nameBytes.length;
    const name = TEXT_DECODER.decode(nameBytes.slice(0, nullIdx));

    return {
      magic,
      routeId,
      pointCount,
      totalDistanceMeters,
      name
    };
  }

  /**
   * Encodes BLE OTA BEGIN command (39 bytes):
   * [0x01, total_size_u32_be(4), chunk_size_u16_be(2), sha256(32)]
   */
  static encodeOtaBegin(totalSize: number, chunkSize: number, sha256: Uint8Array): Uint8Array {
    if (!sha256 || sha256.length !== 32) {
      throw new RangeError('OTA SHA-256 digest must be exactly 32 bytes');
    }
    const packet = new Uint8Array(39);
    const size = Math.max(0, Math.floor(totalSize)) >>> 0;
    const chunk = Math.max(0, Math.min(0xFFFF, Math.floor(chunkSize)));
    packet[0] = OTA_CMD.BEGIN;
    packet[1] = (size >>> 24) & 0xFF;
    packet[2] = (size >>> 16) & 0xFF;
    packet[3] = (size >>> 8) & 0xFF;
    packet[4] = size & 0xFF;
    packet[5] = (chunk >>> 8) & 0xFF;
    packet[6] = chunk & 0xFF;
    packet.set(sha256, 7);
    return packet;
  }

  /**
   * Encodes BLE OTA DATA command (3..512 bytes):
   * [0x02, seq_u16_be(2), payload(1..N)]
   */
  static encodeOtaData(seq: number, payload: Uint8Array): Uint8Array {
    const seqNum = Math.max(0, Math.floor(seq)) & 0xFFFF;
    const packet = new Uint8Array(3 + payload.length);
    packet[0] = OTA_CMD.DATA;
    packet[1] = (seqNum >>> 8) & 0xFF;
    packet[2] = seqNum & 0xFF;
    packet.set(payload, 3);
    return packet;
  }

  /**
   * Encodes BLE OTA END command (1 byte): [0x03]
   */
  static encodeOtaEnd(): Uint8Array {
    return new Uint8Array([OTA_CMD.END]);
  }

  /**
   * Encodes BLE OTA ABORT command (1 byte): [0x04]
   */
  static encodeOtaAbort(): Uint8Array {
    return new Uint8Array([OTA_CMD.ABORT]);
  }

  /**
   * Decodes inbound BLE OTA notification packet from ESP32 on OTA_CHAR.
   */
  static decodeOtaResponse(bytes: Uint8Array): OtaResponse | null {
    if (!bytes || bytes.length < 2) {
      return null;
    }
    switch (bytes[0]) {
      case OTA_RSP.BEGIN_ACK:
        if (bytes.length < 4) return null;
        return {
          type: 'begin_ack',
          status: bytes[1],
          maxChunk: (bytes[2] << 8) | bytes[3]
        };
      case OTA_RSP.PROGRESS_ACK:
        if (bytes.length < 6) return null;
        return {
          type: 'progress_ack',
          status: bytes[1],
          receivedBytes: (((bytes[2] << 24) | (bytes[3] << 16) | (bytes[4] << 8) | bytes[5]) >>> 0)
        };
      case OTA_RSP.END_ACK:
        return {
          type: 'end_ack',
          status: bytes[1]
        };
      case OTA_RSP.ABORT_ACK:
        return {
          type: 'abort_ack',
          status: bytes[1]
        };
      default:
        return null;
    }
  }

  /**
   * Compares two semantic version strings (e.g. "1.2.3", "v1.10.0").
   * Returns -1 if a < b, 0 if a === b, 1 if a > b.
   */
  static compareSemver(a: string, b: string): number {
    const parse = (v: string): number[] =>
      v
        .trim()
        .replace(/^v/i, '')
        .split('-')[0]
        .split('+')[0]
        .split('.')
        .map((part) => {
          const n = parseInt(part, 10);
          return Number.isFinite(n) && n >= 0 ? n : 0;
        });

    const pa = parse(a || '0.0.0');
    const pb = parse(b || '0.0.0');
    const len = Math.max(pa.length, pb.length, 3);
    for (let i = 0; i < len; i++) {
      const na = pa[i] ?? 0;
      const nb = pb[i] ?? 0;
      if (na < nb) return -1;
      if (na > nb) return 1;
    }
    return 0;
  }

  /**
   * Encodes Live Map Pose command (Opcode 0xFF 0x08, 15 bytes) for Flat Map mode.
   */
  static encodeMapPoseCommand(
    lat: number,
    lng: number,
    headingDeg: number,
    scalePxPerMeter: number,
    opts: { flatMap: boolean }
  ): Uint8Array {
    const packet = new Uint8Array(15);
    const view = new DataView(packet.buffer);
    packet[0] = 0xFF;
    packet[1] = 0x08;
    view.setInt32(2, Math.round(lat * 1e7), true);
    view.setInt32(6, Math.round(lng * 1e7), true);
    const heading = ((Math.round(headingDeg) % 360) + 360) % 360;
    view.setUint16(10, heading, true);
    const scaleX100 = Math.min(65535, Math.max(10, Math.round(scalePxPerMeter * 100)));
    view.setUint16(12, scaleX100, true);
    packet[14] = opts.flatMap ? 1 : 0;
    return packet;
  }

  /**
   * Encodes Auto-Reroute toggle command (Opcode 0xFF 0x09, 3 bytes).
   */
  static encodeAutoRerouteCommand(enabled: boolean): Uint8Array {
    return new Uint8Array([0xFF, 0x09, enabled ? 1 : 0]);
  }

  /**
   * Encodes MAP_SYNC_CHAR Query Tiles frame (0x01), capped to 40 tiles.
   */
  static encodeMapQueryTiles(
    tiles: Array<{ tx: number; ty: number; crc16?: number }>
  ): Uint8Array {
    const batch = tiles.slice(0, 40);
    const packet = new Uint8Array(2 + batch.length * 10);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_QUERY;
    packet[1] = batch.length;
    for (let i = 0; i < batch.length; i++) {
      const offset = 2 + i * 10;
      view.setInt32(offset, Math.round(batch[i].tx), true);
      view.setInt32(offset + 4, Math.round(batch[i].ty), true);
      view.setUint16(offset + 8, (batch[i].crc16 ?? 0) & 0xffff, true);
    }
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Put Single Tile frame (0x05).
   */
  static encodeMapPutSingle(tx: number, ty: number, payload: Uint8Array): Uint8Array {
    const packet = new Uint8Array(11 + payload.length);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_PUT_SINGLE;
    view.setInt32(1, Math.round(tx), true);
    view.setInt32(5, Math.round(ty), true);
    view.setUint16(9, Math.min(0xFFFF, payload.length), true);
    packet.set(payload, 11);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Put Start frame (0x02).
   */
  static encodeMapPutStart(tx: number, ty: number, totalLen: number): Uint8Array {
    const packet = new Uint8Array(11);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_PUT_START;
    view.setInt32(1, Math.round(tx), true);
    view.setInt32(5, Math.round(ty), true);
    view.setUint16(9, Math.min(0xFFFF, Math.max(0, Math.round(totalLen))), true);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Put Chunk frame (0x03).
   */
  static encodeMapPutChunk(offset: number, chunk: Uint8Array): Uint8Array {
    const packet = new Uint8Array(3 + chunk.length);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_PUT_CHUNK;
    view.setUint16(1, Math.min(0xFFFF, Math.max(0, Math.round(offset))), true);
    packet.set(chunk, 3);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Put Commit frame (0x04).
   */
  static encodeMapPutCommit(tx: number, ty: number): Uint8Array {
    const packet = new Uint8Array(9);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_PUT_COMMIT;
    view.setInt32(1, Math.round(tx), true);
    view.setInt32(5, Math.round(ty), true);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Get Stats frame (0x06).
   */
  static encodeMapGetStats(): Uint8Array {
    return new Uint8Array([MAP_SYNC_OP_GET_STATS]);
  }

  /**
   * Encodes MAP_SYNC_CHAR Clear Cache frame (0x07).
   */
  static encodeMapClear(): Uint8Array {
    return new Uint8Array([MAP_SYNC_OP_CLEAR]);
  }

  /**
   * Encodes MAP_SYNC_CHAR Route Put Start frame (0x10).
   */
  static encodeRoutePutStart(routeId: number, totalLen: number): Uint8Array {
    const packet = new Uint8Array(5);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_ROUTE_PUT_START;
    view.setUint16(1, Math.min(0xFFFF, Math.max(0, Math.round(routeId))), true);
    view.setUint16(3, Math.min(0xFFFF, Math.max(0, Math.round(totalLen))), true);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Route Put Chunk frame (0x11).
   */
  static encodeRoutePutChunk(offset: number, chunk: Uint8Array): Uint8Array {
    const packet = new Uint8Array(3 + chunk.length);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_ROUTE_PUT_CHUNK;
    view.setUint16(1, Math.min(0xFFFF, Math.max(0, Math.round(offset))), true);
    packet.set(chunk, 3);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Route Put Commit frame (0x12).
   */
  static encodeRoutePutCommit(routeId: number): Uint8Array {
    const packet = new Uint8Array(3);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_ROUTE_PUT_COMMIT;
    view.setUint16(1, Math.min(0xFFFF, Math.max(0, Math.round(routeId))), true);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Route Put Single frame (0x13).
   */
  static encodeRoutePutSingle(routeId: number, payload: Uint8Array): Uint8Array {
    const packet = new Uint8Array(5 + payload.length);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_ROUTE_PUT_SINGLE;
    view.setUint16(1, Math.min(0xFFFF, Math.max(0, Math.round(routeId))), true);
    view.setUint16(3, Math.min(0xFFFF, payload.length), true);
    packet.set(payload, 5);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Route Clear frame (0x14).
   */
  static encodeRouteClear(): Uint8Array {
    return new Uint8Array([MAP_SYNC_OP_ROUTE_CLEAR]);
  }

  /**
   * Encodes MAP_SYNC_CHAR Trip List Request frame (0x20).
   */
  static encodeTripListRequest(): Uint8Array {
    return new Uint8Array([MAP_SYNC_OP_TRIP_LIST]);
  }

  /**
   * Encodes MAP_SYNC_CHAR Trip Read Chunk frame (0x21).
   */
  static encodeTripReadChunk(tripId: number, offset: number): Uint8Array {
    const packet = new Uint8Array(9);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_TRIP_READ_CHUNK;
    view.setUint32(1, tripId >>> 0, true);
    view.setUint32(5, offset >>> 0, true);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Trip Delete frame (0x22).
   */
  static encodeTripDelete(tripId: number): Uint8Array {
    const packet = new Uint8Array(5);
    const view = new DataView(packet.buffer);
    packet[0] = MAP_SYNC_OP_TRIP_DELETE;
    view.setUint32(1, tripId >>> 0, true);
    return packet;
  }

  /**
   * Encodes MAP_SYNC_CHAR Trip Clear All frame (0x23).
   */
  static encodeTripClearAll(): Uint8Array {
    return new Uint8Array([MAP_SYNC_OP_TRIP_CLEAR_ALL]);
  }

  /**
   * Encodes MAP_SYNC_CHAR Trip Set Recording frame (0x24).
   */
  static encodeTripSetRecording(enabled: boolean): Uint8Array {
    return new Uint8Array([MAP_SYNC_OP_TRIP_SET_RECORDING, enabled ? 1 : 0]);
  }

  /**
   * Decodes a `.atp` binary trip file ("ATP1") into a SavedRideLogRecord.
   */
  static decodeAtpTripBinary(bytes: Uint8Array): SavedRideLogRecord | null {
    if (!bytes || bytes.length < 20) {
      return null;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x31505441) {
      return null;
    }

    const tripId = view.getUint32(4, true);
    const distanceM = view.getUint32(8, true);
    const durationS = view.getUint32(12, true);
    const maxSpeedKmhX10 = view.getUint16(16, true);
    const headerPointCount = view.getUint16(18, true);

    const availableRecords = Math.floor((bytes.length - 20) / 12);
    const recordCount = Math.min(headerPointCount, availableRecords);
    const nowMs = Date.now();
    const startTimestamp = tripId >= 1_000_000_000 ? tripId : Math.max(0, Math.floor(nowMs / 1000) - durationS);
    const endTimestamp = startTimestamp + durationS;

    const points: SavedRideLogRecord['points'] = [];
    let elapsedS = 0;
    for (let i = 0; i < recordCount; i++) {
      const recOffset = 20 + i * 12;
      const lat = view.getInt32(recOffset, true) / 1e7;
      const lng = view.getInt32(recOffset + 4, true) / 1e7;
      const speedKmh = view.getUint16(recOffset + 8, true) / 10;
      const dtS = view.getUint16(recOffset + 10, true);
      elapsedS += dtS;
      points.push({
        timestamp: startTimestamp + elapsedS,
        lat,
        lng,
        altitude: 0,
        speedKmh
      });
    }

    return {
      id: `kilas_${tripId}`,
      filename: `kilas_trip_${tripId}.atp`,
      startTimestamp,
      endTimestamp,
      pointCount: points.length,
      totalDistanceMeters: distanceM,
      maxSpeedKmh: maxSpeedKmhX10 / 10,
      savedAt: nowMs,
      points
    };
  }

  /**
   * Decodes inbound MAP_SYNC_CHAR notification frames (0x81, 0x82, 0x83, 0x84, 0x85, 0x86).
   */
  static decodeMapSyncResponse(data: Uint8Array): MapSyncResponse | null {
    if (!data || data.length < 1) {
      return null;
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    switch (data[0]) {
      case MAP_SYNC_RSP_QUERY: {
        if (data.length < 11) return null;
        const count = data[1];
        if (count > 48) return null;
        const bitmaskBytes = Math.ceil(count / 8);
        if (data.length < 11 + bitmaskBytes) return null;
        const trailerOffset = 2 + bitmaskBytes;
        const backend = data[trailerOffset];
        if (backend > 2) return null;
        return {
          type: 'query_result',
          count,
          cachedBitmask: data.slice(2, trailerOffset),
          backend: backend as 0 | 1 | 2,
          cachedTiles: view.getUint32(trailerOffset + 1, true),
          freeKb: view.getUint32(trailerOffset + 5, true)
        };
      }
      case MAP_SYNC_RSP_TILE_ACK: {
        if (data.length < 19) return null;
        const backend = data[10];
        if (backend > 2) return null;
        return {
          type: 'tile_ack',
          status: data[1],
          tx: view.getInt32(2, true),
          ty: view.getInt32(6, true),
          backend: backend as 0 | 1 | 2,
          cachedTiles: view.getUint32(11, true),
          freeKb: view.getUint32(15, true)
        };
      }
      case MAP_SYNC_RSP_STATS: {
        if (data.length < 14) return null;
        const backend = data[1];
        if (backend > 2) return null;
        const baseStats = {
          type: 'stats' as const,
          backend: backend as 0 | 1 | 2,
          cachedTiles: view.getUint32(2, true),
          freeKb: view.getUint32(6, true),
          totalKb: view.getUint32(10, true)
        };
        if (data.length >= 21) {
          const flags = data[20];
          return {
            ...baseStats,
            tripCount: view.getUint16(14, true),
            tripUsedKb: view.getUint32(16, true),
            hasGps: (flags & 0x01) !== 0,
            tripRecordEnabled: (flags & 0x02) !== 0,
            tripRecordingActive: (flags & 0x04) !== 0
          };
        }
        return baseStats;
      }
      case MAP_SYNC_RSP_ROUTE_ACK: {
        if (data.length < 6) return null;
        return {
          type: 'route_ack',
          status: data[1],
          routeId: view.getUint16(2, true),
          pointCount: view.getUint16(4, true)
        };
      }
      case MAP_SYNC_RSP_TRIP_LIST: {
        if (data.length < 2) return null;
        const count = data[1];
        if (data.length < 2 + count * 14) return null;
        const trips: KilasTripSummary[] = [];
        for (let i = 0; i < count; i++) {
          const offset = 2 + i * 14;
          trips.push({
            tripId: view.getUint32(offset, true),
            distanceM: view.getUint32(offset + 4, true),
            durationS: view.getUint32(offset + 8, true),
            maxSpeedKmhX10: view.getUint16(offset + 12, true)
          });
        }
        return {
          type: 'trip_list',
          trips
        };
      }
      case MAP_SYNC_RSP_TRIP_CHUNK: {
        if (data.length < 14) return null;
        return {
          type: 'trip_chunk',
          status: data[1],
          tripId: view.getUint32(2, true),
          offset: view.getUint32(6, true),
          totalSize: view.getUint32(10, true),
          data: data.slice(14)
        };
      }
      default:
        return null;
    }
  }
}

export interface TelemetrySyncData {
  phoneBattery: number;
  hudBattery?: number;
  speedKmh: number;
  tripDistMeters: number;
  elapsedSeconds: number;
  accuVolts?: number;
  clockHour?: number;
  clockMinute?: number;
}

export interface GpsLogFileHeaderRecord {
  magic: number;
  version: number;
  isSynced: boolean;
  startTimestamp: number;
  endTimestamp: number;
  pointCount: number;
  totalDistanceMeters: number;
  maxSpeedKmh: number;
}

export interface SavedRouteHeaderRecord {
  magic: number;
  routeId: number;
  pointCount: number;
  totalDistanceMeters: number;
  name: string;
}

/**
 * Global Hardware Input Signals for Arahin Kilas
 * (Triggered by Handlebar Buttons, Rotary Jog Dials, CAN Bus, or Touchscreens)
 */
export enum KilasSignal {
  NONE = 0x00,
  TOGGLE_TBT = 0x01,          // Button 1 / Single Tap: Toggle TBT / Lane card
  RECENTER_GPS = 0x02,        // Button 2 / Double Tap: Toggle Look-Ahead mode / Snap back to center
  SWITCH_DASHBOARD = 0x03,    // Swipe Up / Button 1: Advance Carousel (HUD -> Dash -> Options)
  PREV_SCREEN = 0x04,         // Swipe Down: Reverse Carousel (Options -> Dash -> HUD)
  LOOK_AHEAD_FORWARD = 0x05,  // Rotary Right / Swipe Up (Look-Ahead Mode): Scale-Aware Forward (+50%)
  LOOK_AHEAD_BACK = 0x06,     // Rotary Left / Swipe Down (Look-Ahead Mode): Scale-Aware Back (-50%)
  SELECT_OPTION = 0x07,       // Tap / Click: Select / Toggle active row in Options
  CYCLE_THEME = 0x08,         // Button Long-Press: Cycle 5 optical color themes
  STEP_BRIGHTNESS = 0x09,     // Rotary Click: Step PWM screen brightness
  TOGGLE_REC = 0x0A,          // Long Press / Menu: Toggle manual flash GPX ride recording
  NEXT_OPTION = 0x0B,         // Rotary Down: Next option item
  PREV_OPTION = 0x0C,         // Rotary Up: Previous option item
  DISCONNECT = 0x0D,          // Options Menu: Intentional hardware-initiated BLE disconnect
  SET_ZOOM = 0x0E,            // Board->PWA zoom sync (param1 = scale_px_per_100m, e.g. 200 = 2.0 px/m)
  CUSTOM_SIGNAL = 0x0F,
  REROUTE_REQ = 0x10          // Board->PWA request immediate route recalculation
}

// Backward-compatibility alias
export const TouchGestureCode = KilasSignal;
export type TouchGestureCode = KilasSignal;

export interface KilasSignalPacket {
  signal: KilasSignal;
  param1: number;
  param2: number;
  // Compat aliases
  gesture?: KilasSignal;
  x?: number;
  y?: number;
}

export type TouchEventPacket = KilasSignalPacket;

export interface HardwareDisplayDescriptor {
  displayType: 'GC9A01_ROUND' | 'GC9A01_TOUCH' | 'SSD1306_OLED' | 'ST7789_RECT' | 'WAVESHARE_AMOLED_175' | 'CUSTOM';
  hardwareTypeId?: number;
  shape: 'circle' | 'cube';
  width: number;
  height: number;
  diameter: number;
  displayName: string;
  hasTouch?: boolean;
  protocolVersion?: string;
  firmwareVersion?: string;
  isCompatible?: boolean;
  capFlags?: number;
  capabilities?: BoardCapabilities;
}

export const HARDWARE_DISPLAY_TYPES: Record<number, HardwareDisplayDescriptor> = {
  0x00: {
    displayType: 'GC9A01_ROUND',
    hardwareTypeId: 0x00,
    shape: 'circle',
    width: 240,
    height: 240,
    diameter: 240,
    displayName: '1.28" Circular GC9A01 (240×240)',
    hasTouch: false
  },
  0x01: {
    displayType: 'SSD1306_OLED',
    hardwareTypeId: 0x01,
    shape: 'cube',
    width: 128,
    height: 64,
    diameter: 128,
    displayName: '0.96" Monochrome SSD1306 (128×64)',
    hasTouch: false
  },
  0x02: {
    displayType: 'ST7789_RECT',
    hardwareTypeId: 0x02,
    shape: 'cube',
    width: 240,
    height: 240,
    diameter: 240,
    displayName: '1.3" Rectangular ST7789 (240×240)',
    hasTouch: false
  },
  0x03: {
    displayType: 'GC9A01_TOUCH',
    hardwareTypeId: 0x03,
    shape: 'circle',
    width: 240,
    height: 240,
    diameter: 240,
    displayName: '1.28" Circular GC9A01 + CST816S Touch (240×240)',
    hasTouch: true
  },
  0x04: {
    displayType: 'WAVESHARE_AMOLED_175',
    hardwareTypeId: 0x04,
    shape: 'circle',
    width: 466,
    height: 466,
    diameter: 466,
    displayName: '1.75" Round AMOLED CO5300 + Touch (466×466)',
    hasTouch: true
  }
};

export const OTA_CMD = {
  BEGIN: 0x01,
  DATA: 0x02,
  END: 0x03,
  ABORT: 0x04,
} as const;

export const OTA_RSP = {
  BEGIN_ACK: 0x81,
  PROGRESS_ACK: 0x82,
  END_ACK: 0x83,
  ABORT_ACK: 0x84,
} as const;

export const OTA_STATUS = {
  OK: 0x00,
  ERR_STATE: 0x01,
  ERR_SIZE: 0x02,
  ERR_SEQ: 0x03,
  ERR_FLASH: 0x04,
  ERR_SHA256: 0x05,
  ERR_FINALIZE: 0x06,
} as const;

export type OtaResponse =
  | { type: 'begin_ack'; status: number; maxChunk: number }
  | { type: 'progress_ack'; status: number; receivedBytes: number }
  | { type: 'end_ack'; status: number }
  | { type: 'abort_ack'; status: number };

export const BLE_GATT_UUIDS = {
  SERVICE: '19b10000-e8f2-537e-4f6c-d104768a1214',
  COMBINED_CHAR: '19b10001-e8f2-537e-4f6c-d104768a1214',
  VECTOR_CHAR: '19b10002-e8f2-537e-4f6c-d104768a1214',
  INTERSECTION_CHAR: '19b10003-e8f2-537e-4f6c-d104768a1214',
  TBT_CHAR: '19b10004-e8f2-537e-4f6c-d104768a1214',
  CONTROL_CHAR: '19b10005-e8f2-537e-4f6c-d104768a1214',
  OTA_CHAR: '19b10006-e8f2-537e-4f6c-d104768a1214',
  MAP_SYNC_CHAR: '19b10007-e8f2-537e-4f6c-d104768a1214',
} as const;

export const BLE_CHAR_MAP_SYNC_UUID = BLE_GATT_UUIDS.MAP_SYNC_CHAR;

export const MAP_SYNC_OP_QUERY = 0x01;
export const MAP_SYNC_OP_PUT_START = 0x02;
export const MAP_SYNC_OP_PUT_CHUNK = 0x03;
export const MAP_SYNC_OP_PUT_COMMIT = 0x04;
export const MAP_SYNC_OP_PUT_SINGLE = 0x05;
export const MAP_SYNC_OP_GET_STATS = 0x06;
export const MAP_SYNC_OP_CLEAR = 0x07;
export const MAP_SYNC_OP_ROUTE_PUT_START = 0x10;
export const MAP_SYNC_OP_ROUTE_PUT_CHUNK = 0x11;
export const MAP_SYNC_OP_ROUTE_PUT_COMMIT = 0x12;
export const MAP_SYNC_OP_ROUTE_PUT_SINGLE = 0x13;
export const MAP_SYNC_OP_ROUTE_CLEAR = 0x14;
export const MAP_SYNC_OP_TRIP_LIST = 0x20;
export const MAP_SYNC_OP_TRIP_READ_CHUNK = 0x21;
export const MAP_SYNC_OP_TRIP_DELETE = 0x22;
export const MAP_SYNC_OP_TRIP_CLEAR_ALL = 0x23;
export const MAP_SYNC_OP_TRIP_SET_RECORDING = 0x24;

export const MAP_SYNC_RSP_QUERY = 0x81;
export const MAP_SYNC_RSP_TILE_ACK = 0x82;
export const MAP_SYNC_RSP_STATS = 0x83;
export const MAP_SYNC_RSP_ROUTE_ACK = 0x84;
export const MAP_SYNC_RSP_TRIP_LIST = 0x85;
export const MAP_SYNC_RSP_TRIP_CHUNK = 0x86;

export interface KilasTripSummary {
  tripId: number;
  distanceM: number;
  durationS: number;
  maxSpeedKmhX10: number;
}

export type MapSyncResponse =
  | { type: 'query_result'; count: number; cachedBitmask: Uint8Array; backend: 0 | 1 | 2; cachedTiles: number; freeKb: number }
  | { type: 'tile_ack'; status: number; tx: number; ty: number; backend: 0 | 1 | 2; cachedTiles: number; freeKb: number }
  | {
      type: 'stats';
      backend: 0 | 1 | 2;
      cachedTiles: number;
      freeKb: number;
      totalKb: number;
      tripCount?: number;
      tripUsedKb?: number;
      hasGps?: boolean;
      tripRecordEnabled?: boolean;
      tripRecordingActive?: boolean;
    }
  | { type: 'route_ack'; status: number; routeId: number; pointCount: number }
  | { type: 'trip_list'; trips: KilasTripSummary[] }
  | { type: 'trip_chunk'; status: number; tripId: number; offset: number; totalSize: number; data: Uint8Array };

export const encodeMapPoseCommand = BlePacketProtocol.encodeMapPoseCommand;
export const encodeAutoRerouteCommand = BlePacketProtocol.encodeAutoRerouteCommand;
export const encodeMapQueryTiles = BlePacketProtocol.encodeMapQueryTiles;
export const encodeMapPutSingle = BlePacketProtocol.encodeMapPutSingle;
export const encodeMapPutStart = BlePacketProtocol.encodeMapPutStart;
export const encodeMapPutChunk = BlePacketProtocol.encodeMapPutChunk;
export const encodeMapPutCommit = BlePacketProtocol.encodeMapPutCommit;
export const encodeMapGetStats = BlePacketProtocol.encodeMapGetStats;
export const encodeMapClear = BlePacketProtocol.encodeMapClear;
export const encodeRoutePutStart = BlePacketProtocol.encodeRoutePutStart;
export const encodeRoutePutChunk = BlePacketProtocol.encodeRoutePutChunk;
export const encodeRoutePutCommit = BlePacketProtocol.encodeRoutePutCommit;
export const encodeRoutePutSingle = BlePacketProtocol.encodeRoutePutSingle;
export const encodeRouteClear = BlePacketProtocol.encodeRouteClear;
export const encodeTripListRequest = BlePacketProtocol.encodeTripListRequest;
export const encodeTripReadChunk = BlePacketProtocol.encodeTripReadChunk;
export const encodeTripDelete = BlePacketProtocol.encodeTripDelete;
export const encodeTripClearAll = BlePacketProtocol.encodeTripClearAll;
export const encodeTripSetRecording = BlePacketProtocol.encodeTripSetRecording;
export const decodeAtpTripBinary = BlePacketProtocol.decodeAtpTripBinary;
export const decodeMapSyncResponse = BlePacketProtocol.decodeMapSyncResponse;

