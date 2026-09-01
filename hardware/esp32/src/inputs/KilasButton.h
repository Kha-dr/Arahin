#pragma once

#include <Arduino.h>
#include "KilasInputAdapter.h"

/**
 * KilasButton — Debounced Physical GPIO Push Button Adapter
 * 
 * Supports:
 *   - Single Click (Default: TOGGLE_TBT)
 *   - Double Click (Default: RECENTER_GPS)
 *   - Long Press (Default: CYCLE_THEME / STEP_BRIGHTNESS)
 */
class KilasButton : public KilasInputAdapter {
public:
  KilasButton(uint8_t pin, bool activeLow = true, uint32_t debounceMs = 40, uint32_t longPressMs = 700)
    : _pin(pin), _activeLow(activeLow), _debounceMs(debounceMs), _longPressMs(longPressMs),
      _singleClickSignal(KilasSignal::TOGGLE_TBT),
      _doubleClickSignal(KilasSignal::RECENTER_GPS),
      _longPressSignal(KilasSignal::CYCLE_THEME),
      _lastState(HIGH), _isPressed(false), _pressStartTime(0),
      _clickCount(0), _lastReleaseTime(0), _longPressTriggered(false) {}

  void begin() {
    pinMode(_pin, _activeLow ? INPUT_PULLUP : INPUT_PULLDOWN);
    _lastState = digitalRead(_pin);
  }

  void setSignals(KilasSignal singleClick, KilasSignal doubleClick = KilasSignal::RECENTER_GPS, KilasSignal longPress = KilasSignal::CYCLE_THEME) {
    _singleClickSignal = singleClick;
    _doubleClickSignal = doubleClick;
    _longPressSignal = longPress;
  }

  void update() {
    bool raw = digitalRead(_pin);
    bool pressed = _activeLow ? (raw == LOW) : (raw == HIGH);
    uint32_t now = millis();

    if (pressed && !_isPressed) {
      // Button Down Event
      _isPressed = true;
      _pressStartTime = now;
      _longPressTriggered = false;
    } else if (pressed && _isPressed) {
      // Holding Down (Check Long Press)
      if (!_longPressTriggered && (now - _pressStartTime >= _longPressMs)) {
        _longPressTriggered = true;
        if (_longPressSignal != KilasSignal::NONE) {
          dispatch(_longPressSignal);
        }
        _clickCount = 0;
      }
    } else if (!pressed && _isPressed) {
      // Button Released Event
      _isPressed = false;
      uint32_t holdDuration = now - _pressStartTime;

      if (holdDuration >= _debounceMs && !_longPressTriggered) {
        _clickCount++;
        _lastReleaseTime = now;
      }
    }

    // Double-click detection timeout (300ms window)
    if (_clickCount > 0 && !pressed) {
      if (now - _lastReleaseTime > 300) {
        if (_clickCount == 1) {
          if (_singleClickSignal != KilasSignal::NONE) {
            dispatch(_singleClickSignal);
          }
        } else if (_clickCount >= 2) {
          if (_doubleClickSignal != KilasSignal::NONE) {
            dispatch(_doubleClickSignal);
          }
        }
        _clickCount = 0;
      }
    }
  }

private:
  uint8_t _pin;
  bool _activeLow;
  uint32_t _debounceMs;
  uint32_t _longPressMs;
  KilasSignal _singleClickSignal;
  KilasSignal _doubleClickSignal;
  KilasSignal _longPressSignal;

  bool _lastState;
  bool _isPressed;
  uint32_t _pressStartTime;
  uint8_t _clickCount;
  uint32_t _lastReleaseTime;
  bool _longPressTriggered;
};
