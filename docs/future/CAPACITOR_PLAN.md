# Arahin: CapacitorJS Native Architecture & Mobile Optimization Plan

This plan details the transition and enhancement of Arahin using **CapacitorJS** to create native Android and iOS applications from the existing Svelte codebase. It specifically addresses **aggressive battery optimization, background survival on OEM Android ROMs, seamless iOS Bluetooth support, and native automotive features**.

---

## 1. 📱 Why CapacitorJS for Arahin?

CapacitorJS wraps our existing Svelte web app into native Android (Kotlin/Java) and iOS (Swift) binaries while sharing **99% of our UI and routing codebase**.

```mermaid
flowchart TD
    subgraph UI ["Shared Svelte Frontend Layer"]
        A[HUD Canvas & 3D Spatial Engine]
        B[Navigation Stores & Route UI]
    end

    subgraph Bridge ["Capacitor Native Bridge"]
        C[Platform Abstraction Layer]
    end

    subgraph Native ["Native Android & iOS Engines"]
        D1[Android Foreground Service & Sticky Notification]
        D2[FusedLocationProvider GPS with Adaptive Polling]
        D3[Native CoreBluetooth & Android BLE 512B MTU]
        D4[Doze Mode / Ignore Battery Optimization Bypass]
        D5[Handlebar & Headset Media Button KeyEvents]
    end

    UI --> Bridge
    Bridge --> Native
```

---

## 2. ⚡ Native Android vs. Web PWA Reliability Comparison

| Capability / Reliability Metric | 🌐 Mobile Web PWA | 🤖 Native Android with Capacitor |
| :--- | :--- | :--- |
| **Background Survival** | Suspended after ~30s if screen off (unless silent audio loop plays) | **100% Bulletproof** via Android Foreground Service (`START_STICKY`) |
| **OEM Battery Killers** *(MIUI, OneUI, EMUI)* | Web workers killed aggressively during rides | **Protected** via `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` whitelist |
| **iOS Bluetooth (iPhone)** | ❌ Safari blocks Web Bluetooth (Requires 3rd party browser) | ✅ **Full Native CoreBluetooth** out-of-the-box on App Store |
| **GPS Accuracy & Power Drain** | Constant maximum GPS power (drains phone battery) | **Adaptive Polling**: 10Hz when moving fast, 0.2Hz when stopped at traffic lights |
| **BLE MTU Negotiation** | Locked to 23–64 bytes by web browser | **512-byte MTU** negotiated natively (faster vector stream, lower radio on-time) |
| **Physical Button Hooks** | Limited to Web MediaSession play/pause | **Direct Handlebar KeyEvents** (Volume, Headset click, OTG USB controllers) |
| **Offline Map Storage** | IndexedDB subject to browser 50MB–2GB quota cleanup | **Unlimited SQLite / Filesystem storage** for multi-gigabyte offline maps |

---

## 3. 🔋 Battery Optimization & Android Doze Engineering

Riders often ride for 4–8 hours without plugging their phone into a charger. Native Android APIs reduce battery consumption by **up to 60%** compared to a mobile browser:

### A. Adaptive GPS Polling via `FusedLocationProviderClient`
Instead of querying the GPS chip at a flat, power-hungry rate:
* **Highway Speed ($>50\text{ km/h}$)**: 10 Hz high-accuracy GPS polling for smooth curve vectors.
* **City Speed ($20–50\text{ km/h}$)**: 2 Hz polling (sufficient for street intersections).
* **Traffic Light / Idling ($<3\text{ km/h}$)**: Throttles to 0.2 Hz (1 update every 5 seconds), shutting down the phone's GPS RF receiver to save battery.
* **Stationary Detection**: Uses Google's `ActivityRecognitionClient` (accelerometer-based) to detect when the motorcycle is parked, placing GPS in deep sleep.

