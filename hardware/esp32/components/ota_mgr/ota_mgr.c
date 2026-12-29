#include "ota_mgr.h"

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "ble_arahin.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "hud_ui.h"
#include "mbedtls/sha256.h"

static const char *TAG = "ota_mgr";

/* -------------------------------------------------------------------------- */
/* BLE OTA Protocol Constants                                                 */
/* -------------------------------------------------------------------------- */

#define OTA_CMD_BEGIN           0x01U
#define OTA_CMD_DATA            0x02U
#define OTA_CMD_END             0x03U
#define OTA_CMD_ABORT           0x04U

#define OTA_RSP_BEGIN_ACK       0x81U
#define OTA_RSP_PROGRESS_ACK    0x82U
#define OTA_RSP_END_ACK         0x83U
#define OTA_RSP_ABORT_ACK       0x84U

#define OTA_STATUS_OK           0x00U
#define OTA_STATUS_ERR_STATE    0x01U
#define OTA_STATUS_ERR_SIZE     0x02U
#define OTA_STATUS_ERR_SEQ      0x03U
#define OTA_STATUS_ERR_FLASH    0x04U
#define OTA_STATUS_ERR_SHA256   0x05U
#define OTA_STATUS_ERR_FINALIZE 0x06U

#define OTA_BEGIN_PACKET_LEN    39U
#define OTA_MAX_CHUNK_BYTES     480U
#define OTA_ACK_INTERVAL_CHUNKS 16U

#define OTA_QUEUE_DEPTH         20U
#define OTA_WORKER_STACK_BYTES  4096U
#define OTA_WORKER_PRIO         4U
#define OTA_WORKER_CORE         0

typedef struct {
    uint8_t is_disconnect;
    uint16_t len;
    uint8_t data[ARAHIN_BLE_MAX_PACKET_LEN];
} ota_msg_t;

/* -------------------------------------------------------------------------- */
/* Static Runtime State (Zero Heap Allocation)                                */
/* -------------------------------------------------------------------------- */

static StaticQueue_t s_queue_struct;
static uint8_t s_queue_storage[OTA_QUEUE_DEPTH * sizeof(ota_msg_t)];
static QueueHandle_t s_ota_queue = NULL;

/* Static scratchpad used strictly on the NimBLE host task callback */
static ota_msg_t s_rx_msg;
static const ota_msg_t s_disc_msg = { .is_disconnect = 1U, .len = 0U };

static bool s_initialized = false;
static volatile bool s_active = false;

/* Worker-task-only OTA session state */
static esp_ota_handle_t s_ota_handle = 0;
static const esp_partition_t *s_update_part = NULL;
static mbedtls_sha256_context s_sha_ctx;
static bool s_sha_initialized = false;
static uint32_t s_total_size = 0U;
static uint32_t s_received_bytes = 0U;
static uint16_t s_expected_seq = 0U;
static uint16_t s_chunks_since_ack = 0U;
static uint8_t s_expected_sha256[32];
static hud_screen_t s_prev_screen = HUD_SCREEN_NAV;

/* -------------------------------------------------------------------------- */
/* Protocol Helpers                                                           */
/* -------------------------------------------------------------------------- */

