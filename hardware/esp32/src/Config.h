#pragma once

#include <Arduino.h>

// ============================================================================
// FIRMWARE & PROTOCOL SEMANTIC VERSIONING
// ============================================================================
#define KILAS_FIRMWARE_VERSION_STR     "1.0.0"
#define KILAS_PROTOCOL_VERSION         0x01  // Protocol v1.0
#define KILAS_FW_VERSION_MAJOR         1
#define KILAS_FW_VERSION_MINOR         0
#define KILAS_FW_VERSION_PATCH         0

// ============================================================================
// BRAND & UI TEXT STRINGS (NO HARDCODED STRINGS)
// ============================================================================
#define BRAND_NAME_STR                 "KILAS ARAHIN"
#define BRAND_SUBTITLE_STR             "HUD DISPLAY"
#define BRAND_INIT_STR                 "INITIALIZING..."
#define SCAN_TO_CONNECT_STR            "SCAN TO CONNECT"
#define NOW_TEXT_STR                   "NOW"
#define AHEAD_TEXT_STR                 "AHEAD"

// ============================================================================
// WEBSITE & QR CODE CONFIGURATION
// ============================================================================
#define PWA_WEBSITE_URL                "https://arahin.pages.dev"
#define PWA_DISPLAY_DOMAIN_STR         "arahin.pages.dev"
#define BOOT_SPLASH_MS                 1500  // Boot logo splash screen duration (ms)

// ============================================================================
// HARDWARE DISPLAY TARGET SELECTION
// ============================================================================
// Uncomment ONE display target below:
#define DISPLAY_TYPE_GC9A01_ROUND    0   // 1.28" Round GC9A01 Non-Touch (240x240 SPI)
//#define DISPLAY_TYPE_SSD1306_OLED  1   // 0.96"/1.3" SSD1306 (128x64 I2C)
//#define DISPLAY_TYPE_ST7789_RECT   2   // 1.3"/1.54" ST7789 (240x240 SPI)
//#define DISPLAY_TYPE_GC9A01_TOUCH  3   // 1.28" Round GC9A01 + CST816S Capacitive Touch

#ifndef ACTIVE_DISPLAY_TARGET
  #define ACTIVE_DISPLAY_TARGET DISPLAY_TYPE_GC9A01_ROUND
#endif

// Capacitive Touchscreen Support (CST816S / FT6236)
#define ENABLE_TOUCH_CONTROLLER    1
#define TOUCH_PIN_SDA              21
#define TOUCH_PIN_SCL              22
#define TOUCH_PIN_INT              19
#define TOUCH_PIN_RST              4

// ============================================================================
// DEFAULT PINOUT DEFINITIONS (ESP32 Standard VSPI)
// ============================================================================
#if ACTIVE_DISPLAY_TARGET == DISPLAY_TYPE_GC9A01_ROUND || ACTIVE_DISPLAY_TARGET == 3
  #define TFT_PIN_SCK    18
  #define TFT_PIN_MOSI   23
  #define TFT_PIN_DC     2
  #define TFT_PIN_CS     5
  #define TFT_PIN_RST    4
  #define TFT_PIN_BL     21   // Backlight PWM (LEDC)
  
  #define SCREEN_PHYSICAL_SHAPE    0    // 0: Circle, 1: Cube/Rect
  #define SCREEN_DEFAULT_WIDTH     240
  #define SCREEN_DEFAULT_HEIGHT    240
  #define SCREEN_DEFAULT_DIAMETER  240
  #define DISPLAY_NAME_STR         (ACTIVE_DISPLAY_TARGET == 3 ? "1.28\" Round GC9A01 + CST816S Touch (240x240)" : "1.28\" Circular GC9A01 (240x240)")

#elif ACTIVE_DISPLAY_TARGET == DISPLAY_TYPE_SSD1306_OLED
  #define OLED_PIN_SDA   21
  #define OLED_PIN_SCL   22
  #define OLED_I2C_ADDR  0x3C
  
  #define SCREEN_PHYSICAL_SHAPE    1    // Cube/Rect
  #define SCREEN_DEFAULT_WIDTH     128
  #define SCREEN_DEFAULT_HEIGHT    64
  #define SCREEN_DEFAULT_DIAMETER  128
  #define DISPLAY_NAME_STR         "0.96\" Monochrome SSD1306 (128x64)"

#else // ST7789 Rectangular
  #define TFT_PIN_SCK    18
  #define TFT_PIN_MOSI   23
  #define TFT_PIN_DC     2
  #define TFT_PIN_CS     5
  #define TFT_PIN_RST    4
  #define TFT_PIN_BL     21
  
  #define SCREEN_PHYSICAL_SHAPE    1
  #define SCREEN_DEFAULT_WIDTH     240
  #define SCREEN_DEFAULT_HEIGHT    240
  #define SCREEN_DEFAULT_DIAMETER  240
  #define DISPLAY_NAME_STR         "1.3\" Rectangular ST7789 (240x240)"
#endif

// ============================================================================
// BLE GATT SERVICE & CHARACTERISTIC UUIDS (MATCHES WEB APP)
// ============================================================================
#define BLE_DEVICE_NAME        "Kilas Arahin"
#define SERVICE_UUID           "19b10000-e8f2-537e-4f6c-d104768a1214"
#define COMBINED_CHAR_UUID     "19b10001-e8f2-537e-4f6c-d104768a1214"
#define VECTOR_CHAR_UUID       "19b10002-e8f2-537e-4f6c-d104768a1214"
#define INTERSECTION_CHAR_UUID "19b10003-e8f2-537e-4f6c-d104768a1214"
#define TBT_CHAR_UUID          "19b10004-e8f2-537e-4f6c-d104768a1214"
#define CONTROL_CHAR_UUID      "19b10005-e8f2-537e-4f6c-d104768a1214"

// PWM Backlight Timer Configuration
#define PWM_LEDC_CHANNEL       0
#define PWM_LEDC_FREQ          5000
#define PWM_LEDC_RES           8  // 8-bit resolution (0..255)

// ============================================================================
// CONFIGURABLE NAVIGATION & LOOK-AHEAD CONSTANTS
// ============================================================================
#define KILAS_LOOK_AHEAD_STEP_METERS     50    // Distance increment per encoder click / gesture (m)
#define KILAS_MAX_LOOK_AHEAD_METERS      2500  // Maximum allowable look-ahead pan distance (m)
#define KILAS_INACTIVITY_TIMEOUT_MS      5000  // Auto-recenter to GPS location after 5s idle

// ============================================================================
// CONFIGURABLE PHYSICAL INPUT PINS & TIMINGS
// ============================================================================
#define BUTTON_PIN_1                     32    // Single Click -> Toggle TBT Maneuver Card
#define BUTTON_PIN_2                     33    // Single Click -> Recenter GPS / Long Click -> Theme
#define ENCODER_PIN_A                    25    // Rotary Encoder Channel A (Look-Ahead Scrub)
#define ENCODER_PIN_B                    26    // Rotary Encoder Channel B
#define BUTTON_DEBOUNCE_MS               50    // Button contact debounce filter duration
#define DOUBLE_TAP_WINDOW_MS             300   // Max interval between 2 taps for recenter
#define LONG_PRESS_DURATION_MS           1000  // Duration to trigger secondary function (1s)