### B. Radio Power Reduction via 512-Byte BLE MTU
* In web browsers, small MTU packets require the Bluetooth radio to stay in high-power TX state for multiple packets per frame.
* With native Android BLE (`BluetoothGatt.requestMtu(512)`), an entire frame (Road Vector + Crossroads + TBT) is sent in a **single 5ms radio burst**, allowing the Bluetooth chip to enter ultra-low-power sleep between frames.

### C. True Android Foreground Service (`START_STICKY`)
* Creates a persistent Android Notification with active maneuver arrows and distance.
* Android's Low Memory Killer (LMK) will **never kill** a foreground service, guaranteeing the HUD stream never disconnects even when switching to music or camera apps.

### D. Doze Mode & OEM Battery Saver Whitelisting
* Prompts the rider once during onboarding to add Arahin to Android's battery whitelist via `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`.
* Prevents Xiaomi (MIUI/HyperOS), Samsung, and Huawei background killer daemons from putting the GPS and Bluetooth threads to sleep in pockets.

---

## 4. 🏍️ Unique Native Motorcycle Features

### A. Seamless iPhone / iOS App Store Support
* Apple permanently restricts Web Bluetooth in iOS Safari to push developers toward native apps.
* Capacitor's `@capacitor-community/bluetooth-le` uses iOS native `CoreBluetooth` under the hood, enabling instant one-tap Bluetooth pairing on iPhone with zero workarounds.

### B. Handlebar & Helmet Bluetooth Media Button Hooks
* Intercepts `ACTION_MEDIA_BUTTON` and Android `KeyEvent` hardware buttons:
  * **Volume Up / Single Click**: Toggle HUD / Bike Computer dashboard.
  * **Volume Down / Double Click**: Activate scale-aware Look-Ahead mode.
  * **Long Press**: Recenter GPS navigation.

### C. Hardwired USB OTG Mode (`@capacitor-community/usb-serial`)
* For custom motorcycle cockpits where wireless Bluetooth isn't desired:
* Allows plugging a USB-C cable directly from the phone mount into the ESP32 HUD, providing simultaneous 5V charging and zero-latency wired serial streaming.

---

## 5. 📦 Recommended Capacitor Plugin Architecture

```json
{
  "dependencies": {
    "@capacitor/core": "^7.0.0",
    "@capacitor/android": "^7.0.0",
    "@capacitor/ios": "^7.0.0",
    "@capacitor-community/bluetooth-le": "^6.0.0",
    "@capacitor-community/keep-awake": "^6.0.0",
    "@capacitor/geolocation": "^7.0.0",
    "@capacitor/app": "^7.0.0",
    "@capacitor/preferences": "^7.0.0",
    "@capawesome/capacitor-android-foreground-service": "^6.0.0"
  }
}
```

---

## 5. 🏪 Dual Storefront Publishing (Google Play Store & Apple App Store)

Publishing to both official app stores transforms Arahin into a mainstream, consumer-ready commercial product:

```mermaid
flowchart TD
    subgraph Build ["Unified Svelte + Capacitor Build"]
        A[npm run build] --> B[npx cap sync]
    end

    subgraph AndroidBuild ["Google Play Store (.aab)"]
        B --> C1[Android App Bundle]
        C1 --> D1[Google Play Services FusedLocation]
        C1 --> D2[Play Core In-App Updates]
        C1 --> D3[Google Play Storefront Distribution]
    end

    subgraph iOSBuild ["Apple App Store (.ipa)"]
        B --> C2[iOS Archive Xcode]
        C2 --> E1[Native CoreBluetooth Engine]
        C2 --> E2[iOS Background Modes]
        C2 --> E3[Apple App Store Distribution]
    end
```

### A. Google Play Store Specific Advantages & Requirements

1. **Seamless 1-Tap Installation**:
   - Removes the friction of browser "Add to Home Screen" PWA prompts that confuse non-technical riders.
   - Boosts organic search discovery for keywords like *"Motorcycle HUD"*, *"ESP32 Navigation"*, and *"Bike Computer"*.

