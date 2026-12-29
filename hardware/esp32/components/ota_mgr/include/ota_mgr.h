#pragma once

#include <stdbool.h>

#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Initialize the wireless BLE OTA manager, worker task, and BLE RX callback.
 */
esp_err_t ota_mgr_init(void);

/**
 * @brief Return true while an OTA firmware transfer is actively in progress.
 */
bool ota_mgr_is_active(void);

/**
 * @brief Notify OTA manager of BLE disconnection so any in-progress transfer is aborted cleanly.
 */
void ota_mgr_on_ble_disconnected(void);

#ifdef __cplusplus
}
#endif
