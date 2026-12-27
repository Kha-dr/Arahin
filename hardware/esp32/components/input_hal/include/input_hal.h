#ifndef INPUT_HAL_H
#define INPUT_HAL_H

#include <stdbool.h>
#include <stdint.h>
#include "ble_arahin.h"
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    INPUT_EVT_SIGNAL = 0,
    INPUT_EVT_SLEEP_REQ,
    INPUT_EVT_WAKE_REQ,
} arahin_input_event_type_t;

typedef struct {
    arahin_input_event_type_t type;
    arahin_kilas_signal_t signal;
    uint16_t param1;
    uint16_t param2;
} arahin_input_event_t;

/**
 * @brief Initialize physical button ISRs/debounce task and optional touch driver.
 * @param event_queue Pre-created FreeRTOS queue of `arahin_input_event_t`.
 */
esp_err_t input_hal_init(QueueHandle_t event_queue);

/**
 * @brief Toggle instant single-tap reporting (0ms delay, skips double-tap window).
 * @param enable True to emit single-tap immediately on touch-up; false for normal double-tap detection.
 */
void input_hal_set_instant_tap(bool enable);

/**
 * @brief Emit an input event to the registered event queue.
 */
void input_hal_emit(arahin_input_event_type_t type, arahin_kilas_signal_t signal,
                    uint16_t param1, uint16_t param2);

/**
 * @brief Start default GPIO button ISR and debounce task.
 * @param single_button_nav_mode True for 1-button non-touch navigation mapping on BOOT.
 */
esp_err_t input_hal_start_default_buttons(bool single_button_nav_mode);

/**
 * @brief Start CST9217 I2C touch driver and gesture task (returns ESP_ERR_NOT_SUPPORTED if !BOARD_HAS_TOUCH).
 */
esp_err_t input_hal_start_cst9217_touch(void);

/**
 * @brief Board-owned input initialization hook (weak default provided by input_hal).
 */
esp_err_t board_input_init(void);

#ifdef __cplusplus
}
#endif

#endif // INPUT_HAL_H