2. **Google Play In-App Updates (`PlayCoreAppUpdate`)**:
   - Automatically prompts riders to install new updates immediately or in the background without needing manual APK downloads.

3. **Google Play Services GNSS Precision**:
   - Access to raw dual-frequency (L1+L5) GPS hardware data and Google GNSS dead-reckoning (accelerometer + gyroscope sensor fusion when riding through tunnels/underpasses).

4. **Google Play Store Policy & Permission Compliance**:
   - Configured with Android 14/15 (Target SDK 34/35+) compliant foreground service types:
     ```xml
     <service
       android:name="com.arahin.hud.NavigationForegroundService"
       android:foregroundServiceType="location|connectedDevice"
       android:exported="false" />
     ```
   - Includes **Prominent In-App Disclosure Dialog** explaining that background GPS is strictly used for real-time HUD vector streaming to the handlebar display.

---

### B. Apple App Store Specific Advantages

1. **Native CoreBluetooth**:
   - Bypasses Apple's Web Bluetooth restriction in Mobile Safari, allowing instant Bluetooth pairing from iPhone.
2. **iOS Background Modes**:
   - Configured with `location` and `bluetooth-central` background execution modes.
3. **Lock Screen Live Activities**:
   - Displays live upcoming maneuvers directly on iPhone Lock Screen and Dynamic Island during rides.

---

## 6. 📦 Recommended Capacitor Plugin Architecture

```json
{
  "dependencies": {
    "@capacitor/core": "^7.0.0",
    "@capacitor/android": "^7.0.0",
    "@capacitor/ios": "^7.0.0",
    "@capacitor-community/bluetooth-le": "^6.0.0",
    "@capacitor-community/keep-awake": "^6.0.0",
    "@capacitor/geolocation": "^7.0.0",
    "@capacitor/app": "^7.0.0",
    "@capacitor/preferences": "^7.0.0",
    "@capawesome/capacitor-android-foreground-service": "^6.0.0",
    "@capawesome/capacitor-android-app-update": "^6.0.0"
  }
}
```

---

## 7. 🗺️ Capacitor Implementation Roadmap

### Phase 1: Capacitor Core Setup
- [ ] Initialize Capacitor in the project (`npm install @capacitor/core @capacitor/cli`).
- [ ] Add Android platform target (`npx cap add android`).
- [ ] Add iOS platform target (`npx cap add ios`).
- [ ] Configure `capacitor.config.ts` with app package ID `com.arahin.hud`.

### Phase 2: Native Platform Abstraction Layer
- [ ] Create `src/lib/services/PlatformAdapter.ts`:
  - Automatically switches between Web Bluetooth API (on web) and `@capacitor-community/bluetooth-le` (on native).
  - Automatically switches between Web Geolocation and native `FusedLocationProvider`.
- [ ] Configure Android `AndroidManifest.xml` with required motorcycle permissions:
  - `ACCESS_FINE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`
  - `BLUETOOTH_SCAN`, `BLUETOOTH_CONNECT`
  - `FOREGROUND_SERVICE_LOCATION`, `FOREGROUND_SERVICE_CONNECTED_DEVICE`
  - `WAKE_LOCK`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`

### Phase 3: Android Foreground Service & Battery Optimization
- [ ] Implement native Foreground Service with sticky navigation notification.
- [ ] Add one-time Doze mode exemption prompt in app onboarding.
- [ ] Implement speed-based adaptive GPS polling rate to extend phone battery life during 6+ hour rides.

### Phase 4: Handlebar KeyEvents & App Store Publishing
- [ ] Hook headset / handlebar Bluetooth remote button events (`ACTION_MEDIA_BUTTON`) to HUD gestures.
- [ ] Build signed Android App Bundle (`.aab`) with Google Play In-App Updates.
- [ ] Build and sign iOS IPA package for Apple TestFlight and App Store review.
