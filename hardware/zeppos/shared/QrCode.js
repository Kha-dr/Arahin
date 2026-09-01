// @ts-nocheck
/**
 * Minimal Embedded QR Code Generator for Zepp OS (ANSI / JS Standard)
 * MIT License
 */

const NUM_ERROR_CORRECTION_CODEWORDS = [
  [7, 10, 15, 20],
  [10, 16, 26, 18],
  [15, 26, 18, 22],
  [20, 18, 26, 16]
];

const NUM_DATA_CODEWORDS = [
  [19, 16, 13, 9],
  [34, 28, 22, 16],
  [55, 44, 34, 26],
  [80, 64, 48, 36]
];

function reedSolomonMultiply(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >> 7) * 0x11D);
    z ^= ((y >> i) & 1) * x;
  }
  return z;
}

function reedSolomonCompute(data, dataLen, ecLen) {
  const generator = new Uint8Array(ecLen + 1);
  generator[0] = 1;
  let root = 1;
  for (let i = 0; i < ecLen; i++) {
    for (let j = i + 1; j > 0; j--) {
      generator[j] = generator[j] ^ reedSolomonMultiply(generator[j - 1], root);
    }
    root = reedSolomonMultiply(root, 0x02);
  }

  const ec = new Uint8Array(ecLen);
  for (let i = 0; i < dataLen; i++) {
    const factor = data[i] ^ ec[0];
    for (let j = 0; j < ecLen - 1; j++) {
      ec[j] = ec[j + 1] ^ reedSolomonMultiply(generator[j + 1], factor);
    }
    ec[ecLen - 1] = reedSolomonMultiply(generator[ecLen], factor);
  }
  return ec;
}

export function generateQrMatrix(text, version = 3, ecc = 0) {
  const size = version * 4 + 17;
  const matrix = Array.from({ length: size }, () => new Uint8Array(size));

  function setModule(x, y, isDark) {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      matrix[y][x] = isDark ? 1 : 0;
    }
  }

  function drawFinderPattern(x, y) {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const px = x + dx;
        const py = y + dy;
        if (px >= 0 && px < size && py >= 0 && py < size) {
          const isBlack = (dx >= 0 && dx <= 6 && (dy === 0 || dy === 6)) ||
                          (dy >= 0 && dy <= 6 && (dx === 0 || dx === 6)) ||
                          (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
          setModule(px, py, isBlack);
        }
      }
    }
  }

  // 1. Draw Finders & Timing Patterns
  drawFinderPattern(0, 0);
  drawFinderPattern(size - 7, 0);
  drawFinderPattern(0, size - 7);

  for (let i = 8; i < size - 8; i++) {
    const isDark = (i % 2 === 0);
    setModule(6, i, isDark);
    setModule(i, 6, isDark);
  }

  if (version >= 2) {
    // Alignment pattern
    const ax = size - 7;
    const ay = size - 7;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const isBlack = (dx === -2 || dx === 2 || dy === -2 || dy === 2 || (dx === 0 && dy === 0));
        setModule(ax + dx, ay + dy, isBlack);
      }
    }
  }

  // 2. Data payload
  const dataMax = NUM_DATA_CODEWORDS[version - 1][ecc];
  const ecCount = NUM_ERROR_CORRECTION_CODEWORDS[version - 1][ecc];
  const data = new Uint8Array(dataMax);

  let textLen = text.length;
  if (textLen + 2 > dataMax) textLen = dataMax - 2;

  data[0] = 0x40 | ((textLen >> 4) & 0x0F);
  data[1] = ((textLen & 0x0F) << 4);

  let bitPos = 12;
  for (let i = 0; i < textLen; i++) {
    const b = text.charCodeAt(i);
    for (let bit = 7; bit >= 0; bit--) {
      if ((b >> bit) & 1) {
        data[bitPos >> 3] |= (1 << (7 - (bitPos & 7)));
      }
      bitPos++;
    }
  }

  const padBytes = [0xEC, 0x11];
  let padIdx = 0;
  for (let i = (bitPos + 7) >> 3; i < dataMax; i++) {
    data[i] = padBytes[padIdx++ % 2];
  }

  const ec = reedSolomonCompute(data, dataMax, ecCount);
  const allCodewords = new Uint8Array(dataMax + ecCount);
  allCodewords.set(data, 0);
  allCodewords.set(ec, dataMax);

  // 3. Populate matrix
  let bitIndex = 0;
  let x = size - 1;
  let dir = -1;

  while (x > 0) {
    if (x === 6) x--;
    for (let count = 0; count < size; count++) {
      const y = (dir < 0) ? (size - 1 - count) : count;
      for (let col = 0; col < 2; col++) {
        const cx = x - col;
        const isReserved = (cx < 9 && (y < 9 || y >= size - 8)) ||
                           (cx >= size - 8 && y < 9) ||
                           (cx === 6 || y === 6) ||
                           (version >= 2 && cx >= size - 9 && cx <= size - 5 && y >= size - 9 && y <= size - 5);

        if (!isReserved) {
          let bit = false;
          if (bitIndex < allCodewords.length * 8) {
            const byteVal = allCodewords[bitIndex >> 3];
            bit = ((byteVal >> (7 - (bitIndex & 7))) & 1) !== 0;
            bitIndex++;
          }
          // Standard QR Mask 0: (x + y) % 2 === 0
          if ((cx + y) % 2 === 0) {
            bit = !bit;
          }
          setModule(cx, y, bit);
        }
      }
    }
    x -= 2;
    dir = -dir;
  }

  return { size, matrix };
}
