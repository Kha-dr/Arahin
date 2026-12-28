# Arahin Power Dock PCB (`12V ACC -> 5.0V` Stator-Protected Buck)

Self-contained [`tscircuit`](https://tscircuit.com) project for Goal 1's `22mm x 32mm` 2-layer automotive buck power supply module (`12V` motorcycle accessory/stator input to `5.0V` magnetic pogo dock output).

## Electrical Overview

- **Board:** `22mm x 32mm`, 2-layer FR4, 4x M2.5 corner mounting/potting holes (`2.7mm` drill at `±8.5mm, ±13.5mm`), bottom `GND` copper pour.
- **Input & Transient Protection:**
  - `J1`: 2-pin `2.54mm` `12V_ACC` header (`pin1=VIN_12V`, `pin2=GND`)
  - `F1`: `1A / 30V` `1206` resettable PPTC fuse (`1206L100/30NR`, JLCPCB `C7542958`)
  - `D1`: `SS24` (`SMA`) 40V 2A Schottky reverse-polarity protection (`C50645`)
  - `D2`: `SMAJ18A` (`SMA`) 400W unidirectional TVS load-dump clamp (`C908771`)
  - `C1` (`10uF 50V 1206`, `C13585`) + `C2` (`100nF 50V 0603`, `C14663`) input decoupling
- **60V Automotive Buck Stage (`LMR16006XDDCR`, `SOT-23-6`, `C87080`):**
  - `R_EN`: `100k` `0603` pull-up from `V_PROT` to `SHDN` (`C25803`)
  - `C3`: `100nF` `0603` bootstrap capacitor (`CB` to `SW`, `C14663`)
  - `D3`: `SS24` (`SMA`) catch Schottky (`GND` to `SW`, `C50645`)
  - `L1`: `10uH` `1210` shielded power inductor (`CBC3225T100KR`, `C90321`)
  - `R1` (`54.9k` 1% `0603`, `C23077`) + `R2` (`10k` 1% `0603`, `C25804`) feedback divider (`Vout = 0.765V * (1 + 54.9 / 10) ≈ 4.97V`)
- **Active-LOW `DOCK_EN` Auto-Shutoff Stage (Zero-Electrolysis Rain Protection):**
  - `Q1`: `MMBT3904` NPN transistor (`SOT-23`, JLCPCB `C20526`, `pin1=base`, `pin2=emitter`, `pin3=collector`) — `collector` to `SHDN`, `emitter` to `GND`, `base` to `DOCK_EN`
  - `R_BASE`: `220k` `0603` pull-up (`0603WAF2203T5E`, JLCPCB Basic `C22961`) from `V_PROT` to `DOCK_EN`
  - **HUD unmounted (`DOCK_EN` open):** `R_BASE` biases `Q1` ON, pulling `U1.SHDN` to `GND` so the pogo pins sit dead at `0.00V` even in rain with `12V ACC` ON.
  - **HUD mounted / Jumper bypass (`DOCK_EN` shorted to `GND`):** A sealed NO magnetic reed switch in the dock (or a 2.54mm jumper across `J2` `pin2`–`pin3` for always-on mode) pulls `DOCK_EN` to `GND`, turning `Q1` OFF so `R_EN` pulls `U1.SHDN` to `V_PROT` (`VOUT_5V = 5.0V`).
- **Output Stage:**
  - `C4` (`22uF 25V 1206`, `C12891`) + `C5` (`100nF 50V 0603`, `C14663`) output filter
  - `J2`: 3-pin `2.54mm` `5V_POGO` header (`pin1=VOUT_5V`, `pin2=GND`, `pin3=DOCK_EN`)

## Commands

Install dependencies (first time only):

```bash
npm install
```

Interactive browser preview (schematic, PCB, 3D view):

```bash
npm run dev
# or: tsci dev
```

Build & validate (runs TypeScript check, layout/DRC checks, and regenerates `out/`):

```bash
npm run typecheck
tsci check netlist
tsci check placement
tsci check pin_specification
tsci build
tsci check shorts
tsci check pcb-style
```

Regenerate SVG previews and JLCPCB manufacturing package in `out/`:

```bash
tsci export index.circuit.tsx -f schematic-svg -o out/schematic.svg
tsci export index.circuit.tsx -f pcb-svg -o out/pcb.svg
tsci export index.circuit.tsx -f gerbers -o out/gerbers.zip
tsci export index.circuit.tsx -f readable-netlist -o out/netlist.txt
```

## Uploading to JLCPCB

1. **PCB Fabrication:** Upload `out/gerbers.zip` directly on JLCPCB's order page (2-layer, `22mm x 32mm`, 1.6mm FR4, 1oz copper).
2. **PCB Assembly (SMT):** Enable **PCB Assembly** (Top side) and upload `out/bom.csv` and `out/pick_and_place.csv` (both are also bundled inside `out/gerbers.zip`).
3. **Through-Hole Headers (`J1`, `J2`):** Hand-solder the 12V wire leads and 5V pogo harness directly into `J1` / `J2` (or mark `J1`/`J2` as Do-Not-Assemble in JLCPCB's BOM confirmation step).
