#include "TouchDriver.h"
#include "BleGattServer.h"
#include "PacketParser.h"

bool TouchDriver::available = false;
uint8_t TouchDriver::touchAddress = 0x15; // CST816S default
uint32_t TouchDriver::lastGestureTick = 0;
int16_t TouchDriver::lookAheadOffsetMeters = 0;
uint32_t TouchDriver::lastTouchTick = 0;

void TouchDriver::init() {
  #if defined(ENABLE_TOUCH_CONTROLLER) && ENABLE_TOUCH_CONTROLLER == 1
    Serial.println("[Touch] Initializing I2C Touch Controller (CST816S / FT6236)...");

    #ifdef TOUCH_PIN_RST
      pinMode(TOUCH_PIN_RST, OUTPUT);
      digitalWrite(TOUCH_PIN_RST, LOW);
      delay(20);
      digitalWrite(TOUCH_PIN_RST, HIGH);
      delay(50);
    #endif

    #ifdef TOUCH_PIN_INT
      pinMode(TOUCH_PIN_INT, INPUT);
    #endif

    Wire.begin(TOUCH_PIN_SDA, TOUCH_PIN_SCL);
    Wire.setClock(400000); // 400kHz I2C

    // Scan for CST816S (0x15) or FT6236 (0x38)
    Wire.beginTransmission(0x15);
    if (Wire.endTransmission() == 0) {
      touchAddress = 0x15;
      available = true;
      Serial.println("[Touch] CST816S Round Capacitive Touch Controller detected at 0x15!");
      return;
    }

    Wire.beginTransmission(0x38);
    if (Wire.endTransmission() == 0) {
      touchAddress = 0x38;
      available = true;
      Serial.println("[Touch] FT6236 Rectangular Capacitive Touch Controller detected at 0x38!");
      return;
    }

    Serial.println("[Touch] No I2C touch controller detected. Operating in non-touch display mode.");
  #endif
}

bool TouchDriver::isAvailable() {
  return available;
}

bool TouchDriver::readCST816S(uint8_t& gesture, uint16_t& x, uint16_t& y) {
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

  // CST816S Gesture Mapping:
  // 0x01: Slide Down -> GESTURE_SWIPE_DOWN (Pan Back)
  // 0x02: Slide Up   -> GESTURE_SWIPE_UP (Look Ahead Forward)
  // 0x05: Single Click -> GESTURE_SINGLE_TAP (Toggle TBT card)
  // 0x0B: Double Click -> GESTURE_DOUBLE_TAP (Instant Re-center)
  // Slide Left (0x03) & Right (0x04) are ignored for motorcycle safety
  switch (rawGesture) {
    case 0x01: gesture = GESTURE_SWIPE_DOWN; break;
    case 0x02: gesture = GESTURE_SWIPE_UP; break;
    case 0x05: gesture = GESTURE_SINGLE_TAP; break;
    case 0x0B: gesture = GESTURE_DOUBLE_TAP; break;
    case 0x0C: gesture = GESTURE_LONG_PRESS; break;
    default:
      if (points > 0 && rawGesture == 0x00) {
        gesture = GESTURE_SINGLE_TAP;
      } else {
        gesture = GESTURE_NONE;
      }
      break;
  }

  return (gesture != GESTURE_NONE);
}

bool TouchDriver::readFT6236(uint8_t& gesture, uint16_t& x, uint16_t& y) {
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
    case 0x10: gesture = GESTURE_SWIPE_UP; break;
    case 0x20: gesture = GESTURE_SWIPE_DOWN; break;
    case 0x00:
    default:
      gesture = GESTURE_SINGLE_TAP;
      break;
  }

  return (gesture != GESTURE_NONE);
}

bool TouchDriver::poll(uint8_t& gesture, uint16_t& x, uint16_t& y) {
  if (!available) return false;

  uint32_t now = millis();
  if (now - lastGestureTick < 180) { // 180ms debounce
    return false;
  }

  bool touched = false;
  if (touchAddress == 0x15) {
    touched = readCST816S(gesture, x, y);
  } else if (touchAddress == 0x38) {
    touched = readFT6236(gesture, x, y);
  }

  if (touched && gesture != GESTURE_NONE) {
    lastGestureTick = now;
    lastTouchTick = now;
    handleGesture(gesture, x, y);
    return true;
  }

  return false;
}

void TouchDriver::handleGesture(uint8_t gesture, uint16_t x, uint16_t y) {
  Serial.printf("[Touch] Gesture: 0x%02X at (%d, %d)\n", gesture, x, y);

  if (gesture == GESTURE_SINGLE_TAP) {
    // Toggle TBT Card display
    PacketParser::tbt.valid = !PacketParser::tbt.valid;
  } else if (gesture == GESTURE_DOUBLE_TAP) {
    // Instant Re-center to live GPS
    lookAheadOffsetMeters = 0;
    Serial.println("[Touch] Re-centered to live GPS!");
  } else if (gesture == GESTURE_SWIPE_UP) {
    // Look Ahead forward (+150m up to 1500m)
    lookAheadOffsetMeters += 150;
    if (lookAheadOffsetMeters > 1500) lookAheadOffsetMeters = 1500;
    Serial.printf("[Touch] Look Ahead forward: +%dm\n", lookAheadOffsetMeters);
  } else if (gesture == GESTURE_SWIPE_DOWN) {
    // Pan Back (-150m)
    lookAheadOffsetMeters -= 150;
    if (lookAheadOffsetMeters < 0) lookAheadOffsetMeters = 0;
    Serial.printf("[Touch] Look Ahead back: +%dm\n", lookAheadOffsetMeters);
  }

  // Publish 2-Way BLE Touch Notification to Phone / Web App
  BleGattServer::notifyTouchEvent(gesture, x, y);
}

void TouchDriver::updateLookAheadTimeout() {
  if (lookAheadOffsetMeters > 0) {
    // 5-second auto-timeout back to live GPS tracking
    if (millis() - lastTouchTick > 5000) {
      lookAheadOffsetMeters = 0;
      Serial.println("[Touch] Auto Re-Centered to live GPS after 5s inactivity.");
    }
  }
}
