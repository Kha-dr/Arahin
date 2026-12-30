#include "input_hal.h"

#include <stddef.h>
#include "board_config.h"
#include "esp_log.h"

static const char *TAG = "input_hal";
static QueueHandle_t s_out_queue = NULL;
static volatile bool s_hold_reroute_armed = false;

void input_hal_set_hold_reroute_armed(bool armed)
{
    s_hold_reroute_armed = armed;
}

bool input_hal_is_hold_reroute_armed(void)
{
    return s_hold_reroute_armed;
}

void input_hal_emit(arahin_input_event_type_t type, arahin_kilas_signal_t signal,
                    uint16_t param1, uint16_t param2)
{
    if (s_out_queue == NULL) {
        return;
    }
    const arahin_input_event_t evt = {
        .type = type,
        .signal = signal,
        .param1 = param1,
        .param2 = param2,
    };
    if (xQueueSend(s_out_queue, &evt, 0) != pdTRUE) {
        ESP_LOGW(TAG, "Input event queue full, dropping type=%d sig=0x%02X",
                 (int)type, (unsigned)signal);
    }
}

esp_err_t __attribute__((weak)) board_input_init(void)
{
    esp_err_t ret = input_button_init(false);
    if (ret != ESP_OK) {
        return ret;
    }
#if BOARD_HAS_TOUCH
    ret = input_touch_init();
#endif
    return ret;
}

esp_err_t input_hal_init(QueueHandle_t event_queue)
{
    if (event_queue == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_out_queue != NULL) {
        return ESP_OK;
    }

    s_out_queue = event_queue;
    esp_err_t ret = board_input_init();
    if (ret != ESP_OK) {
        s_out_queue = NULL;
        return ret;
    }

    ESP_LOGI(TAG, "Input HAL initialized (BOOT=%d, PWR=%d, touch=%d)",
             BOARD_BTN_BOOT_PIN, BOARD_BTN_PWR_PIN, BOARD_HAS_TOUCH);
    return ESP_OK;
}
