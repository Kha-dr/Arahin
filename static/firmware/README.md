# Precompiled Kilas Arahin Firmware Binaries

This directory hosts the default precompiled binary image for 1-click browser flashing via the Web Serial Flasher at `/flash`.

### Default Binary:
- `kilas_arahin_firmware.bin` — Standard ESP32 Kilas HUD (GC9A01 240×240 SPI Display with BLE GATT Server)

### How to Compile & Update:
Run the build script from the root directory:
```bash
npm run build:firmware
```

*(To flash custom boards or displays, use the **Upload Custom .bin** button in the Web Flasher).*
