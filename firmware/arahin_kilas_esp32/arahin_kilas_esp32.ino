/*
 * ============================================================================
 * ARAHIN KILAS — ESP32 Motorcycle HUD Display Firmware
 * ============================================================================
 * Features:
 *   - NimBLE-Arduino BLE GATT Server (UUID: 19b10000-e8f2-537e-4f6c-d104768a1214)
 *   - Double-Buffered DMA 60FPS HUD Rendering (1.28" Round GC9A01 LCD / OLED)
 *   - 4-Bit Nibble Delta Vector Decompressor (~50% BLE data compression)
 *   - Turn-by-Turn Maneuver Vector Icons & Detokenized Street Names
 *   - Real-Time PWM Backlight Dimming (Opcode 0x01) & 5 Optical Themes (Opcode 0x02)
 *   - Dynamic Hardware Descriptor & Auto-Lock Geometry Synchronization
 *
 * Board Targets: ESP32, ESP32-S3, ESP32-C3
 * ============================================================================
 */

#include <Arduino.h>
#include "src/Config.h"
#include "src/BleGattServer.h"
#include "src/PacketParser.h"
#include "src/HudRenderer.h"
#include "src/TouchDriver.h"

void setup() {
  Serial.begin(115200);
  delay(500);

  Serial.println("\n========================================");
  Serial.println("  ARAHIN KILAS — Motorcycle HUD Display ");
  Serial.println("========================================");
  Serial.printf("Display Target: %s\n", DISPLAY_NAME_STR);

  // 1. Initialize Display & Double-Buffered Framebuffer
  HudRenderer::init();

  // 2. Initialize Capacitive Touch Driver (CST816S / FT6236)
  TouchDriver::init();

  // 3. Initialize NimBLE Bluetooth GATT Server
  BleGattServer::init();

  Serial.println("[System] Ready. Waiting for Arahin Web App pairing...");
}

void loop() {
  // Poll touchscreen gestures (Single-Tap: TBT Toggle, Double-Tap: Re-center, Swipe Up/Down: Look-Ahead)
  uint8_t gesture = 0;
  uint16_t touchX = 0, touchY = 0;
  TouchDriver::poll(gesture, touchX, touchY);

  // Render active HUD frame or standby pairing animation
  HudRenderer::renderFrame();

  // Non-blocking frame delay (~30-60 FPS)
  delay(16);
}
