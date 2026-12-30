#include "input_hal.h"

#include <stdbool.h>
#include <stdint.h>
#include "board_config.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"

static const char *TAG = "input_button";

#define BTN_RAW_QUEUE_DEPTH        16
#define BTN_DEBOUNCE_US            30000LL
#define BTN_DOUBLE_CLICK_US        380000LL
#define BTN_HOLD_REROUTE_START_US  200000LL
#define BTN_HOLD_REROUTE_FULL_US   1000000LL
#define BTN_HOLD_REROUTE_SPAN_MS   800LL
#define BTN_HOLD_REROUTE_STEP_US   33000LL
#define BTN_TASK_STACK_SIZE        3072
#define BTN_TASK_PRIO              3

#define BTN_ID_BOOT                0U
#define BTN_ID_PWR                 1U
#define BTN_COUNT                  2U

typedef struct {
    uint8_t btn_id;
    uint8_t level;
    bool synthetic;
    int64_t ts_us;
} btn_raw_evt_t;

typedef struct {
    int pin;
    bool enabled;
    bool stable_pressed;
    bool release_check_pending;
    bool tap_pending;
    bool hold_active;
    bool hold_consumed;
    int64_t last_edge_us;
    int64_t press_ts_us;
    int64_t last_hold_emit_us;
    int64_t tap_deadline_us;
    arahin_kilas_signal_t single_signal;
    uint16_t single_param1;
    arahin_kilas_signal_t double_signal;
} btn_state_t;

static QueueHandle_t s_btn_raw_queue = NULL;
static btn_state_t s_btns[BTN_COUNT];

void input_button_on_pwr_press(void)
{
    if (s_btn_raw_queue == NULL) {
        return;
    }
    const btn_raw_evt_t raw = {
        .btn_id = BTN_ID_PWR,
        .level = 0U,
        .synthetic = true,
        .ts_us = esp_timer_get_time(),
    };
    (void)xQueueSend(s_btn_raw_queue, &raw, 0);
}

static void IRAM_ATTR button_isr_handler(void *arg)
{
    uintptr_t btn_id = (uintptr_t)arg;
    if (s_btn_raw_queue == NULL || btn_id >= BTN_COUNT) {
        return;
    }
    const btn_raw_evt_t raw = {
        .btn_id = (uint8_t)btn_id,
        .level = (uint8_t)gpio_get_level((gpio_num_t)s_btns[btn_id].pin),
        .synthetic = false,
        .ts_us = esp_timer_get_time(),
    };
    BaseType_t hp_woken = pdFALSE;
    xQueueSendFromISR(s_btn_raw_queue, &raw, &hp_woken);
    if (hp_woken == pdTRUE) {
        portYIELD_FROM_ISR();
    }
}

static void handle_btn_click(btn_state_t *b, int64_t ts_us)
{
    if (b->tap_pending && ts_us <= b->tap_deadline_us) {
        b->tap_pending = false;
        input_hal_emit(INPUT_EVT_SIGNAL, b->double_signal, 0, 0);
    } else {
        b->tap_pending = true;
        b->tap_deadline_us = ts_us + BTN_DOUBLE_CLICK_US;
    }
}

