#include "gps_hal.h"
#include "board_config.h"

#if !defined(BOARD_HAS_GPS) || !BOARD_HAS_GPS || (BOARD_GPS_TYPE != BOARD_GPS_TYPE_LC76G_I2C)

esp_err_t gps_hal_init(void *shared_i2c_bus)
{
    (void)shared_i2c_bus;
    return ESP_ERR_NOT_SUPPORTED;
}

bool gps_hal_is_present(void)
{
    return false;
}

bool gps_hal_get_fix(gps_hal_fix_t *out_fix)
{
    (void)out_fix;
    return false;
}

void gps_hal_set_sleep_mode(bool sleeping)
{
    (void)sleeping;
}

#else // BOARD_HAS_GPS && (BOARD_GPS_TYPE == BOARD_GPS_TYPE_LC76G_I2C)

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "gps_hal";

#define GPS_I2C_FREQ_HZ             400000U
#define GPS_I2C_TIMEOUT_MS          50

#define GPS_TASK_STACK_BYTES        3584U
#define GPS_TASK_PRIO               2
#define GPS_POLL_AWAKE_MS           250U
#define GPS_POLL_SLEEP_MS           1500U

#define GPS_MAX_AVAIL_BYTES         8192U
#define GPS_MAX_POLL_BYTES          1024U
#define GPS_RX_CHUNK_BYTES          256U
#define GPS_NMEA_LINE_MAX           128U
#define GPS_NMEA_MAX_FIELDS         20U
#define GPS_FIX_STALE_US            5000000LL

static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;

static i2c_master_dev_handle_t s_cmd_dev = NULL;
static i2c_master_dev_handle_t s_data_dev = NULL;
static bool s_present = false;
static bool s_sleeping = false;
static bool s_rmc_has_pos = false;
static gps_hal_fix_t s_fix;

static uint8_t s_rx_buf[GPS_RX_CHUNK_BYTES];
static char s_nmea_line[GPS_NMEA_LINE_MAX];
static size_t s_nmea_len = 0U;
static bool s_nmea_overflow = false;

static StackType_t s_gps_task_stack[GPS_TASK_STACK_BYTES / sizeof(StackType_t)];
static StaticTask_t s_gps_task_tcb;
static TaskHandle_t s_gps_task = NULL;

static int hex_nibble(char c)
{
    if (c >= '0' && c <= '9') {
        return c - '0';
    }
    if (c >= 'A' && c <= 'F') {
        return (c - 'A') + 10;
    }
    if (c >= 'a' && c <= 'f') {
        return (c - 'a') + 10;
    }
    return -1;
}

static bool is_digit_char(char c)
{
    return (c >= '0' && c <= '9');
}

static bool parse_uint_n(const char *s, size_t n, uint32_t *out_val)
{
    if (s == NULL || n == 0U || out_val == NULL) {
        return false;
    }
    uint32_t val = 0U;
    for (size_t i = 0U; i < n; i++) {
        if (!is_digit_char(s[i])) {
            return false;
        }
        val = (val * 10U) + (uint32_t)(s[i] - '0');
    }
    *out_val = val;
    return true;
}

static bool parse_uint(const char *s, uint32_t *out_val)
{
    if (s == NULL || s[0] == '\0' || out_val == NULL) {
        return false;
    }
    uint32_t val = 0U;
    for (size_t i = 0U; s[i] != '\0'; i++) {
        if (!is_digit_char(s[i])) {
            return false;
        }
        if (val > (UINT32_MAX - 9U) / 10U) {
            return false;
        }
        val = (val * 10U) + (uint32_t)(s[i] - '0');
    }
    *out_val = val;
    return true;
}

static bool parse_ufloat(const char *s, float *out_val)
{
    if (s == NULL || s[0] == '\0' || out_val == NULL) {
        return false;
    }
    bool saw_digit = false;
    bool saw_dot = false;
    float int_part = 0.0f;
    float frac_part = 0.0f;
    float frac_scale = 0.1f;

    for (size_t i = 0U; s[i] != '\0'; i++) {
        char c = s[i];
        if (is_digit_char(c)) {
            saw_digit = true;
            float d = (float)(c - '0');
            if (!saw_dot) {
                int_part = (int_part * 10.0f) + d;
            } else {
                frac_part += d * frac_scale;
                frac_scale *= 0.1f;
            }
        } else if (c == '.' && !saw_dot) {
            saw_dot = true;
        } else {
            return false;
        }
    }
    if (!saw_digit) {
        return false;
    }
    *out_val = int_part + frac_part;
    return true;
}

