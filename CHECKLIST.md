# Arahin: Master Implementation & Production Checklist

This document is the **single source of truth master checklist** consolidating all architectural plans, hardware security provisioning, motorcycle reliability engineering, PWA gating, and CapacitorJS native app publishing for the **Arahin HUD Ecosystem**.

---

## 🚦 Phase 1: Core Navigation & Web Backend Infrastructure (Status: COMPLETE ✅)

- [x] **Sliding-Window API Rate Limiter** ([`RateLimiter.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/server/RateLimiter.ts))
  - [x] Protect `/api/route` (30 req/min per IP)
  - [x] Protect `/api/geocode` (40 req/min per IP)
  - [x] Protect `/api/reverse-geocode` (60 req/min per IP)
  - [x] HTTP 429 responses with `Retry-After` and `X-RateLimit-*` headers
- [x] **Fetch Timeouts & Failover Resilience** ([`RoutesService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/RoutesService.ts))
  - [x] 8s timeout on Google Routes v2 / OSRM server routing with fallback
  - [x] 5s timeout on geocoding & reverse geocoding
  - [x] 4s timeout on road intersection graph extraction
- [x] **3D Perspective Projection Engine** ([`SpatialTransformationEngine.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/SpatialTransformationEngine.ts))
  - [x] True 3D perspective with forward look-ahead ($Y=154$ base offset)
  - [x] Horizon depth convergence & distance alpha fade
  - [x] Real OSM intersection branches (cross-street bearing projection)
- [x] **BLE Packet Protocol & Compression** ([`BlePacketProtocol.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/engine/BlePacketProtocol.ts))
  - [x] 4-bit nibble delta compression (50% vector reduction)
  - [x] TBT Delta compression (2–3 bytes for distance countdown updates)
  - [x] Combined frame packing ($< 30\text{ bytes}$ per frame)
  - [x] Spatial deadband jitter suppression ($1.5\text{ m}, 2^\circ$)
- [x] **Automated Test Coverage**: **81/81 unit tests passing** across 20 test suites; **0 errors/0 warnings** in `svelte-check`.

---

## 🔒 Phase 2: ESP32 Hardware Security & Factory Provisioning

