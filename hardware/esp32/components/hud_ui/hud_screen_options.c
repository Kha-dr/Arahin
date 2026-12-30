#include "hud_ui_internal.h"
#include "map_store.h"

#include <stdio.h>

#define OPT_DEFAULT_ACCENT   0x38BDF8U
#define OPT_BORDER_UNSEL     0x334155U
#define OPT_TAP_FORGIVENESS_V  8
#define OPT_TAP_FORGIVENESS_H  16

typedef enum {
    OPT_ROW_TBT = 0,
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
    OPT_ROW_ENGINE,
#endif
    OPT_ROW_REROUTE,
    OPT_ROW_ZOOM,
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
    OPT_ROW_BRIGHTNESS,
#endif
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    OPT_ROW_THEME,
#endif
#if BOARD_DISP_CAN_ROTATE
    OPT_ROW_ROTATION,
#endif
    OPT_ROW_BLE,
    OPT_ROW_COUNT,
} opt_row_idx_t;

static const char *const s_row_titles[OPT_ROW_COUNT] = {
    "TBT DOCK",
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
    "STYLE",
#endif
#if (BOARD_DISPLAY_WIDTH < 180 || BOARD_DISPLAY_HEIGHT < 180)
    "RRT",
#else
    "REROUTE",
#endif
    "ZOOM",
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
    "BRIGHTNESS",
#endif
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    "THEME",
#endif
#if BOARD_DISP_CAN_ROTATE
    "ROTATION",
#endif
    "BLUETOOTH",
};

static const hud_option_action_t s_row_actions[OPT_ROW_COUNT] = {
    HUD_OPT_TOGGLE_TBT,
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
    HUD_OPT_TOGGLE_ENGINE,
#endif
    HUD_OPT_TOGGLE_REROUTE,
    HUD_OPT_STEP_ZOOM,
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
    HUD_OPT_STEP_BRIGHTNESS,
#endif
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    HUD_OPT_CYCLE_THEME,
#endif
#if BOARD_DISP_CAN_ROTATE
    HUD_OPT_STEP_ROTATION,
#endif
    HUD_OPT_DISCONNECT_BLE,
};

static lv_obj_t *s_root = NULL;
#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
static lv_obj_t *s_bezel_ring = NULL;
#endif
static lv_obj_t *s_title_label = NULL;
static lv_obj_t *s_rows[OPT_ROW_COUNT];
static lv_obj_t *s_title_labels[OPT_ROW_COUNT];
static lv_obj_t *s_val_labels[OPT_ROW_COUNT];
static lv_obj_t *s_scroll_up_line = NULL;
static lv_obj_t *s_scroll_dn_line = NULL;
static lv_point_precise_t s_scroll_up_pts[3];
static lv_point_precise_t s_scroll_dn_pts[3];
static lv_obj_t *s_ver_label = NULL;

/* Zero-heap static string buffers for row values */
static char s_val_bufs[OPT_ROW_COUNT][16] = {
    "ON",
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
    "MINIMAL",
#endif
    "AUTO",
    "2.0x",
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
    "50%",
#endif
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    "DEFAULT",
#endif
#if BOARD_DISP_CAN_ROTATE
    "0\xC2\xB0",
#endif
    "IDLE",
};
static char s_ver_buf[28];

static int s_selected_idx = 0;
static int s_scroll_top = 0;
static int32_t s_opt_area_top = 0;
static int32_t s_opt_row_h = 0;
static int32_t s_opt_row_gap = 0;
static int32_t s_opt_row_x = 0;
static int s_opt_visible_rows = 5;
static uint32_t s_accent_hex = OPT_DEFAULT_ACCENT;
static bool s_ble_connected = false;
static bool s_is_dimmed = false;

static bool s_cached_tbt = true;
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
static bool s_cached_flat_map = false;
#endif
static bool s_cached_auto_reroute = false;
static uint16_t s_cached_zoom_100 = 200U;
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
static uint8_t s_cached_brightness = 50U;
#endif
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
static char s_cached_theme[16] = "DEFAULT";
#endif
#if BOARD_DISP_CAN_ROTATE
static uint8_t s_cached_rot = 0U;
#endif
static bool s_cached_ble = false;
static bool s_values_dirty = false;