static bool parse_utc_time(const char *s, uint8_t *out_h, uint8_t *out_m, uint8_t *out_s)
{
    if (s == NULL || strlen(s) < 6U) {
        return false;
    }
    uint32_t hh = 0U;
    uint32_t mm = 0U;
    uint32_t ss = 0U;
    if (!parse_uint_n(s, 2U, &hh) ||
        !parse_uint_n(s + 2U, 2U, &mm) ||
        !parse_uint_n(s + 4U, 2U, &ss)) {
        return false;
    }
    if (hh >= 24U || mm >= 60U || ss > 60U) {
        return false;
    }
    *out_h = (uint8_t)hh;
    *out_m = (uint8_t)mm;
    *out_s = (uint8_t)ss;
    return true;
}

static bool parse_nmea_coord(const char *coord, char hemi, bool is_lng, int32_t *out_e7)
{
    if (coord == NULL || coord[0] == '\0' || out_e7 == NULL) {
        return false;
    }
    bool neg = false;
    if (!is_lng) {
        if (hemi == 'S') {
            neg = true;
        } else if (hemi != 'N') {
            return false;
        }
    } else {
        if (hemi == 'W') {
            neg = true;
        } else if (hemi != 'E') {
            return false;
        }
    }

    const char *dot = strchr(coord, '.');
    size_t int_len = (dot != NULL) ? (size_t)(dot - coord) : strlen(coord);
    if (int_len < 3U) {
        return false;
    }
    size_t deg_len = int_len - 2U;
    if (deg_len > (is_lng ? 3U : 2U)) {
        return false;
    }

    uint32_t deg = 0U;
    uint32_t min_whole = 0U;
    if (!parse_uint_n(coord, deg_len, &deg) ||
        !parse_uint_n(coord + deg_len, 2U, &min_whole)) {
        return false;
    }
    if (min_whole >= 60U) {
        return false;
    }

    uint64_t frac_e8 = 0ULL;
    uint64_t place = 10000000ULL;
    if (dot != NULL) {
        for (const char *p = dot + 1; *p != '\0'; p++) {
            if (!is_digit_char(*p)) {
                return false;
            }
            if (place > 0ULL) {
                frac_e8 += (uint64_t)(*p - '0') * place;
                place /= 10ULL;
            }
        }
    }

    uint64_t min_e8 = ((uint64_t)min_whole * 100000000ULL) + frac_e8;
    uint64_t deg_from_min_e7 = (min_e8 + 300ULL) / 600ULL;
    uint64_t total_e7 = ((uint64_t)deg * 10000000ULL) + deg_from_min_e7;
    uint64_t max_e7 = is_lng ? 1800000000ULL : 900000000ULL;
    if (total_e7 > max_e7) {
        return false;
    }

    int32_t signed_e7 = (int32_t)total_e7;
    *out_e7 = neg ? -signed_e7 : signed_e7;
    return true;
}

static bool compute_is_strong_fix(const gps_hal_fix_t *f)
{
    return (f->fix_quality >= 1U &&
            f->satellites >= 5U &&
            f->hdop_x10 > 0U &&
            f->hdop_x10 <= 25U);
}

static bool validate_nmea_checksum(char *line, size_t len, size_t *out_body_len)
{
    if (len < 4U || line[0] != '$') {
        return false;
    }
    char *star = strchr(line, '*');
    if (star == NULL) {
        return false;
    }
    size_t star_idx = (size_t)(star - line);
    if (star_idx + 3U != len) {
        return false;
    }
    int hi = hex_nibble(line[star_idx + 1U]);
    int lo = hex_nibble(line[star_idx + 2U]);
    if (hi < 0 || lo < 0) {
        return false;
    }
    uint8_t expected = (uint8_t)((hi << 4) | lo);
    uint8_t xsum = 0U;
    for (size_t i = 1U; i < star_idx; i++) {
        xsum ^= (uint8_t)line[i];
    }
    if (xsum != expected) {
        return false;
    }
    line[star_idx] = '\0';
    *out_body_len = star_idx;
    return true;
}

