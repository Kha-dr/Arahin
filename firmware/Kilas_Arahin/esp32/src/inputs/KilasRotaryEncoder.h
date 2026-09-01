#pragma once

#include <Arduino.h>
#include "KilasInputAdapter.h"
#include "KilasButton.h"

/**
 * KilasRotaryEncoder — Handlebar Jog Dial / Rotary Encoder Adapter
 * 
 * Supports:
 *   - Clockwise (Default: LOOK_AHEAD_FORWARD)
 *   - Counter-Clockwise (Default: LOOK_AHEAD_BACK)
 *   - Push Switch (Default: TOGGLE_TBT / Double-Click: RECENTER_GPS)
 */
class KilasRotaryEncoder : public KilasInputAdapter {
public:
  KilasRotaryEncoder(uint8_t pinCLK, uint8_t pinDT, int8_t pinSW = -1)
    : _pinCLK(pinCLK), _pinDT(pinDT), _pinSW(pinSW),
      _lastCLKState(HIGH), _lastTurnTick(0),
      _btn(pinSW >= 0 ? pinSW : 255) {}

  void begin() {
    pinMode(_pinCLK, INPUT_PULLUP);
    pinMode(_pinDT, INPUT_PULLUP);
    _lastCLKState = digitalRead(_pinCLK);

    if (_pinSW >= 0) {
      _btn.begin();
    }
  }

  void update() {
    uint32_t now = millis();
    bool currentCLK = digitalRead(_pinCLK);

    if (currentCLK != _lastCLKState && currentCLK == LOW) {
      // Rotary notch triggered
      if (now - _lastTurnTick > 15) { // 15ms debounce
        _lastTurnTick = now;
        bool dtState = digitalRead(_pinDT);

        if (dtState != currentCLK) {
          // Clockwise rotation -> Look Ahead Forward
          dispatch(KilasSignal::LOOK_AHEAD_FORWARD);
        } else {
          // Counter-Clockwise rotation -> Look Ahead Back
          dispatch(KilasSignal::LOOK_AHEAD_BACK);
        }
      }
    }
    _lastCLKState = currentCLK;

    if (_pinSW >= 0) {
      _btn.update();
    }
  }

private:
  uint8_t _pinCLK;
  uint8_t _pinDT;
  int8_t _pinSW;
  bool _lastCLKState;
  uint32_t _lastTurnTick;
  KilasButton _btn;
};
