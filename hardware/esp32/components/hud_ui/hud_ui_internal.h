#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "ble_arahin.h"
#include "board_config.h"
#include "hud_ui.h"
#include "lvgl.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Resolution-Independent Layout Geometry */
#define HUD_W       ((int32_t)(BOARD_DISPLAY_WIDTH))
#define HUD_H       ((int32_t)(BOARD_DISPLAY_HEIGHT))
#define HUD_MIN_DIM ((HUD_W < HUD_H) ? HUD_W : HUD_H)
#define HUD_CX      (HUD_W / 2)
#define HUD_CY      (HUD_H / 2)
#define HUD_SCALE(px240) ((((int32_t)(px240) * HUD_MIN_DIM) + 120) / 240)

#define HUD_BEZEL_PAD       ((HUD_SCALE(3) < 2) ? 2 : HUD_SCALE(3))
#define HUD_BEZEL_RADIUS    ((HUD_MIN_DIM / 2) - HUD_BEZEL_PAD)
#define HUD_BEZEL_STROKE_W  ((HUD_MIN_DIM >= 360) ? 3 : 2)

/* Multi-Board Responsive Fonts (Barlow Condensed Bold) */
LV_FONT_DECLARE(hud_font_barlow_64);
LV_FONT_DECLARE(hud_font_barlow_36);
LV_FONT_DECLARE(hud_font_barlow_24);
LV_FONT_DECLARE(hud_font_barlow_18);

#define HUD_FONT_SPEED ((HUD_MIN_DIM >= 360) ? &hud_font_barlow_64 : &hud_font_barlow_36)
#define HUD_FONT_DIST  ((HUD_MIN_DIM >= 360) ? &hud_font_barlow_24 : &hud_font_barlow_18)
#define HUD_FONT_ROAD  ((HUD_MIN_DIM >= 360) ? &hud_font_barlow_24 : &hud_font_barlow_18)

/* Shared Pure-Black AMOLED Colors */
#define HUD_COLOR_BG           0x000000U
#define HUD_COLOR_BEZEL        0x475569U
#define HUD_COLOR_RANGE_RING   0x1E293BU
#define HUD_COLOR_GHOST_ROAD   0x94A3B8U
#define HUD_COLOR_TURN_NOW     0x00E676U
#define HUD_COLOR_AMBER        0xFFB703U
#define HUD_COLOR_LANE_DIM     0x475569U
#define HUD_COLOR_PILL_BG      0x0F172AU
#define HUD_COLOR_PILL_DIM_TXT 0x94A3B8U
#define HUD_COLOR_WHITE        0xFFFFFFU
#define HUD_COLOR_BLACK        0x000000U

typedef struct {
    const char *short_name;
    uint32_t route_hex;
    uint32_t accent_hex;
    uint32_t compass_hex;
    uint32_t vehicle_hex;
    uint32_t look_ahead_hex;
} hud_theme_palette_t;

/* Screen 2: Telemetry Dashboard (Bike Computer) */
lv_obj_t *hud_screen_dash_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_dash_update_telemetry(const arahin_telemetry_sync_t *tel);
void hud_screen_dash_set_ble_connected(bool connected);
void hud_screen_dash_apply_theme(const hud_theme_palette_t *theme);
void hud_screen_dash_set_dimmed(bool dimmed);

/* Screen 3: Capability-Driven Options Menu */
lv_obj_t *hud_screen_options_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_options_sync_values(bool tbt_on, uint8_t brightness_pct, const char *theme_name, uint8_t rot_idx, bool ble_connected);
void hud_screen_options_flush_if_dirty(void);
void hud_screen_options_apply_theme(const hud_theme_palette_t *theme);
void hud_screen_options_move(int delta);
hud_option_action_t hud_screen_options_activate(void);
hud_option_action_t hud_screen_options_tap(int32_t x, int32_t y);
void hud_screen_options_set_dimmed(bool dimmed);

/* Screen 4: Standby Pairing Screen (Disconnected) */
lv_obj_t *hud_screen_standby_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_standby_apply_theme(const hud_theme_palette_t *theme);
void hud_screen_standby_set_qr_visible(bool show_qr);
void hud_screen_standby_toggle_qr(void);
void hud_screen_standby_set_dimmed(bool dimmed);
void hud_screen_standby_play_boot_anim(void);

/* Screen 5: Wireless BLE OTA Progress Screen */
lv_obj_t *hud_screen_ota_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_ota_update(uint8_t percent, uint32_t received_kb,
                           uint32_t total_kb, const char *status_text);

#ifdef __cplusplus
}
#endif