static size_t split_nmea_fields(char *line, char *fields[], size_t max_fields)
{
    size_t count = 0U;
    char *p = line;
    for (;;) {
        if (count >= max_fields) {
            break;
        }
        fields[count++] = p;
        char *comma = strchr(p, ',');
        if (comma == NULL) {
            break;
        }
        *comma = '\0';
        p = comma + 1;
    }
    return count;
}

static void parse_rmc(char *fields[], size_t nfields)
{
    if (nfields < 9U) {
        return;
    }
    uint8_t h = 0U;
    uint8_t m = 0U;
    uint8_t s = 0U;
    bool has_time = parse_utc_time(fields[1], &h, &m, &s);

    char status = fields[2][0];
    if (status != 'A') {
        if (has_time) {
            taskENTER_CRITICAL(&s_mux);
            s_fix.utc_hour = h;
            s_fix.utc_min = m;
            s_fix.utc_sec = s;
            s_fix.has_time = true;
            if (status == 'V') {
                s_fix.has_fix = false;
                s_fix.is_strong_fix = false;
            }
            taskEXIT_CRITICAL(&s_mux);
        }
        return;
    }

    int32_t lat_e7 = 0;
    int32_t lng_e7 = 0;
    if (!parse_nmea_coord(fields[3], fields[4][0], false, &lat_e7) ||
        !parse_nmea_coord(fields[5], fields[6][0], true, &lng_e7)) {
        return;
    }

    bool has_speed = false;
    uint16_t speed_kmh_x10 = 0U;
    float knots = 0.0f;
    if (fields[7][0] != '\0' && parse_ufloat(fields[7], &knots)) {
        float scaled = (knots * 18.52f) + 0.5f;
        if (scaled < 0.0f) {
            scaled = 0.0f;
        } else if (scaled > 65535.0f) {
            scaled = 65535.0f;
        }
        speed_kmh_x10 = (uint16_t)scaled;
        has_speed = true;
    }

    bool has_heading = false;
    uint16_t heading_deg = 0U;
    float cog = 0.0f;
    if (fields[8][0] != '\0' && parse_ufloat(fields[8], &cog)) {
        int32_t deg = ((int32_t)(cog + 0.5f)) % 360;
        if (deg < 0) {
            deg += 360;
        }
        heading_deg = (uint16_t)deg;
        has_heading = true;
    }

    int64_t now_us = esp_timer_get_time();
    taskENTER_CRITICAL(&s_mux);
    s_rmc_has_pos = true;
    s_fix.lat_e7 = lat_e7;
    s_fix.lng_e7 = lng_e7;
    if (has_speed) {
        s_fix.speed_kmh_x10 = speed_kmh_x10;
    }
    if (has_heading) {
        s_fix.heading_deg = heading_deg;
    }
    if (has_time) {
        s_fix.utc_hour = h;
        s_fix.utc_min = m;
        s_fix.utc_sec = s;
        s_fix.has_time = true;
    }
    s_fix.has_fix = true;
    s_fix.is_strong_fix = compute_is_strong_fix(&s_fix);
    s_fix.last_fix_us = now_us;
    s_fix.fix_seq++;
    taskEXIT_CRITICAL(&s_mux);
}

