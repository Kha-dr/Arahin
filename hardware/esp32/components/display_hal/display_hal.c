#include "display_hal.h"

#include <stddef.h>
#include "board_config.h"
#include "driver/spi_master.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_vendor.h"
#include "esp_log.h"
#ifdef CONFIG_ARAHIN_DEV_METRICS
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#endif

#if BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_CO5300
#include "esp_lcd_sh8601.h"
#elif BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_GC9A01
#include "esp_lcd_gc9a01.h"
#else
#error "Unsupported BOARD_DISPLAY_CONTROLLER: must be BOARD_DISP_CTRL_CO5300 or BOARD_DISP_CTRL_GC9A01"
#endif

#if BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_PWM
#include "driver/ledc.h"
#elif BOARD_DISPLAY_BRIGHTNESS_MODE != BOARD_BRIGHTNESS_PANEL_DCS
#error "Unsupported BOARD_DISPLAY_BRIGHTNESS_MODE: must be BOARD_BRIGHTNESS_PANEL_DCS or BOARD_BRIGHTNESS_PWM"
#endif

static const char *TAG = "display_hal";

#define DISPLAY_LCD_HOST           SPI2_HOST
#define DISPLAY_QSPI_CMD_WR        0x02U
#define DISPLAY_DCS_WRDISBV        0x51U
#define DISPLAY_LEDC_TIMER         LEDC_TIMER_0
#define DISPLAY_LEDC_MODE          LEDC_LOW_SPEED_MODE
#define DISPLAY_LEDC_CHANNEL       LEDC_CHANNEL_0
#define DISPLAY_LEDC_RES           LEDC_TIMER_10_BIT
#define DISPLAY_LEDC_MAX_DUTY      ((1U << 10) - 1U)

static const uint8_t s_brightness_steps[] = {25, 50, 75, 100};

static esp_lcd_panel_io_handle_t s_io_handle = NULL;
static esp_lcd_panel_handle_t s_panel_handle = NULL;
static lv_display_t *s_lv_disp = NULL;
static uint8_t s_brightness_pct = 50;
static uint8_t s_saved_brightness_pct = 50;
static bool s_sleeping = false;
static uint8_t s_rotation_idx = (BOARD_DISPLAY_ROTATION / 90) & 0x03U;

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

#if BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_CO5300
static const sh8601_lcd_init_cmd_t s_co5300_init_cmds[] = {
    {0xFE, (uint8_t[]){0x00}, 1, 0},
    {0xC4, (uint8_t[]){0x80}, 1, 0},
    {0x3A, (uint8_t[]){0x55}, 1, 0},
    {0x35, (uint8_t[]){0x00}, 1, 0},
    {0x53, (uint8_t[]){0x20}, 1, 0},
    {0x51, (uint8_t[]){0x00}, 1, 0},
    {0x63, (uint8_t[]){0xFF}, 1, 0},
    {0x11, (uint8_t[]){0x00}, 0, 120},
    {0x29, (uint8_t[]){0x00}, 0, 10},
};

static inline void round_area_even(lv_area_t *area)
{
    area->x1 = (area->x1 >> 1) << 1;
    area->y1 = (area->y1 >> 1) << 1;
    area->x2 = ((area->x2 >> 1) << 1) + 1;
    area->y2 = ((area->y2 >> 1) << 1) + 1;
    if (area->x2 >= BOARD_DISPLAY_WIDTH) {
        area->x2 = BOARD_DISPLAY_WIDTH - 1;
    }
    if (area->y2 >= BOARD_DISPLAY_HEIGHT) {
        area->y2 = BOARD_DISPLAY_HEIGHT - 1;
    }
}

#if LVGL_VERSION_MAJOR >= 9
static void co5300_rounder_event_cb(lv_event_t *e)
{
    lv_area_t *area = (lv_area_t *)lv_event_get_param(e);
    if (area != NULL) {
        round_area_even(area);
    }
}
#else
static void co5300_rounder_cb(lv_disp_drv_t *disp_drv, lv_area_t *area)
{
    (void)disp_drv;
    if (area != NULL) {
        round_area_even(area);
    }
}
#endif
#endif // BOARD_DISP_CTRL_CO5300

static esp_err_t apply_brightness_hw(uint8_t pct)
{
    if (pct > 100U) {
        pct = 100U;
    }

#if BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_PANEL_DCS
    if (s_io_handle == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    uint8_t level = (uint8_t)(((uint16_t)pct * 255U) / 100U);
    uint32_t qspi_cmd = (DISPLAY_QSPI_CMD_WR << 24) | (DISPLAY_DCS_WRDISBV << 8);
    bool locked = (s_lv_disp != NULL) ? lvgl_port_lock(0) : false;
    esp_err_t ret = esp_lcd_panel_io_tx_param(s_io_handle, (int)qspi_cmd, &level, sizeof(level));
    if (locked) {
        lvgl_port_unlock();
    }
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "DCS brightness write failed: %s", esp_err_to_name(ret));
    }
    return ret;
