#include "input_hal.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include "board_config.h"
#include "display_hal.h"
#include "driver/gpio.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/task.h"

#if BOARD_HAS_TOUCH
#if BOARD_TOUCH_CONTROLLER != BOARD_TOUCH_CTRL_CST9217
#error "Unsupported BOARD_TOUCH_CONTROLLER: only BOARD_TOUCH_CTRL_CST9217 is supported"
#endif
#include "driver/i2c_master.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_touch_cst9217.h"
#endif

static const char *TAG = "input_hal";

#define BTN_RAW_QUEUE_DEPTH        16
#define BTN_DEBOUNCE_US            30000LL
#define BTN_DOUBLE_CLICK_US        350000LL
#define BTN_LONG_PRESS_US          800000LL
#define BTN_SLEEP_PRESS_US         2500000LL
#define BTN_TASK_STACK_SIZE        3072
#define BTN_TASK_PRIO              5

#define BTN_ID_BOOT                0U
#define BTN_ID_PWR                 1U
#define BTN_COUNT                  2U

typedef struct {
    uint8_t btn_id;
    uint8_t level;
    int64_t ts_us;
} btn_raw_evt_t;

typedef struct {
    int pin;
    bool enabled;
    bool stable_pressed;
    bool long_handled;
    bool sleep_handled;
    int64_t last_edge_us;
    int64_t press_start_us;
} btn_state_t;

static QueueHandle_t s_out_queue = NULL;
static QueueHandle_t s_btn_raw_queue = NULL;
static btn_state_t s_btns[BTN_COUNT];
static volatile bool s_instant_tap = false;
static bool s_single_btn_nav_mode = false;

void input_hal_set_instant_tap(bool enable)
{
    s_instant_tap = enable;
}

static void emit_event(arahin_input_event_type_t type, arahin_kilas_signal_t signal,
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

void input_hal_emit(arahin_input_event_type_t type, arahin_kilas_signal_t signal,
                    uint16_t param1, uint16_t param2)
{
    emit_event(type, signal, param1, param2);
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
        .ts_us = esp_timer_get_time(),
    };
    BaseType_t hp_woken = pdFALSE;
    xQueueSendFromISR(s_btn_raw_queue, &raw, &hp_woken);
    if (hp_woken == pdTRUE) {
        portYIELD_FROM_ISR();
    }
}

