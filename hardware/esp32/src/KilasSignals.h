#pragma once

#include <Arduino.h>

/**
 * Global Hardware Input & Output Signals for Arahin Kilas
 * (Triggered by Handlebar Buttons, Rotary Dials, CAN Bus, Touchscreen, or BLE)
 */
enum class KilasSignal : uint8_t {
  NONE               = 0x00,
  TOGGLE_TBT         = 0x01,  // Button 1 / Single Tap: Toggle TBT / Lane card
  RECENTER_GPS       = 0x02,  // Button 2 / Double Tap: Instant snap back to live GPS
  LOOK_AHEAD_FORWARD = 0x05,  // Rotary Right / Swipe Up: Scale-Aware Look-Ahead (+50% Viewport)
  LOOK_AHEAD_BACK    = 0x06,  // Rotary Left / Swipe Down: Scale-Aware Pan Back (-50% Viewport)
  CYCLE_THEME        = 0x08,  // Button Long-Press: Cycle 5 optical color themes
  STEP_BRIGHTNESS    = 0x09,  // Rotary Click: Step PWM screen brightness
  CUSTOM_SIGNAL      = 0x0F
};

// C-compatible define constants for legacy sketches
#define KILAS_SIGNAL_NONE               0x00
#define KILAS_SIGNAL_TOGGLE_TBT         0x01
#define KILAS_SIGNAL_RECENTER_GPS       0x02
#define KILAS_SIGNAL_LOOK_AHEAD_FORWARD 0x05
#define KILAS_SIGNAL_LOOK_AHEAD_BACK    0x06
#define KILAS_SIGNAL_CYCLE_THEME        0x08
#define KILAS_SIGNAL_STEP_BRIGHTNESS    0x09
#define KILAS_SIGNAL_CUSTOM             0x0F
