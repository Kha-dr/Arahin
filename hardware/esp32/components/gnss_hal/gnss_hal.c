#include "gnss_hal.h"

#include "board_config.h"

#if !BOARD_HAS_GNSS || (BOARD_GNSS_RX_PIN < 0)

esp_err_t gnss_hal_init(void)
{
    return ESP_OK;
}

bool gnss_hal_has_fix(void)
{
    return false;
}

bool gnss_hal_get_telemetry(arahin_telemetry_sync_t *out)
{
    (void)out;
    return false;
}

#else /* BOARD_HAS_GNSS && (BOARD_GNSS_RX_PIN >= 0) */

#include <ctype.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "driver/uart.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/portmacro.h"
#include "freertos/task.h"

static const char *TAG = "gnss_hal";

#define GNSS_UART_RX_BUF_SIZE   1024
#define GNSS_TASK_STACK_BYTES   3072U
#define GNSS_TASK_STACK_WORDS   (GNSS_TASK_STACK_BYTES / sizeof(StackType_t))
#define GNSS_TASK_PRIORITY      3U
#define GNSS_TASK_CORE          0
#define GNSS_FIX_TIMEOUT_MS     5000U
#define GNSS_MOVING_THRESH_X10  30U   /* 3.0 km/h */
#define GNSS_LINE_MAX_LEN       128U
#define GNSS_RX_CHUNK_LEN       64U

typedef struct {
    bool has_fix;
    bool has_clock;
    uint8_t clock_hour;
    uint8_t clock_min;
    uint16_t speed_kmh_x10;
    uint32_t trip_dist_m;
    uint32_t elapsed_s;
    float dist_frac_m;
    uint32_t elapsed_ms_acc;
    TickType_t last_fix_tick;
    bool has_prev_fix_tick;
} gnss_state_t;

static portMUX_TYPE s_gnss_lock = portMUX_INITIALIZER_UNLOCKED;
static gnss_state_t s_state;
static bool s_initialized = false;

static StaticTask_t s_gnss_task_tcb;
static StackType_t s_gnss_task_stack[GNSS_TASK_STACK_WORDS];

static int hex_nibble(char c)
{
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'A' && c <= 'F') {
        return 10 + (c - 'A');
    }
    if (c >= 'a' && c <= 'f') {
        return 10 + (c - 'a');
    }
    return -1;
}

static bool verify_nmea_checksum(const char *line)
{
    if (line[0] != '$') {
        return false;
    }

    const char *star = strchr(line + 1, '*');
    if (star == NULL) {
        return true;
    }
    if (star[1] == '\0' || star[2] == '\0') {
        return false;
    }

    int hi = hex_nibble(star[1]);
    int lo = hex_nibble(star[2]);
    if (hi < 0 || lo < 0) {
        return false;
    }

    uint8_t calc = 0U;
    for (const char *p = line + 1; p < star; p++) {
        calc ^= (uint8_t)(*p);
    }
    uint8_t expected = (uint8_t)((hi << 4) | lo);
    return (calc == expected);
}