static void button_task(void *arg)
{
    (void)arg;
    bool boot_tap_pending = false;
    int64_t boot_tap_deadline_us = 0;

    for (;;) {
        int64_t now_us = esp_timer_get_time();
        TickType_t wait_ticks = portMAX_DELAY;

        bool any_pressed = (s_btns[BTN_ID_BOOT].stable_pressed || s_btns[BTN_ID_PWR].stable_pressed);
        if (any_pressed) {
            wait_ticks = pdMS_TO_TICKS(50);
        } else if (boot_tap_pending) {
            int64_t rem_us = boot_tap_deadline_us - now_us;
            wait_ticks = (rem_us > 0) ? pdMS_TO_TICKS((uint32_t)((rem_us + 999LL) / 1000LL)) : 0;
        }

        btn_raw_evt_t raw;
        if (xQueueReceive(s_btn_raw_queue, &raw, wait_ticks) == pdTRUE) {
            btn_state_t *b = &s_btns[raw.btn_id];
            if (!b->enabled) {
                continue;
            }
            if ((raw.ts_us - b->last_edge_us) < BTN_DEBOUNCE_US) {
                continue;
            }
            b->last_edge_us = raw.ts_us;

            bool pressed = (raw.level == 0U);
            if (pressed == b->stable_pressed) {
                continue;
            }
            b->stable_pressed = pressed;

            if (pressed) {
                b->press_start_us = raw.ts_us;
                b->long_handled = false;
                b->sleep_handled = false;
            } else {
                int64_t held_us = raw.ts_us - b->press_start_us;
                if (raw.btn_id == BTN_ID_PWR) {
                    if (!b->long_handled && held_us >= BTN_DEBOUNCE_US) {
                        emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_TOGGLE_TBT, 0, 0);
                    }
                } else {
                    if (b->sleep_handled) {
                        boot_tap_pending = false;
                    } else if (held_us >= BTN_LONG_PRESS_US) {
                        boot_tap_pending = false;
                        emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_CYCLE_THEME, 0, 0);
                    } else if (!s_single_btn_nav_mode && s_btns[BTN_ID_PWR].enabled) {
                        emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_STEP_BRIGHTNESS, 0, 0);
                    } else if (boot_tap_pending && raw.ts_us <= boot_tap_deadline_us) {
                        boot_tap_pending = false;
                        emit_event(INPUT_EVT_SIGNAL,
                                   s_single_btn_nav_mode ? ARAHIN_SIGNAL_RECENTER_GPS : ARAHIN_SIGNAL_TOGGLE_TBT,
                                   0, 0);
                    } else {
                        boot_tap_pending = true;
                        boot_tap_deadline_us = raw.ts_us + BTN_DOUBLE_CLICK_US;
                    }
                }
            }
        }

        now_us = esp_timer_get_time();

        if (s_btns[BTN_ID_PWR].enabled && s_btns[BTN_ID_PWR].stable_pressed && !s_btns[BTN_ID_PWR].long_handled) {
            if ((now_us - s_btns[BTN_ID_PWR].press_start_us) >= BTN_LONG_PRESS_US) {
                s_btns[BTN_ID_PWR].long_handled = true;
                emit_event(INPUT_EVT_SLEEP_REQ, ARAHIN_SIGNAL_NONE, 0, 0);
            }
        }

        if (!s_btns[BTN_ID_PWR].enabled && s_btns[BTN_ID_BOOT].stable_pressed && !s_btns[BTN_ID_BOOT].sleep_handled) {
            if ((now_us - s_btns[BTN_ID_BOOT].press_start_us) >= BTN_SLEEP_PRESS_US) {
                s_btns[BTN_ID_BOOT].sleep_handled = true;
                boot_tap_pending = false;
                emit_event(INPUT_EVT_SLEEP_REQ, ARAHIN_SIGNAL_NONE, 0, 0);
            }
        }

        if (boot_tap_pending && !s_btns[BTN_ID_BOOT].stable_pressed && now_us >= boot_tap_deadline_us) {
            boot_tap_pending = false;
            emit_event(INPUT_EVT_SIGNAL,
                       s_single_btn_nav_mode ? ARAHIN_SIGNAL_SWITCH_DASHBOARD : ARAHIN_SIGNAL_STEP_BRIGHTNESS,
                       0, 0);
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
    return ESP_OK;
}

#if BOARD_HAS_TOUCH
#define TOUCH_I2C_PORT             I2C_NUM_0
#define TOUCH_I2C_FREQ_HZ          400000U
#define TOUCH_POLL_IDLE_MS         20U
#define TOUCH_POLL_ACTIVE_MS       10U
#define TOUCH_DOUBLE_TAP_US        380000LL
#define TOUCH_RELEASE_DEBOUNCE_US  35000LL
#define TOUCH_ACTION_COOLDOWN_US   140000LL
#define TOUCH_LONG_PRESS_US        700000LL
#define TOUCH_SWIPE_THRESH_PX      (((BOARD_DISPLAY_HEIGHT / 10) > 24) ? (BOARD_DISPLAY_HEIGHT / 10) : 24)
#define TOUCH_DRAG_STEP_PX         (((BOARD_DISPLAY_HEIGHT / 40) > 6) ? (BOARD_DISPLAY_HEIGHT / 40) : 6)
#define TOUCH_DRAG_MIN_INTERVAL_US 75000LL
#define TOUCH_TAP_MAX_TRAVEL_PX    (((BOARD_DISPLAY_WIDTH / 14) > 14) ? (BOARD_DISPLAY_WIDTH / 14) : 14)
#define TOUCH_AXIS_LOCK_PX         (((BOARD_DISPLAY_WIDTH / 16) > 12) ? (BOARD_DISPLAY_WIDTH / 16) : 12)
#define TOUCH_TASK_STACK_SIZE      4096
#define TOUCH_TASK_PRIO            4

enum {
    TOUCH_AXIS_NONE = 0,
    TOUCH_AXIS_HORIZ,
    TOUCH_AXIS_VERT,
    TOUCH_AXIS_DIAGONAL,
};

static i2c_master_bus_handle_t s_touch_bus = NULL;
static esp_lcd_touch_handle_t s_tp = NULL;
static TaskHandle_t s_touch_task = NULL;

