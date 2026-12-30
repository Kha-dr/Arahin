#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if defined(ESP_PLATFORM) && !defined(ARAHIN_HOST_TEST)
#include "sdkconfig.h"
#include "board_config.h"
#include "esp_err.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* -------------------------------------------------------------------------- */
/* Hardware Descriptor Constants                                              */
/* -------------------------------------------------------------------------- */

#define ARAHIN_HW_TYPE_GC9A01_ROUND         0x00U
#define ARAHIN_HW_TYPE_SSD1306_OLED         0x01U
#define ARAHIN_HW_TYPE_ST7789_RECT          0x02U
#define ARAHIN_HW_TYPE_GC9A01_TOUCH         0x03U
#define ARAHIN_HW_TYPE_WAVESHARE_AMOLED_175 0x04U

#define ARAHIN_HW_CAP_COLOR                 (1U << 0)
#define ARAHIN_HW_CAP_BRIGHTNESS            (1U << 1)
#define ARAHIN_HW_CAP_ROTATION              (1U << 2)
#define ARAHIN_HW_CAP_ANIMATION             (1U << 3)
#define ARAHIN_HW_CAP_TOUCH                 (1U << 4)
#define ARAHIN_HW_CAP_SMOOTH_FADE           (1U << 5)
#define ARAHIN_HW_CAP_MAP_STORE             (1U << 6)

#define ARAHIN_HW_DESC_LEN                  11U

#if defined(ARAHIN_HOST_TEST)
#ifndef BOARD_HARDWARE_TYPE_ID
#define BOARD_HARDWARE_TYPE_ID ARAHIN_HW_TYPE_GC9A01_ROUND
#endif
#ifndef BOARD_DISPLAY_WIDTH
#define BOARD_DISPLAY_WIDTH 240U
#endif
#ifndef BOARD_DISPLAY_HEIGHT
#define BOARD_DISPLAY_HEIGHT 240U
#endif
#endif

#ifndef FW_MAJ
#define FW_MAJ 1U
#endif

#ifndef FW_MIN
#define FW_MIN 1U
#endif

#ifndef FW_PAT
#define FW_PAT 3U
#endif

#define ARAHIN_BLE_PROTOCOL_VERSION   0x01U
#define ARAHIN_BLE_EVENT_QUEUE_DEPTH  32U
#define ARAHIN_BLE_MAX_PACKET_LEN     512U

#ifndef ARAHIN_BLE_DEVICE_NAME
#ifdef BOARD_BLE_NAME
#define ARAHIN_BLE_DEVICE_NAME BOARD_BLE_NAME
#else
#define ARAHIN_BLE_DEVICE_NAME "Kilas Arahin"
#endif
#endif

/* -------------------------------------------------------------------------- */
/* Protocol Constants (matching src/lib/engine/BlePacketProtocol.ts)          */
/* -------------------------------------------------------------------------- */

#define ARAHIN_MAX_INTERSECTIONS  8U
#define ARAHIN_MAX_ROAD_NAME_LEN  64U

/* Maneuver Opcodes (0x01..0x11) */
typedef enum {
    ARAHIN_MANEUVER_NONE             = 0x00,
    ARAHIN_MANEUVER_STRAIGHT         = 0x01,
    ARAHIN_MANEUVER_TURN_LEFT        = 0x02,
    ARAHIN_MANEUVER_TURN_RIGHT       = 0x03,
    ARAHIN_MANEUVER_TURN_SLIGHT_LEFT = 0x04,
    ARAHIN_MANEUVER_TURN_SLIGHT_RIGHT= 0x05,
    ARAHIN_MANEUVER_TURN_SHARP_LEFT  = 0x06,
    ARAHIN_MANEUVER_TURN_SHARP_RIGHT = 0x07,
    ARAHIN_MANEUVER_UTURN_LEFT       = 0x08,
    ARAHIN_MANEUVER_UTURN_RIGHT      = 0x09,
    ARAHIN_MANEUVER_ROUNDABOUT       = 0x0A,
    ARAHIN_MANEUVER_RAMP_LEFT        = 0x0B,
    ARAHIN_MANEUVER_RAMP_RIGHT       = 0x0C,
    ARAHIN_MANEUVER_FORK_LEFT        = 0x0D,
    ARAHIN_MANEUVER_FORK_RIGHT       = 0x0E,
    ARAHIN_MANEUVER_MERGE            = 0x0F,
    ARAHIN_MANEUVER_DEPART           = 0x10,
    ARAHIN_MANEUVER_DESTINATION      = 0x11,
} arahin_maneuver_t;