#elif BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_PWM
    uint32_t eff_pct = (BOARD_DISP_BL_ACTIVE_LVL != 0) ? pct : (100U - pct);
    uint32_t duty = (eff_pct * DISPLAY_LEDC_MAX_DUTY) / 100U;
    esp_err_t ret = ledc_set_duty(DISPLAY_LEDC_MODE, DISPLAY_LEDC_CHANNEL, duty);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ledc_set_duty failed: %s", esp_err_to_name(ret));
        return ret;
    }
    ret = ledc_update_duty(DISPLAY_LEDC_MODE, DISPLAY_LEDC_CHANNEL);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ledc_update_duty failed: %s", esp_err_to_name(ret));
    }
    return ret;
#endif
}

#if BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_PWM
static esp_err_t backlight_pwm_init(void)
{
    const ledc_timer_config_t timer_cfg = {
        .speed_mode = DISPLAY_LEDC_MODE,
        .duty_resolution = DISPLAY_LEDC_RES,
        .timer_num = DISPLAY_LEDC_TIMER,
        .freq_hz = 5000,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    esp_err_t ret = ledc_timer_config(&timer_cfg);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ledc_timer_config failed: %s", esp_err_to_name(ret));
        return ret;
    }

    uint32_t init_duty = (BOARD_DISP_BL_ACTIVE_LVL != 0) ? 0U : DISPLAY_LEDC_MAX_DUTY;
    const ledc_channel_config_t chan_cfg = {
        .gpio_num = BOARD_DISP_BL_PIN,
        .speed_mode = DISPLAY_LEDC_MODE,
        .channel = DISPLAY_LEDC_CHANNEL,
        .intr_type = LEDC_INTR_DISABLE,
        .timer_sel = DISPLAY_LEDC_TIMER,
        .duty = init_duty,
        .hpoint = 0,
    };
    ret = ledc_channel_config(&chan_cfg);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ledc_channel_config failed: %s", esp_err_to_name(ret));
    }
    return ret;
}
#endif

static esp_err_t panel_hw_init(void)
{
    esp_err_t ret;

#if BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_CO5300
    const spi_bus_config_t bus_cfg = SH8601_PANEL_BUS_QSPI_CONFIG(
        BOARD_DISP_SCLK_PIN,
        BOARD_DISP_D0_PIN,
        BOARD_DISP_D1_PIN,
        BOARD_DISP_D2_PIN,
        BOARD_DISP_D3_PIN,
        BOARD_DISPLAY_WIDTH * (BOARD_DISP_DRAW_BUF_LINES + 2) * sizeof(uint16_t));
    ret = spi_bus_initialize(DISPLAY_LCD_HOST, &bus_cfg, SPI_DMA_CH_AUTO);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "QSPI bus init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    esp_lcd_panel_io_spi_config_t io_cfg = SH8601_PANEL_IO_QSPI_CONFIG(
        BOARD_DISP_CS_PIN,
        NULL,
        NULL);
    io_cfg.pclk_hz = BOARD_DISP_PCLK_HZ;
    ret = esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)DISPLAY_LCD_HOST, &io_cfg, &s_io_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "QSPI panel IO init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    const sh8601_vendor_config_t vendor_cfg = {
        .init_cmds = s_co5300_init_cmds,
        .init_cmds_size = sizeof(s_co5300_init_cmds) / sizeof(s_co5300_init_cmds[0]),
        .flags = {
            .use_qspi_interface = 1,
        },
    };
    const esp_lcd_panel_dev_config_t panel_cfg = {
        .reset_gpio_num = BOARD_DISP_RST_PIN,
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB,
        .bits_per_pixel = 16,
        .vendor_config = (void *)&vendor_cfg,
    };
    ret = esp_lcd_new_panel_sh8601(s_io_handle, &panel_cfg, &s_panel_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_panel_sh8601 failed: %s", esp_err_to_name(ret));
        return ret;
    }

