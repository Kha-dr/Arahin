# Arahin: Commercial Pro & Community Two-Tier Architecture Plan

This document outlines the complete architecture, feature breakdown, hardware security, and implementation checklist for the **Arahin Two-Tier System**:

1. **🆓 Community / Free Edition** (Open-source, DIY maker-friendly, self-hosted/public OSRM).
2. **👑 Commercial Pro Edition** (Factory-sealed, automotive-grade IP67 hardware, Secure Boot v2, Google Routes v2, BLE OTA updates, capacitive touch & handlebar remote controls).

---

## 1. 📊 Feature Matrix & Product Breakdown

| Feature / Capability     | 🆓 Community Edition (DIY Makers)                   | 👑 Commercial Pro Edition (Genuine Hardware)                                                     |
| :----------------------- | :-------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| **Hardware Build**       | Raw ESP32 DevKit (DIY soldering, 3D printed case)   | Factory-sealed IP67 enclosure, 800+ nit optically bonded screen, automotive 12V surge protection |
| **Silicon Security**     | Unsigned plaintext binary (`esptool`), open eFuses  | **Secure Boot v2 (RSA-3072) + AES-256 Flash Encryption** (Anti-cloning)                          |
| **Flashing & Updates**   | Manual USB-C Web Serial Flashing                    | **Wireless BLE Over-The-Air (OTA)** directly from PWA + USB Recovery                             |
| **Routing Engine**       | Free Public OSRM / OpenStreetMap (Zero cost to OEM) | **Google Routes API v2 (Real-time traffic, 2-Wheeler)** + Dedicated OSRM failover                |
| **3D Road Topography**   | Main centerline vector only (Section A)             | **Real Road Graph Intersections** (Section B side-streets & crossroads)                          |
| **Look-Ahead Mode**      | Fixed to live GPS position                          | **Scale-Aware Look-Ahead Mode** (Pan & preview upcoming curves/elevation)                        |
| **Optical Color Themes** | 1 Theme (Classic Monochrome / White)                | **5 Optical Themes** (Amber Night-Vision, Emerald, Cyan, Monokai, High-Contrast)                 |
| **Hardware Interaction** | Passive display output                              | **Capacitive Touch Screen & Handlebar Remote Signals** (`0xBB` control protocol)                 |
| **Dashboards**           | Standard 3D HUD Navigation                          | **Dual Mode**: 3D HUD + Bike Computer Trip Telemetry Dashboard                                   |
| **API Rate Limits**      | Public fair-use tier (30 req/min)                   | High-priority commercial quota allocation                                                        |

---

## 2. 🔒 ESP32 Hardware Security (Anti-Cloning & IP Protection) & Web Flasher

### How Hardware Security Interacts with the Web Serial Flasher ([`EspFlasherService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/EspFlasherService.ts))

The Web Serial flasher communicates with the ESP32 via its ROM bootloader over USB serial. Hardware security changes how this interaction works:

```mermaid
flowchart TD
    subgraph Factory ["1. Factory Assembly (One-time via USB)"]
        F1["Burn eFuse Encryption Key (BLOCK_KEY1)"] --> F2["Enable Secure Boot v2 & Secure Download Mode"]
        F2 --> F3["Flash Initial Signed Firmware Binary"]
    end

    subgraph PostSale ["2. Customer Updates (Post-Sale)"]
        P1["Signed & Encrypted .bin on Web Server"]
        P1 --> P2["Web Serial Flasher (via Secure Download Mode)"]
        P1 --> P3["Wireless BLE OTA (Directly from PWA)"]
    end
```

#### A. Flash Dumping Prevention (Anti-Cloning)

- **Without Hardware Security (Default)**: Any customer or competitor can plug the ESP32 into a PC and run `esptool.py read_flash` to dump your entire firmware into a `.bin` file, reverse-engineer it, and flash it onto cheap cloned hardware.
- **With Flash Encryption Enabled**: If someone dumps the flash chip, all code and assets are AES-256 encrypted scrambled gibberish. Cloned ESP32 chips without your burned eFuse key will crash on boot.

#### B. Flasher Compatibility Matrix

| ESP32 Security State                        | Can Web Flasher Still Flash Firmware?  | Can Someone Steal Firmware via Serial?                        |
| :------------------------------------------ | :------------------------------------- | :------------------------------------------------------------ |
| **Open / Development** _(Default)_          | ✅ Yes (Plaintext `.bin`)              | ❌ No protection (Flash can be dumped)                        |
| **Secure Download Mode** _(Recommended)_    | ✅ Yes (Signed `.bin` only)            | ✅ **Protected** (`read_flash` command is locked by hardware) |
| **UART ROM Disabled** (`UART_DOWNLOAD_DIS`) | ❌ No (USB Serial completely disabled) | ✅ **Max Protection** (Updates must be done via BLE OTA)      |

