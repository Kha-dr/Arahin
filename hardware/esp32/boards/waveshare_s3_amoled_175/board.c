#include <stddef.h>
#include <stdint.h>
#include "board_config.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "input_hal.h"

static const char *TAG = "board_ws_amoled_175";

#define AXP2101_REG_CHIP_ID          0x03
#define AXP2101_REG_LDOS_ONOFF_CTRL0 0x90
// Enable ALDO1..ALDO4 and BLDO1 for AMOLED panel and touch rails
#define AXP2101_RAIL_ENABLE_MASK     0x1F

esp_err_t board_power_early_init(void)
{
    i2c_master_bus_config_t bus_cfg = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = (gpio_num_t)BOARD_PMU_I2C_SDA_PIN,
        .scl_io_num = (gpio_num_t)BOARD_PMU_I2C_SCL_PIN,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };

    i2c_master_bus_handle_t bus = NULL;
    esp_err_t ret = i2c_new_master_bus(&bus_cfg, &bus);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 I2C bus init failed (SDA=%d, SCL=%d): %s",
                 BOARD_PMU_I2C_SDA_PIN, BOARD_PMU_I2C_SCL_PIN, esp_err_to_name(ret));
        return ret;
    }

    ret = i2c_master_probe(bus, BOARD_PMU_I2C_ADDR, 50);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 probe failed at 0x%02X: %s",
                 BOARD_PMU_I2C_ADDR, esp_err_to_name(ret));
        i2c_del_master_bus(bus);
        return ret;
    }

    i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = BOARD_PMU_I2C_ADDR,
        .scl_speed_hz = 100000,
    };
    i2c_master_dev_handle_t dev = NULL;
    ret = i2c_master_bus_add_device(bus, &dev_cfg, &dev);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 add device failed: %s", esp_err_to_name(ret));
        i2c_del_master_bus(bus);
        return ret;
    }

    uint8_t reg = AXP2101_REG_CHIP_ID;
    uint8_t chip_id = 0;
    ret = i2c_master_transmit_receive(dev, &reg, 1, &chip_id, 1, 50);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 chip ID read failed: %s", esp_err_to_name(ret));
        i2c_master_bus_rm_device(dev);
        i2c_del_master_bus(bus);
        return ret;
    }

    uint8_t ldo_cmd[2] = { AXP2101_REG_LDOS_ONOFF_CTRL0, AXP2101_RAIL_ENABLE_MASK };
    ret = i2c_master_transmit(dev, ldo_cmd, sizeof(ldo_cmd), 50);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 rail enable write failed (chip_id=0x%02X): %s",
                 chip_id, esp_err_to_name(ret));
    } else {
        ESP_LOGI(TAG, "AXP2101 initialized at 0x%02X (chip_id=0x%02X, rails=0x%02X)",
                 BOARD_PMU_I2C_ADDR, chip_id, AXP2101_RAIL_ENABLE_MASK);
    }

    i2c_master_bus_rm_device(dev);
    i2c_del_master_bus(bus);
    return ret;
}

void board_power_pre_sleep(void)
{
    ESP_LOGI(TAG, "Pre-sleep hook (AMOLED 1.75)");
}

void board_light_sleep_pins_init(void)
{
    static const int s_keep_pins[] = BOARD_LIGHT_SLEEP_KEEP_PINS;
    int kept = 0;
    for (size_t i = 0; i < sizeof(s_keep_pins) / sizeof(s_keep_pins[0]); i++) {
        int pin = s_keep_pins[i];
        if (pin >= 0 && GPIO_IS_VALID_GPIO(pin)) {
            gpio_sleep_sel_dis((gpio_num_t)pin);
            kept++;
        }
    }
    if (kept == 0) {
        ESP_LOGW(TAG, "light sleep: 0 pins kept");
    } else {
        ESP_LOGI(TAG, "light sleep: %d pins kept", kept);
    }
}

esp_err_t board_input_init(void)
{
    esp_err_t ret = input_hal_start_default_buttons(false);
    if (ret != ESP_OK) {
        return ret;
    }
    return input_hal_start_cst9217_touch();
}
