#include "ble_arahin.h"

#include <string.h>

typedef struct {
    uint8_t token;
    const char *prefix;
    size_t prefix_len;
} arahin_prefix_entry_t;

static const arahin_prefix_entry_t s_prefix_table[] = {
    { ARAHIN_PREFIX_TOKEN_JL,    "Jl. ",   4U },
    { ARAHIN_PREFIX_TOKEN_JALAN, "Jalan ", 6U },
    { ARAHIN_PREFIX_TOKEN_ST,    "St ",    3U },
    { ARAHIN_PREFIX_TOKEN_AVE,   "Ave ",   4U },
    { ARAHIN_PREFIX_TOKEN_RD,    "Rd ",    3U },
    { ARAHIN_PREFIX_TOKEN_GG,    "Gg. ",   4U },
    { ARAHIN_PREFIX_TOKEN_BLVD,  "Blvd ",  5U },
    { ARAHIN_PREFIX_TOKEN_TOL,   "Tol ",   4U },
};

static const arahin_prefix_entry_t *find_prefix_token(uint8_t token)
{
    for (size_t i = 0; i < (sizeof(s_prefix_table) / sizeof(s_prefix_table[0])); i++) {
        if (s_prefix_table[i].token == token) {
            return &s_prefix_table[i];
        }
    }
    return NULL;
}

static uint8_t clamp_u8_from_i32(int32_t v)
{
    if (v < 0) {
        return 0U;
    }
    if (v > 255) {
        return 255U;
    }
    return (uint8_t)v;
}

static bool s_vector_compressed = false;

void arahin_proto_set_vector_compressed(bool compressed)
{
    s_vector_compressed = compressed;
}

bool arahin_proto_decode_vector(const uint8_t *data, size_t len, arahin_vector_state_t *out)
{
    if (out == NULL || (data == NULL && len > 0U)) {
        return false;
    }

    if (len == 0U) {
        out->count = 0U;
        return true;
    }

    if (len < 2U) {
        return false;
    }

    if (!s_vector_compressed) {
        /* Raw absolute [x0, y0, x1, y1, ...] coordinate pairs (ignore trailing odd byte) */
        size_t point_count = len / 2U;
        if (point_count > ARAHIN_MAX_VECTOR_POINTS) {
            point_count = ARAHIN_MAX_VECTOR_POINTS;
        }
        for (size_t i = 0U; i < point_count; i++) {
            out->points[i].x = data[i * 2U];
            out->points[i].y = data[i * 2U + 1U];
        }
        out->count = (uint8_t)point_count;
        return true;
    }

    /* 4-bit nibble relative delta encoding (2B anchor + 1B/point, bleCompression == true) */
    size_t point_count = 1U + (len - 2U);
    if (point_count > ARAHIN_MAX_VECTOR_POINTS) {
        point_count = ARAHIN_MAX_VECTOR_POINTS;
    }

    int32_t cur_x = (int32_t)data[0];
    int32_t cur_y = (int32_t)data[1];

    out->points[0].x = (uint8_t)cur_x;
    out->points[0].y = (uint8_t)cur_y;

    for (size_t i = 1U; i < point_count; i++) {
        uint8_t b = data[1U + i];
        int32_t dx = (int32_t)((b >> 4) & 0x0FU) - 8;
        int32_t dy = (int32_t)(b & 0x0FU) - 8;

        cur_x = (int32_t)clamp_u8_from_i32(cur_x + dx);
        cur_y = (int32_t)clamp_u8_from_i32(cur_y + dy);

        out->points[i].x = (uint8_t)cur_x;
        out->points[i].y = (uint8_t)cur_y;
    }

    out->count = (uint8_t)point_count;
    return true;
}

bool arahin_proto_decode_intersections(const uint8_t *data, size_t len, arahin_intersection_state_t *out)
{
    if (out == NULL || (data == NULL && len > 0U)) {
        return false;
    }

    if (len == 0U) {
        out->count = 0U;
        return true;
    }

    if ((len % 4U) != 0U) {
        return false;
    }

    size_t branch_count = len / 4U;
    if (branch_count > ARAHIN_MAX_INTERSECTIONS) {
        branch_count = ARAHIN_MAX_INTERSECTIONS;
    }

    for (size_t i = 0U; i < branch_count; i++) {
        size_t off = i * 4U;
        out->segments[i].x1 = data[off];
        out->segments[i].y1 = data[off + 1U];
        out->segments[i].x2 = data[off + 2U];
        out->segments[i].y2 = data[off + 3U];
    }

    out->count = (uint8_t)branch_count;
    return true;
}