static void parse_gga(char *fields[], size_t nfields)
{
    if (nfields < 9U) {
        return;
    }
    uint32_t fix_quality = 0U;
    if (!parse_uint(fields[6], &fix_quality) || fix_quality > 9U) {
        return;
    }

    uint32_t sats = 0U;
    bool has_sats = (fields[7][0] != '\0' && parse_uint(fields[7], &sats) && sats <= 99U);

    uint16_t hdop_x10 = 0U;
    bool has_hdop = false;
    float hdop = 0.0f;
    if (fields[8][0] != '\0' && parse_ufloat(fields[8], &hdop)) {
        float scaled = (hdop * 10.0f) + 0.5f;
        if (scaled < 0.0f) {
            scaled = 0.0f;
        } else if (scaled > 65535.0f) {
            scaled = 65535.0f;
        }
        hdop_x10 = (uint16_t)scaled;
        has_hdop = true;
    }

    if (fix_quality == 0U) {
        taskENTER_CRITICAL(&s_mux);
        s_fix.fix_quality = 0U;
        if (has_sats) {
            s_fix.satellites = (uint8_t)sats;
        }
        if (has_hdop) {
            s_fix.hdop_x10 = hdop_x10;
        }
        s_fix.has_fix = false;
        s_fix.is_strong_fix = false;
        taskEXIT_CRITICAL(&s_mux);
        return;
    }

    uint8_t h = 0U;
    uint8_t m = 0U;
    uint8_t s = 0U;
    bool has_time = parse_utc_time(fields[1], &h, &m, &s);

    int32_t lat_e7 = 0;
    int32_t lng_e7 = 0;
    bool has_pos = (parse_nmea_coord(fields[2], fields[3][0], false, &lat_e7) &&
                    parse_nmea_coord(fields[4], fields[5][0], true, &lng_e7));

    int64_t now_us = esp_timer_get_time();
    taskENTER_CRITICAL(&s_mux);
    s_fix.fix_quality = (uint8_t)fix_quality;
    if (has_sats) {
        s_fix.satellites = (uint8_t)sats;
    }
    if (has_hdop) {
        s_fix.hdop_x10 = hdop_x10;
    }
    if (!s_rmc_has_pos && has_pos) {
        s_fix.lat_e7 = lat_e7;
        s_fix.lng_e7 = lng_e7;
    }
    if (!s_fix.has_time && has_time) {
        s_fix.utc_hour = h;
        s_fix.utc_min = m;
        s_fix.utc_sec = s;
        s_fix.has_time = true;
    }
    s_fix.has_fix = true;
    s_fix.is_strong_fix = compute_is_strong_fix(&s_fix);
    s_fix.last_fix_us = now_us;
    s_fix.fix_seq++;
    taskEXIT_CRITICAL(&s_mux);
}

static void nmea_process_line(char *line, size_t len)
{
    size_t body_len = 0U;
    if (!validate_nmea_checksum(line, len, &body_len)) {
        return;
    }
    char *fields[GPS_NMEA_MAX_FIELDS];
    size_t nfields = split_nmea_fields(line, fields, GPS_NMEA_MAX_FIELDS);
    if (nfields == 0U) {
        return;
    }
    size_t tag_len = strlen(fields[0]);
    if (tag_len < 6U || fields[0][0] != '$') {
        return;
    }
    const char *suffix = fields[0] + (tag_len - 3U);
    if (strcmp(suffix, "RMC") == 0) {
        parse_rmc(fields, nfields);
    } else if (strcmp(suffix, "GGA") == 0) {
        parse_gga(fields, nfields);
    }
}

static void nmea_feed_byte(char ch)
{
    if (ch == '$') {
        s_nmea_line[0] = '$';
        s_nmea_len = 1U;
        s_nmea_overflow = false;
        return;
    }
    if (ch == '\r' || ch == '\n') {
        if (!s_nmea_overflow && s_nmea_len > 0U && s_nmea_line[0] == '$') {
            s_nmea_line[s_nmea_len] = '\0';
            nmea_process_line(s_nmea_line, s_nmea_len);
        }
        s_nmea_len = 0U;
        s_nmea_overflow = false;
        return;
    }
    if (s_nmea_len == 0U || s_nmea_overflow) {
        return;
    }
    if (s_nmea_len < (sizeof(s_nmea_line) - 1U)) {
        s_nmea_line[s_nmea_len++] = ch;
    } else {
        s_nmea_overflow = true;
    }
}