> [!TIP]
> **Use Secure Download Mode for Commercial Hardware.** This allows the Web Flasher to push firmware updates to customers over USB while permanently disabling the `read_flash` memory-dumping command!

#### C. Protecting the Public Web Binary (`/firmware/kilas_arahin_firmware.bin`)

- If your firmware binary is stored as an unencrypted static file on your web server, a competitor can download your `.bin` file directly from their browser's Network tab.
- **Solution**: The `.bin` file hosted on your server is **pre-encrypted and signed with your private OEM key**. Only genuine ESP32 boards with your factory-burned hardware key can boot it.

---

## 3. 🛠️ Step-by-Step Security Implementation Guide

### Step 1: Generate Your Master OEM Private Key (Do this ONCE)

Keep this `.pem` key file secret and backed up. **Never share or upload this file to GitHub or your public web server.**

```bash
# 1. Generate RSA-3072 private signing key
espsecure.py generate_signing_key --version 2 oem_private_key.pem

# 2. Extract public key digest (this is burned into the chip)
espsecure.py digest_rsa_public_key --keyfile oem_private_key.pem --output public_key_digest.bin

# 3. Generate AES-256 Flash Encryption Key
espsecure.py generate_flash_encryption_key flash_encryption_key.bin
```

---

### Step 2: Factory Provisioning (Burn eFuses into Your Genuine ESP32)

When assembling hardware at the factory, plug in the USB cable and run this one-time script:

```bash
# 1. Burn the public key digest into eFuse BLOCK_KEY0 (hardware read-locked)
espefuse.py --port COM3 burn_key BLOCK_KEY0 public_key_digest.bin SECURE_BOOT_DIGEST0

# 2. Burn the Flash Encryption key into eFuse BLOCK_KEY1 (hardware read-locked)
espefuse.py --port COM3 burn_key BLOCK_KEY1 flash_encryption_key.bin FLASH_ENCRYPTION

# 3. Enable Secure Boot v2 and Secure Download Mode
espefuse.py --port COM3 burn_efuse SECURE_BOOT_EN 1
espefuse.py --port COM3 burn_efuse FLASH_CRYPT_CNT 1

# 4. Permanently disable JTAG hardware debugging (prevents chip reverse engineering)
espefuse.py --port COM3 burn_efuse JTAG_DISABLE 1
```

> [!CAUTION]
> **eFuses are physical microscopic fuses on the silicon.** Once burned, they **cannot be undone or erased**. Always test your provisioning script on one sacrificial dev board first!

---

### Step 3: Build & Sign Your Firmware Binary

Whenever you compile new firmware in PlatformIO or ESP-IDF, sign it with your master private key before uploading it to your web server:

```bash
# Sign your compiled binary with your OEM Private Key
espsecure.py sign_data --version 2 \
  --keyfile oem_private_key.pem \
  --output kilas_arahin_firmware_signed.bin \
  .pio/build/esp32/firmware.bin
```

---

### Step 4: Host on Web Server for Web Flasher & BLE OTA

Place `kilas_arahin_firmware_signed.bin` in your public `/firmware/` directory.

- **On Your Genuine Hardware**: The internal ROM verifies the RSA signature against `BLOCK_KEY0`. Since it matches, it boots seamlessly.
- **On Any Cloned / Competitor Hardware**: The chip does not possess your burned eFuse key. The ROM bootloader halts instantly with `Secure Boot verification failed`, rendering the cloned board completely unusable.

---

## 4. ⚡ Critical Motorcycle Hardware Engineering (The Top Failure Points)

Motorcycles are harsh electrical and physical environments. Commercial HUD hardware typically faces these failure modes:

### A. Automotive Electrical Protection (12V Stator Spikes)

- **The Problem**: Motorcycle charging systems produce massive transient voltage spikes (called _Load Dump_, up to **40V–60V**) when the starter engages or the rectifier fluctuates. Cheap 5V USB buck converters will burn out within months.
- **The Fix**: Use automotive-grade DC-DC regulators (e.g., TI `LM5008` or `TPS5430`) paired with a **TVS Diode** (like `SMAJ24A`) and reverse-polarity Schottky protection.

### B. Sunlight Readability & Optical Bonding