#elif BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_GC9A01
    ret = backlight_pwm_init();
    if (ret != ESP_OK) {
        return ret;
    }

    const spi_bus_config_t bus_cfg = {
        .sclk_io_num = BOARD_DISP_SCLK_PIN,
        .mosi_io_num = BOARD_DISP_MOSI_PIN,
        .miso_io_num = -1,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = BOARD_DISPLAY_WIDTH * BOARD_DISP_DRAW_BUF_LINES * sizeof(uint16_t),
    };
    ret = spi_bus_initialize(DISPLAY_LCD_HOST, &bus_cfg, SPI_DMA_CH_AUTO);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "SPI bus init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    const esp_lcd_panel_io_spi_config_t io_cfg = {
        .dc_gpio_num = BOARD_DISP_DC_PIN,
        .cs_gpio_num = BOARD_DISP_CS_PIN,
        .pclk_hz = BOARD_DISP_PCLK_HZ,
        .lcd_cmd_bits = 8,
        .lcd_param_bits = 8,
        .spi_mode = 0,
        .trans_queue_depth = 10,
    };
    ret = esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)DISPLAY_LCD_HOST, &io_cfg, &s_io_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "SPI panel IO init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    const esp_lcd_panel_dev_config_t panel_cfg = {
        .reset_gpio_num = BOARD_DISP_RST_PIN,
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_BGR,
        .bits_per_pixel = 16,
    };
    ret = esp_lcd_new_panel_gc9a01(s_io_handle, &panel_cfg, &s_panel_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_panel_gc9a01 failed: %s", esp_err_to_name(ret));
        return ret;
    }
#endif

    ret = esp_lcd_panel_reset(s_panel_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_reset failed: %s", esp_err_to_name(ret));
        return ret;
    }

    ret = esp_lcd_panel_init(s_panel_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_init failed: %s", esp_err_to_name(ret));
        return ret;
    }

#if defined(BOARD_DISPLAY_GAP_X) && defined(BOARD_DISPLAY_GAP_Y)
#if (BOARD_DISPLAY_GAP_X != 0) || (BOARD_DISPLAY_GAP_Y != 0)
    ret = esp_lcd_panel_set_gap(s_panel_handle, BOARD_DISPLAY_GAP_X, BOARD_DISPLAY_GAP_Y);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_set_gap failed: %s", esp_err_to_name(ret));
        return ret;
    }
#endif
#endif

#if BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_GC9A01
    ret = esp_lcd_panel_invert_color(s_panel_handle, true);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_invert_color failed: %s", esp_err_to_name(ret));
        return ret;
    }
#endif

    ret = esp_lcd_panel_disp_on_off(s_panel_handle, true);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_disp_on_off failed: %s", esp_err_to_name(ret));
        return ret;
    }

    return ESP_OK;
}

esp_err_t display_hal_init(void)
{
    if (s_lv_disp != NULL) {
        return ESP_OK;
    }

    esp_err_t ret = panel_hw_init();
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

    const lvgl_port_display_cfg_t disp_cfg = {
        .io_handle = s_io_handle,
        .panel_handle = s_panel_handle,
        .buffer_size = BOARD_DISPLAY_WIDTH * BOARD_DISP_DRAW_BUF_LINES,
        .double_buffer = (BOARD_DISP_DOUBLE_BUFFER != 0),
        .hres = BOARD_DISPLAY_WIDTH,
        .vres = BOARD_DISPLAY_HEIGHT,
        .monochrome = false,
#if LVGL_VERSION_MAJOR >= 9
        .color_format = LV_COLOR_FORMAT_RGB565,
#endif
        .rotation = {
            .swap_xy = (BOARD_DISPLAY_ROTATION == 90 || BOARD_DISPLAY_ROTATION == 270),
            .mirror_x = (BOARD_DISPLAY_ROTATION == 180 || BOARD_DISPLAY_ROTATION == 270),
            .mirror_y = (BOARD_DISPLAY_ROTATION == 90 || BOARD_DISPLAY_ROTATION == 180),
        },
        .flags = {
            .buff_dma = true,
            .swap_bytes = true,
            .sw_rotate = (BOARD_DISP_SW_ROTATE != 0),
        },
    };

    s_lv_disp = lvgl_port_add_disp(&disp_cfg);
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

#if BOARD_DISPLAY_CONTROLLER == BOARD_DISP_CTRL_CO5300
#if LVGL_VERSION_MAJOR >= 9
    lv_display_add_event_cb(s_lv_disp, co5300_rounder_event_cb, LV_EVENT_INVALIDATE_AREA, NULL);
#else
    if (s_lv_disp->driver != NULL) {
        s_lv_disp->driver->rounder_cb = co5300_rounder_cb;
    }
#endif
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
    const size_t count = sizeof(s_brightness_steps) / sizeof(s_brightness_steps[0]);
    uint8_t next_pct = s_brightness_steps[0];
    for (size_t i = 0; i < count; i++) {
        if (s_brightness_steps[i] > s_brightness_pct) {
            next_pct = s_brightness_steps[i];
            break;
        }
    }
    return display_hal_set_brightness(next_pct);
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

esp_err_t display_hal_set_rotation(uint8_t rot_idx)
{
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
