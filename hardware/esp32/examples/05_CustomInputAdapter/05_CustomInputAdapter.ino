/*
 * ============================================================================
 * EXAMPLE 05: Custom User Input Adapter (Subclassing KilasInputAdapter)
 * ============================================================================
 * Demonstrates how a developer can create custom hardware input handlers
 * (e.g. Analog ladder buttons, CAN bus, UART, capacitive touch sensors)
 * directly in their own sketch WITHOUT modifying the SDK source code!
 * ============================================================================
 */

#include <Arduino.h>
#include <KilasArahin.h>

// ----------------------------------------------------------------------------
// 1. Create your custom input adapter subclass
// ----------------------------------------------------------------------------
class MyAnalogButtons : public KilasInputAdapter {
public:
  MyAnalogButtons(uint8_t pin) : _pin(pin), _lastTrigger(0) {}

  void begin() override {
    pinMode(_pin, INPUT);
    Serial.printf("[MyAnalogButtons] Initialized on ADC pin %d\n", _pin);
  }

  void update() override {
    uint32_t now = millis();
    if (now - _lastTrigger < 200) return; // 200ms debounce

    int rawValue = analogRead(_pin);

    // Resistor Ladder Level 1 -> Forward Look-Ahead (+30m)
    if (rawValue > 1000 && rawValue < 1500) {
      _lastTrigger = now;
      dispatch(KilasSignal::LOOK_AHEAD_FORWARD);
    }
    // Resistor Ladder Level 2 -> Instant Re-Center to live GPS
    else if (rawValue > 2000 && rawValue < 2500) {
      _lastTrigger = now;
      dispatch(KilasSignal::RECENTER_GPS);
    }
    // Resistor Ladder Level 3 -> Toggle TBT Card
    else if (rawValue > 3000 && rawValue < 3500) {
      _lastTrigger = now;
      dispatch(KilasSignal::TOGGLE_TBT);
    }
  }

private:
  uint8_t _pin;
  uint32_t _lastTrigger;
};

// ----------------------------------------------------------------------------
// 2. Instantiate your custom adapter
// ----------------------------------------------------------------------------
MyAnalogButtons analogInputs(34); // Analog pin 34

void setup() {
  Serial.begin(115200);

  // 3. Register your custom input adapter into the Kilas SDK!
  Kilas.registerInput(&analogInputs);

  // 4. Alternatively, you can also register simple inline poll lambdas:
  Kilas.onPoll([]() {
    if (digitalRead(0) == LOW) { // BOOT button tapped
      Kilas.dispatchSignal(KilasSignal::TOGGLE_TBT);
    }
  });

  // 5. Initialize Kilas Engine (automatically calls begin() on all registered inputs)
  Kilas.begin();
}

void loop() {
  // 6. Kilas.update() automatically updates LCD, BLE, and all registered inputs!
  Kilas.update();
  delay(16);
}