size_t arahin_proto_detokenize_road_name(const uint8_t *data, size_t len, char *out_buf, size_t out_buf_size)
{
    if (out_buf == NULL || out_buf_size == 0U) {
        return 0U;
    }

    out_buf[0] = '\0';
    if (data == NULL || len == 0U) {
        return 0U;
    }

    size_t written = 0U;
    size_t src_off = 0U;
    const size_t max_chars = out_buf_size - 1U;

    const arahin_prefix_entry_t *entry = find_prefix_token(data[0]);
    if (entry != NULL) {
        size_t copy_prefix = entry->prefix_len;
        if (copy_prefix > max_chars) {
            copy_prefix = max_chars;
        }
        memcpy(out_buf, entry->prefix, copy_prefix);
        written += copy_prefix;
        src_off = 1U;
    }

    if (src_off < len && written < max_chars) {
        size_t rem = len - src_off;
        size_t avail = max_chars - written;
        size_t copy_rem = (rem < avail) ? rem : avail;
        memcpy(out_buf + written, data + src_off, copy_rem);
        written += copy_rem;
    }

    out_buf[written] = '\0';
    return written;
}

bool arahin_proto_decode_tbt_delta(const uint8_t *data, size_t len, arahin_tbt_state_t *state)
{
    if (data == NULL || state == NULL || len == 0U) {
        return false;
    }

    /* Guidance cleared sentinel: [0x00] */
    if (len == 1U && data[0] == 0x00U) {
        memset(state, 0, sizeof(*state));
        return true;
    }

    uint8_t flags = data[0];
    if (flags == 0U) {
        return false;
    }

    size_t off = 1U;

    uint8_t opcode = (flags & ARAHIN_TBT_FLAG_FULL_SYNC) ? 0U : state->opcode;
    uint16_t distance_m = (flags & ARAHIN_TBT_FLAG_FULL_SYNC) ? 0U : state->distance_m;
    uint8_t lane_bitmask = (flags & ARAHIN_TBT_FLAG_FULL_SYNC) ? 0U : state->lane_bitmask;
    const uint8_t *name_ptr = NULL;
    uint8_t name_len = 0U;

    if (flags & ARAHIN_TBT_FLAG_HAS_OPCODE) {
        if (off + 1U > len) {
            return false;
        }
        opcode = data[off++];
    }

    if (flags & ARAHIN_TBT_FLAG_HAS_DISTANCE) {
        if (flags & ARAHIN_TBT_FLAG_HAS_DIST_8BIT) {
            if (off + 1U > len) {
                return false;
            }
            distance_m = data[off++];
        } else {
            if (off + 2U > len) {
                return false;
            }
            distance_m = (uint16_t)(((uint16_t)data[off] << 8) | data[off + 1U]);
            off += 2U;
        }
    }

    if (flags & ARAHIN_TBT_FLAG_HAS_LANES) {
        if (off + 1U > len) {
            return false;
        }
        lane_bitmask = data[off++];
    }

    if (flags & ARAHIN_TBT_FLAG_HAS_ROAD_NAME) {
        if (off + 1U > len) {
            return false;
        }
        name_len = data[off++];
        if (off + name_len > len) {
            return false;
        }
        name_ptr = data + off;
    }

    /* Commit validated fields */
    state->active = true;
    state->opcode = opcode;
    state->distance_m = distance_m;
    state->lane_bitmask = lane_bitmask;
    state->last_flags = flags;

    if (flags & ARAHIN_TBT_FLAG_HAS_ROAD_NAME) {
        arahin_proto_detokenize_road_name(name_ptr, name_len, state->road_name, sizeof(state->road_name));
    } else if (flags & ARAHIN_TBT_FLAG_FULL_SYNC) {
        state->road_name[0] = '\0';
    }

    return true;
}