static void IRAM_ATTR touch_isr_callback(esp_lcd_touch_handle_t tp)
{
    (void)tp;
    if (s_touch_task == NULL) {
        return;
    }
    BaseType_t hp_woken = pdFALSE;
    vTaskNotifyGiveFromISR(s_touch_task, &hp_woken);
    if (hp_woken == pdTRUE) {
        portYIELD_FROM_ISR();
    }
}

static void touch_task(void *arg)
{
    (void)arg;
    bool touch_active = false;
    bool long_press_handled = false;
    bool tap_pending = false;
    int64_t tap_deadline_us = 0;
    uint16_t tap_x = 0;
    uint16_t tap_y = 0;

    int64_t down_ts_us = 0;
    int64_t release_ts_us = 0;
    int64_t cooldown_until_us = 0;
    int64_t last_drag_emit_us = 0;
    uint16_t start_x = 0;
    uint16_t start_y = 0;
    uint16_t drag_anchor_y = 0;
    bool drag_scrubbed = false;
    int axis = TOUCH_AXIS_NONE;
    uint16_t last_x = 0;
    uint16_t last_y = 0;
    uint16_t max_travel = 0;

    for (;;) {
        uint32_t poll_ms = touch_active ? TOUCH_POLL_ACTIVE_MS : TOUCH_POLL_IDLE_MS;
        (void)ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(poll_ms));
        int64_t now_us = esp_timer_get_time();

        uint16_t x = 0;
        uint16_t y = 0;
        uint8_t point_cnt = 0;
        bool is_touched = false;

        esp_err_t ret = esp_lcd_touch_read_data(s_tp);
        if (ret == ESP_OK) {
            is_touched = esp_lcd_touch_get_coordinates(s_tp, &x, &y, NULL, &point_cnt, 1) && (point_cnt > 0U);
        }

        if (is_touched) {
                if (x >= BOARD_DISPLAY_WIDTH) {
                    x = BOARD_DISPLAY_WIDTH - 1;
                }
                if (y >= BOARD_DISPLAY_HEIGHT) {
                    y = BOARD_DISPLAY_HEIGHT - 1;
                }

                uint8_t rot = display_hal_get_rotation();
                if (rot == 1U) {
                    uint16_t nx = y;
                    uint16_t ny = (uint16_t)((BOARD_DISPLAY_WIDTH - 1U) - x);
                    x = nx;
                    y = ny;
                } else if (rot == 2U) {
                    x = (uint16_t)((BOARD_DISPLAY_WIDTH - 1U) - x);
                    y = (uint16_t)((BOARD_DISPLAY_HEIGHT - 1U) - y);
                } else if (rot == 3U) {
                    uint16_t nx = (uint16_t)((BOARD_DISPLAY_HEIGHT - 1U) - y);
                    uint16_t ny = x;
                    x = nx;
                    y = ny;
                }

                release_ts_us = 0;

                if (!touch_active) {
                    if (now_us < cooldown_until_us) {
                        continue;
                    }
                    touch_active = true;
                    long_press_handled = false;
                    axis = TOUCH_AXIS_NONE;
                    drag_scrubbed = false;
                    down_ts_us = now_us;
                    start_x = x;
                    start_y = y;
                    drag_anchor_y = y;
                    last_x = x;
                    last_y = y;
                    max_travel = 0;
                    ESP_LOGI(TAG, "Touch down (%u, %u)", (unsigned)x, (unsigned)y);
                } else {
                    last_x = x;
                    last_y = y;
                    uint16_t travel = (uint16_t)(abs((int)x - (int)start_x) + abs((int)y - (int)start_y));
                    if (travel > max_travel) {
                        max_travel = travel;
                    }
                    if (!long_press_handled) {
                        int adx = abs((int)x - (int)start_x);
                        int ady = abs((int)y - (int)start_y);
                        if (axis == TOUCH_AXIS_NONE &&
                            (adx >= TOUCH_AXIS_LOCK_PX || ady >= TOUCH_AXIS_LOCK_PX)) {
                            if (adx >= (ady * 2)) {
                                axis = TOUCH_AXIS_HORIZ;
                            } else if (ady >= (adx * 2)) {
                                axis = TOUCH_AXIS_VERT;
                            } else {
                                axis = TOUCH_AXIS_DIAGONAL;
                            }
                            tap_pending = false;
                        }
                        if (axis == TOUCH_AXIS_NONE && max_travel <= TOUCH_TAP_MAX_TRAVEL_PX &&
                            (now_us - down_ts_us) >= TOUCH_LONG_PRESS_US) {
                            long_press_handled = true;
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGI(TAG, "Touch gesture: LONG_PRESS -> CYCLE_THEME (%u, %u)",
                                     (unsigned)last_x, (unsigned)last_y);
                            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_CYCLE_THEME, last_x, last_y);
                        } else if (axis == TOUCH_AXIS_VERT) {
                            int32_t drag_dy = (int32_t)y - (int32_t)drag_anchor_y;
                            if ((now_us - last_drag_emit_us) >= TOUCH_DRAG_MIN_INTERVAL_US) {
                                if (drag_dy <= -TOUCH_DRAG_STEP_PX) {
                                    drag_scrubbed = true;
                                    drag_anchor_y = y;
                                    last_drag_emit_us = now_us;
                                    emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD,
                                               (uint16_t)(-drag_dy), (uint16_t)BOARD_DISPLAY_HEIGHT);
                                } else if (drag_dy >= TOUCH_DRAG_STEP_PX) {
                                    drag_scrubbed = true;
                                    drag_anchor_y = y;
                                    last_drag_emit_us = now_us;
                                    emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_LOOK_AHEAD_BACK,
                                               (uint16_t)drag_dy, (uint16_t)BOARD_DISPLAY_HEIGHT);
                                }
                            }
                        }
                    }
                }
            } else if (touch_active) {
                if (release_ts_us == 0) {
                    release_ts_us = now_us;
                }
                if ((now_us - release_ts_us) < TOUCH_RELEASE_DEBOUNCE_US) {
                    continue;
                }
                release_ts_us = 0;
                touch_active = false;
                if (!long_press_handled) {
                    if (axis == TOUCH_AXIS_HORIZ) {
                        int32_t dx = (int32_t)last_x - (int32_t)start_x;
                        if (dx <= -TOUCH_SWIPE_THRESH_PX) {
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGI(TAG, "Touch gesture: SWIPE_LEFT -> SWITCH_DASHBOARD (dx=%ld)", (long)dx);
                            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_SWITCH_DASHBOARD, last_x, last_y);
                        } else if (dx >= TOUCH_SWIPE_THRESH_PX) {
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGI(TAG, "Touch gesture: SWIPE_RIGHT -> PREV_SCREEN (dx=%ld)", (long)dx);
                            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_PREV_SCREEN, last_x, last_y);
                        }
                    } else if (axis == TOUCH_AXIS_VERT) {
                        (void)drag_scrubbed;
                        cooldown_until_us = now_us + (TOUCH_ACTION_COOLDOWN_US / 2);
                    } else if (axis == TOUCH_AXIS_DIAGONAL) {
                        /* Ignore ambiguous diagonal swipes */
                    } else if (max_travel <= TOUCH_TAP_MAX_TRAVEL_PX) {
                        int64_t dur_us = now_us - down_ts_us;
                        if (dur_us >= TOUCH_LONG_PRESS_US) {
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGI(TAG, "Touch gesture: LONG_PRESS -> CYCLE_THEME (%u, %u)",
                                     (unsigned)last_x, (unsigned)last_y);
                            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_CYCLE_THEME, last_x, last_y);
                        } else if (s_instant_tap) {
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGI(TAG, "Touch gesture: INSTANT_TAP -> TOGGLE_TBT (%u, %u)",
                                     (unsigned)last_x, (unsigned)last_y);
                            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_TOGGLE_TBT, last_x, last_y);
                        } else if (tap_pending && now_us <= tap_deadline_us) {
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGI(TAG, "Touch gesture: DOUBLE_TAP -> RECENTER_GPS (%u, %u)",
                                     (unsigned)last_x, (unsigned)last_y);
                            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_RECENTER_GPS, last_x, last_y);
                        } else {
                            tap_pending = true;
                            tap_deadline_us = now_us + TOUCH_DOUBLE_TAP_US;
                            tap_x = last_x;
                            tap_y = last_y;
                        }
                    }
                }
            }

        if (tap_pending && !touch_active && now_us >= tap_deadline_us) {
            tap_pending = false;
            ESP_LOGI(TAG, "Touch gesture: SINGLE_TAP -> TOGGLE_TBT (%u, %u)",
                     (unsigned)tap_x, (unsigned)tap_y);
            emit_event(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_TOGGLE_TBT, tap_x, tap_y);
        }
    }
}

