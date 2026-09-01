#pragma once

#include <Arduino.h>
#include "Config.h"

struct RoadPoint {
  int16_t x;
  int16_t y;
};

struct CrossroadSegment {
  int16_t x1;
  int16_t y1;
  int16_t x2;
  int16_t y2;
};

struct TbtState {
  uint8_t opcode;
  uint16_t distanceMeters;
  uint8_t laneMask;
  char streetName[32];
  bool valid;
};

struct ScreenGeometryConfig {
  uint8_t shape; // 0: Circle, 1: Cube
  uint16_t width;
  uint16_t height;
  uint16_t diameter;
};

struct HardwareControlState {
  uint8_t brightness;   // 0..100%
  uint8_t themeOpcode;  // 0x01..0x05
  uint8_t roadWidthPx;  // 1..30 px
  ScreenGeometryConfig geometry;
};

class PacketParser {
public:
  static const int MAX_POINTS = 32;
  static const int MAX_CROSSROADS = 12;

  // Road Vector State
  static RoadPoint roadPoints[MAX_POINTS];
  static int roadPointCount;

  // Crossroads State
  static CrossroadSegment crossroads[MAX_CROSSROADS];
  static int crossroadCount;

  // TBT State
  static TbtState tbt;

  // Hardware Controls
  static HardwareControlState control;

  // Parsing API
  static void parseVectorPacket(const uint8_t* data, size_t length);
  static void parseIntersectionsPacket(const uint8_t* data, size_t length);
  static void parseTbtPacket(const uint8_t* data, size_t length);
  static void parseCombinedFrame(const uint8_t* data, size_t length);
  static void parseControlPacket(const uint8_t* data, size_t length);

private:
  static void detokenizeStreetName(const uint8_t* bytes, size_t len, char* outStr, size_t maxLen);
};