static void gps_task(void *arg)
{
    (void)arg;

    static const uint8_t s_query_tx_len_cmd[8] = {
        0x00U, 0x08U, 0x51U, 0xAAU, 0x04U, 0x00U, 0x00U, 0x00U
    };
    uint32_t i2c_err_cnt = 0U;
    bool ever_ok = false;

    for (;;) {
        bool sleeping = false;
        taskENTER_CRITICAL(&s_mux);
        sleeping = s_sleeping;
        taskEXIT_CRITICAL(&s_mux);

        uint32_t poll_ms = sleeping ? GPS_POLL_SLEEP_MS : GPS_POLL_AWAKE_MS;
        if (!sleeping && i2c_err_cnt >= 10U && !ever_ok) {
            poll_ms = 15000U;
        } else if (!sleeping && i2c_err_cnt >= 5U) {
            poll_ms = 2000U;
        }
        vTaskDelay(pdMS_TO_TICKS(poll_ms));

        uint8_t len_buf[4] = { 0 };
        esp_err_t ret = i2c_master_transmit(
            s_cmd_dev, s_query_tx_len_cmd, sizeof(s_query_tx_len_cmd), GPS_I2C_TIMEOUT_MS);
        if (ret != ESP_OK) {
            i2c_err_cnt++;
            if (i2c_err_cnt == 1U || (i2c_err_cnt % 40U) == 0U) {
                ESP_LOGW(TAG, "LC76G query TX len failed (%lu): %s",
                         (unsigned long)i2c_err_cnt, esp_err_to_name(ret));
            }
            continue;
        }

        /* Quectel LC76G requires >=10-15ms after 0x50 command write before 0x54 read */
        vTaskDelay(pdMS_TO_TICKS(15));

        ret = i2c_master_receive(s_data_dev, len_buf, sizeof(len_buf), GPS_I2C_TIMEOUT_MS);
        if (ret != ESP_OK) {
            i2c_err_cnt++;
            if (i2c_err_cnt == 1U || (i2c_err_cnt % 40U) == 0U) {
                ESP_LOGW(TAG, "LC76G read TX len failed (%lu): %s",
                         (unsigned long)i2c_err_cnt, esp_err_to_name(ret));
            }
            continue;
        }
        i2c_err_cnt = 0U;
        ever_ok = true;

        uint32_t avail = (uint32_t)len_buf[0]
                       | ((uint32_t)len_buf[1] << 8)
                       | ((uint32_t)len_buf[2] << 16)
                       | ((uint32_t)len_buf[3] << 24);
        uint32_t read_total = 0U;

        while (avail > 0U && avail <= GPS_MAX_AVAIL_BYTES && read_total < GPS_MAX_POLL_BYTES) {
            uint32_t chunk = (avail < GPS_RX_CHUNK_BYTES) ? avail : GPS_RX_CHUNK_BYTES;
            uint32_t budget = GPS_MAX_POLL_BYTES - read_total;
            if (chunk > budget) {
                chunk = budget;
            }

            uint8_t read_cmd[8] = {
                0x00U,
                0x20U,
                0x51U,
                0xAAU,
                (uint8_t)(chunk & 0xFFU),
                (uint8_t)((chunk >> 8) & 0xFFU),
                (uint8_t)((chunk >> 16) & 0xFFU),
                (uint8_t)((chunk >> 24) & 0xFFU),
            };

            ret = i2c_master_transmit(s_cmd_dev, read_cmd, sizeof(read_cmd), GPS_I2C_TIMEOUT_MS);
            if (ret != ESP_OK) {
                ESP_LOGW(TAG, "LC76G read request (%lu B) failed: %s",
                         (unsigned long)chunk, esp_err_to_name(ret));
                break;
            }

            vTaskDelay(pdMS_TO_TICKS(15));

            ret = i2c_master_receive(s_data_dev, s_rx_buf, chunk, GPS_I2C_TIMEOUT_MS);
            if (ret != ESP_OK) {
                ESP_LOGW(TAG, "LC76G data read (%lu B) failed: %s",
                         (unsigned long)chunk, esp_err_to_name(ret));
                break;
            }

            for (uint32_t i = 0U; i < chunk; i++) {
                nmea_feed_byte((char)s_rx_buf[i]);
            }

            avail -= chunk;
            read_total += chunk;
        }
    }
}

