#include "HudRenderer.h"
#include "BleGattServer.h"
#include "TouchDriver.h"

TFT_eSPI HudRenderer::tft = TFT_eSPI();
TFT_eSprite HudRenderer::sprite = TFT_eSprite(&tft);
uint32_t HudRenderer::lastAnimTick = 0;
uint8_t HudRenderer::animPulse = 0;

void HudRenderer::init() {
  Serial.println("[Display] Initializing GC9A01 / TFT display...");
  tft.init();
  tft.setRotation(0);
  tft.fillScreen(TFT_BLACK);

  // Setup Backlight PWM Pin via LEDC
  #ifdef TFT_PIN_BL
    ledcSetup(PWM_LEDC_CHANNEL, PWM_LEDC_FREQ, PWM_LEDC_RES);
    ledcAttachPin(TFT_PIN_BL, PWM_LEDC_CHANNEL);
    ledcWrite(PWM_LEDC_CHANNEL, 255); // 100% initial brightness
  #endif

  // Create Double-Buffered Sprite Framebuffer (240x240 RGB565 in PSRAM/Internal RAM)
  sprite.setColorDepth(16);
  void* buf = sprite.createSprite(SCREEN_DEFAULT_WIDTH, SCREEN_DEFAULT_HEIGHT);
  if (buf == nullptr) {
    Serial.println("⚠️ Warning: Full 240x240 sprite alloc failed, trying 8-bit depth fallback...");
    sprite.setColorDepth(8);
    sprite.createSprite(SCREEN_DEFAULT_WIDTH, SCREEN_DEFAULT_HEIGHT);
  } else {
    Serial.println("[Display] 240x240 16-bit Double-Buffered Framebuffer allocated successfully.");
  }

  renderStandbyScreen();
}

void HudRenderer::drawOuterBezel(const HudColorPalette& pal, int cx, int cy, int radius) {
  uint8_t shape = PacketParser::control.geometry.shape;

  if (shape == 0) { // Circular Bezel
    sprite.drawCircle(cx, cy, radius - 2, pal.bezel);
    sprite.drawCircle(cx, cy, radius - 3, pal.bezel);

    // Compass Major Ticks (N, E, S, W)
    sprite.drawLine(cx, cy - radius + 4, cx, cy - radius + 14, pal.ticks); // North
    sprite.drawLine(cx, cy + radius - 14, cx, cy + radius - 4, pal.ticks); // South
    sprite.drawLine(cx - radius + 4, cy, cx - radius + 14, cy, pal.ticks); // West
    sprite.drawLine(cx + radius - 14, cy, cx + radius - 4, cy, pal.ticks); // East

    // 45-degree Minor Ticks
    int diagOffset = (radius * 707) / 1000;
    sprite.drawPixel(cx + diagOffset - 4, cy - diagOffset + 4, pal.ticks);
    sprite.drawPixel(cx - diagOffset + 4, cy - diagOffset + 4, pal.ticks);
    sprite.drawPixel(cx + diagOffset - 4, cy + diagOffset - 4, pal.ticks);
    sprite.drawPixel(cx - diagOffset + 4, cy + diagOffset - 4, pal.ticks);
  } else { // Rectangular / Cube Bezel
    int w = PacketParser::control.geometry.width;
    int h = PacketParser::control.geometry.height;
    sprite.drawRect(2, 2, w - 4, h - 4, pal.bezel);
    sprite.drawRect(3, 3, w - 6, h - 6, pal.bezel);
  }
}

void HudRenderer::drawRangeRings(const HudColorPalette& pal, int cx, int cy, int radius) {
  if (PacketParser::control.geometry.shape == 0) {
    // 50% Radius Range Ring (Dashed appearance)
    int rMid = radius / 2;
    for (int a = 0; a < 360; a += 15) {
      float rad = a * 0.0174533f;
      int px = cx + (int)(cos(rad) * rMid);
      int py = cy + (int)(sin(rad) * rMid);
      sprite.drawPixel(px, py, pal.ticks);
    }
  }
}

void HudRenderer::drawCrossroads(const HudColorPalette& pal, int cx, int cy) {
  for (int i = 0; i < PacketParser::crossroadCount; i++) {
    const CrossroadSegment& seg = PacketParser::crossroads[i];
    sprite.drawWideLine(seg.x1, seg.y1, seg.x2, seg.y2, 3, pal.ghostRoad, pal.ghostRoad);
  }
}

void HudRenderer::drawRoadPolyline(const HudColorPalette& pal, int cx, int cy) {
  if (PacketParser::roadPointCount < 2) return;

  uint8_t strokeWidth = PacketParser::control.roadWidthPx;
  if (strokeWidth < 2) strokeWidth = 8;

  for (int i = 0; i < PacketParser::roadPointCount - 1; i++) {
    const RoadPoint& p1 = PacketParser::roadPoints[i];
    const RoadPoint& p2 = PacketParser::roadPoints[i + 1];

    // Near horizon fade: Farther segments use fade color, close segments use pure solid
    uint16_t segColor = (i > PacketParser::roadPointCount * 0.7f) ? pal.routeFade : pal.routeSolid;
    sprite.drawWideLine(p1.x, p1.y, p2.x, p2.y, strokeWidth, segColor, segColor);
  }
}

