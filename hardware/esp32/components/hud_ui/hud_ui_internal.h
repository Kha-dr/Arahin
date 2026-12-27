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

/* Multi-Board Responsive Fonts */
#if defined(LV_FONT_MONTSERRAT_48) && LV_FONT_MONTSERRAT_48 && defined(LV_FONT_MONTSERRAT_28) && LV_FONT_MONTSERRAT_28
#define HUD_FONT_SPEED ((HUD_MIN_DIM >= 360) ? &lv_font_montserrat_48 : &lv_font_montserrat_28)
#elif defined(LV_FONT_MONTSERRAT_28) && LV_FONT_MONTSERRAT_28
#define HUD_FONT_SPEED (&lv_font_montserrat_28)
#elif defined(LV_FONT_MONTSERRAT_20) && LV_FONT_MONTSERRAT_20
#define HUD_FONT_SPEED (&lv_font_montserrat_20)
#else
#define HUD_FONT_SPEED LV_FONT_DEFAULT
#endif

#if defined(LV_FONT_MONTSERRAT_20) && LV_FONT_MONTSERRAT_20
#define HUD_FONT_DIST (&lv_font_montserrat_20)
#elif defined(LV_FONT_MONTSERRAT_16) && LV_FONT_MONTSERRAT_16
#define HUD_FONT_DIST (&lv_font_montserrat_16)
#else
#define HUD_FONT_DIST LV_FONT_DEFAULT
#endif

#if defined(LV_FONT_MONTSERRAT_16) && LV_FONT_MONTSERRAT_16
#define HUD_FONT_ROAD ((HUD_MIN_DIM >= 360) ? &lv_font_montserrat_16 : LV_FONT_DEFAULT)
#else
#define HUD_FONT_ROAD LV_FONT_DEFAULT
#endif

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
} hud_theme_palette_t;

/* Screen 2: Telemetry Dashboard (Bike Computer) */
lv_obj_t *hud_screen_dash_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_dash_update_telemetry(const arahin_telemetry_sync_t *tel);
void hud_screen_dash_set_ble_connected(bool connected);
void hud_screen_dash_apply_theme(const hud_theme_palette_t *theme);

/* Screen 3: Capability-Driven Options Menu */
lv_obj_t *hud_screen_options_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_options_sync_values(bool tbt_on, uint8_t brightness_pct, const char *theme_name, uint8_t rot_idx, bool ble_connected);
void hud_screen_options_apply_theme(const hud_theme_palette_t *theme);
void hud_screen_options_move(int delta);
hud_option_action_t hud_screen_options_activate(void);
hud_option_action_t hud_screen_options_tap(int32_t x, int32_t y);

/* Screen 4: Standby Pairing Screen (Disconnected) */
lv_obj_t *hud_screen_standby_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_standby_apply_theme(const hud_theme_palette_t *theme);

/* Screen 5: Wireless BLE OTA Progress Screen */
lv_obj_t *hud_screen_ota_create(lv_obj_t *parent, const hud_theme_palette_t *theme);
void hud_screen_ota_update(uint8_t percent, uint32_t received_kb,
                           uint32_t total_kb, const char *status_text);

#ifdef __cplusplus
}
#endif
