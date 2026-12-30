#include "display_hal.h"

#include <stddef.h>
#include <string.h>
#include "board_config.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#ifdef CONFIG_ARAHIN_DEV_METRICS
#include "esp_timer.h"
#endif

static const char *TAG = "display_hal";

static const uint8_t s_brightness_steps[] = BOARD_BRIGHTNESS_PRESETS;

static esp_lcd_panel_io_handle_t s_io_handle = NULL;
static esp_lcd_panel_handle_t s_panel_handle = NULL;
static lv_display_t *s_lv_disp = NULL;
static uint8_t s_brightness_pct = 50;
static uint8_t s_saved_brightness_pct = 50;
static bool s_sleeping = false;
static uint8_t s_rotation_idx = (BOARD_DISPLAY_ROTATION / 90) & 0x03U;

void __attribute__((weak)) board_display_round_area(int32_t *x1, int32_t *y1,
                                                    int32_t *x2, int32_t *y2)
{
    (void)x1;
    (void)y1;
    (void)x2;
    (void)y2;
}

#ifdef CONFIG_ARAHIN_DEV_METRICS
static portMUX_TYPE s_flush_mux = portMUX_INITIALIZER_UNLOCKED;
static int64_t s_flush_t0 = 0;
static int64_t s_flush_wait_t0 = 0;
static uint64_t s_flush_us_acc = 0U;
static uint32_t s_flush_count = 0U;
static uint32_t s_dev_frame_count = 0U;

static void flush_perf_event_cb(lv_event_t *e)
{
    switch (lv_event_get_code(e)) {
    case LV_EVENT_FLUSH_START:
        s_flush_t0 = esp_timer_get_time();
        break;
    case LV_EVENT_FLUSH_FINISH:
        if (s_flush_t0 > 0) {
            int64_t dt = esp_timer_get_time() - s_flush_t0;
            s_flush_t0 = 0;
            taskENTER_CRITICAL(&s_flush_mux);
            if (dt > 0) {
                s_flush_us_acc += (uint64_t)dt;
            }
            s_flush_count++;
            taskEXIT_CRITICAL(&s_flush_mux);
        }
        break;
    case LV_EVENT_FLUSH_WAIT_START:
        s_flush_wait_t0 = esp_timer_get_time();
        break;
    case LV_EVENT_FLUSH_WAIT_FINISH:
        if (s_flush_wait_t0 > 0) {
            int64_t dt = esp_timer_get_time() - s_flush_wait_t0;
            s_flush_wait_t0 = 0;
            if (dt > 0) {
                taskENTER_CRITICAL(&s_flush_mux);
                s_flush_us_acc += (uint64_t)dt;
                taskEXIT_CRITICAL(&s_flush_mux);
            }
        }
        break;
    case LV_EVENT_REFR_READY:
        taskENTER_CRITICAL(&s_flush_mux);
        s_dev_frame_count++;
        taskEXIT_CRITICAL(&s_flush_mux);
        break;
    default:
        break;
    }
}
#endif

#if LVGL_VERSION_MAJOR >= 9
static void display_rounder_event_cb(lv_event_t *e)
{
    lv_area_t *area = (lv_area_t *)lv_event_get_param(e);
    if (area != NULL) {
        int32_t x1 = area->x1;
        int32_t y1 = area->y1;
        int32_t x2 = area->x2;
        int32_t y2 = area->y2;
        board_display_round_area(&x1, &y1, &x2, &y2);
        area->x1 = x1;
        area->y1 = y1;
        area->x2 = x2;
        area->y2 = y2;
    }
}
#else
static void display_rounder_cb(lv_disp_drv_t *disp_drv, lv_area_t *area)
{
    (void)disp_drv;
    if (area != NULL) {
        int32_t x1 = area->x1;
        int32_t y1 = area->y1;
        int32_t x2 = area->x2;
        int32_t y2 = area->y2;
        board_display_round_area(&x1, &y1, &x2, &y2);
        area->x1 = (lv_coord_t)x1;
        area->y1 = (lv_coord_t)y1;
        area->x2 = (lv_coord_t)x2;
        area->y2 = (lv_coord_t)y2;
    }
}
#endif

static esp_err_t apply_brightness_hw(uint8_t pct)
{
    if (pct > 100U) {
        pct = 100U;
    }

    bool locked = (s_lv_disp != NULL) ? lvgl_port_lock(0) : false;
    esp_err_t ret = board_display_set_brightness(s_io_handle, pct);
    if (locked) {
        lvgl_port_unlock();
    }
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "board_display_set_brightness failed: %s", esp_err_to_name(ret));
    }
    return ret;
}

