# Power Dock CAD (`sculta` 0.5.1)

Universal, board-agnostic 3D-printable mechanical twist-lock dock and under-fairing power box for any Kilas Arahin HUD (Waveshare 1.75" round, GC9A01 round, ESP32-C3 square TFT, or 0.96" OLED enclosure).

A **Garmin/Wahoo-style quarter-turn bayonet** (`3.0 mm` male bayonet height in a `3.3 mm` receiver cavity floor, with a `1.2 mm` neck undercut over the `1.0 mm` retaining ring for `+0.20 mm` undercut lock clearance) carries 100% of motorcycle shock and vibration loads; the **center 2-pin spring-loaded pogo pins** only make electrical `5V/GND` contact once twisted and locked.

## Directory Layout

- `universal/` — Board-agnostic bayonet pucks, bike receivers, and power box (exports in `universal/out/`).
- `boards/<board_id>/` — Board-specific enclosures keyed by ESP32 board profile ID (exports in `boards/<board_id>/out/`). Currently `boards/waveshare_s3_amoled_175/`; future profiles (`esp32_c3_tft_240`, etc.) slot into `boards/<board_id>/`.

## Parts

### Universal (`universal/`)

- [`universal_quarter_turn_puck.sculta`](./universal/universal_quarter_turn_puck.sculta) — **HUD-side ultra-minimal adapter** (`32.0 mm` OD × `4.8 mm` total circular profile): `32.0 mm` OD × `1.8 mm` beveled circular flange (`4× ∅2.2 mm` M2 holes on a `26.8 mm` bolt circle at `45°/135°/225°/315°`, or 3M VHB tape), Garmin-style male bayonet (`22.0 mm` OD neck × `3.0 mm` proud, `29.4 × 7.6 × 1.8 mm` locking wings leaving a `1.2 mm` undercut for `+0.20 mm` lock clearance and seating flush in a `3.3 mm` receiver cavity), centered `11.5 × 5.0 × 1.8 mm` 2-pin pogo pad recess, two `∅2.0 mm` (`4.0 mm` pitch) wire pass-through holes, and a blind `∅5.2 × 1.6 mm` trigger magnet recess at `(0, +6.9)` (rotates `90°` CW onto dock reed pocket at `(+6.9, 0)`).
- [`quarter_turn_weather_cap.sculta`](./universal/quarter_turn_weather_cap.sculta) — **Twist-lock waterproof weather cap** for riding with the HUD unmounted (`33.5 mm` OD × `5.4 mm` total profile, `40.05 mm` across tether lug): `33.5 mm` OD × `2.4 mm` solid rain-shedding beveled cap (`0.9 mm` outer rain bevel) with 18 perimeter grip flutes and a tangential tether/lanyard eyelet lug (`∅3.0 mm` hole at `x = +19.8 mm`), paired with the exact `22.0 mm` OD × `3.0 mm` proud Garmin male bayonet (`29.4 × 7.6 × 1.8 mm` wings, `1.2 mm` undercut). Zero pogo cutouts, wire holes, or trigger magnet — completely watertight over the dock cavity while keeping the reed switch OPEN (`0.00V`).
- [`quarter_turn_gopro_dock.sculta`](./universal/quarter_turn_gopro_dock.sculta) — **Bike-side ultra-minimal receiver → 2-prong GoPro adapter** (`~18.7 mm` total height): `33.5 mm` OD × `6.2 mm` circular housing with top bevel (`30.2 mm` ID × `2.3 mm` locking cavity, `22.6 mm` ID × `1.0 mm` retaining ring with `8.4 mm` entry slots at `0°/180°`; `3.3 mm` total depth from top to cavity floor), centered `11.5 × 5.0 × 2.2 mm` 2-pin pogo pocket (oriented `90°` from entry slots), sealed underside blind pocket (`2.6 × 11.0 × 2.2 mm` at `x = +6.9 mm`, `3.1 mm` wall separation from pogo, `0.7 mm` sealed roof) + `2.2 mm` underside wire channel (`>= 1.55 mm` clear of pogo) for a mini NO reed switch (`MKA-10110` / `GPS-14A`) routing into the `∅3.8 mm` rear cable exit notch, and compact 2-prong GoPro mount (`13.5 mm` OD × `2.8 mm` thick prongs, `3.2 mm` gap, `12.5 mm` drop, `∅5.2 mm` M5 hole).
- [`quarter_turn_band_dock.sculta`](./universal/quarter_turn_band_dock.sculta) — **Bike-side ultra-low-profile O-ring / band handlebar dock**: `33.5 mm` OD × `8.5 mm` tall circular receiver puck with an underside concave handlebar saddle (`R = 13.0 mm` trough, `2.4 mm` deep, for `22–28.6 mm` bars/stems), four straight `45°` radial lugs at `45°/135°/225°/315°` (`9.5 mm` wide × `6.5 mm` tall out to `R = 22.5 mm`, `1.6 mm` rounded outer tips, `R = 3.0 mm` concave root fillets, `3.8 mm` solid base floor, and `3.2 × 2.7 mm` filleted O-ring grooves), `30.2 mm` ID × `2.3 mm` locking cavity, `22.6 mm` ID × `1.0 mm` retaining ring (`8.4 mm` entry slots at `0°/180°`; `3.3 mm` cavity floor depth), centered `11.5 × 5.0 × 2.2 mm` 90°-offset pogo pocket, sealed underside blind reed-switch pocket (`2.6 × 11.0 mm` at `x = +6.9 mm`, `2.2 mm` deep above the `z = 2.4 mm` saddle apex, `0.6 mm` sealed roof, `3.1 mm` separation from pogo) + `2.2 mm` underside wire channel (`>= 1.55 mm` clear of pogo), and `∅3.8 mm` rear cable exit.
- [`power_module_box.sculta`](./universal/power_module_box.sculta) — **Under-fairing potting box** for `22 × 32 mm` 12V→5V mini-PCB: `27.0 × 37.0 × 14.0 mm` outer body, `23.0 × 33.0 × 11.5 mm` open-top cavity (`2.5 mm` floor, `2.0 mm` walls), dual `4.5 × 5.5 mm` end cable-entry notches, and `6.0 × 12.0 × 3.0 mm` side zip-tie flanges (`4.5 × 2.5 mm` slots).

