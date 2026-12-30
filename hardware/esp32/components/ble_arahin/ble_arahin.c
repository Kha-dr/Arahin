#include "ble_arahin.h"
#include "gps_hal.h"
#include "map_store.h"
#include "route_store.h"
#include "trip_store.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#ifdef CONFIG_SPIRAM
#include "esp_heap_caps.h"
#endif
#include "esp_log.h"
#include "host/ble_att.h"
#include "host/ble_hs.h"
#include "host/util/util.h"
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "services/gap/ble_svc_gap.h"
#include "services/gatt/ble_svc_gatt.h"

static const char *TAG = "ble_arahin";

/* -------------------------------------------------------------------------- */
/* NimBLE 128-bit UUIDs (Little-Endian Byte Order)                            */
/* Base Big-Endian: 19b1000X-e8f2-537e-4f6c-d104768a1214                      */
/* -------------------------------------------------------------------------- */

static const ble_uuid128_t s_svc_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x00, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_combined_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x01, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_control_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x05, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_ota_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x06, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_map_sync_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x07, 0x00, 0xb1, 0x19);

typedef enum {
    ARAHIN_CHR_COMBINED = 1,
    ARAHIN_CHR_CONTROL,
    ARAHIN_CHR_OTA,
    ARAHIN_CHR_MAP_SYNC,
} arahin_chr_id_t;

/* -------------------------------------------------------------------------- */
/* Static Runtime State (Zero Heap Allocation in Callbacks)                   */
/* -------------------------------------------------------------------------- */

static QueueHandle_t s_event_queue = NULL;
static bool s_initialized = false;
static uint8_t s_own_addr_type = 0;
static uint16_t s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
static uint16_t s_control_val_handle = 0;
static bool s_notify_enabled = false;
static uint16_t s_ota_val_handle = 0;
static bool s_ota_notify_enabled = false;
static uint16_t s_map_sync_val_handle = 0;
static bool s_map_sync_notify_enabled = false;
static uint16_t s_conn_mtu = 23U;
static ble_arahin_ota_rx_cb_t s_ota_rx_cb = NULL;
static portMUX_TYPE s_state_mux = portMUX_INITIALIZER_UNLOCKED;
#ifdef CONFIG_ARAHIN_DEV_METRICS
static uint32_t s_ble_drop_count = 0U;
#endif

/* Static buffers used strictly on the single NimBLE host task */
static uint8_t s_rx_buf[ARAHIN_BLE_MAX_PACKET_LEN];
static uint8_t s_map_rx_buf[AKT_MAX_TILE_BYTES];
static int32_t s_map_rx_tx = 0;
static int32_t s_map_rx_ty = 0;
static uint16_t s_map_rx_expected_len = 0;
static bool s_map_rx_active = false;
#ifdef CONFIG_SPIRAM
static uint8_t *s_route_rx_buf = NULL;
#else
static uint8_t s_route_rx_buf[AKR_MAX_ROUTE_BYTES];
#endif
static uint16_t s_route_rx_id = 0U;
static uint16_t s_route_rx_expected_len = 0U;
static bool s_route_rx_active = false;
static arahin_nav_state_t s_rx_nav_state;
static arahin_nav_state_t s_nav_state;
static bool s_nav_evt_pending = false;
static arahin_map_pose_t s_latest_map_pose;
static bool s_has_map_pose = false;
static bool s_map_pose_pending = false;
static arahin_hud_view_t s_latest_hud_view;
static bool s_has_hud_view = false;
static bool s_hud_view_pending = false;
static arahin_telemetry_sync_t s_latest_telemetry;
static bool s_has_telemetry = false;
static bool s_telemetry_pending = false;
static arahin_ble_event_t s_tx_event;
static trip_store_summary_t s_trip_list[16];
static uint8_t s_trip_tx_buf[2U + 16U * 14U];

static void ble_arahin_advertise(void);
static int ble_arahin_gap_event(struct ble_gap_event *event, void *arg);

static uint8_t build_board_cap_flags(void)
{
    uint8_t flags = 0U;
#if (BOARD_DISP_COLOR_MODE != BOARD_COLOR_MONO_1BIT)
    flags |= ARAHIN_HW_CAP_COLOR;
#endif
#if (BOARD_DISP_BRIGHTNESS_STEPS > 0)
    flags |= ARAHIN_HW_CAP_BRIGHTNESS;
#endif
#if (BOARD_DISP_CAN_ROTATE != 0)
    flags |= ARAHIN_HW_CAP_ROTATION;
#endif
#if (BOARD_UI_ANIM_ENABLE != 0)
    flags |= ARAHIN_HW_CAP_ANIMATION;
#endif
#if (BOARD_HAS_TOUCH != 0)
    flags |= ARAHIN_HW_CAP_TOUCH;
#endif
#if (BOARD_DISP_BRIGHTNESS_STEPS >= 16)
    flags |= ARAHIN_HW_CAP_SMOOTH_FADE;
#endif
    if (map_store_is_ready()) {
        flags |= ARAHIN_HW_CAP_MAP_STORE;
    }
    return flags;
}

