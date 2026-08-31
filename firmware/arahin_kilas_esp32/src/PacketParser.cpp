#include "PacketParser.h"

// Static definitions
RoadPoint PacketParser::roadPoints[PacketParser::MAX_POINTS];
int PacketParser::roadPointCount = 0;

CrossroadSegment PacketParser::crossroads[PacketParser::MAX_CROSSROADS];
int PacketParser::crossroadCount = 0;

TbtState PacketParser::tbt = { 0x01, 0, 0, "", false };

HardwareControlState PacketParser::control = {
  100, // 100% Brightness
  0x01, // Classic White
  10,   // 10px Road Width
  { SCREEN_PHYSICAL_SHAPE, SCREEN_DEFAULT_WIDTH, SCREEN_DEFAULT_HEIGHT, SCREEN_DEFAULT_DIAMETER }
};

void PacketParser::detokenizeStreetName(const uint8_t* bytes, size_t len, char* outStr, size_t maxLen) {
  if (len == 0 || maxLen == 0) {
    outStr[0] = '\0';
    return;
  }

  uint8_t first = bytes[0];
  const char* prefix = nullptr;

  switch (first) {
    case 0xE0: prefix = "Jl. "; break;
    case 0xE1: prefix = "Jalan "; break;
    case 0xE2: prefix = "St "; break;
    case 0xE3: prefix = "Ave "; break;
    case 0xE4: prefix = "Rd "; break;
    case 0xE5: prefix = "Gg. "; break;
    case 0xE6: prefix = "Blvd "; break;
    case 0xE7: prefix = "Tol "; break;
    default: prefix = nullptr; break;
  }

  if (prefix != nullptr) {
    size_t pLen = strlen(prefix);
    strncpy(outStr, prefix, maxLen - 1);
    size_t rem = len - 1;
    size_t copyBytes = (rem < (maxLen - 1 - pLen)) ? rem : (maxLen - 1 - pLen);
    memcpy(outStr + pLen, bytes + 1, copyBytes);
    outStr[pLen + copyBytes] = '\0';
  } else {
    size_t copyBytes = (len < maxLen - 1) ? len : maxLen - 1;
    memcpy(outStr, bytes, copyBytes);
    outStr[copyBytes] = '\0';
  }
}

void PacketParser::parseVectorPacket(const uint8_t* data, size_t length) {
  if (length < 2) {
    roadPointCount = 0;
    return;
  }

  // Point 0 (Absolute X0, Y0)
  roadPoints[0].x = data[0];
  roadPoints[0].y = data[1];
  roadPointCount = 1;

  // Check if packet is Nibble Compressed (each subsequent byte has high and low nibble dx, dy)
  // or standard absolute pairs (2 bytes per point)
  // Standard format: len % 2 == 0. Nibble format: 2 + (points-1) bytes.
  
  int prevX = data[0];
  int prevY = data[1];

  for (size_t i = 2; i < length && roadPointCount < MAX_POINTS; i++) {
    uint8_t byteVal = data[i];
    int8_t dx = ((byteVal >> 4) & 0x0F) - 8;
    int8_t dy = (byteVal & 0x0F) - 8;

    int currX = prevX + dx;
    int currY = prevY + dy;

    roadPoints[roadPointCount].x = (int16_t)currX;
    roadPoints[roadPointCount].y = (int16_t)currY;
    roadPointCount++;

    prevX = currX;
    prevY = currY;
  }
}

void PacketParser::parseIntersectionsPacket(const uint8_t* data, size_t length) {
  crossroadCount = 0;
  if (length < 4) return;

  size_t count = length / 4;
  if (count > MAX_CROSSROADS) count = MAX_CROSSROADS;

  for (size_t i = 0; i < count; i++) {
    size_t offset = i * 4;
    crossroads[i].x1 = data[offset];
    crossroads[i].y1 = data[offset + 1];
    crossroads[i].x2 = data[offset + 2];
    crossroads[i].y2 = data[offset + 3];
  }
  crossroadCount = (int)count;
}

