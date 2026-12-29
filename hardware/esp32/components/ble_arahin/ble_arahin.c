#include "ble_arahin.h"

#include <stdint.h>
#include <string.h>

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

static const ble_uuid128_t s_vector_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x02, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_intersection_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x03, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_tbt_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x04, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_control_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x05, 0x00, 0xb1, 0x19);

static const ble_uuid128_t s_ota_chr_uuid =
    BLE_UUID128_INIT(0x14, 0x12, 0x8a, 0x76, 0x04, 0xd1, 0x6c, 0x4f,
                     0x7e, 0x53, 0xf2, 0xe8, 0x06, 0x00, 0xb1, 0x19);

typedef enum {
    ARAHIN_CHR_COMBINED = 1,
    ARAHIN_CHR_VECTOR,
    ARAHIN_CHR_INTERSECTION,
    ARAHIN_CHR_TBT,
    ARAHIN_CHR_CONTROL,
    ARAHIN_CHR_OTA,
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
static uint16_t s_conn_mtu = 23U;
static ble_arahin_ota_rx_cb_t s_ota_rx_cb = NULL;
static portMUX_TYPE s_state_mux = portMUX_INITIALIZER_UNLOCKED;
#ifdef CONFIG_ARAHIN_DEV_METRICS
static uint32_t s_ble_drop_count = 0U;
#endif

/* Static buffers used strictly on the single NimBLE host task */
static uint8_t s_rx_buf[ARAHIN_BLE_MAX_PACKET_LEN];
static arahin_nav_state_t s_rx_nav_state;
static arahin_nav_state_t s_nav_state;
static arahin_ble_event_t s_tx_event;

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
                taskENTER_CRITICAL(&s_state_mux);
                s_nav_state = s_rx_nav_state;
                taskEXIT_CRITICAL(&s_state_mux);
                s_tx_event.type = ARAHIN_BLE_EVT_NAV_UPDATE;
                s_tx_event.updated_mask = updated;
                post_event_nonblocking(&s_tx_event);
            }
            return 0;
        }

        case ARAHIN_CHR_VECTOR: {
            if (!arahin_proto_decode_vector(s_rx_buf, copied_len, &s_rx_nav_state.vector)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            taskENTER_CRITICAL(&s_state_mux);
            s_nav_state.vector = s_rx_nav_state.vector;
            taskEXIT_CRITICAL(&s_state_mux);
            s_tx_event.type = ARAHIN_BLE_EVT_NAV_UPDATE;
            s_tx_event.updated_mask = ARAHIN_UPDATE_VECTOR;
            post_event_nonblocking(&s_tx_event);
            return 0;
        }

        case ARAHIN_CHR_INTERSECTION: {
            if (!arahin_proto_decode_intersections(s_rx_buf, copied_len, &s_rx_nav_state.intersections)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            taskENTER_CRITICAL(&s_state_mux);
            s_nav_state.intersections = s_rx_nav_state.intersections;
            taskEXIT_CRITICAL(&s_state_mux);
            s_tx_event.type = ARAHIN_BLE_EVT_NAV_UPDATE;
            s_tx_event.updated_mask = ARAHIN_UPDATE_INTERSECTIONS;
            post_event_nonblocking(&s_tx_event);
            return 0;
        }

        case ARAHIN_CHR_TBT: {
            if (!arahin_proto_decode_tbt_delta(s_rx_buf, copied_len, &s_rx_nav_state.tbt)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            uint8_t updated_mask = ARAHIN_UPDATE_TBT;
            if (copied_len == 1U && s_rx_buf[0] == 0x00U) {
                memset(&s_rx_nav_state.vector, 0, sizeof(s_rx_nav_state.vector));
                memset(&s_rx_nav_state.intersections, 0, sizeof(s_rx_nav_state.intersections));
                updated_mask = ARAHIN_UPDATE_VECTOR | ARAHIN_UPDATE_INTERSECTIONS | ARAHIN_UPDATE_TBT;
                taskENTER_CRITICAL(&s_state_mux);
                s_nav_state = s_rx_nav_state;
                taskEXIT_CRITICAL(&s_state_mux);
            } else {
                taskENTER_CRITICAL(&s_state_mux);
                s_nav_state.tbt = s_rx_nav_state.tbt;
                taskEXIT_CRITICAL(&s_state_mux);
            }
            s_tx_event.type = ARAHIN_BLE_EVT_NAV_UPDATE;
            s_tx_event.updated_mask = updated_mask;
            post_event_nonblocking(&s_tx_event);
            return 0;
        }

        case ARAHIN_CHR_CONTROL: {
            arahin_control_cmd_t cmd;
            if (!arahin_proto_decode_control(s_rx_buf, copied_len, &cmd)) {
                return BLE_ATT_ERR_INVALID_ATTR_VALUE_LEN;
            }
            if (cmd.opcode == ARAHIN_CTRL_OP_HUD_VIEW) {
                arahin_proto_set_vector_compressed((cmd.hud_view.flags & 0x01U) != 0U);
            }
            s_tx_event.type = ARAHIN_BLE_EVT_CONTROL_CMD;
            s_tx_event.updated_mask = 0U;
            s_tx_event.control = cmd;
            post_event_nonblocking(&s_tx_event);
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
        .uuid = &s_vector_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_VECTOR,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP,
    },
    {
        .uuid = &s_intersection_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_INTERSECTION,
        .flags = BLE_GATT_CHR_F_WRITE | BLE_GATT_CHR_F_WRITE_NO_RSP,
    },
    {
        .uuid = &s_tbt_chr_uuid.u,
        .access_cb = ble_arahin_gatt_access,
        .arg = (void *)(uintptr_t)ARAHIN_CHR_TBT,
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
                s_conn_mtu = 23U;
                memset(&s_nav_state, 0, sizeof(s_nav_state));
                taskEXIT_CRITICAL(&s_state_mux);

                arahin_proto_set_vector_compressed(false);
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
            taskENTER_CRITICAL(&s_state_mux);
            s_conn_handle = BLE_HS_CONN_HANDLE_NONE;
            s_notify_enabled = false;
            s_ota_notify_enabled = false;
            s_conn_mtu = 23U;
            memset(&s_nav_state, 0, sizeof(s_nav_state));
            taskEXIT_CRITICAL(&s_state_mux);

            arahin_proto_set_vector_compressed(false);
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
    memset(&s_tx_event, 0, sizeof(s_tx_event));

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
    taskEXIT_CRITICAL(&s_state_mux);
}

void ble_arahin_set_vector_compressed(bool compressed)
{
    arahin_proto_set_vector_compressed(compressed);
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