static void parse_rmc_line(const char *line)
{
    if (strncmp(line, "$GNRMC,", 7) != 0 && strncmp(line, "$GPRMC,", 7) != 0) {
        return;
    }
    if (!verify_nmea_checksum(line)) {
        return;
    }

    /* Extract fields 1 (UTC time), 2 (status), and 7 (speed in knots) */
    const char *fields[8] = {0};
    size_t field_lens[8] = {0};
    const char *p = line;
    for (size_t idx = 0U; idx < 8U; idx++) {
        fields[idx] = p;
        while (*p != '\0' && *p != ',' && *p != '*') {
            p++;
        }
        field_lens[idx] = (size_t)(p - fields[idx]);
        if (*p == ',') {
            p++;
        } else {
            break;
        }
    }

    bool valid_clock = false;
    uint8_t hh = 0U;
    uint8_t mm = 0U;
    if (field_lens[1] >= 6U) {
        const char *t = fields[1];
        if (isdigit((unsigned char)t[0]) && isdigit((unsigned char)t[1]) &&
            isdigit((unsigned char)t[2]) && isdigit((unsigned char)t[3]) &&
            isdigit((unsigned char)t[4]) && isdigit((unsigned char)t[5])) {
            uint8_t parsed_h = (uint8_t)((t[0] - '0') * 10 + (t[1] - '0'));
            uint8_t parsed_m = (uint8_t)((t[2] - '0') * 10 + (t[3] - '0'));
            uint8_t parsed_s = (uint8_t)((t[4] - '0') * 10 + (t[5] - '0'));
            if (parsed_h < 24U && parsed_m < 60U && parsed_s <= 60U) {
                hh = parsed_h;
                mm = parsed_m;
                valid_clock = true;
            }
        }
    }

    bool valid_fix = (field_lens[2] >= 1U && fields[2][0] == 'A');

    uint16_t speed_kmh_x10 = 0U;
    if (valid_fix && field_lens[7] > 0U && field_lens[7] < 16U) {
        char spd_buf[16];
        memcpy(spd_buf, fields[7], field_lens[7]);
        spd_buf[field_lens[7]] = '\0';

        char *endptr = NULL;
        float knots = strtof(spd_buf, &endptr);
        if (endptr != spd_buf && knots > 0.0f) {
            float kmh_x10_f = (knots * 1.852f * 10.0f) + 0.5f;
            if (kmh_x10_f >= 65535.0f) {
                speed_kmh_x10 = 65535U;
            } else {
                speed_kmh_x10 = (uint16_t)kmh_x10_f;
            }
        }
    }

    TickType_t now = xTaskGetTickCount();

    portENTER_CRITICAL(&s_gnss_lock);
    if (valid_clock) {
        s_state.clock_hour = hh;
        s_state.clock_min = mm;
        s_state.has_clock = true;
    }

    if (valid_fix) {
        if (s_state.has_prev_fix_tick) {
            uint32_t dt_ms = (uint32_t)((now - s_state.last_fix_tick) * portTICK_PERIOD_MS);
            if (dt_ms > 0U && dt_ms <= GNSS_FIX_TIMEOUT_MS &&
                speed_kmh_x10 >= GNSS_MOVING_THRESH_X10) {
                s_state.dist_frac_m += ((float)speed_kmh_x10 * (float)dt_ms) / 36000.0f;
                if (s_state.dist_frac_m >= 1.0f) {
                    uint32_t whole_m = (uint32_t)s_state.dist_frac_m;
                    s_state.trip_dist_m += whole_m;
                    s_state.dist_frac_m -= (float)whole_m;
                }

                s_state.elapsed_ms_acc += dt_ms;
                if (s_state.elapsed_ms_acc >= 1000U) {
                    uint32_t whole_s = s_state.elapsed_ms_acc / 1000U;
                    s_state.elapsed_s += whole_s;
                    s_state.elapsed_ms_acc %= 1000U;
                }
            }
        }

        s_state.speed_kmh_x10 = speed_kmh_x10;
        s_state.last_fix_tick = now;
        s_state.has_prev_fix_tick = true;
        s_state.has_fix = true;
    } else {
        s_state.speed_kmh_x10 = 0U;
        s_state.has_fix = false;
        s_state.has_prev_fix_tick = false;
    }
    portEXIT_CRITICAL(&s_gnss_lock);
}

static void gnss_rx_task(void *arg)
{
    (void)arg;
    const uart_port_t uart_num = (uart_port_t)BOARD_GNSS_UART_NUM;
    uint8_t rx_buf[GNSS_RX_CHUNK_LEN];
    char line[GNSS_LINE_MAX_LEN];
    size_t line_len = 0U;

    for (;;) {
        int n = uart_read_bytes(uart_num, rx_buf, sizeof(rx_buf), pdMS_TO_TICKS(200));
        if (n <= 0) {
            continue;
        }

        for (int i = 0; i < n; i++) {
            char c = (char)rx_buf[i];
            if (c == '$') {
                line_len = 0U;
                line[line_len++] = c;
            } else if (c == '\r' || c == '\n') {
                if (line_len > 6U) {
                    line[line_len] = '\0';
                    parse_rmc_line(line);
                }
                line_len = 0U;
            } else if (line_len > 0U && line_len < (sizeof(line) - 1U)) {
                line[line_len++] = c;
            }
        }
    }
}

