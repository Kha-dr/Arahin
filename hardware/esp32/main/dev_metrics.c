#include "dev_metrics.h"
#include "sdkconfig.h"

#ifndef CONFIG_ARAHIN_DEV_METRICS

void dev_metrics_init(void)
{
}

#else

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "ble_arahin.h"
#include "display_hal.h"
#include "esp_err.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hud_ui.h"
#include "soc/soc_caps.h"

#if SOC_USB_SERIAL_JTAG_SUPPORTED
#include "driver/usb_serial_jtag.h"
#endif

#define DEV_METRICS_TASK_STACK  4096U
#define DEV_METRICS_TASK_PRIO   1U
#define DEV_METRICS_TASK_CORE   0
#define DEV_METRICS_PERIOD_US   500000LL
#define DEV_METRICS_MAX_TASKS   32U

static const char *TAG = "dev_metrics";

static bool s_enabled = false;
static bool s_usb_jtag_ready = false;
static bool s_have_prev_rt = false;
static configRUN_TIME_COUNTER_TYPE s_prev_total_rt = 0;
static configRUN_TIME_COUNTER_TYPE s_prev_idle0_rt = 0;
static configRUN_TIME_COUNTER_TYPE s_prev_idle1_rt = 0;
static int64_t s_last_emit_us = 0;

static TaskStatus_t s_task_status[DEV_METRICS_MAX_TASKS];
static char s_cmd_buf[64];
static size_t s_cmd_len = 0U;
static char s_tx_buf[384];

static void emit_line(const char *str, size_t len)
{
    if (str == NULL || len == 0U) {
        return;
    }
#if SOC_USB_SERIAL_JTAG_SUPPORTED
    if (s_usb_jtag_ready) {
        (void)usb_serial_jtag_write_bytes(str, len, pdMS_TO_TICKS(10));
        return;
    }
#endif
    printf("%.*s", (int)len, str);
}

static void reset_metric_window(void)
{
    s_have_prev_rt = false;
    s_last_emit_us = esp_timer_get_time();
    hud_ui_take_perf_metrics(NULL, NULL, NULL);
    (void)display_hal_take_frame_count();
    (void)display_hal_take_flush_us_avg();
    (void)ble_arahin_take_drop_count();
}

static void handle_cmd_line(const char *line)
{
    while (*line == ' ' || *line == '\t') {
        line++;
    }
    if (strcmp(line, "METRIC 1") == 0) {
        static const char ack_on[] = "@METRIC_ACK {\"enabled\":1}\n";
        s_enabled = true;
        reset_metric_window();
        emit_line(ack_on, sizeof(ack_on) - 1U);
    } else if (strcmp(line, "METRIC 0") == 0) {
        static const char ack_off[] = "@METRIC_ACK {\"enabled\":0}\n";
        s_enabled = false;
        emit_line(ack_off, sizeof(ack_off) - 1U);
    } else if (strcmp(line, "PING") == 0) {
        static const char ack_pong[] = "@METRIC_ACK {\"pong\":1}\n";
        emit_line(ack_pong, sizeof(ack_pong) - 1U);
    }
}

static void poll_usb_commands(void)
{
#if SOC_USB_SERIAL_JTAG_SUPPORTED
    if (s_usb_jtag_ready) {
        uint8_t rx[64];
        int n = usb_serial_jtag_read_bytes(rx, sizeof(rx), pdMS_TO_TICKS(50));
        for (int i = 0; i < n; i++) {
            char ch = (char)rx[i];
            if (ch == '\r') {
                continue;
            }
            if (ch == '\n') {
                s_cmd_buf[s_cmd_len] = '\0';
                if (s_cmd_len > 0U) {
                    handle_cmd_line(s_cmd_buf);
                }
                s_cmd_len = 0U;
            } else if (s_cmd_len < (sizeof(s_cmd_buf) - 1U)) {
                s_cmd_buf[s_cmd_len++] = ch;
            } else {
                s_cmd_len = 0U;
            }
        }
        return;
    }
#endif
    vTaskDelay(pdMS_TO_TICKS(50));
}