esp_err_t display_hal_init(void)
{
    if (s_lv_disp != NULL) {
        return ESP_OK;
    }

    esp_err_t ret = board_display_create_panel(&s_io_handle, &s_panel_handle);
    if (ret != ESP_OK) {
        return ret;
    }

    lvgl_port_cfg_t lvgl_cfg = ESP_LVGL_PORT_INIT_CONFIG();
    lvgl_cfg.task_stack = 8192;
    lvgl_cfg.task_priority = 4;
    lvgl_cfg.timer_period_ms = 2;
#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
    lvgl_cfg.task_affinity = 1;
#endif
    ret = lvgl_port_init(&lvgl_cfg);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "lvgl_port_init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    lvgl_port_display_cfg_t disp_cfg = {
        .io_handle = s_io_handle,
        .panel_handle = s_panel_handle,
        .buffer_size = BOARD_DISPLAY_WIDTH * BOARD_DISP_DRAW_BUF_LINES,
        .double_buffer = (BOARD_DISP_DOUBLE_BUFFER != 0),
        .hres = BOARD_DISPLAY_WIDTH,
        .vres = BOARD_DISPLAY_HEIGHT,
        .monochrome = (BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT),
#if LVGL_VERSION_MAJOR >= 9
        .color_format = (BOARD_DISP_COLOR_MODE == BOARD_COLOR_MONO_1BIT)
            ? LV_COLOR_FORMAT_I1
            : LV_COLOR_FORMAT_RGB565,
#endif
        .rotation = {
            .swap_xy = (BOARD_DISPLAY_ROTATION == 90 || BOARD_DISPLAY_ROTATION == 270),
            .mirror_x = (BOARD_DISPLAY_ROTATION == 180 || BOARD_DISPLAY_ROTATION == 270),
            .mirror_y = (BOARD_DISPLAY_ROTATION == 90 || BOARD_DISPLAY_ROTATION == 180),
        },
        .flags = {
            .buff_dma = true,
            .swap_bytes = (BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT),
            .sw_rotate = (BOARD_DISP_SW_ROTATE != 0),
        },
    };

    s_lv_disp = lvgl_port_add_disp(&disp_cfg);
    if (s_lv_disp == NULL && disp_cfg.double_buffer) {
        ESP_LOGW(TAG, "Double-buffer DMA alloc failed; retrying single-buffer");
        disp_cfg.double_buffer = false;
        s_lv_disp = lvgl_port_add_disp(&disp_cfg);
    }
    if (s_lv_disp == NULL) {
        ESP_LOGE(TAG, "lvgl_port_add_disp failed");
        return ESP_FAIL;
    }

#ifdef CONFIG_ARAHIN_DEV_METRICS
    lv_display_add_event_cb(s_lv_disp, flush_perf_event_cb, LV_EVENT_FLUSH_START, NULL);
    lv_display_add_event_cb(s_lv_disp, flush_perf_event_cb, LV_EVENT_FLUSH_FINISH, NULL);
    lv_display_add_event_cb(s_lv_disp, flush_perf_event_cb, LV_EVENT_FLUSH_WAIT_START, NULL);
    lv_display_add_event_cb(s_lv_disp, flush_perf_event_cb, LV_EVENT_FLUSH_WAIT_FINISH, NULL);
    lv_display_add_event_cb(s_lv_disp, flush_perf_event_cb, LV_EVENT_REFR_READY, NULL);
#endif

#if LVGL_VERSION_MAJOR >= 9
    lv_display_add_event_cb(s_lv_disp, display_rounder_event_cb, LV_EVENT_INVALIDATE_AREA, NULL);
#else
    if (s_lv_disp->driver != NULL) {
        s_lv_disp->driver->rounder_cb = display_rounder_cb;
    }
#endif

    /* Paint default LVGL screen pure black and keep brightness at 0% until hud_ui renders its first frame */
    if (lvgl_port_lock(0)) {
        lv_obj_t *def_scr = lv_display_get_screen_active(s_lv_disp);
        if (def_scr != NULL) {
            lv_obj_set_style_bg_color(def_scr, lv_color_hex(0x000000U), LV_PART_MAIN);
            lv_obj_set_style_bg_opa(def_scr, LV_OPA_COVER, LV_PART_MAIN);
        }
        lv_refr_now(s_lv_disp);
        lvgl_port_unlock();
    }

    ret = apply_brightness_hw(0U);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "Initial black-out brightness set failed: %s", esp_err_to_name(ret));
    }

    ESP_LOGI(TAG, "Display initialized (%s, %dx%d, pclk=%dMHz, buf_lines=%d, double_buf=%d)",
             BOARD_NAME, BOARD_DISPLAY_WIDTH, BOARD_DISPLAY_HEIGHT,
             (int)(BOARD_DISP_PCLK_HZ / 1000000),
             (int)BOARD_DISP_DRAW_BUF_LINES,
             (int)(BOARD_DISP_DOUBLE_BUFFER != 0));
    return ESP_OK;
}

lv_display_t *display_hal_get_lv_disp(void)
{
    return s_lv_disp;
}

esp_err_t display_hal_set_brightness(uint8_t pct)
{
    if (pct > 100U) {
        pct = 100U;
    }
    s_brightness_pct = pct;
    if (s_sleeping) {
        s_saved_brightness_pct = pct;
        return ESP_OK;
    }
    return apply_brightness_hw(pct);
}