/* TBT Delta Flags */
#define ARAHIN_TBT_FLAG_HAS_OPCODE    0x01U
#define ARAHIN_TBT_FLAG_HAS_DISTANCE  0x02U
#define ARAHIN_TBT_FLAG_HAS_LANES     0x04U
#define ARAHIN_TBT_FLAG_HAS_ROAD_NAME 0x08U
#define ARAHIN_TBT_FLAG_HAS_DIST_8BIT 0x10U
#define ARAHIN_TBT_FLAG_FULL_SYNC     0x80U

/* Road Name Prefix Tokens (0xE0..0xE7) */
#define ARAHIN_PREFIX_TOKEN_JL        0xE0U /* "Jl. " */
#define ARAHIN_PREFIX_TOKEN_JALAN     0xE1U /* "Jalan " */
#define ARAHIN_PREFIX_TOKEN_ST        0xE2U /* "St " */
#define ARAHIN_PREFIX_TOKEN_AVE       0xE3U /* "Ave " */
#define ARAHIN_PREFIX_TOKEN_RD        0xE4U /* "Rd " */
#define ARAHIN_PREFIX_TOKEN_GG        0xE5U /* "Gg. " */
#define ARAHIN_PREFIX_TOKEN_BLVD      0xE6U /* "Blvd " */
#define ARAHIN_PREFIX_TOKEN_TOL       0xE7U /* "Tol " */

/* Outbound / Inbound Control Frame Opcodes */
#define ARAHIN_PKT_HW_DESCRIPTOR      0xAAU
#define ARAHIN_PKT_KILAS_SIGNAL       0xBBU
#define ARAHIN_PKT_TELEMETRY          0xBCU
#define ARAHIN_PKT_CONTROL_CMD        0xFFU

/* Inbound Control Command Sub-Opcodes (0xFF, Op, ...) */
#define ARAHIN_CTRL_OP_BRIGHTNESS     0x01U
#define ARAHIN_CTRL_OP_THEME          0x02U
#define ARAHIN_CTRL_OP_ROAD_WIDTH     0x03U
#define ARAHIN_CTRL_OP_SCREEN_GEOM    0x04U
#define ARAHIN_CTRL_OP_TELEMETRY_SYNC 0x05U
#define ARAHIN_CTRL_OP_HUD_VIEW       0x06U
#define ARAHIN_CTRL_OP_MODE_STATE     0x07U
#define ARAHIN_CTRL_OP_MAP_POSE       0x08U
#define ARAHIN_CTRL_OP_AUTO_REROUTE   0x09U

#define ARAHIN_MAP_FLAG_FLAT_MAP      (1U << 0)

#define ARAHIN_DASH_MODE_HUD          0x00U
#define ARAHIN_DASH_MODE_BIKE_COMP    0x01U
#define ARAHIN_DASH_MODE_OPTIONS      0x02U
#define ARAHIN_NAV_MODE_ROUTE         0x00U
#define ARAHIN_NAV_MODE_COMPASS       0x01U

#define ARAHIN_THEME_WHITE            0x01U
#define ARAHIN_THEME_CYAN             0x02U
#define ARAHIN_THEME_AMBER            0x03U
#define ARAHIN_THEME_EMERALD          0x04U
#define ARAHIN_THEME_MONOCHROME       0x05U
#define ARAHIN_THEME_GTA6_PINK        0x06U

#define ARAHIN_SCREEN_SHAPE_CIRCLE    0x00U
#define ARAHIN_SCREEN_SHAPE_CUBE      0x01U

/* Outbound KilasSignal Codes (0xBB) */
typedef enum {
    ARAHIN_SIGNAL_NONE               = 0x00,
    ARAHIN_SIGNAL_TOGGLE_TBT         = 0x01,
    ARAHIN_SIGNAL_RECENTER_GPS       = 0x02,
    ARAHIN_SIGNAL_SWITCH_DASHBOARD   = 0x03,
    ARAHIN_SIGNAL_PREV_SCREEN        = 0x04,
    ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD = 0x05,
    ARAHIN_SIGNAL_LOOK_AHEAD_BACK    = 0x06,
    ARAHIN_SIGNAL_SELECT_OPTION      = 0x07,
    ARAHIN_SIGNAL_CYCLE_THEME        = 0x08,
    ARAHIN_SIGNAL_STEP_BRIGHTNESS    = 0x09,
    ARAHIN_SIGNAL_TOGGLE_REC         = 0x0A,
    ARAHIN_SIGNAL_NEXT_OPTION        = 0x0B,
    ARAHIN_SIGNAL_PREV_OPTION        = 0x0C,
    ARAHIN_SIGNAL_DISCONNECT         = 0x0D,
    ARAHIN_SIGNAL_SET_ZOOM           = 0x0E,
    ARAHIN_SIGNAL_CUSTOM_SIGNAL      = 0x0F,
    ARAHIN_SIGNAL_REROUTE_REQ        = 0x10,
} arahin_kilas_signal_t;