static bool is_fix_fresh_locked(TickType_t now)
{
    if (!s_state.has_fix) {
        return false;
    }
    uint32_t age_ms = (uint32_t)((now - s_state.last_fix_tick) * portTICK_PERIOD_MS);
    if (age_ms > GNSS_FIX_TIMEOUT_MS) {
        s_state.has_fix = false;
        s_state.speed_kmh_x10 = 0U;
        return false;
    }
    return true;
}

esp_err_t gnss_hal_init(void)
{
    if (s_initialized) {
        return ESP_OK;
    }

    const uart_port_t uart_num = (uart_port_t)BOARD_GNSS_UART_NUM;
    const uart_config_t cfg = {
        .baud_rate = BOARD_GNSS_BAUD,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    esp_err_t err = uart_driver_install(uart_num, GNSS_UART_RX_BUF_SIZE, 0, 0, NULL, 0);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "uart_driver_install(UART%d) failed: %s",
                 (int)uart_num, esp_err_to_name(err));
        return err;
    }

    err = uart_param_config(uart_num, &cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "uart_param_config(UART%d) failed: %s",
                 (int)uart_num, esp_err_to_name(err));
        uart_driver_delete(uart_num);
        return err;
    }

    err = uart_set_pin(uart_num,
                       BOARD_GNSS_TX_PIN,
                       BOARD_GNSS_RX_PIN,
                       UART_PIN_NO_CHANGE,
                       UART_PIN_NO_CHANGE);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "uart_set_pin(UART%d, TX=%d, RX=%d) failed: %s",
                 (int)uart_num, (int)BOARD_GNSS_TX_PIN, (int)BOARD_GNSS_RX_PIN,
                 esp_err_to_name(err));
        uart_driver_delete(uart_num);
        return err;
    }

    TaskHandle_t task = xTaskCreateStaticPinnedToCore(
        gnss_rx_task,
        "gnss_hal",
        GNSS_TASK_STACK_WORDS,
        NULL,
        GNSS_TASK_PRIORITY,
        s_gnss_task_stack,
        &s_gnss_task_tcb,
        GNSS_TASK_CORE
    );
    if (task == NULL) {
        ESP_LOGE(TAG, "Failed to create gnss_hal task");
        uart_driver_delete(uart_num);
        return ESP_ERR_NO_MEM;
    }

    s_initialized = true;
    ESP_LOGI(TAG, "GNSS HAL initialized (UART%d TX=%d RX=%d @ %d baud)",
             (int)uart_num, (int)BOARD_GNSS_TX_PIN, (int)BOARD_GNSS_RX_PIN,
             (int)BOARD_GNSS_BAUD);
    return ESP_OK;
}

bool gnss_hal_has_fix(void)
{
    if (!s_initialized) {
        return false;
    }

    TickType_t now = xTaskGetTickCount();
    portENTER_CRITICAL(&s_gnss_lock);
    bool fresh = is_fix_fresh_locked(now);
    portEXIT_CRITICAL(&s_gnss_lock);
    return fresh;
}

bool gnss_hal_get_telemetry(arahin_telemetry_sync_t *out)
{
    if (!s_initialized || out == NULL) {
        return false;
    }

    TickType_t now = xTaskGetTickCount();
    portENTER_CRITICAL(&s_gnss_lock);
    if (!is_fix_fresh_locked(now)) {
        portEXIT_CRITICAL(&s_gnss_lock);
        return false;
    }

    out->phone_batt = 0U;
    out->hud_batt = 100U;
    out->speed_kmh_x10 = s_state.speed_kmh_x10;
    out->trip_dist_m = s_state.trip_dist_m;
    out->elapsed_s = s_state.elapsed_s;
    out->accu_volts_x10 = 0U;
    out->clock_hour = s_state.clock_hour;
    out->clock_min = s_state.clock_min;
    out->has_clock = s_state.has_clock;
    portEXIT_CRITICAL(&s_gnss_lock);
    return true;
}

#endif /* BOARD_HAS_GNSS && (BOARD_GNSS_RX_PIN >= 0) */
