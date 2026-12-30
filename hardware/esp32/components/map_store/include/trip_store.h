#ifndef TRIP_STORE_H
#define TRIP_STORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define TRIP_ATP_MAGIC 0x31505441U /* "ATP1" LE */

typedef struct {
    uint32_t trip_id;
    uint32_t distance_m;
    uint32_t duration_s;
    uint16_t max_speed_kmh_x10;
    uint16_t point_count;
} trip_store_summary_t;

typedef struct {
    uint16_t trip_count;
    uint32_t used_kb;
    uint32_t quota_kb;
    bool recording;
    bool enabled;
} trip_store_stats_t;

typedef enum {
    TRIP_REC_IDLE = 0,
    TRIP_REC_WAIT_GPS = 1,
    TRIP_REC_ACTIVE = 2,
} trip_rec_state_t;

esp_err_t trip_store_init(void);
void trip_store_set_enabled(bool enabled);
bool trip_store_is_enabled(void);
trip_rec_state_t trip_store_toggle_manual(bool has_gps_fix, uint32_t *out_saved_dist_m);
trip_rec_state_t trip_store_get_rec_state(void);
void trip_store_feed_fix(int32_t lat_e7, int32_t lng_e7, uint16_t speed_kmh_x10, uint32_t utc_sec_of_day, bool has_time);
void trip_store_tick_idle(void);
void trip_store_flush_and_close(void);
void trip_store_get_stats(trip_store_stats_t *out);
size_t trip_store_list(trip_store_summary_t *out_list, size_t max_items);
int trip_store_read_chunk(uint32_t trip_id, uint32_t offset, uint8_t *out_buf, size_t max_len, uint32_t *out_total_size);
esp_err_t trip_store_delete(uint32_t trip_id);
esp_err_t trip_store_clear_all(void);

#ifdef __cplusplus
}
#endif

#endif /* TRIP_STORE_H */
