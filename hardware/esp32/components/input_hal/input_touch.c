#include "input_hal.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include "board_config.h"

#if BOARD_HAS_TOUCH
#if BOARD_TOUCH_CONTROLLER != BOARD_TOUCH_CTRL_CST9217
#error "Unsupported BOARD_TOUCH_CONTROLLER: only BOARD_TOUCH_CTRL_CST9217 is supported"
#endif

#include <math.h>
#include "display_hal.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_touch_cst9217.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "input_touch";

#define TOUCH_I2C_PORT             I2C_NUM_0
#define TOUCH_I2C_FREQ_HZ          400000U
#define TOUCH_POLL_IDLE_MS         20U
#define TOUCH_POLL_ACTIVE_MS       10U
#define TOUCH_DOUBLE_TAP_US        380000LL
#define TOUCH_RELEASE_DEBOUNCE_US  35000LL
#define TOUCH_ACTION_COOLDOWN_US   140000LL
#define TOUCH_LONG_PRESS_US        700000LL
#define TOUCH_HOLD_REROUTE_START_US 220000LL
#define TOUCH_HOLD_REROUTE_FULL_US  1000000LL
#define TOUCH_HOLD_REROUTE_SPAN_MS  780LL
#define TOUCH_HOLD_REROUTE_STEP_US  33000LL
#define TOUCH_HOLD_REROUTE_DRAG_PX  16
#define TOUCH_SWIPE_THRESH_PX      (((BOARD_DISPLAY_HEIGHT / 10) > 24) ? (BOARD_DISPLAY_HEIGHT / 10) : 24)
#define TOUCH_DRAG_STEP_PX         (((BOARD_DISPLAY_HEIGHT / 40) > 6) ? (BOARD_DISPLAY_HEIGHT / 40) : 6)
#define TOUCH_DRAG_MIN_INTERVAL_US 75000LL
#define TOUCH_EXPLORE_MIN_INTERVAL_US 33000LL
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

static volatile bool s_instant_tap = false;
static volatile bool s_explore_mode = false;
static volatile uint16_t s_synced_zoom_norm = 360U;
static i2c_master_bus_handle_t s_touch_bus = NULL;
static esp_lcd_touch_handle_t s_tp = NULL;
static TaskHandle_t s_touch_task = NULL;

void input_hal_set_instant_tap(bool enable)
{
    s_instant_tap = enable;
}

void input_hal_set_explore_mode(bool enable)
{
    s_explore_mode = enable;
}

void input_hal_sync_zoom_norm(uint16_t norm_0_1000)
{
    s_synced_zoom_norm = (norm_0_1000 > 1000U) ? 1000U : norm_0_1000;
}

static uint16_t eval_zoom_slider_norm(uint16_t x, uint16_t y)
{
#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    float cx = (float)BOARD_DISPLAY_WIDTH * 0.5f;
    float cy = (float)BOARD_DISPLAY_HEIGHT * 0.5f;
    float rx = (float)x - cx;
    float ry = cy - (float)y;
    float ang_deg = atan2f(ry, rx) * (180.0f / 3.14159265f);
    float norm_f = (ang_deg + 48.0f) * (1000.0f / 96.0f);
    if (norm_f < 0.0f) {
        norm_f = 0.0f;
    } else if (norm_f > 1000.0f) {
        norm_f = 1000.0f;
    }
    return (uint16_t)(norm_f + 0.5f);
#else
    float y_bot = (float)BOARD_DISPLAY_HEIGHT * 0.82f;
    float y_top = (float)BOARD_DISPLAY_HEIGHT * 0.18f;
    float span = y_bot - y_top;
    float norm_f = (span > 0.0f) ? (((y_bot - (float)y) / span) * 1000.0f) : 500.0f;
    if (norm_f < 0.0f) {
        norm_f = 0.0f;
    } else if (norm_f > 1000.0f) {
        norm_f = 1000.0f;
    }
    return (uint16_t)(norm_f + 0.5f);
#endif
}

