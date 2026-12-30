#include "hud_ui_internal.h"

#include <math.h>
#include <stddef.h>
#include <stdlib.h>

#include "board_config.h"
#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
#include "esp_heap_caps.h"
#endif
#include "map_store.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define AKT_DEG_TO_RAD       ((float)M_PI / 180.0f)
#define AKT_E7_TO_DEG        1e-7f
#define AKT_E7_TO_METERS     1.1132e-2f
#define AKT_MAX_POLY_PTS     64U
#define AKT_CLIP_MARGIN_PX   8
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
#define AKT_MAX_LAND_TRIS    512U
#define AKT_MAX_LAND_RAILS   256U
typedef struct {
    int16_t x0, y0, x1, y1, x2, y2;
    int16_t min_y, max_y;
    uint8_t kind; /* AKT_LAND_KIND_WATER or AKT_LAND_KIND_PARK */
} flat_land_tri_t;

typedef struct {
    int16_t x0, y0, x1, y1;
    int16_t min_y, max_y;
} flat_land_rail_t;

#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
static flat_land_tri_t *s_land_tris = NULL;
static flat_land_rail_t *s_land_rails = NULL;
#else
static flat_land_tri_t s_land_tris[AKT_MAX_LAND_TRIS];
static flat_land_rail_t s_land_rails[AKT_MAX_LAND_RAILS];
#endif
static uint32_t s_land_tri_count = 0U;
static uint32_t s_land_rail_count = 0U;
#endif

typedef struct {
    bool     has_pose;
    int32_t  lat_e7;
    int32_t  lng_e7;
    uint16_t heading_deg;
    uint16_t scale_px_per_100m;
    bool     flat_map_enabled;
    bool     last_any_tile_cached;
    uint32_t last_store_gen;
} flat_map_state_t;

static flat_map_state_t s_fm = {
    .has_pose = false,
    .lat_e7 = 0,
    .lng_e7 = 0,
    .heading_deg = 0U,
    .scale_px_per_100m = 120U,
    .flat_map_enabled = true,
    .last_any_tile_cached = false,
    .last_store_gen = 0U,
};

/* Single shared 4KB tile buffer: zero stack overflow, zero heap alloc */
static uint8_t s_draw_tile_buf[AKT_MAX_TILE_BYTES];

#define MAP_SEG_FLAG_CONT    0x80U

typedef struct {
    int16_t x0, y0, x1, y1;
    int16_t min_y, max_y;
    uint8_t tier;   /* bits 0..1: tier 0..2, bit 7: MAP_SEG_FLAG_CONT */
    uint8_t elev;   /* ROAD_ELEV_TUNNEL=0, GROUND=1, BRIDGE=2, UPPER=3 */
    uint8_t width;
    lv_opa_t opa;
} flat_map_seg_t;

typedef struct {
    int32_t  cam_lat_e7;
    int32_t  cam_lng_e7;
    uint16_t cam_heading_deg;
    uint16_t scale_px_per_100m;
    int32_t  disp_w;
    int32_t  disp_h;
    int32_t  rider_y_px;
    bool     is_3d;
    uint8_t  tilt_deg;
    int32_t  horizon_y;
    int32_t  route_width_px;
    uint32_t store_gen;
} flat_map_cache_key_t;

#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
static flat_map_seg_t *s_map_segs = NULL;
static uint16_t *s_sorted_idx = NULL;
#else
static flat_map_seg_t s_map_segs[BOARD_MAP_MAX_SEGMENTS];
static uint16_t s_sorted_idx[BOARD_MAP_MAX_SEGMENTS];
#endif
static uint32_t s_map_seg_count = 0U;
static uint32_t s_bucket_start[12];
static uint32_t s_bucket_end[12];
static uint32_t s_elev_start[4];
static uint32_t s_elev_end[4];
static int16_t s_elev_min_y[4];
static int16_t s_elev_max_y[4];
static bool s_has_elev[4] = { false, false, false, false };
static bool s_cache_valid = false;
static flat_map_cache_key_t s_cache_key;

