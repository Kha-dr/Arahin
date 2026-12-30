#include "route_reroute.h"

#include "board_config.h"

#if defined(CONFIG_SPIRAM) && BOARD_HAS_GPS

#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "map_store.h"
#include "route_store.h"

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#ifndef AKT_FLAG_HAS_ONEWAY
#define AKT_FLAG_HAS_ONEWAY 0x02U
#endif

#define RR_TASK_STACK_BYTES   4096U
#define RR_TASK_PRIO          1
#define RR_COOLDOWN_US        15000000LL

#define RR_MAX_NODES          2048U
#define RR_MAX_EDGES          6144U
#define RR_HASH_SIZE          4096U
#define RR_HASH_MASK          (RR_HASH_SIZE - 1U)
#define RR_MAX_OUT_PTS        128U
#define RR_YIELD_INTERVAL     256U

#define RR_SNAP_RADIUS_M      8.0f
#define RR_LONG_DIST_M        700.0f
#define RR_DEG_TO_RAD         ((float)M_PI / 180.0f)
#define RR_E7_TO_DEG          1e-7f
#define RR_E7_TO_METERS       1.1132e-2f
#define RR_TILE_E7_STEP       50000

static const char *TAG = "route_reroute";

static const float s_tier_mult[3] = { 1.0f, 1.15f, 1.45f };

typedef struct {
    int32_t  from_lat_e7;
    int32_t  from_lng_e7;
    int32_t  to_lat_e7;
    int32_t  to_lng_e7;
    uint16_t rejoin_idx;
} reroute_req_t;

typedef struct {
    int32_t *node_lat;
    int32_t *node_lng;
    int32_t *head_edge;
    int32_t *edge_to;
    int32_t *edge_next;
    float   *edge_cost;
    int32_t *hash_node;
    float   *g_score;
    int32_t *parent;
    uint8_t *closed;
    int32_t *heap_node;
    float   *heap_f;
    int32_t *heap_pos;
    int32_t *rev_nodes;
    int32_t *path_lat;
    int32_t *path_lng;
    uint8_t *tile_buf;
} reroute_ws_t;

static StaticTask_t s_task_tcb;
static StackType_t s_task_stack[RR_TASK_STACK_BYTES];
static TaskHandle_t s_task = NULL;

static StaticSemaphore_t s_req_sem_buf;
static SemaphoreHandle_t s_req_sem = NULL;

static reroute_ws_t s_ws;
static bool s_ready = false;
static reroute_req_t s_req;

static volatile uint8_t s_busy = 0U;
static volatile uint8_t s_pending_result = (uint8_t)REROUTE_RES_NONE;
static int64_t s_last_req_us = 0;

static uint32_t s_node_count = 0U;
static uint32_t s_edge_count = 0U;
static int32_t  s_snap_lat_e7 = 720;
static int32_t  s_snap_lng_e7 = 720;
static float    s_cos_lat = 1.0f;
static uint32_t s_heap_size = 0U;

static inline float compute_cos_lat(int32_t lat_e7)
{
    float c = cosf((float)lat_e7 * RR_E7_TO_DEG * RR_DEG_TO_RAD);
    return (c < 0.01f) ? 0.01f : c;
}

static inline float dist_m_e7(int32_t lat0, int32_t lng0, int32_t lat1, int32_t lng1, float cos_lat)
{
    float east_m = (float)((int64_t)lng1 - (int64_t)lng0) * RR_E7_TO_METERS * cos_lat;
    float north_m = (float)((int64_t)lat1 - (int64_t)lat0) * RR_E7_TO_METERS;
    return sqrtf((east_m * east_m) + (north_m * north_m));
}

static inline int32_t floor_div_i32(int32_t a, int32_t b)
{
    int32_t q = a / b;
    int32_t r = a % b;
    if (r < 0) {
        q -= 1;
    }
    return q;
}

