#ifndef ROUTE_REROUTE_H
#define ROUTE_REROUTE_H

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    REROUTE_RES_NONE = 0,
    REROUTE_RES_OK = 1,
    REROUTE_RES_NO_TILES = 2,
    REROUTE_RES_NO_PATH = 3,
} reroute_result_t;

esp_err_t route_reroute_init(void);
bool route_reroute_request(int32_t from_lat_e7, int32_t from_lng_e7,
                           int32_t to_lat_e7, int32_t to_lng_e7,
                           uint16_t rejoin_idx);
reroute_result_t route_reroute_take_result(void);
bool route_reroute_is_busy(void);

#ifdef __cplusplus
}
#endif

#endif /* ROUTE_REROUTE_H */
