#include "route_store.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "map_store.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define AKR_DEG_TO_RAD            ((float)M_PI / 180.0f)
#define AKR_RAD_TO_DEG            (180.0f / (float)M_PI)
#define AKR_E7_TO_DEG             1e-7f
#define AKR_E7_TO_METERS          1.1132e-2f
#define AKR_HINT_BACK_VERTICES    8U
#define AKR_HINT_FWD_VERTICES     60U
#define AKR_HINT_FALLBACK_DIST_SQ (60.0f * 60.0f)
#define AKR_PROJ_WIN_BACK         16U
#define AKR_PROJ_WIN_FWD          192U
#define AKR_CLIP_MARGIN_PX        96.0f
#define AKR_PROJ_CLAMP_MIN        (-1024.0f)
#define AKR_PROJ_CLAMP_MAX        2048.0f

static const char *TAG = "route_store";

static SemaphoreHandle_t s_mutex = NULL;
static uint8_t s_flags = 0U;
static uint16_t s_point_count = 0U;
static uint32_t s_generation = 0U;
static uint16_t s_wp_idx[AKR_MAX_WAYPOINTS];
static uint8_t s_wp_count = 0U;

#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
static int32_t *s_lat_e7 = NULL;
static int32_t *s_lng_e7 = NULL;
static float *s_cum_dist_m = NULL;
static uint8_t *s_seg_elev = NULL;
#else
static int32_t s_lat_e7[BOARD_ROUTE_MAX_POINTS];
static int32_t s_lng_e7[BOARD_ROUTE_MAX_POINTS];
static float s_cum_dist_m[BOARD_ROUTE_MAX_POINTS];
static uint8_t s_seg_elev[BOARD_ROUTE_MAX_POINTS];
#endif

static inline uint16_t read_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static inline int32_t read_i32_le(const uint8_t *p)
{
    uint32_t u = (uint32_t)p[0] |
                 ((uint32_t)p[1] << 8) |
                 ((uint32_t)p[2] << 16) |
                 ((uint32_t)p[3] << 24);
    return (int32_t)u;
}

static inline float compute_cos_lat(int32_t lat_e7)
{
    float cos_lat = cosf((float)lat_e7 * AKR_E7_TO_DEG * AKR_DEG_TO_RAD);
    return (cos_lat < 0.01f) ? 0.01f : cos_lat;
}

static inline float vertex_dist_sq_m(uint16_t idx, int32_t ref_lat_e7, int32_t ref_lng_e7, float cos_lat)
{
    float east_m = (float)((int64_t)s_lng_e7[idx] - (int64_t)ref_lng_e7) * AKR_E7_TO_METERS * cos_lat;
    float north_m = (float)((int64_t)s_lat_e7[idx] - (int64_t)ref_lat_e7) * AKR_E7_TO_METERS;
    return (east_m * east_m) + (north_m * north_m);
}

static uint16_t scan_nearest_range_locked(uint16_t start, uint16_t end,
                                          int32_t ref_lat_e7, int32_t ref_lng_e7,
                                          float cos_lat, float heading_deg, float *out_dist_sq)
{
    if (s_point_count < 2U) {
        if (out_dist_sq != NULL) {
            *out_dist_sq = vertex_dist_sq_m(start, ref_lat_e7, ref_lng_e7, cos_lat);
        }
        return start;
    }

    bool use_hdg = (heading_deg >= 0.0f);
    float hx = 0.0f;
    float hy = 0.0f;
    if (use_hdg) {
        float hdg_rad = heading_deg * AKR_DEG_TO_RAD;
        hx = sinf(hdg_rad);
        hy = cosf(hdg_rad);
    }

    uint16_t seg_end = (end < (uint16_t)(s_point_count - 1U))
                           ? end
                           : (uint16_t)(s_point_count - 2U);
    if (start > seg_end) {
        start = seg_end;
    }

    uint16_t best_idx = start;
    float best_raw_d2 = 1e30f;
    float best_cost_sq = 1e30f;

    /* Measure point-to-segment distance so RDP-simplified long straights never jump to nearby U-turn return vertices. */
    for (uint16_t i = start; i <= seg_end; i++) {
        float ax = (float)((int64_t)s_lng_e7[i] - (int64_t)ref_lng_e7) * AKR_E7_TO_METERS * cos_lat;
        float ay = (float)((int64_t)s_lat_e7[i] - (int64_t)ref_lat_e7) * AKR_E7_TO_METERS;
        float bx = (float)((int64_t)s_lng_e7[i + 1U] - (int64_t)ref_lng_e7) * AKR_E7_TO_METERS * cos_lat;
        float by = (float)((int64_t)s_lat_e7[i + 1U] - (int64_t)ref_lat_e7) * AKR_E7_TO_METERS;
        float vx = bx - ax;
        float vy = by - ay;
        float vlen_sq = (vx * vx) + (vy * vy);

        float qx = ax;
        float qy = ay;
        if (vlen_sq > 1e-6f) {
            float t = -((ax * vx) + (ay * vy)) / vlen_sq;
            if (t > 1.0f) {
                t = 1.0f;
            } else if (t < 0.0f) {
                t = 0.0f;
            }
            qx = ax + (vx * t);
            qy = ay + (vy * t);
        }

        float raw_d2 = (qx * qx) + (qy * qy);
        float cost_sq = raw_d2;
        if (use_hdg && vlen_sq > 1e-6f) {
            float slen = sqrtf(vlen_sq);
            float cos_diff = ((vx * hx) + (vy * hy)) / slen;
            float pen = 0.0f;
            if (cos_diff < 0.0f) {
                pen = 35.0f;
            } else if (cos_diff < 0.57f) {
                pen = 12.0f;
            }
            if (pen > 0.0f) {
                float c = sqrtf(raw_d2) + pen;
                cost_sq = c * c;
            }
        }
        if (cost_sq < best_cost_sq) {
            best_cost_sq = cost_sq;
            best_raw_d2 = raw_d2;
            best_idx = i;
        }
    }
    if (out_dist_sq != NULL) {
        *out_dist_sq = best_raw_d2;
    }
    return best_idx;
}

