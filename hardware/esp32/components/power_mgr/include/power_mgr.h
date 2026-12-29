#ifndef POWER_MGR_H
#define POWER_MGR_H

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    WAKEUP_REASON_COLD_BOOT = 0,
    WAKEUP_REASON_BOOT_BUTTON,
    WAKEUP_REASON_PWR_BUTTON,
    WAKEUP_REASON_TIMER,
    WAKEUP_REASON_OTHER,
} wakeup_reason_t;

// Runs board_power_early_init() and latches power / status LED outputs
void power_mgr_early_init(void);

// Runs board_power_init() and configures battery ADC if BOARD_HAS_BATTERY_ADC is enabled
esp_err_t power_mgr_init(void);

// Returns true if external power or charging is detected
bool power_mgr_is_charging(void);

// Returns true if battery voltage sensing is available on this board
bool power_mgr_is_battery_available(void);

// Returns battery voltage in millivolts (0 if unavailable or failed)
uint32_t power_mgr_get_battery_voltage_mv(void);

// Returns the wakeup cause for the current boot/wake cycle
wakeup_reason_t power_mgr_get_wakeup_cause(void);

// Enters light sleep (sleep_ms == 0 waits indefinitely for GPIO wakeup)
esp_err_t power_mgr_enter_light_sleep(uint32_t sleep_ms);

// Enters deep sleep (sleep_seconds == 0 waits indefinitely for EXT1 button wakeup)
void power_mgr_enter_deep_sleep(uint32_t sleep_seconds);

// Drops power latch if available, otherwise falls back to indefinite deep sleep
void power_mgr_power_off(void);

#ifdef __cplusplus
}
#endif

#endif // POWER_MGR_H
