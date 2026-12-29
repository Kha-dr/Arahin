#include "hud_ui_internal.h"

#include <stdio.h>

/* -------------------------------------------------------------------------- */
/* Wireless BLE OTA Progress Screen Static Objects (Zero Heap After Init)     */
/* -------------------------------------------------------------------------- */

#define HUD_OTA_CYAN_HEX  0x00F5FFU
#define HUD_OTA_TRACK_HEX 0x1E293BU
#define HUD_OTA_MUTED_HEX 0x94A3B8U

static lv_obj_t *s_root = NULL;
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static lv_obj_t *s_bezel_ring = NULL;
#endif
static lv_obj_t *s_pct_lbl = NULL;
static lv_obj_t *s_bar = NULL;
static lv_obj_t *s_kb_lbl = NULL;
static lv_obj_t *s_status_lbl = NULL;

static char s_pct_buf[8] = "0%";
static char s_kb_buf[32] = "0 / 0 KB";
static char s_status_buf[48] = "Preparing...";

lv_obj_t *hud_screen_ota_create(lv_obj_t *parent, const hud_theme_palette_t *theme)
{
    (void)theme;
    if (parent == NULL) {
        return NULL;
    }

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
    lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(HUD_OTA_CYAN_HEX), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_bezel_ring, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_bezel_ring, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_bezel_ring, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_bezel_ring, LV_ALIGN_CENTER, 0, 0);
#endif

    /* Centered Title: FIRMWARE UPDATE */
    lv_obj_t *title_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(title_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(title_lbl, lv_color_hex(HUD_OTA_CYAN_HEX), LV_PART_MAIN);
    lv_label_set_text_static(title_lbl, "FIRMWARE UPDATE");
    lv_obj_align(title_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 20) / 100);

    /* Big Percentage Label */
    s_pct_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_pct_lbl, HUD_FONT_SPEED, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_pct_lbl, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_label_set_text_static(s_pct_lbl, s_pct_buf);
    lv_obj_align(s_pct_lbl, LV_ALIGN_CENTER, 0, -HUD_SCALE(12));

    /* Cyan Progress Bar */
    int32_t bar_w = (HUD_W * 68) / 100;
    int32_t bar_h = HUD_SCALE(10);
    if (bar_h < 8) {
        bar_h = 8;
    }

    s_bar = lv_bar_create(s_root);
    lv_obj_set_size(s_bar, bar_w, bar_h);
    lv_bar_set_range(s_bar, 0, 100);
    lv_bar_set_value(s_bar, 0, LV_ANIM_OFF);
    lv_obj_set_style_bg_color(s_bar, lv_color_hex(HUD_OTA_TRACK_HEX), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_bar, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(s_bar, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_bar, lv_color_hex(HUD_OTA_CYAN_HEX), LV_PART_INDICATOR);
    lv_obj_set_style_bg_opa(s_bar, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_radius(s_bar, LV_RADIUS_CIRCLE, LV_PART_INDICATOR);
    lv_obj_align(s_bar, LV_ALIGN_CENTER, 0, HUD_SCALE(22));

    /* Transfer KB Counter */
    s_kb_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_kb_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_kb_lbl, lv_color_hex(HUD_OTA_MUTED_HEX), LV_PART_MAIN);
    lv_label_set_text_static(s_kb_lbl, s_kb_buf);
    lv_obj_align(s_kb_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 66) / 100);

    /* Subtitle Status Text */
    s_status_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_status_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_status_lbl, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_set_style_max_width(s_status_lbl, (HUD_W * 76) / 100, LV_PART_MAIN);
    lv_label_set_long_mode(s_status_lbl, LV_LABEL_LONG_CLIP);
    lv_label_set_text_static(s_status_lbl, s_status_buf);
    lv_obj_align(s_status_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 76) / 100);

    return s_root;
}

void hud_screen_ota_update(uint8_t percent, uint32_t received_kb,
                           uint32_t total_kb, const char *status_text)
{
    if (s_root == NULL) {
        return;
    }

    if (percent > 100U) {
        percent = 100U;
    }

    snprintf(s_pct_buf, sizeof(s_pct_buf), "%u%%", (unsigned)percent);
    if (s_pct_lbl != NULL) {
        lv_label_set_text_static(s_pct_lbl, s_pct_buf);
    }

    if (s_bar != NULL) {
        lv_bar_set_value(s_bar, (int32_t)percent, LV_ANIM_OFF);
    }

    snprintf(s_kb_buf, sizeof(s_kb_buf), "%lu / %lu KB",
             (unsigned long)received_kb, (unsigned long)total_kb);
    if (s_kb_lbl != NULL) {
        lv_label_set_text_static(s_kb_lbl, s_kb_buf);
    }

    if (status_text != NULL) {
        snprintf(s_status_buf, sizeof(s_status_buf), "%s", status_text);
        if (s_status_lbl != NULL) {
            lv_label_set_text_static(s_status_lbl, s_status_buf);
        }
    }
}