static inline uint32_t hash_cell(int32_t qx, int32_t qy)
{
    uint32_t h = ((uint32_t)qx * 73856093U) ^ ((uint32_t)qy * 19349663U);
    return h & RR_HASH_MASK;
}

static void *psram_alloc_zero(size_t count, size_t elem_size)
{
    return heap_caps_calloc(count, elem_size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
}

static void ws_free(void)
{
    free(s_ws.node_lat);
    free(s_ws.node_lng);
    free(s_ws.head_edge);
    free(s_ws.edge_to);
    free(s_ws.edge_next);
    free(s_ws.edge_cost);
    free(s_ws.hash_node);
    free(s_ws.g_score);
    free(s_ws.parent);
    free(s_ws.closed);
    free(s_ws.heap_node);
    free(s_ws.heap_f);
    free(s_ws.heap_pos);
    free(s_ws.rev_nodes);
    free(s_ws.path_lat);
    free(s_ws.path_lng);
    free(s_ws.tile_buf);
    memset(&s_ws, 0, sizeof(s_ws));
}

static bool ws_alloc(void)
{
    memset(&s_ws, 0, sizeof(s_ws));
    s_ws.node_lat  = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.node_lng  = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.head_edge = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.edge_to   = (int32_t *)psram_alloc_zero(RR_MAX_EDGES, sizeof(int32_t));
    s_ws.edge_next = (int32_t *)psram_alloc_zero(RR_MAX_EDGES, sizeof(int32_t));
    s_ws.edge_cost = (float *)psram_alloc_zero(RR_MAX_EDGES, sizeof(float));
    s_ws.hash_node = (int32_t *)psram_alloc_zero(RR_HASH_SIZE, sizeof(int32_t));
    s_ws.g_score   = (float *)psram_alloc_zero(RR_MAX_NODES, sizeof(float));
    s_ws.parent    = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.closed    = (uint8_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(uint8_t));
    s_ws.heap_node = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.heap_f    = (float *)psram_alloc_zero(RR_MAX_NODES, sizeof(float));
    s_ws.heap_pos  = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.rev_nodes = (int32_t *)psram_alloc_zero(RR_MAX_NODES, sizeof(int32_t));
    s_ws.path_lat  = (int32_t *)psram_alloc_zero(RR_MAX_OUT_PTS, sizeof(int32_t));
    s_ws.path_lng  = (int32_t *)psram_alloc_zero(RR_MAX_OUT_PTS, sizeof(int32_t));
    s_ws.tile_buf  = (uint8_t *)psram_alloc_zero(AKT_MAX_TILE_BYTES, sizeof(uint8_t));

    if (s_ws.node_lat == NULL || s_ws.node_lng == NULL || s_ws.head_edge == NULL ||
        s_ws.edge_to == NULL || s_ws.edge_next == NULL || s_ws.edge_cost == NULL ||
        s_ws.hash_node == NULL || s_ws.g_score == NULL || s_ws.parent == NULL ||
        s_ws.closed == NULL || s_ws.heap_node == NULL || s_ws.heap_f == NULL ||
        s_ws.heap_pos == NULL || s_ws.rev_nodes == NULL || s_ws.path_lat == NULL ||
        s_ws.path_lng == NULL || s_ws.tile_buf == NULL) {
        ws_free();
        return false;
    }
    return true;
}

static int32_t get_or_add_node(int32_t lat_e7, int32_t lng_e7)
{
    int32_t qy = floor_div_i32(lat_e7, s_snap_lat_e7);
    int32_t qx = floor_div_i32(lng_e7, s_snap_lng_e7);
    uint32_t slot = hash_cell(qx, qy);

    for (uint32_t probe = 0U; probe < RR_HASH_SIZE; probe++) {
        int32_t idx = s_ws.hash_node[slot];
        if (idx < 0) {
            if (s_node_count >= RR_MAX_NODES) {
                return -1;
            }
            int32_t new_id = (int32_t)s_node_count++;
            s_ws.node_lat[new_id] = lat_e7;
            s_ws.node_lng[new_id] = lng_e7;
            s_ws.head_edge[new_id] = -1;
            s_ws.hash_node[slot] = new_id;
            return new_id;
        }
        int32_t eqy = floor_div_i32(s_ws.node_lat[idx], s_snap_lat_e7);
        int32_t eqx = floor_div_i32(s_ws.node_lng[idx], s_snap_lng_e7);
        if (eqx == qx && eqy == qy) {
            return idx;
        }
        slot = (slot + 1U) & RR_HASH_MASK;
    }
    return -1;
}

static void add_directed_edge(int32_t from, int32_t to, float cost)
{
    if (from < 0 || to < 0 || from == to || s_edge_count >= RR_MAX_EDGES) {
        return;
    }
    int32_t eid = (int32_t)s_edge_count++;
    s_ws.edge_to[eid] = to;
    s_ws.edge_cost[eid] = cost;
    s_ws.edge_next[eid] = s_ws.head_edge[from];
    s_ws.head_edge[from] = eid;
}

static void ingest_tile_tier(const uint8_t *buf, size_t poly_end, size_t *cursor,
                             uint16_t poly_count, int32_t tx, int32_t ty,
                             uint8_t tier, bool has_elev, bool has_oneway,
                             bool has_lanes, bool coord_u16,
                             size_t oneway_off, uint32_t *io_poly_idx)
{
    float mult = (tier < 3U) ? s_tier_mult[tier] : s_tier_mult[2];
    const size_t pt_bytes = coord_u16 ? 4U : 2U;

    for (uint16_t i = 0U; i < poly_count; i++) {
        uint32_t poly_idx = (*io_poly_idx)++;
        if (*cursor >= poly_end) {
            return;
        }
        uint8_t raw = buf[(*cursor)++];
        uint8_t pt_count = has_elev ? (uint8_t)(raw & 0x3FU) : raw;
        if (has_lanes) {
            if (*cursor >= poly_end) {
                return;
            }
            (*cursor)++;
        }
        if (pt_count < 2U) {
            return;
        }
        size_t need = (size_t)pt_count * pt_bytes;
        if ((*cursor + need) > poly_end) {
            return;
        }

        bool is_oneway = false;
        if (has_oneway) {
            is_oneway = ((buf[oneway_off + (poly_idx >> 3)] >> (poly_idx & 7U)) & 1U) != 0U;
        }

        int32_t prev_node = -1;
        int32_t prev_lat = 0;
        int32_t prev_lng = 0;
        for (uint8_t p = 0U; p < pt_count; p++) {
            uint16_t qx;
            uint16_t qy;
            if (coord_u16) {
                qx = (uint16_t)(buf[*cursor] | ((uint16_t)buf[*cursor + 1U] << 8U));
                qy = (uint16_t)(buf[*cursor + 2U] | ((uint16_t)buf[*cursor + 3U] << 8U));
                *cursor += 4U;
            } else {
                qx = (uint16_t)((uint32_t)buf[*cursor] * 257U);
                qy = (uint16_t)((uint32_t)buf[*cursor + 1U] * 257U);
                *cursor += 2U;
            }
            int32_t lat_e7 = (ty * RR_TILE_E7_STEP) + (int32_t)(((int64_t)qy * RR_TILE_E7_STEP) / AKT_COORD_MAX);
            int32_t lng_e7 = (tx * RR_TILE_E7_STEP) + (int32_t)(((int64_t)qx * RR_TILE_E7_STEP) / AKT_COORD_MAX);

            int32_t cur_node = get_or_add_node(lat_e7, lng_e7);
            if (p > 0U && prev_node >= 0 && cur_node >= 0 && prev_node != cur_node) {
                float d = dist_m_e7(prev_lat, prev_lng, lat_e7, lng_e7, s_cos_lat);
                if (d < 0.5f) {
                    d = 0.5f;
                }
                float cost = d * mult;
                add_directed_edge(prev_node, cur_node, cost);
                if (!is_oneway) {
                    add_directed_edge(cur_node, prev_node, cost);
                }
            }
            prev_node = cur_node;
            prev_lat = lat_e7;
            prev_lng = lng_e7;
        }
    }
}

static inline void heap_swap(uint32_t a, uint32_t b)
{
    int32_t na = s_ws.heap_node[a];
    int32_t nb = s_ws.heap_node[b];
    float fa = s_ws.heap_f[a];
    float fb = s_ws.heap_f[b];

    s_ws.heap_node[a] = nb;
    s_ws.heap_f[a] = fb;
    s_ws.heap_node[b] = na;
    s_ws.heap_f[b] = fa;

    s_ws.heap_pos[nb] = (int32_t)a;
    s_ws.heap_pos[na] = (int32_t)b;
}

static void heap_sift_up(uint32_t idx)
{
    while (idx > 0U) {
        uint32_t parent = (idx - 1U) >> 1;
        if (s_ws.heap_f[idx] >= s_ws.heap_f[parent]) {
            break;
        }
        heap_swap(idx, parent);
        idx = parent;
    }
}

static void heap_sift_down(uint32_t idx)
{
    for (;;) {
        uint32_t left = (idx << 1) + 1U;
        uint32_t right = left + 1U;
        uint32_t smallest = idx;
        if (left < s_heap_size && s_ws.heap_f[left] < s_ws.heap_f[smallest]) {
            smallest = left;
        }
        if (right < s_heap_size && s_ws.heap_f[right] < s_ws.heap_f[smallest]) {
            smallest = right;
        }
        if (smallest == idx) {
            break;
        }
        heap_swap(idx, smallest);
        idx = smallest;
    }
}

static void heap_push_or_decrease(int32_t node, float f_score)
{
    int32_t pos = s_ws.heap_pos[node];
    if (pos >= 0) {
        if (f_score < s_ws.heap_f[pos]) {
            s_ws.heap_f[pos] = f_score;
            heap_sift_up((uint32_t)pos);
        }
        return;
    }
    if (s_heap_size >= RR_MAX_NODES) {
        return;
    }
    uint32_t idx = s_heap_size++;
    s_ws.heap_node[idx] = node;
    s_ws.heap_f[idx] = f_score;
    s_ws.heap_pos[node] = (int32_t)idx;
    heap_sift_up(idx);
}

static int32_t heap_pop_min(void)
{
    if (s_heap_size == 0U) {
        return -1;
    }
    int32_t best = s_ws.heap_node[0];
    s_ws.heap_pos[best] = -1;
    s_heap_size--;
    if (s_heap_size > 0U) {
        int32_t last = s_ws.heap_node[s_heap_size];
        s_ws.heap_node[0] = last;
        s_ws.heap_f[0] = s_ws.heap_f[s_heap_size];
        s_ws.heap_pos[last] = 0;
        heap_sift_down(0U);
    }
    return best;
}

static int32_t find_nearest_node(int32_t lat_e7, int32_t lng_e7)
{
    int32_t best = -1;
    float best_d = INFINITY;
    for (uint32_t i = 0U; i < s_node_count; i++) {
        float d = dist_m_e7(lat_e7, lng_e7, s_ws.node_lat[i], s_ws.node_lng[i], s_cos_lat);
        if (d < best_d) {
            best_d = d;
            best = (int32_t)i;
        }
    }
    return best;
}

static reroute_result_t run_reroute(const reroute_req_t *req)
{
    int32_t mid_lat = (int32_t)(((int64_t)req->from_lat_e7 + (int64_t)req->to_lat_e7) / 2);
    int32_t mid_lng = (int32_t)(((int64_t)req->from_lng_e7 + (int64_t)req->to_lng_e7) / 2);
    s_cos_lat = compute_cos_lat(mid_lat);

    s_snap_lat_e7 = (int32_t)lroundf(RR_SNAP_RADIUS_M / RR_E7_TO_METERS);
    if (s_snap_lat_e7 < 1) {
        s_snap_lat_e7 = 1;
    }
    s_snap_lng_e7 = (int32_t)lroundf(RR_SNAP_RADIUS_M / (RR_E7_TO_METERS * s_cos_lat));
    if (s_snap_lng_e7 < 1) {
        s_snap_lng_e7 = 1;
    }

    float direct_m = dist_m_e7(req->from_lat_e7, req->from_lng_e7,
                               req->to_lat_e7, req->to_lng_e7, s_cos_lat);
    int32_t rad = (direct_m > RR_LONG_DIST_M) ? 2 : 1;

    s_node_count = 0U;
    s_edge_count = 0U;
    memset(s_ws.head_edge, 0xFF, RR_MAX_NODES * sizeof(int32_t));
    memset(s_ws.hash_node, 0xFF, RR_HASH_SIZE * sizeof(int32_t));

    int32_t ctx = 0;
    int32_t cty = 0;
    akt_latlng_to_tile(mid_lat, mid_lng, &ctx, &cty);

    uint32_t tiles_loaded = 0U;
    for (int32_t dy = -rad; dy <= rad; dy++) {
        for (int32_t dx = -rad; dx <= rad; dx++) {
            size_t tile_len = 0U;
            if (!map_store_read_tile_copy(ctx + dx, cty + dy, s_ws.tile_buf,
                                          AKT_MAX_TILE_BYTES, &tile_len)) {
                continue;
            }
            akt_tile_header_t hdr;
            if (!akt_parse_header(s_ws.tile_buf, tile_len, &hdr)) {
                continue;
            }
            tiles_loaded++;

            bool has_elev = (hdr.flags & AKT_FLAG_HAS_ELEVATION) != 0U;
            bool has_oneway = (hdr.flags & AKT_FLAG_HAS_ONEWAY) != 0U;
            bool has_lanes = (hdr.flags & AKT_FLAG_HAS_LANES) != 0U;
            bool coord_u16 = (hdr.flags & AKT_FLAG_COORD_U16) != 0U;
            uint32_t total_polys = (uint32_t)hdr.tier0_count +
                                   (uint32_t)hdr.tier1_count +
                                   (uint32_t)hdr.tier2_count;
            size_t oneway_bytes = has_oneway ? (size_t)((total_polys + 7U) / 8U) : 0U;
            size_t poly_end = (tile_len >= (AKT_HEADER_BYTES + oneway_bytes))
                                  ? (tile_len - oneway_bytes)
                                  : AKT_HEADER_BYTES;
            size_t oneway_off = poly_end;

            size_t cursor = AKT_HEADER_BYTES;
            uint32_t poly_idx = 0U;
            ingest_tile_tier(s_ws.tile_buf, poly_end, &cursor, hdr.tier0_count,
                             ctx + dx, cty + dy, 0U, has_elev, has_oneway, has_lanes, coord_u16, oneway_off, &poly_idx);
            ingest_tile_tier(s_ws.tile_buf, poly_end, &cursor, hdr.tier1_count,
                             ctx + dx, cty + dy, 1U, has_elev, has_oneway, has_lanes, coord_u16, oneway_off, &poly_idx);
            ingest_tile_tier(s_ws.tile_buf, poly_end, &cursor, hdr.tier2_count,
                             ctx + dx, cty + dy, 2U, has_elev, has_oneway, has_lanes, coord_u16, oneway_off, &poly_idx);
        }
        vTaskDelay(1);
    }

    if (tiles_loaded == 0U || s_node_count < 2U) {
        return REROUTE_RES_NO_TILES;
    }

    int32_t start_node = find_nearest_node(req->from_lat_e7, req->from_lng_e7);
    int32_t goal_node = find_nearest_node(req->to_lat_e7, req->to_lng_e7);
    if (start_node < 0 || goal_node < 0) {
        return REROUTE_RES_NO_PATH;
    }

    if (start_node == goal_node) {
        s_ws.path_lat[0] = req->from_lat_e7;
        s_ws.path_lng[0] = req->from_lng_e7;
        s_ws.path_lat[1] = req->to_lat_e7;
        s_ws.path_lng[1] = req->to_lng_e7;
        return (route_store_splice_rejoin(s_ws.path_lat, s_ws.path_lng, 2U, req->rejoin_idx) == ESP_OK)
                   ? REROUTE_RES_OK
                   : REROUTE_RES_NO_PATH;
    }

    for (uint32_t i = 0U; i < s_node_count; i++) {
        s_ws.g_score[i] = INFINITY;
        s_ws.parent[i] = -1;
        s_ws.closed[i] = 0U;
        s_ws.heap_pos[i] = -1;
    }
    s_heap_size = 0U;

    int32_t goal_lat = s_ws.node_lat[goal_node];
    int32_t goal_lng = s_ws.node_lng[goal_node];

    s_ws.g_score[start_node] = 0.0f;
    float h0 = dist_m_e7(s_ws.node_lat[start_node], s_ws.node_lng[start_node],
                         goal_lat, goal_lng, s_cos_lat);
    heap_push_or_decrease(start_node, h0);

    bool found = false;
    uint32_t expansions = 0U;

    while (s_heap_size > 0U) {
        int32_t u = heap_pop_min();
        if (u < 0) {
            break;
        }
        if (u == goal_node) {
            found = true;
            break;
        }
        if (s_ws.closed[u]) {
            continue;
        }
        s_ws.closed[u] = 1U;

        expansions++;
        if ((expansions % RR_YIELD_INTERVAL) == 0U) {
            vTaskDelay(1);
        }

        float gu = s_ws.g_score[u];
        for (int32_t eid = s_ws.head_edge[u]; eid >= 0; eid = s_ws.edge_next[eid]) {
            int32_t v = s_ws.edge_to[eid];
            if (s_ws.closed[v]) {
                continue;
            }
            float tent_g = gu + s_ws.edge_cost[eid];
            if (tent_g < s_ws.g_score[v]) {
                s_ws.g_score[v] = tent_g;
                s_ws.parent[v] = u;
                float hv = dist_m_e7(s_ws.node_lat[v], s_ws.node_lng[v],
                                     goal_lat, goal_lng, s_cos_lat);
                heap_push_or_decrease(v, tent_g + hv);
            }
        }
    }

    if (!found) {
        return REROUTE_RES_NO_PATH;
    }

    uint32_t rev_count = 0U;
    int32_t cur = goal_node;
    while (cur >= 0 && rev_count < RR_MAX_NODES) {
        s_ws.rev_nodes[rev_count++] = cur;
        if (cur == start_node) {
            break;
        }
        cur = s_ws.parent[cur];
    }
    if (rev_count < 2U) {
        return REROUTE_RES_NO_PATH;
    }

    uint16_t out_count = (rev_count <= RR_MAX_OUT_PTS) ? (uint16_t)rev_count : (uint16_t)RR_MAX_OUT_PTS;
    for (uint16_t i = 0U; i < out_count; i++) {
        uint32_t fwd_idx = (out_count == rev_count)
                               ? (uint32_t)i
                               : (((uint32_t)i * (rev_count - 1U)) / (uint32_t)(out_count - 1U));
        int32_t nid = s_ws.rev_nodes[(rev_count - 1U) - fwd_idx];
        s_ws.path_lat[i] = s_ws.node_lat[nid];
        s_ws.path_lng[i] = s_ws.node_lng[nid];
    }

    if (route_store_splice_rejoin(s_ws.path_lat, s_ws.path_lng, out_count, req->rejoin_idx) != ESP_OK) {
        return REROUTE_RES_NO_PATH;
    }

    ESP_LOGI(TAG, "Rerouted via %u tiles, %u nodes, %u exp -> %u pts",
             (unsigned)tiles_loaded, (unsigned)s_node_count,
             (unsigned)expansions, (unsigned)out_count);
    return REROUTE_RES_OK;
}

static void reroute_task(void *arg)
{
    (void)arg;
    for (;;) {
        if (xSemaphoreTake(s_req_sem, portMAX_DELAY) != pdTRUE) {
            continue;
        }
        reroute_req_t req = s_req;
        reroute_result_t res = run_reroute(&req);
        __atomic_store_n(&s_pending_result, (uint8_t)res, __ATOMIC_RELEASE);
        __atomic_store_n(&s_busy, 0U, __ATOMIC_RELEASE);
    }
}

esp_err_t route_reroute_init(void)
{
    if (s_ready) {
        return ESP_OK;
    }
    if (!ws_alloc()) {
        ESP_LOGW(TAG, "PSRAM workspace alloc failed");
        return ESP_ERR_NO_MEM;
    }
    s_req_sem = xSemaphoreCreateBinaryStatic(&s_req_sem_buf);
    if (s_req_sem == NULL) {
        ws_free();
        return ESP_ERR_NO_MEM;
    }
    s_task = xTaskCreateStatic(reroute_task, "route_reroute",
                               RR_TASK_STACK_BYTES, NULL, RR_TASK_PRIO,
                               s_task_stack, &s_task_tcb);
    if (s_task == NULL) {
        ws_free();
        return ESP_ERR_NO_MEM;
    }
    s_ready = true;
    ESP_LOGI(TAG, "Ready (PSRAM A* task prio=%d stack=%u)", RR_TASK_PRIO, (unsigned)RR_TASK_STACK_BYTES);
    return ESP_OK;
}

bool route_reroute_request(int32_t from_lat_e7, int32_t from_lng_e7,
                           int32_t to_lat_e7, int32_t to_lng_e7,
                           uint16_t rejoin_idx)
{
    if (!s_ready) {
        return false;
    }
    if (__atomic_load_n(&s_busy, __ATOMIC_ACQUIRE) != 0U) {
        return false;
    }
    int64_t now_us = esp_timer_get_time();
    if (s_last_req_us > 0 && (now_us - s_last_req_us) < RR_COOLDOWN_US) {
        return false;
    }

    s_req.from_lat_e7 = from_lat_e7;
    s_req.from_lng_e7 = from_lng_e7;
    s_req.to_lat_e7 = to_lat_e7;
    s_req.to_lng_e7 = to_lng_e7;
    s_req.rejoin_idx = rejoin_idx;

    s_last_req_us = now_us;
    __atomic_store_n(&s_busy, 1U, __ATOMIC_RELEASE);
    xSemaphoreGive(s_req_sem);
    return true;
}

reroute_result_t route_reroute_take_result(void)
{
    uint8_t r = __atomic_exchange_n(&s_pending_result, (uint8_t)REROUTE_RES_NONE, __ATOMIC_ACQ_REL);
    return (reroute_result_t)r;
}

bool route_reroute_is_busy(void)
{
    return (__atomic_load_n(&s_busy, __ATOMIC_ACQUIRE) != 0U);
}

#else

esp_err_t route_reroute_init(void)
{
    return ESP_OK;
}

bool route_reroute_request(int32_t from_lat_e7, int32_t from_lng_e7,
                           int32_t to_lat_e7, int32_t to_lng_e7,
                           uint16_t rejoin_idx)
{
    (void)from_lat_e7;
    (void)from_lng_e7;
    (void)to_lat_e7;
    (void)to_lng_e7;
    (void)rejoin_idx;
    return false;
}

reroute_result_t route_reroute_take_result(void)
{
    return REROUTE_RES_NONE;
}

bool route_reroute_is_busy(void)
{
    return false;
}

#endif /* defined(CONFIG_SPIRAM) && BOARD_HAS_GPS */
