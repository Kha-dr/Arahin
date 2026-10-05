# Arahin Kilas HUD: Master Hardware Engineering & Custom PCB Plan

> **Document Version**: `v1.0.0`  
> **Target Display**: 1.28" Round GC9A01 IPS LCD (240×240) + CST816S Capacitive Touch  
> **Core MCU**: Espressif ESP32-S3 (Dual-Core 240MHz, 16MB Flash, 8MB PSRAM)  
> **Vehicle Power**: 12V Motorcycle Electrical System with Load-Dump Transient Protection  
> **GNSS Subsystem**: Modular Separate 10Hz GNSS Sensor (u-blox / ATGM336H)

---

## 🧭 1. Executive Summary & Strategy

This document outlines the complete hardware engineering plan for the **Arahin Kilas Motorcycle HUD**, supporting two development tracks:

1. **Track A (Rapid Prototyping & Modular Pod)**:  
   Using the **Waveshare ESP32-S3 Touch LCD 1.28"** board, an external 12V step-down harness with TVS surge protection, a separate 10Hz GPS module, and a 3D-printed handlebar clamp enclosure.
2. **Track B (Custom Production PCB & CNC Pod)**:  
   Designing a dedicated **circular 36mm custom PCB** incorporating the ESP32-S3 module, onboard automotive-grade 12V $\rightarrow$ 3.3V buck regulator, 12V battery monitoring ADC divider, optical LOCA glass bonding, and IP67 weather sealing with Gore-Tex breathing membrane.

```
                  ┌────────────────────────────────────────────────────────┐
                  │              12V MOTORCYCLE STATOR / ACCU              │
                  └───────────────────────────┬────────────────────────────┘
                                              │ 12V - 14.4V DC
                                              ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                             ELECTRICAL PROTECTION HARNESS                                │
│  • Reverse Polarity Schottky Diode                                                       │
│  • SMAJ24A 400W Transient Voltage Suppressor (TVS) Clamping                              │
│  • Automotive Buck Converter (TI LM5008 / TPS5430) ──► 5V / 3.3V DC (1.5A)               │
│  • 100kΩ / 10kΩ Precision Resistor Divider ──────────► ESP32 ADC1 (Accu Volts)          │
└─────────────────────────────────────────────┬────────────────────────────────────────────┘
                                              │
                                              ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                                 KILAS HUD POD (ESP32-S3)                                 │
│                                                                                          │
│   ╭───────────────────────╮         ╭──────────────────────╮         ╭─────────────────╮ │
│   │ 1.28" GC9A01 Round IPS│         │ CST816S Touch Screen │         │ ESP32-S3 N16R8  │ │
│   │ 240x240 RGB565 (SPI)  │         │ I2C Bus + Ext INT    │         │ Dual-Core 240MHz│ │
│   │ 40-80MHz SPI Bus      │         │ Swipe / Tap Gestures │         │ 16MB Flash/8M PS│ │
│   ╰───────────────────────╯         ╰──────────────────────╯         ╰────────┬────────╯ │
└───────────────────────────────────────────────────────────────────────────────┼──────────┘
                                                                                │ 4-Pin M8 /
                                                                                │ JST Cable
                                                                                ▼
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│                             SEPARATE EXTERNAL GNSS MODULE                                │
│  • Located on front windscreen / fairing (unobstructed sky view & zero screen EMI)       │
│  • Beitian BN-220 (u-blox M8) or Matek SAM-M10Q (u-blox M10) at 10Hz - 18Hz NMEA         │
│  • 4 Wires: VCC (3.3V), GND, TX (GPIO 44), RX (GPIO 43)                                  │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## ⚡ 2. Motorcycle Electrical Engineering & Power Stage

Motorcycles present one of the most violent electrical environments for electronics due to **starter load-dump spikes (40V–60V)**, stator inductive ringing, and alternator ripple.

### 2.1. Power Stage Schematic Architecture

```
12V In (+) ──► [Fuse 1A] ──► [Schottky SS34] ──► [TVS SMAJ24A] ──┬──► [TI TPS5430 / LM5008 Buck] ──► 3.3V
                                                                  │                 │
                                                                  │                 ▼
                                                                  │            [47uF + 100nF]
                                                                  │                 │
                                                                  ▼                 ▼
                                                        [100k / 10k Divider]   [ESP32-S3 VDD]
                                                                  │
                                                                  ▼
                                                          [ESP32 ADC1 (GPIO 1)]
