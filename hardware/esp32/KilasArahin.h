#pragma once

#include <Arduino.h>
#include <functional>
#include "src/Config.h"
#include "src/KilasSignals.h"
#include "src/PacketParser.h"
#include "src/BleGattServer.h"
#include "src/HudRenderer.h"

// Export Input Base Adapter & Standard Adapters for Developer Import
#include "src/inputs/KilasInputAdapter.h"
#include "src/inputs/KilasButton.h"
#include "src/inputs/KilasRotaryEncoder.h"
#include "src/inputs/KilasTouch.h"

#define KILAS_MAX_INPUT_ADAPTERS 8

typedef void (*KilasPollCallback)();
typedef std::function<void(KilasSignal signal, int param1, int param2)> KilasSignalCallback;
typedef std::function<void(int distanceMeters, uint8_t maneuverType)> KilasTurnWarningCallback;
typedef std::function<void(bool connected)> KilasConnectionCallback;

struct KilasConfig {
  uint16_t width;
  uint16_t height;
  uint8_t shape; // 0: Circle, 1: Cube
  bool enableBle;
  uint8_t defaultTheme;
  uint8_t defaultBrightness;

  static KilasConfig defaultConfig() {
    KilasConfig cfg;
    cfg.width = SCREEN_DEFAULT_WIDTH;
    cfg.height = SCREEN_DEFAULT_HEIGHT;
    cfg.shape = SCREEN_PHYSICAL_SHAPE;
    cfg.enableBle = true;
    cfg.defaultTheme = 0x01; // Classic White
    cfg.defaultBrightness = 100;
    return cfg;
  }
};

class KilasArahin {
public:
  KilasArahin();

  void begin(const KilasConfig& config = KilasConfig::defaultConfig());
  void update();

  // Input Registration API
  void registerInput(KilasInputAdapter* input);
  void onPoll(KilasPollCallback pollCb);

  // Core Signal & Input Dispatch API (0xBB BLE broadcast)
  void dispatchSignal(KilasSignal signal, int param1 = 0, int param2 = 0, bool broadcastBle = true);

  // Quick Action Helpers
  void lookAheadForward();
  void lookAheadBack();
  void recenterGps();
  void toggleTbt();
  void cycleTheme();
  void setBrightness(uint8_t percent);
  void setTheme(uint8_t themeOpcode);

  // State Inspection
  bool isConnected() const;
  int16_t getLookAheadOffset() const;
  uint8_t getActiveTheme() const;
  uint8_t getBrightness() const;

  // Developer Event Hooks
  void onSignal(KilasSignalCallback cb);
  void onTurnApproaching(KilasTurnWarningCallback cb);
  void onConnectionChange(KilasConnectionCallback cb);

  // Internal Warning & Connection Notifications
  void checkTurnWarning(int distanceMeters, uint8_t maneuverType);
  void notifyConnection(bool connected);

private:
  KilasConfig _config;
  KilasInputAdapter* _inputs[KILAS_MAX_INPUT_ADAPTERS];
  uint8_t _inputCount;
  KilasPollCallback _pollCallback;

  // Look-Ahead & Signal State
  int16_t _lookAheadOffsetMeters;
  uint32_t _lastInteractionTick;
  int _lastReportedManeuverDist;

  KilasSignalCallback _signalCb;
  KilasTurnWarningCallback _turnWarningCb;
  KilasConnectionCallback _connectionCb;

  int getDynamicStepMeters();
};

// Backwards compatibility alias
typedef KilasArahin ArahinKilas;

extern KilasArahin Kilas;
