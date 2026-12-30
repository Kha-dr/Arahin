#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>

#include "ble_arahin.h"
#include "board_config.h"
#include "dev_metrics.h"
#include "display_hal.h"
#include "esp_err.h"
#include "esp_log.h"
#include "esp_ota_ops.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "gps_hal.h"
#include "hud_ui.h"
#include "imu_hal.h"
#include "input_hal.h"
#include "map_store.h"
#include "nvs_flash.h"
#include "ota_mgr.h"
#include "power_mgr.h"
#include "route_reroute.h"
#include "route_store.h"
#include "trip_store.h"

static const char *TAG = "arahin_main";

#define INPUT_EVENT_QUEUE_DEPTH  16U
#define TELEMETRY_INTERVAL_MS    30000U
#define LOOP_POLL_MS             200U
#define IDLE_DIM_DISCONN_MS      15000U   /* 15s disconnected -> progressive dim 15% */
#define IDLE_SLEEP_DISCONN_MS    30000U   /* 30s disconnected -> display off (BLE alive) */
#define IDLE_DIM_CONN_MS         120000U  /* 2m parked/idle while connected -> dim 15% */
#define IDLE_SLEEP_CONN_MS       300000U  /* 5m parked/idle while connected -> display off (BLE alive) */
#define IDLE_DIM_BRIGHTNESS_PCT  15U

typedef enum {
    APP_STATE_STANDBY = 0,
    APP_STATE_NAV_ACTIVE,
    APP_STATE_LIGHT_SLEEP,
} app_state_t;

/* Static bounded event queues (zero heap allocation) */
static StaticQueue_t s_ble_queue_struct;
static uint8_t s_ble_queue_storage[ARAHIN_BLE_EVENT_QUEUE_DEPTH * sizeof(arahin_ble_event_t)];
static QueueHandle_t s_ble_queue = NULL;

static StaticQueue_t s_input_queue_struct;
static uint8_t s_input_queue_storage[INPUT_EVENT_QUEUE_DEPTH * sizeof(arahin_input_event_t)];
static QueueHandle_t s_input_queue = NULL;

/* Static event scratchpads (keeps app_main stack minimal) */
static arahin_ble_event_t s_ble_evt;
static arahin_input_event_t s_input_evt;
static arahin_nav_state_t s_latest_nav;
static app_state_t s_app_state = APP_STATE_STANDBY;
static uint8_t s_brightness_pct = 50U;
static uint8_t s_rot_idx = (BOARD_DISPLAY_ROTATION / 90U) & 0x03U;
static char s_toast_buf[32];
static TickType_t s_last_activity_tick = 0;
static bool s_is_dimmed = false;
static bool s_display_sleeping = false;
static bool s_ble_session_ready = false;
static bool s_last_explore_input = false;
static uint16_t s_last_speed_kmh_x10 = 0U;
static uint16_t s_last_imu_heading_deg = 0xFFFFU;
static int64_t s_last_phone_pose_us = 0;
static bool s_phone_sim_active = false;
static int16_t s_tz_offset_min = 0;
static bool s_has_tz_offset = false;
static uint32_t s_last_gps_fix_seq = 0U;
static uint32_t s_standalone_trip_m = 0U;
static uint32_t s_standalone_elapsed_s = 0U;
static int64_t s_standalone_elapsed_us = 0;
static int32_t s_prev_gps_lat_e7 = 0;
static int32_t s_prev_gps_lng_e7 = 0;
static bool s_has_prev_gps = false;
static int64_t s_prev_gps_us = 0;
static bool s_auto_reroute = false;
static uint8_t s_off_route_streak = 0U;
static bool s_off_route_active = false;
static uint16_t s_last_rejoin_idx = 0U;
static int32_t s_last_rejoin_lat = 0;
static int32_t s_last_rejoin_lng = 0;
static bool s_last_is_before_start = false;
static uint32_t s_last_off_route_dist_m = 0U;
#define LONG_SLEEP_TO_STANDBY_MS (120000U)

static bool s_phone_rec_active = false;
static TickType_t s_sleep_enter_tick = 0;

static void sync_hold_armed(void)
{
    if (s_display_sleeping) {
        input_hal_set_hold_reroute_armed(false);
        return;
    }
    hud_screen_t scr = hud_ui_get_screen();
    bool arm_standby_open = (scr == HUD_SCREEN_STANDBY);
    bool arm_off_route = (s_off_route_active && !s_auto_reroute && scr == HUD_SCREEN_NAV);
    input_hal_set_hold_reroute_armed(arm_standby_open || arm_off_route);
}

static void note_activity(void)
{
    TickType_t now = xTaskGetTickCount();
    s_last_activity_tick = now;
    if (s_display_sleeping) {
        uint32_t sleep_ms = (uint32_t)((now - s_sleep_enter_tick) * portTICK_PERIOD_MS);
        s_display_sleeping = false;
        s_is_dimmed = false;
        hud_ui_set_dimmed(false);
        input_hal_set_instant_tap(false);
        imu_hal_set_sleep_mode(false);
        gps_hal_set_sleep_mode(false);
        if (sleep_ms >= LONG_SLEEP_TO_STANDBY_MS && !ble_arahin_is_connected()) {
            hud_ui_set_screen(HUD_SCREEN_STANDBY);
        }
        hud_ui_play_wake_anim();
        display_hal_wake(s_brightness_pct);
        s_app_state = (ble_arahin_is_connected() && s_ble_session_ready)
            ? APP_STATE_NAV_ACTIVE
            : APP_STATE_STANDBY;
        sync_hold_armed();
        ESP_LOGI(TAG, "Display woke on activity (sleep=%lums, state=%d)",
                 (unsigned long)sleep_ms, (int)s_app_state);
    } else if (s_is_dimmed) {
        s_is_dimmed = false;
        hud_ui_set_dimmed(false);
        display_hal_wake(s_brightness_pct);
    }
}

static void enter_display_sleep(const char *reason)
{
    if (s_display_sleeping) {
        return;
    }
    ESP_LOGI(TAG, "Entering display sleep (%s)", reason ? reason : "idle");
    trip_store_flush_and_close();
    s_sleep_enter_tick = xTaskGetTickCount();
    s_app_state = APP_STATE_LIGHT_SLEEP;
    s_display_sleeping = true;
    s_is_dimmed = false;
    hud_ui_set_dimmed(false);
    input_hal_set_hold_reroute_armed(false);
    /* Instant single-tap wake while screen is off; keep USB-JTAG, I2C touch & BLE alive */
    input_hal_set_instant_tap(true);
    imu_hal_set_sleep_mode(true);
    gps_hal_set_sleep_mode(true);
    display_hal_sleep();
}

