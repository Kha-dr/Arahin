#ifndef BOARD_CONFIG_H
#define BOARD_CONFIG_H

#include <stdbool.h>
#include <stdint.h>

#if __has_include("sdkconfig.h")
#include "sdkconfig.h"
#endif

#if __has_include("driver/gpio.h")
#include "driver/gpio.h"
#endif

#if __has_include("esp_err.h")
#include "esp_err.h"
#endif

#if __has_include("esp_lcd_types.h")
#include "esp_lcd_types.h"
#endif

// Display shapes
#define BOARD_SHAPE_CIRCLE          0
#define BOARD_SHAPE_RECT            1

// Display color modes
#define BOARD_COLOR_RGB565          16
#define BOARD_COLOR_MONO_1BIT       1

// Display bus types
#define BOARD_BUS_QSPI              1
#define BOARD_BUS_SPI               2
#define BOARD_BUS_I2C               3

// Display controllers
#define BOARD_DISP_CTRL_CO5300      1

// Display brightness control modes
#define BOARD_BRIGHTNESS_NONE       0
#define BOARD_BRIGHTNESS_PANEL_DCS  1
#define BOARD_BRIGHTNESS_PWM        2
#define BOARD_BRIGHTNESS_CONTRAST   3

// Touch controllers
#define BOARD_TOUCH_CTRL_NONE       0
#define BOARD_TOUCH_CTRL_CST9217    1

// IMU controllers
#define BOARD_IMU_TYPE_NONE         0
#define BOARD_IMU_TYPE_QMI8658      1

// GNSS / GPS controllers
#define BOARD_GPS_TYPE_NONE         0
#define BOARD_GPS_TYPE_LC76G_I2C    1

// Load board profile header (zero fallback: must be provided via build profile)
#if defined(BOARD_DEF_HEADER)
#include BOARD_DEF_HEADER
#elif defined(BOARD_PROFILE_HAS_DEF_H)
#include "board_def.h"
#elif defined(CONFIG_BOARD_PROFILE_CUSTOM) || defined(BOARD_PROFILE_CUSTOM)
// Custom board: definitions supplied via compiler/Kconfig flags
#else
#error "Missing mandatory board profile: specify BOARD_PROFILE, BOARD_DEF_HEADER, or BOARD_PROFILE_CUSTOM"
#endif

