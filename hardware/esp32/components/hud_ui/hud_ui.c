#include "hud_ui.h"
#include "hud_ui_internal.h"

#include <math.h>
#include <stdio.h>
#include <string.h>

#include "board_config.h"
#include "esp_log.h"
#include "esp_lvgl_port.h"
#include "esp_timer.h"
#include "gps_hal.h"
#include "map_store.h"
#include "route_store.h"
#ifdef CONFIG_ARAHIN_DEV_METRICS
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#endif

static const char *TAG = "hud_ui";

/* -------------------------------------------------------------------------- */
/* HUD Screen-1 Layout Constants                                              */
/* -------------------------------------------------------------------------- */

#define HUD_TBT_DOCK_MIN_H  ((HUD_H * 24) / 100)
#define HUD_TBT_ROAD_W      ((HUD_W * 62) / 100)
#define HUD_STATUS_TOP_Y    ((HUD_H * 7) / 100)

#define HUD_DEFAULT_ROAD_BASE_PX 14U
#define HUD_MAX_LANE_ARROWS      8U
#define HUD_LOCAL_ROUTE_MAX_PTS  128U
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
#define HUD_THEME_COUNT          1U
#else
#define HUD_THEME_COUNT          6U
#endif
#define HUD_TURN_NOW_METERS      25U
#define HUD_TOAST_DURATION_MS    1800U
#define HUD_LOOKAHEAD_TIMEOUT_MS 8000U

static const hud_theme_palette_t s_themes[HUD_THEME_COUNT] = {
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    /* 1-bit monochrome palette (white foreground on black background) */
    { "MONO",    0xFFFFFFU, 0xFFFFFFU, 0xFFFFFFU, 0xFFFFFFU, 0xFFFFFFU },
#else
    /* 0x01 Default (subtle calm blue) */
    { "DEFAULT", 0x7EB6FFU, 0x5B9BF0U, 0x475569U, 0xE2F1FFU, 0xFFB703U },
    /* 0x02 Cyan */
    { "CYAN",    0x00F5FFU, 0x00F5FFU, 0x0E7490U, 0xFFB703U, 0xFF5E5BU },
    /* 0x03 Amber */
    { "AMBER",   0xFFB703U, 0xFFB703U, 0xB45309U, 0x00E5FFU, 0xFFFFFFU },
    /* 0x04 Emerald */
    { "EMERALD", 0x10B981U, 0x10B981U, 0x047857U, 0xFFB703U, 0x38BDF8U },
    /* 0x05 Mono */
    { "MONO",    0xE2E8F0U, 0x94A3B8U, 0x475569U, 0x38BDF8U, 0xFFB703U },
    /* 0x06 Pink */
    { "PINK",    0xFF2E93U, 0xFF70B8U, 0x9D174DU, 0x00F5FFU, 0xFFE066U },
#endif
};

/* -------------------------------------------------------------------------- */
/* Static UI State & Zero-Heap Point/String Buffers                           */
/* -------------------------------------------------------------------------- */

static bool s_initialized = false;
static bool s_is_dimmed = false;
static uint8_t s_theme_idx = 0U; /* Default: Classic White (matches HudCanvas.svelte) */
static uint8_t s_road_width_base = HUD_DEFAULT_ROAD_BASE_PX;
static uint8_t s_rider_y_240 = 168U;
static uint8_t s_tbt_height_pct = 22U;
static uint8_t s_arrow_size_base = 14U;
static bool s_show_ghost_roads = true;
static bool s_is_3d = true;
static uint8_t s_tilt_deg = 45U;
static float s_tilt_sin = 0.0f;
static float s_tilt_cos = 1.0f;
static int32_t s_horizon_y = 0;
static float s_chevron_bank_rad = 0.0f;
static uint16_t s_heading_deg = 0U;
static float s_disp_heading_deg = 0.0f;
static uint8_t s_ghost_count = 0U;
static uint8_t s_route_count = 0U;
static bool s_ble_connected = false;
static bool s_tbt_user_hidden = false;
static bool s_tbt_data_active = false;
static bool s_turn_now = false;
static uint8_t s_last_lane_mask = 0xFFU;
static bool s_look_ahead_active = false;
static bool s_toast_active = false;
static bool s_off_route_active = false;
static bool s_off_route_before_start = false;
static uint32_t s_off_route_dist_m = 0U;
static uint8_t s_rec_state = 0U;
static uint16_t s_edge_progress_permille = 0U;
static uint8_t s_edge_color_id = HUD_EDGE_COLOR_THEME;
static bool s_edge_flashing = false;

static uint16_t s_route_hint_idx = 0U;
static float s_la_target_m = 0.0f;
static float s_la_cur_m = 0.0f;
static float s_la_remaining_m = 0.0f;
static float s_disp_scale_100 = 200.0f;
static float s_target_scale_100 = 200.0f;
static int64_t s_local_zoom_hold_until_us = 0;
static float s_pan_east_m = 0.0f;
static float s_pan_north_m = 0.0f;
static bool s_has_eff_cam = false;
static int32_t s_eff_cam_lat_e7 = 0;
static int32_t s_eff_cam_lng_e7 = 0;
static float s_eff_cam_heading_deg = 0.0f;
static bool s_route_is_approach_leadin = false;

static uint32_t s_last_map_store_gen = 0U;
static arahin_map_pose_t s_last_map_pose;
static bool s_has_last_map_pose = false;
static double s_disp_lat_e7 = 0.0;
static double s_disp_lng_e7 = 0.0;
static float s_disp_map_heading_deg = 0.0f;
static bool s_has_disp_pose = false;
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
static bool s_pre_flat_is_3d = true;
static uint8_t s_pre_flat_tilt_deg = 45U;
#endif

static hud_screen_t s_active_screen = HUD_SCREEN_STANDBY;
static uint8_t s_brightness_pct = 50U;
static uint8_t s_rot_idx = 0U;
static uint8_t s_nav_mode = ARAHIN_NAV_MODE_ROUTE;
static uint16_t s_compass_dest_bearing = 0U;
static uint16_t s_compass_dest_dist_m = 0U;
static char s_compass_dest_name[48];

static lv_area_t s_prev_route_bbox;
static lv_area_t s_prev_ghost_bbox;
static lv_area_t s_prev_compass_ray_bbox;
static bool s_has_prev_route_bbox = false;
static bool s_has_prev_ghost_bbox = false;
static bool s_has_prev_compass_ray_bbox = false;

static bool s_last_tbt_active = false;
static uint8_t s_last_tbt_opcode = 0xFFU;
static uint16_t s_last_tbt_dist_m = 0xFFFFU;
static bool s_last_turn_now = false;
static char s_last_road_name[ARAHIN_MAX_ROAD_NAME_LEN];

static int64_t s_perf_window_us = 0;
static uint32_t s_perf_ble_frames = 0U;
static uint32_t s_perf_draw_frames = 0U;
static uint64_t s_perf_draw_us_acc = 0U;

#ifdef CONFIG_ARAHIN_DEV_METRICS
static portMUX_TYPE s_dev_perf_mux = portMUX_INITIALIZER_UNLOCKED;
static uint32_t s_dev_ble_frames = 0U;
static uint32_t s_dev_draw_frames = 0U;
static uint64_t s_dev_draw_us_acc = 0U;
#endif

static lv_point_precise_t s_route_pts[HUD_LOCAL_ROUTE_MAX_PTS];
static uint8_t s_route_pt_seg_elev[HUD_LOCAL_ROUTE_MAX_PTS];
static bool s_route_has_elev[4] = { false, false, false, false };

#define HUD_ROUTE_SEG_MAX 240U

typedef struct {
    int16_t x0, y0, x1, y1;
    int16_t min_y, max_y;
    uint8_t width;
    uint8_t elev;
    lv_opa_t opa;
} hud_route_seg_t;

static hud_route_seg_t s_route_segs[HUD_ROUTE_SEG_MAX];
static uint16_t s_route_seg_count = 0U;
static bool s_dest_marker_valid = false;
static int16_t s_dest_marker_x = 0;
static int16_t s_dest_marker_y = 0;
#define HUD_MAX_WP_MARKERS 8U
static uint8_t s_wp_marker_count = 0U;
static int16_t s_wp_marker_x[HUD_MAX_WP_MARKERS];
static int16_t s_wp_marker_y[HUD_MAX_WP_MARKERS];

static inline void clear_route_segs_locked(void)
{
    s_route_seg_count = 0U;
    s_route_has_elev[0] = false;
    s_route_has_elev[1] = false;
    s_route_has_elev[2] = false;
    s_route_has_elev[3] = false;
}
static lv_point_precise_t s_branch_pts[ARAHIN_MAX_INTERSECTIONS][2];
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
static lv_obj_t *s_map_clip = NULL;
static lv_obj_t *s_flat_map_overlay = NULL;
static lv_obj_t *s_ghost_overlay = NULL;
static lv_obj_t *s_route_overlay = NULL;
static lv_obj_t *s_compass_overlay = NULL;
static lv_obj_t *s_ticks_overlay = NULL;
static lv_obj_t *s_lbl_n = NULL;
static lv_obj_t *s_lbl_e = NULL;
static lv_obj_t *s_lbl_s = NULL;
static lv_obj_t *s_lbl_w = NULL;
static lv_obj_t *s_chevron_obj = NULL;
#if BOARD_HAS_TOUCH
static lv_obj_t *s_zoom_slider_overlay = NULL;
#endif

/* Top-center Status / Look-Ahead / Toast Pill */
static lv_obj_t *s_status_pill = NULL;
static lv_obj_t *s_status_dot = NULL;
static lv_obj_t *s_status_label = NULL;
static lv_obj_t *s_nav_rec_box = NULL;
static lv_obj_t *s_nav_rec_dot = NULL;

/* Unified Edge Ring (on lv_layer_top()) */
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
static lv_obj_t *s_edge_arc = NULL;
#else
static lv_obj_t *s_edge_border = NULL;
static lv_obj_t *s_edge_bar = NULL;
#endif

/* Unified Full-Width Bottom TBT Dock */
static lv_obj_t *s_tbt_dock = NULL;
static lv_obj_t *s_road_label = NULL;
static lv_obj_t *s_maneuver_row = NULL;
static lv_obj_t *s_maneuver_glyph_box = NULL;
static uint8_t s_maneuver_opcode = ARAHIN_MANEUVER_STRAIGHT;
static lv_color_t s_maneuver_color;
static lv_obj_t *s_dist_label = NULL;
static lv_obj_t *s_lane_pill = NULL;
static lv_obj_t *s_lane_slots[HUD_MAX_LANE_ARROWS];
static lv_obj_t *s_lane_lines[HUD_MAX_LANE_ARROWS];
static lv_obj_t *s_level_cue_pill = NULL;
static lv_obj_t *s_level_cue_label = NULL;
static uint8_t s_level_cue = 0U;

/* Static-lifetime timers (created once in init, paused/reset without alloc) */
static lv_timer_t *s_toast_timer = NULL;
static lv_timer_t *s_look_ahead_timer = NULL;
static lv_timer_t *s_la_anim_timer = NULL;
static lv_timer_t *s_compass_smooth_timer = NULL;
#if !HUD_ANIM_ENABLED
static lv_timer_t *s_edge_flash_timer = NULL;
#endif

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
    return "NO ROUTE";
}

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static void update_tilt_metrics_locked(void)
{
    if (s_is_3d && s_tilt_deg > 0U) {
        float rad = (float)s_tilt_deg * ((float)M_PI / 180.0f);
        s_tilt_sin = sinf(rad);
        s_tilt_cos = cosf(rad);
        s_horizon_y = (int32_t)lroundf(
            (float)HUD_H * fminf(0.30f, fmaxf(0.14f, 0.12f + (0.18f * s_tilt_sin))));
    } else {
        s_tilt_sin = 0.0f;
        s_tilt_cos = 1.0f;
        s_horizon_y = 0;
    }
}

static inline lv_opa_t apply_3d_horizon_fade(lv_opa_t opa, int32_t my, int32_t horizon_y)
{
    if (!s_is_3d || s_tilt_deg == 0U) {
        return opa;
    }
    if (my <= horizon_y) {
        return 0;
    }
    int32_t fade_band = (HUD_H * 12) / 100;
    if (fade_band < 1) {
        fade_band = 1;
    }
    if (my >= (horizon_y + fade_band)) {
        return opa;
    }
    int32_t t = my - horizon_y;
    int32_t faded = ((int32_t)opa * t) / fade_band;
    return (faded < 6) ? 0 : (lv_opa_t)faded;
}

