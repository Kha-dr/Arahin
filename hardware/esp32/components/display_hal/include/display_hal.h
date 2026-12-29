#ifndef DISPLAY_HAL_H
#define DISPLAY_HAL_H

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"
#include "esp_lvgl_port.h"
#include "sdkconfig.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize display controller hardware and register LVGL display via esp_lvgl_port.
 */
esp_err_t display_hal_init(void);

/**
 * @brief Return the registered LVGL display handle (NULL before display_hal_init succeeds).
 */
lv_display_t *display_hal_get_lv_disp(void);

/**
 * @brief Set display brightness percentage (0..100).
 */
esp_err_t display_hal_set_brightness(uint8_t pct);

/**
 * @brief Cycle brightness through predefined steps and apply the next level.
 */
esp_err_t display_hal_step_brightness(void);

/**
 * @brief Enter or exit display sleep (dims backlight/DCS and toggles panel output).
 */
esp_err_t display_hal_set_sleep(bool sleep);

/**
 * @brief Wake display from sleep (ramping brightness when supported) or apply target brightness.
 */
esp_err_t display_hal_wake(uint8_t target_pct);

/**
 * @brief Put display into sleep mode.
 */
esp_err_t display_hal_sleep(void);

/**
 * @brief Set display rotation index (0=0 deg, 1=90 deg, 2=180 deg, 3=270 deg).
 */
esp_err_t display_hal_set_rotation(uint8_t rot_idx); /* 0=0, 1=90, 2=180, 3=270 */

/**
 * @brief Get current display rotation index (0=0 deg, 1=90 deg, 2=180 deg, 3=270 deg).
 */
uint8_t display_hal_get_rotation(void);

#ifdef CONFIG_ARAHIN_DEV_METRICS
/**
 * @brief Return and reset average display flush + wait duration in microseconds.
 */
uint32_t display_hal_take_flush_us_avg(void);

/**
 * @brief Return and reset rendered LVGL display frame count (LV_EVENT_REFR_READY).
 */
uint32_t display_hal_take_frame_count(void);
#endif

#ifdef __cplusplus
}
#endif

#endif // DISPLAY_HAL_H
