#include "hud_ui_internal.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

/* -------------------------------------------------------------------------- */
/* Screen 2 Colors & Static State (Zero Heap Allocation After Init)           */
/* -------------------------------------------------------------------------- */

#define DASH_COLOR_DIM_SLATE  0x64748BU
#define DASH_COLOR_METRIC_TXT 0xCBD5E1U
#define DASH_COLOR_CLOCK_TXT  0x94A3B8U
#define DASH_COLOR_VOLT_CRIT  0xEF4444U

static lv_obj_t *s_root = NULL;
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static lv_obj_t *s_bezel_ring = NULL;
static lv_obj_t *s_ticks_overlay = NULL;
#endif
static lv_obj_t *s_clock_lbl = NULL;
static lv_obj_t *s_power_lbl = NULL;
static lv_obj_t *s_ble_dot = NULL;
static lv_obj_t *s_rec_box = NULL;
static lv_obj_t *s_rec_dot = NULL;
static lv_obj_t *s_hero_lbl = NULL;
static lv_obj_t *s_hero_sub_lbl = NULL;
static lv_obj_t *s_trip_lbl = NULL;
static lv_obj_t *s_time_lbl = NULL;
static lv_obj_t *s_hint_lbl = NULL;

static hud_theme_palette_t s_theme;
static bool s_ble_connected = false;
static bool s_has_telemetry = false;

static bool s_last_has_clock = false;
static uint8_t s_last_clock_hour = 0U;
static uint8_t s_last_clock_min = 0U;
static uint8_t s_last_phone_batt = 0xFFU;
static uint8_t s_last_hud_batt = 0xFFU;
static uint16_t s_last_accu_volts_x10 = 0U;
static uint32_t s_last_power_color_hex = 0U;
static bool s_last_moving = false;
static uint16_t s_last_speed_int = 0xFFFFU;
static uint32_t s_last_sub_color_hex = DASH_COLOR_DIM_SLATE;
static uint32_t s_last_trip_km_x10 = 0xFFFFFFFFU;
static uint32_t s_last_elapsed_s = 0xFFFFFFFFU;

static char s_clock_buf[8];
static char s_power_buf[16];
static char s_hero_buf[16];
static char s_trip_buf[24];
static char s_time_buf[24];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

static uint32_t power_color_for_telemetry(uint16_t accu_volts_x10)
{
    if (accu_volts_x10 > 0U) {
        if (accu_volts_x10 >= 124U && accu_volts_x10 <= 148U) {
            return HUD_COLOR_TURN_NOW;
        }
        if (accu_volts_x10 < 118U || accu_volts_x10 > 150U) {
            return DASH_COLOR_VOLT_CRIT;
        }
        return HUD_COLOR_AMBER;
    }
    return s_theme.accent_hex;
}

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static void dash_ticks_draw_event_cb(lv_event_t *e)
{
    static const float k_sin30[12] = {
        0.0f, 0.5f, 0.8660254f, 1.0f, 0.8660254f, 0.5f,
        0.0f, -0.5f, -0.8660254f, -1.0f, -0.8660254f, -0.5f
    };
    static const float k_cos30[12] = {
        1.0f, 0.8660254f, 0.5f, 0.0f, -0.5f, -0.8660254f,
        -1.0f, -0.8660254f, -0.5f, 0.0f, 0.5f, 0.8660254f
    };

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    int32_t tick_w = HUD_SCALE(1);
    if (tick_w < 1) {
        tick_w = 1;
    }
    int32_t r_out = HUD_BEZEL_RADIUS - 1;
    int32_t len_major = HUD_SCALE(8);
    int32_t len_minor = HUD_SCALE(4);

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    dsc.color = lv_color_hex(HUD_COLOR_BEZEL);
    dsc.width = tick_w;
    dsc.opa = LV_OPA_COVER;
    dsc.round_start = 1;
    dsc.round_end = 1;

    for (uint8_t i = 0U; i < 12U; i++) {
        int32_t len = ((i % 3U) == 0U) ? len_major : len_minor;
        int32_t r_in = r_out - len;
        float dx = k_sin30[i];
        float dy = -k_cos30[i];

        dsc.p1.x = (lv_value_precise_t)(HUD_CX + (int32_t)lroundf(dx * (float)r_in));
        dsc.p1.y = (lv_value_precise_t)(HUD_CY + (int32_t)lroundf(dy * (float)r_in));
        dsc.p2.x = (lv_value_precise_t)(HUD_CX + (int32_t)lroundf(dx * (float)r_out));
        dsc.p2.y = (lv_value_precise_t)(HUD_CY + (int32_t)lroundf(dy * (float)r_out));
        lv_draw_line(layer, &dsc);
    }
}
#endif

