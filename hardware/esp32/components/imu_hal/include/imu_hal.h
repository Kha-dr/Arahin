#ifndef IMU_HAL_H
#define IMU_HAL_H

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize the QMI8658 IMU on a shared I2C master bus and start the fusion task.
 * @param shared_i2c_bus Existing `i2c_master_bus_handle_t` handle.
 */
esp_err_t imu_hal_init(void *shared_i2c_bus);

/**
 * @brief Return true if the IMU driver and fusion task initialized successfully.
 */
bool imu_hal_is_ready(void);

/**
 * @brief Switch IMU polling cadence between awake (20 ms) and sleep (150 ms) modes.
 */
void imu_hal_set_sleep_mode(bool sleeping);

/**
 * @brief Feed GPS course-over-ground and speed into the gyro+GPS heading fusion filter.
 * @param heading_deg GPS heading in degrees [0..359].
 * @param speed_kmh_x10 Ground speed in 0.1 km/h units.
 */
void imu_hal_feed_gps(uint16_t heading_deg, uint16_t speed_kmh_x10);

/**
 * @brief Read the current fused heading in degrees [0..359].
 * @return true if ready and anchored to a heading, false otherwise.
 */
bool imu_hal_get_fused_heading(uint16_t *out_heading_deg);

/**
 * @brief Consume and clear the latched Wake-on-Motion trigger flag.
 */
bool imu_hal_take_motion_wake(void);

/**
 * @brief Return true if physical motion was detected within the last 1.5 seconds.
 */
bool imu_hal_is_moving(void);

#ifdef __cplusplus
}
#endif

#endif // IMU_HAL_H
