# Arahin 12V Motorcycle Power Dock Plan & Budget BOM

> **Goal:** Power any Kilas Arahin HUD (Waveshare 1.75-G, GC9A01, or ESP32-C3) directly from a motorcycle's **12V ignition (`ACC`)** using a **waterproof 2-pin magnetic pogo-pin dock** — zero exposed USB-C port on the handlebar, snap-on/snap-off in 1 second, and protected against automotive stator voltage spikes.
>
> **Recommended Fast Build (100% Non-Permanent, ~15 min, ~$6 / ~Rp 95k):**
> `Add-a-Circuit ACC Fuse Tap` → `2-pin Waterproof Quick-Disconnect` → `DD4012SA (fixed 5V) + 1A PPTC + SS24 + SMAJ18A` (in 15 mm heat-shrink) → `2-Pin Magnetic Pogo Pair` → `2-pin Dupont/JST Header Plug` on the board's `5V` & `GND` header pins (zero permanent soldering on the Waveshare or bike harness).

---

## 1. Two-Part Split Architecture

Never run raw 12V motorcycle stator power directly up to exposed handlebar pins. Split the system into two tiny modules:

```text
[ Motorcycle 12V Ignition (ACC) ]  <-- Key-ON = HUD ON, Key-OFF = 0V (no battery drain)
               │
               ▼
┌──────────────────────────────────────────────────────────┐
│  MODULE A: Under-Fairing Protection & Buck Box           │
│  (Tucked behind headlight / under seat, potted/sealed)   │
│                                                          │
│  12V ACC ─► [1A PPTC] ─► [SS34] ─┬─► [XL7015 / LM2596HV] │
│                            │     │      Buck (80V/60V)   │
│                        [SMBJ24A] [100µF 50V]   │         │
│                          TVS       Cap         ▼         │
│                            │     │          5.00V DC     │
│  GND ──────────────────────┴─────┴─────┬───────┘         │
│                                        │ [22µF + 0.1µF]  │
└────────────────────────────────────────┼─────────────────┘
                                         │ 22 AWG 2-core silicone wire
                                         ▼
┌──────────────────────────────────────────────────────────┐
│  MODULE B: Handlebar 2-Pin Magnetic Pogo Dock            │
│  - Carries ONLY regulated 5.0V + GND (safe & fused)      │
│  - Polarity-keyed N/S magnets (impossible to reverse)    │
│  - 0V dead when ignition is OFF (rain-safe when parked)  │
└────────────────────────────────────────┬─────────────────┘
                                         │ Snap-on gold pads
                                         ▼
┌──────────────────────────────────────────────────────────┐
│  Kilas HUD Enclosure (Completely Sealed — OTA Updates)   │
│  [Dock 5V Pad] ─► [SS14 OR-ing Diode] ─► Board 5V / VBUS │
│  [Dock GND Pad] ───────────────────────► Board GND       │
└──────────────────────────────────────────────────────────┘
```

### Why This Works So Well
- **No exposed USB-C port:** Because Arahin supports **Wireless BLE OTA**, you only use USB-C once on your desk, then seal the enclosure.
- **Zero battery drain:** Tapping the **ignition-switched 12V (`ACC`)** means the dock is completely dead (`0V`) when the key is off — rain on the empty dock cannot short or corrode energized pins.
- **Surge & vibration safe:** Motorcycle stators produce **35V–60V load-dump spikes** when revving or switching headlights. Standard 5V USB car chargers (rated 24V–30V) fry easily; an **XL7015 (80V max)** + **SMBJ24A TVS** survives effortlessly.

---

## 2. Parts List & Budget BOM

### Option A: Ultra-Budget Off-the-Shelf DIY (~$6.50 / ~Rp 105,000)
*Zero custom PCB required — every part is readily available on Shopee / Tokopedia / AliExpress.*

| Part | Spec / Recommended Model | Qty | Est. USD | Est. IDR | Role |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **High-Voltage Buck Module** | **XL7015** DC-DC Buck (`5V–80V` in → `5V` out, 0.8A) *or* **LM2596HV** (`60V` in) | 1 | $1.30 | Rp 20,000 | Clean 5.0V rail; survives stator spikes |
| **Magnetic Pogo Connector Pair** | 2-pin waterproof magnetic pogo pair (2.54mm–4.0mm pitch, 2A–3A rated, keyed N/S magnets) | 1 pair | $2.20 | Rp 35,000 | Snap-on/snap-off handlebar power dock |
| **TVS Diode (Load Dump)** | **SMBJ24A** (600W, 24V standoff) or **SMAJ24A** (400W) | 1 | $0.25 | Rp 4,000 | Clamps 40V–60V stator spikes to GND |
| **Reverse Polarity + OR-ing Diodes** | **SS34** (3A 40V Schottky) ×1 input + **SS14** (1A Schottky) ×1 inside HUD | 2 | $0.30 | Rp 5,000 | Blocks reversed wiring & protects PC USB during bench tests |
| **Resettable Fuse** | **1A 30V–60V PPTC** polyfuse (or inline 2A mini blade fuse) | 1 | $0.25 | Rp 4,000 | Short-circuit protection if dock pins get bridged |
| **Filter Capacitors** | `100µF 50V` low-ESR electrolytic + `22µF` & `0.1µF` ceramic (16V+) | 3 | $0.40 | Rp 6,000 | Smooths alternator ripple & BLE TX current bursts |
| **Ignition Fuse Tap** | Add-a-Circuit mini/micro blade fuse tap (taps horn/tail-light ACC fuse) | 1 | $0.80 | Rp 13,000 | Clean non-destructive 12V ACC tap (no cutting bike harness) |
| **Cable & Sealing** | 1m 22 AWG 2-core silicone wire + adhesive heat-shrink + neutral RTV silicone | 1 set | $1.00 | Rp 18,000 | Vibration-proof routing & waterproofing |
| **Total (DIY Tier)** | | | **~$6.50** | **~Rp 105,000** | |