/* -------------------------------------------------------------------------- */
/* Public Screen 2 API                                                        */
/* -------------------------------------------------------------------------- */

lv_obj_t *hud_screen_dash_create(lv_obj_t *parent, const hud_theme_palette_t *theme)
{
    if (parent == NULL || theme == NULL) {
        return NULL;
    }

    s_theme = *theme;
    s_ble_connected = false;
    s_has_telemetry = false;
    s_last_has_clock = false;
    s_last_clock_hour = 0U;
    s_last_clock_min = 0U;
    s_last_phone_batt = 0xFFU;
    s_last_hud_batt = 0xFFU;
    s_last_accu_volts_x10 = 0U;
    s_last_power_color_hex = s_theme.accent_hex;
    s_last_moving = false;
    s_last_speed_int = 0xFFFFU;
    s_last_sub_color_hex = DASH_COLOR_DIM_SLATE;
    s_last_trip_km_x10 = 0xFFFFFFFFU;
    s_last_elapsed_s = 0xFFFFFFFFU;

    s_root = lv_obj_create(parent);
    lv_obj_set_pos(s_root, 0, 0);
    lv_obj_set_size(s_root, HUD_W, HUD_H);
    lv_obj_set_style_bg_color(s_root, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_root, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_root, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_root, 0, LV_PART_MAIN);
    lv_obj_set_style_radius(s_root, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_root, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_root, LV_SCROLLBAR_MODE_OFF);

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    s_bezel_ring = lv_obj_create(s_root);
    lv_obj_set_size(s_bezel_ring, HUD_BEZEL_RADIUS * 2, HUD_BEZEL_RADIUS * 2);
    lv_obj_set_style_radius(s_bezel_ring, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_bezel_ring, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_bezel_ring, HUD_BEZEL_STROKE_W, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(s_theme.accent_hex), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_bezel_ring, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_bezel_ring, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_bezel_ring, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_bezel_ring, LV_ALIGN_CENTER, 0, 0);

    s_ticks_overlay = lv_obj_create(s_root);
    lv_obj_set_pos(s_ticks_overlay, 0, 0);
    lv_obj_set_size(s_ticks_overlay, HUD_W, HUD_H);
    lv_obj_set_style_bg_opa(s_ticks_overlay, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_ticks_overlay, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_ticks_overlay, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_ticks_overlay, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_ticks_overlay, LV_SCROLLBAR_MODE_OFF);
    lv_obj_add_event_cb(s_ticks_overlay, dash_ticks_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);
#endif

    /* Subtle REC indicator centered above top header (hidden when idle) */
    s_rec_box = lv_obj_create(s_root);
    lv_obj_set_size(s_rec_box, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(s_rec_box, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_rec_box, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_rec_box, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_column(s_rec_box, HUD_SCALE(4), LV_PART_MAIN);
    lv_obj_set_flex_flow(s_rec_box, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(s_rec_box, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(s_rec_box, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_rec_box, LV_OBJ_FLAG_HIDDEN);
    lv_obj_align(s_rec_box, LV_ALIGN_TOP_MID, 0, (HUD_H * 9) / 100);

    int32_t rec_sz = HUD_SCALE(8);
    if (rec_sz < 6) {
        rec_sz = 6;
    }
    s_rec_dot = lv_obj_create(s_rec_box);
    lv_obj_set_size(s_rec_dot, rec_sz, rec_sz);
    lv_obj_set_style_radius(s_rec_dot, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_rec_dot, lv_color_hex(DASH_COLOR_VOLT_CRIT), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_rec_dot, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_rec_dot, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_rec_dot, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_rec_dot, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    if (HUD_MIN_DIM >= 180) {
        lv_obj_t *rec_lbl = lv_label_create(s_rec_box);
        lv_obj_set_style_text_font(rec_lbl, (HUD_MIN_DIM >= 360) ? &hud_font_barlow_18 : LV_FONT_DEFAULT, LV_PART_MAIN);
        lv_obj_set_style_text_color(rec_lbl, lv_color_hex(DASH_COLOR_METRIC_TXT), LV_PART_MAIN);
        lv_label_set_text_static(rec_lbl, "REC");
    }

    /* Spread top header (~17% from top): Clock (left), BLE dot (center), Power (right) */
    int32_t header_y = (HUD_H * 17) / 100;
    int32_t header_x_off = (HUD_W * 20) / 100;

    snprintf(s_clock_buf, sizeof(s_clock_buf), "--:--");
    s_clock_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_clock_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_clock_lbl, lv_color_hex(DASH_COLOR_CLOCK_TXT), LV_PART_MAIN);
    lv_label_set_text_static(s_clock_lbl, s_clock_buf);
    lv_obj_align(s_clock_lbl, LV_ALIGN_TOP_MID, -header_x_off, header_y);

    int32_t dot_sz = HUD_SCALE(6);
    if (dot_sz < 6) {
        dot_sz = 6;
    }
    int32_t dot_y_off = ((int32_t)HUD_FONT_DIST->line_height - dot_sz) / 2;
    if (dot_y_off < 0) {
        dot_y_off = 0;
    }
    s_ble_dot = lv_obj_create(s_root);
    lv_obj_set_size(s_ble_dot, dot_sz, dot_sz);
    lv_obj_set_style_radius(s_ble_dot, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_ble_dot, lv_color_hex(HUD_COLOR_BEZEL), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_ble_dot, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_ble_dot, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_ble_dot, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_ble_dot, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_align(s_ble_dot, LV_ALIGN_TOP_MID, 0, header_y + dot_y_off);

    snprintf(s_power_buf, sizeof(s_power_buf), "--%%");
    s_power_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_power_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_power_lbl, lv_color_hex(s_theme.accent_hex), LV_PART_MAIN);
    lv_label_set_text_static(s_power_lbl, s_power_buf);
    lv_obj_align(s_power_lbl, LV_ALIGN_TOP_MID, header_x_off, header_y);

    /* Center hero: Large Speed or Standby Clock (native 1:1 font scale — crisp, zero LVGL transform-layer glitches on dim) */
    snprintf(s_hero_buf, sizeof(s_hero_buf), "0");
    s_hero_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_hero_lbl, HUD_FONT_SPEED, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_hero_lbl, lv_color_hex(s_theme.route_hex), LV_PART_MAIN);
    lv_obj_set_style_text_align(s_hero_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_hero_lbl, s_hero_buf);
    lv_obj_align(s_hero_lbl, LV_ALIGN_CENTER, 0, -HUD_SCALE(10));

    s_hero_sub_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_hero_sub_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_hero_sub_lbl, lv_color_hex(DASH_COLOR_DIM_SLATE), LV_PART_MAIN);
    lv_obj_set_style_text_align(s_hero_sub_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_hero_sub_lbl, "STANDBY - PARKED");
    lv_obj_align(s_hero_sub_lbl, LV_ALIGN_CENTER, 0, HUD_SCALE(24));

    /* Bottom metrics (~68% and ~77% from top) */
    snprintf(s_trip_buf, sizeof(s_trip_buf), "TRIP: 0.0 KM");
    s_trip_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_trip_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_trip_lbl, lv_color_hex(DASH_COLOR_METRIC_TXT), LV_PART_MAIN);
    lv_obj_set_style_text_align(s_trip_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_trip_lbl, s_trip_buf);
    lv_obj_align(s_trip_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 68) / 100);

    snprintf(s_time_buf, sizeof(s_time_buf), "TIME: 00:00:00");
    s_time_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_time_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_time_lbl, lv_color_hex(DASH_COLOR_METRIC_TXT), LV_PART_MAIN);
    lv_obj_set_style_text_align(s_time_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_time_lbl, s_time_buf);
    lv_obj_align(s_time_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 77) / 100);

    /* Subtle bottom hint (~88% from top) */
    s_hint_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_hint_lbl, LV_FONT_DEFAULT, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_hint_lbl, lv_color_hex(DASH_COLOR_DIM_SLATE), LV_PART_MAIN);
    lv_obj_set_style_text_align(s_hint_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_hint_lbl, "SWIPE: HUD / OPT");
    lv_obj_align(s_hint_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 88) / 100);

    return s_root;
}

