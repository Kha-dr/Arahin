#include "imu_hal.h"
#include "board_config.h"

#if !BOARD_HAS_IMU || (BOARD_IMU_TYPE != BOARD_IMU_TYPE_QMI8658)

esp_err_t imu_hal_init(void *shared_i2c_bus)
{
    (void)shared_i2c_bus;
    return ESP_ERR_NOT_SUPPORTED;
}

bool imu_hal_is_ready(void)
{
    return false;
}

void imu_hal_set_sleep_mode(bool sleeping)
{
    (void)sleeping;
}

void imu_hal_feed_gps(uint16_t heading_deg, uint16_t speed_kmh_x10)
{
    (void)heading_deg;
    (void)speed_kmh_x10;
}

bool imu_hal_get_fused_heading(uint16_t *out_heading_deg)
{
    (void)out_heading_deg;
    return false;
}

bool imu_hal_take_motion_wake(void)
{
    return false;
}

bool imu_hal_is_moving(void)
{
    return false;
}

#else // BOARD_HAS_IMU && (BOARD_IMU_TYPE == BOARD_IMU_TYPE_QMI8658)

#include <math.h>
#include <stddef.h>
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "imu_hal";

#define QMI8658_REG_WHO_AM_I    0x00U
#define QMI8658_REG_REVISION    0x01U
#define QMI8658_REG_CTRL1       0x02U
#define QMI8658_REG_CTRL2       0x03U
#define QMI8658_REG_CTRL3       0x04U
#define QMI8658_REG_CTRL5       0x06U
#define QMI8658_REG_CTRL7       0x08U
#define QMI8658_REG_AX_L        0x35U

#define QMI8658_WHO_AM_I_VAL    0x05U
#define QMI8658_ALT_I2C_ADDR    0x6AU
#define IMU_I2C_FREQ_HZ         400000U
#define IMU_I2C_TIMEOUT_MS      50

#define IMU_ACCEL_LSB_PER_G     4096.0f
#define IMU_GYRO_LSB_PER_DPS    64.0f

#define IMU_TASK_STACK_BYTES    3072U
#define IMU_TASK_PRIO           2
#define IMU_POLL_AWAKE_MS       20U
#define IMU_POLL_SLEEP_MS       150U
#define IMU_MOTION_HOLD_US      1500000LL

static portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;

static i2c_master_dev_handle_t s_imu_dev = NULL;
static bool s_ready = false;

static float s_fused_heading = 0.0f;
static bool s_heading_anchored = false;
static float s_last_yaw_dps = 0.0f;
static bool s_motion_wake = false;
static int64_t s_last_motion_us = 0;
static bool s_sleeping = false;

static StackType_t s_imu_task_stack[IMU_TASK_STACK_BYTES / sizeof(StackType_t)];
static StaticTask_t s_imu_task_tcb;
static TaskHandle_t s_imu_task = NULL;

static float wrap360(float deg)
{
    float r = fmodf(deg, 360.0f);
    if (r < 0.0f) {
        r += 360.0f;
    }
    if (r >= 360.0f) {
        r -= 360.0f;
    }
    return r;
}

static float shortest_diff(float target_deg, float current_deg)
{
    float diff = wrap360(target_deg - current_deg);
    if (diff > 180.0f) {
        diff -= 360.0f;
    }
    return diff;
}

static esp_err_t qmi_write_reg(uint8_t reg, uint8_t val)
{
    uint8_t buf[2] = { reg, val };
    esp_err_t ret = i2c_master_transmit(s_imu_dev, buf, sizeof(buf), IMU_I2C_TIMEOUT_MS);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "QMI8658 write reg 0x%02X=0x%02X failed: %s",
                 reg, val, esp_err_to_name(ret));
    }
    return ret;
}

static esp_err_t qmi_read_regs(uint8_t start_reg, uint8_t *out_buf, size_t len)
{
    esp_err_t ret = i2c_master_transmit_receive(
        s_imu_dev, &start_reg, 1, out_buf, len, IMU_I2C_TIMEOUT_MS);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "QMI8658 read reg 0x%02X (%u bytes) failed: %s",
                 start_reg, (unsigned)len, esp_err_to_name(ret));
    }
    return ret;
}