static inline uint16_t read_u16_be(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static inline uint32_t read_u32_be(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void send_begin_ack(uint8_t status, uint16_t max_chunk)
{
    uint8_t rsp[4] = {
        OTA_RSP_BEGIN_ACK,
        status,
        (uint8_t)((max_chunk >> 8) & 0xFFU),
        (uint8_t)(max_chunk & 0xFFU),
    };
    (void)ble_arahin_send_ota_notify(rsp, sizeof(rsp));
}

static void send_progress_ack(uint8_t status, uint32_t received_bytes)
{
    uint8_t rsp[6] = {
        OTA_RSP_PROGRESS_ACK,
        status,
        (uint8_t)((received_bytes >> 24) & 0xFFU),
        (uint8_t)((received_bytes >> 16) & 0xFFU),
        (uint8_t)((received_bytes >> 8) & 0xFFU),
        (uint8_t)(received_bytes & 0xFFU),
    };
    (void)ble_arahin_send_ota_notify(rsp, sizeof(rsp));
}

static void send_end_ack(uint8_t status)
{
    uint8_t rsp[2] = { OTA_RSP_END_ACK, status };
    (void)ble_arahin_send_ota_notify(rsp, sizeof(rsp));
}

static void send_abort_ack(uint8_t status)
{
    uint8_t rsp[2] = { OTA_RSP_ABORT_ACK, status };
    (void)ble_arahin_send_ota_notify(rsp, sizeof(rsp));
}

static void abort_session_locked(bool call_ota_abort, hud_screen_t restore_screen)
{
    if (call_ota_abort && s_ota_handle != 0) {
        (void)esp_ota_abort(s_ota_handle);
    }
    s_ota_handle = 0;
    s_update_part = NULL;

    if (s_sha_initialized) {
        mbedtls_sha256_free(&s_sha_ctx);
        s_sha_initialized = false;
    }

    s_total_size = 0U;
    s_received_bytes = 0U;
    s_expected_seq = 0U;
    s_chunks_since_ack = 0U;
    s_active = false;

    hud_ui_set_screen(restore_screen);
}

/* -------------------------------------------------------------------------- */
/* Command Handlers (Worker Task Context)                                     */
/* -------------------------------------------------------------------------- */

static void handle_begin(const uint8_t *data, uint16_t len)
{
    if (len != OTA_BEGIN_PACKET_LEN) {
        ESP_LOGW(TAG, "BEGIN invalid len=%u", (unsigned)len);
        send_begin_ack(OTA_STATUS_ERR_SIZE, 0U);
        return;
    }

    if (s_active) {
        ESP_LOGW(TAG, "BEGIN rejected: OTA already active");
        send_begin_ack(OTA_STATUS_ERR_STATE, 0U);
        return;
    }

    uint32_t total_size = read_u32_be(&data[1]);
    uint16_t chunk_size = read_u16_be(&data[5]);
    if (total_size == 0U || chunk_size == 0U || chunk_size > OTA_MAX_CHUNK_BYTES) {
        ESP_LOGW(TAG, "BEGIN invalid params total=%lu chunk=%u",
                 (unsigned long)total_size, (unsigned)chunk_size);
        send_begin_ack(OTA_STATUS_ERR_SIZE, 0U);
        return;
    }

    const esp_partition_t *part = esp_ota_get_next_update_partition(NULL);
    if (part == NULL || total_size > part->size) {
        ESP_LOGE(TAG, "BEGIN no suitable partition (total=%lu, part_size=%lu)",
                 (unsigned long)total_size,
                 part ? (unsigned long)part->size : 0UL);
        send_begin_ack(OTA_STATUS_ERR_SIZE, 0U);
        return;
    }

    esp_ota_handle_t handle = 0;
    esp_err_t err = esp_ota_begin(part, total_size, &handle);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_begin failed: %s", esp_err_to_name(err));
        send_begin_ack(OTA_STATUS_ERR_FLASH, 0U);
        return;
    }

    mbedtls_sha256_init(&s_sha_ctx);
    if (mbedtls_sha256_starts(&s_sha_ctx, 0) != 0) {
        mbedtls_sha256_free(&s_sha_ctx);
        (void)esp_ota_abort(handle);
        send_begin_ack(OTA_STATUS_ERR_FLASH, 0U);
        return;
    }

    s_ota_handle = handle;
    s_update_part = part;
    s_sha_initialized = true;
    s_total_size = total_size;
    s_received_bytes = 0U;
    s_expected_seq = 0U;
    s_chunks_since_ack = 0U;
    memcpy(s_expected_sha256, &data[7], sizeof(s_expected_sha256));

    s_prev_screen = hud_ui_get_screen();
    if (s_prev_screen == HUD_SCREEN_OTA) {
        s_prev_screen = HUD_SCREEN_NAV;
    }

    s_active = true;
    hud_ui_set_screen(HUD_SCREEN_OTA);
    hud_ui_update_ota_progress(0U, 0U, (total_size + 1023U) / 1024U, "Receiving firmware...");

    uint16_t mtu = ble_arahin_get_mtu();
    uint16_t max_chunk = (mtu > 6U) ? (uint16_t)(mtu - 6U) : 20U;
    if (max_chunk > OTA_MAX_CHUNK_BYTES) {
        max_chunk = OTA_MAX_CHUNK_BYTES;
    }

    ESP_LOGI(TAG, "OTA BEGIN ok: total=%lu bytes, part=%s, mtu=%u, max_chunk=%u",
             (unsigned long)total_size, part->label, (unsigned)mtu, (unsigned)max_chunk);
    send_begin_ack(OTA_STATUS_OK, max_chunk);
}

static void handle_data(const uint8_t *data, uint16_t len)
{
    if (!s_active) {
        send_progress_ack(OTA_STATUS_ERR_STATE, 0U);
        return;
    }

    if (len < 4U) {
        send_progress_ack(OTA_STATUS_ERR_SIZE, s_received_bytes);
        return;
    }

    uint16_t seq = read_u16_be(&data[1]);
    if (seq != s_expected_seq) {
        ESP_LOGW(TAG, "DATA seq mismatch: got=%u expected=%u",
                 (unsigned)seq, (unsigned)s_expected_seq);
        send_progress_ack(OTA_STATUS_ERR_SEQ, s_received_bytes);
        return;
    }

    const uint8_t *payload = &data[3];
    size_t payload_len = (size_t)(len - 3U);

    if ((s_received_bytes + (uint32_t)payload_len) > s_total_size) {
        ESP_LOGW(TAG, "DATA overflow: rx=%lu + %u > total=%lu",
                 (unsigned long)s_received_bytes, (unsigned)payload_len,
                 (unsigned long)s_total_size);
        send_progress_ack(OTA_STATUS_ERR_SIZE, s_received_bytes);
        return;
    }

    esp_err_t err = esp_ota_write(s_ota_handle, payload, payload_len);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_write failed at %lu: %s",
                 (unsigned long)s_received_bytes, esp_err_to_name(err));
        uint32_t rx_before_abort = s_received_bytes;
        abort_session_locked(true, s_prev_screen);
        send_progress_ack(OTA_STATUS_ERR_FLASH, rx_before_abort);
        return;
    }

    if (mbedtls_sha256_update(&s_sha_ctx, payload, payload_len) != 0) {
        uint32_t rx_before_abort = s_received_bytes;
        abort_session_locked(true, s_prev_screen);
        send_progress_ack(OTA_STATUS_ERR_FLASH, rx_before_abort);
        return;
    }

    s_received_bytes += (uint32_t)payload_len;
    s_expected_seq++;
    s_chunks_since_ack++;

    if (s_chunks_since_ack >= OTA_ACK_INTERVAL_CHUNKS || s_received_bytes == s_total_size) {
        s_chunks_since_ack = 0U;
        send_progress_ack(OTA_STATUS_OK, s_received_bytes);

        uint8_t pct = (uint8_t)(((uint64_t)s_received_bytes * 100ULL) / s_total_size);
        hud_ui_update_ota_progress(pct,
                                   s_received_bytes / 1024U,
                                   (s_total_size + 1023U) / 1024U,
                                   "Flashing...");
    }
}