void hud_screen_dash_update_telemetry(const arahin_telemetry_sync_t *tel)
{
    if (s_root == NULL || tel == NULL) {
        return;
    }

    uint8_t hh = (tel->clock_hour < 24U) ? tel->clock_hour : (uint8_t)(tel->clock_hour % 24U);
    uint8_t mm = (tel->clock_min < 60U) ? tel->clock_min : (uint8_t)(tel->clock_min % 60U);
    bool clock_changed = !s_has_telemetry ||
                         (tel->has_clock != s_last_has_clock) ||
                         (tel->has_clock && (hh != s_last_clock_hour || mm != s_last_clock_min));

    /* 1. Top clock */
    if (clock_changed) {
        if (tel->has_clock) {
            snprintf(s_clock_buf, sizeof(s_clock_buf), "%02u:%02u", (unsigned)hh, (unsigned)mm);
        } else {
            snprintf(s_clock_buf, sizeof(s_clock_buf), "--:--");
        }
        lv_label_set_text_static(s_clock_lbl, s_clock_buf);
    }

    /* 2. Top phone/HUD battery or accu voltage (falls back to hud_batt when standalone, never shows 0%) */
    bool curr_is_accu = (tel->accu_volts_x10 > 0U);
    bool prev_is_accu = (s_last_accu_volts_x10 > 0U);
    bool power_text_changed = !s_has_telemetry ||
                              (curr_is_accu != prev_is_accu) ||
                              (curr_is_accu && (tel->accu_volts_x10 != s_last_accu_volts_x10)) ||
                              (!curr_is_accu && (tel->phone_batt != s_last_phone_batt ||
                                                 tel->hud_batt != s_last_hud_batt));

    if (power_text_changed) {
        if (curr_is_accu) {
            snprintf(s_power_buf, sizeof(s_power_buf), "%u.%uV",
                     (unsigned)(tel->accu_volts_x10 / 10U),
                     (unsigned)(tel->accu_volts_x10 % 10U));
        } else {
            uint8_t src_batt = (tel->phone_batt > 0U) ? tel->phone_batt : tel->hud_batt;
            if (src_batt > 0U) {
                uint8_t pct = (src_batt > 100U) ? 100U : src_batt;
                snprintf(s_power_buf, sizeof(s_power_buf), "%u%%", (unsigned)pct);
            } else {
                snprintf(s_power_buf, sizeof(s_power_buf), "--%%");
            }
        }
        lv_label_set_text_static(s_power_lbl, s_power_buf);
    }

    uint32_t power_color = power_color_for_telemetry(tel->accu_volts_x10);
    if (power_color != s_last_power_color_hex) {
        lv_obj_set_style_text_color(s_power_lbl, lv_color_hex(power_color), LV_PART_MAIN);
        s_last_power_color_hex = power_color;
    }

    /* 3. Center hero (moving speed vs standby clock/0) */
    bool moving = (tel->speed_kmh_x10 >= 30U);
    uint16_t speed_int = (uint16_t)((tel->speed_kmh_x10 + 5U) / 10U);
    bool mode_changed = !s_has_telemetry || (moving != s_last_moving);

    if (moving) {
        if (mode_changed || speed_int != s_last_speed_int) {
            snprintf(s_hero_buf, sizeof(s_hero_buf), "%u", (unsigned)speed_int);
            lv_label_set_text_static(s_hero_lbl, s_hero_buf);
        }
        if (mode_changed) {
            lv_label_set_text_static(s_hero_sub_lbl, "KM/H");
        }
        if (s_last_sub_color_hex != s_theme.accent_hex) {
            lv_obj_set_style_text_color(s_hero_sub_lbl, lv_color_hex(s_theme.accent_hex), LV_PART_MAIN);
            s_last_sub_color_hex = s_theme.accent_hex;
        }
    } else {
        if (mode_changed || clock_changed) {
            if (tel->has_clock) {
                snprintf(s_hero_buf, sizeof(s_hero_buf), "%02u:%02u", (unsigned)hh, (unsigned)mm);
            } else {
                snprintf(s_hero_buf, sizeof(s_hero_buf), "0");
            }
            lv_label_set_text_static(s_hero_lbl, s_hero_buf);
        }
        if (mode_changed) {
            lv_label_set_text_static(s_hero_sub_lbl, "STANDBY - PARKED");
        }
        if (s_last_sub_color_hex != DASH_COLOR_DIM_SLATE) {
            lv_obj_set_style_text_color(s_hero_sub_lbl, lv_color_hex(DASH_COLOR_DIM_SLATE), LV_PART_MAIN);
            s_last_sub_color_hex = DASH_COLOR_DIM_SLATE;
        }
    }

    /* 4. Trip distance */
    uint32_t trip_km_x10 = (tel->trip_dist_m + 50U) / 100U;
    if (!s_has_telemetry || trip_km_x10 != s_last_trip_km_x10) {
        snprintf(s_trip_buf, sizeof(s_trip_buf), "TRIP: %lu.%lu KM",
                 (unsigned long)(trip_km_x10 / 10U),
                 (unsigned long)(trip_km_x10 % 10U));
        lv_label_set_text_static(s_trip_lbl, s_trip_buf);
        s_last_trip_km_x10 = trip_km_x10;
    }

    /* 5. Elapsed ride time */
    if (!s_has_telemetry || tel->elapsed_s != s_last_elapsed_s) {
        uint32_t hrs = tel->elapsed_s / 3600U;
        uint32_t mins = (tel->elapsed_s % 3600U) / 60U;
        uint32_t secs = tel->elapsed_s % 60U;
        snprintf(s_time_buf, sizeof(s_time_buf), "TIME: %02lu:%02lu:%02lu",
                 (unsigned long)hrs, (unsigned long)mins, (unsigned long)secs);
        lv_label_set_text_static(s_time_lbl, s_time_buf);
        s_last_elapsed_s = tel->elapsed_s;
    }

    s_last_has_clock = tel->has_clock;
    s_last_clock_hour = hh;
    s_last_clock_min = mm;
    s_last_phone_batt = tel->phone_batt;
    s_last_hud_batt = tel->hud_batt;
    s_last_accu_volts_x10 = tel->accu_volts_x10;
    s_last_moving = moving;
    s_last_speed_int = speed_int;
    s_has_telemetry = true;
}

