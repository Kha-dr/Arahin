#include "hud_ui.h"
#include "hud_ui_internal.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "board_config.h"
#include "esp_log.h"
#include "esp_lvgl_port.h"
#include "esp_timer.h"

static const char *TAG = "hud_ui";

/* -------------------------------------------------------------------------- */
/* HUD Screen-1 Layout Constants                                              */
/* -------------------------------------------------------------------------- */

#define HUD_TBT_DOCK_MIN_H  ((HUD_H * 24) / 100)
#define HUD_TBT_ROAD_W      ((HUD_W * 62) / 100)
#define HUD_STATUS_TOP_Y    ((HUD_H * 7) / 100)

#define HUD_DEFAULT_ROAD_BASE_PX 10U
#define HUD_MAX_LANE_ARROWS      8U
#define HUD_THEME_COUNT          5U
#define HUD_TURN_NOW_METERS      25U
#define HUD_TOAST_DURATION_MS    1800U
#define HUD_LOOKAHEAD_TIMEOUT_MS 8000U

static const hud_theme_palette_t s_themes[HUD_THEME_COUNT] = {
    /* 0x01 Classic White */
    { "WHITE",   0xFFFFFFU, 0x38BDF8U, 0x64748BU, 0xFFFFFFU },
    /* 0x02 Fighter-Jet Cyan */
    { "CYAN",    0x00F5FFU, 0x00F5FFU, 0x0E7490U, 0x00F5FFU },
    /* 0x03 High-Vis Amber */
    { "AMBER",   0xFFB703U, 0xFFB703U, 0xB45309U, 0xFFB703U },
    /* 0x04 Matrix Emerald */
    { "EMERALD", 0x10B981U, 0x10B981U, 0x047857U, 0x10B981U },
    /* 0x05 OLED Monochrome */
    { "MONO",    0xE2E8F0U, 0x94A3B8U, 0x475569U, 0xE2E8F0U },
};

/* -------------------------------------------------------------------------- */
/* Static UI State & Zero-Heap Point/String Buffers                           */
/* -------------------------------------------------------------------------- */

static bool s_initialized = false;
static uint8_t s_theme_idx = 0U; /* Default: Classic White (matches HudCanvas.svelte) */
static uint8_t s_road_width_base = HUD_DEFAULT_ROAD_BASE_PX;
static uint8_t s_rider_y_240 = 154U;
static uint8_t s_arrow_size_base = 14U;
static bool s_show_ghost_roads = true;
static uint8_t s_ghost_style = 0U; /* 0=solid, 1=outline, 2=dashed */
static bool s_is_3d = true;
static uint16_t s_heading_deg = 0U;
static uint8_t s_ghost_count = 0U;
static uint8_t s_route_count = 0U;
static bool s_ble_connected = false;
static bool s_tbt_user_hidden = false;
static bool s_tbt_data_active = false;
static bool s_turn_now = false;
static uint8_t s_last_lane_mask = 0U;
static int s_look_ahead_step = 0;
static bool s_look_ahead_active = false;
static bool s_toast_active = false;

static hud_screen_t s_active_screen = HUD_SCREEN_STANDBY;
static uint8_t s_brightness_pct = 80U;
static uint8_t s_rot_idx = 0U;
static uint8_t s_nav_mode = ARAHIN_NAV_MODE_ROUTE;
static uint16_t s_compass_dest_bearing = 0U;
static uint16_t s_compass_dest_dist_m = 0U;

static lv_area_t s_prev_route_bbox;
static lv_area_t s_prev_ghost_bbox;
static bool s_has_prev_route_bbox = false;
static bool s_has_prev_ghost_bbox = false;

static bool s_last_tbt_active = false;
static uint8_t s_last_tbt_opcode = 0xFFU;
static uint16_t s_last_tbt_dist_m = 0xFFFFU;
static bool s_last_turn_now = false;
static char s_last_road_name[ARAHIN_MAX_ROAD_NAME_LEN];

static int64_t s_perf_window_us = 0;
static uint32_t s_perf_ble_frames = 0U;
static uint32_t s_perf_draw_frames = 0U;
static uint64_t s_perf_draw_us_acc = 0U;

static lv_point_precise_t s_route_pts[ARAHIN_MAX_VECTOR_POINTS];
static lv_point_precise_t s_branch_pts[ARAHIN_MAX_INTERSECTIONS][2];
static lv_point_precise_t s_maneuver_pts[10];
static lv_point_precise_t s_maneuver_pts2[6];
static lv_point_precise_t s_lane_pts[HUD_MAX_LANE_ARROWS][5];

static char s_dist_buf[24];
static char s_road_buf[ARAHIN_MAX_ROAD_NAME_LEN];
static char s_status_buf[40];
static char s_toast_buf[40];

/* Persistent Screen & HUD Objects */
static lv_obj_t *s_screen_nav = NULL;
static lv_obj_t *s_screen_dash = NULL;
static lv_obj_t *s_screen_options = NULL;
static lv_obj_t *s_screen_standby = NULL;
static lv_obj_t *s_screen_ota = NULL;

static lv_obj_t *s_bg_overlay = NULL;
static lv_obj_t *s_bezel_ring = NULL;
static lv_obj_t *s_range_ring_inner = NULL;
static lv_obj_t *s_range_ring_outer = NULL;
static lv_obj_t *s_map_clip = NULL;
static lv_obj_t *s_ghost_overlay = NULL;
static lv_obj_t *s_route_overlay = NULL;
static lv_obj_t *s_compass_overlay = NULL;
static lv_obj_t *s_ticks_overlay = NULL;
static lv_obj_t *s_lbl_n = NULL;
static lv_obj_t *s_lbl_e = NULL;
static lv_obj_t *s_lbl_s = NULL;
static lv_obj_t *s_lbl_w = NULL;
static lv_obj_t *s_chevron_obj = NULL;

/* Top-center Status / Look-Ahead / Toast Pill */
static lv_obj_t *s_status_pill = NULL;
static lv_obj_t *s_status_dot = NULL;
static lv_obj_t *s_status_label = NULL;

/* Unified Full-Width Bottom TBT Dock */
static lv_obj_t *s_tbt_dock = NULL;
static lv_obj_t *s_road_label = NULL;
static lv_obj_t *s_maneuver_line = NULL;
static lv_obj_t *s_maneuver_line2 = NULL;
static lv_obj_t *s_dist_label = NULL;
static lv_obj_t *s_lane_pill = NULL;
static lv_obj_t *s_lane_slots[HUD_MAX_LANE_ARROWS];
static lv_obj_t *s_lane_lines[HUD_MAX_LANE_ARROWS];

/* Static-lifetime timers (created once in init, paused/reset without alloc) */
static lv_timer_t *s_toast_timer = NULL;
static lv_timer_t *s_look_ahead_timer = NULL;

/* -------------------------------------------------------------------------- */
/* Coordinate & Geometry Helpers                                              */
/* -------------------------------------------------------------------------- */

static inline void set_pt(lv_point_precise_t *dst, int32_t x, int32_t y)
{
    dst->x = (lv_value_precise_t)x;
    dst->y = (lv_value_precise_t)y;
}

static inline int32_t map_coord_x(uint8_t vx)
{
    return ((int32_t)vx * HUD_W) / 240;
}

static inline int32_t map_coord_y(uint8_t vy)
{
    return ((int32_t)vy * HUD_H) / 240;
}

static int32_t get_scaled_road_width(void)
{
    int32_t w = HUD_SCALE((int32_t)s_road_width_base);
    if (w < 3) {
        w = 3;
    } else if (w > 48) {
        w = 48;
    }
    return w;
}

static const char *maneuver_standby_label(void)
{
    return "ARAHIN HUD";
}

static inline lv_opa_t apply_3d_horizon_fade(lv_opa_t opa, int32_t my, int32_t horizon_h)
{
    if (!s_is_3d || my >= horizon_h) {
        return opa;
    }
    if (my <= 0) {
        return 0;
    }
    int32_t faded = ((int32_t)opa * my) / horizon_h;
    return (faded < 10) ? 0 : (lv_opa_t)faded;
}

static void invalidate_overlay_bbox(lv_obj_t *overlay,
                                    lv_area_t *prev_bbox,
                                    bool *has_prev,
                                    const lv_area_t *curr_bbox,
                                    bool has_curr)
{
    if (*has_prev || has_curr) {
        lv_area_t dirty;
        if (*has_prev && has_curr) {
            dirty.x1 = LV_MIN(prev_bbox->x1, curr_bbox->x1);
            dirty.y1 = LV_MIN(prev_bbox->y1, curr_bbox->y1);
            dirty.x2 = LV_MAX(prev_bbox->x2, curr_bbox->x2);
            dirty.y2 = LV_MAX(prev_bbox->y2, curr_bbox->y2);
        } else if (*has_prev) {
            dirty = *prev_bbox;
        } else {
            dirty = *curr_bbox;
        }

        if (dirty.x1 < 0) {
            dirty.x1 = 0;
        }
        if (dirty.y1 < 0) {
            dirty.y1 = 0;
        }
        if (dirty.x2 >= HUD_W) {
            dirty.x2 = HUD_W - 1;
        }
        if (dirty.y2 >= HUD_H) {
            dirty.y2 = HUD_H - 1;
        }

        if (overlay != NULL && dirty.x1 <= dirty.x2 && dirty.y1 <= dirty.y2) {
            lv_obj_invalidate_area(overlay, &dirty);
        }
    }

    *has_prev = has_curr;
    if (has_curr) {
        *prev_bbox = *curr_bbox;
    }
}

/* -------------------------------------------------------------------------- */
/* Custom Draw Callbacks (Bezel, Range Rings, Compass Ticks, Vehicle Chevron) */
/* -------------------------------------------------------------------------- */

static void bg_draw_event_cb(lv_event_t *e)
{
    /* Pure black AMOLED background — zero full-screen arc redraw overhead */
    (void)e;
}

static void ghost_draw_event_cb(lv_event_t *e)
{
    if (!s_show_ghost_roads || s_ghost_count == 0U) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    int32_t road_w = get_scaled_road_width();
    int32_t ghost_w = (road_w * 3) / 4;
    if (ghost_w < 3) {
        ghost_w = 3;
    }
    int32_t dashed_w = (road_w * 45) / 100;
    if (dashed_w < 3) {
        dashed_w = 3;
    }
    int32_t inner_w = ghost_w - 4;
    if (inner_w < 2) {
        inner_w = 2;
    }

    /* 6-step smooth linear tip fade from junction anchor (86%) -> tip (0%) */
    const int32_t k_steps = 6;
    int32_t horizon_h = (HUD_H * 40) / 100;

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    dsc.color = lv_color_hex(HUD_COLOR_GHOST_ROAD);

    if (s_ghost_style == 2U) {
        dsc.width = dashed_w;
        dsc.dash_width = HUD_SCALE(4);
        dsc.dash_gap = HUD_SCALE(5);
    } else {
        dsc.width = ghost_w;
    }

    lv_draw_line_dsc_t inner_dsc;
    if (s_ghost_style == 1U) {
        lv_draw_line_dsc_init(&inner_dsc);
        inner_dsc.color = lv_color_hex(0x0B1120U);
        inner_dsc.width = inner_w;
        inner_dsc.round_start = 1;
        inner_dsc.round_end = 0;
    }

    int32_t clip_y1 = layer->_clip_area.y1 - ghost_w - 2;
    int32_t clip_y2 = layer->_clip_area.y2 + ghost_w + 2;

    for (uint8_t i = 0U; i < s_ghost_count && i < ARAHIN_MAX_INTERSECTIONS; i++) {
        int32_t x0 = (int32_t)s_branch_pts[i][0].x;
        int32_t y0 = (int32_t)s_branch_pts[i][0].y;
        int32_t x1 = (int32_t)s_branch_pts[i][1].x;
        int32_t y1 = (int32_t)s_branch_pts[i][1].y;

        if ((y0 < clip_y1 && y1 < clip_y1) || (y0 > clip_y2 && y1 > clip_y2)) {
            continue;
        }

        for (int32_t s = 0; s < k_steps; s++) {
            int32_t sx0 = x0 + ((x1 - x0) * s) / k_steps;
            int32_t sy0 = y0 + ((y1 - y0) * s) / k_steps;
            int32_t sx1 = x0 + ((x1 - x0) * (s + 1)) / k_steps;
            int32_t sy1 = y0 + ((y1 - y0) * (s + 1)) / k_steps;

            lv_opa_t opa = (lv_opa_t)((220 * (k_steps - s)) / k_steps);
            opa = apply_3d_horizon_fade(opa, (sy0 + sy1) / 2, horizon_h);
            if (opa < 10) {
                continue;
            }
            dsc.p1.x = (lv_value_precise_t)sx0;
            dsc.p1.y = (lv_value_precise_t)sy0;
            dsc.p2.x = (lv_value_precise_t)sx1;
            dsc.p2.y = (lv_value_precise_t)sy1;
            dsc.opa = opa;
            dsc.round_start = (s == 0) ? 1 : 0;
            dsc.round_end = 0;
            lv_draw_line(layer, &dsc);
        }

        if (s_ghost_style == 1U) {
            /* Fade hollow dark core smoothly with outer curbs so tip dissolves cleanly */
            for (int32_t s = 0; s < k_steps - 1; s++) {
                int32_t sx0 = x0 + ((x1 - x0) * s) / k_steps;
                int32_t sy0 = y0 + ((y1 - y0) * s) / k_steps;
                int32_t sx1 = x0 + ((x1 - x0) * (s + 1)) / k_steps;
                int32_t sy1 = y0 + ((y1 - y0) * (s + 1)) / k_steps;
                lv_opa_t opa = (lv_opa_t)((255 * (k_steps - s)) / k_steps);
                opa = apply_3d_horizon_fade(opa, (sy0 + sy1) / 2, horizon_h);
                if (opa < 10) {
                    continue;
                }
                inner_dsc.p1.x = (lv_value_precise_t)sx0;
                inner_dsc.p1.y = (lv_value_precise_t)sy0;
                inner_dsc.p2.x = (lv_value_precise_t)sx1;
                inner_dsc.p2.y = (lv_value_precise_t)sy1;
                inner_dsc.opa = opa;
                inner_dsc.round_start = (s == 0) ? 1 : 0;
                lv_draw_line(layer, &inner_dsc);
            }
        }
    }
}

