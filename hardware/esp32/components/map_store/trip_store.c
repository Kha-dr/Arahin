#include "trip_store.h"

#include <dirent.h>
#include <errno.h>
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "map_store.h"
#include "nvs.h"
#include "nvs_flash.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

static const char *TAG = "trip_store";

#define TRIP_NVS_NAMESPACE          "arahin_cfg"
#define TRIP_NVS_KEY_ENABLED        "trip_rec"

#define TRIP_HEADER_BYTES           20U
#define TRIP_POINT_BYTES            12U
#define TRIP_BUF_CAP                32U

#define TRIP_QUOTA_FLASH_KB         2048U
#define TRIP_QUOTA_SD_KB            65536U

#define TRIP_SAMPLE_MIN_SPEED_X10   30U
#define TRIP_SAMPLE_MIN_DT_S        2LL
#define TRIP_SAMPLE_MAX_DT_S        10LL
#define TRIP_SAMPLE_MIN_DIST_M      15.0f
#define TRIP_MAX_STEP_DIST_M        250.0f

#define TRIP_FLUSH_INTERVAL_US      30000000LL
#define TRIP_IDLE_STOP_US           300000000LL
#define TRIP_MIN_VALID_POINTS       3U

#define TRIP_DEG_TO_RAD             ((float)M_PI / 180.0f)
#define TRIP_E7_TO_DEG              1e-7f
#define TRIP_E7_TO_METERS           1.1132e-2f

typedef struct {
    int32_t  lat_e7;
    int32_t  lng_e7;
    uint16_t speed_kmh_x10;
    uint16_t dt_s;
} trip_point_t;

static StaticSemaphore_t s_mutex_buf;
static SemaphoreHandle_t s_mutex = NULL;

static bool s_initialized = false;
static bool s_enabled = false;
static bool s_recording = false;
static trip_rec_state_t s_rec_state = TRIP_REC_IDLE;

static bool     s_has_last_fix = false;
static int32_t  s_last_fix_lat_e7 = 0;
static int32_t  s_last_fix_lng_e7 = 0;
static uint16_t s_last_fix_spd_x10 = 0U;

static char s_trips_dir[32] = {0};
static char s_active_path[64] = {0};
static FILE *s_file = NULL;

static uint32_t s_next_trip_id = 1U;
static uint32_t s_active_trip_id = 0U;
static float    s_distance_accum_m = 0.0f;
static uint32_t s_duration_s = 0U;
static uint16_t s_max_speed_kmh_x10 = 0U;
static uint16_t s_flushed_points = 0U;

static trip_point_t s_buf[TRIP_BUF_CAP];
static uint16_t s_buf_count = 0U;

static int32_t  s_last_pt_lat_e7 = 0;
static int32_t  s_last_pt_lng_e7 = 0;
static int64_t  s_last_pt_us = 0;
static int64_t  s_last_moving_us = 0;
static int64_t  s_last_flush_us = 0;