static void sync_explore_zoom_norm(void)
{
    uint16_t sc = hud_ui_get_scale_100();
    if (sc < 60U) {
        sc = 60U;
    } else if (sc > 450U) {
        sc = 450U;
    }
    uint16_t norm = (uint16_t)((((uint32_t)(sc - 60U) * 1000U) + 195U) / 390U);
    input_hal_sync_zoom_norm(norm);
}

static void sync_input_mode_for_screen(void)
{
    /* Always use double-tap confirmation (including Options) to prevent accidental single-tap changes */
    input_hal_set_instant_tap(false);
    bool explore = (hud_ui_get_screen() == HUD_SCREEN_NAV && hud_ui_is_look_ahead_active());
    s_last_explore_input = explore;
    if (explore) {
        sync_explore_zoom_norm();
    }
    input_hal_set_explore_mode(explore);
    sync_hold_armed();
}

static uint8_t next_brightness_step(uint8_t curr)
{
    static const uint8_t steps[] = BOARD_BRIGHTNESS_PRESETS;
    for (size_t i = 0U; i < (sizeof(steps) / sizeof(steps[0])); i++) {
        if (steps[i] > curr) {
            return steps[i];
        }
    }
    return steps[0];
}

static uint8_t estimate_battery_pct(void)
{
    if (!power_mgr_is_battery_available()) {
        return 0xFFU;
    }
    uint32_t mv = power_mgr_get_battery_voltage_mv();
    if (mv <= 3300U) {
        return 0U;
    }
    if (mv >= 4200U) {
        return 100U;
    }
    return (uint8_t)(((mv - 3300U) * 100U) / 900U);
}

static void send_telemetry_if_connected(void)
{
    if (!ble_arahin_is_connected()) {
        return;
    }
    uint8_t batt_pct = estimate_battery_pct();
    uint8_t flags = power_mgr_is_charging() ? 0x01U : 0x00U;
    (void)ble_arahin_send_telemetry(batt_pct, flags);
}

static void send_signal_if_connected(arahin_kilas_signal_t signal,
                                     uint16_t param1, uint16_t param2)
{
    if (ble_arahin_is_connected()) {
        (void)ble_arahin_send_signal((uint8_t)signal, param1, param2);
    }
}

static void action_cycle_theme(uint16_t param1, uint16_t param2)
{
    (void)param1;
    (void)param2;
    hud_ui_cycle_theme();
    snprintf(s_toast_buf, sizeof(s_toast_buf), "THEME: %s", hud_ui_get_theme_name());
    hud_ui_show_toast(s_toast_buf);
    send_signal_if_connected(ARAHIN_SIGNAL_CYCLE_THEME, (uint16_t)hud_ui_get_theme_id(), 0U);
}

static void action_step_brightness(uint16_t param1, uint16_t param2)
{
    display_hal_step_brightness();
    s_brightness_pct = next_brightness_step(s_brightness_pct);
    hud_ui_sync_hw_values(s_brightness_pct, s_rot_idx);
    snprintf(s_toast_buf, sizeof(s_toast_buf), "BRIGHTNESS %u%%",
             (unsigned)s_brightness_pct);
    hud_ui_show_toast(s_toast_buf);
    send_signal_if_connected(ARAHIN_SIGNAL_STEP_BRIGHTNESS, param1, param2);
}

static void execute_option_action(hud_option_action_t act)
{
    switch (act) {
    case HUD_OPT_TOGGLE_TBT:
        hud_ui_toggle_tbt_card();
        hud_ui_show_toast(hud_ui_is_tbt_visible() ? "TBT: ON" : "TBT: OFF");
        send_signal_if_connected(ARAHIN_SIGNAL_TOGGLE_TBT, 0U, 0U);
        break;
    case HUD_OPT_TOGGLE_ENGINE:
        hud_ui_toggle_map_engine();
        break;
    case HUD_OPT_TOGGLE_REROUTE:
        s_auto_reroute = !s_auto_reroute;
        hud_ui_set_auto_reroute(s_auto_reroute);
        hud_ui_show_toast(s_auto_reroute ? "REROUTE: AUTO" : "REROUTE: HOLD");
        break;
    case HUD_OPT_STEP_ZOOM: {
        uint16_t z = hud_ui_step_zoom();
        send_signal_if_connected(ARAHIN_SIGNAL_SET_ZOOM, z, 0U);
        snprintf(s_toast_buf, sizeof(s_toast_buf), "ZOOM %u.%ux",
                 (unsigned)(z / 100U), (unsigned)((z % 100U) / 10U));
        hud_ui_show_toast(s_toast_buf);
        break;
    }
    case HUD_OPT_STEP_BRIGHTNESS:
        action_step_brightness(0U, 0U);
        break;
    case HUD_OPT_CYCLE_THEME:
        action_cycle_theme(0U, 0U);
        break;
    case HUD_OPT_STEP_ROTATION:
        s_rot_idx = (s_rot_idx + 1U) & 0x03U;
        display_hal_set_rotation(s_rot_idx);
        hud_ui_sync_hw_values(s_brightness_pct, s_rot_idx);
        snprintf(s_toast_buf, sizeof(s_toast_buf), "ROT: %u DEG",
                 (unsigned)(s_rot_idx * 90U));
        hud_ui_show_toast(s_toast_buf);
        break;
    case HUD_OPT_DISCONNECT_BLE:
        if (ble_arahin_is_connected()) {
            /* Notify PWA of intentional disconnect first so it does not auto-reconnect */
            (void)ble_arahin_send_signal((uint8_t)ARAHIN_SIGNAL_DISCONNECT, 0U, 0U);
            vTaskDelay(pdMS_TO_TICKS(80));
            (void)ble_arahin_disconnect();
            hud_ui_show_toast("DISCONNECTED");
        } else {
            hud_ui_show_toast("NOT CONNECTED");
        }
        break;
    case HUD_OPT_ABOUT:
        snprintf(s_toast_buf, sizeof(s_toast_buf), "FW v%u.%u.%u %dx%d",
                 (unsigned)FW_MAJ, (unsigned)FW_MIN, (unsigned)FW_PAT,
                 (int)BOARD_DISPLAY_WIDTH, (int)BOARD_DISPLAY_HEIGHT);
        hud_ui_show_toast(s_toast_buf);
        break;
    case HUD_OPT_NONE:
    default:
        break;
    }
}