static void route_draw_event_cb(lv_event_t *e)
{
    if (s_route_count < 2U) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    const hud_theme_palette_t *t = &s_themes[s_theme_idx];
    int32_t road_w = get_scaled_road_width();
    int32_t rider_y = (HUD_H * (int32_t)s_rider_y_240) / 240;
    int32_t horizon_h = (HUD_H * 40) / 100;
    int32_t grad_r = (HUD_MIN_DIM * 48) / 100;
    if (grad_r < 20) {
        grad_r = 20;
    }
    int32_t inner_r = (grad_r * 45) / 100;
    int32_t inner_r_sq = inner_r * inner_r;
    int32_t outer_r_sq = grad_r * grad_r;
    int32_t fade_span_sq = outer_r_sq - inner_r_sq;
    if (fade_span_sq < 1) {
        fade_span_sq = 1;
    }

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    dsc.color = lv_color_hex(t->route_hex);
    dsc.width = road_w;
    dsc.round_start = 1;
    dsc.round_end = 1;

    int32_t clip_y1 = layer->_clip_area.y1 - road_w - 2;
    int32_t clip_y2 = layer->_clip_area.y2 + road_w + 2;

    uint8_t n = (s_route_count > ARAHIN_MAX_VECTOR_POINTS) ? ARAHIN_MAX_VECTOR_POINTS : s_route_count;
    int64_t draw_t0 = esp_timer_get_time();
    for (uint8_t i = 0U; i < (uint8_t)(n - 1U); i++) {
        int32_t x0 = (int32_t)s_route_pts[i].x;
        int32_t y0 = (int32_t)s_route_pts[i].y;
        int32_t x1 = (int32_t)s_route_pts[i + 1U].x;
        int32_t y1 = (int32_t)s_route_pts[i + 1U].y;

        if ((y0 < clip_y1 && y1 < clip_y1) || (y0 > clip_y2 && y1 > clip_y2)) {
            continue;
        }

        int32_t mx = (x0 + x1) / 2;
        int32_t my = (y0 + y1) / 2;
        int32_t dx = mx - HUD_CX;
        int32_t dy = my - rider_y;
        int32_t dist_sq = (dx * dx) + (dy * dy);

        lv_opa_t opa;
        if (dist_sq <= inner_r_sq) {
            opa = LV_OPA_COVER;
        } else if (dist_sq >= outer_r_sq) {
            continue;
        } else {
            int32_t rem = outer_r_sq - dist_sq;
            int32_t a = (rem * 255) / fade_span_sq;
            if (a < 10) {
                continue;
            }
            opa = (lv_opa_t)a;
        }

        opa = apply_3d_horizon_fade(opa, my, horizon_h);
        if (opa < 10) {
            continue;
        }

        dsc.p1.x = (lv_value_precise_t)x0;
        dsc.p1.y = (lv_value_precise_t)y0;
        dsc.p2.x = (lv_value_precise_t)x1;
        dsc.p2.y = (lv_value_precise_t)y1;
        dsc.opa = opa;
        lv_draw_line(layer, &dsc);
    }
    int64_t draw_dt = esp_timer_get_time() - draw_t0;
    if (draw_dt > 0) {
        s_perf_draw_us_acc += (uint64_t)draw_dt;
    }
    s_perf_draw_frames++;
}

static float draw_angled_dashed_seg(lv_layer_t *layer,
                                    lv_draw_line_dsc_t *dsc,
                                    float x0, float y0, float x1, float y1,
                                    float dash_len, float gap_len, float phase)
{
    float dx = x1 - x0;
    float dy = y1 - y0;
    float seg_len = sqrtf((dx * dx) + (dy * dy));
    if (seg_len < 0.5f) {
        return phase;
    }

    float ux = dx / seg_len;
    float uy = dy / seg_len;
    float period = dash_len + gap_len;
    float pos = 0.0f;

    while (pos < seg_len) {
        float mod = fmodf(phase, period);
        if (mod < 0.0f) {
            mod += period;
        }
        if (mod < dash_len) {
            float rem_dash = dash_len - mod;
            float step = ((seg_len - pos) < rem_dash) ? (seg_len - pos) : rem_dash;
            if (step >= 1.0f) {
                dsc->p1.x = (lv_value_precise_t)lroundf(x0 + (ux * pos));
                dsc->p1.y = (lv_value_precise_t)lroundf(y0 + (uy * pos));
                dsc->p2.x = (lv_value_precise_t)lroundf(x0 + (ux * (pos + step)));
                dsc->p2.y = (lv_value_precise_t)lroundf(y0 + (uy * (pos + step)));
                lv_draw_line(layer, dsc);
            }
            pos += step;
            phase += step;
        } else {
            float rem_gap = period - mod;
            float step = ((seg_len - pos) < rem_gap) ? (seg_len - pos) : rem_gap;
            pos += step;
            phase += step;
        }
    }

    return fmodf(phase, period);
}