esp_err_t input_hal_start_cst9217_touch(void)
{
    const i2c_master_bus_config_t bus_cfg = {
        .i2c_port = TOUCH_I2C_PORT,
        .sda_io_num = (gpio_num_t)BOARD_TOUCH_I2C_SDA_PIN,
        .scl_io_num = (gpio_num_t)BOARD_TOUCH_I2C_SCL_PIN,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    esp_err_t ret = i2c_new_master_bus(&bus_cfg, &s_touch_bus);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Touch I2C master bus init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    esp_lcd_panel_io_i2c_config_t tp_io_cfg = ESP_LCD_TOUCH_IO_I2C_CST9217_CONFIG();
    tp_io_cfg.dev_addr = BOARD_TOUCH_I2C_ADDR;
    tp_io_cfg.scl_speed_hz = TOUCH_I2C_FREQ_HZ;

    esp_lcd_panel_io_handle_t tp_io = NULL;
    ret = esp_lcd_new_panel_io_i2c_v2(s_touch_bus, &tp_io_cfg, &tp_io);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "CST9217 panel IO init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    const esp_lcd_touch_config_t tp_cfg = {
        .x_max = BOARD_DISPLAY_WIDTH,
        .y_max = BOARD_DISPLAY_HEIGHT,
        .rst_gpio_num = (gpio_num_t)BOARD_TOUCH_RST_PIN,
        .int_gpio_num = (gpio_num_t)BOARD_TOUCH_INT_PIN,
        .levels = {
            .reset = 0,
            .interrupt = 0,
        },
        .flags = {
            .swap_xy = 0,
            .mirror_x = 0,
            .mirror_y = 0,
        },
        .interrupt_callback = (BOARD_TOUCH_INT_PIN >= 0) ? touch_isr_callback : NULL,
    };
    ret = esp_lcd_touch_new_i2c_cst9217(tp_io, &tp_cfg, &s_tp);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "CST9217 touch driver init failed: %s", esp_err_to_name(ret));
        return ret;
    }

