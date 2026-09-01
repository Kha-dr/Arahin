#include "BleGattServer.h"

bool BleGattServer::deviceConnected = false;
NimBLEServer* BleGattServer::pServer = nullptr;
NimBLECharacteristic* BleGattServer::pControlChar = nullptr;

class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* pServer) {
    BleGattServer::deviceConnected = true;
    Serial.println("[BLE] Client Connected!");

    // Publish Hardware & Firmware Descriptor on connection (Opcode 0xAA)
    // [0xAA, DisplayTarget, Width_H, Width_L, Height_H, Height_L, ProtocolVer, FwMajor, FwMinor, FwPatch]
    if (BleGattServer::pControlChar) {
      uint8_t desc[10];
      desc[0] = 0xAA;
      desc[1] = ACTIVE_DISPLAY_TARGET;
      desc[2] = (SCREEN_DEFAULT_WIDTH >> 8) & 0xFF;
      desc[3] = SCREEN_DEFAULT_WIDTH & 0xFF;
      desc[4] = (SCREEN_DEFAULT_HEIGHT >> 8) & 0xFF;
      desc[5] = SCREEN_DEFAULT_HEIGHT & 0xFF;
      desc[6] = KILAS_PROTOCOL_VERSION;
      desc[7] = KILAS_FW_VERSION_MAJOR;
      desc[8] = KILAS_FW_VERSION_MINOR;
      desc[9] = KILAS_FW_VERSION_PATCH;
      BleGattServer::pControlChar->setValue(desc, sizeof(desc));
      BleGattServer::pControlChar->notify();
    }
  }

  void onDisconnect(NimBLEServer* pServer) {
    BleGattServer::deviceConnected = false;
    Serial.println("[BLE] Client Disconnected. Restarting Advertising...");
    NimBLEDevice::startAdvertising();
  }
};

class CharacteristicCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* pCharacteristic) {
    std::string value = pCharacteristic->getValue();
    if (value.length() == 0) return;

    const uint8_t* bytes = (const uint8_t*)value.data();
    size_t len = value.length();
    std::string uuid = pCharacteristic->getUUID().toString();

    if (uuid == COMBINED_CHAR_UUID) {
      PacketParser::parseCombinedFrame(bytes, len);
    } else if (uuid == VECTOR_CHAR_UUID) {
      PacketParser::parseVectorPacket(bytes, len);
    } else if (uuid == INTERSECTION_CHAR_UUID) {
      PacketParser::parseIntersectionsPacket(bytes, len);
    } else if (uuid == TBT_CHAR_UUID) {
      PacketParser::parseTbtPacket(bytes, len);
    } else if (uuid == CONTROL_CHAR_UUID) {
      PacketParser::parseControlPacket(bytes, len);
    }
  }
};

static ServerCallbacks srvCallbacks;
static CharacteristicCallbacks chrCallbacks;

void BleGattServer::init() {
  Serial.println("[BLE] Initializing NimBLE GATT Server...");
  NimBLEDevice::init(BLE_DEVICE_NAME);
  NimBLEDevice::setPower(ESP_PWR_LVL_P9); // Maximum transmit power (+9dBm)

  pServer = NimBLEDevice::createServer();
  pServer->setCallbacks(&srvCallbacks);

  NimBLEService* pService = pServer->createService(SERVICE_UUID);

  // 1. Combined Characteristic
  NimBLECharacteristic* pComb = pService->createCharacteristic(
    COMBINED_CHAR_UUID,
    NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::WRITE
  );
  pComb->setCallbacks(&chrCallbacks);

  // 2. Vector Characteristic
  NimBLECharacteristic* pVec = pService->createCharacteristic(
    VECTOR_CHAR_UUID,
    NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::WRITE
  );
  pVec->setCallbacks(&chrCallbacks);

  // 3. Intersection Characteristic
  NimBLECharacteristic* pInt = pService->createCharacteristic(
    INTERSECTION_CHAR_UUID,
    NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::WRITE
  );
  pInt->setCallbacks(&chrCallbacks);

  // 4. TBT Characteristic
  NimBLECharacteristic* pTbt = pService->createCharacteristic(
    TBT_CHAR_UUID,
    NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::WRITE
  );
  pTbt->setCallbacks(&chrCallbacks);

  // 5. Control & Hardware Descriptor Characteristic
  pControlChar = pService->createCharacteristic(
    CONTROL_CHAR_UUID,
    NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR | NIMBLE_PROPERTY::NOTIFY
  );
  pControlChar->setCallbacks(&chrCallbacks);

  // Initial descriptor value
  uint8_t desc[6] = {
    0xAA,
    ACTIVE_DISPLAY_TARGET,
    (uint8_t)((SCREEN_DEFAULT_WIDTH >> 8) & 0xFF),
    (uint8_t)(SCREEN_DEFAULT_WIDTH & 0xFF),
    (uint8_t)((SCREEN_DEFAULT_HEIGHT >> 8) & 0xFF),
    (uint8_t)(SCREEN_DEFAULT_HEIGHT & 0xFF)
  };
  pControlChar->setValue(desc, sizeof(desc));

  pService->start();

  // Advertising Setup
  NimBLEAdvertising* pAdvertising = NimBLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->setName(BLE_DEVICE_NAME);
  pAdvertising->setScanResponse(true);
  pAdvertising->setMinPreferred(0x06); // 7.5ms interval
  pAdvertising->setMaxPreferred(0x12); // 22.5ms interval
  NimBLEDevice::startAdvertising();

bool BleGattServer::isConnected() {
  return deviceConnected;
}

void BleGattServer::notifyTouchEvent(uint8_t gesture, uint16_t x, uint16_t y) {
  if (!deviceConnected || !pControlChar) return;

  uint8_t packet[6];
  packet[0] = 0xBB;
  packet[1] = gesture;
  packet[2] = (x >> 8) & 0xFF;
  packet[3] = x & 0xFF;
  packet[4] = (y >> 8) & 0xFF;
  packet[5] = y & 0xFF;

  pControlChar->setValue(packet, sizeof(packet));
  pControlChar->notify();
}
