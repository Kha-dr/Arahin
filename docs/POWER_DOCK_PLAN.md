# Arahin 12V Motorcycle Power Dock Plan & Budget BOM

> **Goal:** Power any Kilas Arahin HUD (`Waveshare S3-AMOLED-1.75`, `ESP32-2432S028R CYD 2.8"`, or `ESP32-C3 + 1.3" / 0.42" OLED`) directly from a motorcycle's **12V ignition (`ACC`)** using a **waterproof 2-pin magnetic pogo-pin dock** — zero exposed USB-C port on the handlebar, snap-on/snap-off in 1 second, **0.00V dead when unmounted** (even with ignition ON in rain), and protected against automotive stator voltage spikes.
>
> **Recommended Fast Build (100% Non-Permanent, ~15 min, ~$6 / ~Rp 95k):**
> `Add-a-Circuit ACC Fuse Tap` → `2-pin Waterproof Quick-Disconnect` → `DD4012SA (fixed 5V) + 1A PPTC + SS24 + SMAJ18A` (in 15 mm heat-shrink) → `2-Pin Magnetic Pogo Pair` → `2-pin Dupont/JST Header Plug` on the board's `5V` & `GND` header pins (zero permanent soldering on the Waveshare or bike harness).

---

## 1. Two-Part Split Architecture

Never run raw 12V motorcycle stator power directly up to exposed handlebar pins. Split the system into two tiny modules:

```text
[ Motorcycle 12V Ignition (ACC) ]  <-- Key-ON = Armed, Key-OFF = 0V (no battery drain)
               │
               ▼
┌──────────────────────────────────────────────────────────────────┐
│  MODULE A: Under-Fairing Protection & Buck Box                   │
│  (Tucked behind headlight / under seat, potted/sealed)           │
│                                                                  │
│  12V ACC ─► [1A PPTC] ─► [SS24/34] ─┬─► [LMR16006 / XL7015 Buck] │
│                            │        │       ▲  EN/SHDN           │
│                        [SMBJ24A] [100µF]    │  (or AO3401 on 5V) │
│                          TVS       Cap   [MMBT3904 + 220k]       │
│                            │        │       ▲                    │
│  GND ──────────────────────┴────────┴──┬────┼──────┐             │
│                                        │    │      │             │
│   (Optional Jumper: DOCK_EN ──► GND    │    │      ▼             │
│    for Always-ON ACC mode)             │    │   5.00V DC         │
└────────────────────────────────────────┼────┼──────┼─────────────┘
                                         │    │      │ 22 AWG 3-core
                                     GND │ DOCK_EN   │ 5V (silicone)
                                         ▼    │      ▼
┌──────────────────────────────────────────────────────────────────┐
│  MODULE B: Handlebar Quarter-Turn Magnetic Pogo Dock             │
│  - Pogo pins carry ONLY 5.0V + GND (0.00V dead when unmounted!)  │
│  - Sealed NO Reed Switch (MKA-10110 / GPS-14A) inside dock:      │
│    shorts DOCK_EN ─► GND ONLY when HUD trigger magnet is locked  │
│  - Twist-Lock TPU/PETG Weather Cap (quarter_turn_weather_cap)    │
│    shields pins from rain spray & road grit when riding bare     │
└────────────────────────────────────────┬─────────────────────────┘
                                         │ Quarter-turn lock + pogo
                                         ▼
┌──────────────────────────────────────────────────────────────────┐
│  Kilas HUD Enclosure (Completely Sealed — BLE OTA Updates)       │
│  - Embedded ∅5×1.5 mm N52 trigger magnet in quarter-turn bayonet │
│  [Dock 5V Pad] ─► [SS14 OR-ing Diode] ─► Board 5V / VBUS         │
│  [Dock GND Pad] ───────────────────────► Board GND               │
└──────────────────────────────────────────────────────────────────┘
```

