#pragma once

#include <Arduino.h>
#include <TFT_eSPI.h>

// Vector Maneuver Icon Drawing Functions for Double-Buffered Sprites
class ManeuverIcons {
public:
  static void drawManeuverIcon(TFT_eSprite& spr, int cx, int cy, uint8_t opcode, uint16_t color, int size = 18) {
    int r = size / 2;
    spr.setTextDatum(MC_DATUM);

    switch (opcode) {
      case 0x01: // STRAIGHT
        spr.drawWideLine(cx, cy + r, cx, cy - r + 3, 3, color, color);
        spr.fillTriangle(cx, cy - r, cx - 6, cy - r + 7, cx + 6, cy - r + 7, color);
        break;

      case 0x02: // TURN_LEFT
        spr.drawWideLine(cx + 4, cy + r, cx + 4, cy, 3, color, color);
        spr.drawWideLine(cx + 4, cy, cx - r + 3, cy, 3, color, color);
        spr.fillTriangle(cx - r, cy, cx - r + 7, cy - 6, cx - r + 7, cy + 6, color);
        break;

      case 0x03: // TURN_RIGHT
        spr.drawWideLine(cx - 4, cy + r, cx - 4, cy, 3, color, color);
        spr.drawWideLine(cx - 4, cy, cx + r - 3, cy, 3, color, color);
        spr.fillTriangle(cx + r, cy, cx + r - 7, cy - 6, cx + r - 7, cy + 6, color);
        break;

      case 0x04: // TURN_SLIGHT_LEFT
        spr.drawWideLine(cx + 3, cy + r, cx + 3, cy + 2, 3, color, color);
        spr.drawWideLine(cx + 3, cy + 2, cx - r + 4, cy - r + 4, 3, color, color);
        spr.fillTriangle(cx - r + 2, cy - r + 2, cx - r + 2, cy - r + 9, cx - r + 9, cy - r + 2, color);
        break;

      case 0x05: // TURN_SLIGHT_RIGHT
        spr.drawWideLine(cx - 3, cy + r, cx - 3, cy + 2, 3, color, color);
        spr.drawWideLine(cx - 3, cy + 2, cx + r - 4, cy - r + 4, 3, color, color);
        spr.fillTriangle(cx + r - 2, cy - r + 2, cx + r - 2, cy - r + 9, cx + r - 9, cy - r + 2, color);
        break;

      case 0x08: // UTURN_LEFT
      case 0x09: // UTURN_RIGHT
        spr.drawWideLine(cx + 4, cy + r, cx + 4, cy - 2, 3, color, color);
        spr.drawCircle(cx, cy - 2, 4, color);
        spr.drawWideLine(cx - 4, cy - 2, cx - 4, cy + r - 4, 3, color, color);
        spr.fillTriangle(cx - 4, cy + r, cx - 8, cy + r - 6, cx, cy + r - 6, color);
        break;

      case 0x0A: // ROUNDABOUT
        spr.drawCircle(cx, cy, 6, color);
        spr.drawCircle(cx, cy, 7, color);
        spr.drawWideLine(cx, cy + 7, cx, cy + r, 2, color, color);
        spr.drawWideLine(cx + 7, cy, cx + r, cy, 2, color, color);
        spr.fillTriangle(cx + r, cy, cx + r - 5, cy - 4, cx + r - 5, cy + 4, color);
        break;

      case 0x11: // DESTINATION
        spr.drawCircle(cx, cy - 2, 6, color);
        spr.fillCircle(cx, cy - 2, 3, color);
        spr.fillTriangle(cx - 5, cy, cx + 5, cy, cx, cy + 8, color);
        break;

      default: // Default straight
        spr.drawWideLine(cx, cy + r, cx, cy - r + 3, 3, color, color);
        spr.fillTriangle(cx, cy - r, cx - 6, cy - r + 7, cx + 6, cy - r + 7, color);
        break;
    }
  }
};