- **The Problem**: A standard 300-nit indoor LCD becomes completely invisible under direct tropical/desert sunlight.
- **The Fix**:
  - Select displays with **$\ge 600 - 1000\text{ nits}$ brightness** (or transflective IPS panels).
  - Use **Optical Bonding** (LOCA glue between display glass and outer casing lens) to eliminate internal reflections and air-gap fogging.

### C. IP67 Waterproofing & Anti-Fogging

- **The Problem**: When riding from warm sun into cold rain, trapped air inside the enclosure condenses water droplets on the inside of the glass.
- **The Fix**: Add a miniature **Gore-Tex breathable acoustic/vent membrane** to equalize air pressure and humidity while blocking liquid water.

---

## 5. 📲 Over-The-Air (OTA) Updates via Web Bluetooth

For commercial products, customers will not plug USB cables into a computer to update firmware.

- **Dual OTA Partition Table**: Configure ESP32 with `app0` and `app1` dual partitions so updates are fail-safe (rolls back if flash is interrupted).
- **Wireless PWA Flashing**: When you release a firmware update, the PWA automatically detects the new version from [`EspFlasherService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/EspFlasherService.ts) or a static JSON manifest and flashes the ESP32 wirelessly over Bluetooth in ~30–45 seconds.

---

## 6. 📋 Implementation Checklist

### A. Hardware & Silicon Checklist (`hardware/esp32/`)

- [ ] **Custom 36mm Round PCB Design (Kilas Pro Hardware)**: Design 4-layer circular PCB with ESP32-S3-WROOM-1-N16R8, onboard TI TPS5430 12V buck, `SMAJ24A` TVS diode, 12V voltage divider, and 4-pin waterproof M8 connector for external GNSS.
- [ ] **Factory Provisioning Script**: Create `hardware/esp32/scripts/provision_factory.py` to automate key generation and eFuse burning on COM ports.
- [ ] **PlatformIO Multi-Target Build**:
  - `[env:community]`: Builds plaintext binary for standard open-source DevKits.
  - `[env:pro]`: Builds signed binary with `CONFIG_SECURE_BOOT_V2_ENABLED=y` and `CONFIG_SECURE_FLASH_ENC_ENABLED=y`.
- [x] **Dual OTA Partition Table**: Configure partition table (`partitions_two_ota.csv`) with `app0` and `app1` fail-safe slots for wireless BLE updates.
- [ ] **12V Transient Surge Protection**: Verify PCB includes `SMAJ24A` TVS diode + reverse Schottky protection + TI `LM5008` / `TPS5430` automotive buck converter.
- [ ] **Waterproofing & Anti-Fogging**: Confirm IP67 enclosure seal + Gore-Tex acoustic/breathing vent membrane.
- [ ] **Sunlight Readability**: Use $\ge 800\text{ nit}$ optically bonded display (GC9A01 circular or ST7789 rectangular).

### B. PWA & Web Application Checklist

- [x] **Sliding-Window API Rate Limiter**: Active on `/api/route`, `/api/geocode`, and `/api/reverse-geocode` ([`RateLimiter.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/server/RateLimiter.ts)).
- [x] **Routing Timeouts & Fallbacks**: 8s timeout with automatic OSRM/Nominatim failover ([`RoutesService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/RoutesService.ts)).
- [ ] **Hardware Descriptor Gating (`0xAA`)**: Parse `FeatureFlags` in `BleService.ts` to automatically set `isProHardware`.
- [ ] **Graceful UI Adaptation (Two-Tier Enforcement)**:
  - **Pro Hardware Exclusives**: Unlocks Google Routes v2 + Traffic, 5 Optical Color Themes, Real OSM Intersections, Look-Ahead Scrubbing, Standalone 10Hz GNSS Trail Follower, Adaptive Deadband 16B Logger + 0xFE Sync, and Multi-Track LittleFS Manager.
  - **Community Hardware**: Defaults to free OSRM routing, Minimalist Monochrome White theme, live tethered navigation, basic speedometer, 12V Accu Voltage & Dual Battery readout, and 2x2 Telemetry Dashboard.
  - **Custom API Key**: Input field allowing DIY makers to supply their personal Google Maps API key.
- [ ] **Wireless BLE OTA Updater**: Implement `BleOtaService.ts` in PWA to push firmware updates wirelessly over Web Bluetooth.

### C. Server & Deployment Checklist

- [x] Server-side API key hiding (Google Routes API key never bundled into client JS).
- [ ] Automated CI/CD firmware signing step that signs `.bin` binaries on git release tags.
- [ ] Version manifest JSON endpoint (`/firmware/manifest.json`) reporting latest `FwMajor.FwMinor.FwPatch` for OTA checks.
