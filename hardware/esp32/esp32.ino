/*
 * ============================================================================
 * KILAS ARAHIN — ESP32 Motorcycle HUD Display Firmware
 * ============================================================================
 * Features:
 *   - NimBLE-Arduino BLE GATT Server (UUID: 19b10000-e8f2-537e-4f6c-d104768a1214)
 *   - Double-Buffered DMA 60FPS HUD Rendering (1.28" Round GC9A01 LCD / OLED)
 *   - Global Input Signal Event Bus (KilasSignal)
 *   - Pure Auto Scale-Aware Look-Ahead Scrubbing (50% Viewport Radius)
 *   - Extensible Input Adapters: KilasInputAdapter, KilasButton, KilasRotaryEncoder, KilasTouch
 *   - Turn Approaching Safety Warnings (Haptic Buzzer / Turn LEDs)
 *   - Real-Time PWM Backlight Dimming (0x01) & 5 Optical Themes (0x02)
 *
 * Board Targets: Standard ESP32 (WROOM/WROVER), ESP32-S3, ESP32-C3
 * ============================================================================
 */

#include <Arduino.h>
#include "KilasArahin.h"

// ============================================================================
// 1. HARDWARE DISPLAY CONFIGURATION
// ============================================================================
// Visual Theme & Screen Brightness Defaults (Can also be adjusted live from the PWA):
//   Theme Opcodes: 0x01=Classic White, 0x02=Cyan, 0x03=Amber, 0x04=Emerald, 0x05=Monochrome
#define DEFAULT_COLOR_THEME   0x01   // Default: Classic White (0x01)
#define DEFAULT_BRIGHTNESS    100    // Screen Backlight: 10% to 100%

// ============================================================================
// 2. HARDWARE INPUT ADAPTERS (ENABLE ANY COMBINATION)
// ============================================================================

// [Input 1]: Physical Push Button (GPIO Pin)
//   - Single Click: Toggle Turn-by-Turn Guidance Card
//   - Double Click: Instant Re-Center to live GPS tracking
//   - Long Press:   Cycle Optical Color Themes
#define ENABLE_BUTTON_INPUT     0
#define PIN_BUTTON_1            0    // GPIO Pin (e.g. GPIO 0 [BOOT] or GPIO 13)

// [Input 2]: Rotary Encoder / Jog Dial
//   - Rotate Clockwise:        Scale-Aware Look-Ahead Forward (+50% Viewport)
//   - Rotate Counter-Clockwise: Scale-Aware Pan Back (-50% Viewport)
//   - Center Push Switch:      Toggle TBT / Re-Center
#define ENABLE_ROTARY_ENCODER   0
#define PIN_ROTARY_CLK          14   // Rotary CLK Pin
#define PIN_ROTARY_DT           27   // Rotary DT Pin
#define PIN_ROTARY_SW           26   // Rotary Center Switch (-1 if unused)

// [Input 3]: Capacitive Touchscreen (CST816S / FT6236)
//   - Swipe Up (↑):   Look-Ahead Forward (+50% Viewport)
//   - Swipe Down (↓): Pan Back (-50% Viewport)
//   - Single Tap (●): Toggle Turn-by-Turn Card
//   - Double Tap (⨁): Instant Re-Center to live GPS
#define ENABLE_TOUCHSCREEN      0
#define PIN_TOUCH_SDA           21   // I2C SDA
#define PIN_TOUCH_SCL           22   // I2C SCL
#define PIN_TOUCH_RST           4    // Touch Reset Pin (-1 if none)
#define PIN_TOUCH_INT           19   // Touch Interrupt Pin (-1 if none)

// ============================================================================
// 3. SAFETY OUTPUT HOOKS (HAPTIC MOTOR & TURN LEDS) (OPTIONAL)
// ============================================================================
// Set to 1 to activate a vibration buzzer and LEDs when approaching turns (<150m):
#define ENABLE_SAFETY_OUTPUTS   0
#define PIN_HAPTIC_BUZZER       15   // Handlebar / Seat vibration motor pin
#define PIN_LEFT_TURN_LED       32   // Left turn warning LED pin
#define PIN_RIGHT_TURN_LED      33   // Right turn warning LED pin
#define PIN_BLE_STATUS_LED      2    // Blue LED for Bluetooth connection state

// ============================================================================
// HARDWARE INSTANCES
// ============================================================================
#if ENABLE_BUTTON_INPUT
  KilasButton button1(PIN_BUTTON_1);
#endif

#if ENABLE_ROTARY_ENCODER
  KilasRotaryEncoder encoder(PIN_ROTARY_CLK, PIN_ROTARY_DT, PIN_ROTARY_SW);
