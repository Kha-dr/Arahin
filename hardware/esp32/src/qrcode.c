/**
 * Minimal Embedded QR Code Generator in ANSI C
 * MIT License
 */

#include "qrcode.h"

static const uint16_t NUM_ERROR_CORRECTION_CODEWORDS[4][4] = {
    {  7, 10, 15, 20 },
    { 10, 16, 26, 18 },
    { 15, 26, 18, 22 },
    { 20, 18, 26, 16 }
};

static const uint16_t NUM_DATA_CODEWORDS[4][4] = {
    { 19, 16, 13,  9 },
    { 34, 28, 22, 16 },
    { 55, 44, 34, 26 },
    { 80, 64, 48, 36 }
};

uint16_t qrcode_getBufferSize(uint8_t version) {
    return QRCODE_BUFFER_SIZE(version);
}

static void setModule(QRCode *qrcode, uint8_t x, uint8_t y, bool value) {
    uint16_t offset = y * qrcode->size + x;
    if (value) {
        qrcode->modules[offset >> 3] |= (1 << (7 - (offset & 7)));
    } else {
        qrcode->modules[offset >> 3] &= ~(1 << (7 - (offset & 7)));
    }
}

bool qrcode_getModule(QRCode *qrcode, uint8_t x, uint8_t y) {
    if (x >= qrcode->size || y >= qrcode->size) return false;
    uint16_t offset = y * qrcode->size + x;
    return (qrcode->modules[offset >> 3] & (1 << (7 - (offset & 7)))) != 0;
}

static void drawFinderPattern(QRCode *qrcode, uint8_t x, uint8_t y) {
    for (int8_t dy = -1; dy <= 7; dy++) {
        for (int8_t dx = -1; dx <= 7; dx++) {
            int16_t px = x + dx;
            int16_t py = y + dy;
            if (px >= 0 && px < qrcode->size && py >= 0 && py < qrcode->size) {
                bool isBlack = (dx >= 0 && dx <= 6 && (dy == 0 || dy == 6)) ||
                               (dy >= 0 && dy <= 6 && (dx == 0 || dx == 6)) ||
                               (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
                setModule(qrcode, px, py, isBlack);
            }
        }
    }
}

static void drawAlignmentPattern(QRCode *qrcode, uint8_t x, uint8_t y) {
    for (int8_t dy = -2; dy <= 2; dy++) {
        for (int8_t dx = -2; dx <= 2; dx++) {
            bool isBlack = (dx == -2 || dx == 2 || dy == -2 || dy == 2 || (dx == 0 && dy == 0));
            setModule(qrcode, x + dx, y + dy, isBlack);
        }
    }
}

static void drawTimingPatterns(QRCode *qrcode) {
    for (uint8_t i = 8; i < qrcode->size - 8; i++) {
        bool isBlack = (i % 2 == 0);
        setModule(qrcode, 6, i, isBlack);
        setModule(qrcode, i, 6, isBlack);
    }
}

static uint8_t reedSolomonMultiply(uint8_t x, uint8_t y) {
    uint8_t z = 0;
    for (int8_t i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >> 7) * 0x11D);
        z ^= ((y >> i) & 1) * x;
    }
    return z;
}

static void reedSolomonCompute(const uint8_t *data, uint8_t dataLen, uint8_t *ec, uint8_t ecLen) {
    uint8_t generator[30];
    generator[0] = 1;
    for (uint8_t i = 0; i < ecLen; i++) {
        generator[i + 1] = 0;
    }
    uint8_t root = 1;
    for (uint8_t i = 0; i < ecLen; i++) {
        for (int16_t j = i + 1; j > 0; j--) {
            generator[j] = generator[j] ^ reedSolomonMultiply(generator[j - 1], root);
        }
        root = reedSolomonMultiply(root, 0x02);
    }

    for (uint8_t i = 0; i < ecLen; i++) {
        ec[i] = 0;
    }

    for (uint8_t i = 0; i < dataLen; i++) {
        uint8_t factor = data[i] ^ ec[0];
        for (uint8_t j = 0; j < ecLen - 1; j++) {
            ec[j] = ec[j + 1] ^ reedSolomonMultiply(generator[j + 1], factor);
        }
        ec[ecLen - 1] = reedSolomonMultiply(generator[ecLen], factor);
    }
}