static inline lv_opa_t apply_tail_fade(lv_opa_t opa, int32_t my, int32_t rider_y)
{
    if (!s_is_3d || s_tilt_deg == 0U) {
        return opa;
    }
    int32_t tail_start = rider_y + (HUD_H * 12) / 100;
    int32_t tail_band = (HUD_H * 18) / 100;
    if (tail_band < 1) {
        tail_band = 1;
    }
    if (my <= tail_start) {
        return opa;
    }
    if (my >= (tail_start + tail_band)) {
        return 0;
    }
    int32_t rem = (tail_start + tail_band) - my;
    int32_t faded = ((int32_t)opa * rem * rem) / (tail_band * tail_band);
    return (faded < 6) ? 0 : (lv_opa_t)faded;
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

static float shortest_angle_diff_deg(float target, float current)
{
    float d = fmodf(target - current, 360.0f);
    if (d > 180.0f) {
        d -= 360.0f;
    } else if (d < -180.0f) {
        d += 360.0f;
    }
    return d;
}

static void compute_compass_ray_proj(float rel_deg, float sin_a, float cos_a,
                                     int32_t ptr_r,
                                     float *out_far_x, float *out_far_y,
                                     float *out_u_start, float *out_u_end)
{
    float rel_signed = fmodf(rel_deg + 180.0f, 360.0f) - 180.0f;
    float abs_rel = fabsf(rel_signed);
    float nx = rel_signed / 65.0f;
    if (nx < -1.0f) {
        nx = -1.0f;
    } else if (nx > 1.0f) {
        nx = 1.0f;
    }

    float half_span = (float)HUD_W * 0.37f;
    float curve_drop = (float)HUD_H * 0.04f;
    float hx = (float)HUD_CX + (nx * half_span);
    float hy = (float)s_horizon_y + (curve_drop * nx * nx);

    float bx = (float)HUD_CX + ((float)ptr_r * sin_a);
    float by = (float)HUD_CY - ((float)ptr_r * cos_a);

    float w_bezel = 0.0f;
    if (abs_rel >= 72.0f) {
        w_bezel = 1.0f;
    } else if (abs_rel > 58.0f) {
        float s = (abs_rel - 58.0f) / 14.0f;
        w_bezel = s * s * (3.0f - (2.0f * s));
    }

    *out_far_x = hx + ((bx - hx) * w_bezel);
    *out_far_y = hy + ((by - hy) * w_bezel);

    float sin_tilt = sinf((float)s_tilt_deg * 0.017453292519943295f);
    float d0 = 40.0f / ((sin_tilt > 0.25f) ? sin_tilt : 0.25f);
    float u_start = 6.0f / (6.0f + d0);
    if (u_start > 0.14f) {
        u_start = 0.14f;
    }
    float max_ray_m = (s_compass_dest_dist_m < 380U) ? (float)s_compass_dest_dist_m : 380.0f;
    *out_u_start = u_start;
    *out_u_end = max_ray_m / (max_ray_m + d0);
}

static void expand_bbox_pt(lv_area_t *bbox, int32_t x, int32_t y, int32_t pad)
{
    int32_t x1 = x - pad;
    int32_t y1 = y - pad;
    int32_t x2 = x + pad;
    int32_t y2 = y + pad;
    if (x1 < bbox->x1) { bbox->x1 = x1; }
    if (y1 < bbox->y1) { bbox->y1 = y1; }
    if (x2 > bbox->x2) { bbox->x2 = x2; }
    if (y2 > bbox->y2) { bbox->y2 = y2; }
}

static void compute_compass_ray_bbox(lv_area_t *out)
{
    int32_t rider_y = (HUD_H * (int32_t)s_rider_y_240) / 240;
    float rel_deg = fmodf(((float)s_compass_dest_bearing - s_disp_heading_deg) + 720.0f, 360.0f);
    float rad = rel_deg * 0.017453292519943295f;
    float sin_a = sinf(rad);
    float cos_a = cosf(rad);

    int32_t ptr_r = HUD_BEZEL_RADIUS - HUD_SCALE(4);
    if (ptr_r < 20) {
        ptr_r = 20;
    }
    int32_t px = (int32_t)lroundf((float)HUD_CX + ((float)ptr_r * sin_a));
    int32_t py = (int32_t)lroundf((float)HUD_CY - ((float)ptr_r * cos_a));

    int32_t ptr_pad = HUD_SCALE(12);
    int32_t ray_pad = HUD_SCALE(10);
    if (ptr_pad < 10) { ptr_pad = 10; }
    if (ray_pad < 8) { ray_pad = 8; }

    out->x1 = px - ptr_pad;
    out->y1 = py - ptr_pad;
    out->x2 = px + ptr_pad;
    out->y2 = py + ptr_pad;

    expand_bbox_pt(out, HUD_CX, rider_y, ray_pad);

    if (s_compass_dest_dist_m > 2U && s_is_3d && (s_tilt_deg > 0U) && (s_horizon_y > 0)) {
        float far_x, far_y, u_start, u_end;
        compute_compass_ray_proj(rel_deg, sin_a, cos_a, ptr_r,
                                 &far_x, &far_y, &u_start, &u_end);

        float hy = (float)s_horizon_y;
        float sx0 = (float)HUD_CX + ((far_x - (float)HUD_CX) * u_start);
        float sy0 = (float)rider_y + ((far_y - (float)rider_y) * u_start);
        float sx8 = (float)HUD_CX + ((far_x - (float)HUD_CX) * u_end);
        float sy8 = (float)rider_y + ((far_y - (float)rider_y) * u_end);

        if ((sy0 > hy) || (sy8 > hy)) {
            if (sy0 < hy && fabsf(sy8 - sy0) > 0.01f) {
                float f = (hy - sy0) / (sy8 - sy0);
                sx0 += (sx8 - sx0) * f;
                sy0 = hy;
            } else if (sy8 < hy && fabsf(sy8 - sy0) > 0.01f) {
                float f = (hy - sy0) / (sy8 - sy0);
                sx8 = sx0 + ((sx8 - sx0) * f);
                sy8 = hy;
            }
            expand_bbox_pt(out, (int32_t)lroundf(sx0), (int32_t)lroundf(sy0), ray_pad);
            expand_bbox_pt(out, (int32_t)lroundf(sx8), (int32_t)lroundf(sy8), ray_pad);
        }
    }
}

static void invalidate_compass_ray_locked(void)
{
    if (s_compass_overlay == NULL) {
        return;
    }
    lv_area_t curr;
    compute_compass_ray_bbox(&curr);
    invalidate_overlay_bbox(s_compass_overlay,
                            &s_prev_compass_ray_bbox,
                            &s_has_prev_compass_ray_bbox,
                            &curr, true);
}

/* -------------------------------------------------------------------------- */
/* Custom Draw Callbacks (Bezel, Range Rings, Compass Ticks, Vehicle Chevron) */
/* -------------------------------------------------------------------------- */

static void bg_rings_draw_event_cb(lv_event_t *e)
{
    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    /* 24-entry cos/sin LUT (15-degree step, zero runtime trig in draw path) */
    static const float k_ring_cos[24] = {
         1.0000000f,  0.9659258f,  0.8660254f,  0.7071068f,
         0.5000000f,  0.2588190f,  0.0000000f, -0.2588190f,
        -0.5000000f, -0.7071068f, -0.8660254f, -0.9659258f,
        -1.0000000f, -0.9659258f, -0.8660254f, -0.7071068f,
        -0.5000000f, -0.2588190f,  0.0000000f,  0.2588190f,
         0.5000000f,  0.7071068f,  0.8660254f,  0.9659258f,
    };
    static const float k_ring_sin[24] = {
         0.0000000f,  0.2588190f,  0.5000000f,  0.7071068f,
         0.8660254f,  0.9659258f,  1.0000000f,  0.9659258f,
         0.8660254f,  0.7071068f,  0.5000000f,  0.2588190f,
         0.0000000f, -0.2588190f, -0.5000000f, -0.7071068f,
        -0.8660254f, -0.9659258f, -1.0000000f, -0.9659258f,
        -0.8660254f, -0.7071068f, -0.5000000f, -0.2588190f,
    };

    bool is_3d_view = s_is_3d && (s_tilt_deg > 0U);
    float v_ratio = is_3d_view ? fmaxf(0.38f, s_tilt_cos) : 1.0f;
    float rider_y = (float)((HUD_H * (int32_t)s_rider_y_240) / 240);
    float cx = (float)HUD_CX;

    float fclip_y1 = (float)(layer->_clip_area.y1 - 2);
    float fclip_y2 = (float)(layer->_clip_area.y2 + 2);

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    dsc.color = lv_color_hex(HUD_COLOR_RANGE_RING);
    dsc.width = 1;
    dsc.round_start = 1;
    dsc.round_end = 1;

    float radii[2] = {
        (float)((HUD_MIN_DIM * 33) / 200),
        (float)((HUD_MIN_DIM * 66) / 200),
    };

    for (size_t r = 0U; r < 2U; r++) {
        float rx = radii[r];
        float ry = rx * v_ratio;
        float cy = rider_y - (rx * 0.08f * s_tilt_sin);

        for (size_t i = 0U; i < 24U; i += 2U) {
            float fy0 = cy + (ry * k_ring_sin[i]);
            float fy1 = cy + (ry * k_ring_sin[i + 1U]);
            if ((fy0 < fclip_y1 && fy1 < fclip_y1) || (fy0 > fclip_y2 && fy1 > fclip_y2)) {
                continue;
            }

            float mid_sin = 0.5f * (k_ring_sin[i] + k_ring_sin[i + 1U]);
            float t = 0.5f * (mid_sin + 1.0f);
            int32_t opa_i;
            if (r == 0U) {
                opa_i = is_3d_view ? (int32_t)lroundf(110.0f + (90.0f * t)) : 200;
            } else {
                opa_i = is_3d_view ? (int32_t)lroundf(150.0f * t)
                                   : (int32_t)lroundf(50.0f + (100.0f * t));
            }
            if (opa_i < 15) {
                continue;
            }

            int32_t x0 = (int32_t)lroundf(cx + (rx * k_ring_cos[i]));
            int32_t y0 = (int32_t)lroundf(fy0);
            int32_t x1 = (int32_t)lroundf(cx + (rx * k_ring_cos[i + 1U]));
            int32_t y1 = (int32_t)lroundf(fy1);

            dsc.p1.x = (lv_value_precise_t)x0;
            dsc.p1.y = (lv_value_precise_t)y0;
            dsc.p2.x = (lv_value_precise_t)x1;
            dsc.p2.y = (lv_value_precise_t)y1;
            dsc.opa = (lv_opa_t)opa_i;
            lv_draw_line(layer, &dsc);
        }
    }
}

static uint16_t clamp_scale_100(uint16_t raw)
{
    if (raw == 0U) {
        return 200U;
    }
    if (raw < HUD_SCALE_MIN_100) {
        return HUD_SCALE_MIN_100;
    }
    if (raw > HUD_SCALE_MAX_100) {
        return HUD_SCALE_MAX_100;
    }
    return raw;
}

static uint16_t get_disp_scale_100_clamped(void)
{
    long v = lroundf(s_disp_scale_100);
    if (v < (long)HUD_SCALE_MIN_100) {
        return HUD_SCALE_MIN_100;
    }
    if (v > (long)HUD_SCALE_MAX_100) {
        return HUD_SCALE_MAX_100;
    }
    return (uint16_t)v;
}

static void apply_pan_offset_locked(int32_t base_lat_e7, int32_t base_lng_e7,
                                    int32_t *out_lat_e7, int32_t *out_lng_e7)
{
    float cos_lat = cosf((float)base_lat_e7 * 1e-7f * ((float)M_PI / 180.0f));
    if (cos_lat < 0.01f) {
        cos_lat = 0.01f;
    }
    int32_t d_lat_e7 = (int32_t)lroundf(s_pan_north_m / 0.011132f);
    int32_t d_lng_e7 = (int32_t)lroundf(s_pan_east_m / (0.011132f * cos_lat));
    *out_lat_e7 = base_lat_e7 + d_lat_e7;
    *out_lng_e7 = base_lng_e7 + d_lng_e7;
}

static void get_flat_map_tier_colors(lv_color_t *t0, lv_color_t *t1, lv_color_t *t2)
{
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    *t0 = lv_color_hex(HUD_COLOR_WHITE);
    *t1 = lv_color_hex(HUD_COLOR_WHITE);
    *t2 = lv_color_hex(HUD_COLOR_WHITE);
#else
    *t0 = lv_color_hex(0x485668U);
    *t1 = lv_color_hex(0x323C4AU);
    *t2 = lv_color_hex(0x20262EU);
#endif
}

static void flat_map_draw_event_cb(lv_event_t *e)
{
    if (!hud_flat_map_is_enabled() || s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    int32_t rider_y_px = (HUD_H * (int32_t)s_rider_y_240) / 240;
    uint16_t disp_scale_100 = get_disp_scale_100_clamped();
    int32_t base_route_w = get_scaled_road_width();
    uint16_t base_scale = (s_has_last_map_pose && s_last_map_pose.scale_px_per_100m >= 60U) ? s_last_map_pose.scale_px_per_100m : disp_scale_100;
    int32_t eff_route_w = (base_scale > 0U) ? (int32_t)((base_route_w * (int32_t)disp_scale_100 + (int32_t)(base_scale / 2U)) / (int32_t)base_scale) : base_route_w;
    lv_color_t t0;
    lv_color_t t1;
    lv_color_t t2;
    get_flat_map_tier_colors(&t0, &t1, &t2);

    bool map_3d = s_is_3d && (s_tilt_deg > 0U);
    if (s_has_eff_cam) {
        uint16_t eff_heading = (uint16_t)(((int32_t)lroundf(s_eff_cam_heading_deg) % 360 + 360) % 360);
        hud_flat_map_prepare_at(HUD_W, HUD_H, rider_y_px,
                                s_eff_cam_lat_e7, s_eff_cam_lng_e7, eff_heading,
                                disp_scale_100, map_3d, s_tilt_deg, s_horizon_y, eff_route_w);
    } else if (s_has_last_map_pose) {
        int32_t cam_lat_e7 = s_has_disp_pose ? (int32_t)llround(s_disp_lat_e7) : s_last_map_pose.lat_e7;
        int32_t cam_lng_e7 = s_has_disp_pose ? (int32_t)llround(s_disp_lng_e7) : s_last_map_pose.lng_e7;
        uint16_t cam_hdg = s_has_disp_pose
            ? (uint16_t)(((int32_t)lroundf(s_disp_map_heading_deg) % 360 + 360) % 360)
            : s_last_map_pose.heading_deg;
        if (s_look_ahead_active && !route_store_has_nav_route()) {
            apply_pan_offset_locked(cam_lat_e7, cam_lng_e7, &cam_lat_e7, &cam_lng_e7);
        }
        hud_flat_map_prepare_at(HUD_W, HUD_H, rider_y_px,
                                cam_lat_e7, cam_lng_e7, cam_hdg,
                                disp_scale_100, map_3d, s_tilt_deg, s_horizon_y, eff_route_w);
    } else {
        hud_flat_map_prepare_at(HUD_W, HUD_H, rider_y_px,
                                0, 0, 0U, disp_scale_100, false, 0U, 0, eff_route_w);
    }

    hud_flat_map_draw_land(layer);
    hud_flat_map_draw_elev(layer, ROAD_ELEV_TUNNEL, t0, t1, t2);
    hud_flat_map_draw_elev(layer, ROAD_ELEV_GROUND, t0, t1, t2);
}

#if BOARD_HAS_TOUCH
static void get_zoom_slider_bbox(lv_area_t *out_bbox)
{
    int32_t dot_r = HUD_SCALE(6);
    if (dot_r < 4) {
        dot_r = 4;
    }

#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    int32_t arc_r = HUD_BEZEL_RADIUS - HUD_SCALE(10);
    int32_t arc_w = HUD_SCALE(6);
    if (arc_w < 4) {
        arc_w = 4;
    }
    if (arc_r <= arc_w) {
        arc_r = arc_w + 1;
    }
    int32_t sx1 = HUD_CX + (int32_t)(((arc_r - arc_w) * 66) / 100) - dot_r - 2;
    int32_t sx2 = HUD_CX + arc_r + dot_r + 2;
    int32_t y_span = (int32_t)((arc_r * 75) / 100) + dot_r + arc_w + 2;
    int32_t sy1 = HUD_CY - y_span;
    int32_t sy2 = HUD_CY + y_span;
#else
    int32_t x = HUD_W - HUD_SCALE(12);
    int32_t y_top = (HUD_H * 18) / 100;
    int32_t y_bot = (HUD_H * 82) / 100;
    int32_t track_w = HUD_SCALE(5);
    if (track_w < 3) {
        track_w = 3;
    }
    int32_t half_w = track_w / 2;
    int32_t x_pad = (dot_r > (track_w - half_w)) ? dot_r : (track_w - half_w);
    int32_t sx1 = x - x_pad - 2;
    int32_t sx2 = x + x_pad + 2;
    int32_t sy1 = y_top - dot_r - 2;
    int32_t sy2 = y_bot + dot_r + 2;
#endif

    if (sx1 < 0) { sx1 = 0; }
    if (sy1 < 0) { sy1 = 0; }
    if (sx2 >= HUD_W) { sx2 = HUD_W - 1; }
    if (sy2 >= HUD_H) { sy2 = HUD_H - 1; }

    out_bbox->x1 = sx1;
    out_bbox->y1 = sy1;
    out_bbox->x2 = sx2;
    out_bbox->y2 = sy2;
}

static void invalidate_zoom_slider_locked(void)
{
    if (s_zoom_slider_overlay == NULL) {
        return;
    }
    lv_area_t bbox;
    get_zoom_slider_bbox(&bbox);
    if (bbox.x1 <= bbox.x2 && bbox.y1 <= bbox.y2) {
        lv_obj_invalidate_area(s_zoom_slider_overlay, &bbox);
    }
}

static void zoom_slider_draw_event_cb(lv_event_t *e)
{
    if (!s_look_ahead_active) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    lv_area_t bbox;
    get_zoom_slider_bbox(&bbox);
    if (layer->_clip_area.x2 < bbox.x1 || layer->_clip_area.x1 > bbox.x2 ||
        layer->_clip_area.y2 < bbox.y1 || layer->_clip_area.y1 > bbox.y2) {
        return;
    }

    float t = (s_disp_scale_100 - (float)HUD_SCALE_MIN_100) /
              (float)(HUD_SCALE_MAX_100 - HUD_SCALE_MIN_100);
    if (t < 0.0f) {
        t = 0.0f;
    } else if (t > 1.0f) {
        t = 1.0f;
    }

#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    int32_t arc_r = HUD_BEZEL_RADIUS - HUD_SCALE(10);
    int32_t arc_w = HUD_SCALE(6);
    if (arc_w < 4) {
        arc_w = 4;
    }
    if (arc_r <= arc_w) {
        arc_r = arc_w + 1;
    }

    lv_draw_arc_dsc_t arc_dsc;
    lv_draw_arc_dsc_init(&arc_dsc);
    arc_dsc.center.x = HUD_CX;
    arc_dsc.center.y = HUD_CY;
    arc_dsc.radius = (uint16_t)arc_r;
    arc_dsc.width = arc_w;
    arc_dsc.rounded = 1;
    arc_dsc.opa = LV_OPA_COVER;

    arc_dsc.color = lv_color_hex(0x334155U);
    arc_dsc.start_angle = (lv_value_precise_t)312;
    arc_dsc.end_angle = (lv_value_precise_t)48;
    lv_draw_arc(layer, &arc_dsc);

    float thumb_deg = 48.0f - (t * 96.0f);
    float active_start = (thumb_deg < 0.0f) ? (thumb_deg + 360.0f) : thumb_deg;
    if (fabsf(48.0f - thumb_deg) >= 0.5f) {
        arc_dsc.color = lv_color_hex(HUD_COLOR_AMBER);
        arc_dsc.start_angle = (lv_value_precise_t)active_start;
        arc_dsc.end_angle = (lv_value_precise_t)48;
        lv_draw_arc(layer, &arc_dsc);
    }

    float thumb_rad = thumb_deg * ((float)M_PI / 180.0f);
    float r_mid = (float)arc_r - ((float)arc_w * 0.5f);
    int32_t tx = HUD_CX + (int32_t)lroundf(r_mid * cosf(thumb_rad));
    int32_t ty = HUD_CY + (int32_t)lroundf(r_mid * sinf(thumb_rad));
#else
    int32_t x = HUD_W - HUD_SCALE(12);
    int32_t y_top = (HUD_H * 18) / 100;
    int32_t y_bot = (HUD_H * 82) / 100;
    int32_t track_w = HUD_SCALE(5);
    if (track_w < 3) {
        track_w = 3;
    }
    int32_t half_w = track_w / 2;
    int32_t ty = y_bot - (int32_t)lroundf(t * (float)(y_bot - y_top));

    lv_draw_rect_dsc_t bar_dsc;
    lv_draw_rect_dsc_init(&bar_dsc);
    bar_dsc.radius = LV_RADIUS_CIRCLE;
    bar_dsc.bg_opa = LV_OPA_COVER;

    bar_dsc.bg_color = lv_color_hex(0x334155U);
    lv_area_t track_area = { x - half_w, y_top, x + (track_w - half_w), y_bot };
    lv_draw_rect(layer, &bar_dsc, &track_area);

    if (ty < y_bot) {
        bar_dsc.bg_color = lv_color_hex(HUD_COLOR_AMBER);
        lv_area_t fill_area = { x - half_w, ty, x + (track_w - half_w), y_bot };
        lv_draw_rect(layer, &bar_dsc, &fill_area);
    }
    int32_t tx = x;
#endif

    int32_t dot_r = HUD_SCALE(6);
    if (dot_r < 4) {
        dot_r = 4;
    }
    int32_t inner_r = dot_r / 2;
    if (inner_r < 2) {
        inner_r = 2;
    }

    lv_draw_rect_dsc_t dot_dsc;
    lv_draw_rect_dsc_init(&dot_dsc);
    dot_dsc.radius = LV_RADIUS_CIRCLE;
    dot_dsc.bg_opa = LV_OPA_COVER;

    dot_dsc.bg_color = lv_color_hex(HUD_COLOR_AMBER);
    lv_area_t outer_area = { tx - dot_r, ty - dot_r, tx + dot_r, ty + dot_r };
    lv_draw_rect(layer, &dot_dsc, &outer_area);

    dot_dsc.bg_color = lv_color_hex(HUD_COLOR_WHITE);
    lv_area_t inner_area = { tx - inner_r, ty - inner_r, tx + inner_r, ty + inner_r };
    lv_draw_rect(layer, &dot_dsc, &inner_area);
}
#endif /* BOARD_HAS_TOUCH */

static void ghost_draw_event_cb(lv_event_t *e)
{
    if (hud_flat_map_is_enabled() && hud_flat_map_has_cached_tiles_here()) {
        return;
    }
    if (!s_show_ghost_roads || s_ghost_count == 0U) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    int32_t road_w = get_scaled_road_width();
    if (hud_flat_map_is_enabled()) {
        road_w = (road_w * 85 + 50) / 100;
        if (road_w < 3) {
            road_w = 3;
        }
    }
    int32_t ghost_w = (road_w * 65 + 50) / 100;
    if (ghost_w < 3) {
        ghost_w = 3;
    }

    /* Solid map-style ghost crossroad strokes with 3-step tip fade (no hollow outline) */
    const int32_t k_steps = 3;
    int32_t horizon_y = s_horizon_y;
    int32_t rider_y = (HUD_H * (int32_t)s_rider_y_240) / 240;

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    dsc.color = lv_color_hex(HUD_COLOR_WHITE);
#else
    dsc.color = lv_color_hex(0x2C3542U);
#endif
    dsc.width = ghost_w;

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

        /* Lock ghost branch visibility to its junction anchor on the main route so it never floats orphaned */
        lv_opa_t anchor_opa = apply_3d_horizon_fade(LV_OPA_COVER, y0, horizon_y);
        anchor_opa = apply_tail_fade(anchor_opa, y0, rider_y);
        if (anchor_opa < 10) {
            continue;
        }

        for (int32_t s = 0; s < k_steps; s++) {
            int32_t sx0 = x0 + ((x1 - x0) * s) / k_steps;
            int32_t sy0 = y0 + ((y1 - y0) * s) / k_steps;
            int32_t sx1 = x0 + ((x1 - x0) * (s + 1)) / k_steps;
            int32_t sy1 = y0 + ((y1 - y0) * (s + 1)) / k_steps;
            int32_t mid_y = (sy0 + sy1) / 2;

            lv_opa_t opa = (lv_opa_t)((210 * (k_steps - s)) / k_steps);
            opa = (lv_opa_t)(((int32_t)opa * (int32_t)anchor_opa) / 255);
            opa = apply_3d_horizon_fade(opa, mid_y, horizon_y);
            opa = apply_tail_fade(opa, mid_y, rider_y);
            if (opa < 10) {
                continue;
            }
            dsc.p1.x = (lv_value_precise_t)sx0;
            dsc.p1.y = (lv_value_precise_t)sy0;
            dsc.p2.x = (lv_value_precise_t)sx1;
            dsc.p2.y = (lv_value_precise_t)sy1;
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
            dsc.opa = LV_OPA_COVER;
#else
            dsc.opa = opa;
#endif
            dsc.round_start = (s == 0) ? 1 : 0;
            dsc.round_end = 0;
            lv_draw_line(layer, &dsc);
        }
    }
}

typedef struct {
    int32_t road_w;
    int32_t rider_y;
    int32_t horizon_y;
    int32_t span_y;
    int32_t inner_r_sq;
    int32_t outer_r_sq;
    int32_t fade_span_sq;
} route_cache_ctx_t;

static inline void append_route_seg(const route_cache_ctx_t *ctx,
                                    int32_t x0,
                                    int32_t y0,
                                    int32_t x1,
                                    int32_t y1,
                                    bool is_tail,
                                    uint8_t elev)
{
    if (s_route_seg_count >= HUD_ROUTE_SEG_MAX) {
        return;
    }

    int32_t my = (y0 + y1) / 2;
    /* Keep active route fully opaque; hardware bezel + sky mask clip edges cleanly so long straights never pop out */
    lv_opa_t opa = LV_OPA_COVER;

    if (is_tail) {
        int32_t tail_y = (y0 < y1) ? y0 : y1;
        /* Only fade behind the rider based on the near end if the segment starts past tail_start */
        int32_t fade_y = (tail_y > ctx->rider_y + ((HUD_H * 12) / 100)) ? my : tail_y;
        opa = apply_tail_fade(opa, fade_y, ctx->rider_y);
        if (opa < 10) {
            return;
        }
    }

    int32_t seg_w = ctx->road_w;
    if (s_is_3d && s_tilt_deg > 0U && ctx->span_y > 0) {
        int32_t t_y = my - ctx->horizon_y;
        if (t_y < 0) {
            t_y = 0;
        } else if (t_y > ctx->span_y) {
            t_y = ctx->span_y;
        }
        int32_t pct = 45 + ((55 * t_y) / ctx->span_y);
        seg_w = (ctx->road_w * pct) / 100;
        if (seg_w < 2) {
            seg_w = 2;
        }
    }

    hud_route_seg_t *seg = &s_route_segs[s_route_seg_count++];
    seg->x0 = (int16_t)x0;
    seg->y0 = (int16_t)y0;
    seg->x1 = (int16_t)x1;
    seg->y1 = (int16_t)y1;
    int32_t pad = seg_w + 2;
    int32_t y_lo = (y0 < y1) ? y0 : y1;
    int32_t y_hi = (y0 > y1) ? y0 : y1;
    seg->min_y = (int16_t)(y_lo - pad);
    seg->max_y = (int16_t)(y_hi + pad);
    seg->width = (uint8_t)seg_w;
    seg->elev = elev;
    seg->opa = opa;
    if (elev < 4U) {
        s_route_has_elev[elev] = true;
    }
}

/** Pre-compute drawable route segments with 3D taper and fade once per route/view update. */
static void rebuild_route_draw_cache_locked(void)
{
    clear_route_segs_locked();
    if (s_route_count < 2U) {
        return;
    }

    int32_t road_w = get_scaled_road_width();
    if (hud_flat_map_is_enabled()) {
        road_w = (road_w * 85 + 50) / 100;
        if (road_w < 3) {
            road_w = 3;
        }
    }
    int32_t rider_y = (HUD_H * (int32_t)s_rider_y_240) / 240;
    int32_t horizon_y = s_horizon_y;
    int32_t span_y = rider_y - horizon_y;
    bool use_3d = s_is_3d && (s_tilt_deg > 0U) && (horizon_y > 0);
    int32_t outer_r = (HUD_MIN_DIM * 50) / 100;
    if (outer_r < 20) {
        outer_r = 20;
    }
    int32_t inner_r = use_3d ? ((outer_r * 86) / 100) : ((outer_r * 74) / 100);
    int32_t inner_r_sq = inner_r * inner_r;
    int32_t outer_r_sq = outer_r * outer_r;
    int32_t fade_span_sq = outer_r_sq - inner_r_sq;
    if (fade_span_sq < 1) {
        fade_span_sq = 1;
    }

    route_cache_ctx_t ctx = {
        .road_w = road_w,
        .rider_y = rider_y,
        .horizon_y = horizon_y,
        .span_y = span_y,
        .inner_r_sq = inner_r_sq,
        .outer_r_sq = outer_r_sq,
        .fade_span_sq = fade_span_sq,
    };

    int32_t tail_start = rider_y + (HUD_H * 12) / 100;
    uint8_t n = (s_route_count > HUD_LOCAL_ROUTE_MAX_PTS) ? HUD_LOCAL_ROUTE_MAX_PTS : s_route_count;

    for (uint8_t i = 0U; i < (uint8_t)(n - 1U); i++) {
        int32_t x0 = (int32_t)s_route_pts[i].x;
        int32_t y0 = (int32_t)s_route_pts[i].y;
        int32_t x1 = (int32_t)s_route_pts[i + 1U].x;
        int32_t y1 = (int32_t)s_route_pts[i + 1U].y;
        uint8_t elev = (i < (uint8_t)(s_route_count - 1U)) ? s_route_pt_seg_elev[i] : ROAD_ELEV_GROUND;
        if (elev >= 4U) {
            elev = ROAD_ELEV_GROUND;
        }

        if (use_3d) {
            /* Strictly clip route segments at the 3D skyline so long/overpass segments never cross into the compass */
            if (y0 <= horizon_y && y1 <= horizon_y) {
                continue;
            }
            if (y0 < horizon_y || y1 < horizon_y) {
                int32_t dy_clip = y1 - y0;
                if (dy_clip == 0) {
                    continue;
                }
                int32_t hx = x0 + (int32_t)(((int64_t)(x1 - x0) * (int64_t)(horizon_y - y0)) / (int64_t)dy_clip);
                if (y0 < horizon_y) {
                    x0 = hx;
                    y0 = horizon_y;
                } else {
                    x1 = hx;
                    y1 = horizon_y;
                }
            }
        }

        bool in_tail = use_3d && (y0 > tail_start || y1 > tail_start);
        int32_t seg_dx = (x1 > x0) ? (x1 - x0) : (x0 - x1);
        int32_t seg_dy = (y1 > y0) ? (y1 - y0) : (y0 - y1);
        int32_t seg_span = (seg_dx > seg_dy) ? seg_dx : seg_dy;
        int32_t k_sub_steps = 1;
        if (in_tail && seg_dy > 14) {
            k_sub_steps = 4;
        } else if (seg_span > 48 && s_route_seg_count < (HUD_ROUTE_SEG_MAX - 16U)) {
            k_sub_steps = (seg_span + 39) / 40;
            if (k_sub_steps > 4) {
                k_sub_steps = 4;
            }
        }
        if (k_sub_steps > 1) {
            for (int32_t s = 0; s < k_sub_steps; s++) {
                int32_t sx0 = x0 + ((x1 - x0) * s) / k_sub_steps;
                int32_t sy0 = y0 + ((y1 - y0) * s) / k_sub_steps;
                int32_t sx1 = x0 + ((x1 - x0) * (s + 1)) / k_sub_steps;
                int32_t sy1 = y0 + ((y1 - y0) * (s + 1)) / k_sub_steps;
                bool sub_tail = use_3d && (sy0 > tail_start || sy1 > tail_start);
                append_route_seg(&ctx, sx0, sy0, sx1, sy1, sub_tail, elev);
            }
        } else {
            append_route_seg(&ctx, x0, y0, x1, y1, in_tail, elev);
        }
    }
}

static void draw_route_elev_pass(lv_layer_t *layer, uint8_t elev, lv_color_t route_color,
                                 int32_t clip_y1, int32_t clip_y2)
{
    if (elev >= 4U || !s_route_has_elev[elev]) {
        return;
    }

    lv_draw_line_dsc_t line_dsc;
    lv_draw_line_dsc_init(&line_dsc);

    if (elev == ROAD_ELEV_BRIDGE || elev == ROAD_ELEV_UPPER) {
        int32_t casing_pad = 2;
        line_dsc.color = lv_color_hex(HUD_COLOR_BLACK);
        line_dsc.round_start = 0;
        line_dsc.round_end = 0;
        for (uint16_t i = 0U; i < s_route_seg_count; i++) {
            const hud_route_seg_t *seg = &s_route_segs[i];
            if (seg->elev != elev) {
                continue;
            }
            if (((int32_t)seg->max_y + casing_pad) < clip_y1 ||
                ((int32_t)seg->min_y - casing_pad) > clip_y2) {
                continue;
            }
            line_dsc.p1.x = (lv_value_precise_t)seg->x0;
            line_dsc.p1.y = (lv_value_precise_t)seg->y0;
            line_dsc.p2.x = (lv_value_precise_t)seg->x1;
            line_dsc.p2.y = (lv_value_precise_t)seg->y1;
            line_dsc.width = (int32_t)seg->width + casing_pad;
            line_dsc.opa = seg->opa;
            lv_draw_line(layer, &line_dsc);
        }
    }

    line_dsc.color = route_color;
    line_dsc.round_end = 1;
    for (uint16_t i = 0U; i < s_route_seg_count; i++) {
        const hud_route_seg_t *seg = &s_route_segs[i];
        if (seg->elev != elev) {
            continue;
        }
        if ((int32_t)seg->max_y < clip_y1 || (int32_t)seg->min_y > clip_y2) {
            continue;
        }
        line_dsc.round_start = (i == 0U || s_route_segs[i - 1U].elev != elev) ? 1 : 0;
        line_dsc.p1.x = (lv_value_precise_t)seg->x0;
        line_dsc.p1.y = (lv_value_precise_t)seg->y0;
        line_dsc.p2.x = (lv_value_precise_t)seg->x1;
        line_dsc.p2.y = (lv_value_precise_t)seg->y1;
        line_dsc.width = seg->width;
        line_dsc.opa = (elev == ROAD_ELEV_TUNNEL)
            ? (lv_opa_t)(((uint32_t)seg->opa * 140U) / 255U)
            : seg->opa;
        lv_draw_line(layer, &line_dsc);
    }
}

static void draw_route_xray_below_pass(lv_layer_t *layer, uint8_t max_elev, lv_color_t route_color,
                                       int32_t clip_y1, int32_t clip_y2, uint32_t opa_mult)
{
    bool any_below = false;
    for (uint8_t e = 0U; e < max_elev && e < 4U; e++) {
        if (s_route_has_elev[e]) {
            any_below = true;
            break;
        }
    }
    if (!any_below) {
        return;
    }

    lv_draw_line_dsc_t line_dsc;
    lv_draw_line_dsc_init(&line_dsc);
    line_dsc.color = route_color;
    line_dsc.round_end = 1;
    uint8_t prev_elev = 0xFFU;
    for (uint16_t i = 0U; i < s_route_seg_count; i++) {
        const hud_route_seg_t *seg = &s_route_segs[i];
        if (seg->elev >= max_elev) {
            prev_elev = 0xFFU;
            continue;
        }
        if ((int32_t)seg->max_y < clip_y1 || (int32_t)seg->min_y > clip_y2) {
            prev_elev = seg->elev;
            continue;
        }
        line_dsc.p1.x = (lv_value_precise_t)seg->x0;
        line_dsc.p1.y = (lv_value_precise_t)seg->y0;
        line_dsc.p2.x = (lv_value_precise_t)seg->x1;
        line_dsc.p2.y = (lv_value_precise_t)seg->y1;
        line_dsc.width = seg->width;
        line_dsc.opa = (lv_opa_t)(((uint32_t)seg->opa * opa_mult) / 255U);
        line_dsc.round_start = (prev_elev != seg->elev) ? 1 : 0;
        prev_elev = seg->elev;
        lv_draw_line(layer, &line_dsc);
    }
}

static void route_draw_event_cb(lv_event_t *e)
{
    bool draw_map_bridges = hud_flat_map_is_enabled() &&
                            (s_nav_mode != ARAHIN_NAV_MODE_COMPASS) &&
                            (hud_flat_map_has_elev(ROAD_ELEV_BRIDGE) ||
                             hud_flat_map_has_elev(ROAD_ELEV_UPPER));
    bool need_skyline_mask = false;
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    need_skyline_mask = s_is_3d && (s_tilt_deg > 0U) && (s_horizon_y > 0);
#endif
    if (s_route_seg_count == 0U && !draw_map_bridges && !need_skyline_mask) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    int32_t clip_y1 = layer->_clip_area.y1;
    int32_t clip_y2 = layer->_clip_area.y2;

    int64_t draw_t0 = esp_timer_get_time();
    if (s_route_seg_count > 0U || draw_map_bridges) {
        const hud_theme_palette_t *t = &s_themes[s_theme_idx];
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
        lv_color_t route_color = lv_color_hex(t->route_hex);
#else
        lv_color_t route_color = s_route_is_approach_leadin
            ? lv_color_hex(HUD_COLOR_AMBER)
            : lv_color_hex(t->route_hex);
#endif
        lv_color_t t0;
        lv_color_t t1;
        lv_color_t t2;
        if (draw_map_bridges) {
            get_flat_map_tier_colors(&t0, &t1, &t2);
        }

        bool has_bridge_band = draw_map_bridges && hud_flat_map_has_elev_in_band(ROAD_ELEV_BRIDGE, clip_y1, clip_y2);
        bool has_upper_band = draw_map_bridges && hud_flat_map_has_elev_in_band(ROAD_ELEV_UPPER, clip_y1, clip_y2);
        draw_route_elev_pass(layer, ROAD_ELEV_TUNNEL, route_color, clip_y1, clip_y2);
        draw_route_elev_pass(layer, ROAD_ELEV_GROUND, route_color, clip_y1, clip_y2);
        if (has_bridge_band) {
            hud_flat_map_draw_elev(layer, ROAD_ELEV_BRIDGE, t0, t1, t2);
            if (!has_upper_band) {
                draw_route_xray_below_pass(layer, ROAD_ELEV_BRIDGE, route_color, clip_y1, clip_y2, 115U);
            }
        }
        draw_route_elev_pass(layer, ROAD_ELEV_BRIDGE, route_color, clip_y1, clip_y2);
        if (has_upper_band) {
            hud_flat_map_draw_elev(layer, ROAD_ELEV_UPPER, t0, t1, t2);
            draw_route_xray_below_pass(layer, ROAD_ELEV_UPPER, route_color, clip_y1, clip_y2, 115U);
        }
        draw_route_elev_pass(layer, ROAD_ELEV_UPPER, route_color, clip_y1, clip_y2);

        if (s_wp_marker_count > 0U && s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
            int32_t wp_r = HUD_SCALE(6);
            if (wp_r < 4) wp_r = 4;
            lv_draw_rect_dsc_t wp_dsc;
            lv_draw_rect_dsc_init(&wp_dsc);
            wp_dsc.radius = LV_RADIUS_CIRCLE;
            wp_dsc.bg_color = lv_color_hex(HUD_COLOR_BG);
            wp_dsc.bg_opa = LV_OPA_COVER;
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
            wp_dsc.border_color = route_color;
#else
            wp_dsc.border_color = lv_color_lighten(route_color, 72);
#endif
            wp_dsc.border_width = HUD_SCALE(2) > 1 ? HUD_SCALE(2) : 2;
            wp_dsc.border_opa = LV_OPA_COVER;
            for (uint8_t wi = 0U; wi < s_wp_marker_count; wi++) {
                int32_t wx = (int32_t)s_wp_marker_x[wi];
                int32_t wy = (int32_t)s_wp_marker_y[wi];
                if ((wy + wp_r) >= clip_y1 && (wy - wp_r) <= clip_y2 &&
                    (!need_skyline_mask || wy >= (s_horizon_y + 2))) {
                    lv_area_t wp_area = { wx - wp_r, wy - wp_r, wx + wp_r, wy + wp_r };
                    lv_draw_rect(layer, &wp_dsc, &wp_area);
                }
            }
        }

        if (s_dest_marker_valid && s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
            int32_t outer_r = HUD_SCALE(8);
            int32_t inner_r = HUD_SCALE(3);
            if (outer_r < 5) outer_r = 5;
            if (inner_r < 2) inner_r = 2;
            int32_t mx = (int32_t)s_dest_marker_x;
            int32_t my = (int32_t)s_dest_marker_y;
            if ((my + outer_r) >= clip_y1 && (my - outer_r) <= clip_y2 &&
                (!need_skyline_mask || my >= (s_horizon_y + 2))) {
                lv_draw_rect_dsc_t ring_dsc;
                lv_draw_rect_dsc_init(&ring_dsc);
                ring_dsc.radius = LV_RADIUS_CIRCLE;
                ring_dsc.bg_color = lv_color_hex(HUD_COLOR_BG);
                ring_dsc.bg_opa = LV_OPA_COVER;
                ring_dsc.border_color = route_color;
                ring_dsc.border_width = HUD_SCALE(3) > 2 ? HUD_SCALE(3) : 2;
                ring_dsc.border_opa = LV_OPA_COVER;
                lv_area_t outer_area = { mx - outer_r, my - outer_r, mx + outer_r, my + outer_r };
                lv_draw_rect(layer, &ring_dsc, &outer_area);

                lv_draw_rect_dsc_t dot_dsc;
                lv_draw_rect_dsc_init(&dot_dsc);
                dot_dsc.radius = LV_RADIUS_CIRCLE;
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
                dot_dsc.bg_color = route_color;
#else
                dot_dsc.bg_color = lv_color_lighten(route_color, 96);
#endif
                dot_dsc.bg_opa = LV_OPA_COVER;
                lv_area_t inner_area = { mx - inner_r, my - inner_r, mx + inner_r, my + inner_r };
                lv_draw_rect(layer, &dot_dsc, &inner_area);
            }
        }
    }
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
    if (need_skyline_mask) {
        /* Hard black sky mask above horizon_y prevents thick road/route caps from peeking into the compass */
        if (clip_y1 < s_horizon_y) {
            lv_draw_rect_dsc_t sky_dsc;
            lv_draw_rect_dsc_init(&sky_dsc);
            sky_dsc.bg_color = lv_color_hex(HUD_COLOR_BG);
            sky_dsc.bg_opa = LV_OPA_COVER;
            lv_area_t sky_area = { 0, 0, HUD_W - 1, s_horizon_y - 1 };
            lv_draw_rect(layer, &sky_dsc, &sky_area);
        }
        int32_t mask_h = (HUD_H * 6) / 100;
        if (mask_h < 10) {
            mask_h = 10;
        }
        int32_t mask_y1 = s_horizon_y;
        int32_t mask_y2 = s_horizon_y + mask_h;
        if (mask_y2 >= clip_y1 && mask_y1 <= clip_y2) {
            lv_draw_rect_dsc_t rect_dsc;
            lv_draw_rect_dsc_init(&rect_dsc);
            rect_dsc.bg_opa = LV_OPA_COVER;
            rect_dsc.bg_grad.dir = LV_GRAD_DIR_VER;
            rect_dsc.bg_grad.stops_count = 2;
            rect_dsc.bg_grad.stops[0].color = lv_color_hex(HUD_COLOR_BG);
            rect_dsc.bg_grad.stops[0].opa = LV_OPA_COVER;
            rect_dsc.bg_grad.stops[0].frac = 0;
            rect_dsc.bg_grad.stops[1].color = lv_color_hex(HUD_COLOR_BG);
            rect_dsc.bg_grad.stops[1].opa = LV_OPA_TRANSP;
            rect_dsc.bg_grad.stops[1].frac = 255;
            lv_area_t mask_area = { 0, mask_y1, HUD_W - 1, mask_y2 };
            lv_draw_rect(layer, &rect_dsc, &mask_area);
        }
    }
#endif
    static int32_t s_perf_last_clip_y1 = HUD_H;
    bool new_frame = (clip_y1 <= s_perf_last_clip_y1);
    s_perf_last_clip_y1 = clip_y1;

    int64_t draw_dt = esp_timer_get_time() - draw_t0;
    if (draw_dt > 0) {
        s_perf_draw_us_acc += (uint64_t)draw_dt;
    }
    if (new_frame) {
        s_perf_draw_frames++;
    }
#ifdef CONFIG_ARAHIN_DEV_METRICS
    taskENTER_CRITICAL(&s_dev_perf_mux);
    if (draw_dt > 0) {
        s_dev_draw_us_acc += (uint64_t)draw_dt;
    }
    if (new_frame) {
        s_dev_draw_frames++;
    }
    taskEXIT_CRITICAL(&s_dev_perf_mux);
#endif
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
    if (period < 1.0f) {
        return 0.0f;
    }
    float pos = 0.0f;
    int guard = 0;

    while (pos < seg_len && guard < 128) {
        guard++;
        float mod = fmodf(phase, period);
        if (mod < 0.0f) {
            mod += period;
        }
        if (mod < dash_len) {
            float rem_dash = dash_len - mod;
            if (rem_dash < 0.25f) {
                rem_dash = 0.25f;
            }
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
            if (rem_gap < 0.25f) {
                rem_gap = 0.25f;
            }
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

#ifdef CONFIG_ARAHIN_DEV_METRICS
    int64_t dev_draw_t0 = esp_timer_get_time();
#endif

    /* 1. Recorded breadcrumb trail (sky-blue true angled dashes + age & horizon fade, zero overlap) */
    if (s_route_count >= 2U) {
        int32_t trail_w = (get_scaled_road_width() * 38) / 100;
        if (trail_w < 2) {
            trail_w = 2;
        }
        float dash_len = (float)((HUD_SCALE(4) < 3) ? 3 : HUD_SCALE(4));
        float gap_len = (float)((HUD_SCALE(5) < 4) ? 4 : HUD_SCALE(5));
        int32_t horizon_y = s_horizon_y;

        lv_draw_line_dsc_t trail_dsc;
        lv_draw_line_dsc_init(&trail_dsc);
        trail_dsc.color = lv_color_hex(0x38BDF8U);
        trail_dsc.width = trail_w;
        trail_dsc.round_start = 0;
        trail_dsc.round_end = 0;

        int32_t clip_y1 = layer->_clip_area.y1 - trail_w - 2;
        int32_t clip_y2 = layer->_clip_area.y2 + trail_w + 2;
        uint8_t n = (s_route_count > HUD_LOCAL_ROUTE_MAX_PTS) ? HUD_LOCAL_ROUTE_MAX_PTS : s_route_count;
        float phase = 0.0f;

        for (uint8_t i = 0U; i < (uint8_t)(n - 1U); i++) {
            int32_t x0 = (int32_t)s_route_pts[i].x;
            int32_t y0 = (int32_t)s_route_pts[i].y;
            int32_t x1 = (int32_t)s_route_pts[i + 1U].x;
            int32_t y1 = (int32_t)s_route_pts[i + 1U].y;

            /* Smooth fade from oldest breadcrumb (i=0 -> 20%) to newest near rider (i=n-2 -> 55%) */
            int32_t opa_i = 45 + (((int32_t)(i + 1U) * 95) / (int32_t)(n - 1U));
            lv_opa_t opa = apply_3d_horizon_fade((lv_opa_t)opa_i, (y0 + y1) / 2, horizon_y);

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
    float rel_deg = fmodf(((float)s_compass_dest_bearing - s_disp_heading_deg) + 720.0f, 360.0f);
    float rad = rel_deg * 0.017453292519943295f;
    float sin_a = sinf(rad);
    float cos_a = cosf(rad);

    int32_t ptr_r = HUD_BEZEL_RADIUS - HUD_SCALE(4);
    if (ptr_r < 20) {
        ptr_r = 20;
    }
    float px = (float)HUD_CX + ((float)ptr_r * sin_a);
    float py = (float)HUD_CY - ((float)ptr_r * cos_a);
    float tip_len = (float)HUD_SCALE(7);
    float base_back = (float)HUD_SCALE(5);
    float half_w = (float)HUD_SCALE(5);

    /* 2. Soft green distance-aware 3D perspective bearing ray (max 8 single-draw dashes = ultra-fast) */
    if (s_compass_dest_dist_m > 2U && s_is_3d && (s_tilt_deg > 0U) && (s_horizon_y > 0)) {
        float far_x, far_y, u_start, u_end;
        compute_compass_ray_proj(rel_deg, sin_a, cos_a, ptr_r,
                                 &far_x, &far_y, &u_start, &u_end);

        float ray_sx[9];
        float ray_sy[9];
        for (int i = 0; i <= 8; i++) {
            float frac = (float)i * 0.125f;
            float u = u_start + ((u_end - u_start) * (1.0f - powf(1.0f - frac, 1.35f)));
            ray_sx[i] = (float)HUD_CX + ((far_x - (float)HUD_CX) * u);
            ray_sy[i] = (float)rider_y + ((far_y - (float)rider_y) * u);
        }

        int32_t base_w = (HUD_SCALE(2) < 2) ? 2 : HUD_SCALE(2);
        int32_t span_y = rider_y - s_horizon_y;
        if (span_y < 1) {
            span_y = 1;
        }
        int32_t clip_y1 = layer->_clip_area.y1 - base_w - 2;
        int32_t clip_y2 = layer->_clip_area.y2 + base_w + 2;
        float hy = (float)s_horizon_y;

        lv_draw_line_dsc_t line_dsc;
        lv_draw_line_dsc_init(&line_dsc);
        line_dsc.color = lv_color_hex(HUD_COLOR_TURN_NOW);
        line_dsc.round_start = 1;
        line_dsc.round_end = 1;

        for (int i = 0; i < 8; i++) {
            float sx0 = ray_sx[i];
            float sy0 = ray_sy[i];
            float sx1 = sx0 + ((ray_sx[i + 1] - sx0) * 0.72f);
            float sy1 = sy0 + ((ray_sy[i + 1] - sy0) * 0.72f);

            if ((sy0 <= hy) && (sy1 <= hy)) {
                continue;
            }
            if ((sx0 < -16.0f && sx1 < -16.0f) || (sx0 > (float)(HUD_W + 16) && sx1 > (float)(HUD_W + 16)) ||
                (sy0 < (float)clip_y1 && sy1 < (float)clip_y1) || (sy0 > (float)clip_y2 && sy1 > (float)clip_y2)) {
                continue;
            }
            if (sy0 < hy && fabsf(sy1 - sy0) > 0.01f) {
                float f = (hy - sy0) / (sy1 - sy0);
                sx0 += (sx1 - sx0) * f;
                sy0 = hy;
            } else if (sy1 < hy && fabsf(sy1 - sy0) > 0.01f) {
                float f = (hy - sy0) / (sy1 - sy0);
                sx1 = sx0 + ((sx1 - sx0) * f);
                sy1 = hy;
            }

            int32_t mid_y = (int32_t)lroundf(0.5f * (sy0 + sy1));
            lv_opa_t opa = apply_3d_horizon_fade((lv_opa_t)195, mid_y, s_horizon_y);
            opa = apply_tail_fade(opa, mid_y, rider_y);
            if (opa < 12) {
                continue;
            }

            float t = (float)(mid_y - s_horizon_y) / (float)span_y;
            if (t < 0.0f) { t = 0.0f; } else if (t > 1.0f) { t = 1.0f; }
            int32_t w = (int32_t)lroundf((float)base_w * (0.42f + (0.58f * t)));
            if (w < 1) { w = 1; }

            line_dsc.width = w;
            line_dsc.opa = opa;
            line_dsc.p1.x = (lv_value_precise_t)lroundf(sx0);
            line_dsc.p1.y = (lv_value_precise_t)lroundf(sy0);
            line_dsc.p2.x = (lv_value_precise_t)lroundf(sx1);
            line_dsc.p2.y = (lv_value_precise_t)lroundf(sy1);
            lv_draw_line(layer, &line_dsc);
        }

        /* Draw green target pin dot when destination is within 380m */
        if (s_compass_dest_dist_m <= 380U) {
            int32_t ex = (int32_t)lroundf(ray_sx[8]);
            int32_t ey = (int32_t)lroundf(ray_sy[8]);
            if (ey > s_horizon_y && ey >= clip_y1 && ey <= clip_y2 && ex >= 0 && ex < HUD_W) {
                lv_opa_t dot_opa = apply_3d_horizon_fade(LV_OPA_COVER, ey, s_horizon_y);
                dot_opa = apply_tail_fade(dot_opa, ey, rider_y);
                if (dot_opa >= 20) {
                    float t_end = (float)(ey - s_horizon_y) / (float)span_y;
                    if (t_end < 0.0f) { t_end = 0.0f; } else if (t_end > 1.0f) { t_end = 1.0f; }
                    int32_t dot_r = (int32_t)lroundf((float)HUD_SCALE(5) * (0.45f + (0.55f * t_end)));
                    if (dot_r < 3) { dot_r = 3; }
                    lv_draw_rect_dsc_t dot_dsc;
                    lv_draw_rect_dsc_init(&dot_dsc);
                    dot_dsc.bg_color = lv_color_hex(HUD_COLOR_TURN_NOW);
                    dot_dsc.bg_opa = dot_opa;
                    dot_dsc.radius = LV_RADIUS_CIRCLE;
                    lv_area_t dot_area = { ex - dot_r, ey - dot_r, ex + dot_r, ey + dot_r };
                    lv_draw_rect(layer, &dot_dsc, &dot_area);
                }
            }
        }
    } else if (s_compass_dest_dist_m > 2U) {
        /* Connect ray directly from rider to the green bezel pointer base */
        float base_x = px - (sin_a * (base_back + (float)HUD_SCALE(3)));
        float base_y = py + (cos_a * (base_back + (float)HUD_SCALE(3)));
        float vx = base_x - (float)HUD_CX;
        float vy = base_y - (float)rider_y;
        float total_t = sqrtf((vx * vx) + (vy * vy));
        float start_t = (float)HUD_SCALE(12);

        if (total_t > (start_t + 4.0f)) {
            float dx = vx / total_t;
            float dy = vy / total_t;

            lv_draw_line_dsc_t line_dsc;
            lv_draw_line_dsc_init(&line_dsc);
            line_dsc.color = lv_color_hex(HUD_COLOR_TURN_NOW);
            line_dsc.width = (HUD_SCALE(2) < 2) ? 2 : HUD_SCALE(2);
            line_dsc.round_start = 1;
            line_dsc.round_end = 1;

            float ray_dash = (float)((HUD_SCALE(5) < 4) ? 4 : HUD_SCALE(5));
            float ray_gap = (float)((HUD_SCALE(6) < 4) ? 4 : HUD_SCALE(6));
            float ray_step = ray_dash + ray_gap;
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

                /* Fade smoothly from 22% (56) near rider -> 72% (184) right at pointer base */
                float frac = (t0 - start_t) / (total_t - start_t);
                if (frac < 0.0f) {
                    frac = 0.0f;
                } else if (frac > 1.0f) {
                    frac = 1.0f;
                }
                line_dsc.opa = (lv_opa_t)(56 + (int32_t)lroundf(frac * 128.0f));
                line_dsc.p1.x = (lv_value_precise_t)sx0;
                line_dsc.p1.y = (lv_value_precise_t)sy0;
                line_dsc.p2.x = (lv_value_precise_t)sx1;
                line_dsc.p2.y = (lv_value_precise_t)sy1;
                lv_draw_line(layer, &line_dsc);
            }
        }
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

#ifdef CONFIG_ARAHIN_DEV_METRICS
    int64_t dev_draw_dt = esp_timer_get_time() - dev_draw_t0;
    taskENTER_CRITICAL(&s_dev_perf_mux);
    if (dev_draw_dt > 0) {
        s_dev_draw_us_acc += (uint64_t)dev_draw_dt;
    }
    s_dev_draw_frames++;
    taskEXIT_CRITICAL(&s_dev_perf_mux);
#endif
}

static inline float wrap_signed_deg(float deg)
{
    float r = fmodf(deg, 360.0f);
    if (r > 180.0f) {
        r -= 360.0f;
    } else if (r < -180.0f) {
        r += 360.0f;
    }
    return r;
}

static void horizon_compass_draw_event_cb(lv_event_t *e)
{
    if (!s_is_3d || (s_tilt_deg == 0U) || s_look_ahead_active || (s_horizon_y <= 0)) {
        return;
    }

    lv_layer_t *layer = lv_event_get_layer(e);
    if (layer == NULL) {
        return;
    }

    int32_t half_span = (HUD_W * 37) / 100;
    int32_t curve_drop = (HUD_H * 4) / 100;
    float fov_half = 65.0f;

    const lv_area_t clip = layer->_clip_area;
    if ((clip.y2 < (s_horizon_y - HUD_SCALE(12))) ||
        (clip.y1 > (s_horizon_y + curve_drop + HUD_SCALE(10)))) {
        return;
    }

    const hud_theme_palette_t *t = &s_themes[s_theme_idx];
    lv_color_t base_c = lv_color_hex(t->compass_hex);

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    dsc.color = base_c;
    dsc.width = 1;
    dsc.round_start = 0;
    dsc.round_end = 0;

    /* 1. 8-segment curved 3D horizon baseline with quadratic edge fade */
    for (int i = 0; i < 8; i++) {
        float nx0 = -1.0f + ((2.0f * (float)i) / 8.0f);
        float nx1 = -1.0f + ((2.0f * (float)(i + 1)) / 8.0f);
        float nx_mid = 0.5f * (nx0 + nx1);
        float fade = 1.0f - (nx_mid * nx_mid);
        int32_t opa_i = (int32_t)lroundf(55.0f * fade);
        if (opa_i < 4) {
            continue;
        }

        dsc.opa = (lv_opa_t)opa_i;
        dsc.p1.x = (lv_value_precise_t)(HUD_CX + (int32_t)lroundf(nx0 * (float)half_span));
        dsc.p1.y = (lv_value_precise_t)(s_horizon_y + (int32_t)lroundf((float)curve_drop * nx0 * nx0));
        dsc.p2.x = (lv_value_precise_t)(HUD_CX + (int32_t)lroundf(nx1 * (float)half_span));
        dsc.p2.y = (lv_value_precise_t)(s_horizon_y + (int32_t)lroundf((float)curve_drop * nx1 * nx1));
        lv_draw_line(layer, &dsc);
    }

    /* 2. Scrolling 15-degree vertical skyline ticks across +/-65 deg FOV */
    int32_t tick_cardinal_h = HUD_SCALE(7);
    int32_t tick_45_h = HUD_SCALE(5);
    int32_t tick_15_h = HUD_SCALE(3);
    if (tick_cardinal_h < 4) {
        tick_cardinal_h = 4;
    }
    if (tick_45_h < 3) {
        tick_45_h = 3;
    }
    if (tick_15_h < 2) {
        tick_15_h = 2;
    }

    for (int deg = 0; deg < 360; deg += 15) {
        float rel = wrap_signed_deg((float)deg - (float)s_heading_deg);
        if (fabsf(rel) > fov_half) {
            continue;
        }

        float nx = rel / fov_half;
        float edge_fade = 1.0f - (nx * nx);
        int32_t tick_h;
        int32_t base_opa;
        if ((deg % 90) == 0) {
            tick_h = tick_cardinal_h;
            base_opa = 180;
            dsc.width = (HUD_MIN_DIM >= 360) ? 2 : 1;
            dsc.color = (deg == 0) ? lv_color_hex(t->accent_hex) : base_c;
        } else if ((deg % 45) == 0) {
            tick_h = tick_45_h;
            base_opa = 130;
            dsc.width = 1;
            dsc.color = base_c;
        } else {
            tick_h = tick_15_h;
            base_opa = 85;
            dsc.width = 1;
            dsc.color = base_c;
        }

        int32_t opa_i = (int32_t)lroundf((float)base_opa * edge_fade);
        if (opa_i < 8) {
            continue;
        }

        int32_t x = HUD_CX + (int32_t)lroundf(nx * (float)half_span);
        int32_t y_base = s_horizon_y + (int32_t)lroundf((float)curve_drop * nx * nx);
        if ((x < (clip.x1 - 2)) || (x > (clip.x2 + 2))) {
            continue;
        }

        dsc.opa = (lv_opa_t)opa_i;
        dsc.p1.x = (lv_value_precise_t)x;
        dsc.p1.y = (lv_value_precise_t)(y_base - tick_h);
        dsc.p2.x = (lv_value_precise_t)x;
        dsc.p2.y = (lv_value_precise_t)y_base;
        lv_draw_line(layer, &dsc);
    }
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

    if (s_look_ahead_active) {
        int32_t r = (s * 85) / 100;
        if (r < 5) {
            r = 5;
        }
        lv_color_t la_color = lv_color_hex(s_themes[s_theme_idx].look_ahead_hex);

        /* Outer dark halo ring + inner hollow look-ahead reticle ring */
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

        arc_dsc.color = la_color;
        arc_dsc.width = stroke_w;
        arc_dsc.radius = (uint16_t)r;
        lv_draw_arc(layer, &arc_dsc);

        /* 4 short crosshair ticks (N/S/E/W) */
        lv_draw_line_dsc_t tick_dsc;
        lv_draw_line_dsc_init(&tick_dsc);
        tick_dsc.color = la_color;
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

        /* Small center dot in look-ahead color */
        arc_dsc.color = la_color;
        arc_dsc.width = 2;
        arc_dsc.radius = 2;
        lv_draw_arc(layer, &arc_dsc);
        return;
    }

    bool use_3d = s_is_3d && (s_tilt_deg > 0U);
    int32_t tip_y_ofs = s;
    int32_t wing_x = (s * 75) / 100;
    int32_t wing_y = (s * 75) / 100;
    int32_t notch_y = (s * 30) / 100;
    if (use_3d) {
        float v_scale = 0.52f + (0.48f * s_tilt_cos);
        float h_scale = 1.0f + (0.18f * s_tilt_sin);
        tip_y_ofs = (int32_t)lroundf((float)s * v_scale);
        wing_x = (int32_t)lroundf((float)wing_x * h_scale);
        wing_y = (int32_t)lroundf((float)wing_y * v_scale);
        notch_y = (int32_t)lroundf((float)notch_y * v_scale);
    }

    lv_point_precise_t tip   = { (lv_value_precise_t)cx,           (lv_value_precise_t)(cy - tip_y_ofs) };
    lv_point_precise_t right = { (lv_value_precise_t)(cx + wing_x), (lv_value_precise_t)(cy + wing_y) };
    lv_point_precise_t notch = { (lv_value_precise_t)cx,           (lv_value_precise_t)(cy + notch_y) };
    lv_point_precise_t left  = { (lv_value_precise_t)(cx - wing_x), (lv_value_precise_t)(cy + wing_y) };

    bool banked_2tri = false;
    if (use_3d && fabsf(s_chevron_bank_rad) > 0.01f) {
        float cos_b = cosf(s_chevron_bank_rad);
        float sin_b = sinf(s_chevron_bank_rad);
        lv_point_precise_t pts[4] = { tip, right, notch, left };
        for (int i = 0; i < 4; i++) {
            float dx = (float)(pts[i].x - cx);
            float dy = (float)(pts[i].y - cy);
            pts[i].x = (lv_value_precise_t)(cx + lroundf((dx * cos_b) - (dy * sin_b)));
            pts[i].y = (lv_value_precise_t)(cy + lroundf((dx * sin_b) + (dy * cos_b)));
        }
        if (pts[0].x != pts[2].x) {
            tip = pts[0];
            right = pts[1];
            notch = pts[2];
            left = pts[3];
            banked_2tri = true;
        }
    }

    /* 1. Filled dart polygon: 2 triangles around tip-notch when banked, or 3 horizontal-base triangles when upright */
    int32_t denom = tip_y_ofs + wing_y;
    int32_t mid_x = (denom > 0) ? ((wing_x * (tip_y_ofs + notch_y)) / denom) : 0;
    lv_point_precise_t mid_r = { (lv_value_precise_t)(cx + mid_x), (lv_value_precise_t)(cy + notch_y) };
    lv_point_precise_t mid_l = { (lv_value_precise_t)(cx - mid_x), (lv_value_precise_t)(cy + notch_y) };

    const hud_theme_palette_t *t = &s_themes[s_theme_idx];
    lv_draw_triangle_dsc_t tri_dsc;
    lv_draw_triangle_dsc_init(&tri_dsc);

    if (use_3d) {
        int32_t shadow_dy = HUD_SCALE(2);
        if (shadow_dy < 1) {
            shadow_dy = 1;
        }
        tri_dsc.bg_color = lv_color_hex(0x0A0F18U);
        tri_dsc.bg_opa = 180;

        if (banked_2tri) {
            tri_dsc.p[0].x = tip.x;   tri_dsc.p[0].y = tip.y + shadow_dy;
            tri_dsc.p[1].x = right.x; tri_dsc.p[1].y = right.y + shadow_dy;
            tri_dsc.p[2].x = notch.x; tri_dsc.p[2].y = notch.y + shadow_dy;
            lv_draw_triangle(layer, &tri_dsc);

            tri_dsc.p[0].x = tip.x;   tri_dsc.p[0].y = tip.y + shadow_dy;
            tri_dsc.p[1].x = notch.x; tri_dsc.p[1].y = notch.y + shadow_dy;
            tri_dsc.p[2].x = left.x;  tri_dsc.p[2].y = left.y + shadow_dy;
            lv_draw_triangle(layer, &tri_dsc);
        } else {
            tri_dsc.p[0].x = tip.x;   tri_dsc.p[0].y = tip.y + shadow_dy;
            tri_dsc.p[1].x = mid_r.x; tri_dsc.p[1].y = mid_r.y + shadow_dy;
            tri_dsc.p[2].x = mid_l.x; tri_dsc.p[2].y = mid_l.y + shadow_dy;
            lv_draw_triangle(layer, &tri_dsc);

            tri_dsc.p[0].x = notch.x; tri_dsc.p[0].y = notch.y + shadow_dy;
            tri_dsc.p[1].x = mid_r.x; tri_dsc.p[1].y = mid_r.y + shadow_dy;
            tri_dsc.p[2].x = right.x; tri_dsc.p[2].y = right.y + shadow_dy;
            lv_draw_triangle(layer, &tri_dsc);

            tri_dsc.p[0].x = mid_l.x; tri_dsc.p[0].y = mid_l.y + shadow_dy;
            tri_dsc.p[1].x = notch.x; tri_dsc.p[1].y = notch.y + shadow_dy;
            tri_dsc.p[2].x = left.x;  tri_dsc.p[2].y = left.y + shadow_dy;
            lv_draw_triangle(layer, &tri_dsc);
        }
    }

    tri_dsc.bg_color = lv_color_hex(t->vehicle_hex);
    tri_dsc.bg_opa = LV_OPA_COVER;

    if (banked_2tri) {
        tri_dsc.p[0] = tip;
        tri_dsc.p[1] = right;
        tri_dsc.p[2] = notch;
        lv_draw_triangle(layer, &tri_dsc);

        tri_dsc.p[0] = tip;
        tri_dsc.p[1] = notch;
        tri_dsc.p[2] = left;
        lv_draw_triangle(layer, &tri_dsc);
    } else {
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
    }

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
/* Maneuver Vector Glyph Renderer (All 17 Opcodes, Zero-Heap LVGL v9)         */
/* -------------------------------------------------------------------------- */

static void glyph_draw_poly(lv_layer_t *layer, int32_t ox, int32_t oy, float scale,
                            const float pts[][2], size_t n, int32_t w,
                            lv_color_t color, lv_opa_t opa)
{
    if (n < 2U) {
        return;
    }

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    dsc.color = color;
    dsc.width = w;
    dsc.opa = opa;
    dsc.round_start = 1;
    dsc.round_end = 1;

    for (size_t i = 0U; i + 1U < n; i++) {
        dsc.p1.x = (lv_value_precise_t)(ox + (int32_t)lroundf(pts[i][0] * scale));
        dsc.p1.y = (lv_value_precise_t)(oy + (int32_t)lroundf(pts[i][1] * scale));
        dsc.p2.x = (lv_value_precise_t)(ox + (int32_t)lroundf(pts[i + 1U][0] * scale));
        dsc.p2.y = (lv_value_precise_t)(oy + (int32_t)lroundf(pts[i + 1U][1] * scale));
        lv_draw_line(layer, &dsc);
    }
}

static void glyph_draw_tri(lv_layer_t *layer, int32_t ox, int32_t oy, float scale,
                           float x0, float y0, float x1, float y1, float x2, float y2,
                           lv_color_t color, lv_opa_t opa)
{
    lv_draw_triangle_dsc_t dsc;
    lv_draw_triangle_dsc_init(&dsc);
    dsc.bg_color = color;
    dsc.bg_opa = opa;
    dsc.p[0].x = (lv_value_precise_t)(ox + (int32_t)lroundf(x0 * scale));
    dsc.p[0].y = (lv_value_precise_t)(oy + (int32_t)lroundf(y0 * scale));
    dsc.p[1].x = (lv_value_precise_t)(ox + (int32_t)lroundf(x1 * scale));
    dsc.p[1].y = (lv_value_precise_t)(oy + (int32_t)lroundf(y1 * scale));
    dsc.p[2].x = (lv_value_precise_t)(ox + (int32_t)lroundf(x2 * scale));
    dsc.p[2].y = (lv_value_precise_t)(oy + (int32_t)lroundf(y2 * scale));
    lv_draw_triangle(layer, &dsc);
}

static void maneuver_glyph_draw_event_cb(lv_event_t *e)
{
    lv_layer_t *layer = lv_event_get_layer(e);
    if ((layer == NULL) || (s_maneuver_glyph_box == NULL)) {
        return;
    }

    lv_area_t area;
    lv_obj_get_coords(s_maneuver_glyph_box, &area);
    int32_t ox = area.x1;
    int32_t oy = area.y1;
    int32_t sz = lv_area_get_width(&area);
    if (sz <= 0) {
        return;
    }

    float scale = (float)sz / 24.0f;
    int32_t w_main = (sz * 14) / 100;
    if (w_main < 3) {
        w_main = 3;
    }
    int32_t w_ghost = (sz * 11) / 100;
    if (w_ghost < 2) {
        w_ghost = 2;
    }
    lv_color_t c = s_maneuver_color;

    switch (s_maneuver_opcode) {
    case ARAHIN_MANEUVER_TURN_LEFT: {
        static const float stem[][2] = {
            { 15.5f, 21.0f }, { 15.5f, 12.5f }, { 14.9f, 10.5f },
            { 13.5f,  9.4f }, { 11.5f,  9.0f }, {  7.5f,  9.0f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 6U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 2.5f, 9.0f, 9.0f, 3.8f, 9.0f, 14.2f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_TURN_RIGHT: {
        static const float stem[][2] = {
            {  8.5f, 21.0f }, {  8.5f, 12.5f }, {  9.1f, 10.5f },
            { 10.5f,  9.4f }, { 12.5f,  9.0f }, { 16.5f,  9.0f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 6U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 21.5f, 9.0f, 15.0f, 3.8f, 15.0f, 14.2f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_TURN_SLIGHT_LEFT: {
        static const float stem[][2] = {
            { 14.5f, 21.0f }, { 14.5f, 14.5f }, { 13.8f, 12.5f }, { 7.8f, 6.5f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 4.5f, 3.2f, 12.6f, 4.3f, 5.6f, 11.3f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_TURN_SLIGHT_RIGHT: {
        static const float stem[][2] = {
            { 9.5f, 21.0f }, { 9.5f, 14.5f }, { 10.2f, 12.5f }, { 16.2f, 6.5f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 19.5f, 3.2f, 11.4f, 4.3f, 18.4f, 11.3f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_FORK_LEFT: {
        static const float ghost[][2] = {
            { 12.0f, 14.0f }, { 13.0f, 11.8f }, { 18.0f, 5.5f }
        };
        static const float stem[][2] = {
            { 12.0f, 21.0f }, { 12.0f, 14.0f }, { 11.0f, 11.8f }, { 7.5f, 7.0f }
        };
        glyph_draw_poly(layer, ox, oy, scale, ghost, 3U, w_ghost, c, LV_OPA_30);
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 4.5f, 3.2f, 12.2f, 4.5f, 5.5f, 10.8f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_FORK_RIGHT: {
        static const float ghost[][2] = {
            { 12.0f, 14.0f }, { 11.0f, 11.8f }, { 6.0f, 5.5f }
        };
        static const float stem[][2] = {
            { 12.0f, 21.0f }, { 12.0f, 14.0f }, { 13.0f, 11.8f }, { 16.5f, 7.0f }
        };
        glyph_draw_poly(layer, ox, oy, scale, ghost, 3U, w_ghost, c, LV_OPA_30);
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 19.5f, 3.2f, 11.8f, 4.5f, 18.5f, 10.8f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_RAMP_LEFT: {
        static const float ghost[][2] = {
            { 15.0f, 21.0f }, { 15.0f, 3.5f }
        };
        static const float stem[][2] = {
            { 15.0f, 21.0f }, { 15.0f, 14.5f }, { 14.0f, 12.2f }, { 7.6f, 6.6f }
        };
        glyph_draw_poly(layer, ox, oy, scale, ghost, 2U, w_ghost, c, LV_OPA_30);
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 4.2f, 3.6f, 12.0f, 4.2f, 5.8f, 11.0f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_RAMP_RIGHT: {
        static const float ghost[][2] = {
            { 9.0f, 21.0f }, { 9.0f, 3.5f }
        };
        static const float stem[][2] = {
            { 9.0f, 21.0f }, { 9.0f, 14.5f }, { 10.0f, 12.2f }, { 16.4f, 6.6f }
        };
        glyph_draw_poly(layer, ox, oy, scale, ghost, 2U, w_ghost, c, LV_OPA_30);
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 19.8f, 3.6f, 12.0f, 4.2f, 18.2f, 11.0f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_TURN_SHARP_LEFT: {
        static const float stem[][2] = {
            { 16.5f, 21.0f }, { 16.5f, 8.0f }, { 15.5f, 5.5f },
            { 13.0f,  5.0f }, { 10.5f, 6.2f }, {  6.5f, 14.5f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 6U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 4.3f, 19.0f, 2.8f, 11.1f, 11.4f, 15.2f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_TURN_SHARP_RIGHT: {
        static const float stem[][2] = {
            {  7.5f, 21.0f }, {  7.5f, 8.0f }, {  8.5f, 5.5f },
            { 11.0f,  5.0f }, { 13.5f, 6.2f }, { 17.5f, 14.5f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 6U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 19.7f, 19.0f, 21.2f, 11.1f, 12.6f, 15.2f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_UTURN_LEFT: {
        static const float stem[][2] = {
            { 17.00f, 21.00f }, { 17.00f, 9.50f }, { 16.33f, 7.00f },
            { 14.50f,  5.17f }, { 12.00f, 4.50f }, {  9.50f, 5.17f },
            {  7.67f,  7.00f }, {  7.00f, 9.50f }, {  7.00f, 15.00f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 9U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 7.0f, 20.5f, 2.2f, 14.0f, 11.8f, 14.0f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_UTURN_RIGHT: {
        static const float stem[][2] = {
            {  7.00f, 21.00f }, {  7.00f, 9.50f }, {  7.67f, 7.00f },
            {  9.50f,  5.17f }, { 12.00f, 4.50f }, { 14.50f, 5.17f },
            { 16.33f,  7.00f }, { 17.00f, 9.50f }, { 17.00f, 15.00f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 9U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 17.0f, 20.5f, 12.2f, 14.0f, 21.8f, 14.0f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_ROUNDABOUT: {
        static const float ring[10][2] = {
            { 10.00f, 15.50f }, {  6.79f, 14.33f }, {  5.08f, 11.37f },
            {  5.67f,  8.00f }, {  8.29f,  5.80f }, { 11.71f,  5.80f },
            { 14.33f,  8.00f }, { 14.92f, 11.37f }, { 13.21f, 14.33f },
            { 10.00f, 15.50f }
        };
        static const float stem[][2] = {
            { 10.00f, 21.00f }, { 10.00f, 15.50f }, {  6.46f, 14.04f },
            {  5.00f, 10.50f }, {  6.46f,  6.96f }, { 10.00f,  5.50f },
            { 13.54f,  6.96f }, { 15.00f, 10.50f }, { 17.50f, 10.50f }
        };
        glyph_draw_poly(layer, ox, oy, scale, ring, 10U, w_ghost, c, LV_OPA_30);
        glyph_draw_poly(layer, ox, oy, scale, stem, 9U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 22.0f, 10.5f, 16.5f, 6.5f, 16.5f, 14.5f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_MERGE: {
        static const float ghost[][2] = {
            { 17.5f, 21.0f }, { 13.5f, 14.5f }, { 12.0f, 11.5f }
        };
        static const float stem[][2] = {
            {  6.5f, 21.0f }, { 10.5f, 14.5f }, { 12.0f, 11.5f }, { 12.0f, 7.5f }
        };
        glyph_draw_poly(layer, ox, oy, scale, ghost, 3U, w_ghost, c, LV_OPA_30);
        glyph_draw_poly(layer, ox, oy, scale, stem, 4U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 12.0f, 2.5f, 7.0f, 9.0f, 17.0f, 9.0f, c, LV_OPA_COVER);
        break;
    }

    case ARAHIN_MANEUVER_DESTINATION: {
        static const float cap[][2] = {
            {  7.0f, 10.5f }, {  7.8f,  7.2f }, { 10.0f,  5.2f },
            { 12.0f,  4.7f }, { 14.0f,  5.2f }, { 16.2f,  7.2f }, { 17.0f, 10.5f }
        };
        glyph_draw_tri(layer, ox, oy, scale, 5.5f, 11.0f, 18.5f, 11.0f, 12.0f, 21.5f, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 5.5f, 11.0f, 18.5f, 11.0f, 12.0f,  3.5f, c, LV_OPA_COVER);
        glyph_draw_poly(layer, ox, oy, scale, cap, 7U, w_main, c, LV_OPA_COVER);

        int32_t dot_r = (sz * 10) / 100;
        if (dot_r < 2) {
            dot_r = 2;
        }
        lv_draw_arc_dsc_t dot_dsc;
        lv_draw_arc_dsc_init(&dot_dsc);
        dot_dsc.center.x = ox + (int32_t)lroundf(12.0f * scale);
        dot_dsc.center.y = oy + (int32_t)lroundf(9.5f * scale);
        dot_dsc.start_angle = 0;
        dot_dsc.end_angle = 360;
        dot_dsc.opa = LV_OPA_COVER;
        dot_dsc.color = lv_color_hex(HUD_COLOR_BG);
        dot_dsc.radius = (uint16_t)dot_r;
        dot_dsc.width = dot_r;
        lv_draw_arc(layer, &dot_dsc);
        break;
    }

    case ARAHIN_MANEUVER_STRAIGHT:
    case ARAHIN_MANEUVER_DEPART:
    default: {
        static const float stem[][2] = {
            { 12.0f, 21.0f }, { 12.0f, 7.5f }
        };
        glyph_draw_poly(layer, ox, oy, scale, stem, 2U, w_main, c, LV_OPA_COVER);
        glyph_draw_tri(layer, ox, oy, scale, 12.0f, 2.5f, 7.0f, 9.0f, 17.0f, 9.0f, c, LV_OPA_COVER);
        break;
    }
    }
}

static bool s_turn_now_pulsing = false;

#if HUD_ANIM_ENABLED
static void hud_anim_set_opa_cb(void *var, int32_t v);
static void hud_anim_set_translate_y_cb(void *var, int32_t v);
static void start_hud_enter_opa_anim(lv_obj_t *obj, uint32_t delay_ms, uint32_t duration_ms);
static void start_hud_enter_ty_anim(lv_obj_t *obj, int32_t start_y,
                                    uint32_t delay_ms, uint32_t duration_ms);

static void hud_anim_set_border_opa_cb(void *var, int32_t v)
{
    lv_obj_set_style_border_opa((lv_obj_t *)var, (lv_opa_t)v, LV_PART_MAIN);
}
#endif

static void set_tbt_turn_now_pulse_locked(bool active)
{
#if HUD_ANIM_ENABLED
    if (s_tbt_dock == NULL) {
        s_turn_now_pulsing = false;
        return;
    }
    if (active) {
        if (!s_turn_now_pulsing) {
            lv_anim_t a;
            lv_anim_init(&a);
            lv_anim_set_var(&a, s_tbt_dock);
            lv_anim_set_exec_cb(&a, hud_anim_set_border_opa_cb);
            lv_anim_set_values(&a, 110, 255);
            lv_anim_set_duration(&a, 450U);
            lv_anim_set_playback_duration(&a, 450U);
            lv_anim_set_repeat_count(&a, LV_ANIM_REPEAT_INFINITE);
            lv_anim_set_path_cb(&a, lv_anim_path_ease_in_out);
            lv_anim_start(&a);
            s_turn_now_pulsing = true;
        }
    } else if (s_turn_now_pulsing) {
        lv_anim_delete(s_tbt_dock, hud_anim_set_border_opa_cb);
        lv_obj_set_style_border_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
        s_turn_now_pulsing = false;
    }
#else
    (void)active;
#endif
}

static void update_maneuver_glyph_locked(uint8_t opcode, int32_t box_sz)
{
    (void)box_sz;
    if (s_maneuver_glyph_box == NULL) {
        return;
    }

    bool changed = (s_maneuver_opcode != opcode) || lv_obj_has_flag(s_maneuver_glyph_box, LV_OBJ_FLAG_HIDDEN);
    s_maneuver_opcode = opcode;
    lv_obj_remove_flag(s_maneuver_glyph_box, LV_OBJ_FLAG_HIDDEN);
    if (changed) {
        lv_obj_invalidate(s_maneuver_glyph_box);
#if HUD_ANIM_ENABLED
        lv_anim_delete(s_maneuver_glyph_box, NULL);
        start_hud_enter_ty_anim(s_maneuver_glyph_box, HUD_SCALE(10), 0U, 160U);
        start_hud_enter_opa_anim(s_maneuver_glyph_box, 0U, 150U);
#endif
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
    bool was_hidden = lv_obj_has_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN);
    bool look_ahead = s_look_ahead_active;
    if (!s_tbt_user_hidden && !look_ahead) {
        lv_obj_remove_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN);
#if HUD_ANIM_ENABLED
        if (was_hidden) {
            lv_anim_delete(s_tbt_dock, hud_anim_set_translate_y_cb);
            start_hud_enter_ty_anim(s_tbt_dock, HUD_SCALE(18), 0U, 180U);
        }
#else
        (void)was_hidden;
#endif
        if (s_active_screen == HUD_SCREEN_NAV && s_turn_now && s_tbt_data_active) {
            set_tbt_turn_now_pulse_locked(true);
        }
    } else {
        set_tbt_turn_now_pulse_locked(false);
#if HUD_ANIM_ENABLED
        if (!was_hidden) {
            lv_anim_delete(s_tbt_dock, hud_anim_set_translate_y_cb);
            lv_obj_set_style_translate_y(s_tbt_dock, 0, LV_PART_MAIN);
            if (lv_anim_delete(s_tbt_dock, hud_anim_set_opa_cb)) {
                lv_obj_set_style_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
            }
        }
#else
        (void)was_hidden;
#endif
        lv_obj_add_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN);
    }
}

static uint32_t edge_color_hex_locked(uint8_t color_id)
{
    switch (color_id) {
        case HUD_EDGE_COLOR_GREEN: return 0x22C55EU;
        case HUD_EDGE_COLOR_AMBER: return 0xF59E0BU;
        case HUD_EDGE_COLOR_RED:   return 0xEF4444U;
        case HUD_EDGE_COLOR_THEME:
        default:                   return s_themes[s_theme_idx].accent_hex;
    }
}

static void edge_apply_progress_locked(void)
{
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    static uint8_t s_last_edge_col = 0xFFU;
    static uint16_t s_last_edge_val = 0xFFFFU;
    if (s_edge_arc == NULL) {
        return;
    }
    if (s_edge_progress_permille == 0U) {
        if (!lv_obj_has_flag(s_edge_arc, LV_OBJ_FLAG_HIDDEN)) {
            lv_obj_add_flag(s_edge_arc, LV_OBJ_FLAG_HIDDEN);
        }
        s_last_edge_val = 0U;
        return;
    }
    if (s_last_edge_col != s_edge_color_id) {
        lv_color_t col = lv_color_hex(edge_color_hex_locked(s_edge_color_id));
        lv_obj_set_style_arc_color(s_edge_arc, col, LV_PART_INDICATOR);
        lv_obj_set_style_arc_opa(s_edge_arc, LV_OPA_COVER, LV_PART_INDICATOR);
        s_last_edge_col = s_edge_color_id;
    }
    /* Quantize to 2% steps (50 steps around bezel) to avoid redundant full-screen LVGL invalidations */
    uint16_t q_val = (s_edge_progress_permille >= 990U)
        ? 1000U
        : (uint16_t)(((s_edge_progress_permille + 10U) / 20U) * 20U);
    if (s_last_edge_val != q_val) {
        lv_arc_set_value(s_edge_arc, (int32_t)q_val);
        s_last_edge_val = q_val;
    }
    if (lv_obj_has_flag(s_edge_arc, LV_OBJ_FLAG_HIDDEN)) {
        lv_obj_remove_flag(s_edge_arc, LV_OBJ_FLAG_HIDDEN);
    }
#else
    if (s_edge_bar == NULL || s_edge_border == NULL) {
        return;
    }
    lv_obj_add_flag(s_edge_border, LV_OBJ_FLAG_HIDDEN);
    if (s_edge_progress_permille == 0U) {
        lv_obj_add_flag(s_edge_bar, LV_OBJ_FLAG_HIDDEN);
        return;
    }
    int32_t bar_w = (HUD_W * (int32_t)s_edge_progress_permille) / 1000;
    if (bar_w < 1) {
        bar_w = 1;
    }
    lv_color_t col = lv_color_hex(edge_color_hex_locked(s_edge_color_id));
    lv_obj_set_width(s_edge_bar, bar_w);
    lv_obj_set_style_bg_color(s_edge_bar, col, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_edge_bar, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_remove_flag(s_edge_bar, LV_OBJ_FLAG_HIDDEN);
#endif
}

#if HUD_ANIM_ENABLED
static void edge_flash_opa_cb(void *var, int32_t v)
{
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    lv_obj_set_style_arc_opa((lv_obj_t *)var, (lv_opa_t)v, LV_PART_INDICATOR);
#else
    lv_obj_set_style_border_opa((lv_obj_t *)var, (lv_opa_t)v, LV_PART_MAIN);
#endif
}

static void edge_flash_ready_cb(lv_anim_t *a)
{
    (void)a;
    s_edge_flashing = false;
    edge_apply_progress_locked();
}
#else
static void edge_flash_timer_cb(lv_timer_t *timer)
{
    if (timer != NULL) {
        lv_timer_pause(timer);
    }
    s_edge_flashing = false;
    edge_apply_progress_locked();
}
#endif

static void nav_apply_recording_locked(uint8_t rec_state)
{
    if (s_nav_rec_box == NULL || s_nav_rec_dot == NULL) {
        return;
    }
    if (rec_state == 0U) {
        lv_obj_add_flag(s_nav_rec_box, LV_OBJ_FLAG_HIDDEN);
        return;
    }
    uint32_t col = (rec_state == 1U) ? 0xF59E0BU : 0xEF4444U;
    lv_obj_set_style_bg_color(s_nav_rec_dot, lv_color_hex(col), LV_PART_MAIN);
    lv_obj_remove_flag(s_nav_rec_box, LV_OBJ_FLAG_HIDDEN);
}

static void refresh_status_pill_locked(void)
{
    if (s_status_pill == NULL) {
        return;
    }

    if (s_active_screen == HUD_SCREEN_OTA) {
#if HUD_ANIM_ENABLED
        lv_anim_delete(s_status_pill, NULL);
        lv_obj_set_style_translate_y(s_status_pill, 0, LV_PART_MAIN);
        lv_obj_set_style_opa(s_status_pill, LV_OPA_COVER, LV_PART_MAIN);
#endif
        lv_obj_add_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
        return;
    }

    const hud_theme_palette_t *t = &s_themes[s_theme_idx];
    bool was_hidden = lv_obj_has_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    bool show_pill = false;

    if (s_toast_active && s_toast_buf[0] != '\0') {
        snprintf(s_status_buf, sizeof(s_status_buf), "%s", s_toast_buf);
        lv_label_set_text_static(s_status_label, s_status_buf);
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        show_pill = true;
    } else if (s_look_ahead_active) {
        snprintf(s_status_buf, sizeof(s_status_buf), "EXPLORE");
        lv_label_set_text_static(s_status_label, s_status_buf);
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(t->look_ahead_hex), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(t->look_ahead_hex), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(t->look_ahead_hex), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        show_pill = true;
    } else if (s_off_route_active) {
        const char *prefix = s_off_route_before_start ? "TO START" : "OFF ROUTE";
        if (s_off_route_dist_m >= 1000U) {
            uint32_t km_x10 = (s_off_route_dist_m + 50U) / 100U;
            snprintf(s_status_buf, sizeof(s_status_buf), "%s - %lu.%lukm",
                     prefix, (unsigned long)(km_x10 / 10U), (unsigned long)(km_x10 % 10U));
        } else {
            snprintf(s_status_buf, sizeof(s_status_buf), "%s - %lum",
                     prefix, (unsigned long)s_off_route_dist_m);
        }
        lv_label_set_text_static(s_status_label, s_status_buf);
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(0xF59E0BU), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(0xF59E0BU), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(0xF59E0BU), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        show_pill = true;
    } else if (!s_ble_connected && s_active_screen != HUD_SCREEN_STANDBY && !gps_hal_is_present()) {
        lv_label_set_text_static(s_status_label, "WAITING FOR BLE");
        lv_obj_set_style_border_color(s_status_pill, lv_color_hex(HUD_COLOR_BEZEL), LV_PART_MAIN);
        lv_obj_set_style_text_color(s_status_label, lv_color_hex(HUD_COLOR_PILL_DIM_TXT), LV_PART_MAIN);
        lv_obj_set_style_bg_color(s_status_dot, lv_color_hex(t->accent_hex), LV_PART_MAIN);
        lv_obj_remove_flag(s_status_dot, LV_OBJ_FLAG_HIDDEN);
        show_pill = true;
    }

    if (show_pill) {
        lv_obj_remove_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
#if HUD_ANIM_ENABLED
        if (was_hidden) {
            lv_anim_delete(s_status_pill, NULL);
            start_hud_enter_ty_anim(s_status_pill, -HUD_SCALE(18), 0U, 180U);
            start_hud_enter_opa_anim(s_status_pill, 0U, 160U);
        }
#else
        (void)was_hidden;
#endif
    } else {
#if HUD_ANIM_ENABLED
        if (!was_hidden) {
            lv_anim_delete(s_status_pill, NULL);
            lv_obj_set_style_translate_y(s_status_pill, 0, LV_PART_MAIN);
            lv_obj_set_style_opa(s_status_pill, LV_OPA_COVER, LV_PART_MAIN);
        }
#else
        (void)was_hidden;
#endif
        lv_obj_add_flag(s_status_pill, LV_OBJ_FLAG_HIDDEN);
    }
}

static void update_lane_guidance_locked(uint8_t lane_mask)
{
    if (lane_mask == s_last_lane_mask) {
        return;
    }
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

    if (s_maneuver_row != NULL) {
        lv_obj_set_style_radius(s_maneuver_row, 0, LV_PART_MAIN);
        lv_obj_set_style_border_width(s_maneuver_row, 0, LV_PART_MAIN);
        lv_obj_set_style_bg_opa(s_maneuver_row, LV_OPA_TRANSP, LV_PART_MAIN);
        lv_obj_set_style_pad_all(s_maneuver_row, 0, LV_PART_MAIN);
    }

    lv_color_t new_maneuver_c;
    bool turn_now_active = s_turn_now && s_tbt_data_active;
    if (!turn_now_active) {
        set_tbt_turn_now_pulse_locked(false);
    }
    if (turn_now_active) {
        lv_color_t green_c = lv_color_hex(HUD_COLOR_TURN_NOW);
        lv_obj_set_style_bg_color(s_tbt_dock, lv_color_hex(0x062415U), LV_PART_MAIN);
        lv_obj_set_style_border_color(s_tbt_dock, green_c, LV_PART_MAIN);
        if (!s_turn_now_pulsing) {
            lv_obj_set_style_border_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
        }
        new_maneuver_c = green_c;
        lv_obj_set_style_text_color(s_dist_label, green_c, LV_PART_MAIN);
        if (s_active_screen == HUD_SCREEN_NAV && s_tbt_dock != NULL &&
            !lv_obj_has_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN)) {
            set_tbt_turn_now_pulse_locked(true);
        }
    } else if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
        lv_color_t green_c = lv_color_hex(HUD_COLOR_TURN_NOW);
        lv_obj_set_style_bg_color(s_tbt_dock, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
        lv_obj_set_style_border_color(s_tbt_dock, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
        lv_obj_set_style_border_opa(s_tbt_dock, 46, LV_PART_MAIN);
        new_maneuver_c = green_c;
        lv_obj_set_style_text_color(s_dist_label, green_c, LV_PART_MAIN);
    } else {
        lv_color_t accent_c = lv_color_hex(t->accent_hex);
        lv_color_t route_c = lv_color_hex(t->route_hex);
        lv_obj_set_style_bg_color(s_tbt_dock, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
        lv_obj_set_style_border_color(s_tbt_dock, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
        lv_obj_set_style_border_opa(s_tbt_dock, 46, LV_PART_MAIN); /* ~18% opacity */
        new_maneuver_c = accent_c;
        lv_obj_set_style_text_color(s_dist_label, route_c, LV_PART_MAIN);
    }

    if (!lv_color_eq(s_maneuver_color, new_maneuver_c)) {
        s_maneuver_color = new_maneuver_c;
        if (s_maneuver_glyph_box != NULL) {
            lv_obj_invalidate(s_maneuver_glyph_box);
        }
    }
}

static void update_compass_positions_locked(void)
{
    static int8_t s_last_hidden[4] = { -1, -1, -1, -1 };
    static int8_t s_last_align[4] = { -1, -1, -1, -1 };
    static int32_t s_last_x[4] = { 0x7FFF, 0x7FFF, 0x7FFF, 0x7FFF };
    static int32_t s_last_y[4] = { 0x7FFF, 0x7FFF, 0x7FFF, 0x7FFF };
    static lv_opa_t s_last_opa[4] = { 0, 0, 0, 0 };

    lv_obj_t *labels[4] = { s_lbl_n, s_lbl_e, s_lbl_s, s_lbl_w };
    static const float angles[4] = { 0.0f, 90.0f, 180.0f, 270.0f };

    if (s_look_ahead_active) {
        for (size_t i = 0U; i < 4U; i++) {
            if (labels[i] != NULL && s_last_hidden[i] != 1) {
                lv_obj_add_flag(labels[i], LV_OBJ_FLAG_HIDDEN);
                s_last_hidden[i] = 1;
            }
        }
        return;
    }

    static const float deg_to_rad = 0.017453292519943295f;
    bool use_3d = s_is_3d && (s_tilt_deg > 0U) && (s_horizon_y > 0);
    int32_t half_span = (HUD_W * 37) / 100;
    int32_t curve_drop = (HUD_H * 4) / 100;
    float fov_half = 65.0f;
    float radius = (float)((HUD_MIN_DIM / 2) - HUD_SCALE(12));

    for (size_t i = 0U; i < 4U; i++) {
        if (labels[i] == NULL) {
            continue;
        }
        if (s_last_hidden[i] != 0) {
            lv_obj_remove_flag(labels[i], LV_OBJ_FLAG_HIDDEN);
            s_last_hidden[i] = 0;
        }

        float effective_heading = (float)s_heading_deg;
        float rel = wrap_signed_deg(angles[i] - effective_heading);
        lv_align_t align;
        int8_t align_id;
        int32_t x_ofs;
        int32_t y_ofs;
        lv_opa_t next_opa;

        if (use_3d && (fabsf(rel) <= 60.0f)) {
            float nx = rel / fov_half;
            float fade = 1.0f - (nx * nx);
            align = LV_ALIGN_TOP_MID;
            align_id = 1;
            x_ofs = (int32_t)lroundf(nx * (float)half_span);
            y_ofs = s_horizon_y + (int32_t)lroundf((float)curve_drop * nx * nx) - HUD_SCALE(15);
            int32_t opa_i = 160 + (int32_t)lroundf(95.0f * fade);
            if (opa_i > 255) {
                opa_i = 255;
            } else if (opa_i < 0) {
                opa_i = 0;
            }
            next_opa = (lv_opa_t)opa_i;
        } else {
            float rad = rel * deg_to_rad;
            bool near_ptr = (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) &&
                            (fabsf(wrap_signed_deg(angles[i] - (float)s_compass_dest_bearing)) <= 14.0f);
            float r_lbl = near_ptr ? (radius - (float)HUD_SCALE(9)) : radius;
            align = LV_ALIGN_CENTER;
            align_id = 0;
            x_ofs = (int32_t)lroundf(sinf(rad) * r_lbl);
            y_ofs = (int32_t)lroundf(-cosf(rad) * r_lbl);
            next_opa = near_ptr ? 115 : (use_3d ? 150 : LV_OPA_COVER);
        }

        if (s_last_align[i] != align_id || s_last_x[i] != x_ofs || s_last_y[i] != y_ofs) {
            lv_obj_align(labels[i], align, x_ofs, y_ofs);
            s_last_align[i] = align_id;
            s_last_x[i] = x_ofs;
            s_last_y[i] = y_ofs;
        }
        if (s_last_opa[i] != next_opa) {
            lv_obj_set_style_text_opa(labels[i], next_opa, LV_PART_MAIN);
            s_last_opa[i] = next_opa;
        }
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

static void apply_theme_locked(void);
static void refresh_look_ahead_visuals_locked(void);

static void apply_theme_locked(void)
{
    const hud_theme_palette_t *t = &s_themes[s_theme_idx];

    if (s_bg_overlay != NULL) {
        lv_obj_invalidate(s_bg_overlay);
    }

    if (s_flat_map_overlay != NULL) {
        lv_obj_invalidate(s_flat_map_overlay);
    }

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
    if (s_look_ahead_active) {
        refresh_look_ahead_visuals_locked();
    }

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
    bool active = s_look_ahead_active;

    if (s_bezel_ring != NULL) {
        lv_obj_set_style_border_color(
            s_bezel_ring,
            lv_color_hex(active ? s_themes[s_theme_idx].look_ahead_hex : HUD_COLOR_BEZEL),
            LV_PART_MAIN
        );
        lv_obj_set_style_border_width(
            s_bezel_ring,
            active ? (HUD_BEZEL_STROKE_W + 2) : HUD_BEZEL_STROKE_W,
            LV_PART_MAIN
        );
    }

    update_compass_positions_locked();

    if (s_ticks_overlay != NULL) {
        lv_obj_invalidate(s_ticks_overlay);
    }

    if (s_chevron_obj != NULL) {
        lv_obj_invalidate(s_chevron_obj);
    }
#if BOARD_HAS_TOUCH
    if (s_zoom_slider_overlay != NULL) {
        if (active) {
            bool was_hidden = lv_obj_has_flag(s_zoom_slider_overlay, LV_OBJ_FLAG_HIDDEN);
            lv_obj_remove_flag(s_zoom_slider_overlay, LV_OBJ_FLAG_HIDDEN);
#if HUD_ANIM_ENABLED
            if (was_hidden) {
                lv_anim_delete(s_zoom_slider_overlay, NULL);
                start_hud_enter_opa_anim(s_zoom_slider_overlay, 0U, 150U);
            }
#else
            (void)was_hidden;
#endif
            invalidate_zoom_slider_locked();
        } else {
#if HUD_ANIM_ENABLED
            lv_anim_delete(s_zoom_slider_overlay, NULL);
            lv_obj_set_style_opa(s_zoom_slider_overlay, LV_OPA_COVER, LV_PART_MAIN);
#endif
            lv_obj_add_flag(s_zoom_slider_overlay, LV_OBJ_FLAG_HIDDEN);
        }
    }
#endif
    refresh_tbt_visibility_locked();
}

static void exit_look_ahead_locked(void)
{
    s_look_ahead_active = false;
    s_la_target_m = 0.0f;
    s_la_cur_m = 0.0f;
    s_la_remaining_m = 0.0f;
    s_pan_east_m = 0.0f;
    s_pan_north_m = 0.0f;
    if (s_look_ahead_timer != NULL) {
        lv_timer_pause(s_look_ahead_timer);
    }
    if (s_la_anim_timer != NULL && fabsf(s_target_scale_100 - s_disp_scale_100) < 0.8f) {
        lv_timer_pause(s_la_anim_timer);
    }
    refresh_look_ahead_visuals_locked();
    refresh_status_pill_locked();
}

static void set_level_cue_locked(uint8_t cue)
{
    if (cue == s_level_cue) {
        return;
    }
    s_level_cue = cue;
    if (s_level_cue_pill == NULL || s_level_cue_label == NULL) {
        return;
    }
    if (cue == 0U) {
        lv_obj_add_flag(s_level_cue_pill, LV_OBJ_FLAG_HIDDEN);
        return;
    }
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    lv_color_t border_c = lv_color_hex(HUD_COLOR_WHITE);
#else
    lv_color_t border_c = (cue == 1U) ? lv_color_hex(0xF59E0BU) : lv_color_hex(0x38BDF8U);
#endif
    lv_label_set_text_static(s_level_cue_label, (cue == 1U) ? "FLYOVER" : "UNDERPASS");
    lv_obj_set_style_border_color(s_level_cue_pill, border_c, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_level_cue_label, border_c, LV_PART_MAIN);
    if (s_tbt_dock != NULL) {
        lv_obj_align_to(s_level_cue_pill, s_tbt_dock, LV_ALIGN_OUT_TOP_MID, 0, -HUD_SCALE(4));
    }
    lv_obj_remove_flag(s_level_cue_pill, LV_OBJ_FLAG_HIDDEN);
}

static void project_local_route_locked(void)
{
    lv_area_t empty_bbox = { 0, 0, 0, 0 };

    if (!s_has_last_map_pose || !route_store_has_route()) {
        set_level_cue_locked(0U);
        bool had_route = (s_route_count > 0U);
        s_route_count = 0U;
        clear_route_segs_locked();
        s_route_is_approach_leadin = false;
        s_la_target_m = 0.0f;
        s_la_cur_m = 0.0f;
        s_la_remaining_m = 0.0f;
        if (s_has_last_map_pose && s_look_ahead_active &&
            hud_flat_map_is_enabled() && (s_nav_mode != ARAHIN_NAV_MODE_COMPASS)) {
            apply_pan_offset_locked(s_last_map_pose.lat_e7, s_last_map_pose.lng_e7,
                                    &s_eff_cam_lat_e7, &s_eff_cam_lng_e7);
            s_eff_cam_heading_deg = (float)s_last_map_pose.heading_deg;
            s_has_eff_cam = true;
        } else {
            s_has_eff_cam = false;
            if (s_look_ahead_active) {
                exit_look_ahead_locked();
            }
        }
        if (had_route || s_has_prev_route_bbox) {
            lv_obj_t *ov = (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) ? s_compass_overlay : s_route_overlay;
            invalidate_overlay_bbox(ov, &s_prev_route_bbox, &s_has_prev_route_bbox, &empty_bbox, false);
        }
        return;
    }

    bool is_crumb = route_store_is_breadcrumb();
    bool is_leadin = route_store_is_approach_leadin();

    if ((s_nav_mode == ARAHIN_NAV_MODE_COMPASS && !is_crumb) ||
        (s_nav_mode == ARAHIN_NAV_MODE_ROUTE && is_crumb)) {
        set_level_cue_locked(0U);
        bool had_route = (s_route_count > 0U);
        s_route_count = 0U;
        clear_route_segs_locked();
        s_route_is_approach_leadin = false;
        if (had_route || s_has_prev_route_bbox) {
            lv_obj_t *ov = (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) ? s_compass_overlay : s_route_overlay;
            invalidate_overlay_bbox(ov, &s_prev_route_bbox, &s_has_prev_route_bbox, &empty_bbox, false);
        }
        return;
    }

    int32_t cam_lat_e7 = s_has_disp_pose ? (int32_t)llround(s_disp_lat_e7) : s_last_map_pose.lat_e7;
    int32_t cam_lng_e7 = s_has_disp_pose ? (int32_t)llround(s_disp_lng_e7) : s_last_map_pose.lng_e7;
    float cam_heading_deg = s_has_disp_pose ? s_disp_map_heading_deg : (float)s_last_map_pose.heading_deg;
    bool in_look_ahead = (s_look_ahead_active || s_la_cur_m > 0.5f) &&
                         route_store_has_nav_route() &&
                         (s_nav_mode == ARAHIN_NAV_MODE_ROUTE);

    uint16_t proj_hint = s_route_hint_idx;
    if (in_look_ahead) {
        uint16_t la_cam_idx = s_route_hint_idx;
        if (route_store_eval_look_ahead(
                s_last_map_pose.lat_e7,
                s_last_map_pose.lng_e7,
                s_la_cur_m,
                &cam_lat_e7,
                &cam_lng_e7,
                &cam_heading_deg,
                &s_la_remaining_m,
                &s_route_hint_idx,
                &la_cam_idx)) {
            proj_hint = la_cam_idx;
        }
    }

    s_eff_cam_lat_e7 = cam_lat_e7;
    s_eff_cam_lng_e7 = cam_lng_e7;
    s_eff_cam_heading_deg = cam_heading_deg;
    s_has_eff_cam = true;

    float scale_px_per_m = ((float)get_disp_scale_100_clamped() / 100.0f) *
                           ((float)HUD_MIN_DIM / 240.0f);
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    bool proj_3d = !hud_flat_map_is_enabled() && s_is_3d && (s_tilt_deg > 0U);
#else
    bool proj_3d = s_is_3d && (s_tilt_deg > 0U);
#endif
    int32_t rider_y_px = (HUD_H * (int32_t)s_rider_y_240) / 240;

    static int16_t px[HUD_LOCAL_ROUTE_MAX_PTS];
    static int16_t py[HUD_LOCAL_ROUTE_MAX_PTS];
    static uint8_t seg_elev[HUD_LOCAL_ROUTE_MAX_PTS];
    uint8_t proj_count = 0U;
    bool proj_ok = route_store_project(
        cam_lat_e7,
        cam_lng_e7,
        cam_heading_deg,
        scale_px_per_m,
        HUD_W,
        HUD_H,
        rider_y_px,
        proj_3d,
        proj_3d ? s_tilt_deg : 0U,
        &proj_hint,
        px,
        py,
        seg_elev,
        (uint8_t)HUD_LOCAL_ROUTE_MAX_PTS,
        &proj_count);
    if (!in_look_ahead) {
        s_route_hint_idx = proj_hint;
    }

    if (s_tbt_user_hidden || !s_tbt_data_active || s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
        set_level_cue_locked(0U);
    } else {
        set_level_cue_locked(route_store_get_upcoming_level_cue(s_route_hint_idx, 250.0f));
    }

    int16_t dest_x = 0;
    int16_t dest_y = 0;
    float dest_dist_m = 0.0f;
    bool prev_dest_valid = s_dest_marker_valid;
    int16_t prev_dest_x = s_dest_marker_x;
    int16_t prev_dest_y = s_dest_marker_y;
    s_dest_marker_valid = (s_nav_mode != ARAHIN_NAV_MODE_COMPASS) &&
                          route_store_get_dest_screen_pos(
                              cam_lat_e7, cam_lng_e7, cam_heading_deg,
                              scale_px_per_m, HUD_W, HUD_H, rider_y_px,
                              proj_3d, proj_3d ? s_tilt_deg : 0U,
                              proj_hint, 450.0f,
                              &dest_x, &dest_y, &dest_dist_m);
    if (s_dest_marker_valid) {
        s_dest_marker_x = dest_x;
        s_dest_marker_y = dest_y;
    }

    uint8_t prev_wp_count = s_wp_marker_count;
    int16_t prev_wp_x[HUD_MAX_WP_MARKERS];
    int16_t prev_wp_y[HUD_MAX_WP_MARKERS];
    for (uint8_t wi = 0U; wi < prev_wp_count && wi < HUD_MAX_WP_MARKERS; wi++) {
        prev_wp_x[wi] = s_wp_marker_x[wi];
        prev_wp_y[wi] = s_wp_marker_y[wi];
    }
    s_wp_marker_count = (s_nav_mode != ARAHIN_NAV_MODE_COMPASS)
        ? route_store_get_waypoint_screen_positions(
              cam_lat_e7, cam_lng_e7, cam_heading_deg,
              scale_px_per_m, HUD_W, HUD_H, rider_y_px,
              proj_3d, proj_3d ? s_tilt_deg : 0U,
              proj_hint, 450.0f,
              s_wp_marker_x, s_wp_marker_y, HUD_MAX_WP_MARKERS)
        : 0U;

    uint8_t next_route_count = (proj_ok && proj_count >= 2U) ? proj_count : 0U;
    if (next_route_count > HUD_LOCAL_ROUTE_MAX_PTS) {
        next_route_count = HUD_LOCAL_ROUTE_MAX_PTS;
    }

    bool wp_changed = (s_wp_marker_count != prev_wp_count);
    if (!wp_changed) {
        for (uint8_t wi = 0U; wi < s_wp_marker_count; wi++) {
            if (s_wp_marker_x[wi] != prev_wp_x[wi] || s_wp_marker_y[wi] != prev_wp_y[wi]) {
                wp_changed = true;
                break;
            }
        }
    }

    bool route_dirty = (next_route_count != s_route_count) ||
                       (s_route_is_approach_leadin != is_leadin) ||
                       (s_dest_marker_valid != prev_dest_valid) ||
                       (s_dest_marker_valid && (s_dest_marker_x != prev_dest_x || s_dest_marker_y != prev_dest_y)) ||
                       wp_changed;
    lv_area_t curr_route_bbox = { 0, 0, 0, 0 };
    bool has_curr_route = (next_route_count > 0U);
    int32_t bbox_pad = get_scaled_road_width() + 4;

    for (uint8_t i = 0U; i < next_route_count; i++) {
        int32_t rx = (int32_t)px[i];
        int32_t ry = (int32_t)py[i];
        uint8_t se = (i < (uint8_t)(next_route_count - 1U)) ? seg_elev[i] : ROAD_ELEV_GROUND;
        if (se >= 4U) {
            se = ROAD_ELEV_GROUND;
        }
        if (!route_dirty &&
            ((int32_t)s_route_pts[i].x != rx || (int32_t)s_route_pts[i].y != ry ||
             s_route_pt_seg_elev[i] != se)) {
            route_dirty = true;
        }
        set_pt(&s_route_pts[i], rx, ry);
        s_route_pt_seg_elev[i] = se;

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

    /* Include waypoint and destination marker bounds so partial strip invalidation keeps them anchored during rotation. */
    int32_t marker_pad = HUD_SCALE(8) + 2;
    if (marker_pad < 7) {
        marker_pad = 7;
    }
    for (uint8_t wi = 0U; wi < s_wp_marker_count; wi++) {
        int32_t mx1 = (int32_t)s_wp_marker_x[wi] - marker_pad;
        int32_t my1 = (int32_t)s_wp_marker_y[wi] - marker_pad;
        int32_t mx2 = (int32_t)s_wp_marker_x[wi] + marker_pad;
        int32_t my2 = (int32_t)s_wp_marker_y[wi] + marker_pad;
        if (!has_curr_route) {
            curr_route_bbox.x1 = mx1;
            curr_route_bbox.y1 = my1;
            curr_route_bbox.x2 = mx2;
            curr_route_bbox.y2 = my2;
            has_curr_route = true;
        } else {
            if (mx1 < curr_route_bbox.x1) { curr_route_bbox.x1 = mx1; }
            if (my1 < curr_route_bbox.y1) { curr_route_bbox.y1 = my1; }
            if (mx2 > curr_route_bbox.x2) { curr_route_bbox.x2 = mx2; }
            if (my2 > curr_route_bbox.y2) { curr_route_bbox.y2 = my2; }
        }
    }
    if (s_dest_marker_valid) {
        int32_t mx1 = (int32_t)s_dest_marker_x - marker_pad;
        int32_t my1 = (int32_t)s_dest_marker_y - marker_pad;
        int32_t mx2 = (int32_t)s_dest_marker_x + marker_pad;
        int32_t my2 = (int32_t)s_dest_marker_y + marker_pad;
        if (!has_curr_route) {
            curr_route_bbox.x1 = mx1;
            curr_route_bbox.y1 = my1;
            curr_route_bbox.x2 = mx2;
            curr_route_bbox.y2 = my2;
            has_curr_route = true;
        } else {
            if (mx1 < curr_route_bbox.x1) { curr_route_bbox.x1 = mx1; }
            if (my1 < curr_route_bbox.y1) { curr_route_bbox.y1 = my1; }
            if (mx2 > curr_route_bbox.x2) { curr_route_bbox.x2 = mx2; }
            if (my2 > curr_route_bbox.y2) { curr_route_bbox.y2 = my2; }
        }
    }

    s_route_count = next_route_count;
    s_route_is_approach_leadin = is_leadin;

    if (route_dirty) {
        if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
            clear_route_segs_locked();
            invalidate_overlay_bbox(s_compass_overlay, &s_prev_route_bbox, &s_has_prev_route_bbox,
                                    &curr_route_bbox, has_curr_route);
        } else {
            rebuild_route_draw_cache_locked();
            invalidate_overlay_bbox(s_route_overlay, &s_prev_route_bbox, &s_has_prev_route_bbox,
                                    &curr_route_bbox, has_curr_route);
        }
    }

    /* Subtle 3D chevron turn-lean toward local upcoming route segment */
    {
        float target_bank = 0.0f;
        if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE && proj_3d && s_route_count >= 2U) {
            int32_t ahead_y = rider_y_px - HUD_SCALE(6);
            for (uint8_t i = 1U; i < s_route_count; i++) {
                int32_t y1 = (int32_t)s_route_pts[i].y;
                if (y1 < ahead_y) {
                    int32_t x0 = (int32_t)s_route_pts[i - 1U].x;
                    int32_t y0 = (int32_t)s_route_pts[i - 1U].y;
                    int32_t x1 = (int32_t)s_route_pts[i].x;
                    if (x1 != x0 || y0 != y1) {
                        target_bank = atan2f((float)(x1 - x0), (float)(y0 - y1));
                        if (target_bank > 0.26f) {
                            target_bank = 0.26f;
                        } else if (target_bank < -0.26f) {
                            target_bank = -0.26f;
                        }
                    }
                    break;
                }
            }
        }
        float prev_bank = s_chevron_bank_rad;
        s_chevron_bank_rad += (target_bank - s_chevron_bank_rad) * 0.22f;
        if (fabsf(s_chevron_bank_rad - prev_bank) > 0.015f && s_chevron_obj != NULL) {
            lv_obj_invalidate(s_chevron_obj);
        }
    }
}

#if HUD_ANIM_ENABLED
static void hud_anim_set_opa_cb(void *var, int32_t v)
{
    lv_obj_set_style_opa((lv_obj_t *)var, (lv_opa_t)v, LV_PART_MAIN);
}

static void hud_anim_set_translate_y_cb(void *var, int32_t v)
{
    lv_obj_set_style_translate_y((lv_obj_t *)var, v, LV_PART_MAIN);
}

static void start_hud_enter_opa_anim(lv_obj_t *obj, uint32_t delay_ms, uint32_t duration_ms)
{
    if (obj == NULL) {
        return;
    }

    lv_obj_set_style_opa(obj, 0, LV_PART_MAIN);
    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, obj);
    lv_anim_set_exec_cb(&a, hud_anim_set_opa_cb);
    lv_anim_set_values(&a, 0, 255);
    lv_anim_set_delay(&a, delay_ms);
    lv_anim_set_duration(&a, duration_ms);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
}

static void start_hud_enter_ty_anim(lv_obj_t *obj, int32_t start_y,
                                    uint32_t delay_ms, uint32_t duration_ms)
{
    if (obj == NULL) {
        return;
    }

    lv_obj_set_style_translate_y(obj, start_y, LV_PART_MAIN);
    lv_anim_t a;
    lv_anim_init(&a);
    lv_anim_set_var(&a, obj);
    lv_anim_set_exec_cb(&a, hud_anim_set_translate_y_cb);
    lv_anim_set_values(&a, start_y, 0);
    lv_anim_set_delay(&a, delay_ms);
    lv_anim_set_duration(&a, duration_ms);
    lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
    lv_anim_start(&a);
}
#endif

static void play_hud_enter_anim_locked(void)
{
#if HUD_ANIM_ENABLED
    lv_obj_t *cardinals[4] = { s_lbl_n, s_lbl_e, s_lbl_s, s_lbl_w };

    if (s_bezel_ring != NULL) {
        lv_anim_delete(s_bezel_ring, NULL);
        start_hud_enter_opa_anim(s_bezel_ring, 0U, 260U);
    }

    if (s_chevron_obj != NULL) {
        lv_anim_delete(s_chevron_obj, NULL);
        start_hud_enter_opa_anim(s_chevron_obj, 0U, 280U);
        start_hud_enter_ty_anim(s_chevron_obj, HUD_SCALE(24), 0U, 280U);
    }

    for (size_t i = 0U; i < 4U; i++) {
        if (cardinals[i] != NULL) {
            lv_anim_delete(cardinals[i], NULL);
            start_hud_enter_opa_anim(cardinals[i], 40U, 260U);
        }
    }

    if (s_tbt_dock != NULL) {
        lv_anim_delete(s_tbt_dock, hud_anim_set_opa_cb);
        lv_anim_delete(s_tbt_dock, hud_anim_set_translate_y_cb);
        start_hud_enter_opa_anim(s_tbt_dock, 80U, 280U);
        start_hud_enter_ty_anim(s_tbt_dock, HUD_SCALE(18), 80U, 280U);
    }
#endif
}

static void set_screen_locked(hud_screen_t screen)
{
    if ((unsigned)screen > (unsigned)HUD_SCREEN_OTA) {
        return;
    }

    hud_screen_t prev_screen = s_active_screen;
    s_active_screen = screen;

    if (prev_screen == HUD_SCREEN_NAV && screen != HUD_SCREEN_NAV) {
        set_tbt_turn_now_pulse_locked(false);
#if HUD_ANIM_ENABLED
        lv_obj_t *nav_opa_objs[5] = { s_bezel_ring, s_lbl_n, s_lbl_e, s_lbl_s, s_lbl_w };
        for (size_t i = 0U; i < 5U; i++) {
            if (nav_opa_objs[i] != NULL && lv_anim_delete(nav_opa_objs[i], hud_anim_set_opa_cb)) {
                lv_obj_set_style_opa(nav_opa_objs[i], LV_OPA_COVER, LV_PART_MAIN);
            }
        }
        if (s_chevron_obj != NULL) {
            if (lv_anim_delete(s_chevron_obj, hud_anim_set_opa_cb)) {
                lv_obj_set_style_opa(s_chevron_obj, LV_OPA_COVER, LV_PART_MAIN);
            }
            if (lv_anim_delete(s_chevron_obj, hud_anim_set_translate_y_cb)) {
                lv_obj_set_style_translate_y(s_chevron_obj, 0, LV_PART_MAIN);
            }
        }
        if (s_tbt_dock != NULL) {
            if (lv_anim_delete(s_tbt_dock, hud_anim_set_opa_cb)) {
                lv_obj_set_style_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
            }
            if (lv_anim_delete(s_tbt_dock, hud_anim_set_translate_y_cb)) {
                lv_obj_set_style_translate_y(s_tbt_dock, 0, LV_PART_MAIN);
            }
        }
#endif
    }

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
            lv_obj_remove_flag(s_screen_options, LV_OBJ_FLAG_HIDDEN);
            hud_screen_options_flush_if_dirty();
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

    if (screen == HUD_SCREEN_NAV && s_turn_now && s_tbt_data_active &&
        s_tbt_dock != NULL && !lv_obj_has_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN)) {
        set_tbt_turn_now_pulse_locked(true);
    }

#if HUD_ANIM_ENABLED
    if (prev_screen != screen) {
        int dir = ((int)screen >= (int)prev_screen) ? 1 : -1;
        if (screen == HUD_SCREEN_DASH) {
            hud_screen_dash_play_enter_anim(dir);
        } else if (screen == HUD_SCREEN_OPTIONS) {
            hud_screen_options_play_enter_anim(dir);
        } else if (screen == HUD_SCREEN_NAV) {
            if (prev_screen == HUD_SCREEN_STANDBY) {
                play_hud_enter_anim_locked();
            } else if (prev_screen == HUD_SCREEN_DASH || prev_screen == HUD_SCREEN_OPTIONS) {
                if (s_chevron_obj != NULL) {
                    lv_anim_delete(s_chevron_obj, NULL);
                    lv_obj_set_style_opa(s_chevron_obj, LV_OPA_COVER, LV_PART_MAIN);
                    start_hud_enter_ty_anim(s_chevron_obj, dir * HUD_SCALE(16), 0U, 160U);
                }
                if (s_tbt_dock != NULL && !lv_obj_has_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN)) {
                    lv_anim_delete(s_tbt_dock, hud_anim_set_translate_y_cb);
                    if (lv_anim_delete(s_tbt_dock, hud_anim_set_opa_cb)) {
                        lv_obj_set_style_opa(s_tbt_dock, LV_OPA_COVER, LV_PART_MAIN);
                    }
                    start_hud_enter_ty_anim(s_tbt_dock, dir * HUD_SCALE(16), 0U, 160U);
                }
            }
        }
    }
#endif
}

static void set_standby_dock_locked(void)
{
    s_tbt_data_active = false;
    s_turn_now = false;

    s_last_tbt_active = false;
    s_last_tbt_opcode = 0xFFU;
    s_last_tbt_dist_m = 0xFFFFU;
    s_last_turn_now = false;
    s_last_lane_mask = 0xFFU;
    s_last_road_name[0] = '\0';

    if (s_maneuver_glyph_box != NULL) {
        lv_obj_add_flag(s_maneuver_glyph_box, LV_OBJ_FLAG_HIDDEN);
    }
    if (s_dist_label != NULL) {
        s_dist_buf[0] = '\0';
        lv_obj_add_flag(s_dist_label, LV_OBJ_FLAG_HIDDEN);
    }

    snprintf(s_road_buf, sizeof(s_road_buf), "%s", maneuver_standby_label());
    lv_label_set_text_static(s_road_label, s_road_buf);
    lv_obj_set_style_text_color(s_road_label, lv_color_hex(0x94A3B8U), LV_PART_MAIN);
    lv_obj_remove_flag(s_road_label, LV_OBJ_FLAG_HIDDEN);

    update_lane_guidance_locked(0U);
    set_level_cue_locked(0U);
    apply_tbt_colors_locked();
}

static void update_compass_dock_locked(void)
{
    if (s_maneuver_glyph_box != NULL) {
        lv_obj_add_flag(s_maneuver_glyph_box, LV_OBJ_FLAG_HIDDEN);
    }

    if (s_compass_dest_name[0] != '\0') {
        snprintf(s_road_buf, sizeof(s_road_buf), "%s", s_compass_dest_name);
    } else {
        snprintf(s_road_buf, sizeof(s_road_buf), "OFF-ROAD WAYPOINT");
    }
    lv_label_set_text_static(s_road_label, s_road_buf);
    lv_obj_set_style_text_color(s_road_label, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_obj_remove_flag(s_road_label, LV_OBJ_FLAG_HIDDEN);

    if (s_compass_dest_dist_m >= 1000U) {
        uint16_t km = s_compass_dest_dist_m / 1000U;
        uint16_t tenths = (s_compass_dest_dist_m % 1000U) / 100U;
        snprintf(s_dist_buf, sizeof(s_dist_buf), "%u.%ukm", (unsigned)km, (unsigned)tenths);
    } else if (s_compass_dest_dist_m > 0U) {
        snprintf(s_dist_buf, sizeof(s_dist_buf), "%um", (unsigned)s_compass_dest_dist_m);
    } else {
        snprintf(s_dist_buf, sizeof(s_dist_buf), "NO TARGET");
    }
    lv_label_set_text_static(s_dist_label, s_dist_buf);
    lv_obj_remove_flag(s_dist_label, LV_OBJ_FLAG_HIDDEN);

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
    exit_look_ahead_locked();
    project_local_route_locked();
    if (hud_flat_map_is_enabled() && s_flat_map_overlay != NULL) {
        lv_obj_invalidate(s_flat_map_overlay);
    }
}

static void invalidate_map_band_locked(lv_obj_t *overlay)
{
    if (overlay == NULL) {
        return;
    }
    int32_t y1 = (s_is_3d && (s_tilt_deg > 0U) && (s_horizon_y > 4)) ? (s_horizon_y - 2) : 0;
    int32_t y2 = HUD_H - 1;
    if (s_tbt_dock != NULL && !lv_obj_has_flag(s_tbt_dock, LV_OBJ_FLAG_HIDDEN)) {
        int32_t dock_y1 = lv_obj_get_y(s_tbt_dock);
        if (dock_y1 > y1 && dock_y1 < HUD_H) {
            y2 = dock_y1;
        }
    }
    if (y1 > 0 || y2 < (HUD_H - 1)) {
        lv_area_t band = {
            .x1 = 0,
            .y1 = y1,
            .x2 = HUD_W - 1,
            .y2 = y2,
        };
        lv_obj_invalidate_area(overlay, &band);
    } else {
        lv_obj_invalidate(overlay);
    }
}

static void la_anim_timer_cb(lv_timer_t *timer)
{
    bool la_changed = false;
    bool scale_changed = false;
    bool pose_changed = false;
    bool la_done = true;
    bool scale_done = true;
    bool pose_done = true;

    float la_diff = s_la_target_m - s_la_cur_m;
    if (fabsf(la_diff) < 0.5f) {
        if (s_la_cur_m != s_la_target_m) {
            s_la_cur_m = s_la_target_m;
            la_changed = true;
        }
    } else {
        s_la_cur_m += la_diff * 0.32f;
        la_changed = true;
        la_done = false;
    }

    float scale_diff = s_target_scale_100 - s_disp_scale_100;
    if (fabsf(scale_diff) < 0.8f) {
        if (s_disp_scale_100 != s_target_scale_100) {
            s_disp_scale_100 = s_target_scale_100;
            scale_changed = true;
        }
    } else {
        s_disp_scale_100 += scale_diff * 0.30f;
        scale_changed = true;
        scale_done = false;
    }

    if (s_has_last_map_pose && s_has_disp_pose && s_active_screen == HUD_SCREEN_NAV &&
        s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
        double dlat = (double)s_last_map_pose.lat_e7 - s_disp_lat_e7;
        double dlng = (double)s_last_map_pose.lng_e7 - s_disp_lng_e7;
        float dhdg = shortest_angle_diff_deg((float)s_last_map_pose.heading_deg, s_disp_map_heading_deg);
        if (fabs(dlat) < 4.0 && fabs(dlng) < 4.0 && fabsf(dhdg) < 0.35f) {
            if (dlat != 0.0 || dlng != 0.0 || dhdg != 0.0f) {
                s_disp_lat_e7 = (double)s_last_map_pose.lat_e7;
                s_disp_lng_e7 = (double)s_last_map_pose.lng_e7;
                s_disp_map_heading_deg = (float)s_last_map_pose.heading_deg;
                pose_changed = true;
            }
        } else {
            s_disp_lat_e7 += dlat * 0.38;
            s_disp_lng_e7 += dlng * 0.38;
            s_disp_map_heading_deg = fmodf(s_disp_map_heading_deg + (dhdg * 0.38f) + 360.0f, 360.0f);
            pose_changed = true;
            pose_done = false;
        }
    }

    if (la_done && scale_done && pose_done) {
        lv_timer_pause(timer);
    }

    if (la_changed || scale_changed || pose_changed) {
        if (pose_changed && s_has_last_map_pose) {
            arahin_map_pose_t disp_pose = s_last_map_pose;
            disp_pose.lat_e7 = (int32_t)llround(s_disp_lat_e7);
            disp_pose.lng_e7 = (int32_t)llround(s_disp_lng_e7);
            disp_pose.heading_deg = (uint16_t)(((int32_t)lroundf(s_disp_map_heading_deg) % 360 + 360) % 360);
            hud_flat_map_set_pose(&disp_pose);
        }
        project_local_route_locked();
        if (hud_flat_map_is_enabled() && s_flat_map_overlay != NULL &&
            s_nav_mode != ARAHIN_NAV_MODE_COMPASS && s_active_screen == HUD_SCREEN_NAV) {
            invalidate_map_band_locked(s_flat_map_overlay);
        }
#if BOARD_HAS_TOUCH
        if (scale_changed && s_look_ahead_active && s_zoom_slider_overlay != NULL) {
            invalidate_zoom_slider_locked();
        }
#endif
    }
}

static void compass_smooth_timer_cb(lv_timer_t *timer)
{
    if (!s_initialized || s_nav_mode != ARAHIN_NAV_MODE_COMPASS || s_active_screen != HUD_SCREEN_NAV) {
        s_disp_heading_deg = (float)s_heading_deg;
        lv_timer_pause(timer);
        return;
    }

    float diff = shortest_angle_diff_deg((float)s_heading_deg, s_disp_heading_deg);
    if (fabsf(diff) <= 0.25f) {
        s_disp_heading_deg = (float)s_heading_deg;
        lv_timer_pause(timer);
    } else {
        s_disp_heading_deg = fmodf(s_disp_heading_deg + (diff * 0.40f) + 360.0f, 360.0f);
    }
    invalidate_compass_ray_locked();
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

    /* 1. Background bezel & dashed elliptical ground-plane range rings */
    update_tilt_metrics_locked();

    int32_t rider_y_offset = ((HUD_H * (int32_t)s_rider_y_240) / 240) - HUD_CY;

    /* 2. Map container for flat map basemap + ghost branches + main route (hardware bezel clips round panels) */
    s_map_clip = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_map_clip);

    /* Flat Map 2D vector tile basemap (drawn UNDER ghost branches & main route) */
    s_flat_map_overlay = lv_obj_create(s_map_clip);
    init_fullscreen_transparent_obj(s_flat_map_overlay);
    lv_obj_add_event_cb(s_flat_map_overlay, flat_map_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Ghost road branches with 4-step tip fade (drawn UNDER main route polyline) */
    s_ghost_overlay = lv_obj_create(s_map_clip);
    init_fullscreen_transparent_obj(s_ghost_overlay);
    lv_obj_add_event_cb(s_ghost_overlay, ghost_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Main route polyline with radial horizon fade */
    s_route_overlay = lv_obj_create(s_map_clip);
    init_fullscreen_transparent_obj(s_route_overlay);
    lv_obj_add_event_cb(s_route_overlay, route_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Dashed elliptical range rings drawn ABOVE map/land so roads & water never hide them */
    s_bg_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_bg_overlay);
    lv_obj_add_event_cb(s_bg_overlay, bg_rings_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Off-Road Compass Mode vector overlay (hidden in Route mode) */
    s_compass_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_compass_overlay);
    lv_obj_add_flag(s_compass_overlay, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_event_cb(s_compass_overlay, compass_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

    /* Bezel ring drawn ABOVE map & route overlays so Explore amber ring is never covered by roads */
    s_bezel_ring = lv_obj_create(s_screen_nav);
    lv_obj_set_size(s_bezel_ring, HUD_W - 2, HUD_W - 2);
    lv_obj_set_style_radius(s_bezel_ring, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_bezel_ring, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_bezel_ring, HUD_BEZEL_STROKE_W, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_bezel_ring, lv_color_hex(HUD_COLOR_BEZEL), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_bezel_ring, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_bezel_ring, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_scrollbar_mode(s_bezel_ring, LV_SCROLLBAR_MODE_OFF);
    lv_obj_align(s_bezel_ring, LV_ALIGN_CENTER, 0, 0);

    /* 3. Cardinal N / E / S / W compass labels & 3D curved horizon skyline */
    s_ticks_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_ticks_overlay);
    lv_obj_add_event_cb(s_ticks_overlay, horizon_compass_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);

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
    int32_t chevron_box = ((chevron_s * 26) / 10) + HUD_SCALE(12);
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
    int32_t init_dock_h = (HUD_H * (int32_t)s_tbt_height_pct) / 100;
    lv_obj_set_size(s_tbt_dock, HUD_W, init_dock_h);
    lv_obj_set_style_min_height(s_tbt_dock, init_dock_h, LV_PART_MAIN);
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
    s_maneuver_row = lv_obj_create(s_tbt_dock);
    lv_obj_t *maneuver_row = s_maneuver_row;
    lv_obj_set_size(maneuver_row, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(maneuver_row, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(maneuver_row, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(maneuver_row, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_column(maneuver_row, HUD_SCALE(8), LV_PART_MAIN);
    lv_obj_set_flex_flow(maneuver_row, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(maneuver_row, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(maneuver_row, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    (void)glyph_w;
    s_maneuver_glyph_box = lv_obj_create(maneuver_row);
    lv_obj_set_size(s_maneuver_glyph_box, glyph_sz, glyph_sz);
    lv_obj_set_style_bg_opa(s_maneuver_glyph_box, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_maneuver_glyph_box, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_maneuver_glyph_box, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_maneuver_glyph_box, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_maneuver_glyph_box, maneuver_glyph_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);
    s_maneuver_color = lv_color_hex(s_themes[s_theme_idx].accent_hex);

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

#if (BOARD_DISPLAY_WIDTH >= 120) && (BOARD_DISPLAY_HEIGHT >= 120)
    s_level_cue_pill = lv_obj_create(s_screen_nav);
    lv_obj_set_size(s_level_cue_pill, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_radius(s_level_cue_pill, LV_RADIUS_CIRCLE, LV_PART_MAIN);
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    lv_obj_set_style_bg_color(s_level_cue_pill, lv_color_hex(HUD_COLOR_BG), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_level_cue_pill, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_level_cue_pill, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
#else
    lv_obj_set_style_bg_color(s_level_cue_pill, lv_color_hex(0x0F172AU), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_level_cue_pill, 215, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_level_cue_pill, lv_color_hex(0xF59E0BU), LV_PART_MAIN);
#endif
    lv_obj_set_style_border_width(s_level_cue_pill, 1, LV_PART_MAIN);
    lv_obj_set_style_pad_hor(s_level_cue_pill, HUD_SCALE(8), LV_PART_MAIN);
    lv_obj_set_style_pad_ver(s_level_cue_pill, HUD_SCALE(2), LV_PART_MAIN);
    lv_obj_remove_flag(s_level_cue_pill, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_level_cue_pill, LV_OBJ_FLAG_HIDDEN);

    s_level_cue_label = lv_label_create(s_level_cue_pill);
    lv_obj_set_style_text_font(s_level_cue_label, LV_FONT_DEFAULT, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_level_cue_label, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
    lv_label_set_text_static(s_level_cue_label, "");
    lv_obj_align_to(s_level_cue_pill, s_tbt_dock, LV_ALIGN_OUT_TOP_MID, 0, -HUD_SCALE(4));
#endif

#if BOARD_HAS_TOUCH
    /* 5b. Explore Zoom Slider Overlay (hidden unless Explore active) */
    s_zoom_slider_overlay = lv_obj_create(s_screen_nav);
    init_fullscreen_transparent_obj(s_zoom_slider_overlay);
    lv_obj_add_flag(s_zoom_slider_overlay, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_event_cb(s_zoom_slider_overlay, zoom_slider_draw_event_cb, LV_EVENT_DRAW_MAIN, NULL);
#endif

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

    /* NAV REC indicator badge (hidden when idle) */
    s_nav_rec_box = lv_obj_create(s_screen_nav);
    lv_obj_set_size(s_nav_rec_box, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_style_bg_opa(s_nav_rec_box, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_nav_rec_box, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_nav_rec_box, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_column(s_nav_rec_box, HUD_SCALE(4), LV_PART_MAIN);
    lv_obj_set_flex_flow(s_nav_rec_box, LV_FLEX_FLOW_ROW);
    lv_obj_set_flex_align(s_nav_rec_box, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_remove_flag(s_nav_rec_box, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_nav_rec_box, LV_OBJ_FLAG_HIDDEN);
    lv_obj_align(s_nav_rec_box, LV_ALIGN_TOP_MID, 0, (HUD_H * 18) / 100);

    int32_t rec_sz = HUD_SCALE(8);
    if (rec_sz < 6) {
        rec_sz = 6;
    }
    s_nav_rec_dot = lv_obj_create(s_nav_rec_box);
    lv_obj_set_size(s_nav_rec_dot, rec_sz, rec_sz);
    lv_obj_set_style_radius(s_nav_rec_dot, LV_RADIUS_CIRCLE, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_nav_rec_dot, lv_color_hex(0xEF4444U), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_nav_rec_dot, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_nav_rec_dot, 0, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_nav_rec_dot, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_nav_rec_dot, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);

    if (HUD_MIN_DIM >= 180) {
        lv_obj_t *rec_lbl = lv_label_create(s_nav_rec_box);
        lv_obj_set_style_text_font(rec_lbl, LV_FONT_DEFAULT, LV_PART_MAIN);
        lv_obj_set_style_text_color(rec_lbl, lv_color_hex(0xCBD5E1U), LV_PART_MAIN);
        lv_label_set_text_static(rec_lbl, "REC");
    }

    /* Unified Edge Ring on lv_layer_top() (visible on NAV & Dash, non-clickable) */
    lv_obj_t *top_layer = lv_display_get_layer_top(lv_display_get_default());
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    int32_t arc_w = HUD_SCALE(5);
    if (arc_w < 2) {
        arc_w = 2;
    }
    s_edge_arc = lv_arc_create(top_layer);
    lv_obj_set_size(s_edge_arc, HUD_W, HUD_H);
    lv_obj_align(s_edge_arc, LV_ALIGN_CENTER, 0, 0);
    lv_arc_set_range(s_edge_arc, 0, 1000);
    lv_arc_set_rotation(s_edge_arc, 270);
    lv_arc_set_bg_angles(s_edge_arc, 0, 360);
    lv_arc_set_value(s_edge_arc, 0);
    lv_obj_set_style_bg_opa(s_edge_arc, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_arc_opa(s_edge_arc, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_arc_width(s_edge_arc, arc_w, LV_PART_INDICATOR);
    lv_obj_set_style_arc_color(s_edge_arc, lv_color_hex(s_themes[s_theme_idx].accent_hex), LV_PART_INDICATOR);
    lv_obj_set_style_arc_opa(s_edge_arc, LV_OPA_COVER, LV_PART_INDICATOR);
    lv_obj_set_style_opa(s_edge_arc, LV_OPA_TRANSP, LV_PART_KNOB);
    lv_obj_set_style_pad_all(s_edge_arc, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_edge_arc, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_edge_arc, LV_OBJ_FLAG_HIDDEN);
#else
    int32_t edge_w = HUD_SCALE(4);
    if (edge_w < 2) {
        edge_w = 2;
    }
    s_edge_border = lv_obj_create(top_layer);
    lv_obj_set_pos(s_edge_border, 0, 0);
    lv_obj_set_size(s_edge_border, HUD_W, HUD_H);
    lv_obj_set_style_radius(s_edge_border, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_edge_border, LV_OPA_TRANSP, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_edge_border, edge_w, LV_PART_MAIN);
    lv_obj_set_style_border_color(s_edge_border, lv_color_hex(s_themes[s_theme_idx].accent_hex), LV_PART_MAIN);
    lv_obj_set_style_border_opa(s_edge_border, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_edge_border, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_edge_border, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_edge_border, LV_OBJ_FLAG_HIDDEN);

    s_edge_bar = lv_obj_create(top_layer);
    lv_obj_set_pos(s_edge_bar, 0, 0);
    lv_obj_set_size(s_edge_bar, 0, edge_w);
    lv_obj_set_style_radius(s_edge_bar, 0, LV_PART_MAIN);
    lv_obj_set_style_border_width(s_edge_bar, 0, LV_PART_MAIN);
    lv_obj_set_style_bg_color(s_edge_bar, lv_color_hex(s_themes[s_theme_idx].accent_hex), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_edge_bar, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_edge_bar, 0, LV_PART_MAIN);
    lv_obj_remove_flag(s_edge_bar, LV_OBJ_FLAG_SCROLLABLE | LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_flag(s_edge_bar, LV_OBJ_FLAG_HIDDEN);
#endif

    /* Static-lifetime timers (created once, paused until needed) */
    s_toast_timer = lv_timer_create(toast_timer_cb, HUD_TOAST_DURATION_MS, NULL);
    if (s_toast_timer != NULL) {
        lv_timer_pause(s_toast_timer);
    }
    s_look_ahead_timer = lv_timer_create(look_ahead_timer_cb, HUD_LOOKAHEAD_TIMEOUT_MS, NULL);
    if (s_look_ahead_timer != NULL) {
        lv_timer_pause(s_look_ahead_timer);
    }
    s_la_anim_timer = lv_timer_create(la_anim_timer_cb, 33, NULL);
    if (s_la_anim_timer != NULL) {
        lv_timer_pause(s_la_anim_timer);
    }
    s_compass_smooth_timer = lv_timer_create(compass_smooth_timer_cb, 33, NULL);
    if (s_compass_smooth_timer != NULL) {
        lv_timer_pause(s_compass_smooth_timer);
    }
#if !HUD_ANIM_ENABLED
    s_edge_flash_timer = lv_timer_create(edge_flash_timer_cb, 350U, NULL);
    if (s_edge_flash_timer != NULL) {
        lv_timer_pause(s_edge_flash_timer);
    }
#endif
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
    s_look_ahead_active = false;
    s_route_hint_idx = 0U;
    s_la_target_m = 0.0f;
    s_la_cur_m = 0.0f;
    s_la_remaining_m = 0.0f;
    s_disp_scale_100 = 200.0f;
    s_target_scale_100 = 200.0f;
    s_pan_east_m = 0.0f;
    s_pan_north_m = 0.0f;
    s_has_eff_cam = false;
    s_eff_cam_lat_e7 = 0;
    s_eff_cam_lng_e7 = 0;
    s_eff_cam_heading_deg = 0.0f;
    s_route_is_approach_leadin = false;
    s_active_screen = HUD_SCREEN_STANDBY;
    s_nav_mode = ARAHIN_NAV_MODE_ROUTE;
    s_compass_dest_bearing = 0U;
    s_compass_dest_dist_m = 0U;
    s_toast_active = false;
    s_toast_buf[0] = '\0';
    s_off_route_active = false;
    s_off_route_before_start = false;
    s_off_route_dist_m = 0U;
    s_rec_state = 0U;
    s_edge_progress_permille = 0U;
    s_edge_color_id = HUD_EDGE_COLOR_THEME;
    s_edge_flashing = false;
    s_rider_y_240 = 168U;
    s_tbt_height_pct = 22U;
    s_arrow_size_base = 14U;
    s_show_ghost_roads = true;
    s_is_3d = true;
    s_tilt_deg = 45U;
    s_heading_deg = 0U;
    s_disp_heading_deg = 0.0f;
    s_route_count = 0U;
    clear_route_segs_locked();
    s_has_prev_route_bbox = false;
    s_has_prev_ghost_bbox = false;
    s_has_prev_compass_ray_bbox = false;
    s_last_tbt_active = false;
    s_last_tbt_opcode = 0xFFU;
    s_last_tbt_dist_m = 0xFFFFU;
    s_last_turn_now = false;
    s_last_lane_mask = 0xFFU;
    s_last_road_name[0] = '\0';
    s_last_map_store_gen = map_store_get_generation();
    s_has_last_map_pose = false;
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    s_pre_flat_is_3d = true;
    s_pre_flat_tilt_deg = 45U;
#endif
    hud_flat_map_set_enabled(false);
    hud_screen_options_set_engine_label(false);
    hud_screen_options_set_zoom_label(200U);
    s_perf_window_us = 0;
    s_perf_ble_frames = 0U;
    s_perf_draw_frames = 0U;
    s_perf_draw_us_acc = 0U;

    build_hud_scene(root);
    set_screen_locked(HUD_SCREEN_STANDBY);
    hud_screen_standby_play_boot_anim();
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
        if (gps_hal_is_present()) {
            /* Hold on Standby opens Standalone HUD; once active, swipes cycle NAV <-> DASH <-> OPTIONS without bouncing back to Standby. */
            if (s_active_screen == HUD_SCREEN_STANDBY) {
                set_screen_locked(HUD_SCREEN_NAV);
            } else {
                int cur = (int)s_active_screen;
                int next = (cur + delta) % 3;
                if (next < 0) {
                    next += 3;
                }
                set_screen_locked((hud_screen_t)next);
            }
        } else {
            /* Non-GPS board offline: Standby hold opens Options */
            if (s_active_screen == HUD_SCREEN_STANDBY) {
                set_screen_locked(HUD_SCREEN_OPTIONS);
            }
        }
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
        route_store_clear();
        s_route_hint_idx = 0U;
        s_route_is_approach_leadin = false;
        s_has_eff_cam = false;
        s_has_last_map_pose = false;
        s_has_disp_pose = false;
        if (!gps_hal_is_present()) {
            hud_flat_map_set_enabled(false);
            hud_screen_options_set_engine_label(false);
        }
        s_route_count = 0U;
        clear_route_segs_locked();
        s_has_prev_route_bbox = false;
        if (s_route_overlay != NULL) {
            lv_obj_invalidate(s_route_overlay);
        }
        s_ghost_count = 0U;
        s_has_prev_ghost_bbox = false;
        if (s_ghost_overlay != NULL) {
            lv_obj_invalidate(s_ghost_overlay);
        }
        s_disp_heading_deg = (float)s_heading_deg;
        s_has_prev_compass_ray_bbox = false;
        if (s_compass_smooth_timer != NULL) {
            lv_timer_pause(s_compass_smooth_timer);
        }
        exit_look_ahead_locked();
        if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
            set_standby_dock_locked();
        }
        if (s_active_screen != HUD_SCREEN_OPTIONS) {
            set_screen_locked(HUD_SCREEN_STANDBY);
        }
        hud_screen_standby_set_qr_visible(false);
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
#ifdef CONFIG_ARAHIN_DEV_METRICS
    taskENTER_CRITICAL(&s_dev_perf_mux);
    s_dev_ble_frames++;
    taskEXIT_CRITICAL(&s_dev_perf_mux);
#endif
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

    /* 2. Unified Bottom TBT Dock */
    if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
        s_tbt_data_active = nav->tbt.active;
        if (nav->tbt.active) {
            if (!s_last_tbt_active) {
                if (s_dist_label != NULL) {
                    lv_obj_remove_flag(s_dist_label, LV_OBJ_FLAG_HIDDEN);
                }
                if (s_road_label != NULL) {
                    lv_obj_set_style_text_color(s_road_label, lv_color_hex(HUD_COLOR_WHITE), LV_PART_MAIN);
                }
            }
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

    bool log_perf = false;
    double perf_ble_hz = 0.0;
    double perf_draw_hz = 0.0;
    unsigned long perf_avg_us = 0UL;

    int64_t now_us = esp_timer_get_time();
    if (s_perf_window_us == 0) {
        s_perf_window_us = now_us;
    } else {
        int64_t elapsed_us = now_us - s_perf_window_us;
        if (elapsed_us >= 2000000LL) {
            double elapsed_s = (double)elapsed_us / 1000000.0;
            perf_ble_hz = (double)s_perf_ble_frames / elapsed_s;
            perf_draw_hz = (double)s_perf_draw_frames / elapsed_s;
            perf_avg_us = (s_perf_draw_frames > 0U)
                ? (unsigned long)(s_perf_draw_us_acc / (uint64_t)s_perf_draw_frames)
                : 0UL;
            log_perf = true;
            s_perf_window_us = now_us;
            s_perf_ble_frames = 0U;
            s_perf_draw_frames = 0U;
            s_perf_draw_us_acc = 0U;
        }
    }

    lvgl_port_unlock();

    if (log_perf) {
        ESP_LOGI(TAG, "PERF: ble=%.1fHz draw=%.1fHz route_cb=%luus",
                 perf_ble_hz, perf_draw_hz, perf_avg_us);
    }
}

void hud_ui_update_telemetry(const arahin_telemetry_sync_t *tel)
{
    if (!s_initialized || tel == NULL || !lvgl_port_lock(0)) {
        return;
    }

    hud_screen_dash_update_telemetry(tel);
    lvgl_port_unlock();
}

void hud_ui_set_nav_mode(uint8_t nav_mode, uint16_t dest_bearing_deg, uint16_t dest_dist_m, const char *dest_name)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    uint8_t normalized_mode = (nav_mode == ARAHIN_NAV_MODE_COMPASS)
        ? ARAHIN_NAV_MODE_COMPASS
        : ARAHIN_NAV_MODE_ROUTE;
    dest_bearing_deg %= 360U;

    bool mode_changed = (s_nav_mode != normalized_mode);
    int32_t brg_diff = (int32_t)dest_bearing_deg - (int32_t)s_compass_dest_bearing;
    if (brg_diff > 180) { brg_diff -= 360; } else if (brg_diff < -180) { brg_diff += 360; }
    bool brg_changed = (brg_diff >= 2 || brg_diff <= -2);
    bool dist_changed = (s_compass_dest_dist_m != dest_dist_m);
    const char *next_name = (dest_name != NULL) ? dest_name : "";
    bool name_changed = (strncmp(s_compass_dest_name, next_name, sizeof(s_compass_dest_name)) != 0);

    s_nav_mode = normalized_mode;
    s_compass_dest_bearing = dest_bearing_deg;
    s_compass_dest_dist_m = dest_dist_m;
    if (name_changed) {
        snprintf(s_compass_dest_name, sizeof(s_compass_dest_name), "%s", next_name);
    }

    if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
        if (s_look_ahead_active || s_la_cur_m > 0.5f || s_la_target_m > 0.5f) {
            exit_look_ahead_locked();
        }
        if (mode_changed) {
            clear_route_segs_locked();
            if (s_route_overlay != NULL) {
                lv_obj_add_flag(s_route_overlay, LV_OBJ_FLAG_HIDDEN);
            }
            if (s_ghost_overlay != NULL) {
                lv_obj_add_flag(s_ghost_overlay, LV_OBJ_FLAG_HIDDEN);
            }
            if (s_compass_overlay != NULL) {
                lv_obj_remove_flag(s_compass_overlay, LV_OBJ_FLAG_HIDDEN);
            }
            s_last_tbt_active = false;
            s_disp_heading_deg = (float)s_heading_deg;
            s_has_prev_compass_ray_bbox = false;
            if (s_compass_overlay != NULL) {
                lv_obj_invalidate(s_compass_overlay);
            }
        } else if (brg_changed || dist_changed) {
            invalidate_compass_ray_locked();
        }
        if (mode_changed || dist_changed || name_changed) {
            update_compass_dock_locked();
        }
    } else {
        if (s_compass_smooth_timer != NULL) {
            lv_timer_pause(s_compass_smooth_timer);
        }
        s_disp_heading_deg = (float)s_heading_deg;
        s_has_prev_compass_ray_bbox = false;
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
            rebuild_route_draw_cache_locked();
            set_standby_dock_locked();
        }
    }

    if (mode_changed) {
        project_local_route_locked();
        if (s_flat_map_overlay != NULL &&
            s_nav_mode != ARAHIN_NAV_MODE_COMPASS && s_active_screen == HUD_SCREEN_NAV) {
            lv_obj_invalidate(s_flat_map_overlay);
        }
    }

    update_compass_positions_locked();
    lvgl_port_unlock();
}

bool hud_ui_is_compass_mode(void)
{
    return (s_nav_mode == ARAHIN_NAV_MODE_COMPASS);
}

bool hud_ui_has_route(void)
{
    return route_store_has_nav_route();
}

void hud_ui_on_route_updated(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    s_route_hint_idx = 0U;
    if (!route_store_has_nav_route()) {
        s_la_target_m = 0.0f;
        s_la_cur_m = 0.0f;
        s_la_remaining_m = 0.0f;
        if (!hud_ui_can_explore() && s_look_ahead_active) {
            exit_look_ahead_locked();
        }
    }
    project_local_route_locked();
    if (s_flat_map_overlay != NULL && hud_flat_map_is_enabled() &&
        s_active_screen == HUD_SCREEN_NAV && s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
        lv_obj_invalidate(s_flat_map_overlay);
    }
    lvgl_port_unlock();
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

    if (theme_id < ARAHIN_THEME_WHITE || theme_id > ARAHIN_THEME_GTA6_PINK) {
        return;
    }

    if (!lvgl_port_lock(0)) {
        return;
    }

    uint8_t idx = (uint8_t)(theme_id - ARAHIN_THEME_WHITE);
    s_theme_idx = (idx < HUD_THEME_COUNT) ? idx : 0U;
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
    if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
        rebuild_route_draw_cache_locked();
    }
    if (hud_flat_map_is_enabled() && s_flat_map_overlay != NULL &&
        s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
        lv_obj_invalidate(s_flat_map_overlay);
    }
    apply_theme_locked();

    lvgl_port_unlock();
}

static void invalidate_horizon_strip_locked(void)
{
    if ((s_ticks_overlay != NULL) && !s_look_ahead_active &&
        s_is_3d && (s_tilt_deg > 0U) && (s_horizon_y > 0)) {
        int32_t y1 = s_horizon_y - HUD_SCALE(14);
        int32_t y2 = s_horizon_y + ((HUD_H * 4) / 100) + HUD_SCALE(6);
        if (y1 < 0) {
            y1 = 0;
        }
        if (y2 >= HUD_H) {
            y2 = HUD_H - 1;
        }
        if (y1 <= y2) {
            lv_area_t strip = {
                .x1 = 0,
                .y1 = y1,
                .x2 = HUD_W - 1,
                .y2 = y2,
            };
            lv_obj_invalidate_area(s_ticks_overlay, &strip);
        }
    }
}

static void update_chevron_bank_locked(int32_t d_deg)
{
    float turn_bank = fmaxf(-0.26f, fminf(0.26f, (float)d_deg * 0.035f));
    float prev_bank = s_chevron_bank_rad;
    s_chevron_bank_rad += (turn_bank - s_chevron_bank_rad) * 0.35f;
    if (fabsf(s_chevron_bank_rad - prev_bank) > 0.015f && s_chevron_obj != NULL) {
        lv_obj_invalidate(s_chevron_obj);
    }
}

void hud_ui_set_view(uint8_t rider_y_240, uint8_t arrow_size_px, bool show_tbt, bool show_ghost, bool is_3d, uint16_t heading_deg, uint8_t tilt_deg, uint8_t tbt_height_pct)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (rider_y_240 < 60U) {
        rider_y_240 = 60U;
    } else if (rider_y_240 > 210U) {
        rider_y_240 = 210U;
    }
    if (arrow_size_px < 6U) {
        arrow_size_px = 6U;
    } else if (arrow_size_px > 28U) {
        arrow_size_px = 28U;
    }
    heading_deg %= 360U;
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    if (hud_flat_map_is_enabled()) {
        s_pre_flat_is_3d = is_3d;
        s_pre_flat_tilt_deg = !is_3d ? 0U : ((tilt_deg > 65U) ? 65U : tilt_deg);
        is_3d = false;
        tilt_deg = 0U;
    } else
#endif
    if (!is_3d) {
        tilt_deg = 0U;
    } else if (tilt_deg > 65U) {
        tilt_deg = 65U;
    }

    bool rider_y_changed = (s_rider_y_240 != rider_y_240);
    bool arrow_changed = (s_arrow_size_base != arrow_size_px);
    bool tbt_changed = (s_tbt_user_hidden != !show_tbt);
    uint8_t eff_tbt_pct = (tbt_height_pct >= 15U && tbt_height_pct <= 35U)
        ? tbt_height_pct
        : s_tbt_height_pct;
    bool tbt_height_changed = (s_tbt_height_pct != eff_tbt_pct);
    bool ghost_changed = (s_show_ghost_roads != show_ghost);
    bool is_3d_changed = (s_is_3d != is_3d);
    bool heading_changed = (s_heading_deg != heading_deg);
    bool tilt_changed = (s_tilt_deg != tilt_deg);

    int32_t d_deg = (int32_t)heading_deg - (int32_t)s_heading_deg;
    if (d_deg > 180) {
        d_deg -= 360;
    } else if (d_deg < -180) {
        d_deg += 360;
    }

    s_rider_y_240 = rider_y_240;
    s_arrow_size_base = arrow_size_px;
    s_show_ghost_roads = show_ghost;
    s_is_3d = is_3d;
    s_tilt_deg = tilt_deg;
    s_tbt_user_hidden = !show_tbt;
    s_tbt_height_pct = eff_tbt_pct;
    s_heading_deg = heading_deg;

    if (tbt_height_changed && s_tbt_dock != NULL) {
        int32_t dock_h = (HUD_H * (int32_t)s_tbt_height_pct) / 100;
        lv_obj_set_style_min_height(s_tbt_dock, dock_h, LV_PART_MAIN);
        lv_obj_set_height(s_tbt_dock, dock_h);
        lv_obj_align(s_tbt_dock, LV_ALIGN_BOTTOM_MID, 0, 0);
        lv_obj_update_layout(s_tbt_dock);
        if (s_level_cue_pill != NULL) {
            lv_obj_align_to(s_level_cue_pill, s_tbt_dock, LV_ALIGN_OUT_TOP_MID, 0, -HUD_SCALE(4));
        }
        lv_obj_invalidate(s_tbt_dock);
        if (s_flat_map_overlay != NULL && hud_flat_map_is_enabled()) {
            lv_obj_invalidate(s_flat_map_overlay);
        }
    }

    if (rider_y_changed || is_3d_changed || tilt_changed) {
        update_tilt_metrics_locked();
        if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
            rebuild_route_draw_cache_locked();
        }
        if (s_bg_overlay != NULL) {
            lv_obj_invalidate(s_bg_overlay);
        }
        project_local_route_locked();
    }

    if ((arrow_changed || rider_y_changed || is_3d_changed || tilt_changed) && s_chevron_obj != NULL) {
        int32_t rider_y_px = (HUD_H * (int32_t)s_rider_y_240) / 240;
        int32_t y_ofs = rider_y_px - HUD_CY;
        if (arrow_changed) {
            int32_t chevron_s = (((int32_t)s_arrow_size_base * HUD_MIN_DIM) + 140) / 280;
            if (chevron_s < 6) {
                chevron_s = 6;
            }
            int32_t chevron_box = ((chevron_s * 26) / 10) + HUD_SCALE(12);
            lv_obj_set_size(s_chevron_obj, chevron_box, chevron_box);
        }
        lv_obj_align(s_chevron_obj, LV_ALIGN_CENTER, 0, y_ofs);
        lv_obj_invalidate(s_chevron_obj);
    }

    if (is_3d_changed || tilt_changed) {
        update_compass_positions_locked();
        if (s_ticks_overlay != NULL) {
            lv_obj_invalidate(s_ticks_overlay);
        }
    } else if (heading_changed) {
        update_compass_positions_locked();
        invalidate_horizon_strip_locked();
    }

    if (heading_changed && s_is_3d && (s_tilt_deg > 0U)) {
        update_chevron_bank_locked(d_deg);
    }

    if ((ghost_changed || is_3d_changed || tilt_changed) && s_ghost_overlay != NULL) {
        lv_obj_invalidate(s_ghost_overlay);
    }
    if ((rider_y_changed || is_3d_changed || tilt_changed) && s_route_overlay != NULL) {
        lv_obj_invalidate(s_route_overlay);
    }
    if (s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
        s_disp_heading_deg = (float)s_heading_deg;
    } else if (s_compass_overlay != NULL) {
        if (rider_y_changed || is_3d_changed || tilt_changed) {
            s_disp_heading_deg = (float)s_heading_deg;
            s_has_prev_compass_ray_bbox = false;
            if (s_compass_smooth_timer != NULL) {
                lv_timer_pause(s_compass_smooth_timer);
            }
            lv_obj_invalidate(s_compass_overlay);
        } else if (heading_changed) {
            if (s_active_screen != HUD_SCREEN_NAV) {
                s_disp_heading_deg = (float)s_heading_deg;
                if (s_compass_smooth_timer != NULL) {
                    lv_timer_pause(s_compass_smooth_timer);
                }
            } else {
                float diff = shortest_angle_diff_deg((float)s_heading_deg, s_disp_heading_deg);
                if (fabsf(diff) > 0.25f) {
                    s_disp_heading_deg = fmodf(s_disp_heading_deg + (diff * 0.40f) + 360.0f, 360.0f);
                    invalidate_compass_ray_locked();
                    if (s_compass_smooth_timer != NULL) {
                        lv_timer_resume(s_compass_smooth_timer);
                    }
                } else {
                    s_disp_heading_deg = (float)s_heading_deg;
                    invalidate_compass_ray_locked();
                    if (s_compass_smooth_timer != NULL) {
                        lv_timer_pause(s_compass_smooth_timer);
                    }
                }
            }
        }
    }

    if (tbt_changed) {
        refresh_tbt_visibility_locked();
        sync_options_values_locked();
    }
    lvgl_port_unlock();
}

void hud_ui_update_imu_heading(uint16_t heading_deg)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (!s_initialized) {
        lvgl_port_unlock();
        return;
    }

    heading_deg %= 360U;
    if ((s_heading_deg == heading_deg) &&
        (!s_has_last_map_pose || (s_last_map_pose.heading_deg == heading_deg))) {
        lvgl_port_unlock();
        return;
    }

    int32_t d_deg = (int32_t)heading_deg - (int32_t)s_heading_deg;
    if (d_deg > 180) {
        d_deg -= 360;
    } else if (d_deg < -180) {
        d_deg += 360;
    }

    static int64_t s_last_imu_ui_us = 0;
    int64_t now_us = esp_timer_get_time();
    if ((now_us - s_last_imu_ui_us) < 33000LL) {
        lvgl_port_unlock();
        return;
    }
    s_last_imu_ui_us = now_us;
    s_heading_deg = heading_deg;

    update_compass_positions_locked();

    if (s_is_3d && (s_tilt_deg > 0U)) {
        update_chevron_bank_locked(d_deg);
        invalidate_horizon_strip_locked();
    }

    if (s_nav_mode == ARAHIN_NAV_MODE_COMPASS) {
        s_disp_heading_deg = (float)s_heading_deg;
        if (s_compass_smooth_timer != NULL) {
            lv_timer_pause(s_compass_smooth_timer);
        }
        if (s_active_screen == HUD_SCREEN_NAV) {
            invalidate_compass_ray_locked();
        }
    } else {
        s_disp_heading_deg = (float)s_heading_deg;
        if (s_has_last_map_pose) {
            s_last_map_pose.heading_deg = heading_deg;
            s_disp_map_heading_deg = (float)heading_deg;
            arahin_map_pose_t imu_pose = s_last_map_pose;
            if (s_has_disp_pose) {
                imu_pose.lat_e7 = (int32_t)llround(s_disp_lat_e7);
                imu_pose.lng_e7 = (int32_t)llround(s_disp_lng_e7);
            }
            hud_flat_map_set_pose(&imu_pose);
        }
        project_local_route_locked();
        if (s_active_screen == HUD_SCREEN_NAV) {
            if (hud_flat_map_is_enabled() && s_flat_map_overlay != NULL) {
                invalidate_map_band_locked(s_flat_map_overlay);
            } else if (s_show_ghost_roads && s_ghost_overlay != NULL) {
                invalidate_map_band_locked(s_ghost_overlay);
            }
        }
    }

    lvgl_port_unlock();
}

static void invalidate_map_layers_locked(void)
{
    if (s_bg_overlay != NULL) {
        lv_obj_invalidate(s_bg_overlay);
    }
    if (s_flat_map_overlay != NULL) {
        lv_obj_invalidate(s_flat_map_overlay);
    }
    if (s_ghost_overlay != NULL) {
        lv_obj_invalidate(s_ghost_overlay);
    }
    if (s_route_overlay != NULL) {
        lv_obj_invalidate(s_route_overlay);
    }
    if (s_ticks_overlay != NULL) {
        lv_obj_invalidate(s_ticks_overlay);
    }
    if (s_chevron_obj != NULL) {
        lv_obj_invalidate(s_chevron_obj);
    }
}

void hud_ui_update_map_pose(const arahin_map_pose_t *pose)
{
    if (!s_initialized || pose == NULL || !lvgl_port_lock(0)) {
        return;
    }

    bool prev_flat = hud_flat_map_is_enabled();
    bool was_has_pose = s_has_last_map_pose;
    bool pose_changed = !s_has_last_map_pose ||
                        (s_last_map_pose.lat_e7 != pose->lat_e7) ||
                        (s_last_map_pose.lng_e7 != pose->lng_e7) ||
                        (s_last_map_pose.heading_deg != pose->heading_deg) ||
                        (s_last_map_pose.scale_px_per_100m != pose->scale_px_per_100m) ||
                        (s_last_map_pose.flags != pose->flags);

    s_last_map_pose = *pose;
    s_has_last_map_pose = true;

    bool snap_pose = !s_has_disp_pose ||
                     (fabs((double)pose->lat_e7 - s_disp_lat_e7) > 20000.0) ||
                     (fabs((double)pose->lng_e7 - s_disp_lng_e7) > 20000.0);
    if (snap_pose) {
        s_disp_lat_e7 = (double)pose->lat_e7;
        s_disp_lng_e7 = (double)pose->lng_e7;
        s_disp_map_heading_deg = (float)pose->heading_deg;
        s_has_disp_pose = true;
        hud_flat_map_set_pose(pose);
    } else {
        arahin_map_pose_t disp_pose = *pose;
        disp_pose.lat_e7 = (int32_t)llround(s_disp_lat_e7);
        disp_pose.lng_e7 = (int32_t)llround(s_disp_lng_e7);
        disp_pose.heading_deg = (uint16_t)(((int32_t)lroundf(s_disp_map_heading_deg) % 360 + 360) % 360);
        hud_flat_map_set_pose(&disp_pose);
        if (s_la_anim_timer != NULL) {
            lv_timer_resume(s_la_anim_timer);
        }
    }

    uint16_t clamped_scale = clamp_scale_100(pose->scale_px_per_100m);
    if (!s_look_ahead_active && esp_timer_get_time() >= s_local_zoom_hold_until_us) {
        s_target_scale_100 = (float)clamped_scale;
        if (!was_has_pose) {
            s_disp_scale_100 = s_target_scale_100;
        } else if (fabsf(s_target_scale_100 - s_disp_scale_100) > 1.5f) {
            if (s_la_anim_timer != NULL) {
                lv_timer_resume(s_la_anim_timer);
            }
        }
        hud_screen_options_set_zoom_label((uint16_t)lroundf(s_target_scale_100));
    }

    bool next_flat = hud_flat_map_is_enabled();
    bool flat_changed = (next_flat != prev_flat);
    bool flat_2d_enforced = false;

    if (!next_flat && !route_store_has_nav_route() && s_look_ahead_active) {
        exit_look_ahead_locked();
    }

#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    bool next_mono_flat = (pose->flags & ARAHIN_MAP_FLAG_FLAT_MAP) != 0U;
    if (next_mono_flat) {
        if (s_is_3d || s_tilt_deg != 0U) {
            s_pre_flat_is_3d = s_is_3d;
            s_pre_flat_tilt_deg = s_tilt_deg;
            s_is_3d = false;
            s_tilt_deg = 0U;
            update_tilt_metrics_locked();
            if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
                rebuild_route_draw_cache_locked();
            }
            flat_2d_enforced = true;
        }
    } else if (prev_flat) {
        if (s_is_3d != s_pre_flat_is_3d || s_tilt_deg != s_pre_flat_tilt_deg) {
            s_is_3d = s_pre_flat_is_3d;
            s_tilt_deg = s_pre_flat_tilt_deg;
            update_tilt_metrics_locked();
            if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
                rebuild_route_draw_cache_locked();
            }
            flat_2d_enforced = true;
        }
    }
#else
    (void)prev_flat;
#endif

    if (flat_changed) {
        hud_screen_options_set_engine_label(next_flat);
    }
    if (flat_2d_enforced || flat_changed) {
        update_compass_positions_locked();
    }

    uint32_t gen = map_store_get_generation();
    bool gen_changed = (gen != s_last_map_store_gen);
    if (gen_changed) {
        s_last_map_store_gen = gen;
    }

    if (flat_2d_enforced) {
        invalidate_map_layers_locked();
    } else if (pose_changed || gen_changed || flat_changed) {
        if (s_active_screen == HUD_SCREEN_NAV && s_nav_mode != ARAHIN_NAV_MODE_COMPASS) {
            if (next_flat && s_flat_map_overlay != NULL) {
                invalidate_map_band_locked(s_flat_map_overlay);
            } else if (!next_flat && s_show_ghost_roads && s_ghost_overlay != NULL) {
                invalidate_map_band_locked(s_ghost_overlay);
            }
        }
    }

    project_local_route_locked();

    lvgl_port_unlock();
}

void hud_ui_toggle_map_engine(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (!map_store_is_ready()) {
        hud_screen_options_set_engine_label(false);
        lvgl_port_unlock();
        hud_ui_show_toast("NO MAP");
        return;
    }

    bool next = !hud_flat_map_is_enabled();
    hud_flat_map_set_enabled(next);

#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    if (next) {
        if (s_is_3d || s_tilt_deg != 0U) {
            s_pre_flat_is_3d = s_is_3d;
            s_pre_flat_tilt_deg = s_tilt_deg;
        }
        s_is_3d = false;
        s_tilt_deg = 0U;
    } else {
        s_is_3d = s_pre_flat_is_3d;
        s_tilt_deg = s_pre_flat_tilt_deg;
    }
#endif

    update_tilt_metrics_locked();
    if (!next && !route_store_has_nav_route() && s_look_ahead_active) {
        exit_look_ahead_locked();
    }
    if (s_nav_mode == ARAHIN_NAV_MODE_ROUTE) {
        rebuild_route_draw_cache_locked();
    }
    project_local_route_locked();
    update_compass_positions_locked();
    invalidate_map_layers_locked();
    hud_screen_options_set_engine_label(next);

    lvgl_port_unlock();
    hud_ui_show_toast(next ? "ROAD MAP" : "MINIMAL");
}

bool hud_ui_is_flat_map_enabled(void)
{
    return hud_flat_map_is_enabled();
}

bool hud_ui_can_explore(void)
{
    return (s_nav_mode != ARAHIN_NAV_MODE_COMPASS) &&
           (route_store_has_nav_route() || (hud_flat_map_is_enabled() && s_has_last_map_pose));
}

void hud_ui_set_look_ahead_mode(bool active)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (active && !hud_ui_can_explore()) {
        lvgl_port_unlock();
        return;
    }

    if (!active) {
        exit_look_ahead_locked();
        project_local_route_locked();
        if (hud_flat_map_is_enabled() && s_flat_map_overlay != NULL) {
            lv_obj_invalidate(s_flat_map_overlay);
        }
    } else {
        s_look_ahead_active = true;
        if (s_look_ahead_timer != NULL) {
            lv_timer_reset(s_look_ahead_timer);
            lv_timer_resume(s_look_ahead_timer);
        }
        refresh_look_ahead_visuals_locked();
        refresh_status_pill_locked();
        if (!route_store_has_nav_route()) {
            project_local_route_locked();
        }
    }

    lvgl_port_unlock();
}

bool hud_ui_is_look_ahead_active(void)
{
    return s_look_ahead_active;
}

void hud_ui_scrub_look_ahead(int dir, uint16_t drag_px)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (dir == 0 || s_nav_mode == ARAHIN_NAV_MODE_COMPASS || !route_store_has_nav_route()) {
        lvgl_port_unlock();
        return;
    }

    float scale_px_per_m = ((float)get_disp_scale_100_clamped() / 100.0f) *
                           ((float)HUD_MIN_DIM / 240.0f);
    float denom = (scale_px_per_m > 0.2f) ? scale_px_per_m : 0.2f;
    float step_m = ((float)drag_px / denom) * 1.4f;
    if (step_m < 15.0f) {
        step_m = 15.0f;
    } else if (step_m > 250.0f) {
        step_m = 250.0f;
    }

    float max_m = (s_la_remaining_m > 5000.0f) ? s_la_remaining_m : 5000.0f;
    s_la_target_m += (dir > 0) ? step_m : -step_m;
    if (s_la_target_m < 0.0f) {
        s_la_target_m = 0.0f;
    } else if (s_la_target_m > max_m) {
        s_la_target_m = max_m;
    }

    if (s_look_ahead_timer != NULL) {
        lv_timer_reset(s_look_ahead_timer);
        lv_timer_resume(s_look_ahead_timer);
    }
    if (s_la_anim_timer != NULL) {
        lv_timer_resume(s_la_anim_timer);
    }

    lvgl_port_unlock();
}

void hud_ui_explore_pan(int16_t dx_px, int16_t dy_px)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (!s_look_ahead_active) {
        lvgl_port_unlock();
        return;
    }

    if (s_look_ahead_timer != NULL) {
        lv_timer_reset(s_look_ahead_timer);
        lv_timer_resume(s_look_ahead_timer);
    }

    float scale_px_per_m = ((float)get_disp_scale_100_clamped() / 100.0f) *
                           ((float)HUD_MIN_DIM / 240.0f);
    float denom = (scale_px_per_m > 0.2f) ? scale_px_per_m : 0.2f;

    if (route_store_has_nav_route()) {
        if (dy_px != 0) {
            float step_m = (-(float)dy_px / denom) * 1.4f;
            float max_m = (s_la_remaining_m > 5000.0f) ? s_la_remaining_m : 5000.0f;
            s_la_target_m += step_m;
            if (s_la_target_m < 0.0f) {
                s_la_target_m = 0.0f;
            } else if (s_la_target_m > max_m) {
                s_la_target_m = max_m;
            }
            if (s_la_anim_timer != NULL) {
                lv_timer_resume(s_la_anim_timer);
            }
        }
    } else if (hud_flat_map_is_enabled() && s_has_last_map_pose) {
        float rot_rad = (float)(s_last_map_pose.heading_deg % 360U) * ((float)M_PI / 180.0f);
        float cos_h = cosf(rot_rad);
        float sin_h = sinf(rot_rad);

        float d_cam_x_m = -(float)dx_px / denom;
        float d_cam_y_m =  (float)dy_px / denom;
        s_pan_east_m  += (d_cam_x_m * cos_h) + (d_cam_y_m * sin_h);
        s_pan_north_m += (-d_cam_x_m * sin_h) + (d_cam_y_m * cos_h);

        float dist_sq = (s_pan_east_m * s_pan_east_m) + (s_pan_north_m * s_pan_north_m);
        if (dist_sq > (1500.0f * 1500.0f)) {
            float inv = 1500.0f / sqrtf(dist_sq);
            s_pan_east_m *= inv;
            s_pan_north_m *= inv;
        }

        apply_pan_offset_locked(s_last_map_pose.lat_e7, s_last_map_pose.lng_e7,
                                &s_eff_cam_lat_e7, &s_eff_cam_lng_e7);
        s_eff_cam_heading_deg = (float)s_last_map_pose.heading_deg;
        s_has_eff_cam = true;

        if (s_flat_map_overlay != NULL &&
            s_nav_mode != ARAHIN_NAV_MODE_COMPASS && s_active_screen == HUD_SCREEN_NAV) {
            lv_obj_invalidate(s_flat_map_overlay);
        }
    }

    lvgl_port_unlock();
}

void hud_ui_explore_set_zoom_norm(uint16_t norm_0_1000, bool dragging)
{
    (void)dragging;

    if (!s_initialized || !lvgl_port_lock(30)) {
        return;
    }

    uint16_t n = (norm_0_1000 > 1000U) ? 1000U : norm_0_1000;
    uint16_t scale_100 = (uint16_t)(HUD_SCALE_MIN_100 +
        (((uint32_t)n * (HUD_SCALE_MAX_100 - HUD_SCALE_MIN_100) + 500U) / 1000U));

    s_target_scale_100 = (float)scale_100;
    s_disp_scale_100 = (float)scale_100;
    s_local_zoom_hold_until_us = esp_timer_get_time() + 1800000LL;

    if (s_look_ahead_active && s_look_ahead_timer != NULL) {
        lv_timer_reset(s_look_ahead_timer);
        lv_timer_resume(s_look_ahead_timer);
    }

    hud_screen_options_set_zoom_label(scale_100);
    project_local_route_locked();
    if (hud_flat_map_is_enabled() && s_flat_map_overlay != NULL &&
        s_nav_mode != ARAHIN_NAV_MODE_COMPASS && s_active_screen == HUD_SCREEN_NAV) {
        invalidate_map_band_locked(s_flat_map_overlay);
    }
#if BOARD_HAS_TOUCH
    invalidate_zoom_slider_locked();
#endif

    lvgl_port_unlock();
}

uint16_t hud_ui_step_zoom(void)
{
    static const uint16_t k_zoom_presets[] = { 100U, 150U, 200U, 300U, 400U };

    if (!s_initialized || !lvgl_port_lock(0)) {
        return hud_ui_get_scale_100();
    }

    uint16_t curr = clamp_scale_100((uint16_t)lroundf(s_target_scale_100));
    uint16_t chosen = k_zoom_presets[0];
    for (size_t i = 0U; i < (sizeof(k_zoom_presets) / sizeof(k_zoom_presets[0])); i++) {
        if (k_zoom_presets[i] > curr) {
            chosen = k_zoom_presets[i];
            break;
        }
    }

    s_target_scale_100 = (float)chosen;
    if (s_la_anim_timer != NULL) {
        lv_timer_resume(s_la_anim_timer);
    }
    hud_screen_options_set_zoom_label(chosen);

    lvgl_port_unlock();
    return chosen;
}

uint16_t hud_ui_get_scale_100(void)
{
    return clamp_scale_100((uint16_t)lroundf(s_target_scale_100));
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

uint8_t hud_ui_get_theme_id(void)
{
    uint8_t id = 1U;
    if (s_initialized && lvgl_port_lock(20)) {
        id = (uint8_t)(s_theme_idx + 1U);
        lvgl_port_unlock();
    } else {
        id = (uint8_t)(s_theme_idx + 1U);
    }
    return id;
}

const char *hud_ui_get_theme_name(void)
{
    return s_themes[s_theme_idx].short_name;
}

bool hud_ui_is_tbt_visible(void)
{
    return !s_tbt_user_hidden;
}

void hud_ui_standby_toggle_qr(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    hud_screen_standby_toggle_qr();
    lvgl_port_unlock();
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

void hud_ui_set_dimmed(bool dimmed)
{
    if (!s_initialized || (s_is_dimmed == dimmed)) {
        return;
    }
    if (!lvgl_port_lock(0)) {
        return;
    }

    s_is_dimmed = dimmed;

    lv_opa_t sec_opa = dimmed ? LV_OPA_20 : LV_OPA_COVER;
    lv_opa_t dock_opa = dimmed ? LV_OPA_40 : LV_OPA_COVER;
    lv_opa_t pri_opa = dimmed ? LV_OPA_80 : LV_OPA_COVER;

    /* Nav screen progressive AOD-style hierarchy */
    if (s_bezel_ring != NULL) {
        lv_obj_set_style_opa(s_bezel_ring, sec_opa, LV_PART_MAIN);
    }
    if (s_bg_overlay != NULL) {
        lv_obj_set_style_opa(s_bg_overlay, sec_opa, LV_PART_MAIN);
    }
    if (s_flat_map_overlay != NULL) {
        lv_obj_set_style_opa(s_flat_map_overlay, sec_opa, LV_PART_MAIN);
    }
    if (s_ticks_overlay != NULL) {
        lv_obj_set_style_opa(s_ticks_overlay, sec_opa, LV_PART_MAIN);
    }
    if (s_ghost_overlay != NULL) {
        lv_obj_set_style_opa(s_ghost_overlay, sec_opa, LV_PART_MAIN);
    }
    if (s_status_pill != NULL) {
        lv_obj_set_style_opa(s_status_pill, sec_opa, LV_PART_MAIN);
    }
    if (s_tbt_dock != NULL) {
        lv_obj_set_style_opa(s_tbt_dock, dock_opa, LV_PART_MAIN);
    }
    if (s_route_overlay != NULL) {
        lv_obj_set_style_opa(s_route_overlay, pri_opa, LV_PART_MAIN);
    }
    if (s_compass_overlay != NULL) {
        lv_obj_set_style_opa(s_compass_overlay, pri_opa, LV_PART_MAIN);
    }
    if (s_chevron_obj != NULL) {
        lv_obj_set_style_opa(s_chevron_obj, pri_opa, LV_PART_MAIN);
    }

    hud_screen_standby_set_dimmed(dimmed);
    hud_screen_dash_set_dimmed(dimmed);
    hud_screen_options_set_dimmed(dimmed);

    lvgl_port_unlock();
}

void hud_ui_play_wake_anim(void)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (s_active_screen == HUD_SCREEN_NAV) {
        play_hud_enter_anim_locked();
    } else if (s_active_screen == HUD_SCREEN_STANDBY) {
        hud_screen_standby_play_boot_anim();
    }

    lvgl_port_unlock();
}

void hud_ui_edge_flash(uint8_t color_id)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    lv_color_t col = lv_color_hex(edge_color_hex_locked(color_id));
    s_edge_flashing = true;

#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
    if (s_edge_arc != NULL) {
#if HUD_ANIM_ENABLED
        lv_anim_delete(s_edge_arc, edge_flash_opa_cb);
#endif
        lv_obj_set_style_arc_color(s_edge_arc, col, LV_PART_INDICATOR);
        lv_obj_set_style_arc_opa(s_edge_arc, LV_OPA_COVER, LV_PART_INDICATOR);
        lv_arc_set_value(s_edge_arc, 1000);
        lv_obj_remove_flag(s_edge_arc, LV_OBJ_FLAG_HIDDEN);
#if HUD_ANIM_ENABLED
        lv_anim_t a;
        lv_anim_init(&a);
        lv_anim_set_var(&a, s_edge_arc);
        lv_anim_set_exec_cb(&a, edge_flash_opa_cb);
        lv_anim_set_values(&a, LV_OPA_COVER, LV_OPA_TRANSP);
        lv_anim_set_duration(&a, 450U);
        lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
        lv_anim_set_ready_cb(&a, edge_flash_ready_cb);
        lv_anim_start(&a);
#else
        if (s_edge_flash_timer != NULL) {
            lv_timer_reset(s_edge_flash_timer);
            lv_timer_resume(s_edge_flash_timer);
        }
#endif
    }
#else
    if (s_edge_border != NULL) {
#if HUD_ANIM_ENABLED
        lv_anim_delete(s_edge_border, edge_flash_opa_cb);
#endif
        lv_obj_set_style_border_color(s_edge_border, col, LV_PART_MAIN);
        lv_obj_set_style_border_opa(s_edge_border, LV_OPA_COVER, LV_PART_MAIN);
        lv_obj_remove_flag(s_edge_border, LV_OBJ_FLAG_HIDDEN);
#if HUD_ANIM_ENABLED
        lv_anim_t a;
        lv_anim_init(&a);
        lv_anim_set_var(&a, s_edge_border);
        lv_anim_set_exec_cb(&a, edge_flash_opa_cb);
        lv_anim_set_values(&a, LV_OPA_COVER, LV_OPA_TRANSP);
        lv_anim_set_duration(&a, 450U);
        lv_anim_set_path_cb(&a, lv_anim_path_ease_out);
        lv_anim_set_ready_cb(&a, edge_flash_ready_cb);
        lv_anim_start(&a);
#else
        if (s_edge_flash_timer != NULL) {
            lv_timer_reset(s_edge_flash_timer);
            lv_timer_resume(s_edge_flash_timer);
        }
#endif
    }
#endif

    lvgl_port_unlock();
}

void hud_ui_edge_set_progress(uint16_t permille_0_1000, uint8_t color_id)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (permille_0_1000 > 1000U) {
        permille_0_1000 = 1000U;
    }

    if (permille_0_1000 == s_edge_progress_permille &&
        color_id == s_edge_color_id &&
        !s_edge_flashing) {
        lvgl_port_unlock();
        return;
    }

    s_edge_progress_permille = permille_0_1000;
    s_edge_color_id = color_id;

    if (permille_0_1000 == 0U) {
        if (!s_edge_flashing) {
            edge_apply_progress_locked();
        }
    } else {
        s_edge_flashing = false;
#if HUD_ANIM_ENABLED
#if BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE
        if (s_edge_arc != NULL) {
            lv_anim_delete(s_edge_arc, edge_flash_opa_cb);
        }
#else
        if (s_edge_border != NULL) {
            lv_anim_delete(s_edge_border, edge_flash_opa_cb);
        }
#endif
#else
        if (s_edge_flash_timer != NULL) {
            lv_timer_pause(s_edge_flash_timer);
        }
#endif
        edge_apply_progress_locked();
    }

    lvgl_port_unlock();
}

void hud_ui_set_recording(uint8_t rec_state)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (s_rec_state == rec_state) {
        lvgl_port_unlock();
        return;
    }

    s_rec_state = rec_state;
    nav_apply_recording_locked(rec_state);
    hud_screen_dash_set_recording(rec_state);

    lvgl_port_unlock();
}

void hud_ui_set_auto_reroute(bool auto_mode)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    hud_screen_options_set_reroute_label(auto_mode);

    lvgl_port_unlock();
}

void hud_ui_set_off_route(bool active, bool is_before_start, uint32_t dist_m)
{
    if (!s_initialized || !lvgl_port_lock(0)) {
        return;
    }

    if (s_off_route_active == active &&
        s_off_route_before_start == is_before_start &&
        s_off_route_dist_m == dist_m) {
        lvgl_port_unlock();
        return;
    }

    s_off_route_active = active;
    s_off_route_before_start = is_before_start;
    s_off_route_dist_m = dist_m;
    refresh_status_pill_locked();

    lvgl_port_unlock();
}

#ifdef CONFIG_ARAHIN_DEV_METRICS
void hud_ui_take_perf_metrics(uint32_t *out_ble_frames, uint32_t *out_draw_frames, uint32_t *out_draw_cb_us_avg)
{
    uint32_t ble_frames;
    uint32_t draw_frames;
    uint64_t draw_us_acc;

    taskENTER_CRITICAL(&s_dev_perf_mux);
    ble_frames = s_dev_ble_frames;
    draw_frames = s_dev_draw_frames;
    draw_us_acc = s_dev_draw_us_acc;
    s_dev_ble_frames = 0U;
    s_dev_draw_frames = 0U;
    s_dev_draw_us_acc = 0U;
    taskEXIT_CRITICAL(&s_dev_perf_mux);

    if (out_ble_frames != NULL) {
        *out_ble_frames = ble_frames;
    }
    if (out_draw_frames != NULL) {
        *out_draw_frames = draw_frames;
    }
    if (out_draw_cb_us_avg != NULL) {
        *out_draw_cb_us_avg = (draw_frames > 0U)
            ? (uint32_t)(draw_us_acc / (uint64_t)draw_frames)
            : 0U;
    }
}
#endif