static void sample_rtos_stats(int *out_cpu0, int *out_cpu1,
                              uint32_t *out_stk_main, uint32_t *out_stk_lvgl,
                              uint32_t *out_stk_ble)
{
    int cpu0 = 0;
    int cpu1 = 0;
    uint32_t stk_main = 0U;
    uint32_t stk_lvgl = 0U;
    uint32_t stk_ble = 0U;

#if (configUSE_TRACE_FACILITY == 1)
    configRUN_TIME_COUNTER_TYPE total_rt = 0;
    UBaseType_t n = uxTaskGetSystemState(s_task_status, DEV_METRICS_MAX_TASKS, &total_rt);
    configRUN_TIME_COUNTER_TYPE idle0_rt = 0;
    configRUN_TIME_COUNTER_TYPE idle1_rt = 0;
    bool found_idle0 = false;
    bool found_idle1 = false;

    for (UBaseType_t i = 0U; i < n; i++) {
        const TaskStatus_t *t = &s_task_status[i];
        const char *name = t->pcTaskName;
        if (name == NULL) {
            continue;
        }
        if (strcmp(name, "IDLE0") == 0 || strcmp(name, "IDLE") == 0) {
            idle0_rt = t->ulRunTimeCounter;
            found_idle0 = true;
        } else if (strcmp(name, "IDLE1") == 0) {
            idle1_rt = t->ulRunTimeCounter;
            found_idle1 = true;
        } else if (strcmp(name, "main") == 0) {
            stk_main = (uint32_t)t->usStackHighWaterMark * (uint32_t)sizeof(StackType_t);
        } else if (strcmp(name, "taskLVGL") == 0 || strcmp(name, "LVGL") == 0) {
            stk_lvgl = (uint32_t)t->usStackHighWaterMark * (uint32_t)sizeof(StackType_t);
        } else if (strcmp(name, "nimble_host") == 0) {
            stk_ble = (uint32_t)t->usStackHighWaterMark * (uint32_t)sizeof(StackType_t);
        }
    }

#if (configGENERATE_RUN_TIME_STATS == 1)
    if (s_have_prev_rt) {
        uint32_t dt_total = (uint32_t)(total_rt - s_prev_total_rt);
        if (dt_total > 0U) {
            if (found_idle0) {
                uint32_t dt_idle0 = (uint32_t)(idle0_rt - s_prev_idle0_rt);
                if (dt_idle0 < dt_total) {
                    cpu0 = (int)(((uint64_t)(dt_total - dt_idle0) * 100ULL + (dt_total / 2U)) / dt_total);
                }
            }
            if (found_idle1) {
                uint32_t dt_idle1 = (uint32_t)(idle1_rt - s_prev_idle1_rt);
                if (dt_idle1 < dt_total) {
                    cpu1 = (int)(((uint64_t)(dt_total - dt_idle1) * 100ULL + (dt_total / 2U)) / dt_total);
                }
            }
        }
    }
    s_prev_total_rt = total_rt;
    s_prev_idle0_rt = idle0_rt;
    s_prev_idle1_rt = idle1_rt;
    s_have_prev_rt = true;
#else
    (void)total_rt;
    (void)idle0_rt;
    (void)idle1_rt;
    (void)found_idle0;
    (void)found_idle1;
#endif
#endif

    if (cpu0 < 0) {
        cpu0 = 0;
    } else if (cpu0 > 100) {
        cpu0 = 100;
    }
    if (cpu1 < 0) {
        cpu1 = 0;
    } else if (cpu1 > 100) {
        cpu1 = 100;
    }

    *out_cpu0 = cpu0;
    *out_cpu1 = cpu1;
    *out_stk_main = stk_main;
    *out_stk_lvgl = stk_lvgl;
    *out_stk_ble = stk_ble;
}