> [!TIP]
> **Avoid standard `LM2596` (35V/40V) or `MP1584EN` (28V) modules without a TVS** — cheap clones fail on 12V motorcycle stators. Always pick **XL7015** (rated to **80V**) or **LM2596HV** (rated to **60V**).

---

### Option A2: Ultra-Compact Thumb-Sized Inline Build (~25×15×8 mm, ~$6.00 / ~Rp 95,000)
*Fits inside a single piece of 15 mm heat-shrink right behind the handlebar stem or headlight — no junction box needed.*

| Part | Compact Replacement | Size | Est. USD | Est. IDR | Why It's Safe & Tiny |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Tiny Fixed-5V Buck** | **DD4012SA** (6.5–40V in, fixed 5V, 1A) *or* **Mini MP1584EN Fixed-5V** (with `SMAJ18A`!) | `24×15×6 mm` (`17×11×4 mm` for MP1584) | $1.00–$1.50 | Rp 15,000–24,000 | Fixed 5V (no trimmer pot to vibrate loose); tiny footprint |
| **SMD TVS Diode** | **SMAJ18A** (SMA / DO-214AC, 400W, clamps <29V) | `4.5×2.6 mm` | $0.20 | Rp 3,000 | Clamps stator spikes below 29V so even a 40V/28V mini buck survives |
| **SMD Reverse + OR-ing Diodes** | **SS24** (SMA) input + **SS14** (`SOD-123`) inside HUD | `4.5×2.6 mm` / `2.7×1.6 mm` | $0.25 | Rp 4,000 | Solders directly onto buck pads & HUD pogo pad |
| **SMD Resettable Fuse** | **1206 SMD 1A PPTC** (30V–60V) | `3.2×1.6 mm` | $0.20 | Rp 3,000 | Grain-of-rice size; replaces bulky yellow radial fuse |
| **SMD Input/Output Caps** | `10µF 50V` **1206 MLCC** ceramic (input) + `10µF 16V` **0805** (output) | `3.2×1.6 mm` | $0.25 | Rp 4,000 | Replaces tall `100µF 50V` cylinder; plenty for ~200 mA HUD load |
| **Slim Magnetic Pogo** | Low-profile **2-pin 2.54mm magnetic pogo** (4–5 mm tall) | `12×6×5 mm` | $2.20 | Rp 35,000 | Sits flush inside handlebar cradle |
| **Inline ACC Wire Tap** | **Mini Posi-Tap** (20–22 AWG) or soldered splice + adhesive heat-shrink | `~5 mm` inline | $0.50 | Rp 8,000 | Replaces bulky blade fuse tap |
| **Wire & Heat-Shrink** | 1m 24 AWG 2-core silicone wire + 15 mm adhesive-lined heat-shrink | — | $1.00 | Rp 16,000 | Seal whole module into one waterproof capsule |
| **Total (Ultra-Compact)** | | **~25×15×8 mm** | **~$5.80** | **~Rp 92,000** | |

> [!TIP]
> **If designing Option B (Custom Mini-PCB):** Use TI **`LMR16006`** (`SOT-23-6`, 3×3 mm, **60V max input**, 0.6A — perfect for ESP32 HUDs!) + `SMAJ20A` + `1206 PPTC` + `SS24` on a **15×12 mm** board that fits *inside* the handlebar dock itself.

---

### Option B: Clean Mini-PCB + 3D-Printed Dock (~$14–$18 / ~Rp 225,000–290,000)
*Best if you plan to build 5+ units or want a sleek commercial finish.*

| Addition Over Option A | Est. USD | Est. IDR | Notes |
| :--- | :---: | :---: | :--- |
| Custom 25×20mm JLCPCB 2-layer protection + buck PCB (5 pcs) | $5.00 | Rp 80,000 | Combines `PPTC + SS34 + SMBJ24A + XL7015/TPS5430 + caps` into one tiny sealed module |
| 3D-printed **PETG / ASA** twist-lock handlebar mount | $3.00–$6.00 | Rp 50,000–95,000 | UV + heat resistant (avoid PLA — melts in tropical sun!) |
| M3 stainless hardware + rubber O-ring | $1.50 | Rp 25,000 | Vibration-resistant handlebar clamp |