static void compass_draw_event_cb(lv_event_t *e)
{
    if (s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    /* 1. Recorded breadcrumb trail (sky-blue true angled dashes + age & horizon fade, zero overlap) */
    if (s_route_count >= 2U) {
        int32_t trail_w = (get_scaled_road_width() * 38) / 100;
        if (trail_w < 2) {
            trail_w = 2;
        }
        float dash_len = (float)((HUD_SCALE(4) < 3) ? 3 : HUD_SCALE(4));
        float gap_len = (float)((HUD_SCALE(5) < 4) ? 4 : HUD_SCALE(5));
        int32_t horizon_h = (HUD_H * 40) / 100;

        lv_draw_line_dsc_t trail_dsc;
        lv_draw_line_dsc_init(&trail_dsc);
        trail_dsc.color = lv_color_hex(0x38BDF8U);
        trail_dsc.width = trail_w;
        trail_dsc.round_start = 0;
        trail_dsc.round_end = 0;

        int32_t clip_y1 = layer->_clip_area.y1 - trail_w - 2;
        int32_t clip_y2 = layer->_clip_area.y2 + trail_w + 2;
        uint8_t n = (s_route_count > ARAHIN_MAX_VECTOR_POINTS) ? ARAHIN_MAX_VECTOR_POINTS : s_route_count;
        float phase = 0.0f;

        for (uint8_t i = 0U; i < (uint8_t)(n - 1U); i++) {
            int32_t x0 = (int32_t)s_route_pts[i].x;
            int32_t y0 = (int32_t)s_route_pts[i].y;
            int32_t x1 = (int32_t)s_route_pts[i + 1U].x;
            int32_t y1 = (int32_t)s_route_pts[i + 1U].y;

            /* Smooth fade from oldest breadcrumb (i=0 -> 20%) to newest near rider (i=n-2 -> 55%) */
            int32_t opa_i = 45 + (((int32_t)(i + 1U) * 95) / (int32_t)(n - 1U));
            lv_opa_t opa = apply_3d_horizon_fade((lv_opa_t)opa_i, (y0 + y1) / 2, horizon_h);

            if ((y0 < clip_y1 && y1 < clip_y1) || (y0 > clip_y2 && y1 > clip_y2) || opa < 12) {
                float dx = (float)(x1 - x0);
                float dy = (float)(y1 - y0);
                phase = fmodf(phase + sqrtf((dx * dx) + (dy * dy)), dash_len + gap_len);
                continue;
            }

            trail_dsc.opa = opa;
            phase = draw_angled_dashed_seg(
                layer, &trail_dsc,
                (float)x0, (float)y0, (float)x1, (float)y1,
                dash_len, gap_len, phase
            );
        }
    }

    int32_t rider_y = (HUD_H * (int32_t)s_rider_y_240) / 240;
    int32_t rel_deg = (((int32_t)s_compass_dest_bearing - (int32_t)s_heading_deg) % 360 + 360) % 360;
    float rad = (float)rel_deg * 0.017453292519943295f;
    float sin_a = sinf(rad);
    float cos_a = cosf(rad);
    float dx = sin_a;
    float dy = -cos_a;

    int32_t ptr_r = HUD_BEZEL_RADIUS - HUD_SCALE(4);
    if (ptr_r < 20) {
        ptr_r = 20;
    }
    float px = (float)HUD_CX + ((float)ptr_r * sin_a);
    float py = (float)HUD_CY - ((float)ptr_r * cos_a);
    float tip_len = (float)HUD_SCALE(7);
    float base_back = (float)HUD_SCALE(5);
    float half_w = (float)HUD_SCALE(5);

    /* Stop ray cleanly just before the bezel pointer base */
    int32_t target_r = ptr_r - (int32_t)base_back - HUD_SCALE(4);
    if (target_r < 20) {
        target_r = 20;
    }
    float oy = (float)(rider_y - HUD_CY);
    float b = oy * dy;
    float c = (oy * oy) - ((float)target_r * (float)target_r);
    float disc = (b * b) - c;
    float total_t = (disc > 0.0f) ? (-b + sqrtf(disc)) : (float)target_r;

    /* 2. Soft green true angled dashed line-of-sight ray with subtle fade from rider -> bezel */
    lv_draw_line_dsc_t line_dsc;
    lv_draw_line_dsc_init(&line_dsc);
    line_dsc.color = lv_color_hex(HUD_COLOR_TURN_NOW);
    line_dsc.width = (HUD_SCALE(2) < 2) ? 2 : HUD_SCALE(2);
    line_dsc.round_start = 0;
    line_dsc.round_end = 0;

    float ray_dash = (float)((HUD_SCALE(5) < 4) ? 4 : HUD_SCALE(5));
    float ray_gap = (float)((HUD_SCALE(6) < 4) ? 4 : HUD_SCALE(6));
    float ray_step = ray_dash + ray_gap;
    float start_t = (float)HUD_SCALE(12);
    int32_t clip_y1 = layer->_clip_area.y1 - line_dsc.width - 2;
    int32_t clip_y2 = layer->_clip_area.y2 + line_dsc.width + 2;

    for (float t0 = start_t; t0 < total_t; t0 += ray_step) {
        float t1 = t0 + ray_dash;
        if (t1 > total_t) {
            t1 = total_t;
        }
        int32_t sx0 = HUD_CX + (int32_t)lroundf(t0 * dx);
        int32_t sy0 = rider_y + (int32_t)lroundf(t0 * dy);
        int32_t sx1 = HUD_CX + (int32_t)lroundf(t1 * dx);
        int32_t sy1 = rider_y + (int32_t)lroundf(t1 * dy);

        if ((sy0 < clip_y1 && sy1 < clip_y1) || (sy0 > clip_y2 && sy1 > clip_y2)) {
            continue;
        }

        /* Fade softly from 28% near rider -> 58% near bezel pointer */
        float frac = (total_t > start_t) ? ((t0 - start_t) / (total_t - start_t)) : 1.0f;
        line_dsc.opa = (lv_opa_t)(72 + (int32_t)(frac * 78.0f));
        line_dsc.p1.x = (lv_value_precise_t)sx0;
        line_dsc.p1.y = (lv_value_precise_t)sy0;
        line_dsc.p2.x = (lv_value_precise_t)sx1;
        line_dsc.p2.y = (lv_value_precise_t)sy1;
        lv_draw_line(layer, &line_dsc);
    }

    /* 3. Sharp filled green directional triangle pointer on outer bezel */
    lv_draw_triangle_dsc_t tri_dsc;
    lv_draw_triangle_dsc_init(&tri_dsc);
    tri_dsc.bg_color = lv_color_hex(HUD_COLOR_TURN_NOW);
    tri_dsc.bg_opa = LV_OPA_COVER;
    tri_dsc.p[0].x = (lv_value_precise_t)lroundf(px + (sin_a * tip_len));
    tri_dsc.p[0].y = (lv_value_precise_t)lroundf(py - (cos_a * tip_len));
    tri_dsc.p[1].x = (lv_value_precise_t)lroundf(px - (sin_a * base_back) + (cos_a * half_w));
    tri_dsc.p[1].y = (lv_value_precise_t)lroundf(py + (cos_a * base_back) + (sin_a * half_w));
    tri_dsc.p[2].x = (lv_value_precise_t)lroundf(px - (sin_a * base_back) - (cos_a * half_w));
    tri_dsc.p[2].y = (lv_value_precise_t)lroundf(py + (cos_a * base_back) - (sin_a * half_w));
    lv_draw_triangle(layer, &tri_dsc);
}

static void chevron_draw_event_cb(lv_event_t *e)
{
    lv_obj_t *obj = lv_event_get_target_obj(e);
    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    lv_area_t coords;
    lv_obj_get_coords(obj, &coords);
    int32_t cx = (coords.x1 + coords.x2 + 1) / 2;
    int32_t cy = (coords.y1 + coords.y2 + 1) / 2;

    int32_t s = (((int32_t)s_arrow_size_base * HUD_MIN_DIM) + 140) / 280;
    if (s < 6) {
        s = 6;
    }
    int32_t stroke_w = (s * 14) / 100;
    if (stroke_w < 2) {
        stroke_w = 2;
    }

    if (s_look_ahead_active || (s_look_ahead_step != 0)) {
        int32_t r = (s * 85) / 100;
        if (r < 5) {
            r = 5;
        }
        lv_color_t amber = lv_color_hex(HUD_COLOR_AMBER);

        /* Outer dark halo ring + inner hollow amber ring */
        lv_draw_arc_dsc_t arc_dsc;
        lv_draw_arc_dsc_init(&arc_dsc);
        arc_dsc.center.x = cx;
        arc_dsc.center.y = cy;
        arc_dsc.start_angle = 0;
        arc_dsc.end_angle = 360;
        arc_dsc.opa = LV_OPA_COVER;

        arc_dsc.color = lv_color_hex(HUD_COLOR_BLACK);
        arc_dsc.width = stroke_w + 2;
        arc_dsc.radius = (uint16_t)(r + 1);
        lv_draw_arc(layer, &arc_dsc);

        arc_dsc.color = amber;
        arc_dsc.width = stroke_w;
        arc_dsc.radius = (uint16_t)r;
        lv_draw_arc(layer, &arc_dsc);

        /* 4 short crosshair ticks (N/S/E/W) */
        lv_draw_line_dsc_t tick_dsc;
        lv_draw_line_dsc_init(&tick_dsc);
        tick_dsc.color = amber;
        tick_dsc.width = stroke_w;
        tick_dsc.opa = LV_OPA_COVER;
        tick_dsc.round_start = 1;
        tick_dsc.round_end = 1;

        int32_t t_in = r - 2;
        int32_t t_out = r + 4;
        tick_dsc.p1.x = (lv_value_precise_t)cx;          tick_dsc.p1.y = (lv_value_precise_t)(cy - t_in);
        tick_dsc.p2.x = (lv_value_precise_t)cx;          tick_dsc.p2.y = (lv_value_precise_t)(cy - t_out);
        lv_draw_line(layer, &tick_dsc);

        tick_dsc.p1.x = (lv_value_precise_t)cx;          tick_dsc.p1.y = (lv_value_precise_t)(cy + t_in);
        tick_dsc.p2.x = (lv_value_precise_t)cx;          tick_dsc.p2.y = (lv_value_precise_t)(cy + t_out);
        lv_draw_line(layer, &tick_dsc);

        tick_dsc.p1.x = (lv_value_precise_t)(cx + t_in); tick_dsc.p1.y = (lv_value_precise_t)cy;
        tick_dsc.p2.x = (lv_value_precise_t)(cx + t_out);tick_dsc.p2.y = (lv_value_precise_t)cy;
        lv_draw_line(layer, &tick_dsc);

        tick_dsc.p1.x = (lv_value_precise_t)(cx - t_in); tick_dsc.p1.y = (lv_value_precise_t)cy;
        tick_dsc.p2.x = (lv_value_precise_t)(cx - t_out);tick_dsc.p2.y = (lv_value_precise_t)cy;
        lv_draw_line(layer, &tick_dsc);

        /* Small center dot in amber */
        arc_dsc.color = amber;
        arc_dsc.width = 2;
        arc_dsc.radius = 2;
        lv_draw_arc(layer, &arc_dsc);
        return;
    }

    int32_t wing_x = (s * 75) / 100;
    int32_t wing_y = (s * 75) / 100;
    int32_t notch_y = (s * 30) / 100;

    lv_point_precise_t tip   = { (lv_value_precise_t)cx,           (lv_value_precise_t)(cy - s) };
    lv_point_precise_t right = { (lv_value_precise_t)(cx + wing_x), (lv_value_precise_t)(cy + wing_y) };
    lv_point_precise_t notch = { (lv_value_precise_t)cx,           (lv_value_precise_t)(cy + notch_y) };
    lv_point_precise_t left  = { (lv_value_precise_t)(cx - wing_x), (lv_value_precise_t)(cy + wing_y) };

    /* 1. Filled dart polygon split into 3 horizontal-base triangles (avoids LVGL 9 vertical-edge triangle mask bug) */
    int32_t mid_x = (wing_x * (s + notch_y)) / (s + wing_y);
    lv_point_precise_t mid_r = { (lv_value_precise_t)(cx + mid_x), (lv_value_precise_t)(cy + notch_y) };
    lv_point_precise_t mid_l = { (lv_value_precise_t)(cx - mid_x), (lv_value_precise_t)(cy + notch_y) };

    const hud_theme_palette_t *t = &s_themes[s_theme_idx];
    lv_draw_triangle_dsc_t tri_dsc;
    lv_draw_triangle_dsc_init(&tri_dsc);
    tri_dsc.bg_color = lv_color_hex(t->vehicle_hex);
    tri_dsc.bg_opa = LV_OPA_COVER;

    /* Top nose triangle (flat bottom edge at cy + notch_y) */
    tri_dsc.p[0] = tip;
    tri_dsc.p[1] = mid_r;
    tri_dsc.p[2] = mid_l;
    lv_draw_triangle(layer, &tri_dsc);

    /* Right tail wing (flat top edge at cy + notch_y) */
    tri_dsc.p[0] = notch;
    tri_dsc.p[1] = mid_r;
    tri_dsc.p[2] = right;
    lv_draw_triangle(layer, &tri_dsc);

    /* Left tail wing (flat top edge at cy + notch_y) */
    tri_dsc.p[0] = mid_l;
    tri_dsc.p[1] = notch;
    tri_dsc.p[2] = left;
    lv_draw_triangle(layer, &tri_dsc);

    /* 2. Crisp black perimeter outline drawn on top (matching HudCanvas.svelte fill -> stroke) */
    lv_draw_line_dsc_t edge_dsc;
    lv_draw_line_dsc_init(&edge_dsc);
    edge_dsc.color = lv_color_hex(HUD_COLOR_BLACK);
    edge_dsc.width = stroke_w;
    edge_dsc.opa = LV_OPA_COVER;
    edge_dsc.round_start = 1;
    edge_dsc.round_end = 1;

    edge_dsc.p1 = tip;   edge_dsc.p2 = right; lv_draw_line(layer, &edge_dsc);
    edge_dsc.p1 = right; edge_dsc.p2 = notch; lv_draw_line(layer, &edge_dsc);
    edge_dsc.p1 = notch; edge_dsc.p2 = left;  lv_draw_line(layer, &edge_dsc);
    edge_dsc.p1 = left;  edge_dsc.p2 = tip;   lv_draw_line(layer, &edge_dsc);
}

/* -------------------------------------------------------------------------- */
/* Maneuver Vector Glyph Builder (All 17 Opcodes)                             */
/* -------------------------------------------------------------------------- */

static void update_maneuver_glyph_locked(uint8_t opcode, int32_t box_sz)
{
    int32_t cx = box_sz / 2;
    int32_t cy = box_sz / 2;
    int32_t r = (box_sz * 38) / 100;
    if (r < 5) {
        r = 5;
    }
    int32_t ah = (r * 45) / 100;
    if (ah < 3) {
        ah = 3;
    }

    uint32_t c1 = 0U;
    uint32_t c2 = 0U;

    switch (opcode) {
    case ARAHIN_MANEUVER_TURN_LEFT:
        set_pt(&s_maneuver_pts[0], cx + (r / 3), cy + r);
        set_pt(&s_maneuver_pts[1], cx + (r / 3), cy - (r / 4));
        set_pt(&s_maneuver_pts[2], cx - r,       cy - (r / 4));
        c1 = 3U;

        set_pt(&s_maneuver_pts2[0], cx - r + ah, cy - (r / 4) - ah);
        set_pt(&s_maneuver_pts2[1], cx - r,      cy - (r / 4));
        set_pt(&s_maneuver_pts2[2], cx - r + ah, cy - (r / 4) + ah);
        c2 = 3U;
        break;

    case ARAHIN_MANEUVER_TURN_RIGHT:
        set_pt(&s_maneuver_pts[0], cx - (r / 3), cy + r);
        set_pt(&s_maneuver_pts[1], cx - (r / 3), cy - (r / 4));
        set_pt(&s_maneuver_pts[2], cx + r,       cy - (r / 4));
        c1 = 3U;

        set_pt(&s_maneuver_pts2[0], cx + r - ah, cy - (r / 4) - ah);
        set_pt(&s_maneuver_pts2[1], cx + r,      cy - (r / 4));
        set_pt(&s_maneuver_pts2[2], cx + r - ah, cy - (r / 4) + ah);
        c2 = 3U;
        break;

    case ARAHIN_MANEUVER_TURN_SLIGHT_LEFT:
    case ARAHIN_MANEUVER_FORK_LEFT:
    case ARAHIN_MANEUVER_RAMP_LEFT: {
        int32_t tx = cx - ((r * 3) / 4);
        int32_t ty = cy - ((r * 3) / 4);
        set_pt(&s_maneuver_pts[0], cx + (r / 4), cy + r);
        set_pt(&s_maneuver_pts[1], cx + (r / 4), cy + (r / 6));
        set_pt(&s_maneuver_pts[2], tx, ty);
        c1 = 3U;

        set_pt(&s_maneuver_pts2[0], tx,      ty + ah);
        set_pt(&s_maneuver_pts2[1], tx,      ty);
        set_pt(&s_maneuver_pts2[2], tx + ah, ty);
        c2 = 3U;
        break;
    }

    case ARAHIN_MANEUVER_TURN_SLIGHT_RIGHT:
    case ARAHIN_MANEUVER_FORK_RIGHT:
    case ARAHIN_MANEUVER_RAMP_RIGHT: {
        int32_t tx = cx + ((r * 3) / 4);
        int32_t ty = cy - ((r * 3) / 4);
        set_pt(&s_maneuver_pts[0], cx - (r / 4), cy + r);
        set_pt(&s_maneuver_pts[1], cx - (r / 4), cy + (r / 6));
        set_pt(&s_maneuver_pts[2], tx, ty);
        c1 = 3U;

        set_pt(&s_maneuver_pts2[0], tx - ah, ty);
        set_pt(&s_maneuver_pts2[1], tx,      ty);
        set_pt(&s_maneuver_pts2[2], tx,      ty + ah);
        c2 = 3U;
        break;
    }

    case ARAHIN_MANEUVER_TURN_SHARP_LEFT: {
        int32_t tx = cx - r;
        int32_t ty = cy + (r / 3);
        set_pt(&s_maneuver_pts[0], cx + (r / 2), cy + r);
        set_pt(&s_maneuver_pts[1], cx + (r / 2), cy - (r / 2));
        set_pt(&s_maneuver_pts[2], tx, ty);
        c1 = 3U;

        set_pt(&s_maneuver_pts2[0], tx,      ty - ah);
        set_pt(&s_maneuver_pts2[1], tx,      ty);
        set_pt(&s_maneuver_pts2[2], tx + ah, ty);
        c2 = 3U;
        break;
    }

    case ARAHIN_MANEUVER_TURN_SHARP_RIGHT: {
        int32_t tx = cx + r;
        int32_t ty = cy + (r / 3);
        set_pt(&s_maneuver_pts[0], cx - (r / 2), cy + r);
        set_pt(&s_maneuver_pts[1], cx - (r / 2), cy - (r / 2));
        set_pt(&s_maneuver_pts[2], tx, ty);
        c1 = 3U;

        set_pt(&s_maneuver_pts2[0], tx - ah, ty);
        set_pt(&s_maneuver_pts2[1], tx,      ty);
        set_pt(&s_maneuver_pts2[2], tx,      ty - ah);
        c2 = 3U;
        break;
    }

    case ARAHIN_MANEUVER_UTURN_LEFT: {
        int32_t lx = cx - (r / 2);
        int32_t rx = cx + (r / 2);
        int32_t ty = cy - r;
        int32_t ay = cy + (r / 2);
        set_pt(&s_maneuver_pts[0], rx, cy + r);
        set_pt(&s_maneuver_pts[1], rx, cy - (r / 2));
        set_pt(&s_maneuver_pts[2], cx, ty);
        set_pt(&s_maneuver_pts[3], lx, cy - (r / 2));
        set_pt(&s_maneuver_pts[4], lx, ay);
        c1 = 5U;

        set_pt(&s_maneuver_pts2[0], lx - ah, ay - ah);
        set_pt(&s_maneuver_pts2[1], lx,      ay);
        set_pt(&s_maneuver_pts2[2], lx + ah, ay - ah);
        c2 = 3U;
        break;
    }

    case ARAHIN_MANEUVER_UTURN_RIGHT: {
        int32_t lx = cx - (r / 2);
        int32_t rx = cx + (r / 2);
        int32_t ty = cy - r;
        int32_t ay = cy + (r / 2);
        set_pt(&s_maneuver_pts[0], lx, cy + r);
        set_pt(&s_maneuver_pts[1], lx, cy - (r / 2));
        set_pt(&s_maneuver_pts[2], cx, ty);
        set_pt(&s_maneuver_pts[3], rx, cy - (r / 2));
        set_pt(&s_maneuver_pts[4], rx, ay);
        c1 = 5U;

        set_pt(&s_maneuver_pts2[0], rx - ah, ay - ah);
        set_pt(&s_maneuver_pts2[1], rx,      ay);
        set_pt(&s_maneuver_pts2[2], rx + ah, ay - ah);
        c2 = 3U;
        break;
    }

    case ARAHIN_MANEUVER_ROUNDABOUT: {
        int32_t rc_y = cy - (r / 6);
        int32_t rr = (r * 55) / 100;
        if (rr < 4) {
            rr = 4;
        }
        int32_t diag = (rr * 70) / 100;
        set_pt(&s_maneuver_pts[0], cx,        cy + r);
        set_pt(&s_maneuver_pts[1], cx,        rc_y + rr);
        set_pt(&s_maneuver_pts[2], cx - diag, rc_y + diag);
        set_pt(&s_maneuver_pts[3], cx - rr,   rc_y);
        set_pt(&s_maneuver_pts[4], cx - diag, rc_y - diag);
        set_pt(&s_maneuver_pts[5], cx,        rc_y - rr);
        set_pt(&s_maneuver_pts[6], cx + diag, rc_y - diag);
        set_pt(&s_maneuver_pts[7], cx + rr,   rc_y);
        set_pt(&s_maneuver_pts[8], cx + diag, rc_y + diag);
        set_pt(&s_maneuver_pts[9], cx,        rc_y + rr);
        c1 = 10U;

        set_pt(&s_maneuver_pts2[0], cx + rr,      rc_y);
        set_pt(&s_maneuver_pts2[1], cx + r,       rc_y);
        set_pt(&s_maneuver_pts2[2], cx + r - ah,  rc_y - ah);
        set_pt(&s_maneuver_pts2[3], cx + r,       rc_y);
        set_pt(&s_maneuver_pts2[4], cx + r - ah,  rc_y + ah);
        c2 = 5U;
        break;
    }

    case ARAHIN_MANEUVER_MERGE:
        set_pt(&s_maneuver_pts[0], cx - (r / 2), cy + r);
        set_pt(&s_maneuver_pts[1], cx,           cy);
        set_pt(&s_maneuver_pts[2], cx,           cy - r);
        set_pt(&s_maneuver_pts[3], cx - ah,      cy - r + ah);
        set_pt(&s_maneuver_pts[4], cx,           cy - r);
        set_pt(&s_maneuver_pts[5], cx + ah,      cy - r + ah);
        c1 = 6U;

        set_pt(&s_maneuver_pts2[0], cx + (r / 2), cy + r);
        set_pt(&s_maneuver_pts2[1], cx,           cy);
        c2 = 2U;
        break;

    case ARAHIN_MANEUVER_DESTINATION:
        set_pt(&s_maneuver_pts[0], cx,               cy - r);
        set_pt(&s_maneuver_pts[1], cx + (r * 3) / 4, cy - (r / 4));
        set_pt(&s_maneuver_pts[2], cx,               cy + r);
        set_pt(&s_maneuver_pts[3], cx - (r * 3) / 4, cy - (r / 4));
        set_pt(&s_maneuver_pts[4], cx,               cy - r);
        c1 = 5U;

        set_pt(&s_maneuver_pts2[0], cx - (r / 4), cy - (r / 4));
        set_pt(&s_maneuver_pts2[1], cx + (r / 4), cy - (r / 4));
        c2 = 2U;
        break;

    case ARAHIN_MANEUVER_STRAIGHT:
    case ARAHIN_MANEUVER_DEPART:
    default:
        set_pt(&s_maneuver_pts[0], cx, cy + r);
        set_pt(&s_maneuver_pts[1], cx, cy - r);
        c1 = 2U;

        set_pt(&s_maneuver_pts2[0], cx - ah, cy - r + ah);
        set_pt(&s_maneuver_pts2[1], cx,      cy - r);
        set_pt(&s_maneuver_pts2[2], cx + ah, cy - r + ah);
        c2 = 3U;
        break;
    }

    lv_obj_t *glyph_box = lv_obj_get_parent(s_maneuver_line);
    if (glyph_box != NULL) {
        lv_obj_remove_flag(glyph_box, LV_OBJ_FLAG_HIDDEN);
    }
    lv_line_set_points(s_maneuver_line, s_maneuver_pts, c1);
    lv_obj_remove_flag(s_maneuver_line, LV_OBJ_FLAG_HIDDEN);
    if (c2 >= 2U) {
        lv_line_set_points(s_maneuver_line2, s_maneuver_pts2, c2);
        lv_obj_remove_flag(s_maneuver_line2, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_add_flag(s_maneuver_line2, LV_OBJ_FLAG_HIDDEN);
    }
}

/* -------------------------------------------------------------------------- */
/* State Refresh & Theme Helpers (Caller Holds LVGL Lock)                     */
/* -------------------------------------------------------------------------- */

static void refresh_tbt_visibility_locked(void)
{
    if (s_tbt_dock == NULL) {
        return;
    }
    bool look_ahead = s_look_ahead_active || (s_look_ahead_step != 0);
    if (!s_tbt_user_hidden && !look_ahead) {
        lv_obj_remove_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_add_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN);
    }
}

static void refresh_status_pill_locked(void)
{
    if (s_status_pill == NULL) {
        return;
    }

    if (s_active_screen == HUD_SCREEN_OTA) {
        lv_obj_add_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
        return;
    }

    const hud_theme_palette_t *t = &s_themes[s_theme_idx];

    if (s_toast_active && s_toast_buf[0] != '\0') {
        snprintf(s_status_buf, sizeof(s_status_buf), "%s", s_toast_buf);
        lv_label_set_text_static(s_status_label, s_status_buf);
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        lv_obj_remove_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    } else if (s_look_ahead_step != 0) {
        if (s_look_ahead_step > 0) {
            snprintf(s_status_buf, sizeof(s_status_buf), "LOOK AHEAD +%d", s_look_ahead_step);
        } else {
            snprintf(s_status_buf, sizeof(s_status_buf), "LOOK AHEAD %d", s_look_ahead_step);
        }
        lv_label_set_text_static(s_status_label, s_status_buf);
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        lv_obj_remove_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    } else if (s_look_ahead_active) {
        snprintf(s_status_buf, sizeof(s_status_buf), "LOOK AHEAD");
        lv_label_set_text_static(s_status_label, s_status_buf);
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(HUD_COLOR_AMBER), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(HUD_COLOR_AMBER), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(HUD_COLOR_AMBER), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        lv_obj_remove_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    } else if (!s_ble_connected && s_active_screen != HUD_SCREEN_STANDBY) {
        lv_label_set_text_static(s_status_label, "WAITING FOR BLE");
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(HUD_COLOR_BEZEL), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(HUD_COLOR_PILL_DIM_TXT), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        lv_obj_remove_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    } else {
        lv_obj_add_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    }
}

static void update_lane_guidance_locked(uint8_t lane_mask)
{
    s_last_lane_mask = lane_mask;

    if (lane_mask == 0U) {
        lv_obj_add_flag(s_lane_pill, LV_OBJ_FLAG_HIDDEN);
        return;
    }

    uint8_t highest = 2U;
    for (uint8_t i = 0U; i < HUD_MAX_LANE_ARROWS; i++) {
        if ((lane_mask & (1U << i)) != 0U) {
            highest = (uint8_t)(i + 1U);
        }
    }
    if (highest < 2U) {
        highest = 2U;
    }

    for (uint8_t i = 0U; i < HUD_MAX_LANE_ARROWS; i++) {
        if (i < highest) {
            bool recommended = ((lane_mask & (1U << i)) != 0U);
            lv_obj_remove_flag(s_lane_slots[i], LV_OBJ_FLAG_HIDDEN);
            lv_obj_set_style_line_color(
                s_lane_lines[i],
                lv_color_hex(recommended ? HUD_COLOR_TURN_NOW : HUD_COLOR_LANE_DIM),
                LV_PART_MAIN
            );
        } else {
            lv_obj_add_flag(s_lane_slots[i], LV_OBJ_FLAG_HIDDEN);
        }
    }

    lv_obj_remove_flag(s_lane_pill, LV_OBJ_FLAG_HIDDEN);
}

static void apply_tbt_colors_locked(void)
{
    const hud_theme_palette_t *t = &s_themes[s_theme_idx];

    if (s_turn_now && s_tbt_data_active) {
        lv_color_t green_c = lv_color_hex(HUD_COLOR_TURN_NOW);
        lv_obj_set_style_bg_color(s_tbt_dock, lv_color_hex(0x062415U), LV_PART_MAIN);
        lv_obj_set_style_border_color(s_tbt_dock, green_c, LV_PART_MAIN);
        lv_obj_set_style_border_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_set_style_line_color(s_maneuver_line, green_c, LV_PART_MAIN);
        lv_obj_set_style_line_color(s_maneuver_line2, green_c, LV_PART_MAIN);
        lv_obj_set_style_text_color(s_dist_label, green_c, LV_PART_MAIN);
    } else {
        lv_color_t accent_c = lv_color_hex(t->accent_hex);
        lv_color_t route_c = lv_color_hex(t->route_hex);
        lv_obj_set_style_bg_color(s_tbt_dock, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
        lv_obj_set_style_border_color(s_tbt_dock, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
        lv_obj_set_style_border_opa(s_tbt_dock, 46, LV_PART_MAIN); /* ~18% opacity */
        lv_obj_set_style_line_color(s_maneuver_line, accent_c, LV_PART_MAIN);
        lv_obj_set_style_line_color(s_maneuver_line2, accent_c, LV_PART_MAIN);
        lv_obj_set_style_text_color(s_dist_label, route_c, LV_PART_MAIN);
    }
}

static void update_compass_positions_locked(void)
{
    static const float deg_to_rad = 0.017453292519943295f;
    float radius = (float)((HUD_MIN_DIM / 2) - HUD_SCALE(12));
    float heading_rad = (float)s_heading_deg * deg_to_rad;

    lv_obj_t *labels[4] = { s_lbl_n, s_lbl_e, s_lbl_s, s_lbl_w };
    static const float angles[4] = { 0.0f, 90.0f, 180.0f, 270.0f };

    for (size_t i = 0U; i < 4U; i++) {
        if (labels[i] == NULL) {
            continue;
        }
        float rad = (angles[i] * deg_to_rad) - heading_rad;
        int32_t x_ofs = (int32_t)lroundf(sinf(rad) * radius);
        int32_t y_ofs = (int32_t)lroundf(-cosf(rad) * radius);
        lv_obj_align(labels[i], LV_ALIGN_CENTER, x_ofs, y_ofs);
    }
}

static void sync_options_values_locked(void)
{
    hud_screen_options_sync_values(
        !s_tbt_user_hidden,
        s_brightness_pct,
        s_themes[s_theme_idx].short_name,
        s_rot_idx,
        s_ble_connected
    );
}

static void apply_theme_locked(void)
{
    const hud_theme_palette_t *t = &s_themes[s_theme_idx];

    if (s_ghost_overlay != NULL) {
        lv_obj_invalidate(s_ghost_overlay);
    }

    if (s_route_overlay != NULL) {
        lv_obj_invalidate(s_route_overlay);
    }

    if (s_lbl_n != NULL) {
        lv_obj_set_style_text_color(s_lbl_n, lv_color_hex(t->accent_hex), LV_PART_MAIN);
    }

    apply_tbt_colors_locked();
    refresh_status_pill_locked();

    /* Repaint compass ticks and center vehicle chevron with new palette colors */
    lv_obj_invalidate(s_ticks_overlay);
    lv_obj_invalidate(s_chevron_obj);

    hud_screen_dash_apply_theme(t);
    hud_screen_options_apply_theme(t);
    hud_screen_standby_apply_theme(t);
    sync_options_values_locked();
}

static void refresh_look_ahead_visuals_locked(void)
{
    bool active = s_look_ahead_active || (s_look_ahead_step != 0);

    if (s_bezel_ring != NULL) {
        lv_obj_set_style_border_color(
            s_bezel_ring,
            lv_color_hex(active ? HUD_COLOR_AMBER : HUD_COLOR_BEZEL),
            LV_PART_MAIN
        );
        lv_obj_set_style_border_width(
            s_bezel_ring,
            active ? (HUD_BEZEL_STROKE_W + 2) : HUD_BEZEL_STROKE_W,
            LV_PART_MAIN
        );
    }

    lv_obj_t *compass_lbls[4] = { s_lbl_n, s_lbl_e, s_lbl_s, s_lbl_w };
    for (size_t i = 0U; i < 4U; i++) {
        if (compass_lbls[i] != NULL) {
            if (active) {
                lv_obj_add_flag(compass_lbls[i], LV_OBJ_FLAG_HIDDEN);
            } else {
                lv_obj_remove_flag(compass_lbls[i], LV_OBJ_FLAG_HIDDEN);
            }
        }
    }

    if (s_chevron_obj != NULL) {
        lv_obj_invalidate(s_chevron_obj);
    }
    refresh_tbt_visibility_locked();
}

static void set_screen_locked(hud_screen_t screen)
{
    if ((unsigned)screen > (unsigned)HUD_SCREEN_OTA) {
        return;
    }

    s_active_screen = screen;

    if (s_screen_nav != NULL) {
        if (screen == HUD_SCREEN_NAV) {
            lv_obj_remove_flag(s_screen_nav, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_screen_nav, LV_OBJ_FLAG_HIDDEN);
        }
    }
    if (s_screen_dash != NULL) {
        if (screen == HUD_SCREEN_DASH) {
            lv_obj_remove_flag(s_screen_dash, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_screen_dash, LV_OBJ_FLAG_HIDDEN);
        }
    }
    if (s_screen_options != NULL) {
        if (screen == HUD_SCREEN_OPTIONS) {
            sync_options_values_locked();
            lv_obj_remove_flag(s_screen_options, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_screen_options, LV_OBJ_FLAG_HIDDEN);
        }
    }
    if (s_screen_standby != NULL) {
        if (screen == HUD_SCREEN_STANDBY) {
            lv_obj_remove_flag(s_screen_standby, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_screen_standby, LV_OBJ_FLAG_HIDDEN);
        }
    }
    if (s_screen_ota != NULL) {
        if (screen == HUD_SCREEN_OTA) {
            lv_obj_remove_flag(s_screen_ota, LV_OBJ_FLAG_HIDDEN);
        } else {
            lv_obj_add_flag(s_screen_ota, LV_OBJ_FLAG_HIDDEN);
        }
    }

    refresh_status_pill_locked();
}

static void set_standby_dock_locked(void)
{
    s_tbt_data_active = false;
    s_turn_now = false;
    s_last_lane_mask = 0U;

    s_last_tbt_active = false;
    s_last_tbt_opcode = 0xFFU;
    s_last_tbt_dist_m = 0xFFFFU;
    s_last_turn_now = false;
    s_last_road_name[0] = '\0';

    int32_t glyph_sz = HUD_SCALE(22);
    if (glyph_sz < 18) {
        glyph_sz = 18;
    }
    update_maneuver_glyph_locked(ARAHIN_MANEUVER_STRAIGHT, glyph_sz);

    snprintf(s_road_buf, sizeof(s_road_buf), "%s", maneuver_standby_label());
    lv_label_set_text_static(s_road_label, s_road_buf);
    lv_obj_remove_flag(s_road_label, LV_OBJ_FLAG_HIDDEN);

    snprintf(s_dist_buf, sizeof(s_dist_buf), "--");
    lv_label_set_text_static(s_dist_label, s_dist_buf);

    update_lane_guidance_locked(0U);
    apply_tbt_colors_locked();
}

static void update_compass_dock_locked(void)
{
    static const char *const k_cardinals[8] = {
        "N", "NE", "E", "SE", "S", "SW", "W", "NW"
    };

    if (s_maneuver_line != NULL) {
        lv_obj_add_flag(s_maneuver_line, LV_OBJ_FLAG_HIDDEN);
        lv_obj_t *glyph_box = lv_obj_get_parent(s_maneuver_line);
        if (glyph_box != NULL) {
            lv_obj_add_flag(glyph_box, LV_OBJ_FLAG_HIDDEN);
        }
    }
    if (s_maneuver_line2 != NULL) {
        lv_obj_add_flag(s_maneuver_line2, LV_OBJ_FLAG_HIDDEN);
    }

    snprintf(s_road_buf, sizeof(s_road_buf), "OFF-ROAD COMPASS");
    lv_label_set_text_static(s_road_label, s_road_buf);
    lv_obj_remove_flag(s_road_label, LV_OBJ_FLAG_HIDDEN);

    uint16_t bearing = s_compass_dest_bearing % 360U;
    const char *card = k_cardinals[((bearing + 22U) % 360U) / 45U];

    if (s_compass_dest_dist_m >= 1000U) {
        uint16_t km = s_compass_dest_dist_m / 1000U;
        uint16_t tenths = (s_compass_dest_dist_m % 1000U) / 100U;
        snprintf(s_dist_buf, sizeof(s_dist_buf), "%u.%u km  %03u %s",
                 (unsigned)km, (unsigned)tenths, (unsigned)bearing, card);
    } else {
        snprintf(s_dist_buf, sizeof(s_dist_buf), "%u m  %03u %s",
                 (unsigned)s_compass_dest_dist_m, (unsigned)bearing, card);
    }
    lv_label_set_text_static(s_dist_label, s_dist_buf);

    update_lane_guidance_locked(0U);
    s_tbt_data_active = true;
    s_turn_now = false;
    apply_tbt_colors_locked();
}

/* -------------------------------------------------------------------------- */
/* LVGL Timer Callbacks (LVGL Mutex Already Held by lv_timer_handler)         */
/* -------------------------------------------------------------------------- */

static void toast_timer_cb(lv_timer_t *timer)
{
    lv_timer_pause(timer);
    s_toast_active = false;
    s_toast_buf[0] = '\0';
    refresh_status_pill_locked();
}

static void look_ahead_timer_cb(lv_timer_t *timer)
{
    lv_timer_pause(timer);
    s_look_ahead_active = false;
    s_look_ahead_step = 0;
    refresh_look_ahead_visuals_locked();
    refresh_status_pill_locked();
}

/* -------------------------------------------------------------------------- */
/* Widget Tree Construction                                                   */
/* -------------------------------------------------------------------------- */

static void init_fullscreen_transparent_obj(lv_obj_t *obj)
{
    lv_obj_set_pos(obj, 0, 0);
    lv_obj_set_size(obj, HUD_W, HUD_H);
    lv_obj_set_style_bg_opa(obj, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(obj, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(obj, 0, LV_PART_MAIN);
    lv_obj_set_style_radius(obj, 0, LV_PART_MAIN);
    lv_obj_remove_flag(obj, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(obj, LV_SCROLLBAR_MODE_OFF);
}

static void build_hud_scene(lv_obj_t *root)
{
    lv_obj_set_style_bg_color(root, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(root, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_remove_flag(root, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(root, LV_SCROLLBAR_MODE_OFF);

    /* Screen 1: 3D Vector Navigation HUD container */
    s_screen_nav = lv_obj_create(root);
    init_fullscreen_transparent_obj(s_screen_nav);
    lv_obj_set_style_bg_color(s_screen_nav, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_screen_nav, LV_OPA_COVER, LV_PART_MAIN);

    /* 1. Background bezel & concentric range rings (lightweight lv_obj_t circles, zero OOM) */
    s_bg_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_bg_overlay);
    lv_obj_add_event_cb(s_bg_overlay, bg_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    int32_t rider_y_offset = ((HUD_H * (int32_t)s_rider_y_240) / 240) - HUD_CY;

    s_bezel_ring = lv_obj_create(s_bg_overlay);
    lv_obj_set_size(s_bezel_ring, HUD_W - 2, HUD_W - 2);
    lv_obj_set_style_radius(s_bezel_ring, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_bezel_ring, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_bezel_ring, HUD_BEZEL_STROKE_W, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(HUD_COLOR_BEZEL), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_bezel_ring, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_bezel_ring, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_bezel_ring, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_bezel_ring, LV_ALIGN_CENTER, 0, 0);

    int32_t inner_ring_sz = (HUD_MIN_DIM * 33) / 100;
    s_range_ring_inner = lv_obj_create(s_bg_overlay);
    lv_obj_set_size(s_range_ring_inner, inner_ring_sz, inner_ring_sz);
    lv_obj_set_style_radius(s_range_ring_inner, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_range_ring_inner, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_range_ring_inner, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_range_ring_inner, lv_color_hex(HUD_COLOR_RANGE_RING), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_range_ring_inner, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_range_ring_inner, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_range_ring_inner, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_range_ring_inner, LV_ALIGN_CENTER, 0, rider_y_offset);

    int32_t outer_ring_sz = (HUD_MIN_DIM * 66) / 100;
    s_range_ring_outer = lv_obj_create(s_bg_overlay);
    lv_obj_set_size(s_range_ring_outer, outer_ring_sz, outer_ring_sz);
    lv_obj_set_style_radius(s_range_ring_outer, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_range_ring_outer, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_range_ring_outer, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_range_ring_outer, lv_color_hex(HUD_COLOR_RANGE_RING), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_range_ring_outer, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_range_ring_outer, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_range_ring_outer, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_range_ring_outer, LV_ALIGN_CENTER, 0, rider_y_offset);

    /* 2. Map container for ghost branches + main route (hardware bezel clips round panels) */
    s_map_clip = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_map_clip);

    /* Ghost road branches with 4-step tip fade (drawn UNDER main route polyline) */
    s_ghost_overlay = lv_obj_create(s_map_clip);
    init_fullscreen_transparent_obj(s_ghost_overlay);
    lv_obj_add_event_cb(s_ghost_overlay, ghost_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Main route polyline with radial horizon fade */
    s_route_overlay = lv_obj_create(s_map_clip);
    init_fullscreen_transparent_obj(s_route_overlay);
    lv_obj_add_event_cb(s_route_overlay, route_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Off-Road Compass Mode vector overlay (hidden in Route mode) */
    s_compass_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_compass_overlay);
    lv_obj_add_flag(s_compass_overlay, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_event_cb(s_compass_overlay, compass_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* 3. Cardinal N / E / S / W compass labels (rotated dynamically by -s_heading_deg) */
    s_ticks_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_ticks_overlay);

    s_lbl_n = lv_label_create(s_ticks_overlay);
    lv_label_set_text_static(s_lbl_n, "N");
    lv_obj_set_style_text_color(s_lbl_n, lv_color_hex(s_themes[s_theme_idx].accent_hex), LV_PART_MAIN);
    lv_obj_set_style_text_font(s_lbl_n, HUD_FONT_ROAD, LV_PART_MAIN);

    s_lbl_e = lv_label_create(s_ticks_overlay);
    lv_label_set_text_static(s_lbl_e, "E");
    lv_obj_set_style_text_color(s_lbl_e, lv_color_hex(0x94A3B8U), LV_PART_MAIN);
    lv_obj_set_style_text_font(s_lbl_e, LV_FONT_DEFAULT, LV_PART_MAIN);

    s_lbl_s = lv_label_create(s_ticks_overlay);
    lv_label_set_text_static(s_lbl_s, "S");
    lv_obj_set_style_text_color(s_lbl_s, lv_color_hex(0x94A3B8U), LV_PART_MAIN);
    lv_obj_set_style_text_font(s_lbl_s, LV_FONT_DEFAULT, LV_PART_MAIN);

    s_lbl_w = lv_label_create(s_ticks_overlay);
    lv_label_set_text_static(s_lbl_w, "W");
    lv_obj_set_style_text_color(s_lbl_w, lv_color_hex(0x94A3B8U), LV_PART_MAIN);
    lv_obj_set_style_text_font(s_lbl_w, LV_FONT_DEFAULT, LV_PART_MAIN);

    update_compass_positions_locked();

    /* 4. 2.5D Rider Vehicle Chevron (aligned to s_rider_y_240 / 240) */
    int32_t chevron_s = HUD_SCALE((int32_t)s_arrow_size_base);
    if (chevron_s < 6) {
        chevron_s = 6;
    }
    int32_t chevron_box = (chevron_s * 2) + HUD_SCALE(10);
    s_chevron_obj = lv_obj_create(s_screen_nav);
    lv_obj_set_size(s_chevron_obj, chevron_box, chevron_box);
    lv_obj_set_style_bg_opa(s_chevron_obj, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_chevron_obj, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_chevron_obj, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_chevron_obj, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_align(s_chevron_obj, LV_ALIGN_CENTER, 0, rider_y_offset);
    lv_obj_add_event_cb(s_chevron_obj, chevron_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* 5. Unified Full-Width Bottom TBT Dock */
    int32_t pad_top = HUD_SCALE(6);
    int32_t pad_bot = HUD_SCALE(10);
    int32_t glyph_sz = HUD_SCALE(22);
    if (glyph_sz < 18) {
        glyph_sz = 18;
    }
    int32_t glyph_w = (HUD_MIN_DIM >= 360) ? 3 : 2;

    s_tbt_dock = lv_obj_create(s_screen_nav);
    lv_obj_set_size(s_tbt_dock, HUD_W, LV_SIZE_CONTENT);
    lv_obj_set_style_min_height(s_tbt_dock, HUD_TBT_DOCK_MIN_H, LV_PART_MAIN);
    lv_obj_set_style_radius(s_tbt_dock, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_tbt_dock, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_side(s_tbt_dock, LV_BORDER_SIDE_TOP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_tbt_dock, (HUD_MIN_DIM >= 360) ? 2 : 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_tbt_dock, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_set_style_border_opa(s_tbt_dock, 46, LV_PART_MAIN);
    lv_obj_set_style_pad_top(s_tbt_dock, pad_top, LV_PART_MAIN);
    lv_obj_set_style_pad_bottom(s_tbt_dock, pad_bot, LV_PART_MAIN);
    lv_obj_set_style_pad_hor(s_tbt_dock, HUD_SCALE(12), LV_PART_MAIN);
    lv_obj_set_style_pad_row(s_tbt_dock, HUD_SCALE(3), LV_PART_MAIN);
    lv_obj_set_flex_flow(s_tbt_dock, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_align(s_tbt_dock, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(s_tbt_dock, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_align(s_tbt_dock, LV_ALIGN_BOTTOM_MID, 0, 0);

    /* Road name (centered, max ~62% width, up to 2 lines) */
    s_road_buf[0] = '\0';
    s_road_label = lv_label_create(s_tbt_dock);
    lv_obj_set_width(s_road_label, HUD_TBT_ROAD_W);
    lv_obj_set_style_max_height(s_road_label, (HUD_MIN_DIM >= 360) ? 42 : 34, LV_PART_MAIN);
    lv_label_set_long_mode(s_road_label, LV_LABEL_LONG_DOT);
    lv_obj_set_style_text_align(s_road_label, LV_TEXT_ALIGN_CENTER, LV_PART_MAIN);
    lv_obj_set_style_text_font(s_road_label, HUD_FONT_ROAD, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_road_label, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_label_set_text_static(s_road_label, s_road_buf);

    /* Maneuver row: [Maneuver Icon + Bold Distance] + [Lane Guidance Pill] */
    lv_obj_t *maneuver_row = lv_obj_create(s_tbt_dock);
    lv_obj_set_size(maneuver_row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(maneuver_row, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(maneuver_row, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(maneuver_row, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_column(maneuver_row, HUD_SCALE(8), LV_PART_MAIN);
    lv_obj_set_flex_flow(maneuver_row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(maneuver_row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(maneuver_row, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    lv_obj_t *glyph_box = lv_obj_create(maneuver_row);
    lv_obj_set_size(glyph_box, glyph_sz, glyph_sz);
    lv_obj_set_style_bg_opa(glyph_box, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(glyph_box, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(glyph_box, 0, LV_PART_MAIN);
    lv_obj_remove_flag(glyph_box, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    s_maneuver_line = lv_line_create(glyph_box);
    lv_obj_set_pos(s_maneuver_line, 0, 0);
    lv_obj_set_size(s_maneuver_line, glyph_sz, glyph_sz);
    lv_obj_set_style_line_width(s_maneuver_line, glyph_w, LV_PART_MAIN);
    lv_obj_set_style_line_rounded(s_maneuver_line, true, LV_PART_MAIN);

    s_maneuver_line2 = lv_line_create(glyph_box);
    lv_obj_set_pos(s_maneuver_line2, 0, 0);
    lv_obj_set_size(s_maneuver_line2, glyph_sz, glyph_sz);
    lv_obj_set_style_line_width(s_maneuver_line2, glyph_w, LV_PART_MAIN);
    lv_obj_set_style_line_rounded(s_maneuver_line2, true, LV_PART_MAIN);

    s_dist_buf[0] = '\0';
    s_dist_label = lv_label_create(maneuver_row);
    lv_obj_set_style_text_font(s_dist_label, HUD_FONT_DIST, LV_PART_MAIN);
    lv_label_set_text_static(s_dist_label, s_dist_buf);

    /* Lane guidance pill */
    int32_t lane_w = HUD_SCALE(7);
    int32_t lane_h = HUD_SCALE(12);
    if (lane_w < 6) {
        lane_w = 6;
    }
    if (lane_h < 10) {
        lane_h = 10;
    }
    int32_t lane_stroke = (HUD_MIN_DIM >= 360) ? 2 : 2;

    s_lane_pill = lv_obj_create(maneuver_row);
    lv_obj_set_size(s_lane_pill, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_color(s_lane_pill, lv_color_hex(HUD_COLOR_BLACK), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_lane_pill, 140, LV_PART_MAIN); /* ~55% opacity */
    lv_obj_set_style_border_width(s_lane_pill, 1, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_lane_pill, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_set_style_border_opa(s_lane_pill, 32, LV_PART_MAIN);
    lv_obj_set_style_radius(s_lane_pill, HUD_SCALE(4), LV_PART_MAIN);
    lv_obj_set_style_pad_hor(s_lane_pill, HUD_SCALE(5), LV_PART_MAIN);
    lv_obj_set_style_pad_ver(s_lane_pill, HUD_SCALE(3), LV_PART_MAIN);
    lv_obj_set_style_pad_column(s_lane_pill, HUD_SCALE(3), LV_PART_MAIN);
    lv_obj_set_flex_flow(s_lane_pill, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(s_lane_pill, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(s_lane_pill, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    for (uint8_t i = 0U; i < HUD_MAX_LANE_ARROWS; i++) {
        s_lane_slots[i] = lv_obj_create(s_lane_pill);
        lv_obj_set_size(s_lane_slots[i], lane_w, lane_h);
        lv_obj_set_style_bg_opa(s_lane_slots[i], LV_OPA_TRANSP, LV_PART_MAIN);
        lv_obj_set_style_border_width(s_lane_slots[i], 0, LV_PART_MAIN);
        lv_obj_set_style_pad_all(s_lane_slots[i], 0, LV_PART_MAIN);
        lv_obj_remove_flag(s_lane_slots[i], LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

        int32_t lx = lane_w / 2;
        int32_t head_y = (lane_h * 4) / 10;
        set_pt(&s_lane_pts[i][0], lx,         lane_h - 1);
        set_pt(&s_lane_pts[i][1], lx,         1);
        set_pt(&s_lane_pts[i][2], 1,          head_y);
        set_pt(&s_lane_pts[i][3], lx,         1);
        set_pt(&s_lane_pts[i][4], lane_w - 1, head_y);

        s_lane_lines[i] = lv_line_create(s_lane_slots[i]);
        lv_obj_set_pos(s_lane_lines[i], 0, 0);
        lv_obj_set_size(s_lane_lines[i], lane_w, lane_h);
        lv_obj_set_style_line_width(s_lane_lines[i], lane_stroke, LV_PART_MAIN);
        lv_obj_set_style_line_rounded(s_lane_lines[i], true, LV_PART_MAIN);
        lv_line_set_points(s_lane_lines[i], s_lane_pts[i], 5U);
    }

    /* Screen 2: Telemetry Dashboard (Bike Computer) */
    s_screen_dash = hud_screen_dash_create(root, &s_themes[s_theme_idx]);
    if (s_screen_dash != NULL) {
        lv_obj_add_flag(s_screen_dash, LV_OBJ_FLAG_HIDDEN);
    }

    /* Screen 3: Capability-Driven Options Menu */
    s_screen_options = hud_screen_options_create(root, &s_themes[s_theme_idx]);
    if (s_screen_options != NULL) {
        lv_obj_add_flag(s_screen_options, LV_OBJ_FLAG_HIDDEN);
    }

    /* Screen 4: Standby Pairing Screen (Disconnected) */
    s_screen_standby = hud_screen_standby_create(root, &s_themes[s_theme_idx]);
    if (s_screen_standby != NULL) {
        lv_obj_add_flag(s_screen_standby, LV_OBJ_FLAG_HIDDEN);
    }

    /* Screen 5: Wireless BLE OTA Progress Screen */
    s_screen_ota = hud_screen_ota_create(root, &s_themes[s_theme_idx]);
    if (s_screen_ota != NULL) {
        lv_obj_add_flag(s_screen_ota, LV_OBJ_FLAG_HIDDEN);
    }

    /* 6. Top-Center Status / Look-Ahead / Toast Pill (drawn above all 3 screens) */
    s_status_pill = lv_obj_create(root);
    lv_obj_set_size(s_status_pill, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_max_width(s_status_pill, (HUD_W * 74) / 100, LV_PART_MAIN);
    lv_obj_set_style_radius(s_status_pill, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_status_pill, lv_color_hex(HUD_COLOR_PILL_BG), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_status_pill, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_status_pill, 1, LV_PART_MAIN);
    lv_obj_set_style_pad_hor(s_status_pill, HUD_SCALE(10), LV_PART_MAIN);
    lv_obj_set_style_pad_ver(s_status_pill, HUD_SCALE(4), LV_PART_MAIN);
    lv_obj_set_style_pad_column(s_status_pill, HUD_SCALE(6), LV_PART_MAIN);
    lv_obj_set_flex_flow(s_status_pill, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(s_status_pill, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(s_status_pill, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_align(s_status_pill, LV_ALIGN_TOP_MID, 0, HUD_STATUS_TOP_Y);

    int32_t dot_sz = HUD_SCALE(6);
    if (dot_sz < 5) {
        dot_sz = 5;
    }
    s_status_dot = lv_obj_create(s_status_pill);
    lv_obj_set_size(s_status_dot, dot_sz, dot_sz);
    lv_obj_set_style_radius(s_status_dot, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_status_dot, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    s_status_buf[0] = '\0';
    s_status_label = lv_label_create(s_status_pill);
    lv_obj_set_style_max_width(s_status_label, (HUD_W * 64) / 100, LV_PART_MAIN);
    lv_label_set_long_mode(s_status_label, LV_LABEL_LONG_CLIP);
    lv_obj_set_style_text_font(s_status_label, LV_FONT_DEFAULT, LV_PART_MAIN);
    lv_label_set_text_static(s_status_label, s_status_buf);

    /* Static-lifetime timers (created once, paused until needed) */
    s_toast_timer = lv_timer_create(toast_timer_cb, HUD_TOAST_DURATION_MS, NULL);
    if (s_toast_timer != NULL) {
        lv_timer_pause(s_toast_timer);
    }
    s_look_ahead_timer = lv_timer_create(look_ahead_timer_cb, HUD_LOOKAHEAD_TIMEOUT_MS, NULL);
    if (s_look_ahead_timer != NULL) {
        lv_timer_pause(s_look_ahead_timer);
    }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

esp_err_t hud_ui_init(lv_display_t *disp)
{
    if (disp == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    if (!lvgl_port_lock(0)) {
        return ESP_ERR_TIMEOUT;
    }

    lv_display_set_default(disp);
    lv_obj_t *root = lv_display_get_screen_active(disp);

    s_ble_connected = false;
    s_tbt_user_hidden = false;
    s_tbt_data_active = false;
    s_turn_now = false;
    s_look_ahead_step = 0;
    s_look_ahead_active = false;
    s_active_screen = HUD_SCREEN_STANDBY;
    s_nav_mode = ARAHIN_NAV_MODE_ROUTE;
    s_compass_dest_bearing = 0U;
    s_compass_dest_dist_m = 0U;
    s_toast_active = false;
    s_toast_buf[0] = '\0';
    s_rider_y_240 = 154U;
    s_arrow_size_base = 14U;
    s_show_ghost_roads = true;
    s_heading_deg = 0U;
    s_has_prev_route_bbox = false;
    s_has_prev_ghost_bbox = false;
    s_last_tbt_active = false;
    s_last_tbt_opcode = 0xFFU;
    s_last_tbt_dist_m = 0xFFFFU;
    s_last_turn_now = false;
    s_last_road_name[0] = '\0';
    s_perf_window_us = 0;
    s_perf_ble_frames = 0U;
    s_perf_draw_frames = 0U;
    s_perf_draw_us_acc = 0U;

    build_hud_scene(root);
    set_screen_locked(HUD_SCREEN_STANDBY);
    set_standby_dock_locked();
    apply_theme_locked();
    refresh_tbt_visibility_locked();
    refresh_look_ahead_visuals_locked();

    s_initialized = true;

    lvgl_port_unlock();

    ESP_LOGI(TAG, "Initialized HUD UI (%ldx%ld, shape=%d)",
             (long)HUD_W, (long)HUD_H, (int)BOARD_DISPLAY_SHAPE);
    return ESP_OK;
}

void hud_ui_set_screen(hud_screen_t screen)
{
    if (!s_initialized || (unsigned)screen > (unsigned)HUD_SCREEN_OTA || !lvgl_port_lock(0)) {
        return;
    }

    set_screen_locked(screen);
    lvgl_port_unlock();
}

hud_screen_t hud_ui_get_screen(void)
{
    return s_active_screen;
}

void hud_ui_next_screen(int delta)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (!s_ble_connected) {
        set_screen_locked((s_active_screen == HUD_SCREEN_STANDBY)
                              ? HUD_SCREEN_OPTIONS
                              : HUD_SCREEN_STANDBY);
    } else {
        int cur = (s_active_screen == HUD_SCREEN_STANDBY) ? 0 : (int)s_active_screen;
        int next = (cur + delta) % 3;
        if (next < 0) {
            next += 3;
        }
        set_screen_locked((hud_screen_t)next);
    }
    lvgl_port_unlock();
}

void hud_ui_set_ble_connected(bool connected)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    s_ble_connected = connected;
    if (connected) {
        if (s_active_screen == HUD_SCREEN_STANDBY) {
            set_screen_locked(HUD_SCREEN_NAV);
        }
    } else {
        s_route_count = 0U;
        s_has_prev_route_bbox = false;
        if (s_route_overlay != NULL) {
            lv_obj_invalidate(s_route_overlay);
        }
        s_ghost_count = 0U;
        s_has_prev_ghost_bbox = false;
        if (s_ghost_overlay != NULL) {
            lv_obj_invalidate(s_ghost_overlay);
        }
        s_look_ahead_active = false;
        s_look_ahead_step = 0;
        if (s_look_ahead_timer != NULL) {
            lv_timer_pause(s_look_ahead_timer);
        }
        refresh_look_ahead_visuals_locked();
        if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
            set_standby_dock_locked();
        }
        if (s_active_screen != HUD_SCREEN_OPTIONS) {
            set_screen_locked(HUD_SCREEN_STANDBY);
        }
    }

    hud_screen_dash_set_ble_connected(connected);
    sync_options_values_locked();
    refresh_status_pill_locked();
    refresh_tbt_visibility_locked();
    lvgl_port_unlock();
}

void hud_ui_update_nav(const arahin_nav_state_t *nav)
{
    if (!s_initialized || nav == NULL || !lvgl_port_lock(0)) {
        return;
    }

    s_perf_ble_frames++;
    int32_t bbox_pad = get_scaled_road_width() + 4;

    /* 1. Ghost road branches (drawn UNDER main route polyline with smooth tip fade) */
    uint8_t branch_count = nav->intersections.count;
    if (branch_count > ARAHIN_MAX_INTERSECTIONS) {
        branch_count = ARAHIN_MAX_INTERSECTIONS;
    }
    uint8_t next_ghost_count = s_show_ghost_roads ? branch_count : 0U;
    bool ghost_dirty = (next_ghost_count != s_ghost_count);
    lv_area_t curr_ghost_bbox = { 0, 0, 0, 0 };
    bool has_curr_ghost = (next_ghost_count > 0U);
    for (uint8_t i = 0U; i < next_ghost_count; i++) {
        int32_t nx1 = map_coord_x(nav->intersections.segments[i].x1);
        int32_t ny1 = map_coord_y(nav->intersections.segments[i].y1);
        int32_t nx2 = map_coord_x(nav->intersections.segments[i].x2);
        int32_t ny2 = map_coord_y(nav->intersections.segments[i].y2);
        if (!ghost_dirty &&
            ((int32_t)s_branch_pts[i][0].x != nx1 || (int32_t)s_branch_pts[i][0].y != ny1 ||
             (int32_t)s_branch_pts[i][1].x != nx2 || (int32_t)s_branch_pts[i][1].y != ny2)) {
            ghost_dirty = true;
        }
        set_pt(&s_branch_pts[i][0], nx1, ny1);
        set_pt(&s_branch_pts[i][1], nx2, ny2);

        int32_t seg_min_x = LV_MIN(nx1, nx2);
        int32_t seg_max_x = LV_MAX(nx1, nx2);
        int32_t seg_min_y = LV_MIN(ny1, ny2);
        int32_t seg_max_y = LV_MAX(ny1, ny2);
        if (i == 0U) {
            curr_ghost_bbox.x1 = seg_min_x;
            curr_ghost_bbox.y1 = seg_min_y;
            curr_ghost_bbox.x2 = seg_max_x;
            curr_ghost_bbox.y2 = seg_max_y;
        } else {
            if (seg_min_x < curr_ghost_bbox.x1) { curr_ghost_bbox.x1 = seg_min_x; }
            if (seg_min_y < curr_ghost_bbox.y1) { curr_ghost_bbox.y1 = seg_min_y; }
            if (seg_max_x > curr_ghost_bbox.x2) { curr_ghost_bbox.x2 = seg_max_x; }
            if (seg_max_y > curr_ghost_bbox.y2) { curr_ghost_bbox.y2 = seg_max_y; }
        }
    }
    if (has_curr_ghost) {
        curr_ghost_bbox.x1 -= bbox_pad;
        curr_ghost_bbox.y1 -= bbox_pad;
        curr_ghost_bbox.x2 += bbox_pad;
        curr_ghost_bbox.y2 += bbox_pad;
    }
    s_ghost_count = next_ghost_count;
    if (ghost_dirty) {
        invalidate_overlay_bbox(s_ghost_overlay, &s_prev_ghost_bbox, &s_has_prev_ghost_bbox,
                                &curr_ghost_bbox, has_curr_ghost);
    }

    /* 2. Main vector route polyline (dirty-checked for high FPS) */
    uint8_t pt_count = nav->vector.count;
    if (pt_count > ARAHIN_MAX_VECTOR_POINTS) {
        pt_count = ARAHIN_MAX_VECTOR_POINTS;
    }
    uint8_t next_route_count = (pt_count >= 2U) ? pt_count : 0U;
    bool route_dirty = (next_route_count != s_route_count);
    lv_area_t curr_route_bbox = { 0, 0, 0, 0 };
    bool has_curr_route = (next_route_count > 0U);
    for (uint8_t i = 0U; i < next_route_count; i++) {
        int32_t rx = map_coord_x(nav->vector.points[i].x);
        int32_t ry = map_coord_y(nav->vector.points[i].y);
        if (!route_dirty && ((int32_t)s_route_pts[i].x != rx || (int32_t)s_route_pts[i].y != ry)) {
            route_dirty = true;
        }
        set_pt(&s_route_pts[i], rx, ry);

        if (i == 0U) {
            curr_route_bbox.x1 = rx;
            curr_route_bbox.y1 = ry;
            curr_route_bbox.x2 = rx;
            curr_route_bbox.y2 = ry;
        } else {
            if (rx < curr_route_bbox.x1) { curr_route_bbox.x1 = rx; }
            if (ry < curr_route_bbox.y1) { curr_route_bbox.y1 = ry; }
            if (rx > curr_route_bbox.x2) { curr_route_bbox.x2 = rx; }
            if (ry > curr_route_bbox.y2) { curr_route_bbox.y2 = ry; }
        }
    }
    if (has_curr_route) {
        curr_route_bbox.x1 -= bbox_pad;
        curr_route_bbox.y1 -= bbox_pad;
        curr_route_bbox.x2 += bbox_pad;
        curr_route_bbox.y2 += bbox_pad;
    }
    s_route_count = next_route_count;
    if (route_dirty) {
        if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
            invalidate_overlay_bbox(s_compass_overlay, &s_prev_route_bbox, &s_has_prev_route_bbox,
                                    &curr_route_bbox, has_curr_route);
        } else {
            invalidate_overlay_bbox(s_route_overlay, &s_prev_route_bbox, &s_has_prev_route_bbox,
                                    &curr_route_bbox, has_curr_route);
        }
    }

    /* 3. Unified Bottom TBT Dock */
    if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
        s_tbt_data_active = nav->tbt.active;
        if (nav->tbt.active) {
            if (!s_last_tbt_active || nav->tbt.opcode != s_last_tbt_opcode) {
                int32_t glyph_sz = HUD_SCALE(22);
                if (glyph_sz < 18) {
                    glyph_sz = 18;
                }
                update_maneuver_glyph_locked(nav->tbt.opcode, glyph_sz);
                s_last_tbt_opcode = nav->tbt.opcode;
            }

            bool turn_now = (nav->tbt.distance_m <= HUD_TURN_NOW_METERS);
            s_turn_now = turn_now;

            if (!s_last_tbt_active || nav->tbt.distance_m != s_last_tbt_dist_m) {
                if (turn_now) {
                    snprintf(s_dist_buf, sizeof(s_dist_buf), "NOW");
                } else if (nav->tbt.distance_m >= 1000U) {
                    uint16_t km = nav->tbt.distance_m / 1000U;
                    uint16_t tenths = (nav->tbt.distance_m % 1000U) / 100U;
                    snprintf(s_dist_buf, sizeof(s_dist_buf), "%u.%ukm", (unsigned)km, (unsigned)tenths);
                } else {
                    snprintf(s_dist_buf, sizeof(s_dist_buf), "%um", (unsigned)nav->tbt.distance_m);
                }
                lv_label_set_text_static(s_dist_label, s_dist_buf);
                s_last_tbt_dist_m = nav->tbt.distance_m;
            }

            if (!s_last_tbt_active || strncmp(s_last_road_name, nav->tbt.road_name, sizeof(s_last_road_name)) != 0) {
                if (nav->tbt.road_name[0] != '\0') {
                    snprintf(s_road_buf, sizeof(s_road_buf), "%s", nav->tbt.road_name);
                    lv_label_set_text_static(s_road_label, s_road_buf);
                    lv_obj_remove_flag(s_road_label, LV_OBJ_FLAG_HIDDEN);
                } else {
                    s_road_buf[0] = '\0';
                    lv_obj_add_flag(s_road_label, LV_OBJ_FLAG_HIDDEN);
                }
                snprintf(s_last_road_name, sizeof(s_last_road_name), "%s", nav->tbt.road_name);
            }

            update_lane_guidance_locked(nav->tbt.lane_bitmask);

            if (!s_last_tbt_active || turn_now != s_last_turn_now) {
                apply_tbt_colors_locked();
                s_last_turn_now = turn_now;
            }

            s_last_tbt_active = true;
        } else if (s_last_tbt_active) {
            set_standby_dock_locked();
        }
    }

    if (s_tbt_dock != NULL && lv_obj_has_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN) != s_tbt_user_hidden) {
        refresh_tbt_visibility_locked();
    }

    int64_t now_us = esp_timer_get_time();
    if (s_perf_window_us == 0) {
        s_perf_window_us = now_us;
    } else {
        int64_t elapsed_us = now_us - s_perf_window_us;
        if (elapsed_us >= 2000000LL) {
            double elapsed_s = (double)elapsed_us / 1000000.0;
            double ble_hz = (double)s_perf_ble_frames / elapsed_s;
            double draw_hz = (double)s_perf_draw_frames / elapsed_s;
            unsigned long avg_us = (s_perf_draw_frames > 0U)
                ? (unsigned long)(s_perf_draw_us_acc / (uint64_t)s_perf_draw_frames)
                : 0UL;
            ESP_LOGI(TAG, "PERF: ble=%.1fHz draw=%.1fHz route_cb=%luus", ble_hz, draw_hz, avg_us);
            s_perf_window_us = now_us;
            s_perf_ble_frames = 0U;
            s_perf_draw_frames = 0U;
            s_perf_draw_us_acc = 0U;
        }
    }

    lvgl_port_unlock();
}

void hud_ui_update_telemetry(const arahin_telemetry_sync_t *tel)
{
    if (!s_initialized || tel == NULL || !lvgl_port_lock(0)) {
        return;
    }

    hud_screen_dash_update_telemetry(tel);
    lvgl_port_unlock();
}

void hud_ui_set_nav_mode(uint8_t nav_mode, uint16_t dest_bearing_deg, uint16_t dest_dist_m)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    uint8_t normalized_mode = (nav_mode == ARAHIN_NAV_MODE_COMPASS)
        ? ARAHIN_NAV_MODE_COMPASS
        : ARAHIN_NAV_MODE_ROUTE;
    dest_bearing_deg %= 360U;

    bool mode_changed = (s_nav_mode != normalized_mode);
    s_nav_mode = normalized_mode;
    s_compass_dest_bearing = dest_bearing_deg;
    s_compass_dest_dist_m = dest_dist_m;

    if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
        if (s_look_ahead_active || s_look_ahead_step != 0) {
            s_look_ahead_active = false;
            s_look_ahead_step = 0;
            if (s_look_ahead_timer != NULL) {
                lv_timer_pause(s_look_ahead_timer);
            }
            refresh_look_ahead_visuals_locked();
            refresh_status_pill_locked();
        }
        if (s_route_overlay != NULL) {
            lv_obj_add_flag(s_route_overlay, LV_OBJ_FLAG_HIDDEN);
        }
        if (s_ghost_overlay != NULL) {
            lv_obj_add_flag(s_ghost_overlay, LV_OBJ_FLAG_HIDDEN);
        }
        if (s_compass_overlay != NULL) {
            lv_obj_remove_flag(s_compass_overlay, LV_OBJ_FLAG_HIDDEN);
            lv_obj_invalidate(s_compass_overlay);
        }
        s_last_tbt_active = false;
        update_compass_dock_locked();
    } else {
        if (s_compass_overlay != NULL) {
            lv_obj_add_flag(s_compass_overlay, LV_OBJ_FLAG_HIDDEN);
        }
        if (s_route_overlay != NULL) {
            lv_obj_remove_flag(s_route_overlay, LV_OBJ_FLAG_HIDDEN);
        }
        if (s_ghost_overlay != NULL) {
            lv_obj_remove_flag(s_ghost_overlay, LV_OBJ_FLAG_HIDDEN);
        }
        if (mode_changed) {
            set_standby_dock_locked();
        }
    }

    lvgl_port_unlock();
}

bool hud_ui_is_compass_mode(void)
{
    return (s_nav_mode == ARAHIN_NAV_MODE_COMPASS);
}

void hud_ui_toggle_tbt_card(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    s_tbt_user_hidden = !s_tbt_user_hidden;
    refresh_tbt_visibility_locked();
    sync_options_values_locked();

    lvgl_port_unlock();
}

void hud_ui_cycle_theme(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    s_theme_idx = (uint8_t)((s_theme_idx + 1U) % HUD_THEME_COUNT);
    apply_theme_locked();

    lvgl_port_unlock();
}

void hud_ui_set_theme(uint8_t theme_id)
{
    if (!s_initialized) {
        return;
    }

    if (theme_id < ARAHIN_THEME_WHITE || theme_id > ARAHIN_THEME_MONOCHROME) {
        return;
    }

    if (!lvgl_port_lock(0)) {
        return;
    }

    s_theme_idx = (uint8_t)(theme_id - ARAHIN_THEME_WHITE);
    apply_theme_locked();

    lvgl_port_unlock();
}

void hud_ui_set_road_width(uint8_t width_px)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (width_px < 2U) {
        width_px = 2U;
    } else if (width_px > 30U) {
        width_px = 30U;
    }

    s_road_width_base = width_px;
    apply_theme_locked();

    lvgl_port_unlock();
}

void hud_ui_set_view(uint8_t rider_y_240, uint8_t arrow_size_px, bool show_tbt, bool show_ghost, uint8_t ghost_style, bool is_3d, uint16_t heading_deg)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (rider_y_240 < 60U) {
        rider_y_240 = 60U;
    } else if (rider_y_240 > 200U) {
        rider_y_240 = 200U;
    }
    if (arrow_size_px < 6U) {
        arrow_size_px = 6U;
    } else if (arrow_size_px > 28U) {
        arrow_size_px = 28U;
    }
    if (ghost_style > 2U) {
        ghost_style = 0U;
    }
    heading_deg %= 360U;

    bool arrow_changed = (s_arrow_size_base != arrow_size_px);
    bool ghost_changed = (s_ghost_style != ghost_style) || (s_show_ghost_roads != show_ghost);
    bool is_3d_changed = (s_is_3d != is_3d);

    s_rider_y_240 = rider_y_240;
    s_arrow_size_base = arrow_size_px;
    s_show_ghost_roads = show_ghost;
    s_ghost_style = ghost_style;
    s_is_3d = is_3d;
    s_tbt_user_hidden = !show_tbt;
    s_heading_deg = heading_deg;

    int32_t rider_y_px = (HUD_H * (int32_t)s_rider_y_240) / 240;
    int32_t y_ofs = rider_y_px - HUD_CY;

    if (s_range_ring_inner != NULL) {
        lv_obj_align(s_range_ring_inner, LV_ALIGN_CENTER, 0, y_ofs);
    }
    if (s_range_ring_outer != NULL) {
        lv_obj_align(s_range_ring_outer, LV_ALIGN_CENTER, 0, y_ofs);
    }

    if (s_chevron_obj != NULL) {
        if (arrow_changed) {
            int32_t chevron_s = (((int32_t)s_arrow_size_base * HUD_MIN_DIM) + 140) / 280;
            if (chevron_s < 6) {
                chevron_s = 6;
            }
            int32_t chevron_box = (chevron_s * 2) + HUD_SCALE(10);
            lv_obj_set_size(s_chevron_obj, chevron_box, chevron_box);
        }
        lv_obj_align(s_chevron_obj, LV_ALIGN_CENTER, 0, y_ofs);
        lv_obj_invalidate(s_chevron_obj);
    }

    update_compass_positions_locked();

    if ((ghost_changed || is_3d_changed) && s_ghost_overlay != NULL) {
        lv_obj_invalidate(s_ghost_overlay);
    }
    if (is_3d_changed && s_route_overlay != NULL) {
        lv_obj_invalidate(s_route_overlay);
    }
    if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS && s_compass_overlay != NULL) {
        lv_obj_invalidate(s_compass_overlay);
    }

    refresh_tbt_visibility_locked();
    sync_options_values_locked();
    lvgl_port_unlock();
}

void hud_ui_set_look_ahead_mode(bool active)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    s_look_ahead_active = active;
    if (!active) {
        s_look_ahead_step = 0;
        if (s_look_ahead_timer != NULL) {
            lv_timer_pause(s_look_ahead_timer);
        }
    } else if (s_look_ahead_timer != NULL) {
        lv_timer_reset(s_look_ahead_timer);
        lv_timer_resume(s_look_ahead_timer);
    }

    refresh_look_ahead_visuals_locked();
    refresh_status_pill_locked();
    lvgl_port_unlock();
}

bool hud_ui_is_look_ahead_active(void)
{
    return s_look_ahead_active || (s_look_ahead_step != 0);
}

void hud_ui_set_look_ahead(int step_delta)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (step_delta == 0) {
        s_look_ahead_active = false;
        s_look_ahead_step = 0;
        if (s_look_ahead_timer != NULL) {
            lv_timer_pause(s_look_ahead_timer);
        }
        refresh_look_ahead_visuals_locked();
        refresh_status_pill_locked();
    } else if (s_look_ahead_active) {
        /* Already in Look-Ahead modal: just keep 8s timer alive with zero bezel/pill redraws */
        if (s_look_ahead_timer != NULL) {
            lv_timer_reset(s_look_ahead_timer);
            lv_timer_resume(s_look_ahead_timer);
        }
    } else {
        s_look_ahead_step += step_delta;
        if (s_look_ahead_step < 0) {
            s_look_ahead_step = 0;
            if (s_look_ahead_timer != NULL) {
                lv_timer_pause(s_look_ahead_timer);
            }
        } else if (s_look_ahead_timer != NULL) {
            lv_timer_reset(s_look_ahead_timer);
            lv_timer_resume(s_look_ahead_timer);
        }
        refresh_look_ahead_visuals_locked();
        refresh_status_pill_locked();
    }

    lvgl_port_unlock();
}

void hud_ui_sync_hw_values(uint8_t brightness_pct, uint8_t rot_idx)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    s_brightness_pct = brightness_pct;
    s_rot_idx = rot_idx;
    sync_options_values_locked();
    lvgl_port_unlock();
}

void hud_ui_options_move(int delta)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    hud_screen_options_move(delta);
    lvgl_port_unlock();
}

hud_option_action_t hud_ui_options_activate(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return HUD_OPT_NONE;
    }

    hud_option_action_t action = hud_screen_options_activate();
    lvgl_port_unlock();
    return action;
}

hud_option_action_t hud_ui_options_tap(int32_t x, int32_t y)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return HUD_OPT_NONE;
    }

    hud_option_action_t action = hud_screen_options_tap(x, y);
    lvgl_port_unlock();
    return action;
}

void hud_ui_show_toast(const char *msg)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (msg == NULL || msg[0] == '\0') {
        s_toast_active = false;
        s_toast_buf[0] = '\0';
        if (s_toast_timer != NULL) {
            lv_timer_pause(s_toast_timer);
        }
    } else {
        snprintf(s_toast_buf, sizeof(s_toast_buf), "%s", msg);
        s_toast_active = true;
        if (s_toast_timer != NULL) {
            lv_timer_reset(s_toast_timer);
            lv_timer_resume(s_toast_timer);
        }
    }

    refresh_status_pill_locked();
    lvgl_port_unlock();
}

const char *hud_ui_get_theme_name(void)
{
    return s_themes[s_theme_idx].short_name;
}

bool hud_ui_is_tbt_visible(void)
{
    return !s_tbt_user_hidden;
}

void hud_ui_update_ota_progress(uint8_t percent, uint32_t received_kb,
                                uint32_t total_kb, const char *status_text)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    hud_screen_ota_update(percent, received_kb, total_kb, status_text);
    lvgl_port_unlock();
}
