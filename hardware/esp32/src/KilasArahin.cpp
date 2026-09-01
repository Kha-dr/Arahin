#include "../KilasArahin.h"

KilasArahin Kilas;

KilasArahin::KilasArahin()
  : _inputCount(0),
    _pollCallback(nullptr),
    _lookAheadOffsetMeters(0),
    _lastInteractionTick(0),
    _lastReportedManeuverDist(-1),
    _signalCb(nullptr),
    _turnWarningCb(nullptr),
    _connectionCb(nullptr) {
  for (uint8_t i = 0; i < KILAS_MAX_INPUT_ADAPTERS; i++) {
    _inputs[i] = nullptr;
  }
}

int KilasArahin::getDynamicStepMeters() {
  int radiusPx = PacketParser::control.geometry.width / 2;
  if (radiusPx <= 0) radiusPx = SCREEN_DEFAULT_WIDTH / 2;
  
  float scale = 2.0f; // Default 2.0 px/m
  float viewportRadiusMeters = (float)radiusPx / scale;
  int step = (int)(viewportRadiusMeters * 0.5f);
  if (step < 10) step = 10;
  return step;
}

void KilasArahin::begin(const KilasConfig& config) {
  _config = config;
  _lookAheadOffsetMeters = 0;
  _lastInteractionTick = 0;
  _lastReportedManeuverDist = -1;

  Serial.println("\n==============================================");
  Serial.println("   KILAS ARAHIN SDK — Motorcycle HUD System   ");
  Serial.println("==============================================");
  Serial.printf("Display Target: %s (%dx%d, %s)\n",
    DISPLAY_NAME_STR,
    _config.width, _config.height,
    _config.shape == 0 ? "Circle" : "Cube");

  // 1. Initialize HUD Framebuffer & Display Hardware
  HudRenderer::init();
  HudRenderer::setBrightness(_config.defaultBrightness);

  // 2. Initialize NimBLE Bluetooth GATT Server
  if (_config.enableBle) {
    BleGattServer::init();
  }

  // 3. Initialize all registered input adapters
  for (uint8_t i = 0; i < _inputCount; i++) {
    if (_inputs[i] != nullptr) {
      _inputs[i]->begin();
    }
  }

  Serial.println("[KilasArahin] SDK initialization complete. Ready for pairing.");
}

void KilasArahin::registerInput(KilasInputAdapter* input) {
  if (input == nullptr) return;
  if (_inputCount < KILAS_MAX_INPUT_ADAPTERS) {
    _inputs[_inputCount++] = input;
    input->begin();
  }
}

void KilasArahin::onPoll(KilasPollCallback pollCb) {
  _pollCallback = pollCb;
}

void KilasArahin::dispatchSignal(KilasSignal signal, int param1, int param2, bool broadcastBle) {
  _lastInteractionTick = millis();

  switch (signal) {
    case KilasSignal::TOGGLE_TBT:
      PacketParser::tbt.valid = !PacketParser::tbt.valid;
      Serial.printf("[Signal] TOGGLE_TBT -> %s\n", PacketParser::tbt.valid ? "SHOW" : "HIDE");
      break;

    case KilasSignal::RECENTER_GPS:
      _lookAheadOffsetMeters = 0;
      Serial.println("[Signal] RECENTER_GPS -> 0m live GPS tracking");
      break;

    case KilasSignal::LOOK_AHEAD_FORWARD: {
      int step = getDynamicStepMeters();
      _lookAheadOffsetMeters += step;
      if (_lookAheadOffsetMeters > 2500) _lookAheadOffsetMeters = 2500;
      Serial.printf("[Signal] LOOK_AHEAD_FORWARD -> +%dm (Step: %dm)\n", _lookAheadOffsetMeters, step);
      break;
    }

    case KilasSignal::LOOK_AHEAD_BACK: {
      int step = getDynamicStepMeters();
      _lookAheadOffsetMeters -= step;
      if (_lookAheadOffsetMeters < 0) _lookAheadOffsetMeters = 0;
      Serial.printf("[Signal] LOOK_AHEAD_BACK -> +%dm (Step: %dm)\n", _lookAheadOffsetMeters, step);
      break;
    }

    case KilasSignal::CYCLE_THEME: {
      uint8_t nextTheme = (PacketParser::control.themeOpcode % 5) + 1;
      PacketParser::control.themeOpcode = nextTheme;
      param1 = nextTheme;
      Serial.printf("[Signal] CYCLE_THEME -> Opcode 0x%02X\n", nextTheme);
      break;
    }

    case KilasSignal::STEP_BRIGHTNESS: {
      uint8_t curr = PacketParser::control.brightness;
      uint8_t next = curr <= 25 ? 100 : (curr <= 50 ? 25 : (curr <= 75 ? 50 : 75));
      if (param1 > 0 && param1 <= 100) next = (uint8_t)param1;
      PacketParser::control.brightness = next;
      HudRenderer::setBrightness(next);
      param1 = next;
      Serial.printf("[Signal] STEP_BRIGHTNESS -> %d%%\n", next);
      break;
    }

    default:
      Serial.printf("[Signal] Custom / Unhandled Signal: 0x%02X\n", (uint8_t)signal);
      break;
  }

  // 1. Fire Developer Callback
  if (_signalCb) {
    _signalCb(signal, param1, param2);
  }

  // 2. Broadcast 2-Way BLE Notification to Phone (Opcode 0xBB)
  if (broadcastBle) {
    BleGattServer::notifyTouchEvent((uint8_t)signal, (uint16_t)param1, (uint16_t)param2);
  }
}