void hud_screen_dash_set_ble_connected(bool connected)
{
    if (s_ble_dot == NULL || connected == s_ble_connected) {
        return;
    }

    s_ble_connected = connected;
    uint32_t dot_hex = connected ? HUD_COLOR_TURN_NOW : HUD_COLOR_BEZEL;
    lv_obj_set_style_bg_color(s_ble_dot, lv_color_hex(dot_hex), LV_PART_MAIN);
}

void hud_screen_dash_apply_theme(const hud_theme_palette_t *theme)
{
    if (theme == NULL) {
        return;
    }

    s_theme = *theme;
    if (s_root == NULL) {
        return;
    }

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(s_theme.accent_hex), LV_PART_MAIN);
    }
#endif

    if (s_hero_lbl != NULL) {
        lv_obj_set_style_text_color(s_hero_lbl, lv_color_hex(s_theme.route_hex), LV_PART_MAIN);
    }

    if (s_hero_sub_lbl != NULL && s_has_telemetry && s_last_moving) {
        if (s_last_sub_color_hex != s_theme.accent_hex) {
            lv_obj_set_style_text_color(s_hero_sub_lbl, lv_color_hex(s_theme.accent_hex), LV_PART_MAIN);
            s_last_sub_color_hex = s_theme.accent_hex;
        }
    }

    if (s_power_lbl != NULL && (!s_has_telemetry || s_last_accu_volts_x10 == 0U)) {
        if (s_last_power_color_hex != s_theme.accent_hex) {
            lv_obj_set_style_text_color(s_power_lbl, lv_color_hex(s_theme.accent_hex), LV_PART_MAIN);
            s_last_power_color_hex = s_theme.accent_hex;
        }
    }
}