static void activate_ble_session_if_needed(void)
{
    if (!s_ble_session_ready && ble_arahin_is_connected()) {
        s_ble_session_ready = true;
        s_app_state = APP_STATE_NAV_ACTIVE;
        note_activity();
        hud_ui_set_ble_connected(true);
        ESP_LOGI(TAG, "State -> NAV_ACTIVE (PWA session ready)");
    }
}

static void process_pending_nav_update(void)
{
    if (ota_mgr_is_active()) {
        return;
    }
    activate_ble_session_if_needed();
    if (!s_display_sleeping) {
        note_activity();
        ble_arahin_get_latest_nav(&s_latest_nav);
        hud_ui_update_nav(&s_latest_nav);
    }
}

static void flush_pending_explore_pan(int32_t dx, int32_t dy)
{
    if (ota_mgr_is_active() || s_display_sleeping) {
        note_activity();
        return;
    }
    note_activity();
    if (dx > INT16_MAX) {
        dx = INT16_MAX;
    } else if (dx < INT16_MIN) {
        dx = INT16_MIN;
    }
    if (dy > INT16_MAX) {
        dy = INT16_MAX;
    } else if (dy < INT16_MIN) {
        dy = INT16_MIN;
    }
    hud_ui_explore_pan((int16_t)dx, (int16_t)dy);
}

static void flush_pending_explore_zoom(uint16_t norm, bool released)
{
    if (ota_mgr_is_active() || s_display_sleeping) {
        note_activity();
        return;
    }
    note_activity();
    hud_ui_explore_set_zoom_norm(norm, !released);
    if (released) {
        send_signal_if_connected(ARAHIN_SIGNAL_SET_ZOOM, hud_ui_get_scale_100(), 0U);
    }
}

static void handle_ble_event(const arahin_ble_event_t *evt)
{
    switch (evt->type) {
    case ARAHIN_BLE_EVT_CONNECTED:
        s_ble_session_ready = false;
        note_activity();
        send_telemetry_if_connected();
        send_signal_if_connected(ARAHIN_SIGNAL_CYCLE_THEME, (uint16_t)hud_ui_get_theme_id(), 0U);
        send_signal_if_connected(ARAHIN_SIGNAL_STEP_BRIGHTNESS, (uint16_t)s_brightness_pct, 0U);
        hud_ui_edge_flash(HUD_EDGE_COLOR_GREEN);
        ESP_LOGI(TAG, "BLE link established (waiting for PWA sync)");
        break;

    case ARAHIN_BLE_EVT_DISCONNECTED:
        ota_mgr_on_ble_disconnected();
        s_ble_session_ready = false;
        if (s_phone_rec_active) {
            s_phone_rec_active = false;
            hud_ui_set_recording(0U);
        }
        hud_ui_set_ble_connected(false);
        if (s_display_sleeping) {
            s_app_state = APP_STATE_LIGHT_SLEEP;
            display_hal_sleep();
            ESP_LOGI(TAG, "BLE disconnected while sleeping (staying asleep)");
        } else {
            s_app_state = APP_STATE_STANDBY;
            ESP_LOGI(TAG, "State -> STANDBY (BLE disconnected)");
        }
        break;

    case ARAHIN_BLE_EVT_NAV_UPDATE:
        if (ota_mgr_is_active()) {
            break;
        }
        activate_ble_session_if_needed();
        ble_arahin_get_latest_nav(&s_latest_nav);
        hud_ui_update_nav(&s_latest_nav);
        break;

    case ARAHIN_BLE_EVT_ROUTE_UPDATE: {
        if (ota_mgr_is_active()) {
            break;
        }
        activate_ble_session_if_needed();
        bool had_route = hud_ui_has_route();
        hud_ui_on_route_updated();
        s_off_route_streak = 0U;
        s_off_route_active = false;
        s_last_off_route_dist_m = 0U;
        input_hal_set_hold_reroute_armed(false);
        hud_ui_set_off_route(false, false, 0U);
        hud_ui_edge_flash(HUD_EDGE_COLOR_GREEN);
        if (had_route) {
            hud_ui_show_toast("REROUTED");
        }
        break;
    }

    case ARAHIN_BLE_EVT_CONTROL_CMD:
        if (ota_mgr_is_active()) {
            break;
        }
        activate_ble_session_if_needed();
        switch (evt->control.opcode) {
        case ARAHIN_CTRL_OP_BRIGHTNESS:
            s_brightness_pct = (evt->control.brightness_pct > 100U)
                ? 100U
                : evt->control.brightness_pct;
            display_hal_set_brightness(s_brightness_pct);
            hud_ui_sync_hw_values(s_brightness_pct, s_rot_idx);
            break;
        case ARAHIN_CTRL_OP_THEME:
            hud_ui_set_theme(evt->control.theme_id);
            break;
        case ARAHIN_CTRL_OP_ROAD_WIDTH:
            hud_ui_set_road_width(evt->control.road_width_px);
            break;
        case ARAHIN_CTRL_OP_SCREEN_GEOM:
            ESP_LOGD(TAG, "Control geom ignored (board=%dx%d)",
                     (int)BOARD_DISPLAY_WIDTH, (int)BOARD_DISPLAY_HEIGHT);
            break;
        case ARAHIN_CTRL_OP_TELEMETRY_SYNC: {
            arahin_telemetry_sync_t tel = evt->control.telemetry;
            (void)ble_arahin_get_latest_telemetry(&tel);
            s_last_speed_kmh_x10 = tel.speed_kmh_x10;
            gps_hal_fix_t gfix;
            bool has_gfix = gps_hal_get_fix(&gfix);

            if (tel.has_clock && has_gfix && gfix.has_time) {
                int32_t phone_min = ((int32_t)tel.clock_hour * 60) +
                                    (int32_t)tel.clock_min;
                int32_t utc_min = ((int32_t)gfix.utc_hour * 60) + (int32_t)gfix.utc_min;
                int32_t diff = phone_min - utc_min;
                while (diff > 720) {
                    diff -= 1440;
                }
                while (diff < -720) {
                    diff += 1440;
                }
                int32_t rounded = (diff >= 0) ? (((diff + 7) / 15) * 15) : (((diff - 7) / 15) * 15);
                s_tz_offset_min = (int16_t)rounded;
                s_has_tz_offset = true;
            }

            if (tel.speed_kmh_x10 >= 50U &&
                !imu_hal_is_moving() &&
                (!has_gfix || gfix.speed_kmh_x10 < 15U)) {
                s_phone_sim_active = true;
            } else if (imu_hal_is_moving() || (has_gfix && gfix.speed_kmh_x10 >= 30U)) {
                s_phone_sim_active = false;
            }

            if (has_gfix && gfix.is_strong_fix && !s_phone_sim_active) {
                tel.speed_kmh_x10 = gfix.speed_kmh_x10;
            }
            if (tel.speed_kmh_x10 >= 30U) {
                note_activity();
            }
            hud_ui_update_telemetry(&tel);
            break;
        }
        case ARAHIN_CTRL_OP_HUD_VIEW: {
            arahin_hud_view_t hv = evt->control.hud_view;
            (void)ble_arahin_get_latest_hud_view(&hv);
            s_rot_idx = (uint8_t)((hv.flags >> 6) & 0x03U);
            imu_hal_feed_gps(hv.heading_deg, s_last_speed_kmh_x10);
            uint16_t view_heading = hv.heading_deg;
            uint16_t fused = 0U;
            if (imu_hal_get_fused_heading(&fused)) {
                view_heading = fused;
                s_last_imu_heading_deg = fused;
            }
            hud_ui_set_view(
                hv.rider_y_240,
                hv.arrow_size_px,
                (hv.flags & 0x02U) != 0U,
                (hv.flags & 0x04U) != 0U,
                (hv.flags & 0x08U) != 0U,
                view_heading,
                hv.tilt_deg,
                hv.tbt_height_pct);
            display_hal_set_rotation(s_rot_idx);
            hud_ui_sync_hw_values(s_brightness_pct, s_rot_idx);
            break;
        }
        case ARAHIN_CTRL_OP_MODE_STATE: {
            hud_screen_t scr = HUD_SCREEN_NAV;
            if (evt->control.mode_state.dashboard_mode == ARAHIN_DASH_MODE_BIKE_COMP) {
                scr = HUD_SCREEN_DASH;
            } else if (evt->control.mode_state.dashboard_mode == ARAHIN_DASH_MODE_OPTIONS) {
                scr = HUD_SCREEN_OPTIONS;
            }
            hud_ui_set_screen(scr);
            sync_input_mode_for_screen();
            hud_ui_set_nav_mode(evt->control.mode_state.nav_mode,
                                evt->control.mode_state.dest_bearing_deg,
                                evt->control.mode_state.dest_dist_m,
                                evt->control.mode_state.dest_name);
            break;
        }
        case ARAHIN_CTRL_OP_MAP_POSE: {
            s_last_phone_pose_us = esp_timer_get_time();
            arahin_map_pose_t pose = evt->control.map_pose;
            (void)ble_arahin_get_latest_map_pose(&pose);
            gps_hal_fix_t gfix;
            uint16_t fused = 0U;
            if (gps_hal_get_fix(&gfix) && gfix.is_strong_fix && !s_phone_sim_active) {
                pose.lat_e7 = gfix.lat_e7;
                pose.lng_e7 = gfix.lng_e7;
                imu_hal_feed_gps(gfix.heading_deg, gfix.speed_kmh_x10);
                if (imu_hal_get_fused_heading(&fused)) {
                    pose.heading_deg = fused;
                    s_last_imu_heading_deg = fused;
                } else {
                    pose.heading_deg = gfix.heading_deg;
                }
            } else {
                imu_hal_feed_gps(pose.heading_deg, s_last_speed_kmh_x10);
                if (imu_hal_get_fused_heading(&fused)) {
                    pose.heading_deg = fused;
                    s_last_imu_heading_deg = fused;
                }
            }
            hud_ui_update_map_pose(&pose);
            break;
        }
        case ARAHIN_CTRL_OP_AUTO_REROUTE:
            s_auto_reroute = evt->control.auto_reroute;
            hud_ui_set_auto_reroute(s_auto_reroute);
            break;
        default:
            break;
        }
        break;

    default:
        break;
    }
}

