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
    HUD_OPT_TOGGLE_ENGINE,
    HUD_OPT_STEP_ZOOM,
    HUD_OPT_STEP_BRIGHTNESS,
    HUD_OPT_CYCLE_THEME,
    HUD_OPT_STEP_ROTATION,
    HUD_OPT_DISCONNECT_BLE,
    HUD_OPT_ABOUT,
    HUD_OPT_TOGGLE_REROUTE,
} hud_option_action_t;

#define HUD_EDGE_COLOR_THEME 0U
#define HUD_EDGE_COLOR_GREEN 1U
#define HUD_EDGE_COLOR_AMBER 2U
#define HUD_EDGE_COLOR_RED   3U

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
 * @brief Update intersection branches and TBT dock from nav state.
 */
void hud_ui_update_nav(const arahin_nav_state_t *nav);

/**
 * @brief Re-project the locally stored route (called after a new AKR route arrives).
 */
void hud_ui_on_route_updated(void);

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
 * @brief Return true when an active route polyline (>= 2 points) is loaded.
 */
bool hud_ui_has_route(void);

/**
 * @brief Toggle visibility of the Turn-by-Turn guidance dock overlay.
 */
void hud_ui_toggle_tbt_card(void);

/**
 * @brief Update flat map basemap pose (lat/lng, heading, scale, flags) from 0xFF 0x08.
 */
void hud_ui_update_map_pose(const arahin_map_pose_t *pose);

/**
 * @brief Toggle local map engine between Minimal Route Engine and Flat Map 2D.
 */
void hud_ui_toggle_map_engine(void);

/**
 * @brief Return true when Flat Map 2D basemap rendering is enabled.
 */
bool hud_ui_is_flat_map_enabled(void);

/**
 * @brief Cycle through the 5 optical HUD color themes.
 */
void hud_ui_cycle_theme(void);

/**
 * @brief Apply a specific optical HUD color theme (ARAHIN_THEME_WHITE .. GTA6_PINK).
 */
void hud_ui_set_theme(uint8_t theme_id);

/**
 * @brief Set vector route polyline stroke width in base 240px-space pixels.
 */
void hud_ui_set_road_width(uint8_t width_px);

/**
 * @brief Update HUD view alignment, arrow size, overlays, 3D mode, compass heading, and perspective tilt angle (0..65 deg).
 */
void hud_ui_set_view(uint8_t rider_y_240, uint8_t arrow_size_px, bool show_tbt, bool show_ghost, bool is_3d, uint16_t heading_deg, uint8_t tilt_deg, uint8_t tbt_height_pct);

/**
 * @brief Fast-path live heading update driven by the onboard IMU (40-50 Hz).
 */
void hud_ui_update_imu_heading(uint16_t heading_deg);

/**
 * @brief Return true when Explore mode (Look-Ahead or Flat Map pan/zoom) can be entered.
 */
bool hud_ui_can_explore(void);

/**
 * @brief Enter or exit modal Explore mode (amber outer bezel ring + hollow target reticle).
 */
void hud_ui_set_look_ahead_mode(bool active);

/**
 * @brief Return whether Explore mode is currently active.
 */
bool hud_ui_is_look_ahead_active(void);

/**
 * @brief Scrub on-board Explore preview along the stored route (+1 forward, -1 back).
 */
void hud_ui_scrub_look_ahead(int dir, uint16_t drag_px);

/**
 * @brief Pan or scrub Explore mode using raw touch drag deltas.
 */
void hud_ui_explore_pan(int16_t dx_px, int16_t dy_px);

/**
 * @brief Set map zoom from normalized slider position [0..1000].
 */
void hud_ui_explore_set_zoom_norm(uint16_t norm_0_1000, bool dragging);

/**
 * @brief Step through zoom presets {100, 150, 200, 300, 400} and return new scale_100.
 */
uint16_t hud_ui_step_zoom(void);

/**
 * @brief Return current target map scale in pixels per 100m.
 */
uint16_t hud_ui_get_scale_100(void);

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
 * @brief Return the active HUD color theme ID (1..6, matching ARAHIN_THEME_*).
 */
uint8_t hud_ui_get_theme_id(void);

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

/**
 * @brief Flash the unified edge ring once in the requested color id.
 */
void hud_ui_edge_flash(uint8_t color_id);

/**
 * @brief Set the unified edge ring progress fill (0..1000 permille) and color id.
 */
void hud_ui_edge_set_progress(uint16_t permille_0_1000, uint8_t color_id);

/**
 * @brief Update the recording indicator dot (0=idle, 1=wait_gps, 2=active).
 */
void hud_ui_set_recording(uint8_t rec_state);

/**
 * @brief Sync the AUTO / HOLD reroute label in Board Options.
 */
void hud_ui_set_auto_reroute(bool auto_mode);

/**
 * @brief Show or hide the off-route amber status pill.
 */
void hud_ui_set_off_route(bool active, bool is_before_start, uint32_t dist_m);

#ifdef CONFIG_ARAHIN_DEV_METRICS
/**
 * @brief Return and reset accumulated BLE frame count, LVGL draw callback count, and avg draw callback us.
 */
void hud_ui_take_perf_metrics(uint32_t *out_ble_frames, uint32_t *out_draw_frames, uint32_t *out_draw_cb_us_avg);
#endif

#ifdef __cplusplus
}
#endif