void KilasArahin::update() {
  // 1. Render active HUD frame or standby pairing animation
  HudRenderer::renderFrame();

  // 2. Process background BLE timers & keep-alives
  if (_config.enableBle) {
    BleGattServer::update();
  }

  // 3. 5-Second Inactivity Auto-Recenter Timeout
  if (_lookAheadOffsetMeters > 0) {
    if (millis() - _lastInteractionTick > 5000) {
      _lookAheadOffsetMeters = 0;
      Serial.println("[KilasArahin] Auto-Recentered to live GPS after 5s inactivity.");
    }
  }

  // 4. Check turn approaching warning
  if (PacketParser::tbt.valid && PacketParser::tbt.distanceMeters > 0) {
    checkTurnWarning(PacketParser::tbt.distanceMeters, PacketParser::tbt.maneuverType);
  }

  // 5. Poll all registered input adapters automatically
  for (uint8_t i = 0; i < _inputCount; i++) {
    if (_inputs[i] != nullptr) {
      _inputs[i]->update();
    }
  }

  // 6. Trigger custom user poll callback if registered
  if (_pollCallback != nullptr) {
    _pollCallback();
  }
}

void KilasArahin::lookAheadForward() {
  dispatchSignal(KilasSignal::LOOK_AHEAD_FORWARD);
}

void KilasArahin::lookAheadBack() {
  dispatchSignal(KilasSignal::LOOK_AHEAD_BACK);
}

void KilasArahin::recenterGps() {
  dispatchSignal(KilasSignal::RECENTER_GPS);
}

void KilasArahin::toggleTbt() {
  dispatchSignal(KilasSignal::TOGGLE_TBT);
}

void KilasArahin::cycleTheme() {
  dispatchSignal(KilasSignal::CYCLE_THEME);
}

void KilasArahin::setBrightness(uint8_t percent) {
  HudRenderer::setBrightness(percent);
}

void KilasArahin::setTheme(uint8_t themeOpcode) {
  HudRenderer::setTheme(themeOpcode);
}

bool KilasArahin::isConnected() const {
  return BleGattServer::isConnected();
}

int16_t KilasArahin::getLookAheadOffset() const {
  return _lookAheadOffsetMeters;
}

uint8_t KilasArahin::getActiveTheme() const {
  return HudRenderer::getActiveTheme();
}

uint8_t KilasArahin::getBrightness() const {
  return HudRenderer::getBrightness();
}

void KilasArahin::onSignal(KilasSignalCallback cb) {
  _signalCb = cb;
}

void KilasArahin::onTurnApproaching(KilasTurnWarningCallback cb) {
  _turnWarningCb = cb;
}

void KilasArahin::onConnectionChange(KilasConnectionCallback cb) {
  _connectionCb = cb;
}

void KilasArahin::checkTurnWarning(int distanceMeters, uint8_t maneuverType) {
  if (distanceMeters <= 150 && distanceMeters != _lastReportedManeuverDist) {
    _lastReportedManeuverDist = distanceMeters;
    if (_turnWarningCb) {
      _turnWarningCb(distanceMeters, maneuverType);
    }
  }
}

void KilasArahin::notifyConnection(bool connected) {
  if (_connectionCb) {
    _connectionCb(connected);
  }
}

void KilasInputAdapter::dispatch(KilasSignal signal, int param1, int param2) {
  Kilas.dispatchSignal(signal, param1, param2);
}