static void action_switch_screen(const arahin_input_event_t *evt)
{
    hud_ui_next_screen((evt->signal == ARAHIN_SIGNAL_SWITCH_DASHBOARD) ? 1 : -1);
    sync_input_mode_for_screen();
    send_signal_if_connected(evt->signal, evt->param1, evt->param2);
}

static void handle_nav_input(const arahin_input_event_t *evt)
{
    if (hud_ui_is_look_ahead_active()) {
        switch (evt->signal) {
        case ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD:
        case ARAHIN_SIGNAL_LOOK_AHEAD_BACK: {
            int delta = (evt->signal == ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD) ? 1 : -1;
            hud_ui_scrub_look_ahead(delta, evt->param1);
            break;
        }
        case ARAHIN_SIGNAL_RECENTER_GPS:
            hud_ui_set_look_ahead_mode(false);
            s_last_explore_input = false;
            input_hal_set_explore_mode(false);
            hud_ui_show_toast("LIVE GPS");
            break;
        default:
            break;
        }
        return;
    }

    switch (evt->signal) {
    case ARAHIN_SIGNAL_SWITCH_DASHBOARD:
    case ARAHIN_SIGNAL_PREV_SCREEN:
        action_switch_screen(evt);
        break;
    case ARAHIN_SIGNAL_RECENTER_GPS:
        if (!hud_ui_can_explore()) {
            break;
        }
        hud_ui_set_look_ahead_mode(true);
        s_last_explore_input = true;
        sync_explore_zoom_norm();
        input_hal_set_explore_mode(true);
        hud_ui_show_toast("EXPLORE");
        break;
    case ARAHIN_SIGNAL_CYCLE_THEME:
        action_cycle_theme(evt->param1, evt->param2);
        break;
    case ARAHIN_SIGNAL_STEP_BRIGHTNESS:
        action_step_brightness(evt->param1, evt->param2);
        break;
    default:
        break;
    }
}

