#pragma once

#include <Arduino.h>

// RGB565 High-Contrast Optical Color Theme Definitions for Arahin Kilas HUD
struct HudColorPalette {
  uint16_t bg;
  uint16_t routeSolid;
  uint16_t routeFade;
  uint16_t ghostRoad;
  uint16_t accent;
  uint16_t bezel;
  uint16_t ticks;
  uint16_t text;
  uint16_t vehicle;
};

// Helper macro for 24-bit RGB to 16-bit RGB565 conversion
#define RGB565(r, g, b) (((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))

// 1. Classic White
static const HudColorPalette PALETTE_WHITE = {
  .bg = RGB565(8, 10, 15),
  .routeSolid = RGB565(255, 255, 255),
  .routeFade = RGB565(180, 190, 205),
  .ghostRoad = RGB565(100, 116, 139),
  .accent = RGB565(255, 255, 255),
  .bezel = RGB565(71, 85, 105),
  .ticks = RGB565(100, 116, 139),
  .text = RGB565(255, 255, 255),
  .vehicle = RGB565(255, 255, 255)
};

// 2. Fighter-Jet Cyan
static const HudColorPalette PALETTE_CYAN = {
  .bg = RGB565(4, 13, 20),
  .routeSolid = RGB565(0, 245, 255),
  .routeFade = RGB565(0, 160, 180),
  .ghostRoad = RGB565(15, 76, 92),
  .accent = RGB565(0, 245, 255),
  .bezel = RGB565(15, 76, 92),
  .ticks = RGB565(0, 160, 180),
  .text = RGB565(224, 251, 252),
  .vehicle = RGB565(0, 245, 255)
};

// 3. High-Vis Amber
static const HudColorPalette PALETTE_AMBER = {
  .bg = RGB565(20, 12, 4),
  .routeSolid = RGB565(255, 183, 3),
  .routeFade = RGB565(200, 130, 0),
  .ghostRoad = RGB565(120, 70, 10),
  .accent = RGB565(255, 183, 3),
  .bezel = RGB565(120, 70, 10),
  .ticks = RGB565(200, 130, 0),
  .text = RGB565(255, 235, 180),
  .vehicle = RGB565(255, 183, 3)
};

// 4. Matrix Emerald
static const HudColorPalette PALETTE_EMERALD = {
  .bg = RGB565(4, 18, 12),
  .routeSolid = RGB565(16, 185, 129),
  .routeFade = RGB565(10, 130, 90),
  .ghostRoad = RGB565(6, 78, 59),
  .accent = RGB565(52, 211, 153),
  .bezel = RGB565(6, 78, 59),
  .ticks = RGB565(10, 130, 90),
  .text = RGB565(209, 250, 229),
  .vehicle = RGB565(16, 185, 129)
};

// 5. OLED Monochrome
static const HudColorPalette PALETTE_MONOCHROME = {
  .bg = RGB565(0, 0, 0),
  .routeSolid = RGB565(226, 232, 240),
  .routeFade = RGB565(148, 163, 184),
  .ghostRoad = RGB565(71, 85, 105),
  .accent = RGB565(148, 163, 184),
  .bezel = RGB565(71, 85, 105),
  .ticks = RGB565(100, 116, 139),
  .text = RGB565(226, 232, 240),
  .vehicle = RGB565(226, 232, 240)
};

inline const HudColorPalette& getPaletteByOpcode(uint8_t opcode) {
  switch (opcode) {
    case 0x02: return PALETTE_CYAN;
    case 0x03: return PALETTE_AMBER;
    case 0x04: return PALETTE_EMERALD;
    case 0x05: return PALETTE_MONOCHROME;
    case 0x01:
    default:
      return PALETTE_WHITE;
  }
}
