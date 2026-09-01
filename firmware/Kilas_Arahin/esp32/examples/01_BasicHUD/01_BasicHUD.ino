#include <Arduino.h>
#include <KilasArahin.h>

void setup() {
  Serial.begin(115200);
  Kilas.begin();
}

void loop() {
  Kilas.update();
  delay(16);
}
