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
    INPUT_EVT_EXPLORE_PAN,
    INPUT_EVT_EXPLORE_ZOOM,
    INPUT_EVT_HOLD_PROGRESS,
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
 * @brief Toggle Explore Mode touch capture (bezel/right-edge zoom slider + free 2D pan).
 * @param enable True to capture explore pan/zoom events; false for normal touch gestures.
 */
void input_hal_set_explore_mode(bool enable);

/**
 * @brief Sync current HUD zoom level (0..1000) so double-tap-drag zoom starts seamlessly.
 */
void input_hal_sync_zoom_norm(uint16_t norm_0_1000);

/**
 * @brief Arm/disarm 1.0 s Hold-to-Reroute progress events on touch and BOOT button.
 * @param armed True when a reroute/off-route hold action is armed.
 */
void input_hal_set_hold_reroute_armed(bool armed);

/**
 * @brief Return whether Hold-to-Reroute progress events are currently armed.
 */
bool input_hal_is_hold_reroute_armed(void);

/**
 * @brief Emit an input event to the registered event queue.
 */
void input_hal_emit(arahin_input_event_type_t type, arahin_kilas_signal_t signal,
                    uint16_t param1, uint16_t param2);

/**
 * @brief Start GPIO button driver (BOOT and optional GPIO PWR).
 * @param has_external_pwr True if board has an external PMU/I2C PWR button.
 */
esp_err_t input_button_init(bool has_external_pwr);

/**
 * @brief Inject a PMU/I2C-backed PWR button press into the button double-click state machine.
 */
void input_button_on_pwr_press(void);

/**
 * @brief Start CST9217 I2C touch driver and gesture task (returns ESP_ERR_NOT_SUPPORTED if !BOARD_HAS_TOUCH).
 */
esp_err_t input_touch_init(void);

/**
 * @brief Return the active I2C master bus handle created by the touch driver (NULL if not started).
 */
void *input_hal_get_touch_i2c_bus(void);

/**
 * @brief Board-owned input initialization hook (weak default provided by input_hal).
 */
esp_err_t board_input_init(void);

#ifdef __cplusplus
}
#endif

#endif // INPUT_HAL_H