int8_t qrcode_initText(QRCode *qrcode, uint8_t *modules, uint8_t version, uint8_t ecc, const char *text) {
    if (version < 1 || version > 4 || ecc > 3) return -1;

    qrcode->version = version;
    qrcode->size = version * 4 + 17;
    qrcode->ecc = ecc;
    qrcode->modules = modules;

    uint16_t bufferSize = qrcode_getBufferSize(version);
    memset(modules, 0, bufferSize);

    // 1. Draw Finders & Timing Patterns
    drawFinderPattern(qrcode, 0, 0);
    drawFinderPattern(qrcode, qrcode->size - 7, 0);
    drawFinderPattern(qrcode, 0, qrcode->size - 7);
    drawTimingPatterns(qrcode);

    if (version >= 2) {
        drawAlignmentPattern(qrcode, qrcode->size - 7, qrcode->size - 7);
    }

    // 2. Data payload assembly
    uint8_t dataCodewordsMax = NUM_DATA_CODEWORDS[version - 1][ecc];
    uint8_t ecCodewords = NUM_ERROR_CORRECTION_CODEWORDS[version - 1][ecc];

    uint8_t data[120];
    memset(data, 0, sizeof(data));

    uint16_t textLen = strlen(text);
    if (textLen + 2 > dataCodewordsMax) {
        textLen = dataCodewordsMax > 2 ? dataCodewordsMax - 2 : 0;
    }

    // Byte Mode Header: Mode=0100 (4), Count=textLen (8 bits)
    data[0] = 0x40 | ((textLen >> 4) & 0x0F);
    data[1] = ((textLen & 0x0F) << 4);

    uint16_t bitPos = 12;
    for (uint16_t i = 0; i < textLen; i++) {
        uint8_t b = (uint8_t)text[i];
        for (int8_t bit = 7; bit >= 0; bit--) {
            if ((b >> bit) & 1) {
                data[bitPos >> 3] |= (1 << (7 - (bitPos & 7)));
            }
            bitPos++;
        }
    }

    // Padding codewords
    uint8_t padBytes[2] = { 0xEC, 0x11 };
    uint8_t padIdx = 0;
    uint8_t currentDataBytes = (bitPos + 7) >> 3;
    for (uint8_t i = currentDataBytes; i < dataCodewordsMax; i++) {
        data[i] = padBytes[padIdx % 2];
        padIdx++;
    }

    // 3. Error correction
    uint8_t ec[40];
    reedSolomonCompute(data, dataCodewordsMax, ec, ecCodewords);

    // 4. Populate matrix
    uint8_t allCodewords[160];
    memcpy(allCodewords, data, dataCodewordsMax);
    memcpy(allCodewords + dataCodewordsMax, ec, ecCodewords);
    uint16_t totalCodewords = dataCodewordsMax + ecCodewords;

    uint16_t bitIndex = 0;
    int8_t x = qrcode->size - 1;
    int8_t dir = -1;

    while (x > 0) {
        if (x == 6) x--; // Skip vertical timing pattern
        for (int16_t count = 0; count < qrcode->size; count++) {
            int16_t y = (dir < 0) ? (qrcode->size - 1 - count) : count;
            for (int8_t col = 0; col < 2; col++) {
                int16_t cx = x - col;
                // Check if reserved (finders/timing/alignment)
                bool isReserved = (cx < 9 && (y < 9 || y >= qrcode->size - 8)) ||
                                  (cx >= qrcode->size - 8 && y < 9) ||
                                  (cx == 6 || y == 6);
                if (version >= 2 && cx >= qrcode->size - 9 && cx <= qrcode->size - 5 && y >= qrcode->size - 9 && y <= qrcode->size - 5) {
                    isReserved = true;
                }

                if (!isReserved) {
                    bool bit = false;
                    if (bitIndex < totalCodewords * 8) {
                        uint8_t byteVal = allCodewords[bitIndex >> 3];
                        bit = ((byteVal >> (7 - (bitIndex & 7))) & 1) != 0;
                        bitIndex++;
                    }
                    // Standard QR Mask 0: (x + y) % 2 == 0
                    if ((cx + y) % 2 == 0) {
                        bit = !bit;
                    }
                    setModule(qrcode, cx, y, bit);
                }
            }
        }
        x -= 2;
        dir = -dir;
    }

    return 0;
}
