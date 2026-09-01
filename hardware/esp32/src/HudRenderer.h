#pragma once

#include <Arduino.h>
#include <TFT_eSPI.h>
#include "Config.h"
#include "PacketParser.h"
#include "ColorPalettes.h"
#include "ManeuverIcons.h"

class HudRenderer {
public:
  static void init();
  static void showBootSplash();
  static void renderFrame();
  static void renderStandbyScreen();

private:
  static TFT_eSPI tft;
  static TFT_eSprite sprite;
  static uint32_t lastAnimTick;
  static uint8_t animPulse;

  static void drawOuterBezel(const HudColorPalette& pal, int cx, int cy, int radius);
  static void drawRangeRings(const HudColorPalette& pal, int cx, int cy, int radius);
  static void drawCrossroads(const HudColorPalette& pal, int cx, int cy);
  static void drawRoadPolyline(const HudColorPalette& pal, int cx, int cy);
  static void drawVehicleChevron(const HudColorPalette& pal, int cx, int cy);
  static void drawTbtCard(const HudColorPalette& pal, int width, int height);
  static void drawQrCode(int cx, int cy, int size, const char* text);
};
