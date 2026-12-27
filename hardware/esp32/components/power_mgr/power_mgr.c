#include "power_mgr.h"
#include "board_config.h"
#include "driver/gpio.h"
#include "driver/rtc_io.h"
#include "esp_adc/adc_oneshot.h"
#include "esp_log.h"
#include "esp_sleep.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#define TAG "POWER_MGR"
#define BATTERY_ADC_SAMPLE_COUNT 16

static adc_oneshot_unit_handle_t s_adc_handle = NULL;
static bool s_battery_available = false;

// ============================================================================
// Weak Board Power Hooks (overridable in boards/<board_id>/board.c)
// ============================================================================

esp_err_t __attribute__((weak)) board_power_early_init(void)
{
    return ESP_OK;
}

esp_err_t __attribute__((weak)) board_power_init(void)
{
    return ESP_OK;
}

bool __attribute__((weak)) board_power_is_charging(void)
{
#if defined(BOARD_CHARGE_DETECT_PIN) && (BOARD_CHARGE_DETECT_PIN >= 0)
    if (GPIO_IS_VALID_GPIO(BOARD_CHARGE_DETECT_PIN)) {
        return gpio_get_level((gpio_num_t)BOARD_CHARGE_DETECT_PIN) == BOARD_CHARGE_ACTIVE_LEVEL;
    }
#endif
    return false;
}

uint32_t __attribute__((weak)) board_power_get_battery_mv(void)
{
    return 0;
}

void __attribute__((weak)) board_power_pre_sleep(void)
{
}

void __attribute__((weak)) board_power_post_wake(void)
{
}

// ============================================================================
// Power Manager Public API
// ============================================================================

void power_mgr_early_init(void)
{
    esp_err_t ret = board_power_early_init();
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "board_power_early_init returned %s", esp_err_to_name(ret));
    }

#if defined(BOARD_PWR_LATCH_PIN) && (BOARD_PWR_LATCH_PIN >= 0)
    if (GPIO_IS_VALID_OUTPUT_GPIO(BOARD_PWR_LATCH_PIN)) {
        gpio_config_t pwr_conf = {
            .pin_bit_mask = (1ULL << BOARD_PWR_LATCH_PIN),
            .mode = GPIO_MODE_OUTPUT,
            .pull_up_en = GPIO_PULLUP_ENABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        gpio_config(&pwr_conf);
        gpio_set_level((gpio_num_t)BOARD_PWR_LATCH_PIN, BOARD_PWR_LATCH_ACTIVE_LVL);
    }
#endif

#if defined(BOARD_LED_PIN) && (BOARD_LED_PIN >= 0)
    if (GPIO_IS_VALID_OUTPUT_GPIO(BOARD_LED_PIN)) {
        gpio_config_t led_conf = {
            .pin_bit_mask = (1ULL << BOARD_LED_PIN),
            .mode = GPIO_MODE_OUTPUT,
            .pull_up_en = GPIO_PULLUP_DISABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        gpio_config(&led_conf);
        gpio_set_level((gpio_num_t)BOARD_LED_PIN, !BOARD_LED_ACTIVE_LEVEL);
    }
#endif
}

esp_err_t power_mgr_init(void)
{
    esp_err_t ret = board_power_init();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "board_power_init failed: %s", esp_err_to_name(ret));
        return ret;
    }

    if (!BOARD_HAS_BATTERY_ADC || BOARD_BATTERY_ADC_CHANNEL < 0) {
        s_battery_available = false;
        return ESP_OK;
    }

    if (s_adc_handle != NULL) {
        s_battery_available = true;
        return ESP_OK;
    }

    adc_unit_t unit = (BOARD_BATTERY_ADC_UNIT == 2) ? ADC_UNIT_2 : ADC_UNIT_1;
    adc_oneshot_unit_init_cfg_t init_cfg = {
        .unit_id = unit,
    };
    ret = adc_oneshot_new_unit(&init_cfg, &s_adc_handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ADC unit init failed: %s", esp_err_to_name(ret));
        s_battery_available = false;
        return ret;
    }

    adc_oneshot_chan_cfg_t chan_cfg = {
        .bitwidth = ADC_BITWIDTH_DEFAULT,
        .atten = (adc_atten_t)BOARD_BATTERY_ADC_ATTEN,
    };
    ret = adc_oneshot_config_channel(s_adc_handle, (adc_channel_t)BOARD_BATTERY_ADC_CHANNEL, &chan_cfg);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ADC channel config failed: %s", esp_err_to_name(ret));
        adc_oneshot_del_unit(s_adc_handle);
        s_adc_handle = NULL;
        s_battery_available = false;
        return ret;
    }

    s_battery_available = true;
    return ESP_OK;
}

bool power_mgr_is_charging(void)
{
    return board_power_is_charging();
}

bool power_mgr_is_battery_available(void)
{
    return s_battery_available;
}

