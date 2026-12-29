#include "map_store.h"

#include <dirent.h>
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "board_config.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_partition.h"
#include "esp_vfs_fat.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "wear_levelling.h"

#if defined(BOARD_HAS_SDCARD) && (BOARD_HAS_SDCARD) && \
    defined(BOARD_SD_BUS_SDMMC) && (BOARD_SD_BUS_SDMMC) && \
    defined(BOARD_SDMMC_CLK_PIN) && (BOARD_SDMMC_CLK_PIN >= 0)
#define MAP_STORE_TRY_SDMMC 1
#include "driver/sdmmc_host.h"
#include "sdmmc_cmd.h"
#else
#define MAP_STORE_TRY_SDMMC 0
#endif

static const char *TAG = "map_store";

#define MAP_STORE_MOUNT_SD        "/sd"
#define MAP_STORE_MOUNT_FLASH     "/spiflash"
#define MAP_STORE_FLASH_PARTITION "storage"

#define MAP_STORE_CACHE_SLOTS     12U
#define MAP_STORE_FLASH_MIN_FREE  (64ULL * 1024ULL)
#define MAP_STORE_E7_PER_STEP     50000

#define AKP_MAGIC_0               'A'
#define AKP_MAGIC_1               'K'
#define AKP_MAGIC_2               'P'
#define AKP_MAGIC_3               '1'
#define AKP_GRID_DIM              4
#define AKP_SLOT_COUNT            16U
#define AKP_HEADER_BYTES          68U
#define AKP_MAX_PACK_BYTES        (AKP_HEADER_BYTES + (AKP_SLOT_COUNT * AKT_MAX_TILE_BYTES))

typedef struct {
    bool     used;
    bool     present;
    int32_t  tx;
    int32_t  ty;
    uint32_t last_used;
    uint16_t len;
    uint16_t cap;
    uint8_t *data;
} map_cache_slot_t;

static SemaphoreHandle_t s_mutex = NULL;
static bool s_ready = false;
static map_store_backend_t s_backend = MAP_STORE_BACKEND_NONE;
static char s_mount_path[16] = {0};
static char s_maps_dir[32] = {0};
static uint32_t s_cached_tiles = 0;
static uint32_t s_generation = 0;
static uint32_t s_cache_tick = 0;
static map_cache_slot_t s_cache[MAP_STORE_CACHE_SLOTS];
static uint8_t *s_scratch_buf = NULL;

#if MAP_STORE_TRY_SDMMC
static sdmmc_card_t *s_sd_card = NULL;
#endif
static wl_handle_t s_wl_handle = WL_INVALID_HANDLE;

static inline int32_t floor_div_i32(int32_t a, int32_t b)
{
    int32_t q = a / b;
    int32_t r = a % b;
    if (r < 0) {
        q -= 1;
    }
    return q;
}