esp_err_t gps_hal_init(void *shared_i2c_bus)
{
    if (s_present) {
        return ESP_OK;
    }
    if (shared_i2c_bus == NULL) {
        ESP_LOGW(TAG, "LC76G init failed: shared I2C bus is NULL (%s)",
                 esp_err_to_name(ESP_ERR_INVALID_ARG));
        return ESP_ERR_INVALID_ARG;
    }

    i2c_master_bus_handle_t bus = (i2c_master_bus_handle_t)shared_i2c_bus;
    const i2c_device_config_t data_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = BOARD_GPS_I2C_DATA_ADDR,
        .scl_speed_hz = GPS_I2C_FREQ_HZ,
    };

    esp_err_t ret = i2c_master_probe(bus, BOARD_GPS_I2C_CMD_ADDR, GPS_I2C_TIMEOUT_MS);
    if (ret != ESP_OK) {
        if (i2c_master_bus_add_device(bus, &data_cfg, &s_data_dev) == ESP_OK) {
            uint8_t dummy = 0U;
            (void)i2c_master_receive(s_data_dev, &dummy, 1, GPS_I2C_TIMEOUT_MS);
        }
        vTaskDelay(pdMS_TO_TICKS(2));
        ret = i2c_master_probe(bus, BOARD_GPS_I2C_CMD_ADDR, GPS_I2C_TIMEOUT_MS);
        if (ret != ESP_OK) {
            if (s_data_dev != NULL) {
                i2c_master_bus_rm_device(s_data_dev);
                s_data_dev = NULL;
            }
            ESP_LOGI(TAG, "LC76G GNSS not detected at 0x%02X (non-G board)",
                     BOARD_GPS_I2C_CMD_ADDR);
            return ESP_ERR_NOT_FOUND;
        }
    }

    const i2c_device_config_t cmd_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = BOARD_GPS_I2C_CMD_ADDR,
        .scl_speed_hz = GPS_I2C_FREQ_HZ,
    };
    ret = i2c_master_bus_add_device(bus, &cmd_cfg, &s_cmd_dev);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "LC76G add cmd device at 0x%02X failed: %s",
                 BOARD_GPS_I2C_CMD_ADDR, esp_err_to_name(ret));
        s_cmd_dev = NULL;
        if (s_data_dev != NULL) {
            i2c_master_bus_rm_device(s_data_dev);
            s_data_dev = NULL;
        }
        return ret;
    }

    if (s_data_dev == NULL) {
        ret = i2c_master_bus_add_device(bus, &data_cfg, &s_data_dev);
        if (ret != ESP_OK) {
            ESP_LOGW(TAG, "LC76G add data device at 0x%02X failed: %s",
                     BOARD_GPS_I2C_DATA_ADDR, esp_err_to_name(ret));
            s_data_dev = NULL;
            i2c_master_bus_rm_device(s_cmd_dev);
            s_cmd_dev = NULL;
            return ret;
        }
    }

    memset(&s_fix, 0, sizeof(s_fix));
    s_rmc_has_pos = false;
    s_nmea_len = 0U;
    s_nmea_overflow = false;
    s_present = true;

    s_gps_task = xTaskCreateStatic(
        gps_task,
        "gps_hal",
        GPS_TASK_STACK_BYTES / sizeof(StackType_t),
        NULL,
        GPS_TASK_PRIO,
        s_gps_task_stack,
        &s_gps_task_tcb);
    if (s_gps_task == NULL) {
        s_present = false;
        ESP_LOGW(TAG, "LC76G static task creation failed: %s",
                 esp_err_to_name(ESP_ERR_INVALID_STATE));
        i2c_master_bus_rm_device(s_cmd_dev);
        i2c_master_bus_rm_device(s_data_dev);
        s_cmd_dev = NULL;
        s_data_dev = NULL;
        return ESP_ERR_INVALID_STATE;
    }

    ESP_LOGI(TAG, "LC76G GNSS initialized (cmd=0x%02X, data=0x%02X)",
             BOARD_GPS_I2C_CMD_ADDR, BOARD_GPS_I2C_DATA_ADDR);
    return ESP_OK;
}

bool gps_hal_is_present(void)
{
    bool present = false;
    taskENTER_CRITICAL(&s_mux);
    present = s_present;
    taskEXIT_CRITICAL(&s_mux);
    return present;
}

bool gps_hal_get_fix(gps_hal_fix_t *out_fix)
{
    if (out_fix == NULL) {
        return false;
    }
    bool present = false;
    taskENTER_CRITICAL(&s_mux);
    present = s_present;
    *out_fix = s_fix;
    taskEXIT_CRITICAL(&s_mux);

    if ((esp_timer_get_time() - out_fix->last_fix_us) > GPS_FIX_STALE_US) {
        out_fix->has_fix = false;
        out_fix->is_strong_fix = false;
    }
    return present && out_fix->has_fix;
}

void gps_hal_set_sleep_mode(bool sleeping)
{
    taskENTER_CRITICAL(&s_mux);
    s_sleeping = sleeping;
    taskEXIT_CRITICAL(&s_mux);
}

#endif // BOARD_HAS_GPS && (BOARD_GPS_TYPE == BOARD_GPS_TYPE_LC76G_I2C)