uint32_t power_mgr_get_battery_voltage_mv(void)
{
    uint32_t hook_mv = board_power_get_battery_mv();
    if (hook_mv > 0) {
        return hook_mv;
    }

    if (!s_battery_available || s_adc_handle == NULL) {
        return 0;
    }

    int sum = 0;
    int valid = 0;
    for (int i = 0; i < BATTERY_ADC_SAMPLE_COUNT; i++) {
        int raw = 0;
        if (adc_oneshot_read(s_adc_handle, (adc_channel_t)BOARD_BATTERY_ADC_CHANNEL, &raw) == ESP_OK) {
            sum += raw;
            valid++;
        }
    }
    if (valid == 0) {
        ESP_LOGW(TAG, "Battery ADC read failed across all samples");
        return 0;
    }

    float avg_raw = (float)sum / (float)valid;
    // Approximate mV conversion (12-bit 3.3V full-scale * divider) when uncalibrated
    return (uint32_t)((avg_raw / 4095.0f) * 3300.0f * BOARD_VOLTAGE_DIVIDER_RATIO);
}

wakeup_reason_t power_mgr_get_wakeup_cause(void)
{
    esp_sleep_wakeup_cause_t cause = esp_sleep_get_wakeup_cause();
    switch (cause) {
        case ESP_SLEEP_WAKEUP_UNDEFINED:
            return WAKEUP_REASON_COLD_BOOT;
        case ESP_SLEEP_WAKEUP_TIMER:
            return WAKEUP_REASON_TIMER;
        case ESP_SLEEP_WAKEUP_EXT1: {
            uint64_t status = esp_sleep_get_ext1_wakeup_status();
            if (BOARD_BTN_BOOT_PIN >= 0 && (status & (1ULL << BOARD_BTN_BOOT_PIN))) {
                return WAKEUP_REASON_BOOT_BUTTON;
            }
            if (BOARD_BTN_PWR_PIN >= 0 && (status & (1ULL << BOARD_BTN_PWR_PIN))) {
                return WAKEUP_REASON_PWR_BUTTON;
            }
            return WAKEUP_REASON_OTHER;
        }
        default:
            return WAKEUP_REASON_OTHER;
    }
}

esp_err_t power_mgr_enter_light_sleep(uint32_t sleep_ms)
{
    board_power_pre_sleep();

    esp_err_t ret = esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "Failed to clear wakeup sources: %s", esp_err_to_name(ret));
    }

    bool gpio_wake_configured = false;
    if (BOARD_BTN_BOOT_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_BTN_BOOT_PIN)) {
        gpio_set_direction((gpio_num_t)BOARD_BTN_BOOT_PIN, GPIO_MODE_INPUT);
        if (gpio_wakeup_enable((gpio_num_t)BOARD_BTN_BOOT_PIN, GPIO_INTR_LOW_LEVEL) == ESP_OK) {
            gpio_wake_configured = true;
        }
    }
    if (BOARD_BTN_PWR_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_BTN_PWR_PIN) && BOARD_BTN_PWR_PIN != BOARD_BTN_BOOT_PIN) {
        gpio_set_direction((gpio_num_t)BOARD_BTN_PWR_PIN, GPIO_MODE_INPUT);
        if (gpio_wakeup_enable((gpio_num_t)BOARD_BTN_PWR_PIN, GPIO_INTR_LOW_LEVEL) == ESP_OK) {
            gpio_wake_configured = true;
        }
    }
#if BOARD_HAS_TOUCH
    if (BOARD_TOUCH_INT_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_TOUCH_INT_PIN)) {
        gpio_set_direction((gpio_num_t)BOARD_TOUCH_INT_PIN, GPIO_MODE_INPUT);
        if (gpio_wakeup_enable((gpio_num_t)BOARD_TOUCH_INT_PIN, GPIO_INTR_LOW_LEVEL) == ESP_OK) {
            gpio_wake_configured = true;
        }
    }
#endif
    if (gpio_wake_configured) {
        ret = esp_sleep_enable_gpio_wakeup();
        if (ret != ESP_OK) {
            ESP_LOGW(TAG, "Failed to enable GPIO light sleep wakeup: %s", esp_err_to_name(ret));
        }
    }

    if (sleep_ms > 0) {
        ret = esp_sleep_enable_timer_wakeup((uint64_t)sleep_ms * 1000ULL);
        if (ret != ESP_OK) {
            ESP_LOGW(TAG, "Failed to enable timer wakeup: %s", esp_err_to_name(ret));
        }
    }

    ret = esp_light_sleep_start();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "esp_light_sleep_start failed: %s", esp_err_to_name(ret));
    }

    board_power_post_wake();
    return ret;
}

