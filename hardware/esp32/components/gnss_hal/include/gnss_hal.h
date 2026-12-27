#pragma once

#include <stdbool.h>

#include "ble_arahin.h"
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize optional onboard GNSS UART receiver and parser task.
 *        Returns ESP_OK immediately as a no-op when BOARD_HAS_GNSS == 0.
 */
esp_err_t gnss_hal_init(void);

/**
 * @brief Return true if a valid, non-stale (<5s) GNSS RMC fix is available.
 */
bool gnss_hal_has_fix(void);

/**
 * @brief Fill an arahin_telemetry_sync_t snapshot from live standalone GNSS state.
 * @return true if a fresh fix was copied into @p out, false otherwise.
 */
bool gnss_hal_get_telemetry(arahin_telemetry_sync_t *out);

#ifdef __cplusplus
}
#endif