```

### 2.2. Component Selection & Specifications

| Component | Part / Value | Purpose | Failure Mode Prevented |
| :--- | :--- | :--- | :--- |
| **Input Fuse** | 1A Fast-Blow SMD or Inline | Overcurrent protection | Short-circuit wiring fire |
| **Reverse Diode** | `SS34` (40V, 3A Schottky) | Reverse battery polarity protection | Blown MCU if battery hooked backwards |
| **TVS Diode** | `SMAJ24A` (400W Unidirectional) | Clamps voltage spikes $> 24\text{V}$ | Starter motor load dump destroying ICs |
| **DC-DC Buck** | TI `LM5008` or MPS `MP2315` | Efficient 12V $\rightarrow$ 3.3V/5V step-down | High thermal dissipation of linear LDOs |
| **Input Filtering**| $100\mu\text{F}$ Low-ESR Electro + $10\mu\text{F}$ Ceramic | Absorbs stator ripple & inductive kick | Microcontroller brownouts on ignition |
| **Accu Voltage Divider** | $R_1=100\text{k}\Omega\ (0.1\%), R_2=10\text{k}\Omega\ (0.1\%)$ | Scales $0\text{--}16\text{V}$ down to $0\text{--}1.45\text{V}$ for ADC | Accurately measures 12V accu health |
| **ADC Clamp Zener** | `BZX84C3V3` ($3.3\text{V}$ Zener) | Clamps ADC input to $\le 3.3\text{V}$ | Overvoltage pin destruction on ADC |

---

## 📌 3. ESP32-S3 Hardware Pinout Mapping

The pin allocation for the **Waveshare 1.28" Board** and the **Custom PCB (Track B)** is standardized below:

| Function | Pin Name | ESP32-S3 GPIO | Interface | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **Display SCLK** | `TFT_SCLK` | `GPIO 10` | SPI (40MHz) | Hardware SPI Clock |
| **Display MOSI** | `TFT_MOSI` | `GPIO 11` | SPI | Hardware SPI Data |
| **Display CS** | `TFT_CS` | `GPIO 9` | SPI Chip Select | Active LOW |
| **Display DC** | `TFT_DC` | `GPIO 8` | Data / Command | Low = Command, High = Data |
| **Display RST** | `TFT_RST` | `GPIO 12` | Reset | Hardware Reset (Active LOW) |
| **Display Backlight**| `TFT_BL` | `GPIO 40` | PWM (LEDC) | 4-step dimming (25%, 50%, 75%, 100%) |
| **Touch SDA** | `TP_SDA` | `GPIO 6` | I2C Data | CST816S Capacitive Touch |
| **Touch SCL** | `TP_SCL` | `GPIO 7` | I2C Clock | 400kHz Fast I2C |
| **Touch RST** | `TP_RST` | `GPIO 13` | Reset | Touch Controller Reset |
| **Touch INT** | `TP_INT` | `GPIO 5` | External Interrupt | Falling edge on touch gesture |
| **GPS UART RX** | `GPS_RX` | `GPIO 44` | UART1 RX | Receives NMEA stream from GPS (115200 baud) |
| **GPS UART TX** | `GPS_TX` | `GPIO 43` | UART1 TX | Sends 10Hz configuration commands to GPS |
| **12V Accu ADC** | `ACCU_SENSE` | `GPIO 1` | ADC1 Channel 0 | Voltage divider readout ($100\text{k}/10\text{k}$) |
| **Rotary A / Btn 1** | `INPUT_A` | `GPIO 2` | Digital In / Pullup | Rotary Encoder Phase A or Handlebar Button 1 |
| **Rotary B / Btn 2** | `INPUT_B` | `GPIO 3` | Digital In / Pullup | Rotary Encoder Phase B or Handlebar Button 2 |
| **Rotary Push / Btn 3**| `INPUT_SW` | `GPIO 4` | Digital In / Pullup | Rotary Push Button or Handlebar Button 3 |

---

## 🛰️ 4. Modular Separate GNSS System

### 4.1. Why Separate Placement is Mandatory
1. **Zero Display EMI Noise**: The high-speed 40–80MHz SPI display clock generates broad-spectrum RF noise. Keeping the GPS antenna $\ge 15\text{ cm}$ away improves satellite Time-To-First-Fix (TTFF) from $> 45\text{s}$ down to $< 12\text{s}$.
2. **Optimal Sky Angle**: The screen is angled toward the rider; the separate GPS puck can be mounted flat on the front windscreen / mirror stalk with a $360^\circ$ hemisphere view.

### 4.2. Recommended Module Options

```
   ┌────────────────────────────────────────────────────────────────────────┐
   │ 🏆 Option 1 (Recommended): Beitian BN-220 (u-blox M8)                  │
   │  • 10Hz NMEA Output, 72 Channels, Dual GPS + GLONASS                  │
   │  • Dimensions: 22 × 20 × 6 mm, Weight: 5.3g                           │
   │  • Built-in EEPROM (remembers 115200 baud and 10Hz rate permanently)   │
   │  • Cost: ~$7 USD                                                       │
   ├────────────────────────────────────────────────────────────────────────┤
   │ 💎 Option 2 (Pro / Extreme Precision): Matek SAM-M10Q (u-blox M10)     │
   │  • 10–18Hz Multi-Constellation (GPS, GLONASS, Galileo, BeiDou)         │
   │  • Ultra-low power consumption (15mA @ 3.3V)                           │
   │  • Best signal lock under dense forest canopies and city high-rises    │
   │  • Cost: ~$18 USD                                                      │
   └────────────────────────────────────────────────────────────────────────┘