esp_err_t display_hal_step_brightness(void)
{
#if BOARD_DISP_BRIGHTNESS_STEPS == 0
    return ESP_OK;
#else
    const size_t count = sizeof(s_brightness_steps) / sizeof(s_brightness_steps[0]);
    uint8_t next_pct = s_brightness_steps[0];
    for (size_t i = 0; i < count; i++) {
        if (s_brightness_steps[i] > s_brightness_pct) {
            next_pct = s_brightness_steps[i];
            break;
        }
    }
    return display_hal_set_brightness(next_pct);
#endif
}

esp_err_t display_hal_set_sleep(bool sleep)
{
    if (s_panel_handle == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    if (sleep == s_sleeping) {
        return ESP_OK;
    }

    esp_err_t ret;
    if (sleep) {
        s_saved_brightness_pct = s_brightness_pct;
        s_sleeping = true;
        ret = apply_brightness_hw(0);
        if (ret != ESP_OK) {
            ESP_LOGW(TAG, "Sleep dim failed: %s", esp_err_to_name(ret));
        }
        bool locked = (s_lv_disp != NULL) ? lvgl_port_lock(0) : false;
        ret = esp_lcd_panel_disp_on_off(s_panel_handle, false);
        if (locked) {
            lvgl_port_unlock();
        }
        if (ret != ESP_OK) {
            ESP_LOGE(TAG, "Display off failed: %s", esp_err_to_name(ret));
        }
        return ret;
    }

    s_sleeping = false;
    bool locked = (s_lv_disp != NULL) ? lvgl_port_lock(0) : false;
    ret = esp_lcd_panel_disp_on_off(s_panel_handle, true);
    if (locked) {
        lvgl_port_unlock();
    }
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Display on failed: %s", esp_err_to_name(ret));
        return ret;
    }
    return apply_brightness_hw(s_saved_brightness_pct);
}

esp_err_t display_hal_wake(uint8_t target_pct)
{
    if (target_pct > 100U) {
        target_pct = 100U;
    }
    if (!s_sleeping) {
        return display_hal_set_brightness(target_pct);
    }

#if BOARD_DISP_BRIGHTNESS_STEPS >= 16
    display_hal_set_brightness(0U);
    esp_err_t ret = display_hal_set_sleep(false);
    if (ret != ESP_OK) {
        return ret;
    }
    for (uint8_t step = 1U; step <= 6U; step++) {
        vTaskDelay(pdMS_TO_TICKS(30));
        uint8_t pct = (uint8_t)(((uint32_t)target_pct * step) / 6U);
        ret = display_hal_set_brightness(pct);
        if (ret != ESP_OK) {
            return ret;
        }
    }
    return ESP_OK;
#else
    display_hal_set_brightness(target_pct);
    return display_hal_set_sleep(false);
#endif
}

esp_err_t display_hal_sleep(void)
{
    return display_hal_set_sleep(true);
}

esp_err_t display_hal_set_rotation(uint8_t rot_idx)
{
#if !BOARD_DISP_CAN_ROTATE
    (void)rot_idx;
    return ESP_ERR_NOT_SUPPORTED;
#else
    static const lv_display_rotation_t k_rot_map[4] = {
        LV_DISPLAY_ROTATION_0,
        LV_DISPLAY_ROTATION_90,
        LV_DISPLAY_ROTATION_180,
        LV_DISPLAY_ROTATION_270,
    };

    rot_idx &= 0x03U;
    if (s_lv_disp == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    if (rot_idx == s_rotation_idx) {
        return ESP_OK;
    }

    if (!lvgl_port_lock(0)) {
        return ESP_ERR_TIMEOUT;
    }
    lv_display_set_rotation(s_lv_disp, k_rot_map[rot_idx]);
    s_rotation_idx = rot_idx;
    lvgl_port_unlock();

    ESP_LOGI(TAG, "Display rotation set to %u deg", (unsigned)(rot_idx * 90U));
    return ESP_OK;
#endif
}

uint8_t display_hal_get_rotation(void)
{
    return s_rotation_idx;
}

#ifdef CONFIG_ARAHIN_DEV_METRICS
uint32_t display_hal_take_flush_us_avg(void)
{
    uint32_t count;
    uint64_t us_acc;

    taskENTER_CRITICAL(&s_flush_mux);
    count = s_flush_count;
    us_acc = s_flush_us_acc;
    s_flush_count = 0U;
    s_flush_us_acc = 0U;
    taskEXIT_CRITICAL(&s_flush_mux);

    return (count > 0U) ? (uint32_t)(us_acc / (uint64_t)count) : 0U;
}

uint32_t display_hal_take_frame_count(void)
{
    uint32_t count;

    taskENTER_CRITICAL(&s_flush_mux);
    count = s_dev_frame_count;
    s_dev_frame_count = 0U;
    taskEXIT_CRITICAL(&s_flush_mux);

    return count;
}
#endif