static inline uint16_t read_u16_le(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static inline void write_u16_le(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void *map_alloc(size_t size)
{
    void *ptr = heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (ptr == NULL) {
        ptr = malloc(size);
    }
    return ptr;
}

static bool has_suffix(const char *str, const char *suffix)
{
    size_t slen = strlen(str);
    size_t xlen = strlen(suffix);
    if (slen < xlen) {
        return false;
    }
    return strcmp(str + (slen - xlen), suffix) == 0;
}

static void tile_to_pack_coords(int32_t tx, int32_t ty,
                                int32_t *out_bx, int32_t *out_by,
                                uint32_t *out_slot)
{
    int32_t bx = floor_div_i32(tx, AKP_GRID_DIM);
    int32_t by = floor_div_i32(ty, AKP_GRID_DIM);
    int32_t sub_x = tx - bx * AKP_GRID_DIM;
    int32_t sub_y = ty - by * AKP_GRID_DIM;
    *out_bx = bx;
    *out_by = by;
    *out_slot = (uint32_t)(sub_y * AKP_GRID_DIM + sub_x);
}

static bool build_pack_paths(int32_t bx, int32_t by,
                             char *bucket_dir, size_t bucket_cap,
                             char *pack_path, size_t pack_cap,
                             char *tmp_path, size_t tmp_cap)
{
    int32_t bucket = floor_div_i32(by, 8);
    int n = snprintf(bucket_dir, bucket_cap, "%s/b_%" PRIi32, s_maps_dir, bucket);
    if (n < 0 || (size_t)n >= bucket_cap) {
        return false;
    }
    if (pack_path != NULL) {
        n = snprintf(pack_path, pack_cap, "%s/p_%" PRIi32 "_%" PRIi32 ".akp",
                     bucket_dir, bx, by);
        if (n < 0 || (size_t)n >= pack_cap) {
            return false;
        }
    }
    if (tmp_path != NULL) {
        n = snprintf(tmp_path, tmp_cap, "%s/p_%" PRIi32 "_%" PRIi32 ".tmp",
                     bucket_dir, bx, by);
        if (n < 0 || (size_t)n >= tmp_cap) {
            return false;
        }
    }
    return true;
}

static bool ensure_dir(const char *path)
{
    if (mkdir(path, 0775) == 0) {
        return true;
    }
    return errno == EEXIST;
}

static bool akp_magic_valid(const uint8_t *hdr)
{
    return hdr[0] == (uint8_t)AKP_MAGIC_0 &&
           hdr[1] == (uint8_t)AKP_MAGIC_1 &&
           hdr[2] == (uint8_t)AKP_MAGIC_2 &&
           hdr[3] == (uint8_t)AKP_MAGIC_3;
}

static bool akp_slot_valid(const uint8_t *hdr, uint32_t slot, size_t file_size,
                           uint16_t *out_off, uint16_t *out_len)
{
    if (slot >= AKP_SLOT_COUNT) {
        return false;
    }
    const uint8_t *entry = hdr + 4U + (slot * 4U);
    uint16_t off = read_u16_le(entry);
    uint16_t len = read_u16_le(entry + 2U);
    if (len < AKT_HEADER_BYTES || len > AKT_MAX_TILE_BYTES || off < AKP_HEADER_BYTES) {
        return false;
    }
    if ((size_t)off + (size_t)len > file_size) {
        return false;
    }
    if (out_off != NULL) {
        *out_off = off;
    }
    if (out_len != NULL) {
        *out_len = len;
    }
    return true;
}

static uint32_t count_akp_file_tiles(const char *path, size_t file_size)
{
    if (file_size < AKP_HEADER_BYTES || file_size > AKP_MAX_PACK_BYTES) {
        return 0;
    }
    FILE *f = fopen(path, "rb");
    if (f == NULL) {
        return 0;
    }
    uint8_t hdr[AKP_HEADER_BYTES];
    size_t nread = fread(hdr, 1U, sizeof(hdr), f);
    fclose(f);
    if (nread != sizeof(hdr) || !akp_magic_valid(hdr)) {
        return 0;
    }
    uint32_t count = 0;
    for (uint32_t i = 0; i < AKP_SLOT_COUNT; i++) {
        if (akp_slot_valid(hdr, i, file_size, NULL, NULL)) {
            count++;
        }
    }
    return count;
}

static void cache_clear_all_locked(void)
{
    for (size_t i = 0; i < MAP_STORE_CACHE_SLOTS; i++) {
        free(s_cache[i].data);
        s_cache[i].data = NULL;
        s_cache[i].cap = 0;
        s_cache[i].len = 0;
        s_cache[i].used = false;
        s_cache[i].present = false;
        s_cache[i].last_used = 0;
    }
    s_cache_tick = 0;
}

static void cache_invalidate_pack_locked(int32_t bx, int32_t by)
{
    for (size_t i = 0; i < MAP_STORE_CACHE_SLOTS; i++) {
        if (!s_cache[i].used) {
            continue;
        }
        int32_t cbx = floor_div_i32(s_cache[i].tx, AKP_GRID_DIM);
        int32_t cby = floor_div_i32(s_cache[i].ty, AKP_GRID_DIM);
        if (cbx == bx && cby == by) {
            s_cache[i].used = false;
            s_cache[i].present = false;
            s_cache[i].len = 0;
        }
    }
}

static map_cache_slot_t *cache_find_locked(int32_t tx, int32_t ty)
{
    for (size_t i = 0; i < MAP_STORE_CACHE_SLOTS; i++) {
        if (s_cache[i].used && s_cache[i].tx == tx && s_cache[i].ty == ty) {
            return &s_cache[i];
        }
    }
    return NULL;
}

static map_cache_slot_t *cache_acquire_slot_locked(int32_t tx, int32_t ty)
{
    map_cache_slot_t *existing = cache_find_locked(tx, ty);
    if (existing != NULL) {
        return existing;
    }
    map_cache_slot_t *victim = &s_cache[0];
    for (size_t i = 0; i < MAP_STORE_CACHE_SLOTS; i++) {
        if (!s_cache[i].used) {
            return &s_cache[i];
        }
        if (s_cache[i].last_used < victim->last_used) {
            victim = &s_cache[i];
        }
    }
    return victim;
}

static void cache_store_positive_locked(int32_t tx, int32_t ty, const uint8_t *data, uint16_t len)
{
    map_cache_slot_t *slot = cache_acquire_slot_locked(tx, ty);
    if (slot->cap < len) {
        uint8_t *new_buf = (uint8_t *)map_alloc(len);
        if (new_buf == NULL) {
            if (slot->used && slot->tx == tx && slot->ty == ty) {
                slot->used = false;
                slot->present = false;
                slot->len = 0;
            }
            return;
        }
        free(slot->data);
        slot->data = new_buf;
        slot->cap = len;
    }
    memcpy(slot->data, data, len);
    slot->used = true;
    slot->present = true;
    slot->tx = tx;
    slot->ty = ty;
    slot->len = len;
    slot->last_used = ++s_cache_tick;
}

static void cache_store_negative_locked(int32_t tx, int32_t ty)
{
    map_cache_slot_t *slot = cache_acquire_slot_locked(tx, ty);
    if (slot->data != NULL) {
        free(slot->data);
        slot->data = NULL;
        slot->cap = 0;
    }
    slot->used = true;
    slot->present = false;
    slot->tx = tx;
    slot->ty = ty;
    slot->len = 0;
    slot->last_used = ++s_cache_tick;
}

static bool read_tile_from_pack_locked(int32_t tx, int32_t ty, uint8_t *dst, size_t dst_cap, size_t *out_len)
{
    int32_t bx = 0;
    int32_t by = 0;
    uint32_t slot = 0;
    tile_to_pack_coords(tx, ty, &bx, &by, &slot);

    char bucket_dir[64];
    char pack_path[128];
    if (!build_pack_paths(bx, by, bucket_dir, sizeof(bucket_dir),
                          pack_path, sizeof(pack_path), NULL, 0)) {
        return false;
    }

    struct stat st;
    if (stat(pack_path, &st) != 0 || !S_ISREG(st.st_mode)) {
        return false;
    }
    size_t file_size = (size_t)st.st_size;
    if (file_size < AKP_HEADER_BYTES || file_size > AKP_MAX_PACK_BYTES) {
        return false;
    }

    FILE *f = fopen(pack_path, "rb");
    if (f == NULL) {
        return false;
    }

    uint8_t hdr[AKP_HEADER_BYTES];
    size_t nread = fread(hdr, 1U, sizeof(hdr), f);
    if (nread != sizeof(hdr) || !akp_magic_valid(hdr)) {
        fclose(f);
        return false;
    }

    uint16_t off = 0;
    uint16_t len = 0;
    if (!akp_slot_valid(hdr, slot, file_size, &off, &len)) {
        fclose(f);
        return false;
    }

    if (out_len != NULL) {
        *out_len = len;
    }
    if (dst == NULL || dst_cap < len) {
        fclose(f);
        return false;
    }

    if (fseek(f, (long)off, SEEK_SET) != 0) {
        fclose(f);
        return false;
    }
    nread = fread(dst, 1U, len, f);
    fclose(f);
    if (nread != len) {
        return false;
    }

    return akt_parse_header(dst, len, NULL);
}

static bool has_tile_in_pack_locked(int32_t tx, int32_t ty)
{
    int32_t bx = 0;
    int32_t by = 0;
    uint32_t slot = 0;
    tile_to_pack_coords(tx, ty, &bx, &by, &slot);

    char bucket_dir[64];
    char pack_path[128];
    if (!build_pack_paths(bx, by, bucket_dir, sizeof(bucket_dir),
                          pack_path, sizeof(pack_path), NULL, 0)) {
        return false;
    }

    struct stat st;
    if (stat(pack_path, &st) != 0 || !S_ISREG(st.st_mode)) {
        return false;
    }
    size_t file_size = (size_t)st.st_size;
    if (file_size < AKP_HEADER_BYTES || file_size > AKP_MAX_PACK_BYTES) {
        return false;
    }

    FILE *f = fopen(pack_path, "rb");
    if (f == NULL) {
        return false;
    }
    uint8_t hdr[AKP_HEADER_BYTES];
    size_t nread = fread(hdr, 1U, sizeof(hdr), f);
    fclose(f);
    if (nread != sizeof(hdr) || !akp_magic_valid(hdr)) {
        return false;
    }
    return akp_slot_valid(hdr, slot, file_size, NULL, NULL);
}

static bool has_tile_crc_in_pack_locked(int32_t tx, int32_t ty, uint16_t expected_crc,
                                        bool *out_present)
{
    if (out_present != NULL) {
        *out_present = false;
    }

    int32_t bx = 0;
    int32_t by = 0;
    uint32_t slot = 0;
    tile_to_pack_coords(tx, ty, &bx, &by, &slot);

    char bucket_dir[64];
    char pack_path[128];
    if (!build_pack_paths(bx, by, bucket_dir, sizeof(bucket_dir),
                          pack_path, sizeof(pack_path), NULL, 0)) {
        return false;
    }

    struct stat st;
    if (stat(pack_path, &st) != 0 || !S_ISREG(st.st_mode)) {
        return false;
    }
    size_t file_size = (size_t)st.st_size;
    if (file_size < AKP_HEADER_BYTES || file_size > AKP_MAX_PACK_BYTES) {
        return false;
    }

    FILE *f = fopen(pack_path, "rb");
    if (f == NULL) {
        return false;
    }

    uint8_t hdr[AKP_HEADER_BYTES];
    size_t nread = fread(hdr, 1U, sizeof(hdr), f);
    if (nread != sizeof(hdr) || !akp_magic_valid(hdr)) {
        fclose(f);
        return false;
    }

    uint16_t off = 0;
    uint16_t len = 0;
    if (!akp_slot_valid(hdr, slot, file_size, &off, &len) || len < AKT_HEADER_BYTES) {
        fclose(f);
        return false;
    }

    uint8_t akt_hdr[AKT_HEADER_BYTES];
    if (fseek(f, (long)off, SEEK_SET) != 0) {
        fclose(f);
        return false;
    }
    nread = fread(akt_hdr, 1U, sizeof(akt_hdr), f);
    fclose(f);
    if (nread != sizeof(akt_hdr) ||
        akt_hdr[0] != AKT_MAGIC_0 ||
        akt_hdr[1] != AKT_MAGIC_1 ||
        akt_hdr[2] != AKT_VERSION) {
        return false;
    }

    if (out_present != NULL) {
        *out_present = true;
    }
    uint16_t stored_crc = read_u16_le(akt_hdr + 10U);
    return (expected_crc == 0U) || (stored_crc == expected_crc);
}

static uint32_t scan_maps_dir_count_locked(void)
{
    uint32_t total = 0;
    DIR *root = opendir(s_maps_dir);
    if (root == NULL) {
        return 0;
    }

    struct dirent *ent = NULL;
    while ((ent = readdir(root)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
            continue;
        }
        char sub_path[320];
        int n = snprintf(sub_path, sizeof(sub_path), "%s/%s", s_maps_dir, ent->d_name);
        if (n < 0 || (size_t)n >= sizeof(sub_path)) {
            continue;
        }
        struct stat st;
        if (stat(sub_path, &st) != 0) {
            continue;
        }
        if (S_ISDIR(st.st_mode)) {
            DIR *bdir = opendir(sub_path);
            if (bdir == NULL) {
                continue;
            }
            struct dirent *bent = NULL;
            while ((bent = readdir(bdir)) != NULL) {
                if (strcmp(bent->d_name, ".") == 0 || strcmp(bent->d_name, "..") == 0) {
                    continue;
                }
                char file_path[580];
                n = snprintf(file_path, sizeof(file_path), "%s/%s", sub_path, bent->d_name);
                if (n < 0 || (size_t)n >= sizeof(file_path)) {
                    continue;
                }
                if (has_suffix(bent->d_name, ".tmp")) {
                    unlink(file_path);
                    continue;
                }
                if (!has_suffix(bent->d_name, ".akp")) {
                    continue;
                }
                struct stat fst;
                if (stat(file_path, &fst) == 0 && S_ISREG(fst.st_mode)) {
                    total += count_akp_file_tiles(file_path, (size_t)fst.st_size);
                }
            }
            closedir(bdir);
        } else if (S_ISREG(st.st_mode)) {
            if (has_suffix(ent->d_name, ".tmp")) {
                unlink(sub_path);
            } else if (has_suffix(ent->d_name, ".akp")) {
                total += count_akp_file_tiles(sub_path, (size_t)st.st_size);
            }
        }
    }
    closedir(root);
    return total;
}

static bool find_oldest_pack_locked(const char *exclude_path,
                                    char *out_path, size_t out_cap,
                                    char *out_dir, size_t out_dir_cap,
                                    size_t *out_size)
{
    DIR *root = opendir(s_maps_dir);
    if (root == NULL) {
        return false;
    }

    bool found = false;
    time_t oldest_mtime = 0;

    struct dirent *ent = NULL;
    while ((ent = readdir(root)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
            continue;
        }
        char sub_path[320];
        int n = snprintf(sub_path, sizeof(sub_path), "%s/%s", s_maps_dir, ent->d_name);
        if (n < 0 || (size_t)n >= sizeof(sub_path)) {
            continue;
        }
        struct stat st;
        if (stat(sub_path, &st) != 0) {
            continue;
        }
        if (!S_ISDIR(st.st_mode)) {
            continue;
        }

        DIR *bdir = opendir(sub_path);
        if (bdir == NULL) {
            continue;
        }
        struct dirent *bent = NULL;
        while ((bent = readdir(bdir)) != NULL) {
            if (!has_suffix(bent->d_name, ".akp")) {
                continue;
            }
            char file_path[580];
            n = snprintf(file_path, sizeof(file_path), "%s/%s", sub_path, bent->d_name);
            if (n < 0 || (size_t)n >= sizeof(file_path)) {
                continue;
            }
            if (exclude_path != NULL && strcmp(file_path, exclude_path) == 0) {
                continue;
            }
            struct stat fst;
            if (stat(file_path, &fst) != 0 || !S_ISREG(fst.st_mode)) {
                continue;
            }
            if (!found || fst.st_mtime < oldest_mtime) {
                if (strlen(file_path) < out_cap && strlen(sub_path) < out_dir_cap) {
                    strcpy(out_path, file_path);
                    strcpy(out_dir, sub_path);
                    *out_size = (size_t)fst.st_size;
                    oldest_mtime = fst.st_mtime;
                    found = true;
                }
            }
        }
        closedir(bdir);
    }
    closedir(root);
    return found;
}

static void evict_flash_lru_locked(const char *exclude_pack_path)
{
    for (uint32_t iter = 0; iter < 128U; iter++) {
        uint64_t total_bytes = 0;
        uint64_t free_bytes = 0;
        if (esp_vfs_fat_info(s_mount_path, &total_bytes, &free_bytes) != ESP_OK) {
            return;
        }
        if (free_bytes >= MAP_STORE_FLASH_MIN_FREE) {
            return;
        }

        char victim_path[580];
        char victim_dir[320];
        size_t victim_size = 0;
        if (!find_oldest_pack_locked(exclude_pack_path,
                                     victim_path, sizeof(victim_path),
                                     victim_dir, sizeof(victim_dir),
                                     &victim_size)) {
            return;
        }

        uint32_t removed_tiles = count_akp_file_tiles(victim_path, victim_size);
        if (unlink(victim_path) != 0) {
            return;
        }
        if (s_cached_tiles >= removed_tiles) {
            s_cached_tiles -= removed_tiles;
        } else {
            s_cached_tiles = 0;
        }

        /* Parse p_<bx>_<by>.akp basename if possible to invalidate matching RAM cache slots */
        const char *base = strrchr(victim_path, '/');
        if (base != NULL) {
            int32_t vbx = 0;
            int32_t vby = 0;
            if (sscanf(base + 1, "p_%" SCNi32 "_%" SCNi32 ".akp", &vbx, &vby) == 2) {
                cache_invalidate_pack_locked(vbx, vby);
            }
        }

        (void)rmdir(victim_dir);
        ESP_LOGI(TAG, "Flash LRU evicted %s (%" PRIu32 " tiles)", victim_path, removed_tiles);
    }
}

static bool write_buffer_to_file(const char *path, const uint8_t *buf, size_t len)
{
    FILE *f = fopen(path, "wb");
    if (f == NULL) {
        return false;
    }
    size_t written = fwrite(buf, 1U, len, f);
    int flush_rc = fflush(f);
    int fd = fileno(f);
    if (fd >= 0) {
        (void)fsync(fd);
    }
    int close_rc = fclose(f);
    return (written == len) && (flush_rc == 0) && (close_rc == 0);
}

uint16_t akt_crc16_ccitt(const uint8_t *data, size_t len)
{
    uint16_t crc = 0xFFFFU;
    if (data == NULL) {
        return crc;
    }
    for (size_t i = 0; i < len; i++) {
        crc ^= (uint16_t)((uint16_t)data[i] << 8);
        for (int bit = 0; bit < 8; bit++) {
            if ((crc & 0x8000U) != 0U) {
                crc = (uint16_t)((crc << 1) ^ 0x1021U);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
    }
    return crc;
}

bool akt_parse_header(const uint8_t *data, size_t len, akt_tile_header_t *out)
{
    if (data == NULL || len < AKT_HEADER_BYTES) {
        return false;
    }
    if (data[0] != AKT_MAGIC_0 || data[1] != AKT_MAGIC_1 || data[2] != AKT_VERSION) {
        return false;
    }

    uint16_t expected_crc = read_u16_le(data + 10U);
    uint16_t actual_crc = akt_crc16_ccitt(data + AKT_HEADER_BYTES, len - AKT_HEADER_BYTES);
    if (expected_crc != actual_crc) {
        return false;
    }

    if (out != NULL) {
        out->flags = data[3];
        out->tier0_count = read_u16_le(data + 4U);
        out->tier1_count = read_u16_le(data + 6U);
        out->tier2_count = read_u16_le(data + 8U);
        out->crc16 = expected_crc;
    }
    return true;
}

void akt_latlng_to_tile(int32_t lat_e7, int32_t lng_e7, int32_t *out_tx, int32_t *out_ty)
{
    if (out_tx != NULL) {
        *out_tx = floor_div_i32(lng_e7, MAP_STORE_E7_PER_STEP);
    }
    if (out_ty != NULL) {
        *out_ty = floor_div_i32(lat_e7, MAP_STORE_E7_PER_STEP);
    }
}

esp_err_t map_store_init(void)
{
    if (s_mutex == NULL) {
        s_mutex = xSemaphoreCreateMutex();
        if (s_mutex == NULL) {
            return ESP_ERR_NO_MEM;
        }
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    if (s_ready) {
        xSemaphoreGive(s_mutex);
        return ESP_OK;
    }

    if (s_scratch_buf == NULL) {
        s_scratch_buf = (uint8_t *)map_alloc(AKT_MAX_TILE_BYTES);
        if (s_scratch_buf == NULL) {
            xSemaphoreGive(s_mutex);
            return ESP_ERR_NO_MEM;
        }
    }

    esp_err_t mount_err = ESP_FAIL;

#if MAP_STORE_TRY_SDMMC
    {
        esp_vfs_fat_sdmmc_mount_config_t sd_cfg = {
            .format_if_mount_failed = false,
            .max_files = 4,
            .allocation_unit_size = 16U * 1024U,
        };
        sdmmc_host_t host = SDMMC_HOST_DEFAULT();
        sdmmc_slot_config_t slot_config = SDMMC_SLOT_CONFIG_DEFAULT();
        slot_config.width = 1;
#ifdef SOC_SDMMC_USE_GPIO_MATRIX
        slot_config.clk = (gpio_num_t)BOARD_SDMMC_CLK_PIN;
#ifdef BOARD_SDMMC_CMD_PIN
        slot_config.cmd = (gpio_num_t)BOARD_SDMMC_CMD_PIN;
#endif
#ifdef BOARD_SDMMC_D0_PIN
        slot_config.d0 = (gpio_num_t)BOARD_SDMMC_D0_PIN;
#endif
#endif
        mount_err = esp_vfs_fat_sdmmc_mount(MAP_STORE_MOUNT_SD, &host, &slot_config,
                                            &sd_cfg, &s_sd_card);
        if (mount_err == ESP_OK) {
            s_backend = MAP_STORE_BACKEND_SD;
            snprintf(s_mount_path, sizeof(s_mount_path), "%s", MAP_STORE_MOUNT_SD);
            ESP_LOGI(TAG, "Mounted SDMMC FAT at %s", s_mount_path);
        } else {
            ESP_LOGW(TAG, "SDMMC mount failed (%s), trying Flash FAT fallback",
                     esp_err_to_name(mount_err));
        }
    }
#endif

    if (mount_err != ESP_OK) {
        const esp_partition_t *part = esp_partition_find_first(
            ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_FAT, MAP_STORE_FLASH_PARTITION);
        if (part == NULL) {
            ESP_LOGW(TAG, "FAT partition '%s' not found; map_store disabled",
                     MAP_STORE_FLASH_PARTITION);
            s_backend = MAP_STORE_BACKEND_NONE;
            s_ready = false;
            xSemaphoreGive(s_mutex);
            return ESP_ERR_NOT_FOUND;
        }

        const esp_vfs_fat_mount_config_t flash_cfg = {
            .format_if_mount_failed = true,
            .max_files = 4,
            .allocation_unit_size = 4096U,
        };
        mount_err = esp_vfs_fat_spiflash_mount_rw_wl(
            MAP_STORE_MOUNT_FLASH, MAP_STORE_FLASH_PARTITION, &flash_cfg, &s_wl_handle);
        if (mount_err != ESP_OK) {
            ESP_LOGE(TAG, "Flash FAT mount failed: %s", esp_err_to_name(mount_err));
            s_backend = MAP_STORE_BACKEND_NONE;
            s_ready = false;
            xSemaphoreGive(s_mutex);
            return mount_err;
        }
        s_backend = MAP_STORE_BACKEND_FLASH;
        snprintf(s_mount_path, sizeof(s_mount_path), "%s", MAP_STORE_MOUNT_FLASH);
        ESP_LOGI(TAG, "Mounted internal Flash FAT at %s", s_mount_path);
    }

    snprintf(s_maps_dir, sizeof(s_maps_dir), "%s/maps", s_mount_path);
    if (!ensure_dir(s_maps_dir)) {
        ESP_LOGE(TAG, "Failed to create maps directory %s (errno=%d)", s_maps_dir, errno);
        if (s_backend == MAP_STORE_BACKEND_FLASH && s_wl_handle != WL_INVALID_HANDLE) {
            esp_vfs_fat_spiflash_unmount_rw_wl(s_mount_path, s_wl_handle);
            s_wl_handle = WL_INVALID_HANDLE;
        }
#if MAP_STORE_TRY_SDMMC
        else if (s_backend == MAP_STORE_BACKEND_SD && s_sd_card != NULL) {
            esp_vfs_fat_sdcard_unmount(s_mount_path, s_sd_card);
            s_sd_card = NULL;
        }
#endif
        s_backend = MAP_STORE_BACKEND_NONE;
        s_ready = false;
        xSemaphoreGive(s_mutex);
        return ESP_FAIL;
    }

    cache_clear_all_locked();
    s_cached_tiles = scan_maps_dir_count_locked();
    s_ready = true;
    __atomic_add_fetch(&s_generation, 1U, __ATOMIC_RELAXED);

    ESP_LOGI(TAG, "Ready (backend=%d, cached_tiles=%" PRIu32 ")",
             (int)s_backend, s_cached_tiles);
    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

bool map_store_is_ready(void)
{
    return s_ready && (s_backend != MAP_STORE_BACKEND_NONE);
}

map_store_backend_t map_store_get_backend(void)
{
    return s_ready ? s_backend : MAP_STORE_BACKEND_NONE;
}

const char *map_store_get_mount_path(void)
{
    return map_store_is_ready() ? s_mount_path : NULL;
}

void map_store_get_stats(map_store_stats_t *out)
{
    if (out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    if (!s_ready || s_mutex == NULL) {
        return;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    out->backend = (uint8_t)s_backend;
    out->cached_tiles = s_cached_tiles;

    uint64_t total_bytes = 0;
    uint64_t free_bytes = 0;
    if (esp_vfs_fat_info(s_mount_path, &total_bytes, &free_bytes) == ESP_OK) {
        out->free_kb = (uint32_t)(free_bytes / 1024ULL);
        out->total_kb = (uint32_t)(total_bytes / 1024ULL);
    }
    xSemaphoreGive(s_mutex);
}

bool map_store_has_tile(int32_t tx, int32_t ty)
{
    if (!s_ready || s_mutex == NULL) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    map_cache_slot_t *cached = cache_find_locked(tx, ty);
    if (cached != NULL) {
        cached->last_used = ++s_cache_tick;
        bool present = cached->present;
        xSemaphoreGive(s_mutex);
        return present;
    }

    bool present = has_tile_in_pack_locked(tx, ty);
    if (!present) {
        cache_store_negative_locked(tx, ty);
    }
    xSemaphoreGive(s_mutex);
    return present;
}

bool map_store_has_tile_crc(int32_t tx, int32_t ty, uint16_t expected_crc)
{
    if (!s_ready || s_mutex == NULL) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);
    map_cache_slot_t *cached = cache_find_locked(tx, ty);
    if (cached != NULL) {
        cached->last_used = ++s_cache_tick;
        if (!cached->present) {
            xSemaphoreGive(s_mutex);
            return false;
        }
        if (expected_crc == 0U) {
            xSemaphoreGive(s_mutex);
            return true;
        }
        bool match = (cached->data != NULL) &&
                     (cached->len >= AKT_HEADER_BYTES) &&
                     (read_u16_le(cached->data + 10U) == expected_crc);
        xSemaphoreGive(s_mutex);
        return match;
    }

    bool present = false;
    bool match = has_tile_crc_in_pack_locked(tx, ty, expected_crc, &present);
    if (!present) {
        cache_store_negative_locked(tx, ty);
    }
    xSemaphoreGive(s_mutex);
    return match;
}

esp_err_t map_store_put_tile(int32_t tx, int32_t ty, const uint8_t *data, size_t len)
{
    if (!s_ready || s_mutex == NULL) {
        return ESP_ERR_INVALID_STATE;
    }
    if (data == NULL || len < AKT_HEADER_BYTES || len > AKT_MAX_TILE_BYTES) {
        return ESP_ERR_INVALID_ARG;
    }
    if (!akt_parse_header(data, len, NULL)) {
        return ESP_ERR_INVALID_ARG;
    }

    int32_t bx = 0;
    int32_t by = 0;
    uint32_t target_slot = 0;
    tile_to_pack_coords(tx, ty, &bx, &by, &target_slot);

    char bucket_dir[64];
    char pack_path[128];
    char tmp_path[128];
    if (!build_pack_paths(bx, by, bucket_dir, sizeof(bucket_dir),
                          pack_path, sizeof(pack_path),
                          tmp_path, sizeof(tmp_path))) {
        return ESP_ERR_INVALID_ARG;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    if (!ensure_dir(s_maps_dir) || !ensure_dir(bucket_dir)) {
        xSemaphoreGive(s_mutex);
        return ESP_FAIL;
    }

    if (s_backend == MAP_STORE_BACKEND_FLASH) {
        evict_flash_lru_locked(pack_path);
    }

    uint8_t *old_buf = NULL;
    size_t old_size = 0;
    struct stat st;
    if (stat(pack_path, &st) == 0 && S_ISREG(st.st_mode)) {
        size_t sz = (size_t)st.st_size;
        if (sz >= AKP_HEADER_BYTES && sz <= AKP_MAX_PACK_BYTES) {
            old_buf = (uint8_t *)map_alloc(sz);
            if (old_buf == NULL) {
                xSemaphoreGive(s_mutex);
                return ESP_ERR_NO_MEM;
            }
            FILE *rf = fopen(pack_path, "rb");
            if (rf != NULL) {
                size_t nread = fread(old_buf, 1U, sz, rf);
                fclose(rf);
                if (nread == sz && akp_magic_valid(old_buf)) {
                    old_size = sz;
                } else {
                    free(old_buf);
                    old_buf = NULL;
                }
            } else {
                free(old_buf);
                old_buf = NULL;
            }
        }
    }

    uint16_t slot_old_off[AKP_SLOT_COUNT] = {0};
    uint16_t slot_new_len[AKP_SLOT_COUNT] = {0};
    bool target_previously_present = false;
    size_t new_size = AKP_HEADER_BYTES;

    for (uint32_t i = 0; i < AKP_SLOT_COUNT; i++) {
        if (old_buf != NULL) {
            uint16_t o_off = 0;
            uint16_t o_len = 0;
            if (akp_slot_valid(old_buf, i, old_size, &o_off, &o_len)) {
                if (i == target_slot) {
                    target_previously_present = true;
                } else {
                    slot_old_off[i] = o_off;
                    slot_new_len[i] = o_len;
                    new_size += o_len;
                }
            }
        }
        if (i == target_slot) {
            slot_new_len[i] = (uint16_t)len;
            new_size += len;
        }
    }

    uint8_t *new_buf = (uint8_t *)map_alloc(new_size);
    if (new_buf == NULL) {
        free(old_buf);
        xSemaphoreGive(s_mutex);
        return ESP_ERR_NO_MEM;
    }

    new_buf[0] = (uint8_t)AKP_MAGIC_0;
    new_buf[1] = (uint8_t)AKP_MAGIC_1;
    new_buf[2] = (uint8_t)AKP_MAGIC_2;
    new_buf[3] = (uint8_t)AKP_MAGIC_3;

    size_t cursor = AKP_HEADER_BYTES;
    for (uint32_t i = 0; i < AKP_SLOT_COUNT; i++) {
        uint8_t *hdr_entry = new_buf + 4U + (i * 4U);
        if (slot_new_len[i] == 0U) {
            write_u16_le(hdr_entry, 0U);
            write_u16_le(hdr_entry + 2U, 0U);
            continue;
        }
        if (cursor > UINT16_MAX) {
            free(new_buf);
            free(old_buf);
            xSemaphoreGive(s_mutex);
            return ESP_ERR_INVALID_SIZE;
        }
        write_u16_le(hdr_entry, (uint16_t)cursor);
        write_u16_le(hdr_entry + 2U, slot_new_len[i]);
        if (i == target_slot) {
            memcpy(new_buf + cursor, data, len);
        } else {
            memcpy(new_buf + cursor, old_buf + slot_old_off[i], slot_new_len[i]);
        }
        cursor += slot_new_len[i];
    }

    free(old_buf);
    old_buf = NULL;

    bool ok = write_buffer_to_file(tmp_path, new_buf, new_size);
    if (ok) {
        (void)unlink(pack_path);
        if (rename(tmp_path, pack_path) != 0) {
            (void)unlink(tmp_path);
            ok = write_buffer_to_file(pack_path, new_buf, new_size);
        }
    } else {
        (void)unlink(tmp_path);
    }
    free(new_buf);

    if (!ok) {
        xSemaphoreGive(s_mutex);
        return ESP_FAIL;
    }

    if (!target_previously_present) {
        s_cached_tiles++;
    }
    cache_store_positive_locked(tx, ty, data, (uint16_t)len);
    __atomic_add_fetch(&s_generation, 1U, __ATOMIC_RELAXED);

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

esp_err_t map_store_clear_all(void)
{
    if (!s_ready || s_mutex == NULL) {
        return ESP_ERR_INVALID_STATE;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    DIR *root = opendir(s_maps_dir);
    if (root != NULL) {
        struct dirent *ent = NULL;
        while ((ent = readdir(root)) != NULL) {
            if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
                continue;
            }
            char sub_path[320];
            int n = snprintf(sub_path, sizeof(sub_path), "%s/%s", s_maps_dir, ent->d_name);
            if (n < 0 || (size_t)n >= sizeof(sub_path)) {
                continue;
            }
            struct stat st;
            if (stat(sub_path, &st) != 0) {
                continue;
            }
            if (S_ISDIR(st.st_mode)) {
                DIR *bdir = opendir(sub_path);
                if (bdir != NULL) {
                    struct dirent *bent = NULL;
                    while ((bent = readdir(bdir)) != NULL) {
                        if (strcmp(bent->d_name, ".") == 0 || strcmp(bent->d_name, "..") == 0) {
                            continue;
                        }
                        if (!has_suffix(bent->d_name, ".akp") && !has_suffix(bent->d_name, ".tmp")) {
                            continue;
                        }
                        char file_path[580];
                        n = snprintf(file_path, sizeof(file_path), "%s/%s", sub_path, bent->d_name);
                        if (n >= 0 && (size_t)n < sizeof(file_path)) {
                            (void)unlink(file_path);
                        }
                    }
                    closedir(bdir);
                }
                (void)rmdir(sub_path);
            } else if (has_suffix(ent->d_name, ".akp") || has_suffix(ent->d_name, ".tmp")) {
                (void)unlink(sub_path);
            }
        }
        closedir(root);
    }

    cache_clear_all_locked();
    s_cached_tiles = 0;
    __atomic_add_fetch(&s_generation, 1U, __ATOMIC_RELAXED);

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

bool map_store_read_tile_copy(int32_t tx, int32_t ty, uint8_t *out_buf, size_t buf_cap, size_t *out_len)
{
    if (!s_ready || s_mutex == NULL) {
        return false;
    }

    xSemaphoreTake(s_mutex, portMAX_DELAY);

    map_cache_slot_t *cached = cache_find_locked(tx, ty);
    if (cached != NULL) {
        cached->last_used = ++s_cache_tick;
        if (!cached->present) {
            xSemaphoreGive(s_mutex);
            return false;
        }
        if (out_len != NULL) {
            *out_len = cached->len;
        }
        bool copied = false;
        if (out_buf != NULL && buf_cap >= cached->len && cached->data != NULL) {
            memcpy(out_buf, cached->data, cached->len);
            copied = true;
        }
        xSemaphoreGive(s_mutex);
        return copied;
    }

    if (s_scratch_buf == NULL) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    size_t disk_len = 0;
    if (!read_tile_from_pack_locked(tx, ty, s_scratch_buf, AKT_MAX_TILE_BYTES, &disk_len)) {
        cache_store_negative_locked(tx, ty);
        xSemaphoreGive(s_mutex);
        return false;
    }

    cache_store_positive_locked(tx, ty, s_scratch_buf, (uint16_t)disk_len);
    if (out_len != NULL) {
        *out_len = disk_len;
    }
    bool copied = false;
    if (out_buf != NULL && buf_cap >= disk_len) {
        memcpy(out_buf, s_scratch_buf, disk_len);
        copied = true;
    }

    xSemaphoreGive(s_mutex);
    return copied;
}

uint32_t map_store_get_generation(void)
{
    return __atomic_load_n(&s_generation, __ATOMIC_RELAXED);
}
