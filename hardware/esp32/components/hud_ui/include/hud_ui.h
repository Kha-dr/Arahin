#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "ble_arahin.h"
#include "esp_err.h"
#include "lvgl.h"
#include "sdkconfig.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    HUD_SCREEN_NAV     = 0,
    HUD_SCREEN_DASH    = 1,
    HUD_SCREEN_OPTIONS = 2,
    HUD_SCREEN_STANDBY = 3,
    HUD_SCREEN_OTA     = 4,
} hud_screen_t;

typedef enum {
    HUD_OPT_NONE = 0,
    HUD_OPT_TOGGLE_TBT,
    HUD_OPT_STEP_BRIGHTNESS,
    HUD_OPT_CYCLE_THEME,
    HUD_OPT_STEP_ROTATION,
    HUD_OPT_DISCONNECT_BLE,
    HUD_OPT_ABOUT,
} hud_option_action_t;

/**
 * @brief Initialize the resolution-independent LVGL HUD UI on the target display.
 */
esp_err_t hud_ui_init(lv_display_t *disp);

/**
 * @brief Switch active carousel screen (NAV / DASH / OPTIONS) with zero heap allocation.
 */
void hud_ui_set_screen(hud_screen_t screen);

/**
 * @brief Return the currently visible carousel screen.
 */
hud_screen_t hud_ui_get_screen(void);

/**
 * @brief Advance (+1) or reverse (-1) the 3-screen carousel (NAV <-> DASH <-> OPTIONS).
 */
void hud_ui_next_screen(int delta);

/**
 * @brief Update BLE connection status pill while preserving the live HUD canvas.
 */
void hud_ui_set_ble_connected(bool connected);

/**
 * @brief Update route polyline, intersection branches, and TBT dock from nav state.
 */
void hud_ui_update_nav(const arahin_nav_state_t *nav);

/**
 * @brief Toggle between the Kilas Arahin logo and QR code on the Standby screen.
 */
void hud_ui_standby_toggle_qr(void);

/**
 * @brief Update live telemetry dashboard values (0xFF 0x05).
 */
void hud_ui_update_telemetry(const arahin_telemetry_sync_t *tel);

/**
 * @brief Switch between Route Vector mode and Off-Road Compass mode with destination vector.
 */
void hud_ui_set_nav_mode(uint8_t nav_mode, uint16_t dest_bearing_deg, uint16_t dest_dist_m, const char *dest_name);

/**
 * @brief Return true when HUD is currently in Off-Road Compass mode.
 */
bool hud_ui_is_compass_mode(void);

/**
 * @brief Toggle visibility of the Turn-by-Turn guidance dock overlay.
 */
void hud_ui_toggle_tbt_card(void);

/**
 * @brief Cycle through the 5 optical HUD color themes.
 */
void hud_ui_cycle_theme(void);

/**
 * @brief Apply a specific optical HUD color theme (ARAHIN_THEME_WHITE .. MONOCHROME).
 */
void hud_ui_set_theme(uint8_t theme_id);

/**
 * @brief Set vector route polyline stroke width in base 240px-space pixels.
 */
void hud_ui_set_road_width(uint8_t width_px);

/**
 * @brief Update HUD view alignment, arrow size, overlays, ghost style (0=solid,1=outline,2=dashed), 3D mode, compass heading, and perspective tilt angle (0..65 deg).
 */
void hud_ui_set_view(uint8_t rider_y_240, uint8_t arrow_size_px, bool show_tbt, bool show_ghost, uint8_t ghost_style, bool is_3d, uint16_t heading_deg, uint8_t tilt_deg);

/**
 * @brief Enter or exit modal Look-Ahead mode (amber outer bezel ring + hollow target reticle).
 */
void hud_ui_set_look_ahead_mode(bool active);

/**
 * @brief Return whether Look-Ahead mode is currently active.
 */
bool hud_ui_is_look_ahead_active(void);

/**
 * @brief Step or clear the Look-Ahead preview pill (+1/-1 steps, 0 to recenter/clear).
 */
void hud_ui_set_look_ahead(int step_delta);

/**
 * @brief Sync Options screen brightness and rotation display labels.
 */
void hud_ui_sync_hw_values(uint8_t brightness_pct, uint8_t rot_idx);

/**
 * @brief Move highlight cursor on Options screen (+1 down, -1 up).
 */
void hud_ui_options_move(int delta);

/**
 * @brief Activate currently highlighted row on Options screen.
 */
hud_option_action_t hud_ui_options_activate(void);

/**
 * @brief Direct touchscreen tap hit-test on Options screen.
 */
hud_option_action_t hud_ui_options_tap(int32_t x, int32_t y);

/**
 * @brief Briefly display a status toast in the top-center pill for user input feedback.
 */
void hud_ui_show_toast(const char *msg);

/**
 * @brief Return the active HUD color theme short display name.
 */
const char *hud_ui_get_theme_name(void);

/**
 * @brief Return whether the Turn-by-Turn dock is currently enabled by the user.
 */
bool hud_ui_is_tbt_visible(void);

/**
 * @brief Update the wireless BLE OTA progress screen (percent, KB transferred, status text).
 */
void hud_ui_update_ota_progress(uint8_t percent, uint32_t received_kb,
                                uint32_t total_kb, const char *status_text);

/**
 * @brief Toggle AOD-style progressive dim opacity hierarchy across HUD screens.
 */
void hud_ui_set_dimmed(bool dimmed);

/**
 * @brief Play smooth wake entrance animation for the active HUD or Standby screen.
 */
void hud_ui_play_wake_anim(void);

#ifdef CONFIG_ARAHIN_DEV_METRICS
/**
 * @brief Return and reset accumulated BLE frame count, LVGL draw callback count, and avg draw callback us.
 */
void hud_ui_take_perf_metrics(uint32_t *out_ble_frames, uint32_t *out_draw_frames, uint32_t *out_draw_cb_us_avg);
#endif

#ifdef __cplusplus
}
#endif
