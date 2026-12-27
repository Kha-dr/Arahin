#include <stddef.h>
#include <stdint.h>
#include "board_config.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "input_hal.h"

static const char *TAG = "board_gc9a01_round";

esp_err_t board_power_early_init(void)
{
    ESP_LOGI(TAG, "Early init (GC9A01 Round)");
    return ESP_OK;
}

void board_power_pre_sleep(void)
{
    ESP_LOGI(TAG, "Pre-sleep hook (GC9A01 Round)");
#if defined(BOARD_DISP_BL_PIN) && (BOARD_DISP_BL_PIN >= 0)
    if (GPIO_IS_VALID_OUTPUT_GPIO(BOARD_DISP_BL_PIN)) {
        gpio_set_level((gpio_num_t)BOARD_DISP_BL_PIN, !BOARD_DISP_BL_ACTIVE_LVL);
    }
#endif
}

void board_light_sleep_pins_init(void)
{
    static const int s_keep_pins[] = BOARD_LIGHT_SLEEP_KEEP_PINS;
    int kept = 0;
    for (size_t i = 0; i < sizeof(s_keep_pins) / sizeof(s_keep_pins[0]); i++) {
        int pin = s_keep_pins[i];
        if (pin >= 0 && GPIO_IS_VALID_GPIO(pin)) {
            gpio_sleep_sel_dis((gpio_num_t)pin);
            kept++;
        }
    }
    if (kept == 0) {
        ESP_LOGW(TAG, "light sleep: 0 pins kept");
    } else {
        ESP_LOGI(TAG, "light sleep: %d pins kept", kept);
    }
}

esp_err_t board_input_init(void)
{
    return input_hal_start_default_buttons(true);
}
