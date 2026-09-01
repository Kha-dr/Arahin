# Precompiled Kilas Arahin Firmware Binaries

This directory hosts precompiled binary (`.bin`) images for 1-click browser flashing via the Web Serial Flasher at `/flash`.

### Available Binary Presets:
1. `kilas_arahin_gc9a01_round.bin` — 1.28" Circular GC9A01 SPI Display (240×240)
2. `kilas_arahin_gc9a01_touch.bin` — 1.28" Circular GC9A01 + CST816S Capacitive Touch (240×240)
3. `kilas_arahin_ssd1306_oled.bin` — 0.96"/1.3" Monochrome SSD1306/SH1106 I2C OLED (128×64)
4. `kilas_arahin_st7789_rect.bin` — 1.3"/1.54" Rectangular ST7789 SPI IPS Display (240×240)

### How to Compile & Update These Binaries:
Run the automated build command from the root directory:
```bash
npm run build:firmware
```

Or manually using PlatformIO in `firmware/Kilas_Arahin/esp32/`:
```bash
cd firmware/Kilas_Arahin/esp32
pio run -e esp32_gc9a01_round
pio run -e esp32_gc9a01_touch
pio run -e esp32_ssd1306_oled
pio run -e esp32_st7789_rect
```