static void handle_dash_input(const arahin_input_event_t *evt)
{
    switch (evt->signal) {
    case ARAHIN_SIGNAL_SWITCH_DASHBOARD:
    case ARAHIN_SIGNAL_PREV_SCREEN:
        action_switch_screen(evt);
        break;
    case ARAHIN_SIGNAL_RECENTER_GPS:
        if (gps_hal_is_present()) {
            gps_hal_fix_t gfix;
            bool has_fix = gps_hal_get_fix(&gfix);
            uint32_t saved_m = 0U;
            trip_rec_state_t st = trip_store_toggle_manual(has_fix, &saved_m);
            hud_ui_set_recording((uint8_t)st);
            if (st == TRIP_REC_ACTIVE) {
                hud_ui_edge_flash(HUD_EDGE_COLOR_RED);
                hud_ui_show_toast("● REC");
            } else if (st == TRIP_REC_WAIT_GPS) {
                hud_ui_edge_flash(HUD_EDGE_COLOR_AMBER);
                hud_ui_show_toast("WAIT GPS");
            } else {
                hud_ui_edge_flash(HUD_EDGE_COLOR_GREEN);
                hud_ui_show_toast((saved_m < 10U) ? "REC STOPPED" : "TRIP SAVED");
            }
        } else if (ble_arahin_is_connected()) {
            s_phone_rec_active = !s_phone_rec_active;
            send_signal_if_connected(ARAHIN_SIGNAL_TOGGLE_REC, 0U, 0U);
            hud_ui_set_recording(s_phone_rec_active ? 2U : 0U);
            hud_ui_edge_flash(s_phone_rec_active ? HUD_EDGE_COLOR_RED : HUD_EDGE_COLOR_GREEN);
            hud_ui_show_toast(s_phone_rec_active ? "● REC (PHONE)" : "TRIP SAVED");
        } else {
            hud_ui_edge_flash(HUD_EDGE_COLOR_AMBER);
            hud_ui_show_toast("NO GPS");
        }
        break;
    case ARAHIN_SIGNAL_CYCLE_THEME:
        action_cycle_theme(evt->param1, evt->param2);
        break;
    case ARAHIN_SIGNAL_STEP_BRIGHTNESS:
        action_step_brightness(evt->param1, evt->param2);
        break;
    default:
        break;
    }
}

static void handle_options_input(const arahin_input_event_t *evt)
{
    static int32_t s_opt_drag_acc = 0;
    static TickType_t s_last_opt_tick = 0;

    switch (evt->signal) {
    case ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD:
    case ARAHIN_SIGNAL_LOOK_AHEAD_BACK: {
        TickType_t now = xTaskGetTickCount();
        if ((now - s_last_opt_tick) >= pdMS_TO_TICKS(400U)) {
            s_opt_drag_acc = 0;
        }
        s_last_opt_tick = now;

        int32_t px = (evt->param1 > 0U) ? (int32_t)evt->param1 : 20;
        int32_t signed_px = (evt->signal == ARAHIN_SIGNAL_LOOK_AHEAD_FORWARD) ? -px : px;
        if ((s_opt_drag_acc > 0 && signed_px < 0) || (s_opt_drag_acc < 0 && signed_px > 0)) {
            s_opt_drag_acc = 0;
        }
        s_opt_drag_acc += signed_px;

        const int32_t step_thresh = (BOARD_DISPLAY_HEIGHT / 8) > 28 ? (BOARD_DISPLAY_HEIGHT / 8) : 28;
        if (s_opt_drag_acc >= step_thresh) {
            s_opt_drag_acc = 0;
            hud_ui_options_move(1);
        } else if (s_opt_drag_acc <= -step_thresh) {
            s_opt_drag_acc = 0;
            hud_ui_options_move(-1);
        }
        break;
    }
    case ARAHIN_SIGNAL_RECENTER_GPS:
        s_opt_drag_acc = 0;
        execute_option_action(hud_ui_options_activate());
        break;
    case ARAHIN_SIGNAL_SWITCH_DASHBOARD:
    case ARAHIN_SIGNAL_PREV_SCREEN:
        s_opt_drag_acc = 0;
        action_switch_screen(evt);
        break;
    case ARAHIN_SIGNAL_STEP_BRIGHTNESS:
        action_step_brightness(evt->param1, evt->param2);
        break;
    default:
        break;
    }
}

static void handle_standby_input(const arahin_input_event_t *evt)
{
    switch (evt->signal) {
    case ARAHIN_SIGNAL_SWITCH_DASHBOARD:
    case ARAHIN_SIGNAL_PREV_SCREEN:
        /* Opening offline/standalone from Standby uses hold-to-activate bezel ring instead of swipe. */
        break;
    case ARAHIN_SIGNAL_CYCLE_THEME:
        action_cycle_theme(evt->param1, evt->param2);
        break;
    case ARAHIN_SIGNAL_RECENTER_GPS:
        hud_ui_standby_toggle_qr();
        break;
    case ARAHIN_SIGNAL_STEP_BRIGHTNESS:
        action_step_brightness(evt->param1, evt->param2);
        break;
    default:
        break;
    }
}

static void handle_input_event(const arahin_input_event_t *evt)
{
    if (ota_mgr_is_active()) {
        note_activity();
        return;
    }

    switch (evt->type) {
    case INPUT_EVT_SIGNAL:
        if (s_display_sleeping) {
            /* Consume first tap/press purely to wake the display cleanly */
            note_activity();
            break;
        }
        note_activity();
        switch (hud_ui_get_screen()) {
        case HUD_SCREEN_NAV:
            handle_nav_input(evt);
            break;
        case HUD_SCREEN_DASH:
            handle_dash_input(evt);
            break;
        case HUD_SCREEN_OPTIONS:
            handle_options_input(evt);
            break;
        case HUD_SCREEN_STANDBY:
            handle_standby_input(evt);
            break;
        default:
            break;
        }
        break;

    case INPUT_EVT_EXPLORE_PAN:
        if (s_display_sleeping) {
            note_activity();
            break;
        }
        note_activity();
        hud_ui_explore_pan((int16_t)evt->param1, (int16_t)evt->param2);
        break;

    case INPUT_EVT_EXPLORE_ZOOM:
        if (s_display_sleeping) {
            note_activity();
            break;
        }
        note_activity();
        hud_ui_explore_set_zoom_norm(evt->param1, evt->param2 != 0U);
        if (evt->param2 == 0U) {
            send_signal_if_connected(ARAHIN_SIGNAL_SET_ZOOM, hud_ui_get_scale_100(), 0U);
        }
        break;

    case INPUT_EVT_HOLD_PROGRESS:
        if (s_display_sleeping) {
            note_activity();
            break;
        }
        note_activity();
        if (hud_ui_get_screen() == HUD_SCREEN_STANDBY) {
            if (evt->param2 == 1U) {
                hud_ui_edge_set_progress(evt->param1, HUD_EDGE_COLOR_GREEN);
            } else if (evt->param2 == 0U) {
                hud_ui_edge_set_progress(0U, HUD_EDGE_COLOR_GREEN);
            } else if (evt->param2 == 2U) {
                hud_ui_edge_set_progress(0U, HUD_EDGE_COLOR_GREEN);
                hud_ui_edge_flash(HUD_EDGE_COLOR_GREEN);
                hud_ui_next_screen(1);
                sync_hold_armed();
            }
        } else if (evt->param2 == 1U) {
            hud_ui_edge_set_progress(evt->param1, HUD_EDGE_COLOR_AMBER);
        } else if (evt->param2 == 0U) {
            hud_ui_edge_set_progress(0U, HUD_EDGE_COLOR_AMBER);
        } else if (evt->param2 == 2U) {
            hud_ui_edge_set_progress(0U, HUD_EDGE_COLOR_AMBER);
            gps_hal_fix_t gfix;
            if (ble_arahin_is_connected()) {
                send_signal_if_connected(ARAHIN_SIGNAL_REROUTE_REQ, 0U, 0U);
                hud_ui_show_toast("REROUTING...");
            } else if (gps_hal_get_fix(&gfix)) {
                (void)route_reroute_request(gfix.lat_e7, gfix.lng_e7,
                                            s_last_rejoin_lat, s_last_rejoin_lng,
                                            s_last_rejoin_idx);
                hud_ui_show_toast("REROUTING...");
            }
        }
        break;

    case INPUT_EVT_SLEEP_REQ:
        if (s_display_sleeping) {
            note_activity();
        } else {
            enter_display_sleep("boot long-press");
        }
        break;

    case INPUT_EVT_WAKE_REQ:
        note_activity();
        s_app_state = (ble_arahin_is_connected() && s_ble_session_ready)
            ? APP_STATE_NAV_ACTIVE
            : APP_STATE_STANDBY;
        break;

    default:
        break;
    }
}