static void imu_task(void *arg)
{
    (void)arg;

    float gyro_bias[3] = { 0.0f, 0.0f, 0.0f };
    float grav[3] = { 0.0f, 0.0f, 1.0f };
    float prev_accel[3] = { 0.0f, 0.0f, 0.0f };
    bool grav_init = false;
    bool has_prev_accel = false;
    float stationary_s = 0.0f;
    uint8_t motion_hits = 0U;
    int64_t prev_us = 0;
    uint32_t read_err_cnt = 0U;

    for (;;) {
        bool sleeping = false;
        taskENTER_CRITICAL(&s_mux);
        sleeping = s_sleeping;
        taskEXIT_CRITICAL(&s_mux);

        vTaskDelay(pdMS_TO_TICKS(sleeping ? IMU_POLL_SLEEP_MS : IMU_POLL_AWAKE_MS));

        uint8_t raw[12];
        uint8_t reg = QMI8658_REG_AX_L;
        esp_err_t ret = i2c_master_transmit_receive(
            s_imu_dev, &reg, 1, raw, sizeof(raw), IMU_I2C_TIMEOUT_MS);
        if (ret != ESP_OK) {
            read_err_cnt++;
            if (read_err_cnt == 1U || (read_err_cnt % 50U) == 0U) {
                ESP_LOGW(TAG, "QMI8658 burst read failed (%lu): %s",
                         (unsigned long)read_err_cnt, esp_err_to_name(ret));
            }
            continue;
        }
        read_err_cnt = 0U;

        int16_t raw_ax = (int16_t)((uint16_t)raw[0] | ((uint16_t)raw[1] << 8));
        int16_t raw_ay = (int16_t)((uint16_t)raw[2] | ((uint16_t)raw[3] << 8));
        int16_t raw_az = (int16_t)((uint16_t)raw[4] | ((uint16_t)raw[5] << 8));
        int16_t raw_gx = (int16_t)((uint16_t)raw[6] | ((uint16_t)raw[7] << 8));
        int16_t raw_gy = (int16_t)((uint16_t)raw[8] | ((uint16_t)raw[9] << 8));
        int16_t raw_gz = (int16_t)((uint16_t)raw[10] | ((uint16_t)raw[11] << 8));

        float ax = (float)raw_ax / IMU_ACCEL_LSB_PER_G;
        float ay = (float)raw_ay / IMU_ACCEL_LSB_PER_G;
        float az = (float)raw_az / IMU_ACCEL_LSB_PER_G;
        float gx_raw = (float)raw_gx / IMU_GYRO_LSB_PER_DPS;
        float gy_raw = (float)raw_gy / IMU_GYRO_LSB_PER_DPS;
        float gz_raw = (float)raw_gz / IMU_GYRO_LSB_PER_DPS;

        int64_t now_us = esp_timer_get_time();
        float dt = (prev_us > 0) ? ((float)(now_us - prev_us) * 1e-6f) : 0.02f;
        prev_us = now_us;
        if (dt < 0.005f) {
            dt = 0.005f;
        } else if (dt > 0.25f) {
            dt = 0.25f;
        }

        float accel_mag = sqrtf(ax * ax + ay * ay + az * az);

        float gx = gx_raw - gyro_bias[0];
        float gy = gy_raw - gyro_bias[1];
        float gz = gz_raw - gyro_bias[2];

        float max_g = fabsf(gx);
        if (fabsf(gy) > max_g) {
            max_g = fabsf(gy);
        }
        if (fabsf(gz) > max_g) {
            max_g = fabsf(gz);
        }

        if (fabsf(accel_mag - 1.0f) < 0.08f && max_g < 4.0f) {
            stationary_s += dt;
            if (stationary_s >= 0.4f) {
                float alpha_b = dt / 1.5f;
                if (alpha_b > 0.1f) {
                    alpha_b = 0.1f;
                }
                gyro_bias[0] += alpha_b * (gx_raw - gyro_bias[0]);
                gyro_bias[1] += alpha_b * (gy_raw - gyro_bias[1]);
                gyro_bias[2] += alpha_b * (gz_raw - gyro_bias[2]);
            }
        } else {
            stationary_s = 0.0f;
        }

        if (!grav_init) {
            if (accel_mag > 0.1f) {
                grav[0] = ax;
                grav[1] = ay;
                grav[2] = az;
                grav_init = true;
            }
        } else if (fabsf(accel_mag - 1.0f) < 0.25f) {
            float alpha_g = dt / 0.4f;
            if (alpha_g > 0.2f) {
                alpha_g = 0.2f;
            }
            grav[0] += alpha_g * (ax - grav[0]);
            grav[1] += alpha_g * (ay - grav[1]);
            grav[2] += alpha_g * (az - grav[2]);
        }

        float g_norm = sqrtf(grav[0] * grav[0] + grav[1] * grav[1] + grav[2] * grav[2]);
        float g_hat[3] = { 0.0f, 0.0f, 1.0f };
        if (g_norm > 0.1f) {
            g_hat[0] = grav[0] / g_norm;
            g_hat[1] = grav[1] / g_norm;
            g_hat[2] = grav[2] / g_norm;
        }

        float yaw_dps = (float)BOARD_IMU_YAW_SIGN *
                        (gx * g_hat[0] + gy * g_hat[1] + gz * g_hat[2]);

        float accel_delta_g = 0.0f;
        if (has_prev_accel) {
            float dax = ax - prev_accel[0];
            float day = ay - prev_accel[1];
            float daz = az - prev_accel[2];
            accel_delta_g = sqrtf(dax * dax + day * day + daz * daz);
        } else {
            has_prev_accel = true;
        }
        prev_accel[0] = ax;
        prev_accel[1] = ay;
        prev_accel[2] = az;

        float gyro_mag_dps = sqrtf(gx * gx + gy * gy + gz * gz);
        bool motion_triggered = false;
        if (accel_delta_g > 0.16f || gyro_mag_dps > 14.0f) {
            if (motion_hits < 255U) {
                motion_hits++;
            }
            if (motion_hits >= 2U) {
                motion_triggered = true;
            }
        } else {
            motion_hits = 0U;
        }

        taskENTER_CRITICAL(&s_mux);
        s_last_yaw_dps = yaw_dps;
        if (s_heading_anchored && fabsf(yaw_dps) >= 1.5f) {
            s_fused_heading = wrap360(s_fused_heading + yaw_dps * dt);
        }
        if (motion_triggered) {
            s_motion_wake = true;
            s_last_motion_us = now_us;
        }
        taskEXIT_CRITICAL(&s_mux);
    }
}