static inline int32_t clamp_i32(int32_t v, int32_t lo, int32_t hi)
{
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static inline int16_t clamp_seg_i16(int32_t v)
{
    if (v < -16384) {
        return -16384;
    }
    if (v > 16384) {
        return 16384;
    }
    return (int16_t)v;
}

static bool cache_key_matches(const flat_map_cache_key_t *a, const flat_map_cache_key_t *b)
{
    return (a->cam_lat_e7 == b->cam_lat_e7) &&
           (a->cam_lng_e7 == b->cam_lng_e7) &&
           (a->cam_heading_deg == b->cam_heading_deg) &&
           (a->scale_px_per_100m == b->scale_px_per_100m) &&
           (a->disp_w == b->disp_w) &&
           (a->disp_h == b->disp_h) &&
           (a->rider_y_px == b->rider_y_px) &&
           (a->is_3d == b->is_3d) &&
           (a->tilt_deg == b->tilt_deg) &&
           (a->horizon_y == b->horizon_y) &&
           (a->route_width_px == b->route_width_px) &&
           (a->store_gen == b->store_gen);
}

typedef struct {
    int32_t disp_w;
    int32_t disp_h;
    int32_t rider_y_px;
    int32_t cam_lat_e7;
    int32_t cam_lng_e7;
    float   cos_lat;
    float   cos_h;
    float   sin_h;
    float   scale_px_per_m;
    bool    is_3d;
    float   sin_tilt;
    float   cos_tilt_half;
    int32_t horizon_y;
} flat_map_proj_t;

static inline void project_vertex(const flat_map_proj_t *p,
                                  int32_t tx, int32_t ty,
                                  uint16_t qx, uint16_t qy,
                                  int32_t *out_sx, int32_t *out_sy,
                                  float *out_dy)
{
    int32_t v_lat_e7 = (ty * 50000) + (int32_t)(((int64_t)qy * 50000) / AKT_COORD_MAX);
    int32_t v_lng_e7 = (tx * 50000) + (int32_t)(((int64_t)qx * 50000) / AKT_COORD_MAX);

    float east_m = (float)((int64_t)v_lng_e7 - (int64_t)p->cam_lng_e7) * AKT_E7_TO_METERS * p->cos_lat;
    float north_m = (float)((int64_t)v_lat_e7 - (int64_t)p->cam_lat_e7) * AKT_E7_TO_METERS;

    float dx = (east_m * p->cos_h) - (north_m * p->sin_h);
    float dy = (east_m * p->sin_h) + (north_m * p->cos_h);

    if (out_dy != NULL) {
        *out_dy = dy;
    }

    float cx = (float)(p->disp_w / 2);
    float sx;
    float sy;
    if (p->is_3d) {
        if (dy >= 0.0f) {
            float depth = 1.0f + ((dy / 40.0f) * p->sin_tilt);
            sx = cx + ((dx * p->scale_px_per_m) / depth);
            sy = (float)p->rider_y_px - ((dy * p->scale_px_per_m * p->cos_tilt_half) / depth);
        } else {
            sx = cx + (dx * p->scale_px_per_m);
            sy = (float)p->rider_y_px - (dy * p->scale_px_per_m * (1.0f - (0.25f * p->sin_tilt)));
        }
    } else {
        sx = cx + (dx * p->scale_px_per_m);
        sy = (float)p->rider_y_px - (dy * p->scale_px_per_m);
    }

    *out_sx = (int32_t)(sx >= 0.0f ? (sx + 0.5f) : (sx - 0.5f));
    *out_sy = (int32_t)(sy >= 0.0f ? (sy + 0.5f) : (sy - 0.5f));
}

static void skip_akt_tier(const uint8_t *buf, size_t tile_len, size_t *cursor,
                          uint16_t poly_count, bool has_elev, bool has_lanes, bool coord_u16)
{
    const size_t pt_bytes = coord_u16 ? 4U : 2U;
    for (uint16_t i = 0U; i < poly_count; i++) {
        if (*cursor >= tile_len) return;
        uint8_t raw = buf[(*cursor)++];
        uint8_t pt_count = has_elev ? (uint8_t)(raw & 0x3FU) : raw;
        if (has_lanes) {
            if (*cursor >= tile_len) return;
            (*cursor)++;
        }
        size_t need = (size_t)pt_count * pt_bytes;
        if ((*cursor + need) > tile_len) return;
        *cursor += need;
    }
}

#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
static void ensure_land_buffers(void)
{
#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    if (s_land_tris == NULL) {
        s_land_tris = (flat_land_tri_t *)heap_caps_malloc(
            sizeof(flat_land_tri_t) * AKT_MAX_LAND_TRIS, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    }
    if (s_land_rails == NULL) {
        s_land_rails = (flat_land_rail_t *)heap_caps_malloc(
            sizeof(flat_land_rail_t) * AKT_MAX_LAND_RAILS, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    }
#endif
}

static void append_akt_land(const uint8_t *buf, size_t tile_len, size_t *cursor,
                            int32_t tx, int32_t ty, const flat_map_proj_t *proj)
{
    ensure_land_buffers();
#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    if (s_land_tris == NULL || s_land_rails == NULL) return;
#endif
    if ((*cursor + 2U) > tile_len) return;
    uint16_t land_count = (uint16_t)(buf[*cursor] | ((uint16_t)buf[*cursor + 1U] << 8U));
    *cursor += 2U;

    const int32_t horizon_y = proj->horizon_y;
    int32_t px_arr[AKT_MAX_POLY_PTS];
    int32_t py_arr[AKT_MAX_POLY_PTS];

    for (uint16_t i = 0U; i < land_count; i++) {
        if (*cursor >= tile_len) return;
        uint8_t meta = buf[(*cursor)++];
        uint8_t pt_count = (uint8_t)(meta & 0x3FU);
        uint8_t kind = (uint8_t)((meta >> 6U) & 0x03U);
        if (pt_count < 2U || pt_count > AKT_MAX_POLY_PTS) return;
        size_t need = (size_t)pt_count * 4U;
        if ((*cursor + need) > tile_len) return;

        bool any_visible = false;
        for (uint8_t p = 0U; p < pt_count; p++) {
            uint16_t qx = (uint16_t)(buf[*cursor] | ((uint16_t)buf[*cursor + 1U] << 8U));
            uint16_t qy = (uint16_t)(buf[*cursor + 2U] | ((uint16_t)buf[*cursor + 3U] << 8U));
            *cursor += 4U;
            float dy_dummy = 0.0f;
            project_vertex(proj, tx, ty, qx, qy, &px_arr[p], &py_arr[p], &dy_dummy);
            if (proj->is_3d && py_arr[p] < horizon_y) {
                py_arr[p] = horizon_y;
            }
            if (px_arr[p] >= -AKT_CLIP_MARGIN_PX && px_arr[p] <= (proj->disp_w + AKT_CLIP_MARGIN_PX) &&
                py_arr[p] >= -AKT_CLIP_MARGIN_PX && py_arr[p] <= (proj->disp_h + AKT_CLIP_MARGIN_PX)) {
                any_visible = true;
            }
        }
        if (!any_visible) continue;

        if (kind == AKT_LAND_KIND_RAIL) {
            for (uint8_t p = 1U; p < pt_count; p++) {
                if (s_land_rail_count >= AKT_MAX_LAND_RAILS) break;
                int32_t y0 = py_arr[p - 1U];
                int32_t y1 = py_arr[p];
                if (proj->is_3d && y0 <= horizon_y && y1 <= horizon_y) continue;
                int16_t lo = (int16_t)((y0 < y1) ? y0 : y1);
                int16_t hi = (int16_t)((y0 > y1) ? y0 : y1);
                flat_land_rail_t *r = &s_land_rails[s_land_rail_count++];
                r->x0 = clamp_seg_i16(px_arr[p - 1U]);
                r->y0 = clamp_seg_i16(y0);
                r->x1 = clamp_seg_i16(px_arr[p]);
                r->y1 = clamp_seg_i16(y1);
                r->min_y = (int16_t)(lo - 2);
                r->max_y = (int16_t)(hi + 2);
            }
        } else if (pt_count >= 3U) {
            /* Fast O(n) convexity test: convex polygons fan directly, concave use zero-heap ear-clipping */
            int64_t area2 = 0;
            bool is_convex = true;
            int8_t turn_sign = 0;
            for (uint8_t p = 0U; p < pt_count; p++) {
                uint8_t q = (uint8_t)((p + 1U) % pt_count);
                uint8_t r = (uint8_t)((p + 2U) % pt_count);
                area2 += ((int64_t)px_arr[p] * (int64_t)py_arr[q]) -
                         ((int64_t)px_arr[q] * (int64_t)py_arr[p]);
                if (is_convex) {
                    int64_t c = ((int64_t)(px_arr[q] - px_arr[p]) * (int64_t)(py_arr[r] - py_arr[q])) -
                                ((int64_t)(py_arr[q] - py_arr[p]) * (int64_t)(px_arr[r] - px_arr[q]));
                    if (c != 0) {
                        int8_t s = (c > 0) ? 1 : -1;
                        if (turn_sign == 0) {
                            turn_sign = s;
                        } else if (s != turn_sign) {
                            is_convex = false;
                        }
                    }
                }
            }
            if (area2 < 8 && area2 > -8) continue;

            if (is_convex) {
                int16_t x0 = clamp_seg_i16(px_arr[0]);
                int16_t y0 = clamp_seg_i16(py_arr[0]);
                for (uint8_t p = 1U; p < (uint8_t)(pt_count - 1U); p++) {
                    if (s_land_tri_count >= AKT_MAX_LAND_TRIS) break;
                    int16_t x1 = clamp_seg_i16(px_arr[p]);
                    int16_t y1 = clamp_seg_i16(py_arr[p]);
                    int16_t x2 = clamp_seg_i16(px_arr[p + 1U]);
                    int16_t y2 = clamp_seg_i16(py_arr[p + 1U]);
                    int16_t lo = y0;
                    if (y1 < lo) lo = y1;
                    if (y2 < lo) lo = y2;
                    int16_t hi = y0;
                    if (y1 > hi) hi = y1;
                    if (y2 > hi) hi = y2;
                    if (proj->is_3d && hi <= horizon_y) continue;
                    int32_t cross = ((int32_t)(x1 - x0) * (int32_t)(y2 - y0)) -
                                    ((int32_t)(y1 - y0) * (int32_t)(x2 - x0));
                    if (cross > -8 && cross < 8) continue;
                    flat_land_tri_t *tri = &s_land_tris[s_land_tri_count++];
                    tri->x0 = x0; tri->y0 = y0;
                    tri->x1 = x1; tri->y1 = y1;
                    tri->x2 = x2; tri->y2 = y2;
                    tri->min_y = lo;
                    tri->max_y = hi;
                    tri->kind = kind;
                }
                continue;
            }

            bool ccw = (area2 > 0);

            uint8_t rem[AKT_MAX_POLY_PTS];
            uint8_t rem_n = pt_count;
            for (uint8_t p = 0U; p < pt_count; p++) {
                rem[p] = p;
            }

            uint16_t guard = (uint16_t)pt_count * 2U;
            while (rem_n >= 3U && guard-- > 0U && s_land_tri_count < AKT_MAX_LAND_TRIS) {
                bool clipped_ear = false;
                for (uint8_t r = 0U; r < rem_n; r++) {
                    uint8_t i0 = rem[(r + rem_n - 1U) % rem_n];
                    uint8_t i1 = rem[r];
                    uint8_t i2 = rem[(r + 1U) % rem_n];
                    int32_t ax = px_arr[i0], ay = py_arr[i0];
                    int32_t bx = px_arr[i1], by = py_arr[i1];
                    int32_t cx = px_arr[i2], cy = py_arr[i2];
                    int64_t cross = ((int64_t)(bx - ax) * (int64_t)(cy - ay)) -
                                    ((int64_t)(by - ay) * (int64_t)(cx - ax));
                    if (ccw ? (cross <= 0) : (cross >= 0)) continue;

                    bool has_inside = false;
                    for (uint8_t k = 0U; k < rem_n; k++) {
                        uint8_t ik = rem[k];
                        if (ik == i0 || ik == i1 || ik == i2) continue;
                        int32_t px = px_arr[ik], py = py_arr[ik];
                        int64_t c1 = ((int64_t)(bx - ax) * (int64_t)(py - ay)) - ((int64_t)(by - ay) * (int64_t)(px - ax));
                        int64_t c2 = ((int64_t)(cx - bx) * (int64_t)(py - by)) - ((int64_t)(cy - by) * (int64_t)(px - bx));
                        int64_t c3 = ((int64_t)(ax - cx) * (int64_t)(py - cy)) - ((int64_t)(ay - cy) * (int64_t)(px - cx));
                        if (ccw ? (c1 >= 0 && c2 >= 0 && c3 >= 0) : (c1 <= 0 && c2 <= 0 && c3 <= 0)) {
                            has_inside = true;
                            break;
                        }
                    }
                    if (has_inside) continue;

                    int16_t x0 = clamp_seg_i16(ax), y0 = clamp_seg_i16(ay);
                    int16_t x1 = clamp_seg_i16(bx), y1 = clamp_seg_i16(by);
                    int16_t x2 = clamp_seg_i16(cx), y2 = clamp_seg_i16(cy);
                    int16_t lo = y0;
                    if (y1 < lo) lo = y1;
                    if (y2 < lo) lo = y2;
                    int16_t hi = y0;
                    if (y1 > hi) hi = y1;
                    if (y2 > hi) hi = y2;
                    if (!(proj->is_3d && hi <= horizon_y) && (cross > 8 || cross < -8)) {
                        flat_land_tri_t *tri = &s_land_tris[s_land_tri_count++];
                        tri->x0 = x0; tri->y0 = y0;
                        tri->x1 = x1; tri->y1 = y1;
                        tri->x2 = x2; tri->y2 = y2;
                        tri->min_y = lo;
                        tri->max_y = hi;
                        tri->kind = kind;
                    }

                    for (uint8_t k = r; k < (uint8_t)(rem_n - 1U); k++) {
                        rem[k] = rem[k + 1U];
                    }
                    rem_n--;
                    clipped_ear = true;
                    break;
                }
                if (!clipped_ear) break;
            }
        }
    }
}
#endif

static bool append_akt_tier_segs(const uint8_t *buf, size_t tile_len,
                                 size_t *cursor, uint16_t poly_count,
                                 int32_t tx, int32_t ty,
                                 const flat_map_proj_t *proj,
                                 uint8_t tier, int32_t base_width,
                                 lv_opa_t base_opa, uint32_t *seg_count,
                                 bool is_minor_tier, bool has_elev,
                                 bool has_lanes, bool coord_u16)
{
    const int32_t horizon_y = proj->horizon_y;
    int32_t denom = proj->rider_y_px - horizon_y;
    if (denom < 1) {
        denom = 1;
    }
    const size_t pt_bytes = coord_u16 ? 4U : 2U;

    for (uint16_t i = 0U; i < poly_count; i++) {
        if (*cursor >= tile_len) {
            return false;
        }
        uint8_t raw_byte = buf[(*cursor)++];
        uint8_t pt_count;
        uint8_t elev;
        if (has_elev) {
            pt_count = (uint8_t)(raw_byte & 0x3FU);
            elev = akt_wire_to_elev((uint8_t)((raw_byte >> 6U) & 0x03U));
        } else {
            pt_count = raw_byte;
            elev = ROAD_ELEV_GROUND;
        }
        uint8_t lanes = 0U;
        if (has_lanes) {
            if (*cursor >= tile_len) {
                return false;
            }
            lanes = (uint8_t)(buf[(*cursor)++] & 0x0FU);
        }
        if (pt_count < 2U || pt_count > AKT_MAX_POLY_PTS) {
            return false;
        }
        if ((*cursor + ((size_t)pt_count * pt_bytes)) > tile_len) {
            return false;
        }

        int32_t poly_width = base_width;
        if (lanes > 0U && base_width > 1) {
            int32_t default_lanes = (tier == 0U) ? 3 : ((tier == 1U) ? 2 : 1);
            poly_width = (base_width * (int32_t)lanes + (default_lanes / 2)) / default_lanes;
            int32_t min_w = (base_width > 2) ? 2 : 1;
            int32_t max_w = base_width * 2;
            if (poly_width < min_w) poly_width = min_w;
            if (poly_width > max_w) poly_width = max_w;
        }
        int32_t w_min = ((poly_width * 45) + 50) / 100;
        if (w_min < 1) {
            w_min = 1;
        }

        int32_t x0 = 0;
        int32_t y0 = 0;
        float dy0 = 0.0f;
        uint16_t qx0;
        uint16_t qy0;
        if (coord_u16) {
            qx0 = (uint16_t)(buf[*cursor] | ((uint16_t)buf[*cursor + 1U] << 8U));
            qy0 = (uint16_t)(buf[*cursor + 2U] | ((uint16_t)buf[*cursor + 3U] << 8U));
            *cursor += 4U;
        } else {
            qx0 = (uint16_t)((uint32_t)buf[*cursor] * 257U);
            qy0 = (uint16_t)((uint32_t)buf[*cursor + 1U] * 257U);
            *cursor += 2U;
        }
        project_vertex(proj, tx, ty, qx0, qy0, &x0, &y0, &dy0);

        bool prev_emitted = false;
        for (uint8_t p = 1U; p < pt_count; p++) {
            int32_t x1 = 0;
            int32_t y1 = 0;
            float dy1 = 0.0f;
            uint16_t qx;
            uint16_t qy;
            if (coord_u16) {
                qx = (uint16_t)(buf[*cursor] | ((uint16_t)buf[*cursor + 1U] << 8U));
                qy = (uint16_t)(buf[*cursor + 2U] | ((uint16_t)buf[*cursor + 3U] << 8U));
                *cursor += 4U;
            } else {
                qx = (uint16_t)((uint32_t)buf[*cursor] * 257U);
                qy = (uint16_t)((uint32_t)buf[*cursor + 1U] * 257U);
                *cursor += 2U;
            }
            project_vertex(proj, tx, ty, qx, qy, &x1, &y1, &dy1);

            bool draw_seg = true;
            lv_opa_t seg_opa = base_opa;
            int32_t seg_width = poly_width;
            int32_t cx0 = x0;
            int32_t cy0 = y0;
            int32_t cx1 = x1;
            int32_t cy1 = y1;

            if (proj->is_3d) {
                if ((cy0 <= horizon_y && cy1 <= horizon_y) ||
                    (is_minor_tier && dy0 > 150.0f && dy1 > 150.0f)) {
                    draw_seg = false;
                } else if (cy0 < horizon_y || cy1 < horizon_y) {
                    int32_t seg_dy = cy1 - cy0;
                    if (seg_dy != 0) {
                        int32_t hx = cx0 + (int32_t)(((int64_t)(cx1 - cx0) * (int64_t)(horizon_y - cy0)) / (int64_t)seg_dy);
                        if (cy0 < horizon_y) {
                            cx0 = hx;
                            cy0 = horizon_y;
                        } else {
                            cx1 = hx;
                            cy1 = horizon_y;
                        }
                    } else {
                        draw_seg = false;
                    }
                }
            }

            if (draw_seg) {
                int32_t min_x = (cx0 < cx1) ? cx0 : cx1;
                int32_t max_x = (cx0 > cx1) ? cx0 : cx1;
                int32_t min_y = (cy0 < cy1) ? cy0 : cy1;
                int32_t max_y = (cy0 > cy1) ? cy0 : cy1;

                if (max_x < -AKT_CLIP_MARGIN_PX || min_x > (proj->disp_w + AKT_CLIP_MARGIN_PX) ||
                    max_y < -AKT_CLIP_MARGIN_PX || min_y > (proj->disp_h + AKT_CLIP_MARGIN_PX)) {
                    draw_seg = false;
                }
            }

            if (draw_seg && proj->is_3d) {
                int32_t mid_y = (cy0 + cy1) / 2;
                if (poly_width > 1) {
                    int32_t dy_span = clamp_i32(mid_y - horizon_y, 0, denom);
                    seg_width = clamp_i32(w_min + (((poly_width - w_min) * dy_span) / denom),
                                          1, poly_width);
                }
            }

            if (draw_seg) {
                if (seg_width < 1) {
                    seg_width = 1;
                }
                int16_t sx0 = clamp_seg_i16(cx0);
                int16_t sy0 = clamp_seg_i16(cy0);
                int16_t sx1 = clamp_seg_i16(cx1);
                int16_t sy1 = clamp_seg_i16(cy1);
                int16_t y_lo = (sy0 < sy1) ? sy0 : sy1;
                int16_t y_hi = (sy0 > sy1) ? sy0 : sy1;

                flat_map_seg_t *seg = &s_map_segs[(*seg_count)++];
                seg->x0 = sx0;
                seg->y0 = sy0;
                seg->x1 = sx1;
                seg->y1 = sy1;
                seg->min_y = (int16_t)(y_lo - (int16_t)seg_width - 1);
                seg->max_y = (int16_t)(y_hi + (int16_t)seg_width + 1);
                seg->tier = (uint8_t)(tier | (prev_emitted ? MAP_SEG_FLAG_CONT : 0U));
                seg->elev = elev;
                seg->width = (uint8_t)seg_width;
                seg->opa = seg_opa;
                prev_emitted = true;

                if (*seg_count >= (uint32_t)BOARD_MAP_MAX_SEGMENTS) {
                    return false;
                }
            } else {
                prev_emitted = false;
            }

            x0 = x1;
            y0 = y1;
            dy0 = dy1;
        }
    }

    return true;
}

void hud_flat_map_set_pose(const arahin_map_pose_t *pose)
{
    if (pose == NULL) {
        return;
    }

    s_fm.has_pose = true;
    s_fm.lat_e7 = pose->lat_e7;
    s_fm.lng_e7 = pose->lng_e7;
    s_fm.heading_deg = (uint16_t)(pose->heading_deg % 360U);
    s_fm.scale_px_per_100m = (pose->scale_px_per_100m > 0U) ? pose->scale_px_per_100m : 100U;
    s_fm.flat_map_enabled = (pose->flags & ARAHIN_MAP_FLAG_FLAT_MAP) != 0U;

    if (!s_fm.flat_map_enabled) {
        s_fm.last_any_tile_cached = false;
        s_cache_valid = false;
        s_map_seg_count = 0U;
    }
}

void hud_flat_map_set_enabled(bool enabled)
{
    s_fm.flat_map_enabled = enabled;
    if (!enabled) {
        s_fm.last_any_tile_cached = false;
        s_cache_valid = false;
        s_map_seg_count = 0U;
    }
}

bool hud_flat_map_is_enabled(void)
{
    return s_fm.flat_map_enabled;
}

bool hud_flat_map_has_cached_tiles_here(void)
{
    return s_fm.flat_map_enabled && s_fm.has_pose && s_fm.last_any_tile_cached;
}

void hud_flat_map_prepare_at(int32_t disp_w, int32_t disp_h,
                             int32_t rider_y_px, int32_t cam_lat_e7, int32_t cam_lng_e7,
                             uint16_t cam_heading_deg, uint16_t scale_px_per_100m,
                             bool is_3d, uint8_t tilt_deg, int32_t horizon_y,
                             int32_t route_width_px)
{
    if (!s_fm.flat_map_enabled || !s_fm.has_pose || !map_store_is_ready()) {
        s_fm.last_any_tile_cached = false;
        s_cache_valid = false;
        s_map_seg_count = 0U;
        return;
    }
    if (disp_w <= 0 || disp_h <= 0) {
        return;
    }

#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    if (s_map_segs == NULL) {
        size_t seg_bytes = sizeof(flat_map_seg_t) * (size_t)BOARD_MAP_MAX_SEGMENTS;
        /* Prefer internal SRAM for the hot per-strip segment table when compact (<=16 KB) */
        if (seg_bytes <= 16384U) {
            s_map_segs = (flat_map_seg_t *)heap_caps_malloc(
                seg_bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
        }
        if (s_map_segs == NULL) {
            s_map_segs = (flat_map_seg_t *)heap_caps_malloc(
                seg_bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        }
        if (s_map_segs == NULL) {
            s_map_segs = (flat_map_seg_t *)malloc(seg_bytes);
        }
        if (s_map_segs == NULL) {
            s_fm.last_any_tile_cached = false;
            return;
        }
    }
    if (s_sorted_idx == NULL) {
        size_t idx_bytes = sizeof(uint16_t) * (size_t)BOARD_MAP_MAX_SEGMENTS;
        if (idx_bytes <= 4096U) {
            s_sorted_idx = (uint16_t *)heap_caps_malloc(
                idx_bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
        }
        if (s_sorted_idx == NULL) {
            s_sorted_idx = (uint16_t *)heap_caps_malloc(
                idx_bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        }
        if (s_sorted_idx == NULL) {
            s_sorted_idx = (uint16_t *)malloc(idx_bytes);
        }
        if (s_sorted_idx == NULL) {
            s_fm.last_any_tile_cached = false;
            return;
        }
    }
#endif

    uint16_t eff_scale_100 = (scale_px_per_100m > 0U) ? scale_px_per_100m : s_fm.scale_px_per_100m;
    uint16_t eff_heading = (uint16_t)(cam_heading_deg % 360U);
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    (void)is_3d;
    (void)tilt_deg;
    bool eff_3d = false;
#else
    bool eff_3d = is_3d && (tilt_deg > 0U);
#endif
    uint8_t eff_tilt = eff_3d ? tilt_deg : 0U;
    int32_t eff_horizon_y = eff_3d ? horizon_y : 0;
    bool draw_minor = (eff_scale_100 >= 90U);
    uint32_t store_gen = map_store_get_generation();

    flat_map_cache_key_t key = {
        .cam_lat_e7 = cam_lat_e7,
        .cam_lng_e7 = cam_lng_e7,
        .cam_heading_deg = eff_heading,
        .scale_px_per_100m = eff_scale_100,
        .disp_w = disp_w,
        .disp_h = disp_h,
        .rider_y_px = rider_y_px,
        .is_3d = eff_3d,
        .tilt_deg = eff_tilt,
        .horizon_y = eff_horizon_y,
        .route_width_px = route_width_px,
        .store_gen = store_gen,
    };

    if (!s_cache_valid || !cache_key_matches(&s_cache_key, &key)) {
        int32_t cx = 0;
        int32_t cy = 0;
        akt_latlng_to_tile(cam_lat_e7, cam_lng_e7, &cx, &cy);

        float cos_lat = cosf((float)cam_lat_e7 * AKT_E7_TO_DEG * AKT_DEG_TO_RAD);
        if (cos_lat < 0.01f) {
            cos_lat = 0.01f;
        }

        int32_t min_dim = (disp_w < disp_h) ? disp_w : disp_h;
        float scale_px_per_m = ((float)eff_scale_100 / 100.0f) * ((float)min_dim / 240.0f);
        float rot_rad = (float)eff_heading * AKT_DEG_TO_RAD;

        float sin_tilt = 0.0f;
        float cos_tilt_half = 1.0f;
        if (eff_3d) {
            float tilt_rad = (float)eff_tilt * AKT_DEG_TO_RAD;
            sin_tilt = sinf(tilt_rad);
            cos_tilt_half = cosf(tilt_rad * 0.5f);
        }

        flat_map_proj_t proj = {
            .disp_w = disp_w,
            .disp_h = disp_h,
            .rider_y_px = rider_y_px,
            .cam_lat_e7 = cam_lat_e7,
            .cam_lng_e7 = cam_lng_e7,
            .cos_lat = cos_lat,
            .cos_h = cosf(rot_rad),
            .sin_h = sinf(rot_rad),
            .scale_px_per_m = scale_px_per_m,
            .is_3d = eff_3d,
            .sin_tilt = sin_tilt,
            .cos_tilt_half = cos_tilt_half,
            .horizon_y = eff_horizon_y,
        };

#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
        int32_t w_tier0 = clamp_i32((route_width_px * 90 + 50) / 100, 1, 4);
        int32_t w_tier1 = clamp_i32((route_width_px * 70 + 50) / 100, 1, 3);
        int32_t w_tier2 = clamp_i32((route_width_px * 50 + 50) / 100, 1, 2);
#else
        int32_t w_tier0 = clamp_i32((route_width_px * 85 + 50) / 100, disp_w >= 360 ? 7 : 4, disp_w >= 360 ? 34 : 22);
        int32_t w_tier1 = clamp_i32((route_width_px * 65 + 50) / 100, disp_w >= 360 ? 5 : 3, disp_w >= 360 ? 26 : 16);
        int32_t w_tier2 = clamp_i32((route_width_px * 45 + 50) / 100, disp_w >= 360 ? 3 : 2, disp_w >= 360 ? 18 : 12);
#endif

        bool any_cached = false;
        uint32_t seg_count = 0U;
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
        s_land_tri_count = 0U;
        s_land_rail_count = 0U;
#endif
        s_has_elev[0] = false;
        s_has_elev[1] = false;
        s_has_elev[2] = false;
        s_has_elev[3] = false;

        for (int32_t dy = -1; dy <= 1; dy++) {
            for (int32_t dx = -1; dx <= 1; dx++) {
                int32_t tx = cx + dx;
                int32_t ty = cy + dy;
                size_t tile_len = 0U;
                if (!map_store_read_tile_copy(tx, ty, s_draw_tile_buf,
                                              sizeof(s_draw_tile_buf), &tile_len)) {
                    continue;
                }
                any_cached = true;

                if (seg_count >= (uint32_t)BOARD_MAP_MAX_SEGMENTS) {
                    continue;
                }

                akt_tile_header_t hdr;
                if (!akt_parse_header(s_draw_tile_buf, tile_len, &hdr)) {
                    continue;
                }

                bool has_elev = (hdr.flags & AKT_FLAG_HAS_ELEVATION) != 0U;
                bool has_lanes = (hdr.flags & AKT_FLAG_HAS_LANES) != 0U;
                bool coord_u16 = (hdr.flags & AKT_FLAG_COORD_U16) != 0U;
                size_t cursor = AKT_HEADER_BYTES;

                /* Strict Tier 0 -> Tier 1 -> Tier 2 order */
                if (!append_akt_tier_segs(s_draw_tile_buf, tile_len, &cursor,
                                          hdr.tier0_count, tx, ty, &proj,
                                          0U, w_tier0, LV_OPA_COVER, &seg_count, false,
                                          has_elev, has_lanes, coord_u16)) {
                    continue;
                }

                if (!append_akt_tier_segs(s_draw_tile_buf, tile_len, &cursor,
                                          hdr.tier1_count, tx, ty, &proj,
                                          1U, w_tier1, LV_OPA_COVER, &seg_count, false,
                                          has_elev, has_lanes, coord_u16)) {
                    continue;
                }

                if (draw_minor && hdr.tier2_count > 0U) {
                    (void)append_akt_tier_segs(s_draw_tile_buf, tile_len, &cursor,
                                               hdr.tier2_count, tx, ty, &proj,
                                               2U, w_tier2, LV_OPA_COVER, &seg_count, true,
                                               has_elev, has_lanes, coord_u16);
                } else if (hdr.tier2_count > 0U) {
                    skip_akt_tier(s_draw_tile_buf, tile_len, &cursor,
                                  hdr.tier2_count, has_elev, has_lanes, coord_u16);
                }
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
                if ((hdr.flags & AKT_FLAG_HAS_LAND) != 0U) {
                    append_akt_land(s_draw_tile_buf, tile_len, &cursor, tx, ty, &proj);
                }
#endif
            }
        }

        uint32_t counts[12] = { 0 };
        for (uint32_t e = 0U; e < 4U; e++) {
            s_elev_min_y[e] = 32767;
            s_elev_max_y[e] = -32768;
        }
        for (uint32_t i = 0U; i < seg_count; i++) {
            uint8_t e = s_map_segs[i].elev;
            uint8_t t = (uint8_t)(s_map_segs[i].tier & 0x03U);
            if (e < 4U && t < 3U) {
                uint32_t b = ((uint32_t)e * 3U) + (2U - (uint32_t)t);
                counts[b]++;
                if (s_map_segs[i].min_y < s_elev_min_y[e]) {
                    s_elev_min_y[e] = s_map_segs[i].min_y;
                }
                if (s_map_segs[i].max_y > s_elev_max_y[e]) {
                    s_elev_max_y[e] = s_map_segs[i].max_y;
                }
            }
        }

        uint32_t cursor[12];
        uint32_t running = 0U;
        for (uint32_t b = 0U; b < 12U; b++) {
            s_bucket_start[b] = running;
            cursor[b] = running;
            running += counts[b];
            s_bucket_end[b] = running;
        }

        for (uint32_t i = 0U; i < seg_count; i++) {
            uint8_t e = s_map_segs[i].elev;
            uint8_t t = (uint8_t)(s_map_segs[i].tier & 0x03U);
            if (e < 4U && t < 3U) {
                uint32_t b = ((uint32_t)e * 3U) + (2U - (uint32_t)t);
                s_sorted_idx[cursor[b]++] = (uint16_t)i;
            }
        }

        for (uint32_t e = 0U; e < 4U; e++) {
            s_elev_start[e] = s_bucket_start[e * 3U];
            s_elev_end[e] = s_bucket_end[(e * 3U) + 2U];
            s_has_elev[e] = (s_elev_end[e] > s_elev_start[e]);
        }

        s_map_seg_count = seg_count;
        s_fm.last_any_tile_cached = any_cached;
        s_fm.last_store_gen = store_gen;
        s_cache_key = key;
        s_cache_valid = true;
    }
}

bool hud_flat_map_has_elev(uint8_t elev)
{
    return s_cache_valid && (elev < 4U) && s_has_elev[elev];
}

bool hud_flat_map_has_elev_in_band(uint8_t elev, int32_t clip_y1, int32_t clip_y2)
{
    if (!s_cache_valid || elev >= 4U || !s_has_elev[elev]) {
        return false;
    }
    int32_t pad = (elev == ROAD_ELEV_BRIDGE || elev == ROAD_ELEV_UPPER) ? 2 : 0;
    return ((int32_t)s_elev_max_y[elev] + pad) >= clip_y1 &&
           ((int32_t)s_elev_min_y[elev] - pad) <= clip_y2;
}

void hud_flat_map_draw_land(lv_layer_t *layer)
{
#if BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT
    (void)layer;
    return;
#else
    if (layer == NULL || !s_cache_valid || (s_land_tri_count == 0U && s_land_rail_count == 0U)) {
        return;
    }
#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    if (s_land_tris == NULL || s_land_rails == NULL) {
        return;
    }
#endif
    const int32_t clip_y1 = layer->_clip_area.y1;
    const int32_t clip_y2 = layer->_clip_area.y2;

    if (s_land_tri_count > 0U) {
        lv_draw_triangle_dsc_t tdsc;
        lv_draw_triangle_dsc_init(&tdsc);
        tdsc.bg_opa = LV_OPA_COVER;
        const lv_color_t water_col = lv_color_hex(0x0D1F2DU);
        const lv_color_t park_col = lv_color_hex(0x0F1D14U);
        for (uint8_t pass = 0U; pass < 2U; pass++) {
            tdsc.bg_color = (pass == 0U) ? water_col : park_col;
            for (uint32_t i = 0U; i < s_land_tri_count; i++) {
                const flat_land_tri_t *tri = &s_land_tris[i];
                if (tri->kind != pass) continue;
                if ((int32_t)tri->max_y < clip_y1 || (int32_t)tri->min_y > clip_y2) continue;
                tdsc.p[0].x = (lv_value_precise_t)tri->x0;
                tdsc.p[0].y = (lv_value_precise_t)tri->y0;
                tdsc.p[1].x = (lv_value_precise_t)tri->x1;
                tdsc.p[1].y = (lv_value_precise_t)tri->y1;
                tdsc.p[2].x = (lv_value_precise_t)tri->x2;
                tdsc.p[2].y = (lv_value_precise_t)tri->y2;
                lv_draw_triangle(layer, &tdsc);
            }
        }
    }

    if (s_land_rail_count > 0U) {
        lv_draw_line_dsc_t ldsc;
        lv_draw_line_dsc_init(&ldsc);
        ldsc.color = lv_color_hex(0x262B33U);
        ldsc.width = 2;
        ldsc.opa = LV_OPA_COVER;
        ldsc.dash_width = 5;
        ldsc.dash_gap = 5;
        for (uint32_t i = 0U; i < s_land_rail_count; i++) {
            const flat_land_rail_t *r = &s_land_rails[i];
            if ((int32_t)r->max_y < clip_y1 || (int32_t)r->min_y > clip_y2) continue;
            ldsc.p1.x = (lv_value_precise_t)r->x0;
            ldsc.p1.y = (lv_value_precise_t)r->y0;
            ldsc.p2.x = (lv_value_precise_t)r->x1;
            ldsc.p2.y = (lv_value_precise_t)r->y1;
            lv_draw_line(layer, &ldsc);
        }
    }
#endif
}

void hud_flat_map_draw_elev(lv_layer_t *layer, uint8_t elev,
                            lv_color_t tier0_col, lv_color_t tier1_col, lv_color_t tier2_col)
{
    if (layer == NULL || !s_cache_valid || elev >= 4U || !s_has_elev[elev]) {
        return;
    }
#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    if (s_map_segs == NULL || s_sorted_idx == NULL) {
        return;
    }
#endif

    const int32_t clip_y1 = layer->_clip_area.y1;
    const int32_t clip_y2 = layer->_clip_area.y2;
    if (!hud_flat_map_has_elev_in_band(elev, clip_y1, clip_y2)) {
        return;
    }
    const lv_color_t tier_cols[3] = { tier0_col, tier1_col, tier2_col };

    lv_draw_line_dsc_t dsc;
    lv_draw_line_dsc_init(&dsc);
    const bool is_elevated = (elev == ROAD_ELEV_BRIDGE || elev == ROAD_ELEV_UPPER);

    for (int t = 2; t >= 0; t--) {
        uint32_t b = ((uint32_t)elev * 3U) + (uint32_t)(2 - t);
        uint32_t start = s_bucket_start[b];
        uint32_t end = s_bucket_end[b];
        if (start == end) {
            continue;
        }
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
        dsc.color = is_elevated ? lv_color_lighten(tier_cols[t], 24) : tier_cols[t];
#else
        dsc.color = tier_cols[t];
#endif
        for (uint32_t idx = start; idx < end; idx++) {
            const flat_map_seg_t *seg = &s_map_segs[s_sorted_idx[idx]];
            if ((int32_t)seg->max_y < clip_y1 || (int32_t)seg->min_y > clip_y2) {
                continue;
            }
            int32_t w = (int32_t)seg->width;
#if BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT
            if (t == 0 && w > 6) {
                dsc.round_start = ((seg->tier & MAP_SEG_FLAG_CONT) != 0U) ? 0 : 1;
                dsc.round_end = 1;
            } else {
                dsc.round_start = 0;
                dsc.round_end = 0;
            }
#else
            dsc.round_start = 0;
            dsc.round_end = 0;
#endif
            dsc.width = w;
            dsc.opa = (elev == ROAD_ELEV_TUNNEL)
                ? (lv_opa_t)(((uint32_t)seg->opa * 145U) / 255U)
                : seg->opa;
            dsc.p1.x = (lv_value_precise_t)seg->x0;
            dsc.p1.y = (lv_value_precise_t)seg->y0;
            dsc.p2.x = (lv_value_precise_t)seg->x1;
            dsc.p2.y = (lv_value_precise_t)seg->y1;
            lv_draw_line(layer, &dsc);
        }
    }
}

void hud_flat_map_draw_at(lv_layer_t *layer, int32_t disp_w, int32_t disp_h,
                          int32_t rider_y_px, int32_t cam_lat_e7, int32_t cam_lng_e7,
                          uint16_t cam_heading_deg, uint16_t scale_px_per_100m,
                          bool is_3d, uint8_t tilt_deg, int32_t horizon_y,
                          int32_t route_width_px,
                          lv_color_t tier0_col, lv_color_t tier1_col, lv_color_t tier2_col)
{
    if (layer == NULL) {
        return;
    }
    hud_flat_map_prepare_at(disp_w, disp_h, rider_y_px, cam_lat_e7, cam_lng_e7,
                            cam_heading_deg, scale_px_per_100m,
                            is_3d, tilt_deg, horizon_y, route_width_px);
    hud_flat_map_draw_land(layer);
    for (uint8_t elev = 0U; elev < 4U; elev++) {
        hud_flat_map_draw_elev(layer, elev, tier0_col, tier1_col, tier2_col);
    }
}

void hud_flat_map_draw(lv_layer_t *layer, int32_t disp_w, int32_t disp_h,
                       int32_t rider_y_px, int32_t route_width_px,
                       lv_color_t tier0_col, lv_color_t tier1_col, lv_color_t tier2_col)
{
    hud_flat_map_draw_at(layer, disp_w, disp_h, rider_y_px,
                         s_fm.lat_e7, s_fm.lng_e7, s_fm.heading_deg,
                         s_fm.scale_px_per_100m,
                         false, 0U, 0, route_width_px,
                         tier0_col, tier1_col, tier2_col);
}