void PacketParser::parseTbtPacket(const uint8_t* data, size_t length) {
  if (length == 0) {
    tbt.valid = false;
    return;
  }

  // TBT Format: [Opcode (1B), Dist_High (1B), Dist_Low (1B), LaneMask (1B), NameBytes (N B)]
  // Or Delta Format: [Flags (1B), Variable Payload]
  uint8_t first = data[0];

  // If first byte is full frame opcode (0x01..0x11)
  if (first >= 0x01 && first <= 0x11 && length >= 4) {
    tbt.opcode = first;
    tbt.distanceMeters = (data[1] << 8) | data[2];
    tbt.laneMask = data[3];
    if (length > 4) {
      detokenizeStreetName(data + 4, length - 4, tbt.streetName, sizeof(tbt.streetName));
    } else {
      tbt.streetName[0] = '\0';
    }
    tbt.valid = true;
    return;
  }

  // Delta Flags Decoding
  uint8_t flags = first;
  size_t idx = 1;

  if (flags & 0x01) { // HAS_OPCODE
    if (idx < length) tbt.opcode = data[idx++];
  }

  if (flags & 0x10) { // HAS_DIST_8BIT (Adaptive uint8)
    if (idx < length) tbt.distanceMeters = data[idx++];
  } else if (flags & 0x02) { // HAS_DISTANCE (uint16)
    if (idx + 1 < length) {
      tbt.distanceMeters = (data[idx] << 8) | data[idx + 1];
      idx += 2;
    }
  }

  if (flags & 0x04) { // HAS_LANES
    if (idx < length) tbt.laneMask = data[idx++];
  }

  if (flags & 0x08) { // HAS_ROAD_NAME
    if (idx < length) {
      uint8_t nameLen = data[idx++];
      if (idx + nameLen <= length) {
        detokenizeStreetName(data + idx, nameLen, tbt.streetName, sizeof(tbt.streetName));
      }
    }
  }

  tbt.valid = (tbt.opcode != 0);
}

void PacketParser::parseCombinedFrame(const uint8_t* data, size_t length) {
  if (length < 3) return;

  uint8_t lenA = data[0];
  uint8_t lenB = data[1];
  uint8_t lenC = data[2];

  size_t offset = 3;

  if (lenA > 0 && offset + lenA <= length) {
    parseVectorPacket(data + offset, lenA);
    offset += lenA;
  }

  if (lenB > 0 && offset + lenB <= length) {
    parseIntersectionsPacket(data + offset, lenB);
    offset += lenB;
  }

  if (lenC > 0 && offset + lenC <= length) {
    parseTbtPacket(data + offset, lenC);
  }
}

void PacketParser::parseControlPacket(const uint8_t* data, size_t length) {
  if (length < 3 || data[0] != 0xFF) return;

  uint8_t opcode = data[1];

  switch (opcode) {
    case 0x01: // Brightness (0..100)
      control.brightness = data[2] > 100 ? 100 : data[2];
      #ifdef TFT_PIN_BL
        ledcWrite(PWM_LEDC_CHANNEL, (control.brightness * 255) / 100);
      #endif
      break;

    case 0x02: // Theme Opcode (0x01..0x05)
      control.themeOpcode = data[2];
      break;

    case 0x03: // Road Width (1..30 px)
      control.roadWidthPx = data[2] < 1 ? 1 : (data[2] > 30 ? 30 : data[2]);
      break;

    case 0x04: // Geometry Config [0xFF, 0x04, Shape, W_h, W_l, H_h, H_l, D_h, D_l]
      if (length >= 9) {
        control.geometry.shape = data[2];
        control.geometry.width = (data[3] << 8) | data[4];
        control.geometry.height = (data[5] << 8) | data[6];
        control.geometry.diameter = (data[7] << 8) | data[8];
      }
      break;
  }
}
