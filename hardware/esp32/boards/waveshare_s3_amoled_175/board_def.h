#ifndef BOARD_WAVESHARE_S3_AMOLED_175_H
#define BOARD_WAVESHARE_S3_AMOLED_175_H

#ifdef __cplusplus
extern "C" {
#endif

// Category A: Mandatory Identity & Display Geometry
#define BOARD_NAME                      "Waveshare ESP32-S3-Touch-AMOLED-1.75"
#define BOARD_ID                        "waveshare_s3_amoled_175"
#define BOARD_HARDWARE_TYPE_ID          0x04

#define BOARD_DISPLAY_WIDTH             466
#define BOARD_DISPLAY_HEIGHT            466
#define BOARD_DISPLAY_GAP_X             6
#define BOARD_DISPLAY_GAP_Y             0
#define BOARD_DISPLAY_SHAPE             BOARD_SHAPE_CIRCLE
#define BOARD_DISPLAY_ROTATION          0
#define BOARD_DISPLAY_CONTROLLER        BOARD_DISP_CTRL_CO5300
#define BOARD_DISPLAY_BUS               BOARD_BUS_QSPI
#define BOARD_DISPLAY_BRIGHTNESS_MODE   BOARD_BRIGHTNESS_PANEL_DCS
#define BOARD_DISP_PCLK_HZ              (40 * 1000 * 1000)
#define BOARD_DISP_DRAW_BUF_LINES       24
#define BOARD_DISP_DOUBLE_BUFFER        0
#define BOARD_DISP_SW_ROTATE            1

// QSPI Display Pins (CO5300 AMOLED)
#define BOARD_DISP_D0_PIN               4
#define BOARD_DISP_D1_PIN               5
#define BOARD_DISP_D2_PIN               6
#define BOARD_DISP_D3_PIN               7
#define BOARD_DISP_SCLK_PIN             38
#define BOARD_DISP_CS_PIN               12
#define BOARD_DISP_RST_PIN              39

// Touch Screen (CST9217 over I2C)
#define BOARD_HAS_TOUCH                 1
#define BOARD_TOUCH_CONTROLLER          BOARD_TOUCH_CTRL_CST9217
#define BOARD_TOUCH_I2C_SDA_PIN         15
#define BOARD_TOUCH_I2C_SCL_PIN         14
#define BOARD_TOUCH_INT_PIN             11
#define BOARD_TOUCH_RST_PIN             40
#define BOARD_TOUCH_I2C_ADDR            0x5A

// PMU (AXP2101 sharing I2C bus SDA=15, SCL=14)
#define BOARD_HAS_PMU                   1
#define BOARD_PMU_I2C_SDA_PIN           15
#define BOARD_PMU_I2C_SCL_PIN           14
#define BOARD_PMU_I2C_ADDR              0x34

// Onboard GNSS (Quectel LC76G on -G variant via UART1)
#define BOARD_HAS_GNSS                  1
#define BOARD_GNSS_UART_NUM             1
#define BOARD_GNSS_TX_PIN               17
#define BOARD_GNSS_RX_PIN               18
#define BOARD_GNSS_BAUD                 115200

// Buttons & Optional Peripherals
#define BOARD_BTN_BOOT_PIN              0
#define BOARD_HAS_PWR_BTN               0
#define BOARD_HAS_PWR_LATCH             0
#define BOARD_HAS_STATUS_LED            0
#define BOARD_HAS_BATTERY_ADC           0
#define BOARD_HAS_CHARGE_DETECT         0

// Pins whose output/wake configuration must remain untouched during light sleep
#define BOARD_LIGHT_SLEEP_KEEP_PINS { \
    BOARD_DISP_CS_PIN,                \
    BOARD_DISP_RST_PIN,               \
    BOARD_TOUCH_INT_PIN,              \
    BOARD_TOUCH_RST_PIN,              \
    BOARD_BTN_BOOT_PIN                \
}

#ifdef __cplusplus
}
#endif

#endif // BOARD_WAVESHARE_S3_AMOLED_175_H