static void post_event_nonblocking(const arahin_ble_event_t *evt)
{
    if (s_event_queue == NULL || evt == NULL) {
        return;
    }
    if (xQueueSend(s_event_queue, evt, 0) != pdTRUE) {
#ifdef CONFIG_ARAHIN_DEV_METRICS
        taskENTER_CRITICAL(&s_state_mux);
        s_ble_drop_count++;
        taskEXIT_CRITICAL(&s_state_mux);
#endif
        ESP_LOGW(TAG, "Event queue full, dropping evt=%d", (int)evt->type);
    }
}

static esp_err_t send_control_notify(const uint8_t *payload, size_t len)
{
    if (!s_initialized || payload == NULL || len == 0U) {
        return ESP_ERR_INVALID_STATE;
    }

    uint16_t conn_handle;
    bool notify_enabled;
    uint16_t val_handle;

    taskENTER_CRITICAL(&s_state_mux);
    conn_handle = s_conn_handle;
    notify_enabled = s_notify_enabled;
    val_handle = s_control_val_handle;
    taskEXIT_CRITICAL(&s_state_mux);

    if (conn_handle == BLE_HS_CONN_HANDLE_NONE || !notify_enabled || val_handle == 0U) {
        return ESP_ERR_INVALID_STATE;
    }

    struct os_mbuf *om = ble_hs_mbuf_from_flat(payload, (uint16_t)len);
    if (om == NULL) {
        return ESP_ERR_NO_MEM;
    }

    int rc = ble_gatts_notify_custom(conn_handle, val_handle, om);
    if (rc != 0) {
        ESP_LOGW(TAG, "ble_gatts_notify_custom failed rc=%d", rc);
        return ESP_FAIL;
    }

    return ESP_OK;
}

static esp_err_t send_map_sync_notify(const uint8_t *buf, size_t len)
{
    if (!s_initialized || buf == NULL || len == 0U) {
        return ESP_ERR_INVALID_STATE;
    }

    uint16_t conn_handle;
    bool notify_enabled;
    uint16_t val_handle;

    taskENTER_CRITICAL(&s_state_mux);
    conn_handle = s_conn_handle;
    notify_enabled = s_map_sync_notify_enabled;
    val_handle = s_map_sync_val_handle;
    taskEXIT_CRITICAL(&s_state_mux);

    if (conn_handle == BLE_HS_CONN_HANDLE_NONE || !notify_enabled || val_handle == 0U) {
        return ESP_ERR_INVALID_STATE;
    }

    struct os_mbuf *om = ble_hs_mbuf_from_flat(buf, (uint16_t)len);
    if (om == NULL) {
        return ESP_ERR_NO_MEM;
    }

    int rc = ble_gatts_notify_custom(conn_handle, val_handle, om);
    if (rc != 0) {
        ESP_LOGW(TAG, "MAP_SYNC ble_gatts_notify_custom failed rc=%d", rc);
        return ESP_FAIL;
    }

    return ESP_OK;
}

static inline uint16_t read_u16_le(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0]) | ((uint16_t)p[1] << 8));
}