static bool hit_test_zoom_slider(uint16_t x, uint16_t y, uint16_t *out_norm)
{
#if (BOARD_DISPLAY_SHAPE == BOARD_SHAPE_CIRCLE)
    float cx = (float)BOARD_DISPLAY_WIDTH * 0.5f;
    float cy = (float)BOARD_DISPLAY_HEIGHT * 0.5f;
    float R = ((BOARD_DISPLAY_WIDTH < BOARD_DISPLAY_HEIGHT) ? BOARD_DISPLAY_WIDTH : BOARD_DISPLAY_HEIGHT) * 0.5f;
    float rx = (float)x - cx;
    float ry = cy - (float)y;
    float dist = hypotf(rx, ry);
    float ang_deg = atan2f(ry, rx) * (180.0f / 3.14159265f);
    if (dist < (R * 0.60f) || rx < (R * 0.25f) || fabsf(ang_deg) > 62.0f) {
        return false;
    }
#else
    int32_t edge_w = (BOARD_DISPLAY_WIDTH / 6 > 36) ? (BOARD_DISPLAY_WIDTH / 6) : 36;
    if ((int32_t)x < (BOARD_DISPLAY_WIDTH - edge_w) ||
        (int32_t)y < (BOARD_DISPLAY_HEIGHT * 12 / 100) ||
        (int32_t)y > (BOARD_DISPLAY_HEIGHT * 88 / 100)) {
        return false;
    }
#endif
    if (out_norm != NULL) {
        *out_norm = eval_zoom_slider_norm(x, y);
    }
    return true;
}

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
    bool explore_zoom_active = false;
    bool explore_dbltap_hold = false;
    bool explore_dbltap_zoom = false;
    uint16_t explore_dbltap_start_norm = 360;
    uint16_t explore_last_norm = 500;
    uint16_t pan_anchor_x = 0;
    uint16_t pan_anchor_y = 0;
    int64_t last_explore_emit_us = 0;
    bool hold_reroute_active = false;
    bool hold_reroute_done = false;
    int64_t last_hold_emit_us = 0;

    for (;;) {
        TickType_t wait_ticks;
        if (touch_active) {
            wait_ticks = pdMS_TO_TICKS(TOUCH_POLL_ACTIVE_MS);
        } else if (tap_pending) {
            int64_t rem_us = tap_deadline_us - esp_timer_get_time();
            if (rem_us <= 0) {
                wait_ticks = 0;
            } else {
                uint32_t rem_ms = (uint32_t)((rem_us + 999LL) / 1000LL);
                wait_ticks = pdMS_TO_TICKS(rem_ms);
                if (wait_ticks == 0) {
                    wait_ticks = 1;
                }
            }
        } else {
            wait_ticks = (BOARD_TOUCH_INT_PIN >= 0)
                ? portMAX_DELAY
                : pdMS_TO_TICKS(TOUCH_POLL_IDLE_MS);
        }
        (void)ulTaskNotifyTake(pdTRUE, wait_ticks);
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
                hold_reroute_active = false;
                hold_reroute_done = false;
                last_hold_emit_us = 0;
                ESP_LOGD(TAG, "Touch down (%u, %u)", (unsigned)x, (unsigned)y);
                if (s_explore_mode) {
                    pan_anchor_x = x;
                    pan_anchor_y = y;
                    explore_zoom_active = hit_test_zoom_slider(x, y, &explore_last_norm);
                    explore_dbltap_hold = false;
                    explore_dbltap_zoom = false;
                    if (explore_zoom_active) {
                        tap_pending = false;
                        last_explore_emit_us = now_us;
                        s_synced_zoom_norm = explore_last_norm;
                        input_hal_emit(INPUT_EVT_EXPLORE_ZOOM, ARAHIN_SIGNAL_NONE, explore_last_norm, 1);
                    } else if (tap_pending && now_us <= tap_deadline_us) {
                        /* 2nd touch of a double-tap: hold+slide vertically to zoom, or release to exit Explore */
                        explore_dbltap_hold = true;
                        explore_dbltap_start_norm = s_synced_zoom_norm;
                        explore_last_norm = s_synced_zoom_norm;
                    }
                } else {
                    explore_zoom_active = false;
                    explore_dbltap_hold = false;
                    explore_dbltap_zoom = false;
                }
            } else {
                last_x = x;
                last_y = y;
                uint16_t travel = (uint16_t)(abs((int)x - (int)start_x) + abs((int)y - (int)start_y));
                if (travel > max_travel) {
                    max_travel = travel;
                }
                if (s_explore_mode) {
                    if (explore_zoom_active) {
                        if ((now_us - last_explore_emit_us) >= TOUCH_EXPLORE_MIN_INTERVAL_US) {
                            uint16_t norm = eval_zoom_slider_norm(x, y);
                            if (abs((int)norm - (int)explore_last_norm) >= 8) {
                                explore_last_norm = norm;
                                s_synced_zoom_norm = norm;
                                last_explore_emit_us = now_us;
                                input_hal_emit(INPUT_EVT_EXPLORE_ZOOM, ARAHIN_SIGNAL_NONE, norm, 1);
                            }
                        }
                    } else if (explore_dbltap_hold) {
                        int32_t v_dy = (int32_t)start_y - (int32_t)y;
                        if (!explore_dbltap_zoom && abs((int)v_dy) >= 10) {
                            explore_dbltap_zoom = true;
                            tap_pending = false;
                            axis = TOUCH_AXIS_VERT;
                        }
                        if (explore_dbltap_zoom && (now_us - last_explore_emit_us) >= TOUCH_EXPLORE_MIN_INTERVAL_US) {
                            int32_t span = (BOARD_DISPLAY_HEIGHT * 55) / 100;
                            if (span < 40) {
                                span = 40;
                            }
                            int32_t next_norm = (int32_t)explore_dbltap_start_norm + ((v_dy * 1000) / span);
                            if (next_norm < 0) {
                                next_norm = 0;
                            } else if (next_norm > 1000) {
                                next_norm = 1000;
                            }
                            if (abs((int)next_norm - (int)explore_last_norm) >= 6) {
                                explore_last_norm = (uint16_t)next_norm;
                                s_synced_zoom_norm = explore_last_norm;
                                last_explore_emit_us = now_us;
                                input_hal_emit(INPUT_EVT_EXPLORE_ZOOM, ARAHIN_SIGNAL_NONE, explore_last_norm, 1);
                            }
                        }
                    } else if (max_travel >= TOUCH_TAP_MAX_TRAVEL_PX) {
                        tap_pending = false;
                        axis = TOUCH_AXIS_DIAGONAL;
                        if ((now_us - last_explore_emit_us) >= TOUCH_EXPLORE_MIN_INTERVAL_US &&
                            (abs((int)x - (int)pan_anchor_x) >= 4 || abs((int)y - (int)pan_anchor_y) >= 4)) {
                            int16_t dx = (int16_t)((int)x - (int)pan_anchor_x);
                            int16_t dy = (int16_t)((int)y - (int)pan_anchor_y);
                            pan_anchor_x = x;
                            pan_anchor_y = y;
                            last_explore_emit_us = now_us;
                            input_hal_emit(INPUT_EVT_EXPLORE_PAN, ARAHIN_SIGNAL_NONE,
                                           (uint16_t)dx, (uint16_t)dy);
                        }
                    }
                } else if (!long_press_handled) {
                    bool hold_armed = input_hal_is_hold_reroute_armed() && !s_instant_tap;
                    if (hold_armed) {
                        if (max_travel > TOUCH_HOLD_REROUTE_DRAG_PX) {
                            if (hold_reroute_active) {
                                hold_reroute_active = false;
                                input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 0, 0);
                            }
                        } else if (!hold_reroute_done) {
                            int64_t elapsed_us = now_us - down_ts_us;
                            if (elapsed_us >= TOUCH_HOLD_REROUTE_FULL_US) {
                                hold_reroute_active = false;
                                hold_reroute_done = true;
                                long_press_handled = true;
                                tap_pending = false;
                                cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                                input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 1000, 2);
                            } else if (elapsed_us >= TOUCH_HOLD_REROUTE_START_US &&
                                       (!hold_reroute_active ||
                                        (now_us - last_hold_emit_us) >= TOUCH_HOLD_REROUTE_STEP_US)) {
                                hold_reroute_active = true;
                                tap_pending = false;
                                last_hold_emit_us = now_us;
                                int64_t elapsed_ms = elapsed_us / 1000LL;
                                uint16_t permille = (uint16_t)(((elapsed_ms - 220LL) * 1000LL) /
                                                               TOUCH_HOLD_REROUTE_SPAN_MS);
                                if (permille > 1000U) {
                                    permille = 1000U;
                                }
                                input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, permille, 1);
                            }
                        }
                    } else if (hold_reroute_active) {
                        hold_reroute_active = false;
                        input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 0, 0);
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
                        if (!hold_armed && !hold_reroute_active && !hold_reroute_done &&
                            axis == TOUCH_AXIS_NONE && max_travel <= TOUCH_TAP_MAX_TRAVEL_PX &&
                            (now_us - down_ts_us) >= TOUCH_LONG_PRESS_US) {
                            long_press_handled = true;
                            tap_pending = false;
                            cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                            ESP_LOGD(TAG, "Touch gesture: LONG_PRESS -> CYCLE_THEME (%u, %u)",
                                     (unsigned)last_x, (unsigned)last_y);
                            input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_CYCLE_THEME, last_x, last_y);
                        } else if (axis == TOUCH_AXIS_VERT) {
                            int32_t drag_dy = (int32_t)y - (int32_t)drag_anchor_y;
                            if ((now_us - last_drag_emit_us) >= TOUCH_DRAG_MIN_INTERVAL_US) {
                                if (drag_dy <= -TOUCH_DRAG_STEP_PX) {
                                    drag_scrubbed = true;
                                    drag_anchor_y = y;
                                    last_drag_emit_us = now_us;
                                    input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD,
                                                   (uint16_t)(-drag_dy), (uint16_t)BOARD_DISPLAY_HEIGHT);
                                } else if (drag_dy >= TOUCH_DRAG_STEP_PX) {
                                    drag_scrubbed = true;
                                    drag_anchor_y = y;
                                    last_drag_emit_us = now_us;
                                    input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_LOOK_AHEAD_BACK,
                                                   (uint16_t)drag_dy, (uint16_t)BOARD_DISPLAY_HEIGHT);
                                }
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
            if (explore_zoom_active || explore_dbltap_zoom) {
                input_hal_emit(INPUT_EVT_EXPLORE_ZOOM, ARAHIN_SIGNAL_NONE, explore_last_norm, 0);
                explore_zoom_active = false;
                explore_dbltap_hold = false;
                explore_dbltap_zoom = false;
                cooldown_until_us = now_us + (TOUCH_ACTION_COOLDOWN_US / 2);
            } else if (hold_reroute_active) {
                explore_dbltap_hold = false;
                hold_reroute_active = false;
                input_hal_emit(INPUT_EVT_HOLD_PROGRESS, ARAHIN_SIGNAL_NONE, 0, 0);
            } else if (!long_press_handled) {
                explore_dbltap_hold = false;
                if (axis == TOUCH_AXIS_HORIZ) {
                    int32_t dx = (int32_t)last_x - (int32_t)start_x;
                    if (dx <= -TOUCH_SWIPE_THRESH_PX) {
                        tap_pending = false;
                        cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                        ESP_LOGD(TAG, "Touch gesture: SWIPE_LEFT -> SWITCH_DASHBOARD (dx=%ld)", (long)dx);
                        input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_SWITCH_DASHBOARD, last_x, last_y);
                    } else if (dx >= TOUCH_SWIPE_THRESH_PX) {
                        tap_pending = false;
                        cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                        ESP_LOGD(TAG, "Touch gesture: SWIPE_RIGHT -> PREV_SCREEN (dx=%ld)", (long)dx);
                        input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_PREV_SCREEN, last_x, last_y);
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
                        ESP_LOGD(TAG, "Touch gesture: LONG_PRESS -> CYCLE_THEME (%u, %u)",
                                 (unsigned)last_x, (unsigned)last_y);
                        input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_CYCLE_THEME, last_x, last_y);
                    } else if (s_instant_tap) {
                        tap_pending = false;
                        cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                        ESP_LOGD(TAG, "Touch gesture: INSTANT_TAP -> TOGGLE_TBT (%u, %u)",
                                 (unsigned)last_x, (unsigned)last_y);
                        input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_TOGGLE_TBT, last_x, last_y);
                    } else if (tap_pending && now_us <= tap_deadline_us) {
                        tap_pending = false;
                        cooldown_until_us = now_us + TOUCH_ACTION_COOLDOWN_US;
                        ESP_LOGD(TAG, "Touch gesture: DOUBLE_TAP -> RECENTER_GPS (%u, %u)",
                                 (unsigned)last_x, (unsigned)last_y);
                        input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_RECENTER_GPS, last_x, last_y);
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
            ESP_LOGD(TAG, "Touch gesture: SINGLE_TAP -> TOGGLE_TBT (%u, %u)",
                     (unsigned)tap_x, (unsigned)tap_y);
            input_hal_emit(INPUT_EVT_SIGNAL, ARAHIN_SIGNAL_TOGGLE_TBT, tap_x, tap_y);
        }
    }
}

esp_err_t input_touch_init(void)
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

void *input_hal_get_touch_i2c_bus(void)
{
    return (void *)s_touch_bus;
}
#else
void input_hal_set_instant_tap(bool enable)
{
    (void)enable;
}

void input_hal_set_explore_mode(bool enable)
{
    (void)enable;
}

void input_hal_sync_zoom_norm(uint16_t norm_0_1000)
{
    (void)norm_0_1000;
}

esp_err_t input_touch_init(void)
{
    return ESP_ERR_NOT_SUPPORTED;
}

void *input_hal_get_touch_i2c_bus(void)
{
    return NULL;
}
#endif // BOARD_HAS_TOUCH
