// @ts-nocheck
/**
 * Kilas Arahin Zepp OS — Binary BLE Packet Parser & Decompressor
 * 100% logic and binary format parity with ESP32 PacketParser.cpp.
 */

const PREFIX_TABLE = {
  0xE0: 'Jl. ',
  0xE1: 'Jalan ',
  0xE2: 'St ',
  0xE3: 'Ave ',
  0xE4: 'Rd ',
  0xE5: 'Gg. ',
  0xE6: 'Blvd ',
  0xE7: 'Tol '
};

export class PacketParser {
  static roadSegments = [];
  static intersections = [];
  static tbt = {
    valid: false,
    maneuverType: 0,
    distanceMeters: 0,
    laneBitmask: 0,
    streetName: ''
  };
  static control = {
    brightness: 100,
    themeOpcode: 0x01,
    roadWidth: 4
  };

  /**
   * Generates the 10-byte Hardware Descriptor packet for Zepp OS Smartwatches.
   * [0xAA, DisplayTarget, Width_H, Width_L, Height_H, Height_L, ProtocolVer, FwMajor, FwMinor, FwPatch]
   */
  static generateHardwareDescriptor(width = 390, height = 390, targetCode = 0x03) {
    return new Uint8Array([
      0xAA,
      targetCode,
      (width >> 8) & 0xFF,
      width & 0xFF,
      (height >> 8) & 0xFF,
      height & 0xFF,
      0x01, // Protocol v1.0
      0x01, // FW Major (1)
      0x00, // FW Minor (0)
      0x00  // FW Patch (0)
    ]);
  }

  /**
   * Parses Single Combined Frame:
   * [LenA, LenB, LenC, SectionA_Bytes..., SectionB_Bytes..., SectionC_Bytes...]
   */
  static parseCombinedFrame(data) {
    if (!data || data.length < 3) return false;

    const lenA = data[0];
    const lenB = data[1];
    const lenC = data[2];

    if (data.length < 3 + lenA + lenB + lenC) return false;

    let offset = 3;

    if (lenA > 0) {
      this.parseVectorStream(data.subarray(offset, offset + lenA));
      offset += lenA;
    }

    if (lenB > 0) {
      this.parseIntersections(data.subarray(offset, offset + lenB));
      offset += lenB;
    }

    if (lenC > 0) {
      this.parseTbtDelta(data.subarray(offset, offset + lenC));
    }

    return true;
  }

  /**
   * Parses Section A: Road Vector Stream (supports 4-bit nibble delta decompression)
   */
  static parseVectorStream(data) {
    if (!data || data.length === 0) {
      this.roadSegments = [];
      return;
    }

    // Check for 4-bit Nibble Delta Compression Flag (Header 0xFA)
    if (data[0] === 0xFA && data.length >= 3) {
      const segs = [];
      let startX = data[1];
      let startY = data[2];

      for (let i = 3; i < data.length; i++) {
        const b = data[i];
        const dx = ((b >> 4) & 0x0F) - 7;
        const dy = (b & 0x0F) - 7;

        const nextX = Math.min(255, Math.max(0, startX + dx * 3));
        const nextY = Math.min(255, Math.max(0, startY + dy * 3));

        segs.push({ x1: startX, y1: startY, x2: nextX, y2: nextY });
        startX = nextX;
        startY = nextY;
      }
      this.roadSegments = segs;
      return;
    }

    // Standard uncompressed 4-byte segments [X1, Y1, X2, Y2, ...]
    const count = Math.floor(data.length / 4);
    const segs = [];
    for (let i = 0; i < count; i++) {
      const idx = i * 4;
      segs.push({
        x1: data[idx],
        y1: data[idx + 1],
        x2: data[idx + 2],
        y2: data[idx + 3]
      });
    }
    this.roadSegments = segs;
  }

  /**
   * Parses Section B: Crossroads Intersections (4 bytes per side-street branch)
   */
  static parseIntersections(data) {
    if (!data || data.length === 0) {
      this.intersections = [];
      return;
    }

    const count = Math.floor(data.length / 4);
    const branches = [];
    for (let i = 0; i < count; i++) {
      const idx = i * 4;
      branches.push({
        x1: data[idx],
        y1: data[idx + 1],
        x2: data[idx + 2],
        y2: data[idx + 3]
      });
    }
    this.intersections = branches;
  }

  /**
   * Parses Section C: Turn-by-Turn Delta Guidance Packet
   */
  static parseTbtDelta(data) {
    if (!data || data.length === 0) return;

    const flags = data[0];
    let offset = 1;

    // Flags: 0x01=Opcode, 0x02=Dist, 0x04=Lanes, 0x08=RoadName, 0x10=Dist8Bit
    if (flags & 0x01) {
      if (offset < data.length) {
        this.tbt.maneuverType = data[offset++];
        this.tbt.valid = this.tbt.maneuverType > 0;
      }
    }

    if (flags & 0x02) {
      if (flags & 0x10) {
        // 1-Byte adaptive distance (Ultra Compression)
        if (offset < data.length) {
          this.tbt.distanceMeters = data[offset++];
        }
      } else {
        // 2-Byte distance
        if (offset + 1 < data.length) {
          this.tbt.distanceMeters = (data[offset] << 8) | data[offset + 1];
          offset += 2;
        }
      }
    }

    if (flags & 0x04) {
      if (offset < data.length) {
        this.tbt.laneBitmask = data[offset++];
      }
    }

    if (flags & 0x08) {
      if (offset < data.length) {
        const nameLen = data[offset++];
        if (offset + nameLen <= data.length) {
          const rawBytes = data.subarray(offset, offset + nameLen);
          let name = '';

          // Check for tokenized prefix byte (0xE0..0xE7)
          if (rawBytes.length > 0 && rawBytes[0] >= 0xE0 && rawBytes[0] <= 0xE7) {
            const prefix = PREFIX_TABLE[rawBytes[0]] || '';
            const remaining = new TextDecoder('utf-8').decode(rawBytes.subarray(1));
            name = prefix + remaining;
          } else {
            name = new TextDecoder('utf-8').decode(rawBytes);
          }

          this.tbt.streetName = name;
          offset += nameLen;
        }
      }
    }
  }

  /**
   * Parses Hardware Control Packets [0xFF, Opcode, Value]
   */
  static parseControlPacket(data) {
    if (!data || data.length < 3 || data[0] !== 0xFF) return false;

    const opcode = data[1];
    const val = data[2];

    switch (opcode) {
      case 0x01: // Brightness
        this.control.brightness = val;
        break;
      case 0x02: // Theme
        this.control.themeOpcode = val;
        break;
      case 0x03: // Road width
        this.control.roadWidth = val;
        break;
    }
    return true;
  }
}