### Board-Specific Cases (`boards/`)

- [`waveshare_175_quarter_turn_case.sculta`](./boards/waveshare_s3_amoled_175/waveshare_175_quarter_turn_case.sculta) (`waveshare_s3_amoled_175`) — **Waveshare ESP32-S3-Touch-AMOLED-1.75 threaded watch-case** (`front_bezel` + `rear_body`) with **screw-on bezel & integrated Garmin quarter-turn male bayonet**: `55.0 mm` OD × `14.4 mm` assembled body (`49.4 mm` ID cavity, `44.2 mm` front touch-glass opening with chamfered lip and 24 outer grip flutes). `front_bezel` screws onto `rear_body` via a **2-turn `1.8 mm` pitch coarse watch-case thread** (`0.28 mm` radial print clearance) with an internal shoulder at `z = 12.3 mm` that gently clamps the `10.40 mm` board onto the `1.8 mm` rear seat without glue or screws (unscrews cleanly for bench USB-C/buttons). `rear_body` is **completely sealed 360° around the perimeter (no USB-C, PWR, or BOOT cutouts)** for full waterproofing (HUD wakes via ACC power/touch and updates via BLE OTA), with the rear `22.0 mm` OD × `3.0 mm` proud bayonet (`29.4 × 7.6 × 1.8 mm` wings, `1.2 mm` undercut for `+0.20 mm` lock clearance; seats flush in the `3.3 mm` dock cavity), `11.5 × 5.0 × 1.8 mm` pogo pad recess, two `∅2.0 mm` (`4.0 mm` pitch) wire pass-throughs for `H2` (`VBUS`/`GND`), and a blind `∅5.2 × 1.6 mm` trigger magnet recess at `(0, +6.9)` (`3.2 mm` waterproof rear wall behind magnet; aligns over dock reed pocket at `(+6.9, 0)` when locked `90°` CW).

## Recommended Print Settings & Orientation (PETG / ASA)