/* Bitmask of sections updated by a nav packet */
#define ARAHIN_UPDATE_INTERSECTIONS   (1U << 1)
#define ARAHIN_UPDATE_TBT             (1U << 2)

/* -------------------------------------------------------------------------- */
/* Fixed-Size Static State & Event Structures (Zero Heap Allocation)          */
/* -------------------------------------------------------------------------- */

typedef struct {
    uint8_t x1;
    uint8_t y1;
    uint8_t x2;
    uint8_t y2;
} arahin_segment_t;

typedef struct {
    uint8_t count;
    arahin_segment_t segments[ARAHIN_MAX_INTERSECTIONS];
} arahin_intersection_state_t;

typedef struct {
    bool active;
    uint8_t opcode;
    uint16_t distance_m;
    uint8_t lane_bitmask;
    uint8_t last_flags;
    char road_name[ARAHIN_MAX_ROAD_NAME_LEN];
} arahin_tbt_state_t;

typedef struct {
    arahin_intersection_state_t intersections;
    arahin_tbt_state_t tbt;
} arahin_nav_state_t;

typedef struct {
    uint8_t phone_batt;
    uint8_t hud_batt;
    uint16_t speed_kmh_x10;
    uint32_t trip_dist_m;
    uint32_t elapsed_s;
    uint16_t accu_volts_x10;
    uint8_t clock_hour;
    uint8_t clock_min;
    bool has_clock;
} arahin_telemetry_sync_t;

typedef struct {
    uint8_t dashboard_mode;
    uint8_t nav_mode;
    uint16_t dest_bearing_deg;
    uint16_t dest_dist_m;
    char dest_name[48];
} arahin_mode_state_t;

typedef struct {
    int32_t lat_e7;
    int32_t lng_e7;
    uint16_t heading_deg;
    uint16_t scale_px_per_100m;
    uint8_t flags;
} arahin_map_pose_t;

typedef struct {
    uint8_t rider_y_240;
    uint8_t arrow_size_px;
    uint8_t flags;
    uint16_t heading_deg;
    uint8_t tilt_deg;
    uint8_t tbt_height_pct;
} arahin_hud_view_t;

typedef struct {
    uint8_t opcode;
    union {
        uint8_t brightness_pct;
        uint8_t theme_id;
        uint8_t road_width_px;
        struct {
            uint8_t shape;
            uint16_t width;
            uint16_t height;
            uint16_t diameter;
        } geometry;
        arahin_hud_view_t hud_view;
        arahin_telemetry_sync_t telemetry;
        arahin_mode_state_t mode_state;
        arahin_map_pose_t map_pose;
        bool auto_reroute;
    };
} arahin_control_cmd_t;

typedef enum {
    ARAHIN_BLE_EVT_CONNECTED = 0,
    ARAHIN_BLE_EVT_DISCONNECTED,
    ARAHIN_BLE_EVT_NAV_UPDATE,
    ARAHIN_BLE_EVT_CONTROL_CMD,
    ARAHIN_BLE_EVT_ROUTE_UPDATE,
} arahin_ble_event_type_t;

typedef struct {
    arahin_ble_event_type_t type;
    uint8_t updated_mask;
    arahin_control_cmd_t control;
} arahin_ble_event_t;

/* -------------------------------------------------------------------------- */
/* Pure C Protocol Codec Functions (Unit-Testable on Host & ESP32)            */
/* -------------------------------------------------------------------------- */

/**
 * @brief Decode intersection cross-street branch segments (4 bytes per branch).
 */
bool arahin_proto_decode_intersections(const uint8_t *data, size_t len, arahin_intersection_state_t *out);

/**
 * @brief Detokenize prefix-compressed road name bytes (tokens 0xE0..0xE7) into NUL-terminated string.
 * @return Number of bytes written excluding the NUL terminator.
 */
size_t arahin_proto_detokenize_road_name(const uint8_t *data, size_t len, char *out_buf, size_t out_buf_size);

/**
 * @brief Decode a TBT delta packet and apply updates in-place to `state`.
 *        A 1-byte [0x00] packet clears `state`.
 */
bool arahin_proto_decode_tbt_delta(const uint8_t *data, size_t len, arahin_tbt_state_t *state);

