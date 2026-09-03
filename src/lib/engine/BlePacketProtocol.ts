import type { LatLng, ManeuverType, TbtGuidanceState } from './types';
import { GeoMath } from './GeoMath';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';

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
        const encoder = new TextEncoder();
        const remBytes = encoder.encode(remaining);
        const tokenized = new Uint8Array(1 + remBytes.length);
        tokenized[0] = token;
        tokenized.set(remBytes, 1);
        return tokenized;
      }
    }

    const encoder = new TextEncoder();
    return encoder.encode(cleanName);
  }

  /**
   * Detokenizes compressed road name bytes back into full string.
   */
  static detokenizeRoadName(bytes: Uint8Array): string {
    if (bytes.length === 0) return '';
    const first = bytes[0];
    const match = PREFIX_TOKENS.find(p => p.token === first);
    if (match) {
      const decoder = new TextDecoder();
      return match.prefix + decoder.decode(bytes.slice(1));
    }
    const decoder = new TextDecoder();
    return decoder.decode(bytes);
  }

  /**
   * Encodes absolute uint8 road coordinates into 4-bit Nibble Delta Coordinates (50% compression).
   *
   * Point 0: Absolute X0 (1B), Y0 (1B) -> 2 Bytes
   * Point i (i >= 1): (DeltaX, DeltaY) packed into 1 Byte:
   *   high_nibble = DeltaX + 8 (0..15)
   *   low_nibble  = DeltaY + 8 (0..15)
   * Cuts 10 points (20B) down to 11 Bytes!
   */
  static encodeRelativeVector(coords: Uint8Array): Uint8Array {
    const pointCount = Math.floor(coords.length / 2);
    if (pointCount <= 1) {
      return new Uint8Array(coords);
    }

    // 2 bytes for Point 0 + 1 byte for each subsequent point
    const compressed = new Uint8Array(2 + (pointCount - 1));
    compressed[0] = coords[0];
    compressed[1] = coords[1];

    let prevX = coords[0];
    let prevY = coords[1];

    for (let i = 1; i < pointCount; i++) {
      const currX = coords[i * 2];
      const currY = coords[i * 2 + 1];

      // Calculate delta and clamp to signed 4-bit range [-8..+7]
      const dx = Math.min(7, Math.max(-8, currX - prevX));
      const dy = Math.min(7, Math.max(-8, currY - prevY));

      const nibbleByte = (((dx + 8) & 0x0F) << 4) | ((dy + 8) & 0x0F);
      compressed[1 + i] = nibbleByte;

      prevX = currX;
      prevY = currY;
    }

    return compressed;
  }

  /**
   * Decodes 4-bit nibble relative delta coordinates back into absolute coordinates.
   */
  static decodeRelativeVector(relativeBytes: Uint8Array): Uint8Array {
    if (relativeBytes.length <= 2) {
      return new Uint8Array(relativeBytes);
    }

    const pointCount = 1 + (relativeBytes.length - 2);
    const decoded = new Uint8Array(pointCount * 2);

    let curX = relativeBytes[0];
    let curY = relativeBytes[1];

    decoded[0] = curX;
    decoded[1] = curY;

    for (let i = 1; i < pointCount; i++) {
      const byte = relativeBytes[1 + i];
      const dx = ((byte >> 4) & 0x0F) - 8;
      const dy = (byte & 0x0F) - 8;

      curX = Math.min(255, Math.max(0, curX + dx));
      curY = Math.min(255, Math.max(0, curY + dy));

      decoded[i * 2] = curX;
      decoded[i * 2 + 1] = curY;
    }

    return decoded;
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
    useUltraCompression: boolean = false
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

    // Ultra Compression: 1-byte distance when distance <= 255m
    const is8BitDist = useUltraCompression && (flags & TBT_DELTA_FLAGS.HAS_DISTANCE) && distanceMeters <= 255;
    if (is8BitDist) {
      flags |= TBT_DELTA_FLAGS.HAS_DIST_8BIT;
    }

    // Ultra Compression: Tokenize road name prefix
    const roadNameBytes = (flags & TBT_DELTA_FLAGS.HAS_ROAD_NAME)
      ? (useUltraCompression ? this.tokenizeRoadName(cleanRoadName) : new TextEncoder().encode(cleanRoadName))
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
    const encoder = new TextEncoder();
    const roadNameBytes = encoder.encode(cleanRoadName);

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
   * Encodes all active HUD streams into a Single Combined Frame.
   * Frame Layout:
   *   Byte 0: Length of Section A (Road Vector, uint8)
   *   Byte 1: Length of Section B (Intersections, uint8)
   *   Byte 2: Length of Section C (TBT Delta, uint8)
   *   Payload: Section A bytes + Section B bytes + Section C bytes
   */
  static encodeCombinedFrame(
    vectorBytes: Uint8Array,
    intersectionBytes: Uint8Array,
    tbtBytes: Uint8Array
  ): Uint8Array {
    const lenA = vectorBytes.length;
    const lenB = intersectionBytes.length;
    const lenC = tbtBytes.length;

    const frame = new Uint8Array(3 + lenA + lenB + lenC);
    frame[0] = lenA;
    frame[1] = lenB;
    frame[2] = lenC;

    frame.set(vectorBytes, 3);
    frame.set(intersectionBytes, 3 + lenA);
    frame.set(tbtBytes, 3 + lenA + lenB);

    return frame;
  }

  /**
   * Encodes a Hardware Control command packet for ESP32 display.
   * [0xFF, Opcode, Value]
   * Opcode 0x01: Brightness (0..100)
   * Opcode 0x02: Color Theme (0x01=White, 0x02=Cyan, 0x03=Amber, 0x04=Emerald, 0x05=Monochrome)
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
      monochrome: 0x05
    };
    return new Uint8Array([0xFF, 0x02, opcodeMap[themeId] || 0x01]);
  }

  static encodeControlRoadWidth(widthPx: number): Uint8Array {
    return new Uint8Array([0xFF, 0x03, Math.min(30, Math.max(1, Math.round(widthPx)))]);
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
   * Decodes incoming Hardware Descriptor Packet [0xAA, TypeByte, Width_H, Width_L, Height_H, Height_L, (Opt) ProtoVer, FwMajor, FwMinor, FwPatch]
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

    const transmittedWidth = bytes.length >= 6 ? ((bytes[2] << 8) | bytes[3]) : 0;
    const transmittedHeight = bytes.length >= 6 ? ((bytes[4] << 8) | bytes[5]) : 0;

    if (known) {
      return {
        ...known,
        width: transmittedWidth > 0 ? transmittedWidth : known.width,
        height: transmittedHeight > 0 ? transmittedHeight : known.height,
        protocolVersion,
        firmwareVersion,
        isCompatible: true
      };
    }

    if (bytes.length >= 6) {
      const width = (bytes[2] << 8) | bytes[3];
      const height = (bytes[4] << 8) | bytes[5];
      return {
        displayType: 'CUSTOM',
        shape: width === height ? 'circle' : 'cube',
        width,
        height,
        diameter: Math.min(width, height),
        displayName: `Custom Display (${width}×${height})`,
        hasTouch: false,
        protocolVersion,
        firmwareVersion,
        isCompatible: true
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
}

/**
 * Global Hardware Input Signals for Arahin Kilas
 * (Triggered by Handlebar Buttons, Rotary Jog Dials, CAN Bus, or Touchscreens)
 */
export enum KilasSignal {
  NONE = 0x00,
  TOGGLE_TBT = 0x01,          // Button 1 / Single Tap: Toggle TBT / Lane card
  RECENTER_GPS = 0x02,        // Button 2 / Double Tap: Toggle Look-Ahead mode / Snap back to center
  SWITCH_DASHBOARD = 0x03,    // Swipe Up (Normal Mode): Switch between HUD and Bike Computer
  LOOK_AHEAD_FORWARD = 0x05,  // Rotary Right / Swipe Up (Look-Ahead Mode): Scale-Aware Forward (+50%)
  LOOK_AHEAD_BACK = 0x06,     // Rotary Left / Swipe Down (Look-Ahead Mode): Scale-Aware Back (-50%)
  CYCLE_THEME = 0x08,         // Button Long-Press: Cycle 5 optical color themes
  STEP_BRIGHTNESS = 0x09,     // Rotary Click: Step PWM screen brightness
  CUSTOM_SIGNAL = 0x0F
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
  displayType: 'GC9A01_ROUND' | 'GC9A01_TOUCH' | 'SSD1306_OLED' | 'ST7789_RECT' | 'CUSTOM';
  shape: 'circle' | 'cube';
  width: number;
  height: number;
  diameter: number;
  displayName: string;
  hasTouch?: boolean;
  protocolVersion?: string;
  firmwareVersion?: string;
  isCompatible?: boolean;
}

export const HARDWARE_DISPLAY_TYPES: Record<number, HardwareDisplayDescriptor> = {
  0x00: {
    displayType: 'GC9A01_ROUND',
    shape: 'circle',
    width: 240,
    height: 240,
    diameter: 240,
    displayName: '1.28" Circular GC9A01 (240×240)',
    hasTouch: false
  },
  0x01: {
    displayType: 'SSD1306_OLED',
    shape: 'cube',
    width: 128,
    height: 64,
    diameter: 128,
    displayName: '0.96" Monochrome SSD1306 (128×64)',
    hasTouch: false
  },
  0x02: {
    displayType: 'ST7789_RECT',
    shape: 'cube',
    width: 240,
    height: 240,
    diameter: 240,
    displayName: '1.3" Rectangular ST7789 (240×240)',
    hasTouch: false
  },
  0x03: {
    displayType: 'GC9A01_TOUCH',
    shape: 'circle',
    width: 240,
    height: 240,
    diameter: 240,
    displayName: '1.28" Circular GC9A01 + CST816S Touch (240×240)',
    hasTouch: true
  }
};

export const BLE_GATT_UUIDS = {
  SERVICE: '19b10000-e8f2-537e-4f6c-d104768a1214',
  COMBINED_CHAR: '19b10001-e8f2-537e-4f6c-d104768a1214',
  VECTOR_CHAR: '19b10002-e8f2-537e-4f6c-d104768a1214',
  INTERSECTION_CHAR: '19b10003-e8f2-537e-4f6c-d104768a1214',
  TBT_CHAR: '19b10004-e8f2-537e-4f6c-d104768a1214',
  CONTROL_CHAR: '19b10005-e8f2-537e-4f6c-d104768a1214',
} as const;

