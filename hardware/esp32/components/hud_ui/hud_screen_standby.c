#include "hud_ui_internal.h"

#include <string.h>

#ifndef ARAHIN_PAIRING_URL
#define ARAHIN_PAIRING_URL "https://arahin.khadr.dev"
#endif

/* -------------------------------------------------------------------------- */
/* Standby Pairing Screen Static Objects (Zero Heap Allocation After Init)    */
/* -------------------------------------------------------------------------- */

static lv_obj_t *s_root = NULL;
static bool s_is_dimmed = false;
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static lv_obj_t *s_bezel_ring = NULL;
static lv_obj_t *s_boot_arc = NULL;
#endif
static lv_obj_t *s_logo_box = NULL;
static lv_obj_t *s_logo_line = NULL;
static lv_point_precise_t s_logo_pts[5];
static lv_obj_t *s_qr_outer = NULL;
static lv_obj_t *s_title_lbl = NULL;
static lv_obj_t *s_scan_lbl = NULL;

static void anim_set_opa_cb(void *obj, int32_t val)
{
    lv_obj_set_style_opa((lv_obj_t *)obj, (lv_opa_t)val, LV_PART_MAIN);
}

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static void anim_set_arc_cb(void *obj, int32_t val)
{
    lv_arc_set_value((lv_obj_t *)obj, val);
}

static void boot_arc_ready_cb(lv_anim_t *a)
{
    (void)a;
    if (s_boot_arc != NULL) {
        lv_obj_add_flag(s_boot_arc, LV_OBJ_FLAG_HIDDEN);
    }
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_opa(s_bezel_ring, s_is_dimmed ? LV_OPA_20 : LV_OPA_COVER, LV_PART_MAIN);
    }
}
#endif

