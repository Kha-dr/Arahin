# Supported Boards and Board Profiles

Arahin's ESP-IDF firmware supports multiple ESP32-S3 wearable targets through isolated board profiles. All profiles follow the compile-time zero-fallback rules in [RULES.md](./RULES.md).

---

## 1. Supported Boards

| Board ID                  | Board                                 | SoC      | Flash | Display                                          | Touch                   | Power / PMU                  | Output Binary                        | Status              |
| :------------------------ | :------------------------------------ | :------- | :---- | :----------------------------------------------- | :---------------------- | :--------------------------- | :----------------------------------- | :------------------ |
| `waveshare_s3_amoled_175` | Waveshare ESP32-S3-Touch-AMOLED-1.75  | ESP32-S3 | 16 MB | 466x466 circle, CO5300 QSPI, panel DCS 0x51      | CST9217 I2C (`0x5A`)    | AXP2101 I2C (`0x34`), BOOT=0 | `arahin_waveshare_s3_amoled_175.bin` | Supported (default) |
| `gc9a01_round`            | ESP32-S3 GC9A01 Round                 | ESP32-S3 | 8 MB  | 240x240 circle, GC9A01 SPI, PWM backlight        | None (`BOARD_HAS_TOUCH=0`) | BOOT=0                    | `arahin_gc9a01_round.bin`            | Supported           |

Flash sizes and output filenames are resolved from [boards/boards.json](./boards/boards.json) by [package_firmware.py](./package_firmware.py) to produce merged `0x0` factory images.

---

## 2. Four-Part Board Profile Architecture

Every board target is defined across four parts:

1. **Board Definition (`boards/<board_id>/board_def.h`)**
   Defines all Category A mandatory macros (identity, display geometry, bus, controller, brightness mode, `BOARD_BTN_BOOT_PIN`, `BOARD_LIGHT_SLEEP_KEEP_PINS`), bus-specific display pins, and Category B feature flags (`BOARD_HAS_*`).

2. **Board Hooks (`boards/<board_id>/board.c`)**
   Implements `board_light_sleep_pins_init()` (mandatory) and overrides any weak `board_power_*` hook from [`power_mgr.c`](./components/power_mgr/power_mgr.c) (such as AXP2101 rail initialization in `board_power_early_init()` or PWM backlight shutdown in `board_power_pre_sleep()`). Linked with `-u` symbols in [`components/board_config/CMakeLists.txt`](./components/board_config/CMakeLists.txt).

3. **Configuration Contract ([`components/board_config/include/board_config.h`](./components/board_config/include/board_config.h))**
   - Enforces compile-time `#error` for every missing Category A macro, bus-specific pin, or enabled Category B peripheral pin.
   - Resolves disabled Category B peripherals (`BOARD_HAS_* == 0`) to explicit `-1` sentinels (`0` for non-pin flags/addresses).
   - Provides portable constants: `BOARD_SHAPE_*`, `BOARD_BUS_*`, `BOARD_DISP_CTRL_*`, `BOARD_BRIGHTNESS_*`, `BOARD_TOUCH_CTRL_*`.

4. **Catalog ([`boards/boards.json`](./boards/boards.json))**
   Machine-readable metadata (SoC, flash size, `hardware_type_id`, display geometry, controller, touch, PMU, config header, `output_bin`) consumed by `package_firmware.py` and `--sync-web`.

---

## 3. Building and Packaging

```bash
# Build default board (waveshare_s3_amoled_175) and merge 0x0 factory image
python3 package_firmware.py build --build

# Build specific board and sync boards.json + merged .bin to ../../static/firmware/
python3 package_firmware.py build --board gc9a01_round --build --clean --sync-web

# Docker Compose (espressif/idf:v5.4)
BOARD=waveshare_s3_amoled_175 docker compose run --rm firmware
```