void hud_screen_dash_set_dimmed(bool dimmed)
{
    if (s_root == NULL) {
        return;
    }

    lv_opa_t sec_opa = dimmed ? LV_OPA_20 : LV_OPA_COVER;
    lv_opa_t hero_opa = dimmed ? LV_OPA_80 : LV_OPA_COVER;
    lv_opa_t hint_opa = dimmed ? LV_OPA_TRANSP : LV_OPA_COVER;

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_opa(s_bezel_ring, sec_opa, LV_PART_MAIN);
    }
    if (s_ticks_overlay != NULL) {
        lv_obj_set_style_opa(s_ticks_overlay, sec_opa, LV_PART_MAIN);
    }
#endif
    if (s_clock_lbl != NULL) {
        lv_obj_set_style_opa(s_clock_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_ble_dot != NULL) {
        lv_obj_set_style_opa(s_ble_dot, sec_opa, LV_PART_MAIN);
    }
    if (s_power_lbl != NULL) {
        lv_obj_set_style_opa(s_power_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_rec_box != NULL) {
        lv_obj_set_style_opa(s_rec_box, sec_opa, LV_PART_MAIN);
    }
    if (s_hero_sub_lbl != NULL) {
        lv_anim_delete(s_hero_sub_lbl, NULL);
        lv_obj_set_style_translate_y(s_hero_sub_lbl, 0, LV_PART_MAIN);
        lv_obj_set_style_opa(s_hero_sub_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_trip_lbl != NULL) {
        lv_anim_delete(s_trip_lbl, NULL);
        lv_obj_set_style_translate_y(s_trip_lbl, 0, LV_PART_MAIN);
        lv_obj_set_style_opa(s_trip_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_time_lbl != NULL) {
        lv_anim_delete(s_time_lbl, NULL);
        lv_obj_set_style_translate_y(s_time_lbl, 0, LV_PART_MAIN);
        lv_obj_set_style_opa(s_time_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_hint_lbl != NULL) {
        lv_obj_set_style_opa(s_hint_lbl, hint_opa, LV_PART_MAIN);
    }
    if (s_hero_lbl != NULL) {
        lv_anim_delete(s_hero_lbl, NULL);
        lv_obj_set_style_translate_y(s_hero_lbl, 0, LV_PART_MAIN);
        lv_obj_set_style_opa(s_hero_lbl, hero_opa, LV_PART_MAIN);
    }
}

void hud_screen_dash_set_recording(uint8_t rec_state)
{
    if (s_rec_box == NULL || s_rec_dot == NULL) {
        return;
    }

    if (rec_state == 0U) {
        lv_obj_add_flag(s_rec_box, LV_OBJ_FLAG_HIDDEN);
        return;
    }

    uint32_t col = (rec_state == 1U) ? 0xF59E0BU : 0xEF4444U;
    lv_obj_set_style_bg_color(s_rec_dot, lv_color_hex(col), LV_PART_MAIN);
    lv_obj_remove_flag(s_rec_box, LV_OBJ_FLAG_HIDDEN);
}

#if HUD_ANIM_ENABLED
static void dash_anim_y_cb(void *obj, int32_t val)
{
    lv_obj_set_style_translate_y((lv_obj_t *)obj, val, LV_PART_MAIN);
}

static void dash_anim_opa_cb(void *obj, int32_t val)
{
    lv_obj_set_style_opa((lv_obj_t *)obj, (lv_opa_t)val, LV_PART_MAIN);
}
#endif

void hud_screen_dash_play_enter_anim(int dir)
{
#if !HUD_ANIM_ENABLED
    (void)dir;
    return;
#else
    if (s_root == NULL) {
        return;
    }

    int32_t offset_y = (dir < 0) ? -HUD_SCALE(22) : HUD_SCALE(22);
    lv_obj_t *const objs[4] = { s_hero_lbl, s_hero_sub_lbl, s_trip_lbl, s_time_lbl };
    static const uint32_t delays[4] = { 0U, 20U, 40U, 55U };

    for (size_t i = 0; i < 4; i++) {
        lv_obj_t *obj = objs[i];
        if (obj == NULL) {
            continue;
        }
        lv_anim_delete(obj, NULL);
        lv_obj_set_style_translate_y(obj, offset_y, LV_PART_MAIN);
        lv_obj_set_style_opa(obj, 0, LV_PART_MAIN);

        lv_anim_t a;
        lv_anim_init(&a);
        lv_anim_set_var(&a, obj);
        lv_anim_set_exec_cb(&a, dash_anim_y_cb);
        lv_anim_set_values(&a, offset_y, 0);
        lv_anim_set_delay(&a, delays[i]);
        lv_anim_set_duration(&a, 180U);
        lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
        lv_anim_start(&a);

        lv_anim_init(&a);
        lv_anim_set_var(&a, obj);
        lv_anim_set_exec_cb(&a, dash_anim_opa_cb);
        lv_anim_set_values(&a, 0, 255);
        lv_anim_set_delay(&a, delays[i]);
        lv_anim_set_duration(&a, 160U);
        lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
        lv_anim_start(&a);
    }
#endif
}
