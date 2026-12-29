# Arahin Hardware & Manufacturing Master Checklist

This checklist is the dedicated guide for **PCB fabrication, silicon security provisioning, optical bonding, waterproof mechanical assembly, and quality assurance** for Kilas Arahin motorcycle HUD hardware.

---

## 1. 🔒 ESP32 Silicon Security & Factory Provisioning

Reference: [`hardware/esp32/SECURITY_AND_FACTORY_PROVISIONING.md`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/SECURITY_AND_FACTORY_PROVISIONING.md)

- [ ] **OEM Key Preparation (Offline / Vault)**
  - [ ] Generate RSA-3072 private key: `espsecure.py generate_signing_key --version 2 oem_private_key.pem`
  - [ ] Extract public key digest: `espsecure.py digest_rsa_public_key --keyfile oem_private_key.pem --output public_key_digest.bin`
  - [ ] Generate AES-256 Flash Encryption key: `espsecure.py generate_flash_encryption_key flash_encryption_key.bin`
- [ ] **Assembly Line eFuse Burning (One-Time per Board)**
  - [ ] Burn `BLOCK_KEY0`: `espefuse.py --port $PORT burn_key BLOCK_KEY0 public_key_digest.bin SECURE_BOOT_DIGEST0`
  - [ ] Burn `BLOCK_KEY1`: `espefuse.py --port $PORT burn_key BLOCK_KEY1 flash_encryption_key.bin FLASH_ENCRYPTION`
  - [ ] Enable Secure Boot: `espefuse.py --port $PORT burn_efuse SECURE_BOOT_EN 1`
  - [ ] Enable Flash Encryption: `espefuse.py --port $PORT burn_efuse FLASH_CRYPT_CNT 1`
  - [ ] Configure **Secure Download Mode** (enables Web Serial updates, locks memory dumping)
  - [ ] Disable JTAG: `espefuse.py --port $PORT burn_efuse JTAG_DISABLE 1`
- [ ] **Firmware Signing & Flashing**
  - [ ] Compile PlatformIO production binary: `pio run -e esp32_pro`
  - [ ] Sign binary: `espsecure.py sign_data --version 2 --keyfile oem_private_key.pem --output kilas_arahin_firmware_signed.bin .pio/build/esp32_pro/firmware.bin`
  - [ ] Flash initial signed bootloader, partition table, and firmware to board

---

## 2. ⚡ Automotive Electrical & Power Supply (12V Stator Protection)

- [ ] **Transient Spike Suppression (Load Dump)**
  - [ ] `SMAJ24A` (or `SMBJ24A`) 400W–600W TVS diode placed immediately at the 12V DC input jack
  - [ ] `SS34` / `B340A` 3A Schottky diode for reverse polarity protection
  - [ ] Input fuse: 1A fast-blow resettable PPTC fuse
- [ ] **DC-DC Step-Down Regulator**
  - [ ] Automotive-rated wide-input buck regulator (e.g. TI `LM5008`, `TPS5430`, or `MP1584EN`)
  - [ ] Input voltage rating $\ge 40\text{V}$ (safe against stator surges)
  - [ ] Stable 5.0V / 3.3V output rails with $<30\text{mV}$ peak-to-peak ripple under BLE transmit bursts
- [ ] **Filtering & Decoupling**
  - [ ] $100\mu\text{F}$ 50V low-ESR electrolytic capacitor at 12V input
  - [ ] $22\mu\text{F}$ and $0.1\mu\text{F}$ X7R ceramic capacitors adjacent to ESP32 $V_{DD}$ pins
- [ ] **Optional Battery Voltmeter Circuit**
  - [ ] High-precision $1\%$ tolerance resistor voltage divider ($100\text{k}\Omega / 10\text{k}\Omega$) connected to ADC pin (GPIO34/35) for live motorcycle battery health reporting

---

## 3. ☀️ Optical Bonding & Sunlight Legibility

- [ ] **Display Specification**
  - [ ] 1.28" Round GC9A01 LCD ($240\times240$) or 1.54"/2.0" ST7789 IPS LCD
  - [ ] Backlight brightness $\ge 800 - 1000\text{ nits}$ for direct sunlight visibility
- [ ] **Optical Bonding Process**
  - [ ] Apply UV-curable LOCA (Liquid Optical Clear Adhesive) glue between the LCD panel and outer tempered glass lens
  - [ ] Cure under 365nm UV chamber for 120 seconds
  - [ ] Confirm zero air gap, zero trapped dust/bubbles, and 100% elimination of internal reflections
- [ ] **Lens Coating**
  - [ ] Tempered Gorilla Glass with AR (Anti-Reflective) and AF (Anti-Fingerprint/Oleophobic) coating

---

## 4. 🌧️ Enclosure Mechanicals & Waterproofing (IP67)

- [ ] **Housing Sealing**
  - [ ] CNC machined anodized aluminum or UV-stabilized polycarbonate enclosure
  - [ ] Custom molded silicone perimeter O-ring gasket (compressed to $30\%$ deflection)
  - [ ] Stainless steel 304/316 M2.5 Torx case screws with rubber sealing washers
- [ ] **Anti-Condensation Breather**
  - [ ] Install micro Gore-Tex / ePTFE waterproof breathable acoustic vent on the bottom of the casing
  - [ ] Allows internal air pressure and humidity to equalize when moving from warm sunshine into cold rain, completely preventing internal glass fogging
- [ ] **PCB Conformal Coating**
  - [ ] Spray silicone/acrylic conformal coating (e.g. MG Chemicals 422B) over all PCB solder joints to prevent corrosion from humidity and road salt

---

## 5. 🧪 Factory QA Testing & Acceptance Criteria

- [ ] **Test 1: Hi-Pot & Voltage Surge Check**
  - [ ] Apply 36V DC pulse for 100ms; verify board continues operating without reset or component damage.
- [ ] **Test 2: Display & Touch Functional Test**
  - [ ] Run diagnostic pattern (Red, Green, Blue, White, Black screens) to check for dead pixels.
  - [ ] Verify capacitive touch swipe and single/double tap gestures.
- [ ] **Test 3: Bluetooth Range & Auto-Reconnect**
  - [ ] Verify steady 60 FPS BLE vector stream at 5-meter distance.
  - [ ] Power cycle 12V supply 10 times; verify smartphone PWA auto-reconnects within 3 seconds every cycle.
- [ ] **Test 4: Waterproof Seal Pressure Test**
  - [ ] IP67 chamber immersion (1 meter depth, 30 minutes); check for zero moisture ingress.
