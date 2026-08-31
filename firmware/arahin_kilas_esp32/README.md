# Arahin Kilas — ESP32 Motorcycle HUD Display Firmware

Production-grade C++ firmware for the **Arahin Kilas** motorcycle HUD display.

---

## ⚡ Hardware Pinout (1.28" Round GC9A01 LCD — Default VSPI)

| GC9A01 Pin | ESP32 Pin (Standard) | ESP32-S3 Pin | Function |
| :--- | :--- | :--- | :--- |
| **VCC** | `3.3V` or `5V` | `3.3V` or `5V` | Power Supply |
| **GND** | `GND` | `GND` | Ground |
| **SCL / SCK** | `GPIO 18` | `GPIO 12` | SPI Clock |
| **SDA / MOSI** | `GPIO 23` | `GPIO 11` | SPI MOSI Data |
| **DC** | `GPIO 2` | `GPIO 4` | Data / Command Selection |
| **CS** | `GPIO 5` | `GPIO 10` | Chip Select |
| **RST / RES** | `GPIO 4` | `GPIO 5` | Hardware Reset |
| **BLK / LED** | `GPIO 21` (LEDC PWM) | `GPIO 6` | Backlight Brightness Dimming |

---

## 🚀 1-Click Browser Web Flashing (No IDE Required!)

1. Open the Arahin Web App in **Google Chrome** or **Microsoft Edge**.
2. Go to **Settings $\to$ Tab 3 (BLE & Hardware)** and click **"⚡ Open Web Flasher"** (or visit `/flash`).
3. Connect your ESP32 via USB and click **"Connect & Flash Board"**.
4. Select your board's COM port from the browser prompt. Flashing completes in ~15 seconds!

---

## 🛠️ Building with PlatformIO or Arduino IDE

### Option A: PlatformIO (Recommended)
```bash
cd firmware/arahin_kilas_esp32
# Build and upload for standard ESP32 with GC9A01 Round LCD
pio run -e esp32_gc9a01_round --target upload

# Or build for ESP32-S3
pio run -e esp32s3_gc9a01_round --target upload
```

### Option B: Arduino IDE
1. Install **ESP32 Board Package** in Arduino Board Manager (`https://raw.githubusercontent.com/espressif/arduino-esp32/gh-pages/package_esp32_index.json`).
2. Install Libraries via Library Manager:
   - `NimBLE-Arduino` by h2zero (v1.4.2+)
   - `TFT_eSPI` by Bodmer (v2.5.43+)
3. Open `arahin_kilas_esp32.ino`, select your ESP32 board, and click **Upload**.

---

## 📡 Bluetooth GATT Specification

- **Advertised Name**: `Arahin Kilas`
- **Primary Service UUID**: `19b10000-e8f2-537e-4f6c-d104768a1214`
- **Characteristics**:
  - `19b10001-...`: Combined Unified Frame (Vectors + Intersections + TBT)
  - `19b10002-...`: Road Vector Polyline Stream (4-bit nibble delta compressed)
  - `19b10003-...`: Crossroads & Intersecting Side Streets (4 bytes/segment)
  - `19b10004-...`: Turn-by-Turn Maneuvers & Clean Street Names
  - `19b10005-...`: Hardware Control & Descriptor (Brightness, Themes, Geometry Opcode `0x04`)