- **Material:** **ASA** (preferred for UV/engine-bay heat resistance) or **PETG** (avoid PLA on motorcycles)
- **Layer height:** `0.16–0.20 mm` (0.40 mm nozzle)
- **Perimeters / Walls:** `4+` walls (`40%` gyroid infill, or `100%` infill on the puck & GoPro dock for maximum bayonet/prong shear strength)
- **Print orientation for strength:**
  - `universal_quarter_turn_puck` & `quarter_turn_weather_cap`: Print flat with the `32.0 / 33.5 mm` OD cap/flange on the bed (`z = 0`), using minimal tree supports under the `29.4 mm` locking wings (`1.2 mm` undercut); or print at a `45°` tilt with organic supports so layer lines cross both the neck and wings.
  - `quarter_turn_gopro_dock`: Print **on its side** (GoPro prong M5 bore vertical or `45°` tilted) with tree supports inside the receiver undercut so layer lines run **along** the GoPro prongs and **across** the retaining ring shear plane — prevents layer-delamination under vibration.
  - `power_module_box`: Print flat on its base (`z = 0`) — zero supports required.
- **Sealing & Hardware:** M5 GoPro thumbscrew + acorn nut; 4× M2×5 mm stainless screws (or 3M VHB 5952); `MKA-10110` / `GPS-14A` mini glass NO reed switch (dock pocket) + `∅5 × 1.5 mm` (or `∅5 × 1 mm`) N52 neodymium magnet (HUD recess); paracord/nylon tether through `∅3.0 mm` weather-cap eyelet; neutral-cure (non-acetic) RTV silicone for potting `power_module_box`, reed pocket/channel, and pogo wire exits.

## Regenerate Exports

```bash
mkdir -p hardware/power-dock/cad/universal/out \
         hardware/power-dock/cad/boards/waveshare_s3_amoled_175/out

sculta eval --unit mm --strict --profile print --critique --size 1024 --aa \
  -o hardware/power-dock/cad/universal/out/universal_quarter_turn_puck.stl,hardware/power-dock/cad/universal/out/universal_quarter_turn_puck.3mf \
  --render hardware/power-dock/cad/universal/out/universal_quarter_turn_puck_preview.png \
  hardware/power-dock/cad/universal/universal_quarter_turn_puck.sculta

sculta eval --unit mm --strict --profile print --critique --size 1024 --aa \
  -o hardware/power-dock/cad/universal/out/quarter_turn_weather_cap.stl,hardware/power-dock/cad/universal/out/quarter_turn_weather_cap.3mf \
  --render hardware/power-dock/cad/universal/out/quarter_turn_weather_cap_preview.png \
  hardware/power-dock/cad/universal/quarter_turn_weather_cap.sculta

sculta eval --unit mm --strict --profile print --critique --size 1024 --aa \
  -o hardware/power-dock/cad/universal/out/quarter_turn_gopro_dock.stl,hardware/power-dock/cad/universal/out/quarter_turn_gopro_dock.3mf \
  --render hardware/power-dock/cad/universal/out/quarter_turn_gopro_dock_preview.png \
  hardware/power-dock/cad/universal/quarter_turn_gopro_dock.sculta

sculta eval --unit mm --strict --profile print --critique --size 1024 --aa \
  -o hardware/power-dock/cad/universal/out/quarter_turn_band_dock.stl,hardware/power-dock/cad/universal/out/quarter_turn_band_dock.3mf \
  --render hardware/power-dock/cad/universal/out/quarter_turn_band_dock_preview.png \
  hardware/power-dock/cad/universal/quarter_turn_band_dock.sculta

sculta eval --unit mm --strict --profile print --critique --size 1024 --aa \
  -o hardware/power-dock/cad/universal/out/power_module_box.stl,hardware/power-dock/cad/universal/out/power_module_box.3mf \
  --render hardware/power-dock/cad/universal/out/power_module_box_preview.png \
  hardware/power-dock/cad/universal/power_module_box.sculta

sculta eval --unit mm --strict --profile print --critique --scene --size 1024 --aa \
  -o hardware/power-dock/cad/boards/waveshare_s3_amoled_175/out/waveshare_175_quarter_turn_case.stl,hardware/power-dock/cad/boards/waveshare_s3_amoled_175/out/waveshare_175_quarter_turn_case.3mf \
  --render hardware/power-dock/cad/boards/waveshare_s3_amoled_175/out/waveshare_175_quarter_turn_case_preview.png \
  hardware/power-dock/cad/boards/waveshare_s3_amoled_175/waveshare_175_quarter_turn_case.sculta
```