static void button_task(void *arg)
{
    (void)arg;

    for (;;) {
        int64_t now_us = esp_timer_get_time();
        int64_t next_deadline_us = INT64_MAX;

        for (uint8_t i = 0; i < BTN_COUNT; i++) {
            const btn_state_t *b = &s_btns[i];
            if (b->release_check_pending) {
                int64_t d = b->last_edge_us + BTN_DEBOUNCE_US;
                if (d < next_deadline_us) {
                    next_deadline_us = d;
                }
            }
            if (b->tap_pending && b->tap_deadline_us < next_deadline_us) {
                next_deadline_us = b->tap_deadline_us;
            }
            if (i == BTN_ID_BOOT && b->stable_pressed && !b->hold_consumed &&
                input_hal_is_hold_reroute_armed()) {
                int64_t full_d = b->press_ts_us + BTN_HOLD_REROUTE_FULL_US;
                int64_t d = b->hold_active
                    ? (b->last_hold_emit_us + BTN_HOLD_REROUTE_STEP_US)
                    : (b->press_ts_us + BTN_HOLD_REROUTE_START_US);
                if (d > full_d) {
                    d = full_d;
                }
                if (d < next_deadline_us) {
                    next_deadline_us = d;
                }
            }
        }

        TickType_t wait_ticks = portMAX_DELAY;
        if (next_deadline_us != INT64_MAX) {
            int64_t rem_us = next_deadline_us - now_us;
            if (rem_us <= 0) {
                wait_ticks = 0;
            } else {
                wait_ticks = pdMS_TO_TICKS((uint32_t)((rem_us + 999LL) / 1000LL));
                if (wait_ticks == 0) {
                    wait_ticks = 1;
                }
            }
        }

        btn_raw_evt_t raw;
        if (xQueueReceive(s_btn_raw_queue, &raw, wait_ticks) == pdTRUE) {
            if (raw.btn_id < BTN_COUNT) {
                btn_state_t *b = &s_btns[raw.btn_id];
                if (raw.synthetic) {
                    if ((raw.ts_us - b->last_edge_us) >= BTN_DEBOUNCE_US) {
                        b->last_edge_us = raw.ts_us;
                        handle_btn_click(b, raw.ts_us);
                    }
                } else if (b->enabled) {
                    if ((raw.ts_us - b->last_edge_us) < BTN_DEBOUNCE_US) {
                        if (b->stable_pressed && raw.level != 0U) {
                            b->release_check_pending = true;
                        }
                    } else {
                        bool pressed = (raw.level == 0U);
                        if (pressed != b->stable_pressed) {
                            b->last_edge_us = raw.ts_us;
                            b->stable_pressed = pressed;
                            b->release_check_pending = false;
                            if (pressed) {
                                b->press_ts_us = raw.ts_us;
                                b->hold_active = false;
                                b->hold_consumed = false;
                                b->last_hold_emit_us = 0;
                                handle_btn_click(b, raw.ts_us);
                            } else {
                                if (raw.btn_id == BTN_ID_BOOT && b->hold_active) {
                                    b->hold_active = false;
                                    input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 0, 0);
                                }
                                b->hold_consumed = false;
                            }
                        }
                    }
                }
            }
        }

        now_us = esp_timer_get_time();
        for (uint8_t i = 0; i < BTN_COUNT; i++) {
            btn_state_t *b = &s_btns[i];
            if (b->release_check_pending && (now_us - b->last_edge_us) >= BTN_DEBOUNCE_US) {
                b->release_check_pending = false;
                if (b->pin >= 0 && gpio_get_level((gpio_num_t)b->pin) != 0) {
                    b->stable_pressed = false;
                    b->last_edge_us = now_us;
                    if (i == BTN_ID_BOOT && b->hold_active) {
                        b->hold_active = false;
                        input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 0, 0);
                    }
                    b->hold_consumed = false;
                }
            }
            if (i == BTN_ID_BOOT && b->stable_pressed && !b->hold_consumed) {
                if (input_hal_is_hold_reroute_armed()) {
                    int64_t elapsed_us = now_us - b->press_ts_us;
                    if (elapsed_us >= BTN_HOLD_REROUTE_FULL_US) {
                        b->hold_active = false;
                        b->hold_consumed = true;
                        b->tap_pending = false;
                        input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 1000, 2);
                    } else if (elapsed_us >= BTN_HOLD_REROUTE_START_US &&
                               (!b->hold_active ||
                                (now_us - b->last_hold_emit_us) >= BTN_HOLD_REROUTE_STEP_US)) {
                        b->hold_active = true;
                        b->tap_pending = false;
                        b->last_hold_emit_us = now_us;
                        int64_t elapsed_ms = elapsed_us / 1000LL;
                        uint16_t permille = (uint16_t)(((elapsed_ms - 200LL) * 1000LL) /
                                                       BTN_HOLD_REROUTE_SPAN_MS);
                        if (permille > 1000U) {
                            permille = 1000U;
                        }
                        input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, permille, 1);
                    }
                } else if (b->hold_active) {
                    b->hold_active = false;
                    input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 0, 0);
                }
            }
            if (b->tap_pending && now_us >= b->tap_deadline_us) {
                b->tap_pending = false;
                input_hal_emit(INPUT_EVT_SIGNAL, b->single_signal, b->single_param1, 0);
            }
        }
    }
}