bool arahin_proto_decode_combined(const uint8_t *data, size_t len, arahin_nav_state_t *nav_state, uint8_t *out_updated_mask)
{
    if (data == NULL || nav_state == NULL || len < 3U) {
        return false;
    }

    uint8_t len_a = data[0];
    uint8_t len_b = data[1];
    uint8_t len_c = data[2];

    size_t expected_min = 3U + (size_t)len_a + (size_t)len_b + (size_t)len_c;
    if (len < expected_min) {
        return false;
    }

    const uint8_t *sec_a = data + 3U;
    const uint8_t *sec_b = sec_a + len_a;
    const uint8_t *sec_c = sec_b + len_b;

    /* Validate all present sections before mutating nav_state */
    arahin_vector_state_t tmp_vec;
    arahin_intersection_state_t tmp_int;
    arahin_tbt_state_t tmp_tbt = nav_state->tbt;

    uint8_t updated = 0U;

    const bool is_route_clear = (len_a == 0U && len_b == 0U &&
                                 ((len_c == 1U && sec_c[0] == 0x00U) || len_c == 0U));

    if (len_a > 0U) {
        if (!arahin_proto_decode_vector(sec_a, len_a, &tmp_vec)) {
            return false;
        }
        updated |= ARAHIN_UPDATE_VECTOR;
    } else if (is_route_clear) {
        memset(&tmp_vec, 0, sizeof(tmp_vec));
        updated |= ARAHIN_UPDATE_VECTOR;
    }

    if (len_b > 0U) {
        if (!arahin_proto_decode_intersections(sec_b, len_b, &tmp_int)) {
            return false;
        }
        updated |= ARAHIN_UPDATE_INTERSECTIONS;
    } else if (len_a > 0U || is_route_clear) {
        /* Active road frame with 0 branches, or explicit route clear, clears prior branches */
        memset(&tmp_int, 0, sizeof(tmp_int));
        updated |= ARAHIN_UPDATE_INTERSECTIONS;
    }

    if (len_c > 0U) {
        if (!arahin_proto_decode_tbt_delta(sec_c, len_c, &tmp_tbt)) {
            return false;
        }
        updated |= ARAHIN_UPDATE_TBT;
    } else if (is_route_clear) {
        memset(&tmp_tbt, 0, sizeof(tmp_tbt));
        updated |= ARAHIN_UPDATE_TBT;
    }

    if (updated & ARAHIN_UPDATE_VECTOR) {
        nav_state->vector = tmp_vec;
    }
    if (updated & ARAHIN_UPDATE_INTERSECTIONS) {
        nav_state->intersections = tmp_int;
    }
    if (updated & ARAHIN_UPDATE_TBT) {
        nav_state->tbt = tmp_tbt;
    }

    if (out_updated_mask != NULL) {
        *out_updated_mask = updated;
    }

    return true;
}

bool arahin_proto_decode_control(const uint8_t *data, size_t len, arahin_control_cmd_t *out_cmd)
{
    if (data == NULL || out_cmd == NULL || len < 3U || data[0] != ARAHIN_PKT_CONTROL_CMD) {
        return false;
    }

    memset(out_cmd, 0, sizeof(*out_cmd));
    uint8_t op = data[1];
    out_cmd->opcode = op;

    switch (op) {
        case ARAHIN_CTRL_OP_BRIGHTNESS:
            out_cmd->brightness_pct = (data[2] > 100U) ? 100U : data[2];
            return true;

        case ARAHIN_CTRL_OP_THEME:
            out_cmd->theme_id = data[2];
            return true;

        case ARAHIN_CTRL_OP_ROAD_WIDTH:
            if (data[2] < 1U) {
                out_cmd->road_width_px = 1U;
            } else if (data[2] > 30U) {
                out_cmd->road_width_px = 30U;
            } else {
                out_cmd->road_width_px = data[2];
            }
            return true;

        case ARAHIN_CTRL_OP_SCREEN_GEOM:
            if (len < 9U) {
                return false;
            }
            out_cmd->geometry.shape = data[2];
            out_cmd->geometry.width = (uint16_t)(((uint16_t)data[3] << 8) | data[4]);
            out_cmd->geometry.height = (uint16_t)(((uint16_t)data[5] << 8) | data[6]);
            out_cmd->geometry.diameter = (uint16_t)(((uint16_t)data[7] << 8) | data[8]);
            return true;

        case ARAHIN_CTRL_OP_HUD_VIEW:
            if (len < 7U) {
                return false;
            }
            if (data[2] < 60U) {
                out_cmd->hud_view.rider_y_240 = 60U;
            } else if (data[2] > 200U) {
                out_cmd->hud_view.rider_y_240 = 200U;
            } else {
                out_cmd->hud_view.rider_y_240 = data[2];
            }
            if (data[3] < 6U) {
                out_cmd->hud_view.arrow_size_px = 6U;
            } else if (data[3] > 28U) {
                out_cmd->hud_view.arrow_size_px = 28U;
            } else {
                out_cmd->hud_view.arrow_size_px = data[3];
            }
            out_cmd->hud_view.flags = data[4];
            out_cmd->hud_view.heading_deg =
                (uint16_t)((((uint16_t)data[5] << 8) | data[6]) % 360U);
            if (len >= 8U) {
                out_cmd->hud_view.tilt_deg = (data[7] > 65U) ? 65U : data[7];
            } else {
                out_cmd->hud_view.tilt_deg =
                    ((out_cmd->hud_view.flags & 0x08U) != 0U) ? 45U : 0U;
            }
            return true;

        case ARAHIN_CTRL_OP_TELEMETRY_SYNC:
            if (len < 16U) {
                return false;
            }
            out_cmd->telemetry.phone_batt = data[2];
            out_cmd->telemetry.hud_batt = data[3];
            out_cmd->telemetry.speed_kmh_x10 = (uint16_t)(((uint16_t)data[4] << 8) | data[5]);
            out_cmd->telemetry.trip_dist_m = ((uint32_t)data[6] << 24) |
                                             ((uint32_t)data[7] << 16) |
                                             ((uint32_t)data[8] << 8) |
                                             (uint32_t)data[9];
            out_cmd->telemetry.elapsed_s = ((uint32_t)data[10] << 24) |
                                           ((uint32_t)data[11] << 16) |
                                           ((uint32_t)data[12] << 8) |
                                           (uint32_t)data[13];
            out_cmd->telemetry.accu_volts_x10 = (uint16_t)(((uint16_t)data[14] << 8) | data[15]);
            if (len >= 18U) {
                out_cmd->telemetry.clock_hour = data[16];
                out_cmd->telemetry.clock_min = data[17];
                out_cmd->telemetry.has_clock = true;
            }
            return true;

        case ARAHIN_CTRL_OP_MODE_STATE:
            if (len < 8U) {
                return false;
            }
            out_cmd->mode_state.dashboard_mode = data[2];
            out_cmd->mode_state.nav_mode = data[3];
            out_cmd->mode_state.dest_bearing_deg = (uint16_t)(((uint16_t)data[4] << 8) | data[5]);
            out_cmd->mode_state.dest_dist_m = (uint16_t)(((uint16_t)data[6] << 8) | data[7]);
            out_cmd->mode_state.dest_name[0] = '\0';
            if (len >= 9U) {
                uint8_t nlen = data[8];
                if ((size_t)nlen > (len - 9U)) {
                    nlen = (uint8_t)(len - 9U);
                }
                if (nlen >= sizeof(out_cmd->mode_state.dest_name)) {
                    nlen = (uint8_t)(sizeof(out_cmd->mode_state.dest_name) - 1U);
                }
                if (nlen > 0U) {
                    memcpy(out_cmd->mode_state.dest_name, data + 9U, nlen);
                    out_cmd->mode_state.dest_name[nlen] = '\0';
                }
            }
            return true;

        default:
            return false;
    }
}