static uint16_t find_nearest_vertex_locked(int32_t ref_lat_e7, int32_t ref_lng_e7,
                                           float cos_lat, float heading_deg, uint16_t *io_hint_idx)
{
    uint16_t best_idx = 0U;
    float best_d2 = 0.0f;

    if (io_hint_idx != NULL && *io_hint_idx < s_point_count) {
        uint16_t hint = *io_hint_idx;
        uint16_t win_start = (hint > AKR_HINT_BACK_VERTICES) ? (uint16_t)(hint - AKR_HINT_BACK_VERTICES) : 0U;
        uint32_t win_end_u32 = (uint32_t)hint + AKR_HINT_FWD_VERTICES;
        uint16_t win_end = (win_end_u32 < (uint32_t)s_point_count)
                               ? (uint16_t)win_end_u32
                               : (uint16_t)(s_point_count - 1U);

        best_idx = scan_nearest_range_locked(win_start, win_end, ref_lat_e7, ref_lng_e7,
                                             cos_lat, heading_deg, &best_d2);
        if (best_d2 > AKR_HINT_FALLBACK_DIST_SQ) {
            best_idx = scan_nearest_range_locked(0U, (uint16_t)(s_point_count - 1U),
                                                 ref_lat_e7, ref_lng_e7, cos_lat, heading_deg, &best_d2);
        }
    } else {
        best_idx = scan_nearest_range_locked(0U, (uint16_t)(s_point_count - 1U),
                                             ref_lat_e7, ref_lng_e7, cos_lat, heading_deg, &best_d2);
    }

    if (io_hint_idx != NULL) {
        *io_hint_idx = best_idx;
    }
    return best_idx;
}

typedef struct {
    int32_t cam_lat_e7;
    int32_t cam_lng_e7;
    float   cos_lat;
    float   cos_r;
    float   sin_r;
    float   scale_px_per_m;
    float   cx;
    float   rider_y_px;
    bool    use_3d;
    float   sin_t;
    float   cos_th;
} route_proj_ctx_t;

static inline void project_point(const route_proj_ctx_t *ctx, int32_t pt_lat_e7, int32_t pt_lng_e7,
                                 float *out_sx, float *out_sy)
{
    float east_m = (float)((int64_t)pt_lng_e7 - (int64_t)ctx->cam_lng_e7) * AKR_E7_TO_METERS * ctx->cos_lat;
    float north_m = (float)((int64_t)pt_lat_e7 - (int64_t)ctx->cam_lat_e7) * AKR_E7_TO_METERS;

    float dx = (east_m * ctx->cos_r) - (north_m * ctx->sin_r);
    float dy = (east_m * ctx->sin_r) + (north_m * ctx->cos_r);

    if (ctx->use_3d) {
        if (dy >= 0.0f) {
            float depth = 1.0f + ((dy / 40.0f) * ctx->sin_t);
            *out_sx = ctx->cx + ((dx * ctx->scale_px_per_m) / depth);
            *out_sy = ctx->rider_y_px - ((dy * ctx->scale_px_per_m * ctx->cos_th) / depth);
        } else {
            *out_sx = ctx->cx + (dx * ctx->scale_px_per_m);
            *out_sy = ctx->rider_y_px - (dy * ctx->scale_px_per_m * (1.0f - (0.25f * ctx->sin_t)));
        }
    } else {
        *out_sx = ctx->cx + (dx * ctx->scale_px_per_m);
        *out_sy = ctx->rider_y_px - (dy * ctx->scale_px_per_m);
    }
}

static bool clip_segment_to_rect(float x0, float y0, float x1, float y1,
                                 float min_x, float min_y, float max_x, float max_y,
                                 float *out_x0, float *out_y0,
                                 float *out_x1, float *out_y1)
{
    float dx = x1 - x0;
    float dy = y1 - y0;
    float t0 = 0.0f;
    float t1 = 1.0f;

    const float p[4] = {-dx, dx, -dy, dy};
    const float q[4] = {x0 - min_x, max_x - x0, y0 - min_y, max_y - y0};

    for (int i = 0; i < 4; i++) {
        if (p[i] == 0.0f) {
            if (q[i] < 0.0f) {
                return false;
            }
        } else {
            float r = q[i] / p[i];
            if (p[i] < 0.0f) {
                if (r > t1) {
                    return false;
                }
                if (r > t0) {
                    t0 = r;
                }
            } else {
                if (r < t0) {
                    return false;
                }
                if (r < t1) {
                    t1 = r;
                }
            }
        }
    }
    if (t0 > t1) {
        return false;
    }
    *out_x0 = x0 + (dx * t0);
    *out_y0 = y0 + (dy * t0);
    *out_x1 = x0 + (dx * t1);
    *out_y1 = y0 + (dy * t1);
    return true;
}

static inline int16_t clamp_proj_i16(float v)
{
    if (v <= AKR_PROJ_CLAMP_MIN) {
        return (int16_t)-1024;
    }
    if (v >= AKR_PROJ_CLAMP_MAX) {
        return (int16_t)2048;
    }
    return (int16_t)lroundf(v);
}

static bool store_arrays_ready(void)
{
#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    return (s_mutex != NULL) && (s_lat_e7 != NULL) && (s_lng_e7 != NULL) &&
           (s_cum_dist_m != NULL) && (s_seg_elev != NULL);
#else
    return (s_mutex != NULL);
#endif
}

