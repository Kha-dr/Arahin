#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "board_config.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "input_hal.h"

static const char *TAG = "board_ws_amoled_175";

#define AXP2101_REG_CHIP_ID          0x03
#define AXP2101_REG_INTEN1           0x41
#define AXP2101_REG_INTSTS1          0x49
#define AXP2101_REG_LDOS_ONOFF_CTRL0 0x90
#define AXP2101_IRQ_PKEY_NEG         0x02
// Enable ALDO1..ALDO4 and BLDO1 for AMOLED panel and touch rails
#define AXP2101_RAIL_ENABLE_MASK     0x1F

static i2c_master_dev_handle_t s_pmu_irq_dev = NULL;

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
        .scl_speed_hz = 400000,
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

static void axp_pwr_btn_task(void *arg)
{
    (void)arg;
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(100));
        if (s_pmu_irq_dev == NULL) {
            continue;
        }
        uint8_t reg = AXP2101_REG_INTSTS1;
        uint8_t sts = 0;
        esp_err_t ret = i2c_master_transmit_receive(s_pmu_irq_dev, &reg, 1, &sts, 1, 50);
        if (ret == ESP_OK && sts != 0) {
            uint8_t clr[2] = { AXP2101_REG_INTSTS1, sts };
            (void)i2c_master_transmit(s_pmu_irq_dev, clr, sizeof(clr), 50);
            if ((sts & AXP2101_IRQ_PKEY_NEG) != 0U) {
                ESP_LOGI(TAG, "AXP2101 PWR press (0x%02X)", sts);
                input_button_on_pwr_press();
            }
        }
    }
}

static void start_axp_pwr_button(void)
{
    i2c_master_bus_handle_t bus = (i2c_master_bus_handle_t)input_hal_get_touch_i2c_bus();
    if (bus == NULL) {
        ESP_LOGW(TAG, "AXP2101 PWR IRQ skipped: shared I2C bus unavailable");
        return;
    }

    esp_err_t ret = ESP_OK;

    i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = BOARD_PMU_I2C_ADDR,
        .scl_speed_hz = 400000,
    };
    ret = i2c_master_bus_add_device(bus, &dev_cfg, &s_pmu_irq_dev);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 PWR IRQ add device failed: %s", esp_err_to_name(ret));
        s_pmu_irq_dev = NULL;
        return;
    }

    uint8_t en_cmd[2] = { AXP2101_REG_INTEN1, AXP2101_IRQ_PKEY_NEG };
    ret = i2c_master_transmit(s_pmu_irq_dev, en_cmd, sizeof(en_cmd), 50);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 INTEN1 write failed: %s", esp_err_to_name(ret));
    }

    uint8_t clr_cmd[2] = { AXP2101_REG_INTSTS1, 0xFF };
    ret = i2c_master_transmit(s_pmu_irq_dev, clr_cmd, sizeof(clr_cmd), 50);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 INTSTS1 clear failed: %s", esp_err_to_name(ret));
    }

#if CONFIG_FREERTOS_NUMBER_OF_CORES > 1
    if (xTaskCreatePinnedToCore(axp_pwr_btn_task, "axp_pwr_btn", 3072, NULL, 2, NULL, 0) != pdPASS) {
#else
    if (xTaskCreate(axp_pwr_btn_task, "axp_pwr_btn", 3072, NULL, 2, NULL) != pdPASS) {
#endif
        ESP_LOGW(TAG, "AXP2101 PWR task creation failed");
    }
}

esp_err_t board_input_init(void)
{
    esp_err_t ret = input_button_init(true);
    if (ret != ESP_OK) {
        return ret;
    }
    ret = input_touch_init();
    if (ret == ESP_OK) {
        start_axp_pwr_button();
    }
    return ret;
}