static void handle_end(void)
{
    if (!s_active) {
        send_end_ack(OTA_STATUS_ERR_STATE);
        return;
    }

    if (s_received_bytes != s_total_size) {
        ESP_LOGW(TAG, "END size mismatch: rx=%lu expected=%lu",
                 (unsigned long)s_received_bytes, (unsigned long)s_total_size);
        abort_session_locked(true, s_prev_screen);
        send_end_ack(OTA_STATUS_ERR_SIZE);
        return;
    }

    uint8_t computed_sha[32];
    if (mbedtls_sha256_finish(&s_sha_ctx, computed_sha) != 0 ||
        memcmp(computed_sha, s_expected_sha256, sizeof(computed_sha)) != 0) {
        ESP_LOGE(TAG, "END SHA-256 verification failed");
        abort_session_locked(true, s_prev_screen);
        send_end_ack(OTA_STATUS_ERR_SHA256);
        return;
    }

    uint32_t total_kb = (s_total_size + 1023U) / 1024U;
    hud_ui_update_ota_progress(100U, total_kb, total_kb, "Verifying...");

    esp_err_t err = esp_ota_end(s_ota_handle);
    s_ota_handle = 0;
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_end failed: %s", esp_err_to_name(err));
        abort_session_locked(false, s_prev_screen);
        send_end_ack(OTA_STATUS_ERR_FINALIZE);
        return;
    }

    err = esp_ota_set_boot_partition(s_update_part);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "esp_ota_set_boot_partition failed: %s", esp_err_to_name(err));
        abort_session_locked(false, s_prev_screen);
        send_end_ack(OTA_STATUS_ERR_FINALIZE);
        return;
    }

    if (s_sha_initialized) {
        mbedtls_sha256_free(&s_sha_ctx);
        s_sha_initialized = false;
    }

    ESP_LOGI(TAG, "OTA verified & boot partition set (%s), rebooting in 500ms",
             s_update_part->label);
    send_end_ack(OTA_STATUS_OK);
    hud_ui_update_ota_progress(100U, total_kb, total_kb, "Rebooting...");

    vTaskDelay(pdMS_TO_TICKS(500));
    esp_restart();
}