esp_err_t route_store_init(void)
{
    if (s_mutex == NULL) {
        s_mutex = xSemaphoreCreateMutex();
        if (s_mutex == NULL) {
            return ESP_ERR_NO_MEM;
        }
    }

#if defined(CONFIG_SPIRAM) && CONFIG_SPIRAM
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_lat_e7 == NULL) {
        s_lat_e7 = (int32_t *)heap_caps_calloc(BOARD_ROUTE_MAX_POINTS, sizeof(int32_t),
                                               MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (s_lat_e7 == NULL) {
            s_lat_e7 = (int32_t *)calloc(BOARD_ROUTE_MAX_POINTS, sizeof(int32_t));
        }
    }
    if (s_lng_e7 == NULL) {
        s_lng_e7 = (int32_t *)heap_caps_calloc(BOARD_ROUTE_MAX_POINTS, sizeof(int32_t),
                                               MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (s_lng_e7 == NULL) {
            s_lng_e7 = (int32_t *)calloc(BOARD_ROUTE_MAX_POINTS, sizeof(int32_t));
        }
    }
    if (s_cum_dist_m == NULL) {
        s_cum_dist_m = (float *)heap_caps_calloc(BOARD_ROUTE_MAX_POINTS, sizeof(float),
                                                 MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (s_cum_dist_m == NULL) {
            s_cum_dist_m = (float *)calloc(BOARD_ROUTE_MAX_POINTS, sizeof(float));
        }
    }
    if (s_seg_elev == NULL) {
        s_seg_elev = (uint8_t *)heap_caps_calloc(BOARD_ROUTE_MAX_POINTS, sizeof(uint8_t),
                                                 MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (s_seg_elev == NULL) {
            s_seg_elev = (uint8_t *)calloc(BOARD_ROUTE_MAX_POINTS, sizeof(uint8_t));
        }
    }
    if (s_lat_e7 == NULL || s_lng_e7 == NULL || s_cum_dist_m == NULL || s_seg_elev == NULL) {
        free(s_lat_e7);
        free(s_lng_e7);
        free(s_cum_dist_m);
        free(s_seg_elev);
        s_lat_e7 = NULL;
        s_lng_e7 = NULL;
        s_cum_dist_m = NULL;
        s_seg_elev = NULL;
        xSemaphoreGive(s_mutex);
        return ESP_ERR_NO_MEM;
    }
    xSemaphoreGive(s_mutex);
#endif

    ESP_LOGI(TAG, "Ready (max_points=%u)", (unsigned)BOARD_ROUTE_MAX_POINTS);
    return ESP_OK;
}

esp_err_t route_store_put_akr(uint16_t route_id, const uint8_t *buf, size_t len, uint16_t *out_point_count)
{
    if (!store_arrays_ready()) {
        return ESP_ERR_INVALID_STATE;
    }
    if (buf == NULL || len < AKR_HEADER_BYTES) {
        return ESP_ERR_INVALID_ARG;
    }
    if (buf[0] != AKR_MAGIC_0 || buf[1] != AKR_MAGIC_1 || buf[2] != AKR_VERSION) {
        return ESP_ERR_INVALID_ARG;
    }

    uint8_t flags = buf[3];
    uint16_t point_count = read_u16_le(buf + 4U);
    if (point_count < 2U) {
        return ESP_ERR_INVALID_ARG;
    }
    if (point_count > (uint16_t)BOARD_ROUTE_MAX_POINTS) {
        return ESP_ERR_INVALID_SIZE;
    }

    bool has_elev = (flags & AKR_FLAG_HAS_ELEVATION) != 0U;
    bool has_wps = (flags & AKR_FLAG_HAS_WAYPOINTS) != 0U;
    size_t elev_bytes = has_elev ? (((size_t)(point_count - 1U) + 3U) / 4U) : 0U;
    size_t wp_offset = (size_t)AKR_HEADER_BYTES + ((size_t)(point_count - 1U) * 4U) + elev_bytes;
    size_t wp_bytes = 0U;
    uint8_t wp_count = 0U;
    if (has_wps) {
        if (len < wp_offset + 1U) {
            return ESP_ERR_INVALID_ARG;
        }
        wp_count = buf[wp_offset];
        if (wp_count > AKR_MAX_WAYPOINTS) {
            return ESP_ERR_INVALID_ARG;
        }
        wp_bytes = 1U + ((size_t)wp_count * 2U);
    }
    size_t expected_len = wp_offset + wp_bytes;
    if (len != expected_len) {
        return ESP_ERR_INVALID_ARG;
    }

    uint16_t expected_crc = read_u16_le(buf + 14U);
    uint16_t actual_crc = akt_crc16_ccitt(buf + AKR_HEADER_BYTES, len - AKR_HEADER_BYTES);
    if (actual_crc != expected_crc) {
        return ESP_ERR_INVALID_CRC;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    int32_t cur_lat = read_i32_le(buf + 6U);
    int32_t cur_lng = read_i32_le(buf + 10U);
    s_lat_e7[0] = cur_lat;
    s_lng_e7[0] = cur_lng;
    s_cum_dist_m[0] = 0.0f;
    float route_cos_lat = compute_cos_lat(cur_lat);

    for (uint16_t i = 1U; i < point_count; i++) {
        const uint8_t *p = buf + AKR_HEADER_BYTES + ((size_t)(i - 1U) * 4U);
        int16_t d_lat = (int16_t)read_u16_le(p);
        int16_t d_lng = (int16_t)read_u16_le(p + 2U);
        int32_t step_lat = (int32_t)d_lat * 100;
        int32_t step_lng = (int32_t)d_lng * 100;
        cur_lat += step_lat;
        cur_lng += step_lng;
        s_lat_e7[i] = cur_lat;
        s_lng_e7[i] = cur_lng;
        float east_m = (float)step_lng * AKR_E7_TO_METERS * route_cos_lat;
        float north_m = (float)step_lat * AKR_E7_TO_METERS;
        s_cum_dist_m[i] = s_cum_dist_m[i - 1U] + hypotf(east_m, north_m);
    }

    if (has_elev) {
        const uint8_t *elev_ptr = buf + AKR_HEADER_BYTES + ((size_t)(point_count - 1U) * 4U);
        for (uint16_t i = 0U; i < (uint16_t)(point_count - 1U); i++) {
            s_seg_elev[i] = (uint8_t)((elev_ptr[i >> 2] >> ((i & 3U) * 2U)) & 0x03U);
        }
        s_seg_elev[point_count - 1U] = ROAD_ELEV_GROUND;
    } else {
        memset(s_seg_elev, ROAD_ELEV_GROUND, point_count);
    }

    if (has_wps) {
        uint8_t valid_wps = 0U;
        for (uint8_t i = 0U; i < wp_count; i++) {
            uint16_t idx = read_u16_le(buf + wp_offset + 1U + ((size_t)i * 2U));
            if (idx > 0U && idx < (uint16_t)(point_count - 1U)) {
                s_wp_idx[valid_wps++] = idx;
            }
        }
        s_wp_count = valid_wps;
    } else {
        s_wp_count = 0U;
    }

    s_flags = flags;
    s_point_count = point_count;
    __atomic_add_fetch(&s_generation, 1U, __ATOMIC_RELAXED);

    xSemaphoreGive(s_mutex);

    if (out_point_count != NULL) {
        *out_point_count = point_count;
    }
    ESP_LOGI(TAG, "Stored route_id=%u flags=0x%02x points=%u",
             (unsigned)route_id, (unsigned)flags, (unsigned)point_count);
    return ESP_OK;
}

void route_store_clear(void)
{
    if (s_mutex == NULL) {
        return;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    s_flags = 0U;
    s_point_count = 0U;
    s_wp_count = 0U;
    if (store_arrays_ready()) {
        memset(s_seg_elev, ROAD_ELEV_GROUND, BOARD_ROUTE_MAX_POINTS);
    }
    __atomic_add_fetch(&s_generation, 1U, __ATOMIC_RELAXED);
    xSemaphoreGive(s_mutex);
}

bool route_store_has_route(void)
{
    if (s_mutex == NULL) {
        return false;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool has = (s_point_count >= 2U);
    xSemaphoreGive(s_mutex);
    return has;
}

bool route_store_has_nav_route(void)
{
    if (s_mutex == NULL) {
        return false;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool has = (s_point_count >= 2U) && ((s_flags & AKR_FLAG_IS_BREADCRUMB) == 0U);
    xSemaphoreGive(s_mutex);
    return has;
}

bool route_store_is_approach_leadin(void)
{
    if (s_mutex == NULL) {
        return false;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool leadin = (s_point_count >= 2U) && ((s_flags & AKR_FLAG_APPROACH_LEADIN) != 0U);
    xSemaphoreGive(s_mutex);
    return leadin;
}

bool route_store_is_breadcrumb(void)
{
    if (s_mutex == NULL) {
        return false;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool bc = (s_point_count >= 2U) && ((s_flags & AKR_FLAG_IS_BREADCRUMB) != 0U);
    xSemaphoreGive(s_mutex);
    return bc;
}

uint32_t route_store_get_generation(void)
{
    return __atomic_load_n(&s_generation, __ATOMIC_RELAXED);
}

bool route_store_eval_look_ahead(int32_t live_lat_e7, int32_t live_lng_e7, float look_ahead_m,
                                 int32_t *out_lat_e7, int32_t *out_lng_e7,
                                 float *out_bearing_deg, float *out_remaining_m,
                                 uint16_t *io_hint_idx, uint16_t *out_la_idx)
{
    if (!store_arrays_ready()) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    float cos_lat = compute_cos_lat(live_lat_e7);
    uint16_t nearest_idx = find_nearest_vertex_locked(live_lat_e7, live_lng_e7, cos_lat, -1.0f, io_hint_idx);

    float rem_look = (look_ahead_m > 0.0f) ? look_ahead_m : 0.0f;
    float total_remaining_m = s_cum_dist_m[s_point_count - 1U] - s_cum_dist_m[nearest_idx];
    if (total_remaining_m < 0.0f) {
        total_remaining_m = 0.0f;
    }
    int32_t la_lat = s_lat_e7[s_point_count - 1U];
    int32_t la_lng = s_lng_e7[s_point_count - 1U];
    uint16_t seg_idx = (nearest_idx < (uint16_t)(s_point_count - 1U))
                           ? nearest_idx
                           : (uint16_t)(s_point_count - 2U);

    for (uint16_t i = nearest_idx; i < (uint16_t)(s_point_count - 1U); i++) {
        float east_m = (float)((int64_t)s_lng_e7[i + 1U] - (int64_t)s_lng_e7[i]) * AKR_E7_TO_METERS * cos_lat;
        float north_m = (float)((int64_t)s_lat_e7[i + 1U] - (int64_t)s_lat_e7[i]) * AKR_E7_TO_METERS;
        float seg_len = sqrtf((east_m * east_m) + (north_m * north_m));

        if (seg_len > 1e-4f && rem_look <= seg_len) {
            float t = rem_look / seg_len;
            la_lat = s_lat_e7[i] +
                     (int32_t)lroundf((float)((int64_t)s_lat_e7[i + 1U] - (int64_t)s_lat_e7[i]) * t);
            la_lng = s_lng_e7[i] +
                     (int32_t)lroundf((float)((int64_t)s_lng_e7[i + 1U] - (int64_t)s_lng_e7[i]) * t);
            seg_idx = i;
            break;
        }
        rem_look -= seg_len;
        seg_idx = i;
    }

    float bem = (float)((int64_t)s_lng_e7[seg_idx + 1U] - (int64_t)s_lng_e7[seg_idx]) * AKR_E7_TO_METERS * cos_lat;
    float bnm = (float)((int64_t)s_lat_e7[seg_idx + 1U] - (int64_t)s_lat_e7[seg_idx]) * AKR_E7_TO_METERS;
    float bearing = 0.0f;
    if (bem != 0.0f || bnm != 0.0f) {
        bearing = atan2f(bem, bnm) * AKR_RAD_TO_DEG;
        if (bearing < 0.0f) {
            bearing += 360.0f;
        }
        if (bearing >= 360.0f) {
            bearing -= 360.0f;
        }
    }

    xSemaphoreGive(s_mutex);

    if (out_lat_e7 != NULL) {
        *out_lat_e7 = la_lat;
    }
    if (out_lng_e7 != NULL) {
        *out_lng_e7 = la_lng;
    }
    if (out_bearing_deg != NULL) {
        *out_bearing_deg = bearing;
    }
    if (out_remaining_m != NULL) {
        *out_remaining_m = total_remaining_m;
    }
    if (out_la_idx != NULL) {
        *out_la_idx = seg_idx;
    }
    return true;
}

bool route_store_eval_off_route(int32_t lat_e7, int32_t lng_e7, float *out_dist_m,
                                int32_t *out_target_lat_e7, int32_t *out_target_lng_e7,
                                uint16_t *out_rejoin_idx, bool *out_is_before_start)
{
    if (!store_arrays_ready()) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U || (s_flags & AKR_FLAG_IS_BREADCRUMB) != 0U) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    float cos_lat = compute_cos_lat(lat_e7);
    float best_d2 = 0.0f;
    uint16_t best_idx = scan_nearest_range_locked(0U, (uint16_t)(s_point_count - 1U),
                                                  lat_e7, lng_e7, cos_lat, -1.0f, &best_d2);
    float dist_m = sqrtf(best_d2);
    int32_t tgt_lat = s_lat_e7[best_idx];
    int32_t tgt_lng = s_lng_e7[best_idx];
    xSemaphoreGive(s_mutex);

    if (out_dist_m != NULL) {
        *out_dist_m = dist_m;
    }
    if (out_target_lat_e7 != NULL) {
        *out_target_lat_e7 = tgt_lat;
    }
    if (out_target_lng_e7 != NULL) {
        *out_target_lng_e7 = tgt_lng;
    }
    if (out_rejoin_idx != NULL) {
        *out_rejoin_idx = best_idx;
    }
    if (out_is_before_start != NULL) {
        *out_is_before_start = (best_idx == 0U && dist_m > 50.0f);
    }
    return true;
}

bool route_store_nearest_distance_and_bearing(int32_t lat_e7, int32_t lng_e7,
                                              float *out_dist_m, float *out_bearing_deg)
{
    if (!store_arrays_ready()) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U || (s_flags & AKR_FLAG_IS_BREADCRUMB) != 0U) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    float cos_lat = compute_cos_lat(lat_e7);
    float best_d2 = 0.0f;
    uint16_t best_idx = scan_nearest_range_locked(0U, (uint16_t)(s_point_count - 1U),
                                                  lat_e7, lng_e7, cos_lat, -1.0f, &best_d2);
    float dist_m = sqrtf(best_d2);
    uint16_t seg_idx = (best_idx < (uint16_t)(s_point_count - 1U))
                           ? best_idx
                           : (uint16_t)(s_point_count - 2U);
    float bem = (float)((int64_t)s_lng_e7[seg_idx + 1U] - (int64_t)s_lng_e7[seg_idx]) * AKR_E7_TO_METERS * cos_lat;
    float bnm = (float)((int64_t)s_lat_e7[seg_idx + 1U] - (int64_t)s_lat_e7[seg_idx]) * AKR_E7_TO_METERS;
    xSemaphoreGive(s_mutex);

    float bearing = 0.0f;
    if (bem != 0.0f || bnm != 0.0f) {
        bearing = atan2f(bem, bnm) * AKR_RAD_TO_DEG;
        if (bearing < 0.0f) {
            bearing += 360.0f;
        }
        if (bearing >= 360.0f) {
            bearing -= 360.0f;
        }
    }

    if (out_dist_m != NULL) {
        *out_dist_m = dist_m;
    }
    if (out_bearing_deg != NULL) {
        *out_bearing_deg = bearing;
    }
    return true;
}

uint8_t route_store_get_upcoming_level_cue(uint16_t hint_idx, float lookahead_m)
{
    if (!store_arrays_ready() || lookahead_m <= 0.0f) {
        return 0U;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U || (s_flags & AKR_FLAG_IS_BREADCRUMB) != 0U ||
        hint_idx >= (uint16_t)(s_point_count - 1U) ||
        s_seg_elev[hint_idx] != ROAD_ELEV_GROUND) {
        xSemaphoreGive(s_mutex);
        return 0U;
    }

    uint8_t cue = 0U;
    float base_dist = s_cum_dist_m[hint_idx];
    for (uint16_t i = (uint16_t)(hint_idx + 1U); i < (uint16_t)(s_point_count - 1U); i++) {
        if ((s_cum_dist_m[i] - base_dist) > lookahead_m) {
            break;
        }
        uint8_t elev = s_seg_elev[i];
        if (elev == ROAD_ELEV_BRIDGE || elev == ROAD_ELEV_UPPER) {
            cue = 1U;
            break;
        }
        if (elev == ROAD_ELEV_TUNNEL) {
            cue = 2U;
            break;
        }
    }
    xSemaphoreGive(s_mutex);
    return cue;
}

esp_err_t route_store_splice_rejoin(const int32_t *lat_e7, const int32_t *lng_e7,
                                    uint16_t prefix_count, uint16_t rejoin_idx)
{
    if (!store_arrays_ready()) {
        return ESP_ERR_INVALID_STATE;
    }
    if (lat_e7 == NULL || lng_e7 == NULL || prefix_count < 2U) {
        return ESP_ERR_INVALID_ARG;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U || (s_flags & AKR_FLAG_IS_BREADCRUMB) != 0U) {
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_STATE;
    }

    if (rejoin_idx >= s_point_count) {
        rejoin_idx = (uint16_t)(s_point_count - 1U);
    }

    uint16_t tail_start = rejoin_idx;
    if (tail_start < s_point_count &&
        lat_e7[prefix_count - 1U] == s_lat_e7[tail_start] &&
        lng_e7[prefix_count - 1U] == s_lng_e7[tail_start]) {
        tail_start++;
    }

    uint16_t tail_count = (tail_start < s_point_count)
                              ? (uint16_t)(s_point_count - tail_start)
                              : 0U;
    if (tail_count >= (uint16_t)BOARD_ROUTE_MAX_POINTS) {
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_SIZE;
    }

    uint16_t max_prefix = (uint16_t)((uint16_t)BOARD_ROUTE_MAX_POINTS - tail_count);
    uint16_t prefix_keep = (prefix_count <= max_prefix) ? prefix_count : max_prefix;
    if (prefix_keep < 2U && (prefix_keep + tail_count) < 2U) {
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_SIZE;
    }

    if (tail_count > 0U && prefix_keep != tail_start) {
        memmove(&s_lat_e7[prefix_keep], &s_lat_e7[tail_start], (size_t)tail_count * sizeof(int32_t));
        memmove(&s_lng_e7[prefix_keep], &s_lng_e7[tail_start], (size_t)tail_count * sizeof(int32_t));
        memmove(&s_seg_elev[prefix_keep], &s_seg_elev[tail_start], (size_t)tail_count * sizeof(uint8_t));
    }

    if (prefix_keep == prefix_count) {
        memcpy(s_lat_e7, lat_e7, (size_t)prefix_keep * sizeof(int32_t));
        memcpy(s_lng_e7, lng_e7, (size_t)prefix_keep * sizeof(int32_t));
    } else if (prefix_keep == 1U) {
        s_lat_e7[0] = lat_e7[0];
        s_lng_e7[0] = lng_e7[0];
    } else {
        for (uint16_t i = 0U; i < prefix_keep; i++) {
            uint16_t src = (uint16_t)(((uint32_t)i * (uint32_t)(prefix_count - 1U)) /
                                      (uint32_t)(prefix_keep - 1U));
            s_lat_e7[i] = lat_e7[src];
            s_lng_e7[i] = lng_e7[src];
        }
    }
    memset(s_seg_elev, ROAD_ELEV_GROUND, prefix_keep);

    uint16_t new_count = (uint16_t)(prefix_keep + tail_count);
    float route_cos_lat = compute_cos_lat(s_lat_e7[0]);
    s_cum_dist_m[0] = 0.0f;
    for (uint16_t i = 1U; i < new_count; i++) {
        float east_m = (float)((int64_t)s_lng_e7[i] - (int64_t)s_lng_e7[i - 1U]) * AKR_E7_TO_METERS * route_cos_lat;
        float north_m = (float)((int64_t)s_lat_e7[i] - (int64_t)s_lat_e7[i - 1U]) * AKR_E7_TO_METERS;
        s_cum_dist_m[i] = s_cum_dist_m[i - 1U] + hypotf(east_m, north_m);
    }

    s_point_count = new_count;
    __atomic_add_fetch(&s_generation, 1U, __ATOMIC_RELAXED);
    xSemaphoreGive(s_mutex);

    ESP_LOGI(TAG, "Spliced rejoin prefix=%u rejoin_idx=%u total=%u",
             (unsigned)prefix_keep, (unsigned)rejoin_idx, (unsigned)new_count);
    return ESP_OK;
}

bool route_store_project(int32_t cam_lat_e7, int32_t cam_lng_e7,
                         float cam_heading_deg, float scale_px_per_m,
                         int32_t disp_w, int32_t disp_h, int32_t rider_y_px,
                         bool is_3d, uint8_t tilt_deg,
                         uint16_t *io_hint_idx,
                         int16_t *out_x, int16_t *out_y,
                         uint8_t *out_seg_elev,
                         uint8_t max_out_pts, uint8_t *out_count)
{
    if (out_count != NULL) {
        *out_count = 0U;
    }
    if (!store_arrays_ready() || out_x == NULL || out_y == NULL || out_count == NULL ||
        max_out_pts < 2U || disp_w <= 0 || disp_h <= 0) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    float cos_lat = compute_cos_lat(cam_lat_e7);
    bool is_breadcrumb = (s_flags & AKR_FLAG_IS_BREADCRUMB) != 0U;
    uint16_t nearest_idx = 0U;
    uint16_t win_start = 0U;
    uint16_t win_end = (uint16_t)(s_point_count - 1U);

    if (!is_breadcrumb) {
        nearest_idx = find_nearest_vertex_locked(cam_lat_e7, cam_lng_e7, cos_lat, cam_heading_deg, io_hint_idx);
        win_start = (nearest_idx > AKR_PROJ_WIN_BACK) ? (uint16_t)(nearest_idx - AKR_PROJ_WIN_BACK) : 0U;
        uint32_t win_end_u32 = (uint32_t)nearest_idx + AKR_PROJ_WIN_FWD;
        if (win_end_u32 < (uint32_t)s_point_count) {
            win_end = (uint16_t)win_end_u32;
        }
    }

    float rot_rad = cam_heading_deg * AKR_DEG_TO_RAD;
    bool use_3d = (is_3d && tilt_deg > 0U);
    float tilt_rad = use_3d ? ((float)tilt_deg * AKR_DEG_TO_RAD) : 0.0f;

    route_proj_ctx_t ctx = {
        .cam_lat_e7 = cam_lat_e7,
        .cam_lng_e7 = cam_lng_e7,
        .cos_lat = cos_lat,
        .cos_r = cosf(rot_rad),
        .sin_r = sinf(rot_rad),
        .scale_px_per_m = scale_px_per_m,
        .cx = (float)disp_w * 0.5f,
        .rider_y_px = (float)rider_y_px,
        .use_3d = use_3d,
        .sin_t = use_3d ? sinf(tilt_rad) : 0.0f,
        .cos_th = use_3d ? cosf(tilt_rad * 0.5f) : 1.0f,
    };

    const float min_x = -AKR_CLIP_MARGIN_PX;
    const float min_y = -AKR_CLIP_MARGIN_PX;
    const float max_x = (float)disp_w + AKR_CLIP_MARGIN_PX;
    const float max_y = (float)disp_h + AKR_CLIP_MARGIN_PX;

    float px0 = 0.0f;
    float py0 = 0.0f;
    project_point(&ctx, s_lat_e7[win_start], s_lng_e7[win_start], &px0, &py0);

    uint8_t count = 0U;
    int32_t last_emitted = -1;
    bool entered_fwd = false;
    uint8_t outside_streak = 0U;

    /* Generous forward lookahead (~700-900m) with interpolated tip so upcoming turns appear early without 1km+ U-turn legs. */
    float max_fwd_m = 750.0f;
    if (scale_px_per_m > 0.1f) {
        max_fwd_m = ((float)disp_h * 2.1f) / scale_px_per_m;
        if (max_fwd_m < 700.0f) {
            max_fwd_m = 700.0f;
        } else if (max_fwd_m > 900.0f) {
            max_fwd_m = 900.0f;
        }
    }
    float fwd_origin_m = (!is_breadcrumb && nearest_idx < s_point_count) ? s_cum_dist_m[nearest_idx] : 0.0f;

    for (uint16_t k = win_start; k < win_end; k++) {
        bool stop_after_seg = false;
        float end_lat_f = (float)s_lat_e7[k + 1U];
        float end_lng_f = (float)s_lng_e7[k + 1U];
        if (!is_breadcrumb && k >= nearest_idx) {
            float d0 = s_cum_dist_m[k] - fwd_origin_m;
            float d1 = s_cum_dist_m[k + 1U] - fwd_origin_m;
            if (d0 >= max_fwd_m && k > nearest_idx) {
                break;
            }
            if (d1 > max_fwd_m && d1 > d0) {
                float frac = (max_fwd_m - d0) / (d1 - d0);
                if (frac < 0.0f) frac = 0.0f;
                if (frac > 1.0f) frac = 1.0f;
                end_lat_f = (float)s_lat_e7[k] + (((float)s_lat_e7[k + 1U] - (float)s_lat_e7[k]) * frac);
                end_lng_f = (float)s_lng_e7[k] + (((float)s_lng_e7[k + 1U] - (float)s_lng_e7[k]) * frac);
                stop_after_seg = true;
            }
        }
        float px1 = 0.0f;
        float py1 = 0.0f;
        project_point(&ctx, (int32_t)llroundf(end_lat_f), (int32_t)llroundf(end_lng_f), &px1, &py1);

        float cx0 = 0.0f, cy0 = 0.0f, cx1 = 0.0f, cy1 = 0.0f;
        if (clip_segment_to_rect(px0, py0, px1, py1, min_x, min_y, max_x, max_y,
                                 &cx0, &cy0, &cx1, &cy1)) {
            if (last_emitted != (int32_t)k) {
                if (!is_breadcrumb && last_emitted >= 0 && k > (uint16_t)last_emitted) {
                    if (entered_fwd) {
                        /* Stop at the first off-screen gap past nearest_idx to prevent phantom chords */
                        break;
                    }
                    count = 0U;
                }
                if ((uint8_t)(max_out_pts - count) < 2U) {
                    break;
                }
                out_x[count] = clamp_proj_i16(cx0);
                out_y[count] = clamp_proj_i16(cy0);
                count++;
                if (out_seg_elev != NULL) {
                    out_seg_elev[count - 1U] = s_seg_elev[k];
                }
                out_x[count] = clamp_proj_i16(cx1);
                out_y[count] = clamp_proj_i16(cy1);
                count++;
                last_emitted = (int32_t)(k + 1U);
            } else {
                if (count >= max_out_pts) {
                    break;
                }
                if (out_seg_elev != NULL) {
                    out_seg_elev[count - 1U] = s_seg_elev[k];
                }
                out_x[count] = clamp_proj_i16(cx1);
                out_y[count] = clamp_proj_i16(cy1);
                count++;
                last_emitted = (int32_t)(k + 1U);
            }
            if (k >= nearest_idx) {
                entered_fwd = true;
                outside_streak = 0U;
            }
        } else if (!is_breadcrumb && entered_fwd && k > nearest_idx) {
            outside_streak++;
            if (outside_streak >= 3U) {
                break;
            }
        }

        if (stop_after_seg) {
            break;
        }
        px0 = px1;
        py0 = py1;
    }

    xSemaphoreGive(s_mutex);

    *out_count = count;
    return (count >= 2U);
}

bool route_store_get_dest_screen_pos(int32_t cam_lat_e7, int32_t cam_lng_e7,
                                     float cam_heading_deg, float scale_px_per_m,
                                     int32_t disp_w, int32_t disp_h, int32_t rider_y_px,
                                     bool is_3d, uint8_t tilt_deg,
                                     uint16_t hint_idx, float max_dist_m,
                                     int16_t *out_x, int16_t *out_y, float *out_dist_m)
{
    if (!store_arrays_ready() || disp_w <= 0 || disp_h <= 0 || max_dist_m <= 0.0f) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 2U || (s_flags & (AKR_FLAG_IS_BREADCRUMB | AKR_FLAG_APPROACH_LEADIN)) != 0U) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    uint16_t ref_idx = (hint_idx < s_point_count) ? hint_idx : 0U;
    float rem_m = s_cum_dist_m[s_point_count - 1U] - s_cum_dist_m[ref_idx];
    if (rem_m < 0.0f || rem_m > max_dist_m) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    float cos_lat = compute_cos_lat(cam_lat_e7);
    float rot_rad = cam_heading_deg * AKR_DEG_TO_RAD;
    bool use_3d = (is_3d && tilt_deg > 0U);
    float tilt_rad = use_3d ? ((float)tilt_deg * AKR_DEG_TO_RAD) : 0.0f;

    route_proj_ctx_t ctx = {
        .cam_lat_e7 = cam_lat_e7,
        .cam_lng_e7 = cam_lng_e7,
        .cos_lat = cos_lat,
        .cos_r = cosf(rot_rad),
        .sin_r = sinf(rot_rad),
        .scale_px_per_m = scale_px_per_m,
        .cx = (float)disp_w * 0.5f,
        .rider_y_px = (float)rider_y_px,
        .use_3d = use_3d,
        .sin_t = use_3d ? sinf(tilt_rad) : 0.0f,
        .cos_th = use_3d ? cosf(tilt_rad * 0.5f) : 1.0f,
    };

    float sx = 0.0f;
    float sy = 0.0f;
    project_point(&ctx, s_lat_e7[s_point_count - 1U], s_lng_e7[s_point_count - 1U], &sx, &sy);
    xSemaphoreGive(s_mutex);

    if (sx < -16.0f || sx > (float)(disp_w + 16) || sy < -16.0f || sy > (float)(disp_h + 16)) {
        return false;
    }
    if (out_x != NULL) {
        *out_x = (int16_t)lroundf(sx);
    }
    if (out_y != NULL) {
        *out_y = (int16_t)lroundf(sy);
    }
    if (out_dist_m != NULL) {
        *out_dist_m = rem_m;
    }
    return true;
}

uint8_t route_store_get_waypoint_screen_positions(int32_t cam_lat_e7, int32_t cam_lng_e7,
                                                  float cam_heading_deg, float scale_px_per_m,
                                                  int32_t disp_w, int32_t disp_h, int32_t rider_y_px,
                                                  bool is_3d, uint8_t tilt_deg,
                                                  uint16_t hint_idx, float max_dist_m,
                                                  int16_t *out_x, int16_t *out_y,
                                                  uint8_t max_out)
{
    if (!store_arrays_ready() || out_x == NULL || out_y == NULL || max_out == 0U ||
        disp_w <= 0 || disp_h <= 0 || max_dist_m <= 0.0f) {
        return 0U;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_point_count < 3U || s_wp_count == 0U ||
        (s_flags & (AKR_FLAG_IS_BREADCRUMB | AKR_FLAG_APPROACH_LEADIN)) != 0U) {
        xSemaphoreGive(s_mutex);
        return 0U;
    }

    uint16_t ref_idx = (hint_idx < s_point_count) ? hint_idx : 0U;
    float ref_m = s_cum_dist_m[ref_idx];
    float cos_lat = compute_cos_lat(cam_lat_e7);
    float rot_rad = cam_heading_deg * AKR_DEG_TO_RAD;
    bool use_3d = (is_3d && tilt_deg > 0U);
    float tilt_rad = use_3d ? ((float)tilt_deg * AKR_DEG_TO_RAD) : 0.0f;

    route_proj_ctx_t ctx = {
        .cam_lat_e7 = cam_lat_e7,
        .cam_lng_e7 = cam_lng_e7,
        .cos_lat = cos_lat,
        .cos_r = cosf(rot_rad),
        .sin_r = sinf(rot_rad),
        .scale_px_per_m = scale_px_per_m,
        .cx = (float)disp_w * 0.5f,
        .rider_y_px = (float)rider_y_px,
        .use_3d = use_3d,
        .sin_t = use_3d ? sinf(tilt_rad) : 0.0f,
        .cos_th = use_3d ? cosf(tilt_rad * 0.5f) : 1.0f,
    };

    uint8_t emitted = 0U;
    for (uint8_t i = 0U; i < s_wp_count && emitted < max_out; i++) {
        uint16_t wi = s_wp_idx[i];
        if (wi >= s_point_count) {
            continue;
        }
        float dm = s_cum_dist_m[wi] - ref_m;
        if (dm < -40.0f || dm > max_dist_m) {
            continue;
        }
        float sx = 0.0f;
        float sy = 0.0f;
        project_point(&ctx, s_lat_e7[wi], s_lng_e7[wi], &sx, &sy);
        if (sx < -16.0f || sx > (float)(disp_w + 16) || sy < -16.0f || sy > (float)(disp_h + 16)) {
            continue;
        }
        out_x[emitted] = (int16_t)lroundf(sx);
        out_y[emitted] = (int16_t)lroundf(sy);
        emitted++;
    }
    xSemaphoreGive(s_mutex);
    return emitted;
}
