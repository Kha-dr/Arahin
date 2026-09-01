#pragma once

#include <Arduino.h>
#include "../KilasSignals.h"

/**
 * KilasInputAdapter — Base Interface for All HUD Input Adapters
 * 
 * Developers can subclass KilasInputAdapter in their own project code
 * (outside the SDK) without modifying any SDK source files.
 * 
 * Example:
 *   class MyCanBusInput : public KilasInputAdapter {
 *   public:
 *     void begin() override { ... }
 *     void update() override {
 *       if (canPacketReceived) {
 *         dispatch(KilasSignal::LOOK_AHEAD_FORWARD);
 *       }
 *     }
 *   };
 */
class KilasInputAdapter {
public:
  virtual ~KilasInputAdapter() {}

  // Called once during Kilas.begin() or when registered
  virtual void begin() {}

  // Called automatically on every Kilas.update() frame
  virtual void update() = 0;

protected:
  // Helper for subclasses to dispatch signals directly
  void dispatch(KilasSignal signal, int param1 = 0, int param2 = 0);
};
