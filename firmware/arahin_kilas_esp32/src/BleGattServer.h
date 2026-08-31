#pragma once

#include <Arduino.h>
#include <NimBLEDevice.h>
#include "Config.h"
#include "PacketParser.h"

class BleGattServer {
public:
  static void init();
  static bool isConnected();

private:
  static bool deviceConnected;
  static NimBLEServer* pServer;
  static NimBLECharacteristic* pControlChar;

  friend class ServerCallbacks;
  friend class CharacteristicCallbacks;
};
