#include <Arduino.h>
#include <KilasArahin.h>

#define PIN_BUZZER        15
#define PIN_LEFT_LED      32
#define PIN_RIGHT_LED     33
#define PIN_STATUS_LED    2

void setup() {
  Serial.begin(115200);

  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LEFT_LED, OUTPUT);
  pinMode(PIN_RIGHT_LED, OUTPUT);
  pinMode(PIN_STATUS_LED, OUTPUT);
  digitalWrite(PIN_BUZZER, LOW);
  digitalWrite(PIN_LEFT_LED, LOW);
  digitalWrite(PIN_RIGHT_LED, LOW);
  digitalWrite(PIN_STATUS_LED, LOW);

  // 1. Initialize Kilas HUD SDK
  Kilas.begin();

  // 2. Turn Approaching Safety Warning Callback (triggers within 150m of a turn)
  Kilas.onTurnApproaching([](int distanceMeters, uint8_t maneuverType) {
    Serial.printf("[Warning] Turn approaching in %dm! Maneuver: 0x%02X\n", distanceMeters, maneuverType);

    // Vibrate / Buzzer pulse (100ms)
    digitalWrite(PIN_BUZZER, HIGH);
    delay(100);
    digitalWrite(PIN_BUZZER, LOW);

    // Flash turn indicator LED
    if (maneuverType == 0x01 || maneuverType == 0x03) { // Left turns
      digitalWrite(PIN_LEFT_LED, HIGH);
      delay(200);
      digitalWrite(PIN_LEFT_LED, LOW);
    } else if (maneuverType == 0x02 || maneuverType == 0x04) { // Right turns
      digitalWrite(PIN_RIGHT_LED, HIGH);
      delay(200);
      digitalWrite(PIN_RIGHT_LED, LOW);
    }
  });

  // 3. Bluetooth Connection Status Callback
  Kilas.onConnectionChange([](bool connected) {
    Serial.printf("[BLE] Device %s\n", connected ? "CONNECTED" : "DISCONNECTED");
    digitalWrite(PIN_STATUS_LED, connected ? HIGH : LOW);
  });
}

void loop() {
  Kilas.update();
  delay(16);
}
