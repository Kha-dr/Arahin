#ifndef BOARD_GC9A01_ROUND_H
#define BOARD_GC9A01_ROUND_H

#ifdef __cplusplus
extern "C" {
#endif

// Category A: Mandatory Identity & Display Geometry
#define BOARD_NAME                      "ESP32-S3 GC9A01 Round"
#define BOARD_ID                        "gc9a01_round"
#define BOARD_HARDWARE_TYPE_ID          0x00

#define BOARD_DISPLAY_WIDTH             240
#define BOARD_DISPLAY_HEIGHT            240
#define BOARD_DISPLAY_GAP_X             0
#define BOARD_DISPLAY_GAP_Y             0
#define BOARD_DISPLAY_SHAPE             BOARD_SHAPE_CIRCLE
#define BOARD_DISPLAY_ROTATION          0
#define BOARD_DISPLAY_CONTROLLER        BOARD_DISP_CTRL_GC9A01
#define BOARD_DISPLAY_BUS               BOARD_BUS_SPI
#define BOARD_DISPLAY_BRIGHTNESS_MODE   BOARD_BRIGHTNESS_PWM
#define BOARD_DISP_PCLK_HZ              (40 * 1000 * 1000)
#define BOARD_DISP_DRAW_BUF_LINES       30
#define BOARD_DISP_DOUBLE_BUFFER        1
#define BOARD_DISP_SW_ROTATE            0

// SPI Display Pins (GC9A01 240x240)
#define BOARD_DISP_MOSI_PIN             11
#define BOARD_DISP_SCLK_PIN             12
#define BOARD_DISP_CS_PIN               10
#define BOARD_DISP_DC_PIN               9
#define BOARD_DISP_RST_PIN              14
#define BOARD_DISP_BL_PIN               13
#define BOARD_DISP_BL_ACTIVE_LVL        1

// Touch & Optional Peripherals
#define BOARD_HAS_TOUCH                 0
#define BOARD_HAS_PMU                   0
#define BOARD_BTN_BOOT_PIN              0
#define BOARD_HAS_PWR_BTN               0
#define BOARD_HAS_PWR_LATCH             0
#define BOARD_HAS_STATUS_LED            0
#define BOARD_HAS_BATTERY_ADC           0
#define BOARD_HAS_CHARGE_DETECT         0
#define BOARD_HAS_GNSS                  0

// Pins whose output/wake configuration must remain untouched during light sleep
#define BOARD_LIGHT_SLEEP_KEEP_PINS { \
    BOARD_DISP_CS_PIN,                \
    BOARD_DISP_DC_PIN,                \
    BOARD_DISP_RST_PIN,               \
    BOARD_DISP_BL_PIN,                \
    BOARD_BTN_BOOT_PIN                \
}

#ifdef __cplusplus
}
#endif

#endif // BOARD_GC9A01_ROUND_H