static void emit_metric_sample(int64_t now_us)
{
    double dt_s = (double)(now_us - s_last_emit_us) / 1000000.0;
    if (dt_s <= 0.0) {
        dt_s = 0.5;
    }
    s_last_emit_us = now_us;

    uint32_t ble_frames = 0U;
    uint32_t draw_cb_us_avg = 0U;
    hud_ui_take_perf_metrics(&ble_frames, NULL, &draw_cb_us_avg);

    uint32_t draw_frames = display_hal_take_frame_count();
    uint32_t flush_us_avg = display_hal_take_flush_us_avg();
    uint32_t ble_drops = ble_arahin_take_drop_count();

    size_t free_dma = heap_caps_get_free_size(MALLOC_CAP_DMA);
    size_t min_dma = heap_caps_get_minimum_free_size(MALLOC_CAP_DMA);
    uint32_t free_heap = esp_get_free_heap_size();

    int cpu0 = 0;
    int cpu1 = 0;
    uint32_t stk_main = 0U;
    uint32_t stk_lvgl = 0U;
    uint32_t stk_ble = 0U;
    sample_rtos_stats(&cpu0, &cpu1, &stk_main, &stk_lvgl, &stk_ble);

    double draw_fps = (double)draw_frames / dt_s;
    double ble_rx_hz = (double)ble_frames / dt_s;

    int len = snprintf(
        s_tx_buf, sizeof(s_tx_buf),
        "@METRIC {\"ts\":%llu,\"draw_fps\":%.1f,\"ble_rx_hz\":%.1f,"
        "\"draw_cb_us\":%lu,\"flush_us\":%lu,\"ble_drops\":%lu,"
        "\"free_dma_kb\":%.1f,\"min_dma_kb\":%.1f,\"free_heap_kb\":%.1f,"
        "\"cpu0\":%d,\"cpu1\":%d,"
        "\"stk_main\":%lu,\"stk_lvgl\":%lu,\"stk_ble\":%lu}\n",
        (unsigned long long)(now_us / 1000LL),
        draw_fps,
        ble_rx_hz,
        (unsigned long)draw_cb_us_avg,
        (unsigned long)flush_us_avg,
        (unsigned long)ble_drops,
        (double)free_dma / 1024.0,
        (double)min_dma / 1024.0,
        (double)free_heap / 1024.0,
        cpu0,
        cpu1,
        (unsigned long)stk_main,
        (unsigned long)stk_lvgl,
        (unsigned long)stk_ble
    );

    if (len > 0) {
        size_t out_len = ((size_t)len < sizeof(s_tx_buf)) ? (size_t)len : (sizeof(s_tx_buf) - 1U);
        emit_line(s_tx_buf, out_len);
    }
}

static void dev_metrics_task(void *arg)
{
    (void)arg;

#if SOC_USB_SERIAL_JTAG_SUPPORTED
    {
        usb_serial_jtag_driver_config_t usb_cfg = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
        usb_cfg.rx_buffer_size = 256U;
        usb_cfg.tx_buffer_size = 1024U;
        esp_err_t err = usb_serial_jtag_driver_install(&usb_cfg);
        if (err == ESP_OK || err == ESP_ERR_INVALID_STATE) {
            s_usb_jtag_ready = true;
        } else {
            ESP_LOGW(TAG, "usb_serial_jtag_driver_install failed: %s", esp_err_to_name(err));
        }
    }
#endif

    s_last_emit_us = esp_timer_get_time();

    for (;;) {
        poll_usb_commands();

        if (s_enabled) {
            int64_t now_us = esp_timer_get_time();
            if ((now_us - s_last_emit_us) >= DEV_METRICS_PERIOD_US) {
                emit_metric_sample(now_us);
            }
        }
    }
}

void dev_metrics_init(void)
{
    BaseType_t ok = xTaskCreatePinnedToCore(
        dev_metrics_task,
        "dev_metrics",
        DEV_METRICS_TASK_STACK,
        NULL,
        DEV_METRICS_TASK_PRIO,
        NULL,
        DEV_METRICS_TASK_CORE
    );
    if (ok != pdPASS) {
        ESP_LOGW(TAG, "Failed to create dev_metrics task");
    } else {
        ESP_LOGI(TAG, "Dev metrics ready (idle until METRIC 1)");
    }
}

#endif /* CONFIG_ARAHIN_DEV_METRICS */