#endif

#if ENABLE_TOUCHSCREEN
  KilasTouch touch(PIN_TOUCH_SDA, PIN_TOUCH_SCL, PIN_TOUCH_RST, PIN_TOUCH_INT);
#endif

// ============================================================================
// ARDUINO SETUP
// ============================================================================
void setup() {
  Serial.begin(115200);
  delay(500);

  // 1. Register Enabled Hardware Inputs into SDK
  #if ENABLE_BUTTON_INPUT
    Kilas.registerInput(&button1);
    Serial.printf("[Inputs] Push button registered on GPIO %d\n", PIN_BUTTON_1);
  #endif

  #if ENABLE_ROTARY_ENCODER
    Kilas.registerInput(&encoder);
    Serial.printf("[Inputs] Rotary encoder registered on CLK=%d, DT=%d\n", PIN_ROTARY_CLK, PIN_ROTARY_DT);
  #endif

  #if ENABLE_TOUCHSCREEN
    Kilas.registerInput(&touch);
    Serial.printf("[Inputs] Touchscreen adapter registered on SDA=%d, SCL=%d\n", PIN_TOUCH_SDA, PIN_TOUCH_SCL);
  #endif

  // 2. Configure Kilas HUD SDK Options
  KilasConfig config = KilasConfig::defaultConfig();
  config.defaultTheme = DEFAULT_COLOR_THEME;
  config.defaultBrightness = DEFAULT_BRIGHTNESS;

  // 3. Initialize Kilas Engine (automatically initializes all registered inputs)
  Kilas.begin(config);

  // 4. Initialize Safety Outputs (if enabled)
  #if ENABLE_SAFETY_OUTPUTS
    pinMode(PIN_HAPTIC_BUZZER, OUTPUT);
    pinMode(PIN_LEFT_TURN_LED, OUTPUT);
    pinMode(PIN_RIGHT_TURN_LED, OUTPUT);
    pinMode(PIN_BLE_STATUS_LED, OUTPUT);
    digitalWrite(PIN_HAPTIC_BUZZER, LOW);
    digitalWrite(PIN_LEFT_TURN_LED, LOW);
    digitalWrite(PIN_RIGHT_TURN_LED, LOW);
    digitalWrite(PIN_BLE_STATUS_LED, LOW);
  #endif

  // 5. Register Turn Approaching Warning Callback (e.g. within 150m of a turn)
  Kilas.onTurnApproaching([](int distanceMeters, uint8_t maneuverType) {
    Serial.printf("[Safety Warning] Maneuver 0x%02X approaching in %dm!\n", maneuverType, distanceMeters);

    #if ENABLE_SAFETY_OUTPUTS
      // Vibrate buzzer briefly (100ms)
      digitalWrite(PIN_HAPTIC_BUZZER, HIGH);
      delay(100);
      digitalWrite(PIN_HAPTIC_BUZZER, LOW);

      // Flash turn signal LED
      if (maneuverType == 0x01 || maneuverType == 0x03) { // Left turns
        digitalWrite(PIN_LEFT_TURN_LED, HIGH);
        delay(200);
        digitalWrite(PIN_LEFT_TURN_LED, LOW);
      } else if (maneuverType == 0x02 || maneuverType == 0x04) { // Right turns
        digitalWrite(PIN_RIGHT_TURN_LED, HIGH);
        delay(200);
        digitalWrite(PIN_RIGHT_TURN_LED, LOW);
      }
    #endif
  });

  // 6. Register Bluetooth Connection Status Callback
  Kilas.onConnectionChange([](bool connected) {
    Serial.printf("[BLE] Device %s\n", connected ? "CONNECTED" : "DISCONNECTED");
    #if ENABLE_SAFETY_OUTPUTS
      digitalWrite(PIN_BLE_STATUS_LED, connected ? HIGH : LOW);
    #endif
  });

  // 7. Register Global Signal Event Observer
  Kilas.onSignal([](KilasSignal signal, int param1, int param2) {
    Serial.printf("[Signal] Dispatched: 0x%02X (Param1: %d, Param2: %d)\n", (uint8_t)signal, param1, param2);
  });

  Serial.println("[System] Ready. Waiting for Arahin Web App pairing...");
}

// ============================================================================
// ARDUINO LOOP
// ============================================================================
void loop() {
  // Kilas.update() renders the HUD, processes BLE, and auto-polls all registered inputs!
  Kilas.update();

  // Non-blocking frame delay (~30-60 FPS)
  delay(16);
}
