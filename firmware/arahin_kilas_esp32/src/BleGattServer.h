#pragma once

#include <Arduino.h>
#include <NimBLEDevice.h>
#include "Config.h"
#include "PacketParser.h"

class BleGattServer {
public:
  static void init();
  static bool isConnected();
  static void notifyTouchEvent(uint8_t gesture, uint16_t x, uint16_t y);

private:
  static bool deviceConnected;
  static NimBLEServer* pServer;
  static NimBLECharacteristic* pControlChar;

  friend class ServerCallbacks;
  friend class CharacteristicCallbacks;
};
