#pragma once

#include <Arduino.h>
#include <Wire.h>
#include "KilasInputAdapter.h"

/**
 * KilasTouch — Capacitive Touchscreen Hardware Adapter (CST816S / FT6236)
 * 
 * Translates touchscreen gestures into unified KilasSignal events:
 *   - Swipe Up (↑)   -> KilasSignal::LOOK_AHEAD_FORWARD (Scale-Aware Forward Scrub)
 *   - Swipe Down (↓) -> KilasSignal::LOOK_AHEAD_BACK    (Scale-Aware Pan Back)
 *   - Single Tap (●) -> KilasSignal::TOGGLE_TBT         (Toggle Turn Guidance Card)
 *   - Double Tap (⨁) -> KilasSignal::RECENTER_GPS       (Instant snap back to live GPS)
 *   - Long Press     -> KilasSignal::CYCLE_THEME        (Cycle 5 optical color themes)
 */
class KilasTouch : public KilasInputAdapter {
public:
  KilasTouch(int8_t sda = 21, int8_t scl = 22, int8_t rst = 4, int8_t irq = 19)
    : _sda(sda), _scl(scl), _rst(rst), _irq(irq),
      _available(false), _touchAddress(0x15), _lastGestureTick(0) {}

  void begin() override {
    #ifdef TOUCH_PIN_RST
      _rst = TOUCH_PIN_RST;
    #endif
    #ifdef TOUCH_PIN_INT
      _irq = TOUCH_PIN_INT;
    #endif
    #ifdef TOUCH_PIN_SDA
      _sda = TOUCH_PIN_SDA;
    #endif
    #ifdef TOUCH_PIN_SCL
      _scl = TOUCH_PIN_SCL;
    #endif

    if (_rst >= 0) {
      pinMode(_rst, OUTPUT);
      digitalWrite(_rst, LOW);
      delay(20);
      digitalWrite(_rst, HIGH);
      delay(50);
    }

    if (_irq >= 0) {
      pinMode(_irq, INPUT);
    }

    Wire.begin(_sda, _scl);
    Wire.setClock(400000); // 400kHz I2C

    // Scan for CST816S (0x15) Round Display Touch
    Wire.beginTransmission(0x15);
    if (Wire.endTransmission() == 0) {
      _touchAddress = 0x15;
      _available = true;
      Serial.println("[KilasTouch] CST816S Round Touchscreen detected at I2C 0x15.");
      return true;
    }

    // Scan for FT6236 (0x38) Rectangular Display Touch
    Wire.beginTransmission(0x38);
    if (Wire.endTransmission() == 0) {
      _touchAddress = 0x38;
      _available = true;
      Serial.println("[KilasTouch] FT6236 Touchscreen detected at I2C 0x38.");
      return true;
    }

    Serial.println("[KilasTouch] No I2C touch controller found on bus.");
    return false;
  }

  bool isAvailable() const { return _available; }

  void update() {
    if (!_available) return;

    uint32_t now = millis();
    if (now - _lastGestureTick < 180) return; // 180ms debounce

    KilasSignal signal = KilasSignal::NONE;
    uint16_t x = 0, y = 0;

    bool touched = false;
    if (_touchAddress == 0x15) {
      touched = readCST816S(signal, x, y);
    } else if (_touchAddress == 0x38) {
      touched = readFT6236(signal, x, y);
    }

    if (touched && signal != KilasSignal::NONE) {
      _lastGestureTick = now;
      // Dispatch into Kilas Global Event Bus
      dispatch(signal, (int)x, (int)y);
    }
  }

private:
  int8_t _sda, _scl, _rst, _irq;
  bool _available;
  uint8_t _touchAddress;
  uint32_t _lastGestureTick;

  bool readCST816S(KilasSignal& signal, uint16_t& x, uint16_t& y) {
    Wire.beginTransmission(0x15);
    Wire.write(0x01); // Register 0x01: Gesture ID
    if (Wire.endTransmission() != 0) return false;

    if (Wire.requestFrom((uint8_t)0x15, (uint8_t)6) != 6) return false;

    uint8_t rawGesture = Wire.read();
    uint8_t points = Wire.read();
    uint8_t xHigh = Wire.read();
    uint8_t xLow = Wire.read();
    uint8_t yHigh = Wire.read();
    uint8_t yLow = Wire.read();

    if (points == 0 && rawGesture == 0) return false;

    x = ((xHigh & 0x0F) << 8) | xLow;
    y = ((yHigh & 0x0F) << 8) | yLow;

    switch (rawGesture) {
      case 0x01: signal = KilasSignal::LOOK_AHEAD_BACK;    break; // Swipe Down
      case 0x02: signal = KilasSignal::LOOK_AHEAD_FORWARD; break; // Swipe Up
      case 0x05: signal = KilasSignal::TOGGLE_TBT;         break; // Single Tap
      case 0x0B: signal = KilasSignal::RECENTER_GPS;       break; // Double Tap
      case 0x0C: signal = KilasSignal::CYCLE_THEME;        break; // Long Press
      default:
        if (points > 0 && rawGesture == 0x00) {
          signal = KilasSignal::TOGGLE_TBT;
        } else {
          signal = KilasSignal::NONE;
        }
        break;
    }

    return (signal != KilasSignal::NONE);
  }

  bool readFT6236(KilasSignal& signal, uint16_t& x, uint16_t& y) {
    Wire.beginTransmission(0x38);
    Wire.write(0x01);
    if (Wire.endTransmission() != 0) return false;

    if (Wire.requestFrom((uint8_t)0x38, (uint8_t)6) != 6) return false;

    uint8_t rawGesture = Wire.read();
    uint8_t points = Wire.read();
    uint8_t xHigh = Wire.read();
    uint8_t xLow = Wire.read();
    uint8_t yHigh = Wire.read();
    uint8_t yLow = Wire.read();

    if (points == 0) return false;

    x = ((xHigh & 0x0F) << 8) | xLow;
    y = ((yHigh & 0x0F) << 8) | yLow;

    switch (rawGesture) {
      case 0x10: signal = KilasSignal::LOOK_AHEAD_FORWARD; break;
      case 0x20: signal = KilasSignal::LOOK_AHEAD_BACK;    break;
      case 0x00:
      default:
        signal = KilasSignal::TOGGLE_TBT;
        break;
    }

    return (signal != KilasSignal::NONE);
  }
};
