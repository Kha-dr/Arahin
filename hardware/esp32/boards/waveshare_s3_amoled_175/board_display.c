#include <stddef.h>
#include <stdint.h>

#include "board_config.h"
#include "driver/spi_master.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_vendor.h"
#include "esp_lcd_sh8601.h"
#include "esp_log.h"

static const char *TAG = "board_disp_ws175";

#define DISPLAY_LCD_HOST           SPI2_HOST
#define DISPLAY_QSPI_CMD_WR        0x02U
#define DISPLAY_DCS_WRDISBV        0x51U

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

esp_err_t board_display_create_panel(esp_lcd_panel_io_handle_t *out_io,
                                     esp_lcd_panel_handle_t *out_panel)
{
    if (out_io == NULL || out_panel == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    const spi_bus_config_t bus_cfg = SH8601_PANEL_BUS_QSPI_CONFIG(
        BOARD_DISP_SCLK_PIN,
        BOARD_DISP_D0_PIN,
        BOARD_DISP_D1_PIN,
        BOARD_DISP_D2_PIN,
        BOARD_DISP_D3_PIN,
        BOARD_DISPLAY_WIDTH * (BOARD_DISP_DRAW_BUF_LINES + 2) * sizeof(uint16_t));
    esp_err_t ret = spi_bus_initialize(DISPLAY_LCD_HOST, &bus_cfg, SPI_DMA_CH_AUTO);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "QSPI bus init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    esp_lcd_panel_io_handle_t io = NULL;
    esp_lcd_panel_io_spi_config_t io_cfg = SH8601_PANEL_IO_QSPI_CONFIG(
        BOARD_DISP_CS_PIN,
        NULL,
        NULL);
    io_cfg.pclk_hz = BOARD_DISP_PCLK_HZ;
    ret = esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)DISPLAY_LCD_HOST, &io_cfg, &io);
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
    esp_lcd_panel_handle_t panel = NULL;
    ret = esp_lcd_new_panel_sh8601(io, &panel_cfg, &panel);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_new_panel_sh8601 failed: %s", esp_err_to_name(ret));
        return ret;
    }

    ret = esp_lcd_panel_reset(panel);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_reset failed: %s", esp_err_to_name(ret));
        return ret;
    }

    ret = esp_lcd_panel_init(panel);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_init failed: %s", esp_err_to_name(ret));
        return ret;
    }

#if defined(BOARD_DISPLAY_GAP_X) && defined(BOARD_DISPLAY_GAP_Y)
#if (BOARD_DISPLAY_GAP_X != 0) || (BOARD_DISPLAY_GAP_Y != 0)
    ret = esp_lcd_panel_set_gap(panel, BOARD_DISPLAY_GAP_X, BOARD_DISPLAY_GAP_Y);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_set_gap failed: %s", esp_err_to_name(ret));
        return ret;
    }
#endif
#endif

    ret = esp_lcd_panel_disp_on_off(panel, true);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_lcd_panel_disp_on_off failed: %s", esp_err_to_name(ret));
        return ret;
    }

    *out_io = io;
    *out_panel = panel;
    return ESP_OK;
}

esp_err_t board_display_set_brightness(esp_lcd_panel_io_handle_t io, uint8_t pct)
{
    if (io == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    if (pct > 100U) {
        pct = 100U;
    }

    uint8_t level = (uint8_t)(((uint16_t)pct * 255U) / 100U);
    uint32_t qspi_cmd = (DISPLAY_QSPI_CMD_WR << 24) | (DISPLAY_DCS_WRDISBV << 8);
    esp_err_t ret = esp_lcd_panel_io_tx_param(io, (int)qspi_cmd, &level, sizeof(level));
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "DCS brightness write failed: %s", esp_err_to_name(ret));
    }
    return ret;
}

void board_display_round_area(int32_t *x1, int32_t *y1, int32_t *x2, int32_t *y2)
{
    if (x1 == NULL || y1 == NULL || x2 == NULL || y2 == NULL) {
        return;
    }
    *x1 = (*x1 >> 1) << 1;
    *y1 = (*y1 >> 1) << 1;
    *x2 = ((*x2 >> 1) << 1) + 1;
    *y2 = ((*y2 >> 1) << 1) + 1;
    if (*x2 >= BOARD_DISPLAY_WIDTH) {
        *x2 = BOARD_DISPLAY_WIDTH - 1;
    }
    if (*y2 >= BOARD_DISPLAY_HEIGHT) {
        *y2 = BOARD_DISPLAY_HEIGHT - 1;
    }
}
