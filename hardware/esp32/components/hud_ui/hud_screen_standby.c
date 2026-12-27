#include "hud_ui_internal.h"

#include <string.h>

#ifndef ARAHIN_PAIRING_URL
#define ARAHIN_PAIRING_URL "https://arahin.pages.dev"
#endif

/* -------------------------------------------------------------------------- */
/* Standby Pairing Screen Static Objects (Zero Heap Allocation After Init)    */
/* -------------------------------------------------------------------------- */

static lv_obj_t *s_root = NULL;
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static lv_obj_t *s_bezel_ring = NULL;
#endif
static lv_obj_t *s_scan_lbl = NULL;

lv_obj_t *hud_screen_standby_create(lv_obj_t *parent, const hud_theme_palette_t *theme)
{
    if (parent == NULL || theme == NULL) {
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
    lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(theme->accent_hex), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_bezel_ring, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_bezel_ring, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_bezel_ring, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_bezel_ring, LV_ALIGN_CENTER, 0, 0);
#endif

    /* Top Title: KILAS ARAHIN */
    lv_obj_t *title_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(title_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(title_lbl, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_label_set_text_static(title_lbl, "KILAS ARAHIN");
    lv_obj_align(title_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 13) / 100);

    /* Center QR Code with White Quiet-Zone Frame */
    int32_t qr_sz = (HUD_MIN_DIM >= 360) ? 168 : 92;
    int32_t frame_sz = qr_sz + HUD_SCALE(12);

    lv_obj_t *qr_frame = lv_obj_create(s_root);
    lv_obj_set_size(qr_frame, frame_sz, frame_sz);
    lv_obj_set_style_bg_color(qr_frame, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(qr_frame, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(qr_frame, HUD_SCALE(8), LV_PART_MAIN);
    lv_obj_set_style_border_width(qr_frame, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(qr_frame, 0, LV_PART_MAIN);
    lv_obj_remove_flag(qr_frame, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(qr_frame, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(qr_frame, LV_ALIGN_CENTER, 0, -HUD_SCALE(4));

#if defined(LV_USE_QRCODE) && LV_USE_QRCODE
    lv_obj_t *qr = lv_qrcode_create(qr_frame);
    lv_qrcode_set_size(qr, qr_sz);
    lv_qrcode_set_dark_color(qr, lv_color_hex(0x000000));
    lv_qrcode_set_light_color(qr, lv_color_hex(0xFFFFFF));
    lv_qrcode_update(qr, ARAHIN_PAIRING_URL, (uint32_t)strlen(ARAHIN_PAIRING_URL));
    lv_obj_center(qr);
#else
    lv_obj_t *fallback_lbl = lv_label_create(qr_frame);
    lv_obj_set_style_text_font(fallback_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
    lv_obj_set_style_text_color(fallback_lbl, lv_color_hex(HUD_COLOR_BLACK), LV_PART_MAIN);
    lv_obj_set_style_text_align(fallback_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(fallback_lbl, "arahin.pages.dev");
    lv_obj_center(fallback_lbl);
#endif

    /* Below QR: Scan to Connect */
    s_scan_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_scan_lbl, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_scan_lbl, lv_color_hex(theme->accent_hex), LV_PART_MAIN);
    lv_label_set_text_static(s_scan_lbl, "Scan to Connect");
    lv_obj_align(s_scan_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 74) / 100);

    /* Device BLE Name */
    lv_obj_t *ble_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(ble_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
    lv_obj_set_style_text_color(ble_lbl, lv_color_hex(0x94A3B8U), LV_PART_MAIN);
    lv_label_set_text_static(ble_lbl, "BLE: " ARAHIN_BLE_DEVICE_NAME);
    lv_obj_align(ble_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 82) / 100);

    /* Bottom Hint */
    lv_obj_t *hint_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(hint_lbl, LV_FONT_DEFAULT, LV_PART_MAIN);
    lv_obj_set_style_text_color(hint_lbl, lv_color_hex(0x64748BU), LV_PART_MAIN);
    lv_label_set_text_static(hint_lbl, "SWIPE: OPTIONS");
    lv_obj_align(hint_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 90) / 100);

    return s_root;
}

void hud_screen_standby_apply_theme(const hud_theme_palette_t *theme)
{
    if (theme == NULL) {
        return;
    }

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(theme->accent_hex), LV_PART_MAIN);
    }
#endif

    if (s_scan_lbl != NULL) {
        lv_obj_set_style_text_color(s_scan_lbl, lv_color_hex(theme->accent_hex), LV_PART_MAIN);
    }
}
