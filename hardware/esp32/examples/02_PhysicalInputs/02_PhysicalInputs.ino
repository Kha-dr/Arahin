#include <Arduino.h>
#include <KilasArahin.h>

// Physical Push Button on GPIO 0 (e.g. BOOT button or custom switch)
KilasButton button1(0);

// Rotary Encoder / Jog Dial: CLK=GPIO 14, DT=GPIO 27, Switch=GPIO 26
KilasRotaryEncoder encoder(14, 27, 26);

void setup() {
  Serial.begin(115200);

  // Register physical input adapters into the Kilas SDK
  Kilas.registerInput(&button1);
  Kilas.registerInput(&encoder);

  // Initialize Kilas HUD SDK (auto-initializes all registered inputs)
  Kilas.begin();

  // Listen for dispatched signals
  Kilas.onSignal([](KilasSignal signal, int param1, int param2) {
    Serial.printf("[Input Signal] 0x%02X triggered\n", (uint8_t)signal);
  });
}

void loop() {
  // Kilas.update() automatically updates display, BLE, and all registered inputs!
  Kilas.update();
  delay(16);
}
