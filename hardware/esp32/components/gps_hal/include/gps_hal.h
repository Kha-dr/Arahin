#ifndef GPS_HAL_H
#define GPS_HAL_H

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    int32_t lat_e7;
    int32_t lng_e7;
    uint16_t speed_kmh_x10;
    uint16_t heading_deg;
    uint16_t hdop_x10;
    uint8_t satellites;
    uint8_t fix_quality;
    uint8_t utc_hour;
    uint8_t utc_min;
    uint8_t utc_sec;
    bool has_time;
    bool has_fix;
    bool is_strong_fix;
    uint32_t fix_seq;
    int64_t last_fix_us;
} gps_hal_fix_t;

/**
 * @brief Probe and initialize the LC76G GNSS receiver on a shared I2C master bus.
 * @param shared_i2c_bus Existing `i2c_master_bus_handle_t` handle.
 */
esp_err_t gps_hal_init(void *shared_i2c_bus);

/**
 * @brief Return true if the GNSS receiver was detected and its polling task is running.
 */
bool gps_hal_is_present(void);

/**
 * @brief Copy the latest GNSS fix snapshot, clearing stale fixes older than 5 seconds.
 * @return true if the receiver is present and currently holds a fresh fix.
 */
bool gps_hal_get_fix(gps_hal_fix_t *out_fix);

/**
 * @brief Switch GNSS polling cadence between awake (250 ms) and sleep (1500 ms) modes.
 */
void gps_hal_set_sleep_mode(bool sleeping);

#ifdef __cplusplus
}
#endif

#endif // GPS_HAL_H
