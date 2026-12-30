#ifndef ROUTE_STORE_H
#define ROUTE_STORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "board_config.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define AKR_MAGIC_0              0x4BU
#define AKR_MAGIC_1              0x52U
#define AKR_VERSION              0x01U
#define AKR_HEADER_BYTES         16U

#define AKR_FLAG_APPROACH_LEADIN (1U << 0)
#define AKR_FLAG_IS_BREADCRUMB   (1U << 1)
#define AKR_FLAG_HAS_ELEVATION   0x04U
#define AKR_FLAG_HAS_WAYPOINTS   0x08U
#define AKR_MAX_WAYPOINTS        16U

#define AKR_MAX_ROUTE_BYTES      (AKR_HEADER_BYTES + ((size_t)(BOARD_ROUTE_MAX_POINTS - 1U) * 4U) + (((size_t)BOARD_ROUTE_MAX_POINTS + 3U) / 4U) + 1U + (AKR_MAX_WAYPOINTS * 2U))

esp_err_t route_store_init(void);
esp_err_t route_store_put_akr(uint16_t route_id, const uint8_t *buf, size_t len, uint16_t *out_point_count);
void route_store_clear(void);

bool route_store_has_route(void);
bool route_store_has_nav_route(void);
bool route_store_is_approach_leadin(void);
bool route_store_is_breadcrumb(void);
uint32_t route_store_get_generation(void);

bool route_store_eval_look_ahead(int32_t live_lat_e7, int32_t live_lng_e7, float look_ahead_m,
                                 int32_t *out_lat_e7, int32_t *out_lng_e7,
                                 float *out_bearing_deg, float *out_remaining_m,
                                 uint16_t *io_hint_idx, uint16_t *out_la_idx);

bool route_store_eval_off_route(int32_t lat_e7, int32_t lng_e7, float *out_dist_m,
                                int32_t *out_target_lat_e7, int32_t *out_target_lng_e7,
                                uint16_t *out_rejoin_idx, bool *out_is_before_start);

bool route_store_nearest_distance_and_bearing(int32_t lat_e7, int32_t lng_e7,
                                              float *out_dist_m, float *out_bearing_deg);

uint8_t route_store_get_upcoming_level_cue(uint16_t hint_idx, float lookahead_m);

esp_err_t route_store_splice_rejoin(const int32_t *lat_e7, const int32_t *lng_e7,
                                    uint16_t prefix_count, uint16_t rejoin_idx);

bool route_store_project(int32_t cam_lat_e7, int32_t cam_lng_e7,
                         float cam_heading_deg, float scale_px_per_m,
                         int32_t disp_w, int32_t disp_h, int32_t rider_y_px,
                         bool is_3d, uint8_t tilt_deg,
                         uint16_t *io_hint_idx,
                         int16_t *out_x, int16_t *out_y,
                         uint8_t *out_seg_elev,
                         uint8_t max_out_pts, uint8_t *out_count);

bool route_store_get_dest_screen_pos(int32_t cam_lat_e7, int32_t cam_lng_e7,
                                     float cam_heading_deg, float scale_px_per_m,
                                     int32_t disp_w, int32_t disp_h, int32_t rider_y_px,
                                     bool is_3d, uint8_t tilt_deg,
                                     uint16_t hint_idx, float max_dist_m,
                                     int16_t *out_x, int16_t *out_y, float *out_dist_m);

uint8_t route_store_get_waypoint_screen_positions(int32_t cam_lat_e7, int32_t cam_lng_e7,
                                                  float cam_heading_deg, float scale_px_per_m,
                                                  int32_t disp_w, int32_t disp_h, int32_t rider_y_px,
                                                  bool is_3d, uint8_t tilt_deg,
                                                  uint16_t hint_idx, float max_dist_m,
                                                  int16_t *out_x, int16_t *out_y,
                                                  uint8_t max_out);

#ifdef __cplusplus
}
#endif

#endif /* ROUTE_STORE_H */