### Why This Works So Well
- **No exposed USB-C port:** Because Arahin supports **Wireless BLE OTA**, you only use USB-C once on your desk, then seal the enclosure.
- **Zero battery drain:** Tapping the **ignition-switched 12V (`ACC`)** means the system is completely dead (`0V`) when the key is off — rain on the parked dock cannot short or corrode energized pins.
- **Unmounted + Riding in Rain protection (Zero Electrolysis):** Rainwater has enough resistance that it won't trip a 1A fuse, *but* leaving live `5V` across exposed wet pogo pins during a ride without the HUD mounted drives **electrolysis and galvanic corrosion** — rapidly pitting gold plating and eating spring contacts into green copper salts. A **3-wire harness (`5V`, `GND`, `DOCK_EN`)** with a sealed **Normally-Open (NO) magnetic reed switch** (`MKA-10110` / `GPS-14A`) inside the dock shorts `DOCK_EN` to `GND` **only** when the HUD's embedded `∅5×1.5 mm` N52 trigger magnet locks into the quarter-turn bay. Unmounted pogo pins stay **0.00V dead** even with ignition ON in a downpour (a simple `DOCK_EN → GND` jumper restores always-on ACC mode if you skip the reed switch). Add the **Twist-Lock TPU/PETG Weather Cap** (`quarter_turn_weather_cap.sculta`) to physically keep rain spray and road grit off the pins when unmounted.
- **Surge & vibration safe:** Motorcycle stators produce **35V–60V load-dump spikes** when revving or switching headlights. Standard 5V USB car chargers (rated 24V–30V) fry easily; an **LMR16006 (60V)** / **XL7015 (80V)** + **SMAJ18A / SMBJ24A TVS** survives effortlessly.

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
| Custom 25×20mm JLCPCB 2-layer protection + buck PCB (5 pcs) | $5.00 | Rp 80,000 | Combines `PPTC + SS24/34 + SMAJ18A/SMBJ24A + LMR16006/XL7015 + caps` into one tiny sealed module |
| **0V Rain Auto-Shutoff Add-On** (reed + magnet + switch) | ~$0.50 | ~Rp 8,000 | Sealed `MKA-10110` / `GPS-14A` NO reed switch + `∅5×1.5 mm` N52 HUD magnet + `MMBT3904` + `220k` resistor (for `LMR16006` / bucks with `EN`/`SHDN`), or `AO3401` P-MOSFET high-side switch (for DIY fixed bucks without `EN`) |
| 3D-printed **PETG / ASA** twist-lock handlebar mount + **TPU/PETG weather cap** | $3.00–$6.00 | Rp 50,000–95,000 | UV + heat resistant (avoid PLA — melts in tropical sun!); `quarter_turn_weather_cap.sculta` seals empty dock |
| M3 stainless hardware + rubber O-ring | $1.50 | Rp 25,000 | Vibration-resistant handlebar clamp |

#### How the ~$0.50 Auto-Shutoff Circuit Works
- **For `LMR16006` PCB / bucks with `EN`/`SHDN` (`MMBT3904` + `220k`):** A `220k` pull-up holds `DOCK_EN` and the `MMBT3904` NPN base high when unmounted, clamping the buck's active-high `SHDN` pin to `GND` (`0.00V` out). When the HUD locks in, the `MKA-10110` reed switch shorts `DOCK_EN` to `GND`, turning `MMBT3904` off so the buck's `R_EN` pull-up enables `5.0V` output.
- **For DIY fixed bucks without `EN` (`DD4012SA` / `MP1584EN`):** Place an **`AO3401` P-MOSFET** in series on the `5V` output (`Source → Buck 5V`, `Drain → Pogo 5V`) with a `220k` resistor from `Gate` to `Source` and `Gate` wired to `DOCK_EN`. Unmounted = `V_GS = 0V` (OFF, `0.00V` at pins); mounted = reed pulls `Gate` to `GND` (`V_GS = -5V`, ON).
- **Optional Bypass:** Short `DOCK_EN` → `GND` at Module A (or run a 2-core cable) for always-on ACC mode without a reed switch.

---

## 3. Wiring the HUD Board Safely