static inline uint32_t read_u32_le(const uint8_t *p)
{
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static inline int32_t read_i32_le(const uint8_t *p)
{
    uint32_t u = ((uint32_t)p[0]) |
                 ((uint32_t)p[1] << 8) |
                 ((uint32_t)p[2] << 16) |
                 ((uint32_t)p[3] << 24);
    return (int32_t)u;
}

static inline void write_u16_le(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static inline void write_u32_le(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static uint8_t map_err_to_status(esp_err_t err)
{
    if (err == ESP_OK) {
        return 0U;
    }
    if (err == ESP_ERR_INVALID_ARG || err == ESP_ERR_INVALID_CRC) {
        return 1U;
    }
    if (err == ESP_ERR_INVALID_SIZE) {
        return 3U;
    }
    if (err == ESP_ERR_NOT_SUPPORTED || err == ESP_ERR_INVALID_STATE) {
        return 4U;
    }
    return 2U;
}

static void send_map_tile_ack(uint8_t status, int32_t tx, int32_t ty)
{
    map_store_stats_t stats;
    map_store_get_stats(&stats);

    uint8_t ack[19];
    ack[0] = 0x82U;
    ack[1] = status;
    write_u32_le(ack + 2, (uint32_t)tx);
    write_u32_le(ack + 6, (uint32_t)ty);
    ack[10] = stats.backend;
    write_u32_le(ack + 11, stats.cached_tiles);
    write_u32_le(ack + 15, stats.free_kb);
    (void)send_map_sync_notify(ack, sizeof(ack));
}

static void send_map_stats(void)
{
    map_store_stats_t stats;
    map_store_get_stats(&stats);

    trip_store_stats_t trip_stats;
    trip_store_get_stats(&trip_stats);

    uint8_t flags = (gps_hal_is_present() ? 0x01U : 0U) |
                    (trip_stats.enabled ? 0x02U : 0U) |
                    (trip_stats.recording ? 0x04U : 0U);

    uint8_t pkt[21];
    pkt[0] = 0x83U;
    pkt[1] = stats.backend;
    write_u32_le(pkt + 2, stats.cached_tiles);
    write_u32_le(pkt + 6, stats.free_kb);
    write_u32_le(pkt + 10, stats.total_kb);
    write_u16_le(pkt + 14, trip_stats.trip_count);
    write_u32_le(pkt + 16, trip_stats.used_kb);
    pkt[20] = flags;
    (void)send_map_sync_notify(pkt, sizeof(pkt));
}

#ifdef CONFIG_SPIRAM
static uint8_t *ensure_route_rx_buf(void)
{
    if (s_route_rx_buf == NULL) {
        s_route_rx_buf = (uint8_t *)heap_caps_malloc(
            AKR_MAX_ROUTE_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (s_route_rx_buf == NULL) {
            s_route_rx_buf = (uint8_t *)malloc(AKR_MAX_ROUTE_BYTES);
        }
    }
    return s_route_rx_buf;
}
#endif

static void send_route_ack(uint8_t status, uint16_t route_id, uint16_t point_count)
{
    uint8_t ack[6];
    ack[0] = 0x84U;
    ack[1] = status;
    write_u16_le(ack + 2, route_id);
    write_u16_le(ack + 4, point_count);
    (void)send_map_sync_notify(ack, sizeof(ack));
}

static void post_route_update_event(void)
{
    s_tx_event.type = ARAHIN_BLE_EVT_ROUTE_UPDATE;
    s_tx_event.updated_mask = 0U;
    post_event_nonblocking(&s_tx_event);
}

static int handle_map_sync_write(const uint8_t *data, size_t len)
{
    if (len == 0U) {
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    }

    switch (data[0]) {
        case 0x01U: { /* QUERY_TILES */
            if (len < 2U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint8_t count = data[1];
            if (count > 40U) {
                count = 40U;
            }
            if (len < (2U + (size_t)count * 10U)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint8_t resp[2U + 6U + 9U];
            memset(resp, 0, sizeof(resp));
            resp[0] = 0x81U;
            resp[1] = count;
            for (uint8_t i = 0U; i < count; i++) {
                size_t entry_off = 2U + (size_t)i * 10U;
                int32_t tx = read_i32_le(data + entry_off);
                int32_t ty = read_i32_le(data + entry_off + 4U);
                uint16_t expected_crc = (uint16_t)((uint16_t)data[entry_off + 8U] |
                                                   ((uint16_t)data[entry_off + 9U] << 8));
                if (map_store_has_tile_crc(tx, ty, expected_crc)) {
                    resp[2U + (i >> 3)] |= (uint8_t)(1U << (i & 7U));
                }
            }
            size_t mask_bytes = ((size_t)count + 7U) / 8U;
            map_store_stats_t stats;
            map_store_get_stats(&stats);
            size_t off = 2U + mask_bytes;
            resp[off++] = stats.backend;
            write_u32_le(resp + off, stats.cached_tiles);
            off += 4U;
            write_u32_le(resp + off, stats.free_kb);
            off += 4U;
            (void)send_map_sync_notify(resp, off);
            return 0;
        }

        case 0x05U: { /* PUT_TILE_SINGLE */
            if (len < 11U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            int32_t tx = read_i32_le(data + 1U);
            int32_t ty = read_i32_le(data + 5U);
            uint16_t tile_len = read_u16_le(data + 9U);
            if (tile_len > AKT_MAX_TILE_BYTES || len < (11U + (size_t)tile_len)) {
                send_map_tile_ack(3U, tx, ty);
                return 0;
            }
            esp_err_t err = map_store_put_tile(tx, ty, data + 11U, tile_len);
            send_map_tile_ack(map_err_to_status(err), tx, ty);
            return 0;
        }

        case 0x02U: { /* PUT_TILE_START */
            if (len < 11U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            int32_t tx = read_i32_le(data + 1U);
            int32_t ty = read_i32_le(data + 5U);
            uint16_t total_len = read_u16_le(data + 9U);
            if (total_len < AKT_HEADER_BYTES || total_len > AKT_MAX_TILE_BYTES) {
                s_map_rx_active = false;
                send_map_tile_ack(3U, tx, ty);
                return 0;
            }
            memset(s_map_rx_buf, 0, total_len);
            s_map_rx_tx = tx;
            s_map_rx_ty = ty;
            s_map_rx_expected_len = total_len;
            s_map_rx_active = true;
            return 0;
        }

        case 0x03U: { /* PUT_TILE_CHUNK */
            if (len < 3U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint16_t offset = read_u16_le(data + 1U);
            size_t chunk_len = len - 3U;
            if (s_map_rx_active && ((size_t)offset + chunk_len) <= (size_t)s_map_rx_expected_len) {
                if (chunk_len > 0U) {
                    memcpy(s_map_rx_buf + offset, data + 3U, chunk_len);
                }
            }
            return 0;
        }

        case 0x04U: { /* PUT_TILE_COMMIT */
            if (len < 9U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            int32_t tx = read_i32_le(data + 1U);
            int32_t ty = read_i32_le(data + 5U);
            if (!s_map_rx_active || tx != s_map_rx_tx || ty != s_map_rx_ty) {
                s_map_rx_active = false;
                send_map_tile_ack(1U, tx, ty);
                return 0;
            }
            s_map_rx_active = false;
            esp_err_t err = map_store_put_tile(tx, ty, s_map_rx_buf, s_map_rx_expected_len);
            send_map_tile_ack(map_err_to_status(err), tx, ty);
            return 0;
        }

        case 0x06U: { /* GET_STATS */
            send_map_stats();
            return 0;
        }

        case 0x07U: { /* CLEAR_MAPS */
            (void)map_store_clear_all();
            send_map_stats();
            return 0;
        }

        case 0x10U: { /* ROUTE_PUT_START */
            if (len < 5U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint16_t route_id = read_u16_le(data + 1U);
            uint16_t total_len = read_u16_le(data + 3U);
            if (total_len < AKR_HEADER_BYTES || total_len > AKR_MAX_ROUTE_BYTES) {
                s_route_rx_active = false;
                send_route_ack(3U, route_id, 0U);
                return 0;
            }
#ifdef CONFIG_SPIRAM
            if (ensure_route_rx_buf() == NULL) {
                s_route_rx_active = false;
                send_route_ack(3U, route_id, 0U);
                return 0;
            }
#endif
            memset(s_route_rx_buf, 0, total_len);
            s_route_rx_id = route_id;
            s_route_rx_expected_len = total_len;
            s_route_rx_active = true;
            return 0;
        }

        case 0x11U: { /* ROUTE_PUT_CHUNK */
            if (len < 3U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint16_t offset = read_u16_le(data + 1U);
            size_t chunk_len = len - 3U;
            if (s_route_rx_active && ((size_t)offset + chunk_len) <= (size_t)s_route_rx_expected_len) {
                if (chunk_len > 0U) {
                    memcpy(s_route_rx_buf + offset, data + 3U, chunk_len);
                }
            }
            return 0;
        }

        case 0x12U: { /* ROUTE_PUT_COMMIT */
            if (len < 3U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint16_t route_id = read_u16_le(data + 1U);
            if (!s_route_rx_active || route_id != s_route_rx_id) {
                s_route_rx_active = false;
                send_route_ack(1U, route_id, 0U);
                return 0;
            }
            s_route_rx_active = false;
            uint16_t pt_count = 0U;
            esp_err_t err = route_store_put_akr(route_id, s_route_rx_buf, s_route_rx_expected_len, &pt_count);
            send_route_ack(map_err_to_status(err), route_id, pt_count);
            if (err == ESP_OK) {
                post_route_update_event();
            }
            return 0;
        }

        case 0x13U: { /* ROUTE_PUT_SINGLE */
            if (len < 5U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint16_t route_id = read_u16_le(data + 1U);
            uint16_t total_len = read_u16_le(data + 3U);
            if (total_len < AKR_HEADER_BYTES || total_len > AKR_MAX_ROUTE_BYTES ||
                len < (5U + (size_t)total_len)) {
                send_route_ack(3U, route_id, 0U);
                return 0;
            }
            uint16_t pt_count = 0U;
            esp_err_t err = route_store_put_akr(route_id, data + 5U, total_len, &pt_count);
            send_route_ack(map_err_to_status(err), route_id, pt_count);
            if (err == ESP_OK) {
                post_route_update_event();
            }
            return 0;
        }

        case 0x14U: { /* ROUTE_CLEAR */
            s_route_rx_active = false;
            route_store_clear();
            send_route_ack(0U, 0U, 0U);
            post_route_update_event();
            return 0;
        }

        case 0x20U: { /* TRIP_LIST */
            size_t count = trip_store_list(s_trip_list, 16U);
            if (count > 16U) {
                count = 16U;
            }
            s_trip_tx_buf[0] = 0x85U;
            s_trip_tx_buf[1] = (uint8_t)count;
            size_t off = 2U;
            for (size_t i = 0U; i < count; i++) {
                write_u32_le(s_trip_tx_buf + off, s_trip_list[i].trip_id);
                write_u32_le(s_trip_tx_buf + off + 4U, s_trip_list[i].distance_m);
                write_u32_le(s_trip_tx_buf + off + 8U, s_trip_list[i].duration_s);
                write_u16_le(s_trip_tx_buf + off + 12U, s_trip_list[i].max_speed_kmh_x10);
                off += 14U;
            }
            (void)send_map_sync_notify(s_trip_tx_buf, off);
            return 0;
        }

        case 0x21U: { /* TRIP_READ_CHUNK */
            if (len < 9U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint32_t trip_id = read_u32_le(data + 1U);
            uint32_t offset = read_u32_le(data + 5U);
            uint32_t total_size = 0U;
            int n = trip_store_read_chunk(trip_id, offset, s_trip_tx_buf + 14U, 180U, &total_size);
            uint8_t status = (n < 0) ? 1U : 0U;
            size_t payload_len = (n > 0) ? (size_t)n : 0U;
            if (payload_len > 180U) {
                payload_len = 180U;
            }
            s_trip_tx_buf[0] = 0x86U;
            s_trip_tx_buf[1] = status;
            write_u32_le(s_trip_tx_buf + 2U, trip_id);
            write_u32_le(s_trip_tx_buf + 6U, offset);
            write_u32_le(s_trip_tx_buf + 10U, total_size);
            (void)send_map_sync_notify(s_trip_tx_buf, 14U + payload_len);
            return 0;
        }

        case 0x22U: { /* TRIP_DELETE */
            if (len < 5U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            (void)trip_store_delete(read_u32_le(data + 1U));
            send_map_stats();
            return 0;
        }

        case 0x23U: { /* TRIP_CLEAR_ALL */
            (void)trip_store_clear_all();
            send_map_stats();
            return 0;
        }

        case 0x24U: { /* TRIP_SET_RECORDING */
            if (len < 2U) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            trip_store_set_enabled(data[1] != 0U);
            send_map_stats();
            return 0;
        }

        default:
            return BLE_ATT_ERR_UNLIKELY;
    }
}

static int ble_arahin_gatt_access(uint16_t conn_handle, uint16_t attr_handle,
                                  struct ble_gatt_access_ctxt *ctxt, void *arg)
{
    (void)conn_handle;
    (void)attr_handle;

    arahin_chr_id_t chr_id = (arahin_chr_id_t)(uintptr_t)arg;

    if (ctxt->op == BLE_GATT_ACCESS_OP_READ_CHR) {
        if (chr_id != ARAHIN_CHR_CONTROL) {
            return BLE_ATT_ERR_READ_NOT_PERMITTED;
        }
        uint8_t desc[ARAHIN_HW_DESC_LEN];
        size_t desc_len = arahin_proto_encode_hw_descriptor(
            (uint8_t)BOARD_HARDWARE_TYPE_ID,
            (uint16_t)BOARD_DISPLAY_WIDTH,
            (uint16_t)BOARD_DISPLAY_HEIGHT,
            (uint8_t)FW_MAJ,
            (uint8_t)FW_MIN,
            (uint8_t)FW_PAT,
            build_board_cap_flags(),
            desc);
        int rc = os_mbuf_append(ctxt->om, desc, (uint16_t)desc_len);
        return (rc == 0) ? 0 : BLE_ATT_ERR_INSUFFICIENT_RES;
    }

    if (ctxt->op != BLE_GATT_ACCESS_OP_WRITE_CHR) {
        return BLE_ATT_ERR_UNLIKELY;
    }

    uint16_t pkt_len = OS_MBUF_PKTLEN(ctxt->om);
    if (pkt_len > sizeof(s_rx_buf)) {
        return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
    }

    uint16_t copied_len = 0;
    if (pkt_len > 0U) {
        int rc = ble_hs_mbuf_to_flat(ctxt->om, s_rx_buf, sizeof(s_rx_buf), &copied_len);
        if (rc != 0) {
            return BLE_ATT_ERR_UNLIKELY;
        }
    }

    switch (chr_id) {
        case ARAHIN_CHR_COMBINED: {
            uint8_t updated = 0U;
            if (!arahin_proto_decode_combined(s_rx_buf, copied_len, &s_rx_nav_state, &updated)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            if (updated != 0U) {
                bool should_post = false;
                taskENTER_CRITICAL(&s_state_mux);
                s_nav_state = s_rx_nav_state;
                if (!s_nav_evt_pending) {
                    s_nav_evt_pending = true;
                    should_post = true;
                }
                taskEXIT_CRITICAL(&s_state_mux);
                if (should_post) {
                    s_tx_event.type = ARAHIN_BLE_EVT_NAV_UPDATE;
                    s_tx_event.updated_mask = updated;
                    post_event_nonblocking(&s_tx_event);
                }
            }
            return 0;
        }

        case ARAHIN_CHR_CONTROL: {
            arahin_control_cmd_t cmd;
            if (!arahin_proto_decode_control(s_rx_buf, copied_len, &cmd)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            bool should_post = true;
            if (cmd.opcode == ARAHIN_CTRL_OP_MAP_POSE) {
                should_post = false;
                taskENTER_CRITICAL(&s_state_mux);
                s_latest_map_pose = cmd.map_pose;
                s_has_map_pose = true;
                if (!s_map_pose_pending) {
                    s_map_pose_pending = true;
                    should_post = true;
                }
                taskEXIT_CRITICAL(&s_state_mux);
            } else if (cmd.opcode == ARAHIN_CTRL_OP_HUD_VIEW) {
                should_post = false;
                taskENTER_CRITICAL(&s_state_mux);
                s_latest_hud_view = cmd.hud_view;
                s_has_hud_view = true;
                if (!s_hud_view_pending) {
                    s_hud_view_pending = true;
                    should_post = true;
                }
                taskEXIT_CRITICAL(&s_state_mux);
            } else if (cmd.opcode == ARAHIN_CTRL_OP_TELEMETRY_SYNC) {
                should_post = false;
                taskENTER_CRITICAL(&s_state_mux);
                s_latest_telemetry = cmd.telemetry;
                s_has_telemetry = true;
                if (!s_telemetry_pending) {
                    s_telemetry_pending = true;
                    should_post = true;
                }
                taskEXIT_CRITICAL(&s_state_mux);
            }
            if (should_post) {
                s_tx_event.type = ARAHIN_BLE_EVT_CONTROL_CMD;
                s_tx_event.updated_mask = 0U;
                s_tx_event.control = cmd;
                post_event_nonblocking(&s_tx_event);
            }
            return 0;
        }

        case ARAHIN_CHR_OTA: {
            ble_arahin_ota_rx_cb_t cb;
            taskENTER_CRITICAL(&s_state_mux);
            cb = s_ota_rx_cb;
            taskEXIT_CRITICAL(&s_state_mux);
            if (cb != NULL && copied_len > 0U) {
                cb(s_rx_buf, copied_len);
            }
            return 0;
        }

        case ARAHIN_CHR_MAP_SYNC:
            return handle_map_sync_write(s_rx_buf, copied_len);

        default:
            return BLE_ATT_ERR_UNLIKELY;
    }
}

static const struct ble_gatt_chr_def s_gatt_chars[] = {
    {
        .uuid = &s_combined_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_COMBINED,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP,
    },
    {
        .uuid = &s_control_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_CONTROL,
        .flags = BLE_GATT_CHR_F_READ | BLE_GATT_CHR_F_WRITE |
                 BLE_GATT_CHR_F_WRITE_NO_RSP | BLE_GATT_CHR_F_NOTIFY,
        .val_handle = &s_control_val_handle,
    },
    {
        .uuid = &s_ota_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_OTA,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP |
                 BLE_GATT_CHR_F_NOTIFY,
        .val_handle = &s_ota_val_handle,
    },
    {
        .uuid = &s_map_sync_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_MAP_SYNC,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP |
                 BLE_GATT_CHR_F_NOTIFY,
        .val_handle = &s_map_sync_val_handle,
    },
    { 0 },
};

static const struct ble_gatt_svc_def s_gatt_svcs[] = {
    {
        .type = BLE_GATT_SVC_TYPE_PRIMARY,
        .uuid = &s_svc_uuid.u,
        .characteristics = s_gatt_chars,
    },
    { 0 },
};

static void ble_arahin_advertise(void)
{
    struct ble_hs_adv_fields fields;
    memset(&fields, 0, sizeof(fields));
    fields.flags = BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP;
    fields.uuids128 = &s_svc_uuid;
    fields.num_uuids128 = 1;
    fields.uuids128_is_complete = 1;

    int rc = ble_gap_adv_set_fields(&fields);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_gap_adv_set_fields failed rc=%d", rc);
        return;
    }

    struct ble_hs_adv_fields rsp_fields;
    memset(&rsp_fields, 0, sizeof(rsp_fields));
    rsp_fields.name = (const uint8_t *)ARAHIN_BLE_DEVICE_NAME;
    rsp_fields.name_len = (uint8_t)strlen(ARAHIN_BLE_DEVICE_NAME);
    rsp_fields.name_is_complete = 1;

    rc = ble_gap_adv_rsp_set_fields(&rsp_fields);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_gap_adv_rsp_set_fields failed rc=%d", rc);
        return;
    }

    struct ble_gap_adv_params adv_params;
    memset(&adv_params, 0, sizeof(adv_params));
    adv_params.conn_mode = BLE_GAP_CONN_MODE_UND;
    adv_params.disc_mode = BLE_GAP_DISC_MODE_GEN;

    rc = ble_gap_adv_start(s_own_addr_type, NULL, BLE_HS_FOREVER,
                           &adv_params, ble_arahin_gap_event, NULL);
    if (rc != 0 && rc != BLE_HS_EALREADY) {
        ESP_LOGE(TAG, "ble_gap_adv_start failed rc=%d", rc);
    }
}

static int ble_arahin_gap_event(struct ble_gap_event *event, void *arg)
{
    (void)arg;

    switch (event->type) {
        case BLE_GAP_EVENT_CONNECT:
            if (event->connect.status == 0) {
                memset(&s_rx_nav_state, 0, sizeof(s_rx_nav_state));
                taskENTER_CRITICAL(&s_state_mux);
                s_conn_handle = event->connect.conn_handle;
                s_notify_enabled = false;
                s_ota_notify_enabled = false;
                s_map_sync_notify_enabled = false;
                s_conn_mtu = 23U;
                memset(&s_nav_state, 0, sizeof(s_nav_state));
                taskEXIT_CRITICAL(&s_state_mux);

                s_tx_event.type = ARAHIN_BLE_EVT_CONNECTED;
                s_tx_event.updated_mask = 0U;
                post_event_nonblocking(&s_tx_event);

                /* Request low-latency BLE connection interval (7.5-15ms) for smooth HUD updates */
                struct ble_gap_upd_params upd_params = {
                    .itvl_min = 6,   /* 6 * 1.25ms = 7.5ms */
                    .itvl_max = 12,  /* 12 * 1.25ms = 15ms */
                    .latency = 0,
                    .supervision_timeout = 400, /* 4s */
                    .min_ce_len = 0,
                    .max_ce_len = 0,
                };
                int upd_rc = ble_gap_update_params(event->connect.conn_handle, &upd_params);
                ESP_LOGI(TAG, "Connected handle=%u (conn_param_upd rc=%d)",
                         event->connect.conn_handle, upd_rc);
            } else {
                ESP_LOGW(TAG, "Connection failed status=%d, restarting adv", event->connect.status);
                ble_arahin_advertise();
            }
            return 0;

        case BLE_GAP_EVENT_DISCONNECT:
            memset(&s_rx_nav_state, 0, sizeof(s_rx_nav_state));
            s_map_rx_active = false;
            s_route_rx_active = false;
            taskENTER_CRITICAL(&s_state_mux);
            s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
            s_notify_enabled = false;
            s_ota_notify_enabled = false;
            s_map_sync_notify_enabled = false;
            s_conn_mtu = 23U;
            memset(&s_nav_state, 0, sizeof(s_nav_state));
            s_nav_evt_pending = false;
            s_map_pose_pending = false;
            s_has_map_pose = false;
            s_hud_view_pending = false;
            s_has_hud_view = false;
            s_telemetry_pending = false;
            s_has_telemetry = false;
            taskEXIT_CRITICAL(&s_state_mux);

            s_tx_event.type = ARAHIN_BLE_EVT_DISCONNECTED;
            s_tx_event.updated_mask = 0U;
            post_event_nonblocking(&s_tx_event);
            ESP_LOGI(TAG, "Disconnected reason=%d", event->disconnect.reason);
            ble_arahin_advertise();
            return 0;

        case BLE_GAP_EVENT_ADV_COMPLETE:
            ESP_LOGI(TAG, "Advertising complete reason=%d", event->adv_complete.reason);
            if (!ble_arahin_is_connected()) {
                ble_arahin_advertise();
            }
            return 0;

        case BLE_GAP_EVENT_SUBSCRIBE:
            if (event->subscribe.attr_handle == s_control_val_handle) {
                bool enabled = (event->subscribe.cur_notify != 0);
                taskENTER_CRITICAL(&s_state_mux);
                s_notify_enabled = enabled;
                taskEXIT_CRITICAL(&s_state_mux);

                if (enabled) {
                    uint8_t desc[ARAHIN_HW_DESC_LEN];
                    size_t desc_len = arahin_proto_encode_hw_descriptor(
                        (uint8_t)BOARD_HARDWARE_TYPE_ID,
                        (uint16_t)BOARD_DISPLAY_WIDTH,
                        (uint16_t)BOARD_DISPLAY_HEIGHT,
                        (uint8_t)FW_MAJ,
                        (uint8_t)FW_MIN,
                        (uint8_t)FW_PAT,
                        build_board_cap_flags(),
                        desc);
                    (void)send_control_notify(desc, desc_len);
                }
            } else if (event->subscribe.attr_handle == s_ota_val_handle) {
                bool enabled = (event->subscribe.cur_notify != 0);
                taskENTER_CRITICAL(&s_state_mux);
                s_ota_notify_enabled = enabled;
                taskEXIT_CRITICAL(&s_state_mux);
                ESP_LOGI(TAG, "OTA notify %s", enabled ? "enabled" : "disabled");
            } else if (event->subscribe.attr_handle == s_map_sync_val_handle) {
                bool enabled = (event->subscribe.cur_notify != 0);
                taskENTER_CRITICAL(&s_state_mux);
                s_map_sync_notify_enabled = enabled;
                taskEXIT_CRITICAL(&s_state_mux);
                ESP_LOGI(TAG, "MAP_SYNC notify %s", enabled ? "enabled" : "disabled");
            }
            return 0;

        case BLE_GAP_EVENT_MTU:
            taskENTER_CRITICAL(&s_state_mux);
            s_conn_mtu = event->mtu.value;
            taskEXIT_CRITICAL(&s_state_mux);
            ESP_LOGI(TAG, "MTU updated conn=%u mtu=%u",
                     event->mtu.conn_handle, event->mtu.value);
            return 0;

        default:
            return 0;
    }
}

static void ble_arahin_on_reset(int reason)
{
    ESP_LOGW(TAG, "NimBLE host reset reason=%d", reason);
}

static void ble_arahin_on_sync(void)
{
    int rc = ble_hs_util_ensure_addr(0);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_hs_util_ensure_addr failed rc=%d", rc);
        return;
    }

    rc = ble_hs_id_infer_auto(0, &s_own_addr_type);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_hs_id_infer_auto failed rc=%d", rc);
        return;
    }

    ble_arahin_advertise();
}

static void ble_arahin_host_task(void *param)
{
    (void)param;
    nimble_port_run();
    nimble_port_freertos_deinit();
}

esp_err_t ble_arahin_init(QueueHandle_t event_queue)
{
    if (event_queue == NULL) {
        return ESP_ERR_INVALID_ARG;
    }
    if (s_initialized) {
        return ESP_ERR_INVALID_STATE;
    }

    s_event_queue = event_queue;
    memset(&s_rx_nav_state, 0, sizeof(s_rx_nav_state));
    memset(&s_nav_state, 0, sizeof(s_nav_state));
    memset(&s_latest_map_pose, 0, sizeof(s_latest_map_pose));
    memset(&s_latest_hud_view, 0, sizeof(s_latest_hud_view));
    memset(&s_latest_telemetry, 0, sizeof(s_latest_telemetry));
    s_nav_evt_pending = false;
    s_has_map_pose = false;
    s_map_pose_pending = false;
    s_has_hud_view = false;
    s_hud_view_pending = false;
    s_has_telemetry = false;
    s_telemetry_pending = false;
    memset(&s_tx_event, 0, sizeof(s_tx_event));
#ifdef CONFIG_SPIRAM
    (void)ensure_route_rx_buf();
#endif

    esp_err_t err = nimble_port_init();
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "nimble_port_init failed err=%d", (int)err);
        return err;
    }

    ble_hs_cfg.reset_cb = ble_arahin_on_reset;
    ble_hs_cfg.sync_cb = ble_arahin_on_sync;
    ble_hs_cfg.gatts_register_cb = NULL;

    (void)ble_att_set_preferred_mtu(512);

    ble_svc_gap_init();
    ble_svc_gatt_init();

    int rc = ble_svc_gap_device_name_set(ARAHIN_BLE_DEVICE_NAME);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_svc_gap_device_name_set failed rc=%d", rc);
        return ESP_FAIL;
    }

    rc = ble_gatts_count_cfg(s_gatt_svcs);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_gatts_count_cfg failed rc=%d", rc);
        return ESP_FAIL;
    }

    rc = ble_gatts_add_svcs(s_gatt_svcs);
    if (rc != 0) {
        ESP_LOGE(TAG, "ble_gatts_add_svcs failed rc=%d", rc);
        return ESP_FAIL;
    }

    s_initialized = true;
    nimble_port_freertos_init(ble_arahin_host_task);
    return ESP_OK;
}

bool ble_arahin_is_connected(void)
{
    uint16_t handle;
    taskENTER_CRITICAL(&s_state_mux);
    handle = s_conn_handle;
    taskEXIT_CRITICAL(&s_state_mux);
    return (handle != BLE_HS_CONN_HANDLE_NONE);
}

void ble_arahin_get_latest_nav(arahin_nav_state_t *out)
{
    if (out == NULL) {
        return;
    }
    taskENTER_CRITICAL(&s_state_mux);
    *out = s_nav_state;
    s_nav_evt_pending = false;
    taskEXIT_CRITICAL(&s_state_mux);
}

bool ble_arahin_get_latest_map_pose(arahin_map_pose_t *out_pose)
{
    if (out_pose == NULL || !s_initialized) {
        return false;
    }
    bool ok = false;
    taskENTER_CRITICAL(&s_state_mux);
    if (s_has_map_pose) {
        *out_pose = s_latest_map_pose;
        ok = true;
    }
    s_map_pose_pending = false;
    taskEXIT_CRITICAL(&s_state_mux);
    return ok;
}

bool ble_arahin_get_latest_hud_view(arahin_hud_view_t *out_view)
{
    if (out_view == NULL || !s_initialized) {
        return false;
    }
    bool ok = false;
    taskENTER_CRITICAL(&s_state_mux);
    if (s_has_hud_view) {
        *out_view = s_latest_hud_view;
        ok = true;
    }
    s_hud_view_pending = false;
    taskEXIT_CRITICAL(&s_state_mux);
    return ok;
}

bool ble_arahin_get_latest_telemetry(arahin_telemetry_sync_t *out_tel)
{
    if (out_tel == NULL || !s_initialized) {
        return false;
    }
    bool ok = false;
    taskENTER_CRITICAL(&s_state_mux);
    if (s_has_telemetry) {
        *out_tel = s_latest_telemetry;
        ok = true;
    }
    s_telemetry_pending = false;
    taskEXIT_CRITICAL(&s_state_mux);
    return ok;
}

esp_err_t ble_arahin_send_signal(uint8_t signal, uint16_t p1, uint16_t p2)
{
    uint8_t pkt[6];
    size_t len = arahin_proto_encode_signal(signal, p1, p2, pkt);
    return send_control_notify(pkt, len);
}

esp_err_t ble_arahin_send_telemetry(uint8_t batt_pct, uint8_t flags)
{
    uint8_t pkt[3];
    size_t len = arahin_proto_encode_telemetry(batt_pct, flags, pkt);
    return send_control_notify(pkt, len);
}

esp_err_t ble_arahin_disconnect(void)
{
    uint16_t handle;
    taskENTER_CRITICAL(&s_state_mux);
    handle = s_conn_handle;
    taskEXIT_CRITICAL(&s_state_mux);

    if (handle == BLE_HS_CONN_HANDLE_NONE) {
        return ESP_OK;
    }

    int rc = ble_gap_terminate(handle, BLE_ERR_REM_USER_CONN_TERM);
    return (rc == 0) ? ESP_OK : ESP_FAIL;
}

void ble_arahin_set_ota_rx_cb(ble_arahin_ota_rx_cb_t cb)
{
    taskENTER_CRITICAL(&s_state_mux);
    s_ota_rx_cb = cb;
    taskEXIT_CRITICAL(&s_state_mux);
}

esp_err_t ble_arahin_send_ota_notify(const uint8_t *payload, size_t len)
{
    if (!s_initialized || payload == NULL || len == 0U) {
        return ESP_ERR_INVALID_STATE;
    }

    uint16_t conn_handle;
    bool notify_enabled;
    uint16_t val_handle;

    taskENTER_CRITICAL(&s_state_mux);
    conn_handle = s_conn_handle;
    notify_enabled = s_ota_notify_enabled;
    val_handle = s_ota_val_handle;
    taskEXIT_CRITICAL(&s_state_mux);

    if (conn_handle == BLE_HS_CONN_HANDLE_NONE || !notify_enabled || val_handle == 0U) {
        return ESP_ERR_INVALID_STATE;
    }

    struct os_mbuf *om = ble_hs_mbuf_from_flat(payload, (uint16_t)len);
    if (om == NULL) {
        return ESP_ERR_NO_MEM;
    }

    int rc = ble_gatts_notify_custom(conn_handle, val_handle, om);
    if (rc != 0) {
        ESP_LOGW(TAG, "OTA ble_gatts_notify_custom failed rc=%d", rc);
        return ESP_FAIL;
    }

    return ESP_OK;
}

uint16_t ble_arahin_get_mtu(void)
{
    uint16_t mtu;
    taskENTER_CRITICAL(&s_state_mux);
    mtu = s_conn_mtu;
    taskEXIT_CRITICAL(&s_state_mux);
    return mtu;
}

#ifdef CONFIG_ARAHIN_DEV_METRICS
uint32_t ble_arahin_take_drop_count(void)
{
    uint32_t count;
    taskENTER_CRITICAL(&s_state_mux);
    count = s_ble_drop_count;
    s_ble_drop_count = 0U;
    taskEXIT_CRITICAL(&s_state_mux);
    return count;
}
#endif