---

## 3. Wiring the HUD Board Safely

| Board | Dock `5V` Pin | Dock `GND` Pin | Notes |
| :--- | :--- | :--- | :--- |
| **Waveshare S3-AMOLED-1.75** | `5V` / `VBUS` pad (via `SS14` diode) | `GND` pad | Draws ~150–250 mA peak @ 5V; AXP2101 regulates cleanly to 3.3V |
| **GC9A01 Round (ESP32-S3)** | `5V` / `VIN` pin (via `SS14` diode) | `GND` pin | Draws ~120–180 mA peak @ 5V |
| **ESP32-C3 + TFT / OLED** | `5V` pin (via `SS14` diode) | `GND` pin | Draws ~60–120 mA peak @ 5V |

### Critical Safety Detail: The `SS14` OR-ing Diode
Put one tiny **`SS14` Schottky diode** in series between the HUD's `5V` pogo pad and the board's `5V/VBUS` pin (`Anode → Pogo Pad`, `Cathode → Board 5V`):
- Drops only ~0.25V (`5.0V → 4.75V`, still well inside 5V spec — or set buck to **`5.20V`** so the board sees an exact **`4.95V`**!).
- Guarantees that if you ever plug USB-C into the HUD while testing on your desk, 5V from your laptop can **never** back-feed out onto the exposed pogo pads!

---

## 4. Mechanical & Waterproofing Best Practices

1. **Flat Pads vs. Spring Pins:**
   - Put the **spring-loaded pogo pins** on the **handlebar dock** (facing slightly downward/angled or recessed with a small drain channel) and the **flush gold contact pads** on the back of the **HUD enclosure**. Flush pads on the HUD are trivial to waterproof with `B-7000` or neutral-cure RTV silicone.
2. **Mechanical Retention (Don't Rely on Magnets Alone!):**
   - Potholes and speed bumps will knock a magnet-only mount off a motorcycle handlebar.
   - Use a **quarter-turn twist-lock (Garmin/QuadLock style) or snap-clip cradle** to hold the HUD mechanically, and let the **magnetic pogo connector** self-align the electrical contacts inside the cradle!
3. **Neutral-Cure Silicone Only:**
   - When potting the under-fairing buck box or sealing pogo pad backs, use **neutral-cure (oxime/alkoxy) RTV silicone** or **epoxy** — never acidic acetic-cure bathroom silicone (it corrodes copper traces).
4. **Drip Loop:**
   - Route the 2-core cable with a slight downward loop before entering the under-fairing box so rainwater drips off the cable instead of wicking into the housing.

---

## 5. Step-by-Step Build & Bench Test

1. **Pre-set Buck Voltage (BEFORE connecting any ESP32!):**
   - Power the `XL7015` / `LM2596HV` module from a 12V bench supply (or motorcycle battery).
   - Turn the trimmer pot until multimeter reads **`5.20V`** (compensates for the ~0.25V `SS14` OR-ing diode drop so the ESP32 receives ~4.95V; if skipping the diode, set **`5.00V`**).
   - Lock the trimmer screw with a tiny dab of nail polish or hot glue so vibration can't drift it.
2. **Build the Input Protection Stage:**
   - Wire `12V ACC → 1A PPTC → SS34 (band toward buck) → SMBJ24A (band to +12V, other end to GND) → 100µF 50V cap → Buck IN+`.
   - Test reverse polarity briefly on a current-limited bench supply: output must stay `0.00V` with zero heat.
3. **Verify Dock Polarity:**
   - Snap the magnetic pogo pair together and double-check `+5V` and `GND` with a multimeter **twice** before soldering to the HUD.
4. **Ignition Cycle Test on Bike:**
   - Tap an ignition-switched fuse (`ACC` — e.g. horn or tail light, verify 0V with key OFF and ~12.4V–14.4V with engine running).
   - Key ON → HUD boots to Standby QR in ~1.5s and auto-connects to PWA.
   - Rev engine to 6,000+ RPM → confirm stable 5.0V output with no HUD flicker or reboot.
   - Key OFF → HUD powers down cleanly; handlebar dock reads `0.00V`.

---

## 6. Parked CAD & Mini-PCB Tooling (When Moving Beyond DIY)

- **Mini-PCB (`12V → 5V` Protection + Buck)**: [`tscircuit`](https://tscircuit.com) (TypeScript/TSX Hardware-as-Code → direct JLCPCB Gerber + BOM + CPL export, zero KiCad install required).
- **3D-Printed Case & Magnetic Pogo Dock**: [`sculta`](https://github.com/wrong-nebula/sculta) (headless Rust CAD → watertight 3MF/STL/STEP + SVG blueprints).