esp_err_t imu_hal_init(void *shared_i2c_bus)
{
    if (s_ready) {
        return ESP_OK;
    }
    if (shared_i2c_bus == NULL) {
        ESP_LOGW(TAG, "QMI8658 init failed: shared I2C bus is NULL (%s)",
                 esp_err_to_name(ESP_ERR_INVALID_ARG));
        return ESP_ERR_INVALID_ARG;
    }

    i2c_master_bus_handle_t bus = (i2c_master_bus_handle_t)shared_i2c_bus;
    uint8_t addr = (uint8_t)BOARD_IMU_I2C_ADDR;

    esp_err_t ret = i2c_master_probe(bus, addr, IMU_I2C_TIMEOUT_MS);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "QMI8658 probe failed at 0x%02X: %s", addr, esp_err_to_name(ret));
        if (addr != QMI8658_ALT_I2C_ADDR) {
            esp_err_t alt_ret = i2c_master_probe(bus, QMI8658_ALT_I2C_ADDR, IMU_I2C_TIMEOUT_MS);
            if (alt_ret != ESP_OK) {
                ESP_LOGW(TAG, "QMI8658 probe failed at alternate 0x%02X: %s",
                         QMI8658_ALT_I2C_ADDR, esp_err_to_name(alt_ret));
                return alt_ret;
            }
            addr = QMI8658_ALT_I2C_ADDR;
            ESP_LOGI(TAG, "QMI8658 detected at alternate address 0x%02X", addr);
        } else {
            return ret;
        }
    }

    const i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = addr,
        .scl_speed_hz = IMU_I2C_FREQ_HZ,
    };
    ret = i2c_master_bus_add_device(bus, &dev_cfg, &s_imu_dev);
    if (ret != ESP_OK) {
        ESP_LOGW(TAG, "QMI8658 add device at 0x%02X failed: %s", addr, esp_err_to_name(ret));
        s_imu_dev = NULL;
        return ret;
    }

    uint8_t who_am_i = 0U;
    ret = qmi_read_regs(QMI8658_REG_WHO_AM_I, &who_am_i, 1);
    if (ret != ESP_OK) {
        i2c_master_bus_rm_device(s_imu_dev);
        s_imu_dev = NULL;
        return ret;
    }
    if (who_am_i != QMI8658_WHO_AM_I_VAL) {
        ESP_LOGW(TAG, "QMI8658 unexpected WHO_AM_I=0x%02X at 0x%02X (expected 0x%02X): %s",
                 who_am_i, addr, QMI8658_WHO_AM_I_VAL, esp_err_to_name(ESP_ERR_NOT_FOUND));
        i2c_master_bus_rm_device(s_imu_dev);
        s_imu_dev = NULL;
        return ESP_ERR_NOT_FOUND;
    }

    uint8_t rev_id = 0U;
    ret = qmi_read_regs(QMI8658_REG_REVISION, &rev_id, 1);
    if (ret != ESP_OK) {
        i2c_master_bus_rm_device(s_imu_dev);
        s_imu_dev = NULL;
        return ret;
    }

    ESP_LOGI(TAG, "QMI8658 detected at 0x%02X (WHO_AM_I=0x%02X, REV=0x%02X)",
             addr, who_am_i, rev_id);

    static const struct {
        uint8_t reg;
        uint8_t val;
    } s_init_seq[] = {
        { QMI8658_REG_CTRL1, 0x60U }, // Address auto-increment, little-endian
        { QMI8658_REG_CTRL2, 0x25U }, // Accel +/-8g, 125 Hz (4096.0 LSB/g)
        { QMI8658_REG_CTRL3, 0x55U }, // Gyro +/-512 dps, 125 Hz (64.0 LSB/dps)
        { QMI8658_REG_CTRL5, 0x11U }, // Accel & Gyro LPF enabled
        { QMI8658_REG_CTRL7, 0x03U }, // Enable Accel + Gyro
    };

    for (size_t i = 0; i < sizeof(s_init_seq) / sizeof(s_init_seq[0]); i++) {
        ret = qmi_write_reg(s_init_seq[i].reg, s_init_seq[i].val);
        if (ret != ESP_OK) {
            i2c_master_bus_rm_device(s_imu_dev);
            s_imu_dev = NULL;
            return ret;
        }
    }

    s_ready = true;
    s_imu_task = xTaskCreateStatic(
        imu_task,
        "imu_hal",
        IMU_TASK_STACK_BYTES / sizeof(StackType_t),
        NULL,
        IMU_TASK_PRIO,
        s_imu_task_stack,
        &s_imu_task_tcb);
    if (s_imu_task == NULL) {
        s_ready = false;
        ESP_LOGW(TAG, "QMI8658 static task creation failed: %s",
                 esp_err_to_name(ESP_ERR_INVALID_STATE));
        i2c_master_bus_rm_device(s_imu_dev);
        s_imu_dev = NULL;
        return ESP_ERR_INVALID_STATE;
    }

    return ESP_OK;
}