#ifdef __cplusplus
extern "C" {
#endif

// Board power and sleep hook functions (weak defaults in power_mgr.c; board_light_sleep_pins_init is mandatory)
esp_err_t board_power_early_init(void) __attribute__((weak));
esp_err_t board_power_init(void) __attribute__((weak));
bool board_power_is_charging(void) __attribute__((weak));
uint32_t board_power_get_battery_mv(void) __attribute__((weak));
void board_power_pre_sleep(void) __attribute__((weak));
void board_power_post_wake(void) __attribute__((weak));
void board_light_sleep_pins_init(void);

// Board display hook functions (implemented in boards/<board_id>/board_display.c)
#if __has_include("esp_lcd_types.h")
esp_err_t board_display_create_panel(esp_lcd_panel_io_handle_t *out_io,
                                     esp_lcd_panel_handle_t *out_panel);
esp_err_t board_display_set_brightness(esp_lcd_panel_io_handle_t io, uint8_t pct);
#endif
void board_display_round_area(int32_t *x1, int32_t *y1, int32_t *x2, int32_t *y2) __attribute__((weak));

// ============================================================================
// Category A: Mandatory Board Definitions (compile-time #error if missing)
// ============================================================================

#ifndef BOARD_NAME
#ifdef CONFIG_BOARD_NAME
#define BOARD_NAME CONFIG_BOARD_NAME
#else
#error "Missing mandatory board definition: BOARD_NAME"
#endif
#endif

#ifndef BOARD_ID
#ifdef CONFIG_BOARD_ID
#define BOARD_ID CONFIG_BOARD_ID
#else
#error "Missing mandatory board definition: BOARD_ID"
#endif
#endif

#ifndef BOARD_HARDWARE_TYPE_ID
#ifdef CONFIG_BOARD_HARDWARE_TYPE_ID
#define BOARD_HARDWARE_TYPE_ID CONFIG_BOARD_HARDWARE_TYPE_ID
#else
#error "Missing mandatory board definition: BOARD_HARDWARE_TYPE_ID"
#endif
#endif

#ifndef BOARD_DISPLAY_WIDTH
#ifdef CONFIG_BOARD_DISPLAY_WIDTH
#define BOARD_DISPLAY_WIDTH CONFIG_BOARD_DISPLAY_WIDTH
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_WIDTH"
#endif
#endif

#ifndef BOARD_DISPLAY_HEIGHT
#ifdef CONFIG_BOARD_DISPLAY_HEIGHT
#define BOARD_DISPLAY_HEIGHT CONFIG_BOARD_DISPLAY_HEIGHT
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_HEIGHT"
#endif
#endif

#ifndef BOARD_DISPLAY_SHAPE
#ifdef CONFIG_BOARD_DISPLAY_SHAPE
#define BOARD_DISPLAY_SHAPE CONFIG_BOARD_DISPLAY_SHAPE
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_SHAPE"
#endif
#endif

#ifndef BOARD_DISPLAY_ROTATION
#ifdef CONFIG_BOARD_DISPLAY_ROTATION
#define BOARD_DISPLAY_ROTATION CONFIG_BOARD_DISPLAY_ROTATION
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_ROTATION"
#endif
#endif

#ifndef BOARD_DISPLAY_CONTROLLER
#ifdef CONFIG_BOARD_DISPLAY_CONTROLLER
#define BOARD_DISPLAY_CONTROLLER CONFIG_BOARD_DISPLAY_CONTROLLER
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_CONTROLLER"
#endif
#endif

#ifndef BOARD_DISPLAY_BUS
#ifdef CONFIG_BOARD_DISPLAY_BUS
#define BOARD_DISPLAY_BUS CONFIG_BOARD_DISPLAY_BUS
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_BUS"
#endif
#endif

#ifndef BOARD_DISPLAY_BRIGHTNESS_MODE
#ifdef CONFIG_BOARD_DISPLAY_BRIGHTNESS_MODE
#define BOARD_DISPLAY_BRIGHTNESS_MODE CONFIG_BOARD_DISPLAY_BRIGHTNESS_MODE
#else
#error "Missing mandatory board definition: BOARD_DISPLAY_BRIGHTNESS_MODE"
#endif
#endif

#ifndef BOARD_BTN_BOOT_PIN
#ifdef CONFIG_BOARD_BTN_BOOT_PIN
#define BOARD_BTN_BOOT_PIN CONFIG_BOARD_BTN_BOOT_PIN
#else
#error "Missing mandatory board definition: BOARD_BTN_BOOT_PIN"
#endif
#endif

#ifndef BOARD_LIGHT_SLEEP_KEEP_PINS
#error "Missing mandatory board definition: BOARD_LIGHT_SLEEP_KEEP_PINS"
#endif

// ============================================================================
// Category B: Bus-Specific Display Pins & Feature-Gated Peripherals
// ============================================================================

#if BOARD_DISPLAY_BUS == BOARD_BUS_QSPI

#ifndef BOARD_DISP_CS_PIN
#error "Missing mandatory board definition: BOARD_DISP_CS_PIN required for BOARD_BUS_QSPI"
#endif
#ifndef BOARD_DISP_SCLK_PIN
#error "Missing mandatory board definition: BOARD_DISP_SCLK_PIN required for BOARD_BUS_QSPI"
#endif
#ifndef BOARD_DISP_D0_PIN
#error "Missing mandatory board definition: BOARD_DISP_D0_PIN required for BOARD_BUS_QSPI"
#endif
#ifndef BOARD_DISP_D1_PIN
#error "Missing mandatory board definition: BOARD_DISP_D1_PIN required for BOARD_BUS_QSPI"
#endif
#ifndef BOARD_DISP_D2_PIN
#error "Missing mandatory board definition: BOARD_DISP_D2_PIN required for BOARD_BUS_QSPI"
#endif
#ifndef BOARD_DISP_D3_PIN
#error "Missing mandatory board definition: BOARD_DISP_D3_PIN required for BOARD_BUS_QSPI"
#endif
#ifndef BOARD_DISP_RST_PIN
#error "Missing mandatory board definition: BOARD_DISP_RST_PIN required for BOARD_BUS_QSPI"
#endif

#ifndef BOARD_DISP_MOSI_PIN
#define BOARD_DISP_MOSI_PIN -1
#endif
#ifndef BOARD_DISP_DC_PIN
#define BOARD_DISP_DC_PIN -1
#endif
#ifndef BOARD_DISP_I2C_SDA_PIN
#define BOARD_DISP_I2C_SDA_PIN -1
#endif
#ifndef BOARD_DISP_I2C_SCL_PIN
#define BOARD_DISP_I2C_SCL_PIN -1
#endif
#ifndef BOARD_DISP_I2C_ADDR
#define BOARD_DISP_I2C_ADDR 0
#endif

#elif BOARD_DISPLAY_BUS == BOARD_BUS_SPI

#ifndef BOARD_DISP_CS_PIN
#error "Missing mandatory board definition: BOARD_DISP_CS_PIN required for BOARD_BUS_SPI"
#endif
#ifndef BOARD_DISP_SCLK_PIN
#error "Missing mandatory board definition: BOARD_DISP_SCLK_PIN required for BOARD_BUS_SPI"
#endif
#ifndef BOARD_DISP_MOSI_PIN
#error "Missing mandatory board definition: BOARD_DISP_MOSI_PIN required for BOARD_BUS_SPI"
#endif
#ifndef BOARD_DISP_DC_PIN
#error "Missing mandatory board definition: BOARD_DISP_DC_PIN required for BOARD_BUS_SPI"
#endif
#ifndef BOARD_DISP_RST_PIN
#error "Missing mandatory board definition: BOARD_DISP_RST_PIN required for BOARD_BUS_SPI"
#endif

#ifndef BOARD_DISP_D0_PIN
#define BOARD_DISP_D0_PIN -1
#endif
#ifndef BOARD_DISP_D1_PIN
#define BOARD_DISP_D1_PIN -1
#endif
#ifndef BOARD_DISP_D2_PIN
#define BOARD_DISP_D2_PIN -1
#endif
#ifndef BOARD_DISP_D3_PIN
#define BOARD_DISP_D3_PIN -1
#endif
#ifndef BOARD_DISP_I2C_SDA_PIN
#define BOARD_DISP_I2C_SDA_PIN -1
#endif
#ifndef BOARD_DISP_I2C_SCL_PIN
#define BOARD_DISP_I2C_SCL_PIN -1
#endif
#ifndef BOARD_DISP_I2C_ADDR
#define BOARD_DISP_I2C_ADDR 0
#endif

#elif BOARD_DISPLAY_BUS == BOARD_BUS_I2C

#ifndef BOARD_DISP_I2C_SDA_PIN
#error "Missing mandatory board definition: BOARD_DISP_I2C_SDA_PIN required for BOARD_BUS_I2C"
#endif
#ifndef BOARD_DISP_I2C_SCL_PIN
#error "Missing mandatory board definition: BOARD_DISP_I2C_SCL_PIN required for BOARD_BUS_I2C"
#endif
#ifndef BOARD_DISP_I2C_ADDR
#error "Missing mandatory board definition: BOARD_DISP_I2C_ADDR required for BOARD_BUS_I2C"
#endif

#ifndef BOARD_DISP_CS_PIN
#define BOARD_DISP_CS_PIN -1
#endif
#ifndef BOARD_DISP_SCLK_PIN
#define BOARD_DISP_SCLK_PIN -1
#endif
#ifndef BOARD_DISP_MOSI_PIN
#define BOARD_DISP_MOSI_PIN -1
#endif
#ifndef BOARD_DISP_DC_PIN
#define BOARD_DISP_DC_PIN -1
#endif
#ifndef BOARD_DISP_RST_PIN
#define BOARD_DISP_RST_PIN -1
#endif
#ifndef BOARD_DISP_D0_PIN
#define BOARD_DISP_D0_PIN -1
#endif
#ifndef BOARD_DISP_D1_PIN
#define BOARD_DISP_D1_PIN -1
#endif
#ifndef BOARD_DISP_D2_PIN
#define BOARD_DISP_D2_PIN -1
#endif
#ifndef BOARD_DISP_D3_PIN
#define BOARD_DISP_D3_PIN -1
#endif

#else
#error "Unsupported BOARD_DISPLAY_BUS: must be BOARD_BUS_QSPI, BOARD_BUS_SPI, or BOARD_BUS_I2C"
#endif

// Display Brightness Mode
#if BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_PWM
#ifndef BOARD_DISP_BL_PIN
#error "Missing mandatory board definition: BOARD_DISP_BL_PIN required for BOARD_BRIGHTNESS_PWM"
#endif
#ifndef BOARD_DISP_BL_ACTIVE_LVL
#error "Missing mandatory board definition: BOARD_DISP_BL_ACTIVE_LVL required for BOARD_BRIGHTNESS_PWM"
#endif
#elif (BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_PANEL_DCS) || \
      (BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_NONE) || \
      (BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_CONTRAST)
#ifndef BOARD_DISP_BL_PIN
#define BOARD_DISP_BL_PIN -1
#endif
#ifndef BOARD_DISP_BL_ACTIVE_LVL
#define BOARD_DISP_BL_ACTIVE_LVL 0
#endif
#else
#error "Unsupported BOARD_DISPLAY_BRIGHTNESS_MODE: must be BOARD_BRIGHTNESS_NONE, BOARD_BRIGHTNESS_PANEL_DCS, BOARD_BRIGHTNESS_PWM, or BOARD_BRIGHTNESS_CONTRAST"
#endif

// ============================================================================
// Category C: Display & UI Capability Defaults
// ============================================================================

#ifndef BOARD_DISP_COLOR_MODE
#define BOARD_DISP_COLOR_MODE           BOARD_COLOR_RGB565
#endif

#ifndef BOARD_DISP_BRIGHTNESS_STEPS
#if BOARD_DISPLAY_BRIGHTNESS_MODE == BOARD_BRIGHTNESS_NONE
#define BOARD_DISP_BRIGHTNESS_STEPS     0
#else
#define BOARD_DISP_BRIGHTNESS_STEPS     256
#endif
#endif

#ifndef BOARD_DISP_CAN_ROTATE
#define BOARD_DISP_CAN_ROTATE           1
#endif

#ifndef BOARD_UI_ANIM_ENABLE
#if BOARD_DISPLAY_BUS == BOARD_BUS_I2C
#define BOARD_UI_ANIM_ENABLE            0
#else
#define BOARD_UI_ANIM_ENABLE            1
#endif
#endif

#ifndef BOARD_BRIGHTNESS_PRESETS
#define BOARD_BRIGHTNESS_PRESETS        {25, 50, 75, 100}
#endif

// Display Performance Tuning Defaults
#ifndef BOARD_DISP_PCLK_HZ
#define BOARD_DISP_PCLK_HZ              (40 * 1000 * 1000)
#endif
#ifndef BOARD_DISP_DRAW_BUF_LINES
#define BOARD_DISP_DRAW_BUF_LINES       (BOARD_DISPLAY_HEIGHT / 12)
#endif
#ifndef BOARD_DISP_DOUBLE_BUFFER
#define BOARD_DISP_DOUBLE_BUFFER        1
#endif
#ifndef BOARD_DISP_SW_ROTATE
#define BOARD_DISP_SW_ROTATE            0
#endif

// Touch Screen
#ifndef BOARD_HAS_TOUCH
#ifdef CONFIG_BOARD_HAS_TOUCH
#define BOARD_HAS_TOUCH CONFIG_BOARD_HAS_TOUCH
#else
#define BOARD_HAS_TOUCH 0
#endif
#endif

#if BOARD_HAS_TOUCH
#ifndef BOARD_TOUCH_CONTROLLER
#error "Missing mandatory board definition: BOARD_TOUCH_CONTROLLER required when BOARD_HAS_TOUCH is 1"
#endif
#ifndef BOARD_TOUCH_I2C_SDA_PIN
#error "Missing mandatory board definition: BOARD_TOUCH_I2C_SDA_PIN required when BOARD_HAS_TOUCH is 1"
#endif
#ifndef BOARD_TOUCH_I2C_SCL_PIN
#error "Missing mandatory board definition: BOARD_TOUCH_I2C_SCL_PIN required when BOARD_HAS_TOUCH is 1"
#endif
#ifndef BOARD_TOUCH_INT_PIN
#error "Missing mandatory board definition: BOARD_TOUCH_INT_PIN required when BOARD_HAS_TOUCH is 1"
#endif
#ifndef BOARD_TOUCH_RST_PIN
#error "Missing mandatory board definition: BOARD_TOUCH_RST_PIN required when BOARD_HAS_TOUCH is 1"
#endif
#ifndef BOARD_TOUCH_I2C_ADDR
#error "Missing mandatory board definition: BOARD_TOUCH_I2C_ADDR required when BOARD_HAS_TOUCH is 1"
#endif
#else
#ifndef BOARD_TOUCH_CONTROLLER
#define BOARD_TOUCH_CONTROLLER BOARD_TOUCH_CTRL_NONE
#endif
#ifndef BOARD_TOUCH_I2C_SDA_PIN
#define BOARD_TOUCH_I2C_SDA_PIN -1
#endif
#ifndef BOARD_TOUCH_I2C_SCL_PIN
#define BOARD_TOUCH_I2C_SCL_PIN -1
#endif
#ifndef BOARD_TOUCH_INT_PIN
#define BOARD_TOUCH_INT_PIN -1
#endif
#ifndef BOARD_TOUCH_RST_PIN
#define BOARD_TOUCH_RST_PIN -1
#endif
#ifndef BOARD_TOUCH_I2C_ADDR
#define BOARD_TOUCH_I2C_ADDR 0
#endif
#endif

// PMU (I2C Power Management Unit)
#ifndef BOARD_HAS_PMU
#ifdef CONFIG_BOARD_HAS_PMU
#define BOARD_HAS_PMU CONFIG_BOARD_HAS_PMU
#else
#define BOARD_HAS_PMU 0
#endif
#endif

#if BOARD_HAS_PMU
#ifndef BOARD_PMU_I2C_SDA_PIN
#error "Missing mandatory board definition: BOARD_PMU_I2C_SDA_PIN required when BOARD_HAS_PMU is 1"
#endif
#ifndef BOARD_PMU_I2C_SCL_PIN
#error "Missing mandatory board definition: BOARD_PMU_I2C_SCL_PIN required when BOARD_HAS_PMU is 1"
#endif
#ifndef BOARD_PMU_I2C_ADDR
#error "Missing mandatory board definition: BOARD_PMU_I2C_ADDR required when BOARD_HAS_PMU is 1"
#endif
#ifndef BOARD_PMU_INT_PIN
#define BOARD_PMU_INT_PIN -1
#endif
#else
#ifndef BOARD_PMU_I2C_SDA_PIN
#define BOARD_PMU_I2C_SDA_PIN -1
#endif
#ifndef BOARD_PMU_I2C_SCL_PIN
#define BOARD_PMU_I2C_SCL_PIN -1
#endif
#ifndef BOARD_PMU_I2C_ADDR
#define BOARD_PMU_I2C_ADDR 0
#endif
#ifndef BOARD_PMU_INT_PIN
#define BOARD_PMU_INT_PIN -1
#endif
#endif

// Secondary / Power Button
#ifndef BOARD_HAS_PWR_BTN
#ifdef CONFIG_BOARD_HAS_PWR_BTN
#define BOARD_HAS_PWR_BTN CONFIG_BOARD_HAS_PWR_BTN
#else
#define BOARD_HAS_PWR_BTN 0
#endif
#endif

#if BOARD_HAS_PWR_BTN
#ifndef BOARD_BTN_PWR_PIN
#error "Missing mandatory board definition: BOARD_BTN_PWR_PIN required when BOARD_HAS_PWR_BTN is 1"
#endif
#else
#ifndef BOARD_BTN_PWR_PIN
#define BOARD_BTN_PWR_PIN -1
#endif
#endif

// Power Latch
#ifndef BOARD_HAS_PWR_LATCH
#ifdef CONFIG_BOARD_HAS_PWR_LATCH
#define BOARD_HAS_PWR_LATCH CONFIG_BOARD_HAS_PWR_LATCH
#else
#define BOARD_HAS_PWR_LATCH 0
#endif
#endif

#if BOARD_HAS_PWR_LATCH
#ifndef BOARD_PWR_LATCH_PIN
#error "Missing mandatory board definition: BOARD_PWR_LATCH_PIN required when BOARD_HAS_PWR_LATCH is 1"
#endif
#ifndef BOARD_PWR_LATCH_ACTIVE_LVL
#error "Missing mandatory board definition: BOARD_PWR_LATCH_ACTIVE_LVL required when BOARD_HAS_PWR_LATCH is 1"
#endif
#else
#ifndef BOARD_PWR_LATCH_PIN
#define BOARD_PWR_LATCH_PIN -1
#endif
#ifndef BOARD_PWR_LATCH_ACTIVE_LVL
#define BOARD_PWR_LATCH_ACTIVE_LVL 0
#endif
#endif

// Status LED
#ifndef BOARD_HAS_STATUS_LED
#ifdef CONFIG_BOARD_HAS_STATUS_LED
#define BOARD_HAS_STATUS_LED CONFIG_BOARD_HAS_STATUS_LED
#else
#define BOARD_HAS_STATUS_LED 0
#endif
#endif

#if BOARD_HAS_STATUS_LED
#ifndef BOARD_LED_PIN
#error "Missing mandatory board definition: BOARD_LED_PIN required when BOARD_HAS_STATUS_LED is 1"
#endif
#ifndef BOARD_LED_ACTIVE_LEVEL
#error "Missing mandatory board definition: BOARD_LED_ACTIVE_LEVEL required when BOARD_HAS_STATUS_LED is 1"
#endif
#else
#ifndef BOARD_LED_PIN
#define BOARD_LED_PIN -1
#endif
#ifndef BOARD_LED_ACTIVE_LEVEL
#define BOARD_LED_ACTIVE_LEVEL 0
#endif
#endif

// Battery ADC
#ifndef BOARD_HAS_BATTERY_ADC
#ifdef CONFIG_BOARD_HAS_BATTERY_ADC
#define BOARD_HAS_BATTERY_ADC CONFIG_BOARD_HAS_BATTERY_ADC
#else
#define BOARD_HAS_BATTERY_ADC 0
#endif
#endif

#if BOARD_HAS_BATTERY_ADC
#ifndef BOARD_BATTERY_ADC_UNIT
#error "Missing mandatory board definition: BOARD_BATTERY_ADC_UNIT required when BOARD_HAS_BATTERY_ADC is 1"
#endif
#ifndef BOARD_BATTERY_ADC_CHANNEL
#error "Missing mandatory board definition: BOARD_BATTERY_ADC_CHANNEL required when BOARD_HAS_BATTERY_ADC is 1"
#endif
#ifndef BOARD_BATTERY_ADC_ATTEN
#error "Missing mandatory board definition: BOARD_BATTERY_ADC_ATTEN required when BOARD_HAS_BATTERY_ADC is 1"
#endif
#ifndef BOARD_VOLTAGE_DIVIDER_RATIO
#error "Missing mandatory board definition: BOARD_VOLTAGE_DIVIDER_RATIO required when BOARD_HAS_BATTERY_ADC is 1"
#endif
#ifndef BOARD_BATTERY_MIN_MV
#error "Missing mandatory board definition: BOARD_BATTERY_MIN_MV required when BOARD_HAS_BATTERY_ADC is 1"
#endif
#ifndef BOARD_BATTERY_MAX_MV
#error "Missing mandatory board definition: BOARD_BATTERY_MAX_MV required when BOARD_HAS_BATTERY_ADC is 1"
#endif
#else
#ifndef BOARD_BATTERY_ADC_UNIT
#define BOARD_BATTERY_ADC_UNIT 0
#endif
#ifndef BOARD_BATTERY_ADC_CHANNEL
#define BOARD_BATTERY_ADC_CHANNEL -1
#endif
#ifndef BOARD_BATTERY_ADC_ATTEN
#define BOARD_BATTERY_ADC_ATTEN 0
#endif
#ifndef BOARD_VOLTAGE_DIVIDER_RATIO
#define BOARD_VOLTAGE_DIVIDER_RATIO 0.0f
#endif
#ifndef BOARD_BATTERY_MIN_MV
#define BOARD_BATTERY_MIN_MV 0
#endif
#ifndef BOARD_BATTERY_MAX_MV
#define BOARD_BATTERY_MAX_MV 0
#endif
#endif

// Charge Detection
#ifndef BOARD_HAS_CHARGE_DETECT
#ifdef CONFIG_BOARD_HAS_CHARGE_DETECT
#define BOARD_HAS_CHARGE_DETECT CONFIG_BOARD_HAS_CHARGE_DETECT
#else
#define BOARD_HAS_CHARGE_DETECT 0
#endif
#endif

#if BOARD_HAS_CHARGE_DETECT
#ifndef BOARD_CHARGE_DETECT_PIN
#error "Missing mandatory board definition: BOARD_CHARGE_DETECT_PIN required when BOARD_HAS_CHARGE_DETECT is 1"
#endif
#ifndef BOARD_CHARGE_ACTIVE_LEVEL
#error "Missing mandatory board definition: BOARD_CHARGE_ACTIVE_LEVEL required when BOARD_HAS_CHARGE_DETECT is 1"
#endif
#else
#ifndef BOARD_CHARGE_DETECT_PIN
#define BOARD_CHARGE_DETECT_PIN -1
#endif
#ifndef BOARD_CHARGE_ACTIVE_LEVEL
#define BOARD_CHARGE_ACTIVE_LEVEL 0
#endif
#endif

// IMU (I2C Inertial Measurement Unit)
#ifndef BOARD_HAS_IMU
#ifdef CONFIG_BOARD_HAS_IMU
#define BOARD_HAS_IMU CONFIG_BOARD_HAS_IMU
#else
#define BOARD_HAS_IMU 0
#endif
#endif

#if BOARD_HAS_IMU
#ifndef BOARD_IMU_TYPE
#error "Missing mandatory board definition: BOARD_IMU_TYPE required when BOARD_HAS_IMU is 1"
#endif
#ifndef BOARD_IMU_I2C_SDA_PIN
#error "Missing mandatory board definition: BOARD_IMU_I2C_SDA_PIN required when BOARD_HAS_IMU is 1"
#endif
#ifndef BOARD_IMU_I2C_SCL_PIN
#error "Missing mandatory board definition: BOARD_IMU_I2C_SCL_PIN required when BOARD_HAS_IMU is 1"
#endif
#ifndef BOARD_IMU_I2C_ADDR
#error "Missing mandatory board definition: BOARD_IMU_I2C_ADDR required when BOARD_HAS_IMU is 1"
#endif
#ifndef BOARD_IMU_INT_PIN
#define BOARD_IMU_INT_PIN -1
#endif
#ifndef BOARD_IMU_YAW_SIGN
#define BOARD_IMU_YAW_SIGN -1
#endif
#else
#ifndef BOARD_IMU_TYPE
#define BOARD_IMU_TYPE BOARD_IMU_TYPE_NONE
#endif
#ifndef BOARD_IMU_I2C_SDA_PIN
#define BOARD_IMU_I2C_SDA_PIN -1
#endif
#ifndef BOARD_IMU_I2C_SCL_PIN
#define BOARD_IMU_I2C_SCL_PIN -1
#endif
#ifndef BOARD_IMU_I2C_ADDR
#define BOARD_IMU_I2C_ADDR 0
#endif
#ifndef BOARD_IMU_INT_PIN
#define BOARD_IMU_INT_PIN -1
#endif
#ifndef BOARD_IMU_YAW_SIGN
#define BOARD_IMU_YAW_SIGN 1
#endif
#endif

// GNSS / GPS
#ifndef BOARD_HAS_GPS
#ifdef CONFIG_BOARD_HAS_GPS
#define BOARD_HAS_GPS CONFIG_BOARD_HAS_GPS
#else
#define BOARD_HAS_GPS 0
#endif
#endif

#if BOARD_HAS_GPS
#ifndef BOARD_GPS_TYPE
#error "Missing mandatory board definition: BOARD_GPS_TYPE required when BOARD_HAS_GPS is 1"
#endif
#if BOARD_GPS_TYPE == BOARD_GPS_TYPE_LC76G_I2C
#ifndef BOARD_GPS_I2C_SDA_PIN
#error "Missing mandatory board definition: BOARD_GPS_I2C_SDA_PIN required when BOARD_GPS_TYPE is BOARD_GPS_TYPE_LC76G_I2C"
#endif
#ifndef BOARD_GPS_I2C_SCL_PIN
#error "Missing mandatory board definition: BOARD_GPS_I2C_SCL_PIN required when BOARD_GPS_TYPE is BOARD_GPS_TYPE_LC76G_I2C"
#endif
#ifndef BOARD_GPS_I2C_CMD_ADDR
#error "Missing mandatory board definition: BOARD_GPS_I2C_CMD_ADDR required when BOARD_GPS_TYPE is BOARD_GPS_TYPE_LC76G_I2C"
#endif
#ifndef BOARD_GPS_I2C_DATA_ADDR
#error "Missing mandatory board definition: BOARD_GPS_I2C_DATA_ADDR required when BOARD_GPS_TYPE is BOARD_GPS_TYPE_LC76G_I2C"
#endif
#endif
#else
#ifndef BOARD_GPS_TYPE
#define BOARD_GPS_TYPE BOARD_GPS_TYPE_NONE
#endif
#ifndef BOARD_GPS_I2C_SDA_PIN
#define BOARD_GPS_I2C_SDA_PIN -1
#endif
#ifndef BOARD_GPS_I2C_SCL_PIN
#define BOARD_GPS_I2C_SCL_PIN -1
#endif
#ifndef BOARD_GPS_I2C_CMD_ADDR
#define BOARD_GPS_I2C_CMD_ADDR 0
#endif
#ifndef BOARD_GPS_I2C_DATA_ADDR
#define BOARD_GPS_I2C_DATA_ADDR 0
#endif
#endif

// MicroSD & Map Storage Defaults
#ifndef BOARD_HAS_SDCARD
#define BOARD_HAS_SDCARD 0
#endif
#ifndef BOARD_SD_BUS_SDMMC
#define BOARD_SD_BUS_SDMMC 0
#endif
#ifndef BOARD_SDMMC_CMD_PIN
#define BOARD_SDMMC_CMD_PIN -1
#endif
#ifndef BOARD_SDMMC_CLK_PIN
#define BOARD_SDMMC_CLK_PIN -1
#endif
#ifndef BOARD_SDMMC_D0_PIN
#define BOARD_SDMMC_D0_PIN -1
#endif
#ifndef BOARD_HAS_FLASH_STORAGE
#define BOARD_HAS_FLASH_STORAGE 1
#endif
#ifndef BOARD_MAP_MAX_SEGMENTS
#define BOARD_MAP_MAX_SEGMENTS 240
#endif
#ifndef BOARD_ROUTE_MAX_POINTS
#define BOARD_ROUTE_MAX_POINTS 768
#endif

#ifdef __cplusplus
}
#endif

#endif // BOARD_CONFIG_H
