# Arahin ESP32 Firmware Engineering Rules

All board profiles, hardware drivers, and power management modules in `hardware/esp32/` must adhere to these invariants.

---

## 1. Hardware Decoupling & Zero-Fallback Contract

- **Centralized Board Definitions**: All GPIO pins, display dimensions, shape/bus/controller constants, and `BOARD_HAS_*` feature flags live in `boards/<board_id>/board_def.h`. Board-specific C hooks live in `boards/<board_id>/board.c` and are force-linked via `-u` in `components/board_config/CMakeLists.txt`.
- **Compile-Time `#error` Enforcement**: [`board_config.h`](./components/board_config/include/board_config.h) never invents hardware defaults for missing properties. Every Category A mandatory macro (`BOARD_NAME`, `BOARD_ID`, `BOARD_HARDWARE_TYPE_ID`, `BOARD_DISPLAY_WIDTH`, `BOARD_DISPLAY_HEIGHT`, `BOARD_DISPLAY_SHAPE`, `BOARD_DISPLAY_ROTATION`, `BOARD_DISPLAY_CONTROLLER`, `BOARD_DISPLAY_BUS`, `BOARD_DISPLAY_BRIGHTNESS_MODE`, `BOARD_BTN_BOOT_PIN`, `BOARD_LIGHT_SLEEP_KEEP_PINS`) and every active Category B macro triggers a compile-time `#error` if undefined.
- **Explicit `-1` Sentinel for Absent Peripherals**: When a feature flag (`BOARD_HAS_TOUCH`, `BOARD_HAS_PMU`, `BOARD_HAS_PWR_BTN`, `BOARD_HAS_PWR_LATCH`, `BOARD_HAS_STATUS_LED`, `BOARD_HAS_BATTERY_ADC`, `BOARD_HAS_CHARGE_DETECT`) is `0`, `board_config.h` sets its GPIO macros to `-1` (never `0`, because GPIO 0 is a strapping/BOOT pin on ESP32-S3).
- **Zero Silicon Leakage**: Application and service components query `BOARD_DISPLAY_*`, `BOARD_HAS_*`, and `BOARD_DISP_*` / `BOARD_TOUCH_*` abstractions, never raw board names or hardcoded GPIO numbers.

---

## 2. Fault Transparency (Never Fail Silently)

- **Log and Propagate Errors**: Drivers and board hooks (`board_power_early_init()`, `power_mgr_init()`, `power_mgr_enter_light_sleep()`) check `esp_err_t` return values, log failures with `ESP_LOGW` or `ESP_LOGE` including `esp_err_to_name(ret)`, and propagate errors rather than swallowing them.
- **No Fabricated Telemetry**: If an ADC or PMU read fails or is absent, return `0` / `false` rather than inventing battery or charging state.

---

## 3. Sleep & Power Lifecycle Invariants

- **Light-Sleep Pin Isolation**: `BOARD_LIGHT_SLEEP_KEEP_PINS` enumerates every output and wake input whose state must be preserved during light sleep. `board_light_sleep_pins_init()` calls `gpio_sleep_sel_dis()` on each valid pin and logs the count.
- **Weak Power Hooks**: `power_mgr.c` provides weak defaults for `board_power_early_init()`, `board_power_init()`, `board_power_pre_sleep()`, and `board_power_post_wake()`. Boards override only the hooks they require.
- **Pre-Sleep / Post-Wake Ordering**: `power_mgr_enter_light_sleep()` invokes `board_power_pre_sleep()`, configures GPIO and optional timer wakeup sources, enters `esp_light_sleep_start()`, and invokes `board_power_post_wake()`. `power_mgr_enter_deep_sleep()` waits for button release, invokes `board_power_pre_sleep()`, configures EXT1 wakeup on RTC-capable button pins, holds latch/LED GPIOs, and enters `esp_deep_sleep_start()`.

---

## 4. LVGL Partial-Band Rendering, PSRAM & FPS Invariants

On 466×466 AMOLED (`BOARD_DISP_DRAW_BUF_LINES=24`), LVGL renders in horizontal bands — every `LV_EVENT_DRAW_MAIN` callback executes **~20× per frame**. Violating the rules below causes severe FPS drops and PSRAM bus thrashing:

- **Pre-Project & Pre-Bucket Once Per Pose/State Change (Never Inside Draw Bands)**:
  - Never read SD/Flash tiles, parse `.akt`/`.akr` payloads, run trig/3D projection, or perform unfiltered multi-pass scans over full PSRAM segment arrays inside `LV_EVENT_DRAW_MAIN`.
  - Compute screen coordinates, `min_y`/`max_y` bounds, and a 1-pass bucket index (e.g., `(elev, tier)` counting sort into `s_sorted_idx` + `s_bucket_start`/`s_bucket_end` inside `hud_flat_map_prepare_at()`) **once** when pose, zoom, tilt, or `map_store` generation changes.
- **O(slice) Draw Loops & Mandatory `clip_area` Culling**:
  - Inside `LV_EVENT_DRAW_MAIN`, early-exit in O(1) when a layer/elevation/tier bucket is empty, iterate **only** the pre-bucketed slice for that pass (never rescan unrelated elevations or tiers), and cull every segment against `layer->_clip_area.y1..y2` before calling `lv_draw_line()`.
- **Internal DMA SRAM Budget vs PSRAM & Stack Safety**:
  - ESP32-S3 has ~13 KB free internal DMA SRAM and 8 MB PSRAM. Allocate large caches (`s_map_segs`, `s_sorted_idx`, route point/distance/elevation arrays, BLE RX staging) in PSRAM under `CONFIG_SPIRAM` (`MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT`) with compact static fallbacks for non-PSRAM boards, and keep struct elements tight (`flat_map_seg_t <= 16 B`).
  - Never use LVGL layered full-screen alpha fades (`lv_obj_set_style_opa_layered` allocates a 434 KB offscreen buffer); use hardware brightness ramps (`display_hal_set_brightness`) or position animations instead.
  - Keep draw-callback stack usage minimal: tile scratch buffers (`s_draw_tile_buf`) and local projection arrays must be `static`, never stack-allocated.
- **Tight Invalidation & Input Coalescing**:
  - Use tight `lv_obj_invalidate_area()` dirty rects for localized overlays (route, bezel zoom slider, HUD cards) instead of full-screen invalidations, and guard map invalidations when in Compass mode.
  - Coalesce bursty touch pan/zoom events per queue drain cycle in `main.c` before invoking `hud_ui` redraws.