static void update_selection_styles(void)
{
    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        if (s_rows[i] == NULL) {
            continue;
        }
        if (i == s_selected_idx) {
            lv_obj_set_style_border_color(s_rows[i], lv_color_hex(s_accent_hex), LV_PART_MAIN);
            lv_obj_set_style_border_width(s_rows[i], 2, LV_PART_MAIN);
            lv_obj_set_style_bg_color(s_rows[i], lv_color_hex(HUD_COLOR_PILL_BG), LV_PART_MAIN);
            lv_obj_set_style_bg_opa(s_rows[i], LV_OPA_COVER, LV_PART_MAIN);
        } else {
            lv_obj_set_style_border_color(s_rows[i], lv_color_hex(OPT_BORDER_UNSEL), LV_PART_MAIN);
            lv_obj_set_style_border_width(s_rows[i], 1, LV_PART_MAIN);
            lv_obj_set_style_bg_opa(s_rows[i], LV_OPA_TRANSP, LV_PART_MAIN);
        }
        if (s_is_dimmed) {
            lv_obj_set_style_opa(s_rows[i], (i == s_selected_idx) ? LV_OPA_70 : LV_OPA_20, LV_PART_MAIN);
        }
    }
}

static void update_value_colors(void)
{
    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        if (s_val_labels[i] == NULL) {
            continue;
        }
        if (i == OPT_ROW_BLE) {
            uint32_t ble_col = s_ble_connected ? HUD_COLOR_AMBER : HUD_COLOR_PILL_DIM_TXT;
            lv_obj_set_style_text_color(s_val_labels[i], lv_color_hex(ble_col), LV_PART_MAIN);
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
        } else if (i == OPT_ROW_ENGINE) {
            uint32_t eng_col = map_store_is_ready() ? s_accent_hex : HUD_COLOR_PILL_DIM_TXT;
            lv_obj_set_style_text_color(s_val_labels[i], lv_color_hex(eng_col), LV_PART_MAIN);
#endif
        } else if (i == OPT_ROW_REROUTE) {
            uint32_t rrt_col = s_cached_auto_reroute ? s_accent_hex : HUD_COLOR_AMBER;
            lv_obj_set_style_text_color(s_val_labels[i], lv_color_hex(rrt_col), LV_PART_MAIN);
        } else {
            lv_obj_set_style_text_color(s_val_labels[i], lv_color_hex(s_accent_hex), LV_PART_MAIN);
        }
    }
}

static void update_footer_label(void)
{
    if (s_scroll_up_line != NULL) {
        if (s_scroll_top > 0) {
            lv_obj_remove_flag(s_scroll_up_line, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_scroll_up_line, LV_OBJ_FLAG_HIDDEN);
        }
    }
    if (s_scroll_dn_line != NULL) {
        if ((s_scroll_top + s_opt_visible_rows) < OPT_ROW_COUNT) {
            lv_obj_remove_flag(s_scroll_dn_line, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_scroll_dn_line, LV_OBJ_FLAG_HIDDEN);
        }
    }
}

static void update_window_layout(void)
{
    int max_top = (OPT_ROW_COUNT > s_opt_visible_rows) ? (OPT_ROW_COUNT - s_opt_visible_rows) : 0;
    if (s_selected_idx < s_scroll_top) {
        s_scroll_top = s_selected_idx;
    } else if (s_selected_idx >= (s_scroll_top + s_opt_visible_rows)) {
        s_scroll_top = s_selected_idx - s_opt_visible_rows + 1;
    }
    if (s_scroll_top < 0) {
        s_scroll_top = 0;
    } else if (s_scroll_top > max_top) {
        s_scroll_top = max_top;
    }

    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        if (s_rows[i] == NULL) {
            continue;
        }
        int slot = i - s_scroll_top;
        if (slot >= 0 && slot < s_opt_visible_rows) {
            int32_t row_y = s_opt_area_top + (slot * (s_opt_row_h + s_opt_row_gap));
            lv_obj_set_pos(s_rows[i], s_opt_row_x, row_y);
            lv_obj_remove_flag(s_rows[i], LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_rows[i], LV_OBJ_FLAG_HIDDEN);
        }
    }
}

