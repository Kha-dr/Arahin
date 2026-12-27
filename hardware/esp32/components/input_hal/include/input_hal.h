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

#ifdef __cplusplus
}
#endif

#endif // INPUT_HAL_H