static void handle_abort(void)
{
    if (s_active) {
        ESP_LOGW(TAG, "OTA aborted by client at %lu/%lu bytes",
                 (unsigned long)s_received_bytes, (unsigned long)s_total_size);
        abort_session_locked(true, s_prev_screen);
    }
    send_abort_ack(OTA_STATUS_OK);
}

static void ota_worker_task(void *arg)
{
    (void)arg;
    static ota_msg_t msg;

    for (;;) {
        if (xQueueReceive(s_ota_queue, &msg, portMAX_DELAY) != pdTRUE) {
            continue;
        }

        if (msg.is_disconnect != 0U) {
            if (s_active) {
                ESP_LOGW(TAG, "BLE disconnected during OTA (%lu/%lu bytes), aborting",
                         (unsigned long)s_received_bytes, (unsigned long)s_total_size);
                abort_session_locked(true, HUD_SCREEN_STANDBY);
            }
            continue;
        }

        if (msg.len == 0U) {
            continue;
        }

        switch (msg.data[0]) {
        case OTA_CMD_BEGIN:
            handle_begin(msg.data, msg.len);
            break;
        case OTA_CMD_DATA:
            handle_data(msg.data, msg.len);
            break;
        case OTA_CMD_END:
            handle_end();
            break;
        case OTA_CMD_ABORT:
            handle_abort();
            break;
        default:
            ESP_LOGW(TAG, "Unknown OTA opcode=0x%02X len=%u",
                     (unsigned)msg.data[0], (unsigned)msg.len);
            break;
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Non-Blocking BLE RX Callback (NimBLE Host Task Context)                    */
/* -------------------------------------------------------------------------- */

static void ota_mgr_handle_ble_rx(const uint8_t *data, size_t len)
{
    if (s_ota_queue == NULL || data == NULL || len == 0U || len > sizeof(s_rx_msg.data)) {
        return;
    }

    s_rx_msg.is_disconnect = 0U;
    s_rx_msg.len = (uint16_t)len;
    memcpy(s_rx_msg.data, data, len);

    if (xQueueSend(s_ota_queue, &s_rx_msg, 0) != pdTRUE) {
        ESP_LOGW(TAG, "OTA queue full, dropping packet (op=0x%02X len=%u)",
                 (unsigned)data[0], (unsigned)len);
    }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

esp_err_t ota_mgr_init(void)
{
    if (s_initialized) {
        return ESP_OK;
    }

    s_ota_queue = xQueueCreateStatic(
        OTA_QUEUE_DEPTH,
        sizeof(ota_msg_t),
        s_queue_storage,
        &s_queue_struct
    );
    if (s_ota_queue == NULL) {
        return ESP_ERR_NO_MEM;
    }

    BaseType_t ok = xTaskCreatePinnedToCore(
        ota_worker_task,
        "ota_mgr",
        OTA_WORKER_STACK_BYTES,
        NULL,
        OTA_WORKER_PRIO,
        NULL,
        OTA_WORKER_CORE
    );
    if (ok != pdPASS) {
        ESP_LOGE(TAG, "Failed to create ota_mgr worker task");
        return ESP_ERR_NO_MEM;
    }

    ble_arahin_set_ota_rx_cb(ota_mgr_handle_ble_rx);
    s_initialized = true;
    ESP_LOGI(TAG, "OTA manager initialized (queue=%u, stack=%u)",
             (unsigned)OTA_QUEUE_DEPTH, (unsigned)OTA_WORKER_STACK_BYTES);
    return ESP_OK;
}

bool ota_mgr_is_active(void)
{
    return s_active;
}

void ota_mgr_on_ble_disconnected(void)
{
    if (s_ota_queue == NULL || !s_active) {
        return;
    }

    if (xQueueSend(s_ota_queue, &s_disc_msg, pdMS_TO_TICKS(50)) != pdTRUE) {
        ESP_LOGW(TAG, "Failed to enqueue OTA disconnect abort");
    }
}