| Board | Dock `5V` Pin | Dock `GND` Pin | Notes |
| :--- | :--- | :--- | :--- |
| **Waveshare S3-AMOLED-1.75** | `5V` / `VBUS` pad (via `SS14` diode) | `GND` pad | Draws ~150–250 mA peak @ 5V; AXP2101 regulates cleanly to 3.3V |
| **ESP32-2432S028R CYD 2.8"** | `5V` / `VIN` pin (via `SS14` diode) | `GND` pin | Draws ~180–260 mA peak @ 5V (2.8" TFT + backlight) |
| **ESP32-C3 + 1.3" / 0.42" OLED** | `5V` pin (via `SS14` diode) | `GND` pin | Draws ~50–120 mA peak @ 5V |

### Critical Safety Detail: The `SS14` OR-ing Diode
Put one tiny **`SS14` Schottky diode** in series between the HUD's `5V` pogo pad and the board's `5V/VBUS` pin (`Anode → Pogo Pad`, `Cathode → Board 5V`):
- Drops only ~0.25V (`5.0V → 4.75V`, still well inside 5V spec — or set buck to **`5.20V`** so the board sees an exact **`4.95V`**!).
- Guarantees that if you ever plug USB-C into the HUD while testing on your desk, 5V from your laptop can **never** back-feed out onto the exposed pogo pads!

---

## 4. Mechanical & Waterproofing Best Practices

1. **Flat Pads vs. Spring Pins:**
   - Put the **spring-loaded pogo pins** on the **handlebar dock** (facing slightly downward/angled or recessed with a small drain channel) and the **flush gold contact pads** on the back of the **HUD enclosure**. Flush pads on the HUD are trivial to waterproof with `B-7000` or neutral-cure RTV silicone.
2. **Mechanical Retention + Rain Shielding (Don't Rely on Magnets Alone!):**
   - Potholes and speed bumps will knock a magnet-only mount off a motorcycle handlebar.
   - Use a **quarter-turn twist-lock (Garmin/QuadLock style) or snap-clip cradle** to hold the HUD mechanically, and let the **magnetic pogo connector** self-align the electrical contacts inside the cradle!
   - Embed the `∅5×1.5 mm` N52 trigger magnet inside the HUD bayonet so it aligns over the dock's potted `MKA-10110` reed switch only when twisted into the locked position, and carry the **Twist-Lock TPU/PETG Weather Cap** (`quarter_turn_weather_cap.sculta`) to shield the empty dock from road grit and spray.
3. **Neutral-Cure Silicone Only:**
   - When potting the under-fairing buck box or sealing pogo pad backs, use **neutral-cure (oxime/alkoxy) RTV silicone** or **epoxy** — never acidic acetic-cure bathroom silicone (it corrodes copper traces).
4. **Drip Loop:**
   - Route the 3-core cable (`5V`, `GND`, `DOCK_EN`) with a slight downward loop before entering the under-fairing box so rainwater drips off the cable instead of wicking into the housing.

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
   - Key ON (unmounted) → if reed auto-shutoff is installed, empty handlebar dock must read `0.00V` (test `5.0V` output by locking the HUD in place, touching a test magnet to the reed zone, or temporarily jumpering `DOCK_EN → GND`).
   - Key ON (HUD mounted) → HUD boots to Standby QR in ~1.5s and auto-connects to PWA.
   - Rev engine to 6,000+ RPM → confirm stable 5.0V output with no HUD flicker or reboot.
   - Key OFF → HUD powers down cleanly; handlebar dock reads `0.00V`.

---

## 6. Parked CAD & Mini-PCB Tooling (When Moving Beyond DIY)

- **Mini-PCB (`12V → 5V` Protection + Buck)**: [`tscircuit`](https://tscircuit.com) (TypeScript/TSX Hardware-as-Code → direct JLCPCB Gerber + BOM + CPL export, zero KiCad install required).
- **3D-Printed Case & Magnetic Pogo Dock**: [`sculta`](https://github.com/wrong-nebula/sculta) (headless Rust CAD → watertight 3MF/STL/STEP + SVG blueprints).