/**
 * @brief Unpack a Combined Frame [lenB, lenC, secB..., secC...]
 *        and update `nav_state` in-place.
 */
bool arahin_proto_decode_combined(const uint8_t *data, size_t len, arahin_nav_state_t *nav_state, uint8_t *out_updated_mask);

/**
 * @brief Decode an inbound Control Command packet [0xFF, Opcode, ...].
 */
bool arahin_proto_decode_control(const uint8_t *data, size_t len, arahin_control_cmd_t *out_cmd);

/**
 * @brief Encode 11-byte Hardware Descriptor [0xAA, Type, W_H, W_L, H_H, H_L, 0x01, Maj, Min, Pat, CapFlags].
 */
size_t arahin_proto_encode_hw_descriptor(uint8_t hw_type, uint16_t width, uint16_t height,
                                         uint8_t fw_maj, uint8_t fw_min, uint8_t fw_pat,
                                         uint8_t cap_flags, uint8_t out_buf[11]);

/**
 * @brief Encode 6-byte KilasSignal packet [0xBB, signal, p1_H, p1_L, p2_H, p2_L].
 */
size_t arahin_proto_encode_signal(uint8_t signal, uint16_t p1, uint16_t p2, uint8_t out_buf[6]);

/**
 * @brief Encode 3-byte Telemetry packet [0xBC, batt_pct, flags].
 */
size_t arahin_proto_encode_telemetry(uint8_t batt_pct, uint8_t flags, uint8_t out_buf[3]);

/* -------------------------------------------------------------------------- */
/* ESP32 NimBLE GATT Server Runtime API                                       */
/* -------------------------------------------------------------------------- */

#if defined(ESP_PLATFORM) && !defined(ARAHIN_HOST_TEST)
#include "sdkconfig.h"

/**
 * @brief Initialize NimBLE GATT server for Arahin HUD.
 * @param event_queue Pre-created FreeRTOS queue of `arahin_ble_event_t` (recommended depth >= 16).
 */
esp_err_t ble_arahin_init(QueueHandle_t event_queue);

/**
 * @brief Check whether a BLE central is currently connected.
 */
bool ble_arahin_is_connected(void);

/**
 * @brief Thread-safe snapshot copy of the latest decoded navigation state.
 */
void ble_arahin_get_latest_nav(arahin_nav_state_t *out);

/**
 * @brief Thread-safe snapshot copy of the latest coalesced map pose (clears pending flag).
 */
bool ble_arahin_get_latest_map_pose(arahin_map_pose_t *out_pose);

/**
 * @brief Thread-safe snapshot copy of the latest coalesced HUD view (clears pending flag).
 */
bool ble_arahin_get_latest_hud_view(arahin_hud_view_t *out_view);

/**
 * @brief Thread-safe snapshot copy of the latest coalesced telemetry sync (clears pending flag).
 */
bool ble_arahin_get_latest_telemetry(arahin_telemetry_sync_t *out_tel);

/**
 * @brief Send a 6-byte KilasSignal notification (0xBB) on CONTROL_CHAR.
 */
esp_err_t ble_arahin_send_signal(uint8_t signal, uint16_t p1, uint16_t p2);

/**
 * @brief Send a 3-byte Telemetry notification (0xBC) on CONTROL_CHAR.
 */
esp_err_t ble_arahin_send_telemetry(uint8_t batt_pct, uint8_t flags);

/**
 * @brief Disconnect the active BLE central if connected.
 */
esp_err_t ble_arahin_disconnect(void);

/**
 * @brief Callback invoked from the NimBLE host task when data is written to OTA_CHAR.
 *        Must be non-blocking (enqueue to a worker task).
 */
typedef void (*ble_arahin_ota_rx_cb_t)(const uint8_t *data, size_t len);

/**
 * @brief Register the inbound OTA_CHAR write callback.
 */
void ble_arahin_set_ota_rx_cb(ble_arahin_ota_rx_cb_t cb);

/**
 * @brief Send an outbound notification on OTA_CHAR.
 */
esp_err_t ble_arahin_send_ota_notify(const uint8_t *payload, size_t len);

/**
 * @brief Return the negotiated ATT MTU for the active BLE connection (default 23).
 */
uint16_t ble_arahin_get_mtu(void);

#ifdef CONFIG_ARAHIN_DEV_METRICS
/**
 * @brief Return and reset count of dropped BLE events / queue send failures.
 */
uint32_t ble_arahin_take_drop_count(void);
#endif

#endif /* ESP_PLATFORM && !ARAHIN_HOST_TEST */

#ifdef __cplusplus
}
#endif