size_t arahin_proto_encode_hw_descriptor(uint8_t hw_type, uint16_t width, uint16_t height,
                                         uint8_t fw_maj, uint8_t fw_min, uint8_t fw_pat,
                                         uint8_t cap_flags, uint8_t out_buf[11])
{
    if (out_buf == NULL) {
        return 0U;
    }

    out_buf[0] = ARAHIN_PKT_HW_DESCRIPTOR;
    out_buf[1] = hw_type;
    out_buf[2] = (uint8_t)((width >> 8) & 0xFFU);
    out_buf[3] = (uint8_t)(width & 0xFFU);
    out_buf[4] = (uint8_t)((height >> 8) & 0xFFU);
    out_buf[5] = (uint8_t)(height & 0xFFU);
    out_buf[6] = ARAHIN_BLE_PROTOCOL_VERSION;
    out_buf[7] = fw_maj;
    out_buf[8] = fw_min;
    out_buf[9] = fw_pat;
    out_buf[10] = cap_flags;
    return 11U;
}

size_t arahin_proto_encode_signal(uint8_t signal, uint16_t p1, uint16_t p2, uint8_t out_buf[6])
{
    if (out_buf == NULL) {
        return 0U;
    }

    out_buf[0] = ARAHIN_PKT_KILAS_SIGNAL;
    out_buf[1] = signal;
    out_buf[2] = (uint8_t)((p1 >> 8) & 0xFFU);
    out_buf[3] = (uint8_t)(p1 & 0xFFU);
    out_buf[4] = (uint8_t)((p2 >> 8) & 0xFFU);
    out_buf[5] = (uint8_t)(p2 & 0xFFU);
    return 6U;
}

size_t arahin_proto_encode_telemetry(uint8_t batt_pct, uint8_t flags, uint8_t out_buf[3])
{
    if (out_buf == NULL) {
        return 0U;
    }

    out_buf[0] = ARAHIN_PKT_TELEMETRY;
    out_buf[1] = batt_pct;
    out_buf[2] = flags;
    return 3U;
}