bool imu_hal_is_ready(void)
{
    return s_ready;
}

void imu_hal_set_sleep_mode(bool sleeping)
{
    taskENTER_CRITICAL(&s_mux);
    s_sleeping = sleeping;
    taskEXIT_CRITICAL(&s_mux);
}

void imu_hal_feed_gps(uint16_t heading_deg, uint16_t speed_kmh_x10)
{
    heading_deg %= 360U;

    taskENTER_CRITICAL(&s_mux);
    if (!s_heading_anchored) {
        s_fused_heading = (float)heading_deg;
        s_heading_anchored = true;
    } else if (speed_kmh_x10 >= 50U) {
        float err = shortest_diff((float)heading_deg, s_fused_heading);
        float alpha = (fabsf(s_last_yaw_dps) < 3.0f) ? 0.85f : 0.22f;
        s_fused_heading = wrap360(s_fused_heading + alpha * err);
    }
    taskEXIT_CRITICAL(&s_mux);
}

bool imu_hal_get_fused_heading(uint16_t *out_heading_deg)
{
    if (!s_ready || out_heading_deg == NULL) {
        return false;
    }

    taskENTER_CRITICAL(&s_mux);
    bool anchored = s_heading_anchored;
    float heading = s_fused_heading;
    taskEXIT_CRITICAL(&s_mux);

    if (!anchored) {
        return false;
    }

    *out_heading_deg = ((uint16_t)lroundf(heading)) % 360U;
    return true;
}

bool imu_hal_take_motion_wake(void)
{
    if (!s_ready) {
        return false;
    }

    taskENTER_CRITICAL(&s_mux);
    bool wake = s_motion_wake;
    s_motion_wake = false;
    taskEXIT_CRITICAL(&s_mux);
    return wake;
}

bool imu_hal_is_moving(void)
{
    if (!s_ready) {
        return false;
    }

    taskENTER_CRITICAL(&s_mux);
    int64_t last_motion_us = s_last_motion_us;
    taskEXIT_CRITICAL(&s_mux);

    if (last_motion_us <= 0) {
        return false;
    }
    return (esp_timer_get_time() - last_motion_us) < IMU_MOTION_HOLD_US;
}

#endif // BOARD_HAS_IMU && (BOARD_IMU_TYPE == BOARD_IMU_TYPE_QMI8658)
