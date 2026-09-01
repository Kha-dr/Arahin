#pragma once

#include <Arduino.h>
#include <Wire.h>
#include "Config.h"

// Touch Gesture Codes (Matching Web App)
#define GESTURE_NONE        0x00
#define GESTURE_SINGLE_TAP  0x01  // Toggle TBT / Lane card
#define GESTURE_DOUBLE_TAP  0x02  // Instant Re-center to live GPS
#define GESTURE_SWIPE_UP    0x05  // Look Ahead Forward (+150m)
#define GESTURE_SWIPE_DOWN  0x06  // Look Ahead / Pan Back (-150m)
#define GESTURE_LONG_PRESS  0x07

class TouchDriver {
public:
  static void init();
  static bool isAvailable();
  static bool poll(uint8_t& gesture, uint16_t& x, uint16_t& y);

  // Look-Ahead State Management on Display
  static int16_t lookAheadOffsetMeters;
  static uint32_t lastTouchTick;

  static void handleGesture(uint8_t gesture, uint16_t x, uint16_t y);
  static void updateLookAheadTimeout();

private:
  static bool available;
  static uint8_t touchAddress;
  static uint32_t lastGestureTick;

  static bool readCST816S(uint8_t& gesture, uint16_t& x, uint16_t& y);
  static bool readFT6236(uint8_t& gesture, uint16_t& x, uint16_t& y);
};