static esp_err_t configure_button_gpio(uint8_t btn_id, int pin)
{
    if (pin < 0 || !GPIO_IS_VALID_GPIO(pin)) {
        return ESP_ERR_INVALID_ARG;
    }
    const gpio_config_t cfg = {
        .pin_bit_mask = (1ULL << pin),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_ANYEDGE,
    };
    esp_err_t ret = gpio_config(&cfg);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Button GPIO %d config failed: %s", pin, esp_err_to_name(ret));
        return ret;
    }
    ret = gpio_isr_handler_add((gpio_num_t)pin, button_isr_handler, (void *)(uintptr_t)btn_id);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Button GPIO %d ISR add failed: %s", pin, esp_err_to_name(ret));
        return ret;
    }
    s_btns[btn_id].pin = pin;
    s_btns[btn_id].enabled = true;
    s_btns[btn_id].stable_pressed = (gpio_get_level((gpio_num_t)pin) == 0);
    s_btns[btn_id].last_edge_us = esp_timer_get_time() - BTN_DEBOUNCE_US;
    return ESP_OK;
}

esp_err_t input_button_init(bool has_external_pwr)
{
    if (s_btn_raw_queue != NULL) {
        return ESP_OK;
    }

    s_btns[BTN_ID_BOOT] = (btn_state_t){
        .pin = -1,
        .single_signal = ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD,
        .single_param1 = 100,
        .double_signal = ARAHIN_SIGNAL_RECENTER_GPS,
    };
    s_btns[BTN_ID_PWR] = (btn_state_t){
        .pin = -1,
        .enabled = has_external_pwr,
        .last_edge_us = esp_timer_get_time() - BTN_DEBOUNCE_US,
        .single_signal = ARAHIN_SIGNAL_LOOK_AHEAD_BACK,
        .single_param1 = 100,
        .double_signal = ARAHIN_SIGNAL_SWITCH_DASHBOARD,
    };

    s_btn_raw_queue = xQueueCreate(BTN_RAW_QUEUE_DEPTH, sizeof(btn_raw_evt_t));
    if (s_btn_raw_queue == NULL) {
        ESP_LOGE(TAG, "Failed to create button raw queue");
        return ESP_ERR_NO_MEM;
    }

    esp_err_t ret = gpio_install_isr_service(0);
    if (ret != ESP_OK && ret != ESP_ERR_INVALID_STATE) {
        ESP_LOGE(TAG, "gpio_install_isr_service failed: %s", esp_err_to_name(ret));
        return ret;
    }

    ret = configure_button_gpio(BTN_ID_BOOT, BOARD_BTN_BOOT_PIN);
    if (ret != ESP_OK) {
        return ret;
    }

#if BOARD_BTN_PWR_PIN >= 0
    ret = configure_button_gpio(BTN_ID_PWR, BOARD_BTN_PWR_PIN);
    if (ret != ESP_OK) {
        return ret;
    }
    bool has_pwr = true;
#else
    bool has_pwr = has_external_pwr;
#endif

#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
    if (xTaskCreatePinnedToCore(button_task, "btn_hal", BTN_TASK_STACK_SIZE, NULL,
                                BTN_TASK_PRIO, NULL, 0) != pdPASS) {
#else
    if (xTaskCreate(button_task, "btn_hal", BTN_TASK_STACK_SIZE, NULL,
                    BTN_TASK_PRIO, NULL) != pdPASS) {
#endif
        ESP_LOGE(TAG, "Failed to create btn_hal task");
        return ESP_ERR_NO_MEM;
    }

    ESP_LOGI(TAG, "Buttons initialized (BOOT=%d, PWR=%d, has_pwr=%d)",
             BOARD_BTN_BOOT_PIN, BOARD_BTN_PWR_PIN, has_pwr ? 1 : 0);
    return ESP_OK;
}