lv_obj_t *hud_screen_options_create(lv_obj_t *parent, const hud_theme_palette_t *theme)
{
    s_accent_hex = (theme != NULL) ? theme->accent_hex : OPT_DEFAULT_ACCENT;
    s_selected_idx = 0;
    s_scroll_top = 0;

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

#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    s_bezel_ring = lv_obj_create(s_root);
    lv_obj_set_size(s_bezel_ring, HUD_MIN_DIM - 2, HUD_MIN_DIM - 2);
    lv_obj_set_style_radius(s_bezel_ring, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_bezel_ring, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_bezel_ring, HUD_BEZEL_STROKE_W, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_bezel_ring, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_bezel_ring, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_bezel_ring, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_bezel_ring, LV_ALIGN_CENTER, 0, 0);
#endif

    s_title_label = lv_label_create(s_root);
    lv_label_set_text_static(s_title_label, "OPTIONS");
    lv_obj_set_style_text_font(s_title_label, HUD_FONT_DIST, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_title_label, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    lv_obj_align(s_title_label, LV_ALIGN_CENTER, 0, ((HUD_H * 10) / 100) - HUD_CY);

    s_opt_visible_rows = (HUD_MIN_DIM >= 320) ? 6 : ((HUD_MIN_DIM >= 180) ? 4 : 3);
    if (s_opt_visible_rows > OPT_ROW_COUNT) {
        s_opt_visible_rows = OPT_ROW_COUNT;
    }

    const int32_t row_w = (HUD_W * 70) / 100;
    const int32_t area_top = (HUD_H * 18) / 100;
    const int32_t area_bot = (HUD_H * 77) / 100;
    const int32_t row_gap = (HUD_MIN_DIM >= 360) ? 6 : 2;
    const int32_t row_h = ((area_bot - area_top) - ((s_opt_visible_rows - 1) * row_gap)) / s_opt_visible_rows;
    const int32_t row_x = (HUD_W - row_w) / 2;
    const int32_t radius = HUD_SCALE(7);
    const int32_t pad_h = HUD_SCALE(9);

    s_opt_area_top = area_top;
    s_opt_row_h = row_h;
    s_opt_row_gap = row_gap;
    s_opt_row_x = row_x;

    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        lv_obj_t *row = lv_obj_create(s_root);
        lv_obj_set_pos(row, row_x, area_top);
        lv_obj_set_size(row, row_w, row_h);
        lv_obj_set_style_radius(row, radius, LV_PART_MAIN);
        lv_obj_set_style_pad_left(row, pad_h, LV_PART_MAIN);
        lv_obj_set_style_pad_right(row, pad_h, LV_PART_MAIN);
        lv_obj_set_style_pad_top(row, 0, LV_PART_MAIN);
        lv_obj_set_style_pad_bottom(row, 0, LV_PART_MAIN);
        lv_obj_remove_flag(row, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
        lv_obj_set_scrollbar_mode(row, LV_SCROLLBAR_MODE_OFF);
        s_rows[i] = row;

        lv_obj_t *title_lbl = lv_label_create(row);
        lv_label_set_text_static(title_lbl, s_row_titles[i]);
        lv_obj_set_style_text_font(title_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
        lv_obj_set_style_text_color(title_lbl, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
        lv_obj_align(title_lbl, LV_ALIGN_LEFT_MID, 0, 0);
        s_title_labels[i] = title_lbl;

        lv_obj_t *val_lbl = lv_label_create(row);
        lv_label_set_text_static(val_lbl, s_val_bufs[i]);
        lv_obj_set_style_text_font(val_lbl, HUD_FONT_ROAD, LV_PART_MAIN);
        lv_obj_align(val_lbl, LV_ALIGN_RIGHT_MID, 0, 0);
        s_val_labels[i] = val_lbl;
    }

    /* Crisp vector scroll chevrons (up above list, down above version label) */
    const int32_t chev_w = (HUD_MIN_DIM >= 360) ? 16 : 10;
    const int32_t chev_h = (HUD_MIN_DIM >= 360) ? 7 : 4;
    const int32_t chev_stroke = (HUD_MIN_DIM >= 360) ? 3 : 2;
    const int32_t chev_pad = chev_stroke + 1;

    s_scroll_up_pts[0].x = (lv_value_precise_t)chev_pad;
    s_scroll_up_pts[0].y = (lv_value_precise_t)(chev_pad + chev_h);
    s_scroll_up_pts[1].x = (lv_value_precise_t)(chev_pad + (chev_w / 2));
    s_scroll_up_pts[1].y = (lv_value_precise_t)chev_pad;
    s_scroll_up_pts[2].x = (lv_value_precise_t)(chev_pad + chev_w);
    s_scroll_up_pts[2].y = (lv_value_precise_t)(chev_pad + chev_h);

    s_scroll_up_line = lv_line_create(s_root);
    lv_line_set_points(s_scroll_up_line, s_scroll_up_pts, 3U);
    lv_obj_set_style_line_color(s_scroll_up_line, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    lv_obj_set_style_line_width(s_scroll_up_line, chev_stroke, LV_PART_MAIN);
    lv_obj_set_style_line_rounded(s_scroll_up_line, true, LV_PART_MAIN);
    lv_obj_remove_flag(s_scroll_up_line, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_pos(s_scroll_up_line, HUD_CX - ((chev_w / 2) + chev_pad),
                   area_top - chev_h - (chev_pad * 2) - 2);

    s_scroll_dn_pts[0].x = (lv_value_precise_t)chev_pad;
    s_scroll_dn_pts[0].y = (lv_value_precise_t)chev_pad;
    s_scroll_dn_pts[1].x = (lv_value_precise_t)(chev_pad + (chev_w / 2));
    s_scroll_dn_pts[1].y = (lv_value_precise_t)(chev_pad + chev_h);
    s_scroll_dn_pts[2].x = (lv_value_precise_t)(chev_pad + chev_w);
    s_scroll_dn_pts[2].y = (lv_value_precise_t)chev_pad;

    s_scroll_dn_line = lv_line_create(s_root);
    lv_line_set_points(s_scroll_dn_line, s_scroll_dn_pts, 3U);
    lv_obj_set_style_line_color(s_scroll_dn_line, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    lv_obj_set_style_line_width(s_scroll_dn_line, chev_stroke, LV_PART_MAIN);
    lv_obj_set_style_line_rounded(s_scroll_dn_line, true, LV_PART_MAIN);
    lv_obj_remove_flag(s_scroll_dn_line, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_pos(s_scroll_dn_line, HUD_CX - ((chev_w / 2) + chev_pad), area_bot + 6);

    snprintf(s_ver_buf, sizeof(s_ver_buf), "v%u.%u.%u",
             (unsigned)FW_MAJ, (unsigned)FW_MIN, (unsigned)FW_PAT);
    s_ver_label = lv_label_create(s_root);
    lv_label_set_text_static(s_ver_label, s_ver_buf);
    lv_obj_set_style_text_font(s_ver_label, (HUD_MIN_DIM >= 360) ? &hud_font_barlow_18 : LV_FONT_DEFAULT, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_ver_label, lv_color_hex(0x64748BU), LV_PART_MAIN);
    lv_obj_align(s_ver_label, LV_ALIGN_BOTTOM_MID, 0, -(HUD_H * 7) / 100);

    update_window_layout();
    update_footer_label();
    update_selection_styles();
    update_value_colors();
    lv_obj_update_layout(s_root);

    return s_root;
}

static void apply_options_values(void)
{
#if BOARD_DISP_CAN_ROTATE
    static const uint16_t k_rot_deg[4] = { 0U, 90U, 180U, 270U };
    uint16_t deg = k_rot_deg[s_cached_rot & 0x03U];
#endif

    s_ble_connected = s_cached_ble;

    snprintf(s_val_bufs[OPT_ROW_TBT], sizeof(s_val_bufs[OPT_ROW_TBT]), "%s", s_cached_tbt ? "ON" : "OFF");
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
    snprintf(s_val_bufs[OPT_ROW_ENGINE], sizeof(s_val_bufs[OPT_ROW_ENGINE]), "%s",
             map_store_is_ready() ? (s_cached_flat_map ? "ROAD MAP" : "MINIMAL") : "NO MAP");
#endif
    snprintf(s_val_bufs[OPT_ROW_REROUTE], sizeof(s_val_bufs[OPT_ROW_REROUTE]), "%s",
             s_cached_auto_reroute ? "AUTO" : "HOLD");
    snprintf(s_val_bufs[OPT_ROW_ZOOM], sizeof(s_val_bufs[OPT_ROW_ZOOM]), "%u.%ux",
             (unsigned)(s_cached_zoom_100 / 100U), (unsigned)((s_cached_zoom_100 % 100U) / 10U));
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
    snprintf(s_val_bufs[OPT_ROW_BRIGHTNESS], sizeof(s_val_bufs[OPT_ROW_BRIGHTNESS]), "%u%%", (unsigned)s_cached_brightness);
#endif
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    snprintf(s_val_bufs[OPT_ROW_THEME], sizeof(s_val_bufs[OPT_ROW_THEME]), "%s", s_cached_theme);
#endif
#if BOARD_DISP_CAN_ROTATE
    snprintf(s_val_bufs[OPT_ROW_ROTATION], sizeof(s_val_bufs[OPT_ROW_ROTATION]), "%u\xC2\xB0", (unsigned)deg);
#endif
    snprintf(s_val_bufs[OPT_ROW_BLE], sizeof(s_val_bufs[OPT_ROW_BLE]), "%s", s_cached_ble ? "DISCONN" : "IDLE");

    s_values_dirty = false;

    if (s_root == NULL) {
        return;
    }

    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        if (s_val_labels[i] != NULL) {
            lv_label_set_text_static(s_val_labels[i], s_val_bufs[i]);
        }
    }
    update_value_colors();
}

void hud_screen_options_sync_values(bool tbt_on, uint8_t brightness_pct, const char *theme_name, uint8_t rot_idx, bool ble_connected)
{
    s_cached_tbt = tbt_on;
#if BOARD_DISP_BRIGHTNESS_STEPS > 0
    if (brightness_pct > 100U) {
        brightness_pct = 100U;
    }
    s_cached_brightness = brightness_pct;
#else
    (void)brightness_pct;
#endif

#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    const char *tname = (theme_name != NULL && theme_name[0] != '\0') ? theme_name : "DEFAULT";
    size_t i = 0U;
    while (i < (sizeof(s_cached_theme) - 1U) && tname[i] != '\0') {
        s_cached_theme[i] = tname[i];
        i++;
    }
    s_cached_theme[i] = '\0';
#else
    (void)theme_name;
#endif

#if BOARD_DISP_CAN_ROTATE
    s_cached_rot = rot_idx;
#else
    (void)rot_idx;
#endif
    s_cached_ble = ble_connected;

    if (s_root != NULL && lv_obj_has_flag(s_root, LV_OBJ_FLAG_HIDDEN)) {
        s_values_dirty = true;
        return;
    }

    apply_options_values();
}

void hud_screen_options_set_engine_label(bool flat_map)
{
#if (BOARD_HAS_SDCARD || BOARD_HAS_FLASH_STORAGE)
    s_cached_flat_map = flat_map;

    if (s_root != NULL && lv_obj_has_flag(s_root, LV_OBJ_FLAG_HIDDEN)) {
        s_values_dirty = true;
        return;
    }

    apply_options_values();
#else
    (void)flat_map;
#endif
}

void hud_screen_options_set_reroute_label(bool auto_mode)
{
    s_cached_auto_reroute = auto_mode;

    if (s_root != NULL && lv_obj_has_flag(s_root, LV_OBJ_FLAG_HIDDEN)) {
        s_values_dirty = true;
        return;
    }

    apply_options_values();
}

void hud_screen_options_set_zoom_label(uint16_t scale_100)
{
    s_cached_zoom_100 = scale_100;
    snprintf(s_val_bufs[OPT_ROW_ZOOM], sizeof(s_val_bufs[OPT_ROW_ZOOM]), "%u.%ux",
             (unsigned)(scale_100 / 100U), (unsigned)((scale_100 % 100U) / 10U));

    if (s_val_labels[OPT_ROW_ZOOM] != NULL) {
        lv_label_set_text_static(s_val_labels[OPT_ROW_ZOOM], s_val_bufs[OPT_ROW_ZOOM]);
    }
}

void hud_screen_options_flush_if_dirty(void)
{
    if (!s_values_dirty || s_root == NULL || lv_obj_has_flag(s_root, LV_OBJ_FLAG_HIDDEN)) {
        return;
    }

    apply_options_values();
}

void hud_screen_options_apply_theme(const hud_theme_palette_t *theme)
{
    if (theme == NULL) {
        return;
    }

    s_accent_hex = theme->accent_hex;

    if (s_root == NULL) {
        return;
    }

#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    }
#endif

    if (s_title_label != NULL) {
        lv_obj_set_style_text_color(s_title_label, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    }
    if (s_scroll_up_line != NULL) {
        lv_obj_set_style_line_color(s_scroll_up_line, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    }
    if (s_scroll_dn_line != NULL) {
        lv_obj_set_style_line_color(s_scroll_dn_line, lv_color_hex(s_accent_hex), LV_PART_MAIN);
    }

    update_selection_styles();
    update_value_colors();
}

#if HUD_ANIM_ENABLED
static void opt_anim_y_cb(void *obj, int32_t val)
{
    lv_obj_set_style_translate_y((lv_obj_t *)obj, val, LV_PART_MAIN);
}

static void opt_anim_x_cb(void *obj, int32_t val)
{
    lv_obj_set_style_translate_x((lv_obj_t *)obj, val, LV_PART_MAIN);
}

static void opt_anim_opa_cb(void *obj, int32_t val)
{
    lv_obj_set_style_opa((lv_obj_t *)obj, (lv_opa_t)val, LV_PART_MAIN);
}

static void opt_play_enter_item(lv_obj_t *obj, int32_t offset_y, uint32_t delay_ms)
{
    if (obj == NULL) {
        return;
    }

    lv_anim_delete(obj, NULL);
    lv_obj_set_style_translate_y(obj, offset_y, LV_PART_MAIN);
    lv_obj_set_style_opa(obj, 0, LV_PART_MAIN);

    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, obj);
    lv_anim_set_exec_cb(&a, opt_anim_y_cb);
    lv_anim_set_values(&a, offset_y, 0);
    lv_anim_set_delay(&a, delay_ms);
    lv_anim_set_duration(&a, 170U);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);

    lv_anim_init(&a);
    lv_anim_set_var(&a, obj);
    lv_anim_set_exec_cb(&a, opt_anim_opa_cb);
    lv_anim_set_values(&a, 0, 255);
    lv_anim_set_delay(&a, delay_ms);
    lv_anim_set_duration(&a, 150U);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
}
#endif

static void opt_nudge_row_val(int idx)
{
#if HUD_ANIM_ENABLED
    if (idx < 0 || idx >= OPT_ROW_COUNT || s_val_labels[idx] == NULL) {
        return;
    }

    lv_obj_t *lbl = s_val_labels[idx];
    int32_t offset_x = HUD_SCALE(8);
    lv_anim_delete(lbl, NULL);
    lv_obj_set_style_translate_x(lbl, offset_x, LV_PART_MAIN);

    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, lbl);
    lv_anim_set_exec_cb(&a, opt_anim_x_cb);
    lv_anim_set_values(&a, offset_x, 0);
    lv_anim_set_duration(&a, 120U);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
#else
    (void)idx;
#endif
}

void hud_screen_options_move(int delta)
{
    int next = (s_selected_idx + delta) % OPT_ROW_COUNT;
    if (next < 0) {
        next += OPT_ROW_COUNT;
    }
    s_selected_idx = next;
    update_window_layout();
    update_footer_label();
    update_selection_styles();
}

hud_option_action_t hud_screen_options_activate(void)
{
    if (s_selected_idx < 0 || s_selected_idx >= OPT_ROW_COUNT) {
        return HUD_OPT_NONE;
    }
    hud_option_action_t action = s_row_actions[s_selected_idx];
    if (action != HUD_OPT_NONE) {
        opt_nudge_row_val(s_selected_idx);
    }
    return action;
}

hud_option_action_t hud_screen_options_tap(int32_t x, int32_t y)
{
    if (s_root == NULL) {
        return HUD_OPT_NONE;
    }

    /* Check exact hit first, then +/-8px vertical and +/-16px horizontal forgiveness */
    for (int pass = 0; pass < 2; pass++) {
        int32_t vpad = (pass == 0) ? 0 : OPT_TAP_FORGIVENESS_V;
        int32_t hpad = (pass == 0) ? 0 : OPT_TAP_FORGIVENESS_H;
        for (int i = 0; i < OPT_ROW_COUNT; i++) {
            lv_area_t a;
            if (s_rows[i] == NULL || lv_obj_has_flag(s_rows[i], LV_OBJ_FLAG_HIDDEN)) {
                continue;
            }
            lv_obj_get_coords(s_rows[i], &a);
            if (x >= (a.x1 - hpad) && x <= (a.x2 + hpad) &&
                y >= (a.y1 - vpad) && y <= (a.y2 + vpad)) {
                s_selected_idx = i;
                update_footer_label();
                update_selection_styles();
                return hud_screen_options_activate();
            }
        }
    }

    return HUD_OPT_NONE;
}

void hud_screen_options_set_dimmed(bool dimmed)
{
    s_is_dimmed = dimmed;
    if (s_root == NULL) {
        return;
    }

    lv_opa_t sec_opa = dimmed ? LV_OPA_20 : LV_OPA_COVER;
    lv_opa_t sel_opa = dimmed ? LV_OPA_70 : LV_OPA_COVER;

#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_opa(s_bezel_ring, sec_opa, LV_PART_MAIN);
    }
#endif
    if (s_title_label != NULL) {
        lv_anim_delete(s_title_label, NULL);
        lv_obj_set_style_translate_y(s_title_label, 0, LV_PART_MAIN);
        lv_obj_set_style_opa(s_title_label, sec_opa, LV_PART_MAIN);
    }
    if (s_scroll_up_line != NULL) {
        lv_obj_set_style_opa(s_scroll_up_line, sec_opa, LV_PART_MAIN);
    }
    if (s_scroll_dn_line != NULL) {
        lv_obj_set_style_opa(s_scroll_dn_line, sec_opa, LV_PART_MAIN);
    }
    if (s_ver_label != NULL) {
        lv_obj_set_style_opa(s_ver_label, sec_opa, LV_PART_MAIN);
    }
    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        if (s_rows[i] != NULL) {
            lv_anim_delete(s_rows[i], NULL);
            lv_obj_set_style_translate_y(s_rows[i], 0, LV_PART_MAIN);
            lv_obj_set_style_opa(s_rows[i], (i == s_selected_idx) ? sel_opa : sec_opa, LV_PART_MAIN);
        }
    }
    update_window_layout();
    update_footer_label();
}

void hud_screen_options_play_enter_anim(int dir)
{
#if !HUD_ANIM_ENABLED
    (void)dir;
    return;
#else
    if (s_root == NULL) {
        return;
    }

    int32_t offset_y = (dir < 0) ? -HUD_SCALE(18) : HUD_SCALE(18);
    opt_play_enter_item(s_title_label, offset_y, 0U);
    int slot = 0;
    for (int i = s_scroll_top; i < OPT_ROW_COUNT && slot < s_opt_visible_rows; i++, slot++) {
        opt_play_enter_item(s_rows[i], offset_y, (uint32_t)slot * 20U);
    }
#endif
}