#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
    if (xTaskCreatePinnedToCore(touch_task, "touch_hal", TOUCH_TASK_STACK_SIZE, NULL,
                                TOUCH_TASK_PRIO, &s_touch_task, 0) != pdPASS) {
#else
    if (xTaskCreate(touch_task, "touch_hal", TOUCH_TASK_STACK_SIZE, NULL,
                    TOUCH_TASK_PRIO, &s_touch_task) != pdPASS) {
#endif
        ESP_LOGE(TAG, "Failed to create touch_hal task");
        return ESP_ERR_NO_MEM;
    }

    ESP_LOGI(TAG, "CST9217 touch initialized at 0x%02X (SDA=%d, SCL=%d, INT=%d, RST=%d)",
             BOARD_TOUCH_I2C_ADDR, BOARD_TOUCH_I2C_SDA_PIN,
             BOARD_TOUCH_I2C_SCL_PIN, BOARD_TOUCH_INT_PIN, BOARD_TOUCH_RST_PIN);
    return ESP_OK;
}
#else
esp_err_t input_hal_start_cst9217_touch(void)
{
    return ESP_ERR_NOT_SUPPORTED;
}
#endif // BOARD_HAS_TOUCH

esp_err_t input_hal_start_default_buttons(bool single_button_nav_mode)
{
    s_single_btn_nav_mode = single_button_nav_mode;

    if (s_btn_raw_queue != NULL) {
        return ESP_OK;
    }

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
#endif

    if (xTaskCreate(button_task, "btn_hal", BTN_TASK_STACK_SIZE, NULL,
                    BTN_TASK_PRIO, NULL) != pdPASS) {
        ESP_LOGE(TAG, "Failed to create btn_hal task");
        return ESP_ERR_NO_MEM;
    }

    ESP_LOGI(TAG, "Default buttons started (BOOT=%d, PWR=%d, single_nav=%d)",
             BOARD_BTN_BOOT_PIN, BOARD_BTN_PWR_PIN, single_button_nav_mode ? 1 : 0);
    return ESP_OK;
}

esp_err_t __attribute__((weak)) board_input_init(void)
{
    (void)input_hal_start_default_buttons(!BOARD_HAS_TOUCH);
#if BOARD_HAS_TOUCH
    (void)input_hal_start_cst9217_touch();
#endif
    return ESP_OK;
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
