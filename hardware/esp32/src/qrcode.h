/**
 * Minimal Embedded QR Code Generator in ANSI C
 * MIT License
 */

#ifndef QRCODE_H
#define QRCODE_H

#include <stdint.h>
#include <stdbool.h>
#include <string.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ECC_LOW      0
#define ECC_MEDIUM   1
#define ECC_QUARTILE 2
#define ECC_HIGH     3

#define QRCODE_BUFFER_SIZE(version) ((((version * 4 + 17) * (version * 4 + 17) + 7) / 8) + 1)

typedef struct {
    uint8_t version;
    uint8_t size;
    uint8_t ecc;
    uint8_t mode;
    uint8_t *modules;
} QRCode;

uint16_t qrcode_getBufferSize(uint8_t version);
int8_t qrcode_initText(QRCode *qrcode, uint8_t *modules, uint8_t version, uint8_t ecc, const char *text);
bool qrcode_getModule(QRCode *qrcode, uint8_t x, uint8_t y);

#ifdef __cplusplus
}
#endif

#endif // QRCODE_H