```

### 4.3. Waterproof Interconnect Cable
- Use a **4-pin Aviation M8 Circular Threaded Connector** (IP67) or **JST-JWPF 4-pin** waterproof connector.
- This allows detaching the HUD screen pod from the handlebar without pulling the GPS antenna wiring out of the motorcycle fairing.

---

## 🛠️ 5. Mechanical Enclosure, Optics & Weatherproofing

```
                   ╭──────────────────────────────────╮
                .-'      ANTI-GLARE TEMPERED GLASS     '-.  (LOCA Bonded)
              .'   ┌────────────────────────────────┐   '.
              │    │  1.28" GC9A01 Round IPS Display│    │
              │    ├────────────────────────────────┤    │
              │    │  ESP32-S3 PCB (36mm Circular)  │    │
              │    ├────────────────────────────────┤    │
              │    │  O-Ring Silicone Seal Gasket   │    │
              │    └────────────────────────────────┘    │
              '.     GORE-TEX BREATHING VENT MEMBRANE   .'  (Anti-Fogging)
                '-     [ 22mm / 28mm HANDLEBAR CLAMP ]-'
                   ╰──────────────────────────────────╯
```

### 5.1. Optics & Sunlight Readability (LOCA Bonding)
- **The Issue**: Standard screens with an air gap between the LCD and outer plastic lens reflect $4\text{--}8\%$ of sunlight at each boundary, washing out the display under bright sun.
- **The Solution**: Apply **LOCA (Liquid Optical Clear Adhesive)** UV-curable glue between the GC9A01 glass and the top tempered cover lens. This index-matches the optical boundary, boosting perceived contrast by $> 300\%$.

### 5.2. IP67 Waterproofing & Anti-Fogging Vent
- **Condensation Management**: Trapped air inside a sealed pod condenses into water droplets when riding from hot sunlight into cold rain.
- **The Solution**: Install an adhesive **micro Gore-Tex breathable vent membrane** ($6\text{mm}$ disc) on the bottom shell. It allows air pressure and moisture vapor to equalize while blocking liquid water ingress (IP67).

### 5.3. Handlebar Mounting
- Modular clamp options:
  - **22mm ($7/8"$)**: Standard street / commuter handlebars.
  - **28.6mm ($1-1/8"$)**: Tapered Fatbar / Enduro / Adventure handlebars.
  - **Mirror Stem Mount**: M10 / M8 ball-head mount for scooter / sportbike mirror stalks.

---

## 💰 6. Bill of Materials (BOM) & Cost Estimation

### Track A: Rapid Prototyping Build (Modular Pod)
| Item | Description | Quantity | Est. Unit Cost |
| :--- | :--- | :---: | :---: |
| **Main Board** | Waveshare ESP32-S3 Touch LCD 1.28" | 1 | $16.00 |
| **GNSS Module** | Beitian BN-220 10Hz GPS | 1 | $7.00 |
| **12V Step-Down**| 12V to 5V 2A DC-DC Buck with TVS diode | 1 | $3.50 |
| **Cable & Plug** | 4-Pin M8 Waterproof Aviation Connector Cable | 1 | $3.00 |
| **Enclosure** | 3D-Printed PETG Pod + Acrylic Top Lens | 1 | $2.50 |
| **Mount** | 22mm/28mm Handlebar Clamp with M4 hardware | 1 | $3.00 |
| **Total Track A**| **Complete Working Motorcycle Prototype** | — | **~$35.00 USD** |

### Track B: Custom PCB Mass Production (50 Units Batch)
| Subsystem | Components Included | Est. Cost / Unit |
| :--- | :--- | :---: |
| **SMT PCBA (36mm)** | ESP32-S3-WROOM-1-N16R8, TI TPS5430 Buck, SMAJ24A TVS, Passives | $9.50 |
| **Display Panel** | GC9A01 1.28" Round IPS + CST816S Glass Panel | $5.20 |
| **Optical Bonding** | LOCA UV glue process + Tempered Anti-Glare Glass | $1.80 |
| **CNC Enclosure** | Anodized Aluminum 6061 Round Shell + Silicone O-ring | $8.00 |
| **GNSS Sensor** | Integrated ATGM336H / u-blox M8 module with M8 lead | $5.50 |
| **Vent & Mount** | Gore-Tex Vent sticker + CNC Handlebar Clamp | $2.50 |
| **Total Track B** | **Commercial-Grade Custom Motorcycle HUD Unit** | **~$32.50 USD** |

---

## 🚀 7. Step-by-Step Implementation Roadmap

```
[ Phase 1: Bench Prototype ] ──► [ Phase 2: 3D Pod Road Test ] ──► [ Phase 3: Custom PCB & CNC ]
• Flash Waveshare 1.28"        • 3D print PETG housing           • Design KiCAD 36mm round PCB
• Wire BN-220 GPS over UART    • Assemble 12V TVS buck harness   • SMT assembly at JLCPCB/PCBWay
• Verify 10Hz NMEA parsing     • 100km real-world vibration test • Factory RSA-3072 provisioning
```

### Action Items for Step 1 (Immediate Next Steps):
1. **Flash Firmware**: Run `pio run -e esp32_gc9a01_touch -t upload` on the Waveshare board.
2. **Wire GPS**: Connect GPS `TX` $\rightarrow$ `GPIO 44`, `RX` $\rightarrow$ `GPIO 43`, `VCC` $\rightarrow$ `3.3V`, `GND` $\rightarrow$ `GND`.
3. **Verify GNSS Stream**: Check Serial Monitor at 115200 baud for active NMEA satellite locks.
4. **Test Standalone Mode**: Swipe Up on the Standby Screen to trigger `/tracks/` follow mode without phone connected!