- [ ] **OEM Key Generation & Management** ([`hardware/esp32/SECURITY_AND_FACTORY_PROVISIONING.md`](file:///C:/Users/abdka/Development/Arahin/hardware/esp32/SECURITY_AND_FACTORY_PROVISIONING.md))
  - [ ] Generate master RSA-3072 private signing key (`oem_private_key.pem`)
  - [ ] Extract public key digest (`public_key_digest.bin`)
  - [ ] Generate AES-256 Flash Encryption key (`flash_encryption_key.bin`)
  - [ ] Store master keys in secure offline vault (never committed to git)
- [ ] **Factory Provisioning Automation Script** (`hardware/esp32/scripts/provision_factory.py`)
  - [ ] Detect connected ESP32 on USB COM port
  - [ ] Burn `BLOCK_KEY0` with Secure Boot public key digest (read-locked)
  - [ ] Burn `BLOCK_KEY1` with Flash Encryption key (read-locked)
  - [ ] Enable `SECURE_BOOT_EN` (Secure Boot v2 release mode)
  - [ ] Enable `FLASH_CRYPT_CNT` (Flash Encryption release mode)
  - [ ] Configure **Secure Download Mode** (enables USB Web Flashing, blocks `read_flash` memory dumping)
  - [ ] Burn `JTAG_DISABLE` (permanently disable hardware debug pins)
- [ ] **PlatformIO Multi-Target Build Configuration** (`hardware/esp32/platformio.ini`)
  - [ ] `[env:community]`: Plaintext unsigned build for open-source DevKits
  - [ ] `[env:pro]`: Signed and encrypted production binary
- [ ] **Automated CI/CD Firmware Signing**
  - [ ] GitHub Actions / local build script to sign release binaries with `espsecure.py sign_data`

---

## ⚡ Phase 3: Motorcycle Electrical & Physical Hardware Engineering

- [ ] **12V Automotive Transient Surge Protection**
  - [ ] PCB design includes `SMAJ24A` TVS diode across 12V input (clamps 40V–60V stator load-dump spikes)
  - [ ] Reverse polarity protection Schottky diode
  - [ ] Automotive-grade step-down buck converter (TI `LM5008` or `TPS5430`) to 5V/3.3V
  - [ ] 100uF low-ESR electrolytic + ceramic decoupling capacitors
- [ ] **Sunlight Readability & Optics**
  - [ ] Select $\ge 800 - 1000\text{ nit}$ IPS display panel (GC9A01 1.28" Round or ST7789 1.54"/2.0" Square)
  - [ ] Optical bonding: Apply LOCA (Liquid Optical Clear Adhesive) between LCD glass and outer lens (eliminates glare & air-gap fogging)
  - [ ] Anti-reflective / anti-glare tempered top lens
- [ ] **Waterproofing & Condensation Control**
  - [ ] IP67 enclosure seal (ultrasonic weld or silicone O-ring gasket)
  - [ ] Micro Gore-Tex breathable vent membrane installed on bottom casing (equalizes air pressure, stops internal glass fogging)
  - [ ] Conformal coating applied to PCB components for vibration and moisture resistance
- [ ] **Handlebar Mount & Mechanicals**
  - [ ] Vibration-dampened 22mm / 28mm / 32mm handlebar clamp mount
  - [ ] Locking automotive JST-GH or molded waterproof M8 connector for 12V power

---

## 📱 Phase 4: PWA Commercial Two-Tier Gating & BLE OTA

- [ ] **Hardware Descriptor Handshake Gating** ([`BleService.ts`](file:///C:/Users/abdka/Development/Arahin/src/lib/services/BleService.ts))
  - [ ] Parse `FeatureFlags` byte from Descriptor packet (`0xAA`) on Bluetooth connection
  - [ ] Set `isProHardware` state dynamically in `spatialStore.ts`
- [ ] **Two-Tier UI & Feature Enforcement** ([`DisplaySettingsModal.svelte`](file:///C:/Users/abdka/Development/Arahin/src/lib/components/DisplaySettingsModal.svelte))
  - [ ] **Community Tier**: Free OSRM routing, default Monochrome/White theme, main route polyline
  - [ ] **Pro Tier**: Google Routes v2 with live traffic, 5 optical color themes (Amber Night-Vision, Emerald, Cyan, Monokai), real road intersections, Look-Ahead scrub mode, Bike Computer dashboard
  - [ ] **DIY Custom API Key**: Input field in settings allowing free makers to use their personal Google Maps API key
- [ ] **Wireless BLE OTA Updates** (`BleOtaService.ts`)
  - [x] Configure ESP32 dual partition table (`partitions_two_ota.csv`) with `app0` and `app1` fail-safe slots
  - [x] Implement real-time animated OTA progress screen (`HudRenderer::renderOtaScreen`) with safety warnings
  - [x] Implement BLE OTA packet receiver & Arduino `Update.h` integration in `BleGattServer`
  - [ ] PWA version check comparing ESP32 `FwMajor.FwMinor.FwPatch` against `/firmware/manifest.json`
  - [ ] 1-click wireless OTA update flow over Web Bluetooth directly from phone (`BleOtaService.ts`)

---

## 🤖 Phase 5: CapacitorJS Native Apps (Google Play Store & Apple App Store)

- [ ] **Capacitor Core Setup** ([`CAPACITOR_PLAN.md`](file:///C:/Users/abdka/Development/Arahin/CAPACITOR_PLAN.md))
  - [ ] `npm install @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios`
  - [ ] `npx cap add android` & `npx cap add ios`
  - [ ] Configure `capacitor.config.ts` (`appId: "com.arahin.hud"`, `appName: "Arahin HUD"`)
- [ ] **Native Platform Adapter Layer** (`src/lib/services/PlatformAdapter.ts`)
  - [ ] Bridge Web Bluetooth $\leftrightarrow$ `@capacitor-community/bluetooth-le`
  - [ ] Bridge Web Geolocation $\leftrightarrow$ native Google Play `FusedLocationProvider`
- [ ] **Battery Optimization & Android Doze Engineering**
  - [ ] Native Android Foreground Service (`START_STICKY`) with ongoing maneuver notification
  - [ ] One-time Doze mode exemption prompt (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`)
  - [ ] Adaptive GPS rate: 10Hz at $>50\text{km/h}$, 2Hz at city speeds, 0.2Hz when stopped at lights
  - [ ] 512-byte native BLE MTU burst transmission for minimal radio active time
- [ ] **Motorcycle Hardware Hooks**
  - [ ] Intercept `ACTION_MEDIA_BUTTON` / `KeyEvent` signals from Bluetooth headset/handlebar remotes
- [ ] **Dual App Storefront Publishing**
  - [ ] **Google Play Store**:
    - [ ] Target SDK 34/35+ compliance (`FOREGROUND_SERVICE_LOCATION`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`)
    - [ ] In-app prominent background location disclosure modal
    - [ ] Google Play In-App Updates (`@capawesome/capacitor-android-app-update`)
    - [ ] Build and sign Android App Bundle (`.aab`)
  - [ ] **Apple App Store**:
    - [ ] Native `CoreBluetooth` integration (seamless iPhone pairing)
    - [ ] iOS Background execution modes (`location`, `bluetooth-central`)
    - [ ] Build signed `.ipa` via Xcode for TestFlight & App Store review

---

## 🧪 Phase 6: Final Validation & Road Testing

- [ ] **Benchtop Electrical Test**:
  - [ ] Subject PCB input to 35V DC transient pulses; verify 3.3V/5V rails remain rock-solid without reset.
- [ ] **Thermal & Direct Sunlight Chamber Test**:
  - [ ] 65°C continuous operation for 2 hours under high brightness without thermal throttling.
- [ ] **Environmental Water Immersion Test**:
  - [ ] IP67 immersion test (1 meter depth for 30 minutes); check for zero water ingress or lens fogging.
- [ ] **Real-World Motorcycle Road Test**:
  - [ ] 50 km ride test validating BLE auto-reconnect on bike ignition cycle, silent auto-reroute on missed turns, and sunlight legibility.
