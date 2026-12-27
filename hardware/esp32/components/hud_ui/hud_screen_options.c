#include "hud_ui_internal.h"

#include <stdio.h>

#define OPT_ROW_COUNT        6
#define OPT_DEFAULT_ACCENT   0x38BDF8U
#define OPT_BORDER_UNSEL     0x334155U
#define OPT_TAP_FORGIVENESS_V  8
#define OPT_TAP_FORGIVENESS_H  16

typedef enum {
    OPT_ROW_TBT = 0,
    OPT_ROW_BRIGHTNESS,
    OPT_ROW_THEME,
    OPT_ROW_ROTATION,
    OPT_ROW_BLE,
    OPT_ROW_ABOUT,
} opt_row_idx_t;

static const char *const s_row_titles[OPT_ROW_COUNT] = {
    "TBT DOCK",
    "BRIGHTNESS",
    "THEME",
    "ROTATION",
    "BLE LINK",
    "ABOUT",
};

static const hud_option_action_t s_row_actions[OPT_ROW_COUNT] = {
    HUD_OPT_TOGGLE_TBT,
    HUD_OPT_STEP_BRIGHTNESS,
    HUD_OPT_CYCLE_THEME,
    HUD_OPT_STEP_ROTATION,
    HUD_OPT_DISCONNECT_BLE,
    HUD_OPT_ABOUT,
};

static lv_obj_t *s_root = NULL;
#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
static lv_obj_t *s_bezel_ring = NULL;
#endif
static lv_obj_t *s_title_label = NULL;
static lv_obj_t *s_rows[OPT_ROW_COUNT];
static lv_obj_t *s_title_labels[OPT_ROW_COUNT];
static lv_obj_t *s_val_labels[OPT_ROW_COUNT];

/* Zero-heap static string buffers for row values */
static char s_val_bufs[OPT_ROW_COUNT][16] = {
    "ON",
    "80%",
    "WHITE",
    "0\xC2\xB0",
    "IDLE",
    "v1.0.0",
};

static int s_selected_idx = 0;
static uint32_t s_accent_hex = OPT_DEFAULT_ACCENT;
static bool s_ble_connected = false;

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
        } else {
            lv_obj_set_style_text_color(s_val_labels[i], lv_color_hex(s_accent_hex), LV_PART_MAIN);
        }
    }
}

lv_obj_t *hud_screen_options_create(lv_obj_t *parent, const hud_theme_palette_t *theme)
{
    s_accent_hex = (theme != NULL) ? theme->accent_hex : OPT_DEFAULT_ACCENT;
    s_selected_idx = 0;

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
    lv_obj_align(s_title_label, LV_ALIGN_CENTER, 0, ((HUD_H * 11) / 100) - HUD_CY);

    const int32_t row_w = (HUD_W * 68) / 100;
    const int32_t area_top = (HUD_H * 22) / 100;
    const int32_t area_bot = (HUD_H * 82) / 100;
    const int32_t row_gap = (HUD_MIN_DIM >= 360) ? 6 : 2;
    const int32_t row_h = ((area_bot - area_top) - ((OPT_ROW_COUNT - 1) * row_gap)) / OPT_ROW_COUNT;
    const int32_t row_x = (HUD_W - row_w) / 2;
    const int32_t radius = HUD_SCALE(6);
    const int32_t pad_h = HUD_SCALE(6);

    for (int i = 0; i < OPT_ROW_COUNT; i++) {
        int32_t row_y = area_top + (i * (row_h + row_gap));

        lv_obj_t *row = lv_obj_create(s_root);
        lv_obj_set_pos(row, row_x, row_y);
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

    update_selection_styles();
    update_value_colors();
    lv_obj_update_layout(s_root);

    return s_root;
}

void hud_screen_options_sync_values(bool tbt_on, uint8_t brightness_pct, const char *theme_name, uint8_t rot_idx, bool ble_connected)
{
    static const uint16_t k_rot_deg[4] = { 0U, 90U, 180U, 270U };

    if (brightness_pct > 100U) {
        brightness_pct = 100U;
    }

    const char *tname = (theme_name != NULL && theme_name[0] != '\0') ? theme_name : "WHITE";
    uint16_t deg = k_rot_deg[rot_idx & 0x03U];
    s_ble_connected = ble_connected;

    snprintf(s_val_bufs[OPT_ROW_TBT], sizeof(s_val_bufs[OPT_ROW_TBT]), "%s", tbt_on ? "ON" : "OFF");
    snprintf(s_val_bufs[OPT_ROW_BRIGHTNESS], sizeof(s_val_bufs[OPT_ROW_BRIGHTNESS]), "%u%%", (unsigned)brightness_pct);
    snprintf(s_val_bufs[OPT_ROW_THEME], sizeof(s_val_bufs[OPT_ROW_THEME]), "%s", tname);
    snprintf(s_val_bufs[OPT_ROW_ROTATION], sizeof(s_val_bufs[OPT_ROW_ROTATION]), "%u\xC2\xB0", (unsigned)deg);
    snprintf(s_val_bufs[OPT_ROW_BLE], sizeof(s_val_bufs[OPT_ROW_BLE]), "%s", ble_connected ? "DISCONN" : "IDLE");

    if (s_root == NULL) {
        return;
    }

    for (int i = 0; i < OPT_ROW_ABOUT; i++) {
        if (s_val_labels[i] != NULL) {
            lv_label_set_text_static(s_val_labels[i], s_val_bufs[i]);
        }
    }
    update_value_colors();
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

    update_selection_styles();
    update_value_colors();
}

void hud_screen_options_move(int delta)
{
    int next = (s_selected_idx + delta) % OPT_ROW_COUNT;
    if (next < 0) {
        next += OPT_ROW_COUNT;
    }
    s_selected_idx = next;
    update_selection_styles();
}

hud_option_action_t hud_screen_options_activate(void)
{
    if (s_selected_idx < 0 || s_selected_idx >= OPT_ROW_COUNT) {
        return HUD_OPT_NONE;
    }
    return s_row_actions[s_selected_idx];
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
            if (s_rows[i] == NULL) {
                continue;
            }
            lv_obj_get_coords(s_rows[i], &a);
            if (x >= (a.x1 - hpad) && x <= (a.x2 + hpad) &&
                y >= (a.y1 - vpad) && y <= (a.y2 + vpad)) {
                s_selected_idx = i;
                update_selection_styles();
                return s_row_actions[i];
            }
        }
    }

    return HUD_OPT_NONE;
}