void HudRenderer::drawVehicleChevron(const HudColorPalette& pal, int cx, int cy) {
  // Center Vehicle Chevron Rider Indicator
  int size = 12;
  int tipY = cy - 4;
  int baseY = cy + size;
  int wingX = size - 2;

  // Solid Vehicle Arrow with dark shadow outline
  sprite.fillTriangle(cx, tipY, cx - wingX, baseY, cx + wingX, baseY, pal.vehicle);
  sprite.fillTriangle(cx, tipY + 6, cx - wingX + 2, baseY, cx + wingX - 2, baseY, pal.bg);
  sprite.drawTriangle(cx, tipY, cx - wingX, baseY, cx + wingX, baseY, TFT_BLACK);
}

void HudRenderer::drawTbtCard(const HudColorPalette& pal, int width, int height) {
  if (!PacketParser::tbt.valid) return;

  int cardH = (height * 24) / 100; // ~24% bottom proportion
  int cardY = height - cardH - 6;

  // Backdrop Pill
  sprite.fillRoundRect(16, cardY, width - 32, cardH, 10, pal.bg);
  sprite.drawRoundRect(16, cardY, width - 32, cardH, 10, pal.bezel);

  // 1. Maneuver Icon
  int iconX = 36;
  int iconY = cardY + (cardH / 2);
  ManeuverIcons::drawManeuverIcon(sprite, iconX, iconY, PacketParser::tbt.opcode, pal.accent, 16);

  // 2. Distance Text
  sprite.setTextDatum(ML_DATUM);
  sprite.setTextColor(pal.text, pal.bg);
  sprite.setTextSize(1);

  char distBuf[16];
  if (PacketParser::tbt.distanceMeters <= 30) {
    snprintf(distBuf, sizeof(distBuf), "NOW");
  } else if (PacketParser::tbt.distanceMeters >= 1000) {
    snprintf(distBuf, sizeof(distBuf), "%.1fkm", PacketParser::tbt.distanceMeters / 1000.0f);
  } else {
    snprintf(distBuf, sizeof(distBuf), "%dm", PacketParser::tbt.distanceMeters);
  }

  sprite.drawString(distBuf, iconX + 16, iconY - 5, 2);

  // 3. Street Name
  if (strlen(PacketParser::tbt.streetName) > 0) {
    sprite.setTextColor(pal.ticks, pal.bg);
    sprite.drawString(PacketParser::tbt.streetName, iconX + 16, iconY + 7, 1);
  }
}

void HudRenderer::renderStandbyScreen() {
  const HudColorPalette& pal = getPaletteByOpcode(PacketParser::control.themeOpcode);
  int w = SCREEN_DEFAULT_WIDTH;
  int h = SCREEN_DEFAULT_HEIGHT;
  int cx = w / 2;
  int cy = h / 2;
  int r = w / 2;

  sprite.fillSprite(pal.bg);
  drawOuterBezel(pal, cx, cy, r);

  // Pulsing Bluetooth Pairing Ring
  animPulse = (animPulse + 4) % 255;
  int pulseRadius = 30 + (animPulse / 8);
  sprite.drawCircle(cx, cy - 10, pulseRadius, pal.bezel);

  // Standby Icons & Title
  sprite.setTextDatum(MC_DATUM);
  sprite.setTextColor(pal.accent, pal.bg);
  sprite.drawString("ARAHIN", cx, cy - 20, 4);

  sprite.setTextColor(pal.ticks, pal.bg);
  sprite.drawString("KILAS HUD", cx, cy + 4, 2);

  sprite.setTextColor(pal.text, pal.bg);
  sprite.drawString("READY TO PAIR", cx, cy + 30, 2);

  sprite.drawWideLine(cx - 10, cy + 48, cx + 10, cy + 48, 2, pal.accent, pal.accent);

  sprite.pushSprite(0, 0);
}

void HudRenderer::renderFrame() {
  if (!BleGattServer::isConnected()) {
    renderStandbyScreen();
    return;
  }

  const HudColorPalette& pal = getPaletteByOpcode(PacketParser::control.themeOpcode);
  int w = PacketParser::control.geometry.width;
  int h = PacketParser::control.geometry.height;
  int cx = w / 2;
  int cy = h / 2;
  int r = (PacketParser::control.geometry.shape == 0) ? (PacketParser::control.geometry.diameter / 2) : (w / 2);

  // 1. Clear Framebuffer to optical background
  sprite.fillSprite(pal.bg);

  // 2. Outer Bezel & Compass Ticks
  drawOuterBezel(pal, cx, cy, r);

  // 3. Range Rings
  drawRangeRings(pal, cx, cy, r);

  // 4. Ghost Intersecting Crossroads
  drawCrossroads(pal, cx, cy);

  // 5. Active Road Vector Polyline
  drawRoadPolyline(pal, cx, cy);

  // 6. Vehicle Chevron (Rider Position)
  drawVehicleChevron(pal, cx, cy);

  // 7. Docked Turn-by-Turn Maneuver Card
  drawTbtCard(pal, w, h);

  // 8. Look-Ahead Route Scrubber Indicator (Top Pill Badge)
  TouchDriver::updateLookAheadTimeout();
  if (TouchDriver::lookAheadOffsetMeters > 0) {
    char previewBuf[32];
    snprintf(previewBuf, sizeof(previewBuf), "+%dm AHEAD", TouchDriver::lookAheadOffsetMeters);
    sprite.setTextDatum(TC_DATUM);
    sprite.fillRoundRect(cx - 45, 14, 90, 16, 8, pal.bg);
    sprite.drawRoundRect(cx - 45, 14, 90, 16, 8, pal.accent);
    sprite.setTextColor(pal.accent, pal.bg);
    sprite.drawString(previewBuf, cx, 18, 1);
  }

  // 9. DMA Push Framebuffer to LCD
  sprite.pushSprite(0, 0);
}