static inline uint16_t read_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static inline uint32_t read_u32_le(const uint8_t *p)
{
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static inline void write_u16_le(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static inline void write_u32_le(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static inline void write_i32_le(uint8_t *p, int32_t v)
{
    write_u32_le(p, (uint32_t)v);
}

static bool ensure_dir(const char *path)
{
    if (mkdir(path, 0775) == 0) {
        return true;
    }
    return errno == EEXIST;
}

static bool parse_trip_filename(const char *name, uint32_t *out_id)
{
    if (name == NULL || name[0] != 'T') {
        return false;
    }
    const char *p = name + 1;
    if (*p < '0' || *p > '9') {
        return false;
    }
    uint64_t val = 0ULL;
    while (*p >= '0' && *p <= '9') {
        val = (val * 10ULL) + (uint64_t)(*p - '0');
        if (val > UINT32_MAX) {
            return false;
        }
        p++;
    }
    if (strcmp(p, ".atp") != 0 || val == 0ULL) {
        return false;
    }
    if (out_id != NULL) {
        *out_id = (uint32_t)val;
    }
    return true;
}

static bool build_trip_path(uint32_t trip_id, char *out, size_t cap)
{
    if (s_trips_dir[0] == '\0' || trip_id == 0U) {
        return false;
    }
    int n = snprintf(out, cap, "%s/T%" PRIu32 ".atp", s_trips_dir, trip_id);
    return n > 0 && (size_t)n < cap;
}

static uint32_t get_quota_kb_locked(void)
{
    switch (map_store_get_backend()) {
    case MAP_STORE_BACKEND_FLASH:
        return TRIP_QUOTA_FLASH_KB;
    case MAP_STORE_BACKEND_SD:
        return TRIP_QUOTA_SD_KB;
    default:
        return 0U;
    }
}

static bool refresh_trips_dir_locked(void)
{
    const char *mount = map_store_get_mount_path();
    if (mount == NULL) {
        return false;
    }
    int n = snprintf(s_trips_dir, sizeof(s_trips_dir), "%s/trips", mount);
    if (n <= 0 || (size_t)n >= sizeof(s_trips_dir)) {
        s_trips_dir[0] = '\0';
        return false;
    }
    return ensure_dir(s_trips_dir);
}

static void encode_header(uint8_t *dst, uint32_t trip_id, uint32_t distance_m,
                          uint32_t duration_s, uint16_t max_speed_kmh_x10,
                          uint16_t point_count)
{
    write_u32_le(dst + 0U, TRIP_ATP_MAGIC);
    write_u32_le(dst + 4U, trip_id);
    write_u32_le(dst + 8U, distance_m);
    write_u32_le(dst + 12U, duration_s);
    write_u16_le(dst + 16U, max_speed_kmh_x10);
    write_u16_le(dst + 18U, point_count);
}

static void encode_point(uint8_t *dst, const trip_point_t *pt)
{
    write_i32_le(dst + 0U, pt->lat_e7);
    write_i32_le(dst + 4U, pt->lng_e7);
    write_u16_le(dst + 8U, pt->speed_kmh_x10);
    write_u16_le(dst + 10U, pt->dt_s);
}

static void enforce_quota_locked(uint32_t exclude_trip_id, uint64_t reserve_bytes)
{
    uint32_t quota_kb = get_quota_kb_locked();
    if (quota_kb == 0U || s_trips_dir[0] == '\0') {
        return;
    }
    uint64_t quota_bytes = (uint64_t)quota_kb * 1024ULL;

    for (;;) {
        DIR *dir = opendir(s_trips_dir);
        if (dir == NULL) {
            return;
        }

        uint64_t total_bytes = 0ULL;
        uint32_t oldest_id = UINT32_MAX;
        char oldest_path[64] = {0};

        struct dirent *ent = NULL;
        while ((ent = readdir(dir)) != NULL) {
            uint32_t tid = 0U;
            if (!parse_trip_filename(ent->d_name, &tid)) {
                continue;
            }
            char path[64];
            if (!build_trip_path(tid, path, sizeof(path))) {
                continue;
            }
            struct stat st;
            if (stat(path, &st) != 0 || !S_ISREG(st.st_mode)) {
                continue;
            }
            total_bytes += (uint64_t)st.st_size;
            if (tid != exclude_trip_id && tid < oldest_id) {
                oldest_id = tid;
                memcpy(oldest_path, path, sizeof(oldest_path));
            }
        }
        closedir(dir);

        if ((total_bytes + reserve_bytes) <= quota_bytes || oldest_id == UINT32_MAX) {
            break;
        }
        if (unlink(oldest_path) != 0) {
            ESP_LOGW(TAG, "FIFO unlink failed for %s (errno=%d)", oldest_path, errno);
            break;
        }
        ESP_LOGI(TAG, "FIFO evicted oldest trip T%" PRIu32 ".atp", oldest_id);
    }
}

static bool write_active_header_locked(void)
{
    if (s_file == NULL) {
        return false;
    }
    uint8_t hdr[TRIP_HEADER_BYTES];
    uint32_t dist_m = (uint32_t)lroundf(s_distance_accum_m);
    encode_header(hdr, s_active_trip_id, dist_m, s_duration_s,
                  s_max_speed_kmh_x10, s_flushed_points);

    if (fseek(s_file, 0, SEEK_SET) != 0) {
        return false;
    }
    if (fwrite(hdr, 1U, TRIP_HEADER_BYTES, s_file) != TRIP_HEADER_BYTES) {
        return false;
    }
    return true;
}

static bool flush_buffer_locked(int64_t now_us)
{
    if (!s_recording || s_file == NULL) {
        return false;
    }

    if (s_buf_count > 0U) {
        uint64_t pending_bytes = (uint64_t)s_buf_count * TRIP_POINT_BYTES;
        enforce_quota_locked(s_active_trip_id, pending_bytes);

        uint8_t raw[TRIP_BUF_CAP * TRIP_POINT_BYTES];
        for (uint16_t i = 0U; i < s_buf_count; i++) {
            encode_point(raw + ((size_t)i * TRIP_POINT_BYTES), &s_buf[i]);
        }

        if (fseek(s_file, 0, SEEK_END) != 0) {
            return false;
        }
        size_t bytes = (size_t)s_buf_count * TRIP_POINT_BYTES;
        if (fwrite(raw, 1U, bytes, s_file) != bytes) {
            return false;
        }
        s_flushed_points = (uint16_t)(s_flushed_points + s_buf_count);
        s_buf_count = 0U;
    }

    if (!write_active_header_locked()) {
        return false;
    }
    (void)fflush(s_file);
    (void)fsync(fileno(s_file));
    (void)fseek(s_file, 0, SEEK_END);

    s_last_flush_us = now_us;
    return true;
}

static void reset_recording_state_locked(void)
{
    if (s_file != NULL) {
        fclose(s_file);
        s_file = NULL;
    }
    s_recording = false;
    s_rec_state = TRIP_REC_IDLE;
    s_active_trip_id = 0U;
    s_active_path[0] = '\0';
    s_distance_accum_m = 0.0f;
    s_duration_s = 0U;
    s_max_speed_kmh_x10 = 0U;
    s_flushed_points = 0U;
    s_buf_count = 0U;
    s_last_pt_lat_e7 = 0;
    s_last_pt_lng_e7 = 0;
    s_last_pt_us = 0;
    s_last_moving_us = 0;
    s_last_flush_us = 0;
}

static void flush_and_close_locked(void)
{
    if (!s_recording) {
        return;
    }
    int64_t now_us = esp_timer_get_time();
    (void)flush_buffer_locked(now_us);

    uint16_t total_points = s_flushed_points;
    char path_copy[64];
    memcpy(path_copy, s_active_path, sizeof(path_copy));
    uint32_t tid = s_active_trip_id;

    reset_recording_state_locked();

    if (total_points < TRIP_MIN_VALID_POINTS && path_copy[0] != '\0') {
        (void)unlink(path_copy);
        ESP_LOGI(TAG, "Discarded short trip T%" PRIu32 ".atp (points=%u)",
                 tid, (unsigned)total_points);
    } else {
        ESP_LOGI(TAG, "Closed trip T%" PRIu32 ".atp (points=%u)",
                 tid, (unsigned)total_points);
    }
}

static bool start_trip_locked(int32_t lat_e7, int32_t lng_e7,
                              uint16_t speed_kmh_x10, int64_t now_us)
{
    if (!refresh_trips_dir_locked()) {
        return false;
    }
    enforce_quota_locked(0U, TRIP_HEADER_BYTES);

    uint32_t tid = (s_next_trip_id == 0U) ? 1U : s_next_trip_id;
    char path[64];
    if (!build_trip_path(tid, path, sizeof(path))) {
        return false;
    }

    FILE *f = fopen(path, "w+b");
    if (f == NULL) {
        ESP_LOGE(TAG, "Failed to create trip %s (errno=%d)", path, errno);
        return false;
    }

    s_next_trip_id = (tid < UINT32_MAX) ? (tid + 1U) : 1U;
    s_file = f;
    s_recording = true;
    s_active_trip_id = tid;
    memcpy(s_active_path, path, sizeof(s_active_path));
    s_distance_accum_m = 0.0f;
    s_duration_s = 0U;
    s_max_speed_kmh_x10 = speed_kmh_x10;
    s_flushed_points = 0U;
    s_buf_count = 0U;

    if (!write_active_header_locked()) {
        reset_recording_state_locked();
        (void)unlink(path);
        return false;
    }
    (void)fflush(s_file);
    (void)fseek(s_file, 0, SEEK_END);

    s_buf[0].lat_e7 = lat_e7;
    s_buf[0].lng_e7 = lng_e7;
    s_buf[0].speed_kmh_x10 = speed_kmh_x10;
    s_buf[0].dt_s = 0U;
    s_buf_count = 1U;

    s_last_pt_lat_e7 = lat_e7;
    s_last_pt_lng_e7 = lng_e7;
    s_last_pt_us = now_us;
    s_last_moving_us = now_us;
    s_last_flush_us = now_us;

    ESP_LOGI(TAG, "Started trip T%" PRIu32 ".atp", tid);
    return true;
}

static float compute_step_dist_m(int32_t lat0_e7, int32_t lng0_e7,
                                   int32_t lat1_e7, int32_t lng1_e7)
{
    float cos_lat = cosf((float)lat1_e7 * TRIP_E7_TO_DEG * TRIP_DEG_TO_RAD);
    if (cos_lat < 0.01f) {
        cos_lat = 0.01f;
    }
    float east_m = (float)((int64_t)lng1_e7 - (int64_t)lng0_e7) * TRIP_E7_TO_METERS * cos_lat;
    float north_m = (float)((int64_t)lat1_e7 - (int64_t)lat0_e7) * TRIP_E7_TO_METERS;
    return sqrtf((east_m * east_m) + (north_m * north_m));
}

esp_err_t trip_store_init(void)
{
    if (s_mutex == NULL) {
        s_mutex = xSemaphoreCreateMutexStatic(&s_mutex_buf);
        if (s_mutex == NULL) {
            return ESP_ERR_NO_MEM;
        }
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    s_enabled = false;
    nvs_handle_t nvs = 0;
    if (nvs_open(TRIP_NVS_NAMESPACE, NVS_READONLY, &nvs) == ESP_OK) {
        uint8_t val = 1U;
        if (nvs_get_u8(nvs, TRIP_NVS_KEY_ENABLED, &val) == ESP_OK) {
            s_enabled = (val != 0U);
        }
        nvs_close(nvs);
    }

    if (!refresh_trips_dir_locked()) {
        s_initialized = false;
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_STATE;
    }

    uint32_t max_id = 0U;
    DIR *dir = opendir(s_trips_dir);
    if (dir != NULL) {
        struct dirent *ent = NULL;
        while ((ent = readdir(dir)) != NULL) {
            uint32_t tid = 0U;
            if (parse_trip_filename(ent->d_name, &tid) && tid > max_id) {
                max_id = tid;
            }
        }
        closedir(dir);
    }
    s_next_trip_id = (max_id < UINT32_MAX) ? (max_id + 1U) : max_id;
    s_initialized = true;

    ESP_LOGI(TAG, "Ready (enabled=%d, next_trip_id=%" PRIu32 ", quota_kb=%" PRIu32 ")",
             (int)s_enabled, s_next_trip_id, get_quota_kb_locked());

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

void trip_store_set_enabled(bool enabled)
{
    if (s_mutex == NULL) {
        s_enabled = enabled;
        return;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    s_enabled = enabled;

    nvs_handle_t nvs = 0;
    if (nvs_open(TRIP_NVS_NAMESPACE, NVS_READWRITE, &nvs) == ESP_OK) {
        if (nvs_set_u8(nvs, TRIP_NVS_KEY_ENABLED, enabled ? 1U : 0U) == ESP_OK) {
            (void)nvs_commit(nvs);
        }
        nvs_close(nvs);
    }
    xSemaphoreGive(s_mutex);
}

bool trip_store_is_enabled(void)
{
    if (s_mutex == NULL) {
        return s_enabled;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    bool en = s_enabled;
    xSemaphoreGive(s_mutex);
    return en;
}

trip_rec_state_t trip_store_toggle_manual(bool has_gps_fix, uint32_t *out_saved_dist_m)
{
    if (out_saved_dist_m != NULL) {
        *out_saved_dist_m = 0U;
    }
    if (!s_initialized || s_mutex == NULL) {
        return TRIP_REC_IDLE;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    trip_rec_state_t ret = s_rec_state;

    if (s_rec_state == TRIP_REC_IDLE) {
        if (has_gps_fix) {
            if (!map_store_is_ready()) {
                s_rec_state = TRIP_REC_IDLE;
            } else if (s_has_last_fix) {
                if (start_trip_locked(s_last_fix_lat_e7, s_last_fix_lng_e7,
                                      s_last_fix_spd_x10, esp_timer_get_time())) {
                    s_rec_state = TRIP_REC_ACTIVE;
                } else {
                    s_rec_state = TRIP_REC_IDLE;
                }
            } else {
                s_rec_state = TRIP_REC_ACTIVE;
            }
        } else {
            s_rec_state = TRIP_REC_WAIT_GPS;
        }
        ret = s_rec_state;
    } else if (s_rec_state == TRIP_REC_WAIT_GPS) {
        s_rec_state = TRIP_REC_IDLE;
        ret = TRIP_REC_IDLE;
    } else {
        uint32_t dist_m = s_recording ? (uint32_t)lroundf(s_distance_accum_m) : 0U;
        if (s_recording) {
            flush_and_close_locked();
        } else {
            s_rec_state = TRIP_REC_IDLE;
        }
        if (out_saved_dist_m != NULL) {
            *out_saved_dist_m = dist_m;
        }
        ret = TRIP_REC_IDLE;
    }

    xSemaphoreGive(s_mutex);
    return ret;
}

trip_rec_state_t trip_store_get_rec_state(void)
{
    if (s_mutex == NULL) {
        return TRIP_REC_IDLE;
    }
    xSemaphoreTake(s_mutex, portMAX_DELAY);
    trip_rec_state_t st = s_rec_state;
    xSemaphoreGive(s_mutex);
    return st;
}

void trip_store_feed_fix(int32_t lat_e7, int32_t lng_e7, uint16_t speed_kmh_x10,
                         uint32_t utc_sec_of_day, bool has_time)
{
    (void)utc_sec_of_day;
    (void)has_time;

    if (!s_initialized || s_mutex == NULL) {
        return;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    s_has_last_fix = true;
    s_last_fix_lat_e7 = lat_e7;
    s_last_fix_lng_e7 = lng_e7;
    s_last_fix_spd_x10 = speed_kmh_x10;

    if (!map_store_is_ready()) {
        xSemaphoreGive(s_mutex);
        return;
    }

    int64_t now_us = esp_timer_get_time();

    if (!s_recording) {
        if (s_rec_state == TRIP_REC_WAIT_GPS || s_rec_state == TRIP_REC_ACTIVE) {
            if (start_trip_locked(lat_e7, lng_e7, speed_kmh_x10, now_us)) {
                s_rec_state = TRIP_REC_ACTIVE;
            }
        }
        xSemaphoreGive(s_mutex);
        return;
    }

    if (speed_kmh_x10 >= TRIP_SAMPLE_MIN_SPEED_X10) {
        s_last_moving_us = now_us;
        int64_t dt_us = now_us - s_last_pt_us;
        int64_t dt_s = (dt_us > 0) ? (dt_us / 1000000LL) : 0;

        if (dt_s >= TRIP_SAMPLE_MIN_DT_S) {
            float step_m = compute_step_dist_m(s_last_pt_lat_e7, s_last_pt_lng_e7,
                                               lat_e7, lng_e7);
            if (step_m >= TRIP_SAMPLE_MIN_DIST_M || dt_s >= TRIP_SAMPLE_MAX_DT_S) {
                if (((uint32_t)s_flushed_points + (uint32_t)s_buf_count) >= UINT16_MAX) {
                    flush_and_close_locked();
                    xSemaphoreGive(s_mutex);
                    return;
                }
                if (s_buf_count >= TRIP_BUF_CAP && !flush_buffer_locked(now_us)) {
                    xSemaphoreGive(s_mutex);
                    return;
                }

                uint16_t dt_clamped = (dt_s > (int64_t)UINT16_MAX)
                                          ? UINT16_MAX
                                          : (uint16_t)dt_s;
                trip_point_t *pt = &s_buf[s_buf_count++];
                pt->lat_e7 = lat_e7;
                pt->lng_e7 = lng_e7;
                pt->speed_kmh_x10 = speed_kmh_x10;
                pt->dt_s = dt_clamped;

                float add_m = (step_m > TRIP_MAX_STEP_DIST_M) ? TRIP_MAX_STEP_DIST_M : step_m;
                s_distance_accum_m += add_m;
                s_duration_s += (uint32_t)dt_clamped;
                if (speed_kmh_x10 > s_max_speed_kmh_x10) {
                    s_max_speed_kmh_x10 = speed_kmh_x10;
                }

                s_last_pt_lat_e7 = lat_e7;
                s_last_pt_lng_e7 = lng_e7;
                s_last_pt_us = now_us;
            }
        }
    }

    if (s_buf_count >= TRIP_BUF_CAP ||
        (s_buf_count > 0U && (now_us - s_last_flush_us) >= TRIP_FLUSH_INTERVAL_US)) {
        (void)flush_buffer_locked(now_us);
    }

    xSemaphoreGive(s_mutex);
}

void trip_store_tick_idle(void)
{
    if (!s_initialized || s_mutex == NULL) {
        return;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_recording) {
        int64_t now_us = esp_timer_get_time();
        if ((now_us - s_last_moving_us) >= TRIP_IDLE_STOP_US) {
            flush_and_close_locked();
        } else if (s_buf_count > 0U &&
                   (now_us - s_last_flush_us) >= TRIP_FLUSH_INTERVAL_US) {
            (void)flush_buffer_locked(now_us);
        }
    }
    xSemaphoreGive(s_mutex);
}

void trip_store_flush_and_close(void)
{
    if (!s_initialized || s_mutex == NULL) {
        return;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    flush_and_close_locked();
    xSemaphoreGive(s_mutex);
}

void trip_store_get_stats(trip_store_stats_t *out)
{
    if (out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    if (s_mutex == NULL) {
        out->enabled = s_enabled;
        return;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    out->enabled = s_enabled;
    out->recording = s_recording;
    out->quota_kb = get_quota_kb_locked();

    if (s_initialized && map_store_is_ready() && s_trips_dir[0] != '\0') {
        DIR *dir = opendir(s_trips_dir);
        if (dir != NULL) {
            uint64_t total_bytes = 0ULL;
            uint16_t count = 0U;
            struct dirent *ent = NULL;
            while ((ent = readdir(dir)) != NULL) {
                uint32_t tid = 0U;
                if (!parse_trip_filename(ent->d_name, &tid)) {
                    continue;
                }
                char path[64];
                if (!build_trip_path(tid, path, sizeof(path))) {
                    continue;
                }
                struct stat st;
                if (stat(path, &st) == 0 && S_ISREG(st.st_mode)) {
                    total_bytes += (uint64_t)st.st_size;
                    if (count < UINT16_MAX) {
                        count++;
                    }
                }
            }
            closedir(dir);
            out->trip_count = count;
            out->used_kb = (total_bytes == 0ULL)
                               ? 0U
                               : (uint32_t)((total_bytes + 1023ULL) / 1024ULL);
        }
    }
    xSemaphoreGive(s_mutex);
}

static void insert_summary_desc(trip_store_summary_t *list, size_t *io_count,
                                size_t max_items, const trip_store_summary_t *item)
{
    size_t count = *io_count;
    size_t pos = count;
    for (size_t i = 0U; i < count; i++) {
        if (item->trip_id > list[i].trip_id) {
            pos = i;
            break;
        }
    }
    if (pos >= max_items) {
        return;
    }
    size_t new_count = (count < max_items) ? (count + 1U) : max_items;
    for (size_t i = new_count - 1U; i > pos; i--) {
        list[i] = list[i - 1U];
    }
    list[pos] = *item;
    *io_count = new_count;
}

size_t trip_store_list(trip_store_summary_t *out_list, size_t max_items)
{
    if (out_list == NULL || max_items == 0U || !s_initialized ||
        s_mutex == NULL || !map_store_is_ready()) {
        return 0U;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    size_t count = 0U;
    DIR *dir = opendir(s_trips_dir);
    if (dir != NULL) {
        struct dirent *ent = NULL;
        while ((ent = readdir(dir)) != NULL) {
            uint32_t tid = 0U;
            if (!parse_trip_filename(ent->d_name, &tid)) {
                continue;
            }

            trip_store_summary_t item = {0};
            if (s_recording && tid == s_active_trip_id) {
                item.trip_id = s_active_trip_id;
                item.distance_m = (uint32_t)lroundf(s_distance_accum_m);
                item.duration_s = s_duration_s;
                item.max_speed_kmh_x10 = s_max_speed_kmh_x10;
                item.point_count = (uint16_t)(s_flushed_points + s_buf_count);
                insert_summary_desc(out_list, &count, max_items, &item);
                continue;
            }

            char path[64];
            if (!build_trip_path(tid, path, sizeof(path))) {
                continue;
            }
            FILE *f = fopen(path, "rb");
            if (f == NULL) {
                continue;
            }
            uint8_t hdr[TRIP_HEADER_BYTES];
            size_t nread = fread(hdr, 1U, TRIP_HEADER_BYTES, f);
            fclose(f);

            if (nread != TRIP_HEADER_BYTES || read_u32_le(hdr) != TRIP_ATP_MAGIC) {
                continue;
            }
            item.trip_id = read_u32_le(hdr + 4U);
            item.distance_m = read_u32_le(hdr + 8U);
            item.duration_s = read_u32_le(hdr + 12U);
            item.max_speed_kmh_x10 = read_u16_le(hdr + 16U);
            item.point_count = read_u16_le(hdr + 18U);
            insert_summary_desc(out_list, &count, max_items, &item);
        }
        closedir(dir);
    }

    xSemaphoreGive(s_mutex);
    return count;
}

int trip_store_read_chunk(uint32_t trip_id, uint32_t offset, uint8_t *out_buf,
                          size_t max_len, uint32_t *out_total_size)
{
    if (!s_initialized || s_mutex == NULL || !map_store_is_ready() || trip_id == 0U) {
        return -1;
    }
    if (out_buf == NULL && max_len > 0U) {
        return -1;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    if (s_recording && trip_id == s_active_trip_id && s_file != NULL) {
        if (s_buf_count > 0U) {
            (void)flush_buffer_locked(esp_timer_get_time());
        }
        if (fseek(s_file, 0, SEEK_END) != 0) {
            xSemaphoreGive(s_mutex);
            return -1;
        }
        long sz_l = ftell(s_file);
        if (sz_l < 0) {
            xSemaphoreGive(s_mutex);
            return -1;
        }
        uint32_t total_size = (uint32_t)sz_l;
        if (out_total_size != NULL) {
            *out_total_size = total_size;
        }
        if (offset >= total_size || max_len == 0U) {
            xSemaphoreGive(s_mutex);
            return 0;
        }
        size_t avail = (size_t)(total_size - offset);
        size_t to_read = (avail < max_len) ? avail : max_len;
        if (fseek(s_file, (long)offset, SEEK_SET) != 0) {
            (void)fseek(s_file, 0, SEEK_END);
            xSemaphoreGive(s_mutex);
            return -1;
        }
        size_t nread = fread(out_buf, 1U, to_read, s_file);
        (void)fseek(s_file, 0, SEEK_END);
        xSemaphoreGive(s_mutex);
        return (int)nread;
    }

    char path[64];
    if (!build_trip_path(trip_id, path, sizeof(path))) {
        xSemaphoreGive(s_mutex);
        return -1;
    }

    struct stat st;
    if (stat(path, &st) != 0 || !S_ISREG(st.st_mode)) {
        xSemaphoreGive(s_mutex);
        return -1;
    }
    uint32_t total_size = (uint32_t)st.st_size;
    if (out_total_size != NULL) {
        *out_total_size = total_size;
    }
    if (offset >= total_size || max_len == 0U) {
        xSemaphoreGive(s_mutex);
        return 0;
    }

    FILE *f = fopen(path, "rb");
    if (f == NULL) {
        xSemaphoreGive(s_mutex);
        return -1;
    }
    if (fseek(f, (long)offset, SEEK_SET) != 0) {
        fclose(f);
        xSemaphoreGive(s_mutex);
        return -1;
    }
    size_t avail = (size_t)(total_size - offset);
    size_t to_read = (avail < max_len) ? avail : max_len;
    size_t nread = fread(out_buf, 1U, to_read, f);
    fclose(f);

    xSemaphoreGive(s_mutex);
    return (int)nread;
}

esp_err_t trip_store_delete(uint32_t trip_id)
{
    if (!s_initialized || s_mutex == NULL || !map_store_is_ready()) {
        return ESP_ERR_INVALID_STATE;
    }
    if (trip_id == 0U) {
        return ESP_ERR_INVALID_ARG;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    if (s_recording && trip_id == s_active_trip_id) {
        reset_recording_state_locked();
    }

    char path[64];
    if (!build_trip_path(trip_id, path, sizeof(path))) {
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_ARG;
    }

    esp_err_t err = ESP_OK;
    if (unlink(path) != 0) {
        err = (errno == ENOENT) ? ESP_ERR_NOT_FOUND : ESP_FAIL;
    }

    xSemaphoreGive(s_mutex);
    return err;
}

esp_err_t trip_store_clear_all(void)
{
    if (!s_initialized || s_mutex == NULL || !map_store_is_ready()) {
        return ESP_ERR_INVALID_STATE;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    if (s_recording) {
        reset_recording_state_locked();
    }

    DIR *dir = opendir(s_trips_dir);
    if (dir != NULL) {
        struct dirent *ent = NULL;
        while ((ent = readdir(dir)) != NULL) {
            uint32_t tid = 0U;
            if (!parse_trip_filename(ent->d_name, &tid)) {
                continue;
            }
            char path[64];
            if (build_trip_path(tid, path, sizeof(path))) {
                (void)unlink(path);
            }
        }
        closedir(dir);
    }

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}
