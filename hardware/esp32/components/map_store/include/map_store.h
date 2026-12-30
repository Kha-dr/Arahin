#ifndef MAP_STORE_H
#define MAP_STORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define AKT_GRID_STEPS_PER_DEG 200
#define AKT_MAGIC_0            0x4BU
#define AKT_MAGIC_1            0x54U
#define AKT_VERSION            2U
#define AKT_HEADER_BYTES       12U
#define AKT_MAX_TILE_BYTES     8192U
#define AKT_COORD_MAX          65535

#define AKT_FLAG_HAS_ELEVATION 0x01U
#define AKT_FLAG_HAS_ONEWAY    0x02U
#define AKT_FLAG_HAS_LANES     0x04U
#define AKT_FLAG_COORD_U16     0x08U
#define AKT_FLAG_HAS_LAND      0x10U
#define AKT_LAND_KIND_WATER    0U
#define AKT_LAND_KIND_PARK     1U
#define AKT_LAND_KIND_RAIL     2U
#define ROAD_ELEV_TUNNEL       0U
#define ROAD_ELEV_GROUND       1U
#define ROAD_ELEV_BRIDGE       2U
#define ROAD_ELEV_UPPER        3U

static inline uint8_t akt_wire_to_elev(uint8_t wire)
{
    switch (wire & 0x03U) {
    case 0U: return ROAD_ELEV_GROUND;
    case 1U: return ROAD_ELEV_BRIDGE;
    case 2U: return ROAD_ELEV_UPPER;
    default: return ROAD_ELEV_TUNNEL;
    }
}

typedef enum {
    MAP_STORE_BACKEND_NONE  = 0,
    MAP_STORE_BACKEND_SD    = 1,
    MAP_STORE_BACKEND_FLASH = 2,
} map_store_backend_t;

typedef struct {
    uint8_t  backend;
    uint32_t cached_tiles;
    uint32_t free_kb;
    uint32_t total_kb;
} map_store_stats_t;

typedef struct {
    uint8_t  flags;
    uint16_t tier0_count;
    uint16_t tier1_count;
    uint16_t tier2_count;
    uint16_t crc16;
} akt_tile_header_t;

typedef struct {
    int32_t           tx;
    int32_t           ty;
    akt_tile_header_t hdr;
    const uint8_t    *body;
    size_t            body_len;
} map_store_tile_view_t;

/* Pure .akt codec APIs */
uint16_t akt_crc16_ccitt(const uint8_t *data, size_t len);
bool akt_parse_header(const uint8_t *data, size_t len, akt_tile_header_t *out);
void akt_latlng_to_tile(int32_t lat_e7, int32_t lng_e7, int32_t *out_tx, int32_t *out_ty);

/* Store lifecycle & tile access APIs */
esp_err_t map_store_init(void);
bool map_store_is_ready(void);
map_store_backend_t map_store_get_backend(void);
const char *map_store_get_mount_path(void);
void map_store_get_stats(map_store_stats_t *out);
bool map_store_has_tile(int32_t tx, int32_t ty);
bool map_store_has_tile_crc(int32_t tx, int32_t ty, uint16_t expected_crc);
esp_err_t map_store_put_tile(int32_t tx, int32_t ty, const uint8_t *data, size_t len);
esp_err_t map_store_clear_all(void);
bool map_store_read_tile_copy(int32_t tx, int32_t ty, uint8_t *out_buf, size_t buf_cap, size_t *out_len);
uint32_t map_store_get_generation(void);

#ifdef __cplusplus
}
#endif

#endif /* MAP_STORE_H */