void app_main(void)
{
    /* 1. Early power latch */
    power_mgr_early_init();

    /* 2. NVS initialization (required before NimBLE) */
    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    ESP_ERROR_CHECK(ret);

    /* 3. Power manager & battery ADC */
    ESP_ERROR_CHECK(power_mgr_init());

    /* 4. Display HAL & LVGL port */
    display_hal_init();
    lv_display_t *disp = display_hal_get_lv_disp();
    if (disp == NULL) {
        ESP_LOGE(TAG, "Display initialization returned NULL lv_display_t");
        return;
    }

    /* 5. Light-sleep GPIO wakeup pins */
    board_light_sleep_pins_init();

    /* 5b. Offline tile map store (initialized before HUD & BLE so HW capabilities report readiness) */
    esp_err_t map_err = map_store_init();
    if (map_err != ESP_OK) {
        ESP_LOGW(TAG, "map_store_init returned %s (continuing without map storage)",
                 esp_err_to_name(map_err));
    }
    (void)route_store_init();
    (void)trip_store_init();
    (void)route_reroute_init();

    /* 6. Resolution-independent HUD UI */
    ESP_ERROR_CHECK(hud_ui_init(disp));
    hud_ui_sync_hw_values(s_brightness_pct, s_rot_idx);
    /* Wait briefly for LVGL to flush the initial black frame before turning panel brightness on */
    vTaskDelay(pdMS_TO_TICKS(30));
    (void)display_hal_set_brightness(s_brightness_pct);

    /* 7. Static bounded queues */
    s_ble_queue = xQueueCreateStatic(
        ARAHIN_BLE_EVENT_QUEUE_DEPTH,
        sizeof(arahin_ble_event_t),
        s_ble_queue_storage,
        &s_ble_queue_struct
    );
    s_input_queue = xQueueCreateStatic(
        INPUT_EVENT_QUEUE_DEPTH,
        sizeof(arahin_input_event_t),
        s_input_queue_storage,
        &s_input_queue_struct
    );
    configASSERT(s_ble_queue != NULL && s_input_queue != NULL);

    QueueSetHandle_t qset = xQueueCreateSet(INPUT_EVENT_QUEUE_DEPTH + ARAHIN_BLE_EVENT_QUEUE_DEPTH);
    configASSERT(qset != NULL);
    configASSERT(xQueueAddToSet(s_input_queue, qset) == pdPASS);
    configASSERT(xQueueAddToSet(s_ble_queue, qset) == pdPASS);

    /* 8. Input HAL, IMU HAL, BLE GATT server & Wireless OTA manager */
    input_hal_init(s_input_queue);
#if BOARD_HAS_IMU
    esp_err_t imu_ret = imu_hal_init(input_hal_get_touch_i2c_bus());
    if (imu_ret != ESP_OK) {
        ESP_LOGW(TAG, "imu_hal_init returned %s (continuing without IMU)",
                 esp_err_to_name(imu_ret));
    }
#endif
#if BOARD_HAS_GPS
    esp_err_t gps_ret = gps_hal_init(input_hal_get_touch_i2c_bus());
    if (gps_ret != ESP_OK && gps_ret != ESP_ERR_NOT_FOUND) {
        ESP_LOGW(TAG, "gps_hal_init returned %s (continuing without GPS)",
                 esp_err_to_name(gps_ret));
    }
#endif
    sync_input_mode_for_screen();
    ESP_ERROR_CHECK(ble_arahin_init(s_ble_queue));
    ESP_ERROR_CHECK(ota_mgr_init());

    /* 9. Confirm running firmware image valid to cancel OTA rollback */
    esp_err_t ota_valid_err = esp_ota_mark_app_valid_cancel_rollback();
    if (ota_valid_err == ESP_OK) {
        ESP_LOGI(TAG, "OTA image marked valid (rollback cancelled)");
    } else {
        ESP_LOGW(TAG, "esp_ota_mark_app_valid_cancel_rollback returned %s",
                 esp_err_to_name(ota_valid_err));
    }

    ESP_LOGI(TAG, "Arahin firmware ready (%s, wake=%d)",
             BOARD_NAME, (int)power_mgr_get_wakeup_cause());

    /* 10. Optional dev telemetry over USB Serial/JTAG (no-op unless CONFIG_ARAHIN_DEV_METRICS) */
    dev_metrics_init();

    TickType_t last_telemetry_tick = xTaskGetTickCount();
    s_last_activity_tick = last_telemetry_tick;
    const TickType_t telemetry_period_ticks = pdMS_TO_TICKS(TELEMETRY_INTERVAL_MS);

    /* Raise app_main above input/I2C & LVGL tasks (2..4) to prevent lock priority inversion */
    vTaskPrioritySet(NULL, 5);

    /* Single deterministic FSM dispatch loop */
    for (;;) {
        uint32_t wait_ms = (imu_hal_is_ready() && !s_display_sleeping &&
                            hud_ui_get_screen() == HUD_SCREEN_NAV)
            ? 25U
            : LOOP_POLL_MS;
        QueueSetMemberHandle_t active = xQueueSelectFromSet(qset, pdMS_TO_TICKS(wait_ms));
        if (active != NULL) {
            bool has_nav_update = false;
            bool has_explore_pan = false;
            int32_t pan_dx = 0;
            int32_t pan_dy = 0;
            bool has_explore_zoom = false;
            uint16_t zoom_norm = 0U;
            bool zoom_released = false;
            bool has_hold_progress = false;
            uint16_t hold_progress_permille = 0U;

            do {
                if (active == s_input_queue) {
                    if (xQueueReceive(s_input_queue, &s_input_evt, 0) == pdTRUE) {
                        if (s_input_evt.type == INPUT_EVT_EXPLORE_PAN) {
                            has_explore_pan = true;
                            pan_dx += (int32_t)(int16_t)s_input_evt.param1;
                            pan_dy += (int32_t)(int16_t)s_input_evt.param2;
                        } else if (s_input_evt.type == INPUT_EVT_EXPLORE_ZOOM) {
                            has_explore_zoom = true;
                            zoom_norm = s_input_evt.param1;
                            if (s_input_evt.param2 == 0U) {
                                zoom_released = true;
                            }
                        } else if (s_input_evt.type == INPUT_EVT_HOLD_PROGRESS &&
                                   s_input_evt.param2 == 1U) {
                            has_hold_progress = true;
                            hold_progress_permille = s_input_evt.param1;
                        } else {
                            if (has_explore_pan) {
                                flush_pending_explore_pan(pan_dx, pan_dy);
                                has_explore_pan = false;
                                pan_dx = 0;
                                pan_dy = 0;
                            }
                            if (has_explore_zoom) {
                                flush_pending_explore_zoom(zoom_norm, zoom_released);
                                has_explore_zoom = false;
                                zoom_released = false;
                            }
                            has_hold_progress = false;
                            handle_input_event(&s_input_evt);
                        }
                    }
                } else if (active == s_ble_queue) {
                    if (xQueueReceive(s_ble_queue, &s_ble_evt, 0) == pdTRUE) {
                        if (s_ble_evt.type == ARAHIN_BLE_EVT_NAV_UPDATE) {
                            has_nav_update = true;
                        } else {
                            if (has_nav_update) {
                                process_pending_nav_update();
                                has_nav_update = false;
                            }
                            handle_ble_event(&s_ble_evt);
                        }
                    }
                }
            } while ((active = xQueueSelectFromSet(qset, 0)) != NULL);

            if (has_explore_pan) {
                flush_pending_explore_pan(pan_dx, pan_dy);
            }
            if (has_explore_zoom) {
                flush_pending_explore_zoom(zoom_norm, zoom_released);
            }
            if (has_hold_progress) {
                hud_ui_edge_set_progress(hold_progress_permille, HUD_EDGE_COLOR_AMBER);
            }
            if (has_nav_update) {
                process_pending_nav_update();
            }
        }

        if (ota_mgr_is_active()) {
            note_activity();
        }

        if (imu_hal_take_motion_wake() || (!s_display_sleeping && imu_hal_is_moving())) {
            note_activity();
        }

        gps_hal_fix_t gfix;
        if (gps_hal_get_fix(&gfix) && (gfix.fix_seq != s_last_gps_fix_seq)) {
            s_last_gps_fix_seq = gfix.fix_seq;
            uint32_t utc_sec = (uint32_t)gfix.utc_hour * 3600U +
                               (uint32_t)gfix.utc_min * 60U +
                               (uint32_t)gfix.utc_sec;
            trip_store_feed_fix(gfix.lat_e7, gfix.lng_e7, gfix.speed_kmh_x10,
                                utc_sec, gfix.has_time);
            hud_ui_set_recording((uint8_t)trip_store_get_rec_state());
            int64_t now_us = esp_timer_get_time();
            bool phone_connected = ble_arahin_is_connected() && s_ble_session_ready;
            bool phone_stale = !phone_connected || ((now_us - s_last_phone_pose_us) > 4000000LL);
            bool use_onboard = phone_stale || (gfix.is_strong_fix && !s_phone_sim_active);

            if (use_onboard && !ota_mgr_is_active()) {
                if (gfix.speed_kmh_x10 >= 30U) {
                    note_activity();
                }

                imu_hal_feed_gps(gfix.heading_deg, gfix.speed_kmh_x10);
                uint16_t gps_fused = 0U;
                uint16_t heading = imu_hal_get_fused_heading(&gps_fused)
                    ? gps_fused
                    : gfix.heading_deg;

                if (!phone_connected &&
                    hud_ui_get_screen() == HUD_SCREEN_STANDBY &&
                    (gfix.speed_kmh_x10 >= 50U || map_store_is_ready())) {
                    hud_ui_set_screen(HUD_SCREEN_NAV);
                    sync_input_mode_for_screen();
                }

                if (!s_display_sleeping) {
                    arahin_map_pose_t pose = {
                        .lat_e7 = gfix.lat_e7,
                        .lng_e7 = gfix.lng_e7,
                        .heading_deg = heading,
                        .scale_px_per_100m = hud_ui_get_scale_100(),
                        .flags = map_store_is_ready() ? ARAHIN_MAP_FLAG_FLAT_MAP : 0U,
                    };
                    s_last_imu_heading_deg = heading;
                    hud_ui_update_map_pose(&pose);
                }

                if (phone_stale) {
                    if (s_has_prev_gps && gfix.speed_kmh_x10 >= 30U) {
                        double lat_rad = ((double)gfix.lat_e7 * 1e-7) * 0.017453292519943295;
                        double dx = ((double)(gfix.lng_e7 - s_prev_gps_lng_e7) * 1e-7) *
                                    111320.0 * cos(lat_rad);
                        double dy = ((double)(gfix.lat_e7 - s_prev_gps_lat_e7) * 1e-7) *
                                    111320.0;
                        float step_m = sqrtf((float)((dx * dx) + (dy * dy)));
                        if (step_m < 250.0f) {
                            s_standalone_trip_m += (uint32_t)(step_m + 0.5f);
                        }
                    }

                    if (s_has_prev_gps && (now_us > s_prev_gps_us)) {
                        int64_t dt_us = now_us - s_prev_gps_us;
                        if (dt_us <= 10000000LL) {
                            s_standalone_elapsed_us += dt_us;
                            s_standalone_elapsed_s = (uint32_t)(s_standalone_elapsed_us / 1000000LL);
                        }
                    }

                    arahin_telemetry_sync_t tel = {
                        .phone_batt = 0U,
                        .hud_batt = estimate_battery_pct(),
                        .speed_kmh_x10 = gfix.speed_kmh_x10,
                        .trip_dist_m = s_standalone_trip_m,
                        .elapsed_s = s_standalone_elapsed_s,
                        .accu_volts_x10 = 0U,
                        .clock_hour = 0U,
                        .clock_min = 0U,
                        .has_clock = false,
                    };
                    if (gfix.has_time) {
                        int32_t utc_min = ((int32_t)gfix.utc_hour * 60) + (int32_t)gfix.utc_min;
                        int32_t offset_min = s_has_tz_offset ? (int32_t)s_tz_offset_min : 0;
                        int32_t local_min = (utc_min + offset_min) % 1440;
                        if (local_min < 0) {
                            local_min += 1440;
                        }
                        tel.clock_hour = (uint8_t)(local_min / 60);
                        tel.clock_min = (uint8_t)(local_min % 60);
                        tel.has_clock = true;
                    }
                    hud_ui_update_telemetry(&tel);
                }

                s_prev_gps_lat_e7 = gfix.lat_e7;
                s_prev_gps_lng_e7 = gfix.lng_e7;
                s_prev_gps_us = now_us;
                s_has_prev_gps = true;

                if (!phone_connected && route_store_has_nav_route()) {
                    float dist_m = 0.0f;
                    float route_bearing_deg = 0.0f;
                    if (route_store_nearest_distance_and_bearing(gfix.lat_e7, gfix.lng_e7,
                                                                 &dist_m, &route_bearing_deg)) {
                        float off_route_thresh_m = 35.0f;
                        if (gfix.speed_kmh_x10 >= 100U) {
                            float hdiff = fabsf((float)heading - route_bearing_deg);
                            if (hdiff > 180.0f) {
                                hdiff = 360.0f - hdiff;
                            }
                            if (hdiff >= 25.0f) {
                                off_route_thresh_m = 20.0f;
                            }
                        }
                        if (dist_m > off_route_thresh_m) {
                            if (s_off_route_streak < 255U) {
                                s_off_route_streak++;
                            }
                            int32_t tlat = 0;
                            int32_t tlng = 0;
                            uint16_t rejoin_idx = 0U;
                            bool is_before_start = false;
                            if (s_off_route_streak >= 3U &&
                                route_store_eval_off_route(gfix.lat_e7, gfix.lng_e7, NULL,
                                                           &tlat, &tlng, &rejoin_idx, &is_before_start)) {
                                s_last_rejoin_lat = tlat;
                                s_last_rejoin_lng = tlng;
                                s_last_rejoin_idx = rejoin_idx;
                                s_last_is_before_start = is_before_start;
                                s_last_off_route_dist_m = (uint32_t)dist_m;
                                if (s_auto_reroute) {
                                    if (!route_reroute_is_busy()) {
                                        (void)route_reroute_request(gfix.lat_e7, gfix.lng_e7,
                                                                    tlat, tlng, rejoin_idx);
                                    }
                                    input_hal_set_hold_reroute_armed(false);
                                } else {
                                    if (!s_off_route_active) {
                                        hud_ui_edge_flash(HUD_EDGE_COLOR_AMBER);
                                        hud_ui_show_toast(is_before_start ? "TO START" : "OFF ROUTE");
                                    }
                                    s_off_route_active = true;
                                    hud_ui_set_off_route(true, is_before_start, s_last_off_route_dist_m);
                                    input_hal_set_hold_reroute_armed(hud_ui_get_screen() == HUD_SCREEN_NAV);
                                }
                            }
                        } else if (dist_m <= 30.0f) {
                            s_off_route_streak = 0U;
                            s_off_route_active = false;
                            s_last_off_route_dist_m = 0U;
                            input_hal_set_hold_reroute_armed(false);
                            hud_ui_set_off_route(false, false, 0U);
                        }
                    }
                }
            }
        }

        reroute_result_t rr = route_reroute_take_result();
        if (rr == REROUTE_RES_OK) {
            hud_ui_on_route_updated();
            s_off_route_streak = 0U;
            s_off_route_active = false;
            s_last_off_route_dist_m = 0U;
            input_hal_set_hold_reroute_armed(false);
            hud_ui_set_off_route(false, false, 0U);
            hud_ui_edge_flash(HUD_EDGE_COLOR_GREEN);
            hud_ui_show_toast("REROUTED");
        } else if (rr == REROUTE_RES_NO_TILES || rr == REROUTE_RES_NO_PATH) {
            hud_ui_set_off_route(true, s_last_is_before_start, s_last_off_route_dist_m);
            hud_ui_edge_flash(HUD_EDGE_COLOR_AMBER);
        }

        trip_store_tick_idle();

        uint16_t fused = 0U;
        if (!s_display_sleeping && !ota_mgr_is_active() &&
            imu_hal_get_fused_heading(&fused) && (fused != s_last_imu_heading_deg)) {
            s_last_imu_heading_deg = fused;
            hud_ui_update_imu_heading(fused);
        }

        bool explore_now = (hud_ui_get_screen() == HUD_SCREEN_NAV && hud_ui_is_look_ahead_active());
        if (explore_now != s_last_explore_input) {
            s_last_explore_input = explore_now;
            if (explore_now) {
                sync_explore_zoom_norm();
            }
            input_hal_set_explore_mode(explore_now);
        }
        sync_hold_armed();

        TickType_t now = xTaskGetTickCount();
        bool connected = ble_arahin_is_connected();

        uint32_t idle_ms = (uint32_t)((now - s_last_activity_tick) * portTICK_PERIOD_MS);

        if (connected) {
            if (!s_display_sleeping && idle_ms >= IDLE_SLEEP_CONN_MS) {
                enter_display_sleep("connected parked idle 5m");
            } else if (!s_is_dimmed && !s_display_sleeping && idle_ms >= IDLE_DIM_CONN_MS) {
                s_is_dimmed = true;
                display_hal_set_brightness(IDLE_DIM_BRIGHTNESS_PCT);
                hud_ui_set_dimmed(true);
                ESP_LOGI(TAG, "Parked idle 2m -> dimmed to %u%%", (unsigned)IDLE_DIM_BRIGHTNESS_PCT);
            }
        } else {
            if (!s_display_sleeping && idle_ms >= IDLE_SLEEP_DISCONN_MS) {
                enter_display_sleep("standby idle 30s");
            } else if (!s_is_dimmed && !s_display_sleeping && idle_ms >= IDLE_DIM_DISCONN_MS) {
                s_is_dimmed = true;
                display_hal_set_brightness(IDLE_DIM_BRIGHTNESS_PCT);
                hud_ui_set_dimmed(true);
                ESP_LOGI(TAG, "Standby idle 15s -> dimmed to %u%%", (unsigned)IDLE_DIM_BRIGHTNESS_PCT);
            }
        }

        if ((now - last_telemetry_tick) >= telemetry_period_ticks) {
            last_telemetry_tick = now;
            send_telemetry_if_connected();
        }
    }
}