static void wait_for_buttons_release(void)
{
    if (BOARD_BTN_BOOT_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_BTN_BOOT_PIN)) {
        gpio_set_direction((gpio_num_t)BOARD_BTN_BOOT_PIN, GPIO_MODE_INPUT);
    }
    if (BOARD_BTN_PWR_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_BTN_PWR_PIN) && BOARD_BTN_PWR_PIN != BOARD_BTN_BOOT_PIN) {
        gpio_set_direction((gpio_num_t)BOARD_BTN_PWR_PIN, GPIO_MODE_INPUT);
    }

    for (int cycle = 0; cycle < 300; cycle++) {
        bool pressed = false;
        if (BOARD_BTN_BOOT_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_BTN_BOOT_PIN) &&
            gpio_get_level((gpio_num_t)BOARD_BTN_BOOT_PIN) == 0) {
            pressed = true;
        }
        if (BOARD_BTN_PWR_PIN >= 0 && GPIO_IS_VALID_GPIO(BOARD_BTN_PWR_PIN) &&
            BOARD_BTN_PWR_PIN != BOARD_BTN_BOOT_PIN &&
            gpio_get_level((gpio_num_t)BOARD_BTN_PWR_PIN) == 0) {
            pressed = true;
        }
        if (!pressed) {
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}

void power_mgr_enter_deep_sleep(uint32_t sleep_seconds)
{
    ESP_LOGI(TAG, "Entering deep sleep (%lu s)", (unsigned long)sleep_seconds);

    wait_for_buttons_release();
    board_power_pre_sleep();
    vTaskDelay(pdMS_TO_TICKS(50));

    esp_sleep_disable_wakeup_source(ESP_SLEEP_WAKEUP_ALL);

    uint64_t ext1_pins = 0;
    if (BOARD_BTN_BOOT_PIN >= 0 && rtc_gpio_is_valid_gpio((gpio_num_t)BOARD_BTN_BOOT_PIN)) {
        ext1_pins |= (1ULL << BOARD_BTN_BOOT_PIN);
        rtc_gpio_pullup_en((gpio_num_t)BOARD_BTN_BOOT_PIN);
        rtc_gpio_pulldown_dis((gpio_num_t)BOARD_BTN_BOOT_PIN);
    }
    if (BOARD_BTN_PWR_PIN >= 0 && rtc_gpio_is_valid_gpio((gpio_num_t)BOARD_BTN_PWR_PIN) &&
        BOARD_BTN_PWR_PIN != BOARD_BTN_BOOT_PIN) {
        ext1_pins |= (1ULL << BOARD_BTN_PWR_PIN);
        rtc_gpio_pullup_en((gpio_num_t)BOARD_BTN_PWR_PIN);
        rtc_gpio_pulldown_dis((gpio_num_t)BOARD_BTN_PWR_PIN);
    }
    if (ext1_pins != 0) {
        esp_sleep_enable_ext1_wakeup_io(ext1_pins, ESP_EXT1_WAKEUP_ANY_LOW);
    }

    esp_sleep_pd_config(ESP_PD_DOMAIN_RTC_PERIPH, ESP_PD_OPTION_ON);

    if (sleep_seconds > 0) {
        esp_sleep_enable_timer_wakeup((uint64_t)sleep_seconds * 1000000ULL);
    }

#if defined(BOARD_PWR_LATCH_PIN) && (BOARD_PWR_LATCH_PIN >= 0)
    if (GPIO_IS_VALID_OUTPUT_GPIO(BOARD_PWR_LATCH_PIN)) {
        gpio_set_level((gpio_num_t)BOARD_PWR_LATCH_PIN, BOARD_PWR_LATCH_ACTIVE_LVL);
        gpio_hold_en((gpio_num_t)BOARD_PWR_LATCH_PIN);
    }
#endif

#if defined(BOARD_LED_PIN) && (BOARD_LED_PIN >= 0)
    if (GPIO_IS_VALID_OUTPUT_GPIO(BOARD_LED_PIN)) {
        gpio_set_level((gpio_num_t)BOARD_LED_PIN, !BOARD_LED_ACTIVE_LEVEL);
        gpio_hold_en((gpio_num_t)BOARD_LED_PIN);
    }
#endif

    gpio_deep_sleep_hold_en();
    esp_deep_sleep_start();
}

void power_mgr_power_off(void)
{
    ESP_LOGI(TAG, "Power off requested");
    wait_for_buttons_release();
#if defined(BOARD_PWR_LATCH_PIN) && (BOARD_PWR_LATCH_PIN >= 0)
    if (GPIO_IS_VALID_OUTPUT_GPIO(BOARD_PWR_LATCH_PIN)) {
        gpio_hold_dis((gpio_num_t)BOARD_PWR_LATCH_PIN);
        gpio_set_level((gpio_num_t)BOARD_PWR_LATCH_PIN, !BOARD_PWR_LATCH_ACTIVE_LVL);
        vTaskDelay(pdMS_TO_TICKS(500));
    }
#endif
    power_mgr_enter_deep_sleep(0);
}