static void start_opa_fade_in(lv_obj_t *obj, uint32_t delay_ms, uint32_t duration_ms)
{
    if (obj == NULL) {
        return;
    }

    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, obj);
    lv_anim_set_exec_cb(&a, anim_set_opa_cb);
    lv_anim_set_values(&a, LV_OPA_TRANSP, LV_OPA_COVER);
    lv_anim_set_delay(&a, delay_ms);
    lv_anim_set_duration(&a, duration_ms);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
}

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

    s_boot_arc = lv_arc_create(s_root);
    lv_obj_set_size(s_boot_arc, HUD_BEZEL_RADIUS * 2, HUD_BEZEL_RADIUS * 2);
    lv_obj_align(s_boot_arc, LV_ALIGN_CENTER, 0, 0);
    lv_arc_set_range(s_boot_arc, 0, 360);
    lv_arc_set_bg_angles(s_boot_arc, 0, 360);
    lv_arc_set_rotation(s_boot_arc, 270);
    lv_arc_set_value(s_boot_arc, 0);
    lv_obj_set_style_arc_opa(s_boot_arc, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_boot_arc, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_boot_arc, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_boot_arc, 0, LV_PART_MAIN);
    lv_obj_set_style_arc_color(s_boot_arc, lv_color_hex(theme->accent_hex), LV_PART_INDICATOR);
    lv_obj_set_style_arc_width(s_boot_arc, HUD_BEZEL_STROKE_W, LV_PART_INDICATOR);
    lv_obj_set_style_arc_rounded(s_boot_arc, true, LV_PART_INDICATOR);
    lv_obj_set_style_opa(s_boot_arc, LV_OPA_TRANSP, LV_PART_KNOB);
    lv_obj_remove_flag(s_boot_arc, LV_OBJ_FLAG_CLICKABLE | LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_flag(s_boot_arc, LV_OBJ_FLAG_HIDDEN);
#endif

    /* Top Title: stacked KILAS / ARAHIN */
    s_title_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_title_lbl, (HUD_MIN_DIM >= 360) ? &hud_font_barlow_36 : &hud_font_barlow_24, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_title_lbl, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_set_style_text_letter_space(s_title_lbl, HUD_SCALE(2), LV_PART_MAIN);
    lv_obj_set_style_text_line_space(s_title_lbl, (HUD_MIN_DIM >= 360) ? -6 : -3, LV_PART_MAIN);
    lv_obj_set_style_text_align(s_title_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_title_lbl, "KILAS\nARAHIN");
    lv_obj_align(s_title_lbl, LV_ALIGN_TOP_MID, 0, (HUD_H * 8) / 100);

    /* Center Kilas Arahin Logo (default visible, matching static/logo-dark.svg) */
    int32_t box_sz = (HUD_MIN_DIM >= 360) ? 148 : 80;
    int32_t logo_stroke = (HUD_MIN_DIM >= 360) ? 9 : 5;

    s_logo_box = lv_obj_create(s_root);
    lv_obj_set_size(s_logo_box, box_sz, box_sz);
    lv_obj_set_style_bg_color(s_logo_box, lv_color_hex(0x131314U), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_logo_box, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(s_logo_box, box_sz / 4, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_logo_box, (HUD_MIN_DIM >= 360) ? 2 : 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_logo_box, lv_color_hex(0x28292CU), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_logo_box, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_logo_box, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_logo_box, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_logo_box, LV_ALIGN_CENTER, 0, HUD_SCALE(2));

    /* A-Arrow polygon from viewBox="0 0 32 32": (16.0,6.8)->(24.8,24.4)->(16.0,20.0)->(7.2,24.4)->(16.0,6.8) */
    s_logo_pts[0].x = (lv_value_precise_t)(((160 * box_sz) + 160) / 320);
    s_logo_pts[0].y = (lv_value_precise_t)(((68  * box_sz) + 160) / 320);
    s_logo_pts[1].x = (lv_value_precise_t)(((248 * box_sz) + 160) / 320);
    s_logo_pts[1].y = (lv_value_precise_t)(((244 * box_sz) + 160) / 320);
    s_logo_pts[2].x = (lv_value_precise_t)(((160 * box_sz) + 160) / 320);
    s_logo_pts[2].y = (lv_value_precise_t)(((200 * box_sz) + 160) / 320);
    s_logo_pts[3].x = (lv_value_precise_t)(((72  * box_sz) + 160) / 320);
    s_logo_pts[3].y = (lv_value_precise_t)(((244 * box_sz) + 160) / 320);
    s_logo_pts[4] = s_logo_pts[0];

    s_logo_line = lv_line_create(s_logo_box);
    lv_obj_set_size(s_logo_line, box_sz, box_sz);
    lv_obj_center(s_logo_line);
    lv_obj_set_style_line_color(s_logo_line, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_set_style_line_width(s_logo_line, logo_stroke, LV_PART_MAIN);
    lv_obj_set_style_line_rounded(s_logo_line, true, LV_PART_MAIN);
    lv_line_set_points(s_logo_line, s_logo_pts, 5U);
    lv_obj_remove_flag(s_logo_line, LV_OBJ_FLAG_CLICKABLE);

    /* Center QR Code with Dark Accent Outer Frame + AMOLED-Friendly Quiet-Zone Inset (hidden by default) */
    int32_t qr_sz = (HUD_MIN_DIM >= 360) ? 176 : 96;
    int32_t inset_sz = qr_sz + HUD_SCALE(12);
    int32_t outer_sz = inset_sz + HUD_SCALE(10);

    s_qr_outer = lv_obj_create(s_root);
    lv_obj_set_size(s_qr_outer, outer_sz, outer_sz);
    lv_obj_set_style_bg_color(s_qr_outer, lv_color_hex(0x0B1220U), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_qr_outer, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(s_qr_outer, HUD_SCALE(14), LV_PART_MAIN);
    lv_obj_set_style_border_width(s_qr_outer, (HUD_MIN_DIM >= 360) ? 2 : 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_qr_outer, lv_color_hex(0x1E293BU), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_qr_outer, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_qr_outer, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_qr_outer, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_qr_outer, LV_ALIGN_CENTER, 0, HUD_SCALE(2));
    lv_obj_add_flag(s_qr_outer, LV_OBJ_FLAG_HIDDEN);

    lv_obj_t *qr_frame = lv_obj_create(s_qr_outer);
    lv_obj_set_size(qr_frame, inset_sz, inset_sz);
    lv_obj_set_style_bg_color(qr_frame, lv_color_hex(0x8E99A4U), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(qr_frame, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_radius(qr_frame, HUD_SCALE(8), LV_PART_MAIN);
    lv_obj_set_style_border_width(qr_frame, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(qr_frame, 0, LV_PART_MAIN);
    lv_obj_remove_flag(qr_frame, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(qr_frame, LV_SCROLLBAR_MODE_OFF);
    lv_obj_center(qr_frame);

#if defined(LV_USE_QRCODE) && LV_USE_QRCODE
    lv_obj_t *qr = lv_qrcode_create(qr_frame);
    lv_qrcode_set_size(qr, qr_sz);
    lv_qrcode_set_dark_color(qr, lv_color_hex(0x0A0E14U));
    lv_qrcode_set_light_color(qr, lv_color_hex(0x8E99A4U));
    lv_qrcode_update(qr, ARAHIN_PAIRING_URL, (uint32_t)strlen(ARAHIN_PAIRING_URL));
    lv_obj_center(qr);
#else
    lv_obj_t *fallback_lbl = lv_label_create(qr_frame);
    lv_obj_set_style_text_font(fallback_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
    lv_obj_set_style_text_color(fallback_lbl, lv_color_hex(0x0A0E14U), LV_PART_MAIN);
    lv_obj_set_style_text_align(fallback_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(fallback_lbl, "arahin.khadr.dev");
    lv_obj_center(fallback_lbl);
#endif

    /* Quiet Bottom Prompt (shown only on QR view, hidden on default Logo view) */
    s_scan_lbl = lv_label_create(s_root);
    lv_obj_set_style_text_font(s_scan_lbl, (HUD_MIN_DIM >= 360) ? &hud_font_barlow_18 : LV_FONT_DEFAULT, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_scan_lbl, lv_color_hex(theme->accent_hex), LV_PART_MAIN);
    lv_obj_set_style_text_letter_space(s_scan_lbl, HUD_SCALE(1), LV_PART_MAIN);
    lv_obj_set_width(s_scan_lbl, (HUD_W * 62) / 100);
    lv_label_set_long_mode(s_scan_lbl, LV_LABEL_LONG_WRAP);
    lv_obj_set_style_text_align(s_scan_lbl, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_label_set_text_static(s_scan_lbl, "OPEN THE APP TO CONNECT");
    lv_obj_align(s_scan_lbl, LV_ALIGN_BOTTOM_MID, 0, -(HUD_H * 15) / 100);
    lv_obj_add_flag(s_scan_lbl, LV_OBJ_FLAG_HIDDEN);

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
    if (s_boot_arc != NULL) {
        lv_obj_set_style_arc_color(s_boot_arc, lv_color_hex(theme->accent_hex), LV_PART_INDICATOR);
    }
#endif

    if (s_scan_lbl != NULL) {
        lv_obj_set_style_text_color(s_scan_lbl, lv_color_hex(theme->accent_hex), LV_PART_MAIN);
    }
}

void hud_screen_standby_set_qr_visible(bool show_qr)
{
    if (s_logo_box == NULL || s_qr_outer == NULL) {
        return;
    }

    if (show_qr) {
        lv_obj_add_flag(s_logo_box, LV_OBJ_FLAG_HIDDEN);
        lv_obj_remove_flag(s_qr_outer, LV_OBJ_FLAG_HIDDEN);
        if (s_scan_lbl != NULL) {
            lv_obj_set_style_opa(s_scan_lbl, s_is_dimmed ? LV_OPA_20 : LV_OPA_COVER, LV_PART_MAIN);
            lv_obj_remove_flag(s_scan_lbl, LV_OBJ_FLAG_HIDDEN);
        }
    } else {
        lv_obj_remove_flag(s_logo_box, LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(s_qr_outer, LV_OBJ_FLAG_HIDDEN);
        if (s_scan_lbl != NULL) {
            lv_obj_add_flag(s_scan_lbl, LV_OBJ_FLAG_HIDDEN);
        }
    }
}

void hud_screen_standby_toggle_qr(void)
{
    if (s_qr_outer == NULL) {
        return;
    }

    bool currently_qr = !lv_obj_has_flag(s_qr_outer, LV_OBJ_FLAG_HIDDEN);
    hud_screen_standby_set_qr_visible(!currently_qr);
}

void hud_screen_standby_play_boot_anim(void)
{
    if (s_root == NULL) {
        return;
    }

    if (s_logo_box != NULL) {
        lv_anim_delete(s_logo_box, NULL);
        lv_obj_set_style_opa(s_logo_box, LV_OPA_TRANSP, LV_PART_MAIN);
    }
    if (s_title_lbl != NULL) {
        lv_anim_delete(s_title_lbl, NULL);
        lv_obj_set_style_opa(s_title_lbl, LV_OPA_TRANSP, LV_PART_MAIN);
    }
    if (s_scan_lbl != NULL) {
        lv_anim_delete(s_scan_lbl, NULL);
        lv_obj_set_style_opa(s_scan_lbl, LV_OPA_TRANSP, LV_PART_MAIN);
    }

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_opa(s_bezel_ring, LV_OPA_TRANSP, LV_PART_MAIN);
    }
    if (s_boot_arc != NULL) {
        lv_anim_delete(s_boot_arc, NULL);
        lv_obj_remove_flag(s_boot_arc, LV_OBJ_FLAG_HIDDEN);
        lv_arc_set_value(s_boot_arc, 0);

        lv_anim_t arc_anim;
        lv_anim_init(&arc_anim);
        lv_anim_set_var(&arc_anim, s_boot_arc);
        lv_anim_set_exec_cb(&arc_anim, anim_set_arc_cb);
        lv_anim_set_values(&arc_anim, 0, 360);
        lv_anim_set_duration(&arc_anim, 500);
        lv_anim_set_path_cb(&arc_anim, lv_anim_path_ease_out);
        lv_anim_set_completed_cb(&arc_anim, boot_arc_ready_cb);
        lv_anim_start(&arc_anim);
    }
#endif

    start_opa_fade_in(s_logo_box, 0, 450);
    start_opa_fade_in(s_title_lbl, 420, 460);
    if (s_qr_outer != NULL && !lv_obj_has_flag(s_qr_outer, LV_OBJ_FLAG_HIDDEN)) {
        start_opa_fade_in(s_scan_lbl, 520, 430);
    }
}

void hud_screen_standby_set_dimmed(bool dimmed)
{
    if (s_root == NULL) {
        return;
    }

    s_is_dimmed = dimmed;

    lv_opa_t sec_opa = dimmed ? LV_OPA_20 : LV_OPA_COVER;
    lv_opa_t pri_opa = dimmed ? LV_OPA_70 : LV_OPA_COVER;

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    if (s_boot_arc != NULL) {
        lv_anim_delete(s_boot_arc, NULL);
        lv_obj_add_flag(s_boot_arc, LV_OBJ_FLAG_HIDDEN);
    }
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_opa(s_bezel_ring, sec_opa, LV_PART_MAIN);
    }
#endif
    if (s_title_lbl != NULL) {
        lv_anim_delete(s_title_lbl, NULL);
        lv_obj_set_style_opa(s_title_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_scan_lbl != NULL) {
        lv_anim_delete(s_scan_lbl, NULL);
        lv_obj_set_style_opa(s_scan_lbl, sec_opa, LV_PART_MAIN);
    }
    if (s_logo_box != NULL) {
        lv_anim_delete(s_logo_box, NULL);
        lv_obj_set_style_opa(s_logo_box, pri_opa, LV_PART_MAIN);
    }
    if (s_qr_outer != NULL) {
        lv_obj_set_style_opa(s_qr_outer, pri_opa, LV_PART_MAIN);
    }
}
