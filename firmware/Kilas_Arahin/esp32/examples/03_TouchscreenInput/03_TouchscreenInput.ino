#include <Arduino.h>
#include <KilasArahin.h>

// Capacitive Touchscreen Hardware Adapter (CST816S / FT6236)
KilasTouch touch; // Default I2C: SDA=21, SCL=22, RST=4, INT=19

void setup() {
  Serial.begin(115200);

  // Register touch adapter into the Kilas SDK
  Kilas.registerInput(&touch);

  // Initialize Kilas HUD Engine (auto-initializes touch on I2C bus)
  Kilas.begin();

  // Listen for Touch Gestures
  Kilas.onSignal([](KilasSignal signal, int param1, int param2) {
    if (signal == KilasSignal::LOOK_AHEAD_FORWARD) {
      Serial.printf("[Touch Gesture] Swiped Up -> Look Ahead Forward! (+%dm)\n", Kilas.getLookAheadOffset());
    } else if (signal == KilasSignal::LOOK_AHEAD_BACK) {
      Serial.printf("[Touch Gesture] Swiped Down -> Pan Back! (+%dm)\n", Kilas.getLookAheadOffset());
    } else if (signal == KilasSignal::RECENTER_GPS) {
      Serial.println("[Touch Gesture] Double-Tapped -> Re-centered to live GPS!");
    } else if (signal == KilasSignal::TOGGLE_TBT) {
      Serial.println("[Touch Gesture] Single-Tapped -> Toggled TBT Turn Card!");
    }
  });
}

void loop() {
  // Kilas.update() automatically updates display, BLE, and touch gestures in 1 line!
  Kilas.update();
  delay(16);
}
