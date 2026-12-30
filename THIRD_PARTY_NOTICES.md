# Third-Party Notices

This repository includes or references third-party software and external data. Each component remains subject to its respective license and copyright notice.

## Firmware Components (`hardware/esp32/`)

| Component / Files | Author / Upstream | License | Notes |
| :-- | :-- | :-- | :-- |
| ESP-IDF and NimBLE | Espressif Systems / Apache Mynewt | Apache-2.0 | Linked at build time |
| `lvgl/lvgl` (`lvgl` v9) | LVGL Kft. | MIT | Managed component pulled at build time |
| `espressif/esp_lvgl_port`, `espressif/esp_lcd_*`, `espressif/esp_lcd_touch_*` | Espressif Systems | Apache-2.0 | Managed display & touch drivers pulled at build time |
| `hardware/esp32/boards/waveshare_s3_amoled_175/` | Adapted from Waveshare `ESP32-S3-Touch-AMOLED-1.75` | Upstream Waveshare terms | CO5300 QSPI init sequence, AXP2101 PMU, CST9217 touch, QMI8658 IMU, LC76G GNSS glue |
| Barlow Condensed & Montserrat fonts | Jeremy Tribby / Julieta Ulanovsky (via LVGL) | OFL-1.1 | Subset bitmap glyphs compiled into HUD UI |

## Web Companion & Flasher (`src/`)

| Component / Dependency | Author / Upstream | License | Notes |
| :-- | :-- | :-- | :-- |
| Svelte & SvelteKit | Svelte contributors | MIT | Web application framework |
| `esptool-js` (`src/lib/services/EspFlasherService.ts`) | Espressif Systems | Apache-2.0 | Browser Web Serial ESP32 flasher |
| Leaflet | Volodymyr Agafonkin | BSD-2-Clause | Interactive map preview & route picker |
| Material Symbols | Google | Apache-2.0 | UI icon glyphs |

## External Map, Geocoding & Routing Data

The web companion fetches road geometry, geocoding results, and routing directions directly from user-configured or public third-party APIs in the browser (such as OpenStreetMap / Overpass API, OSRM, BRouter, Photon, Nominatim, and optional user-supplied Google Routes API keys) to generate local `.akt` / `.akr` navigation caches.

- External map tiles and road network datasets are **not** stored in or redistributed by this repository.
- OpenStreetMap road data is © OpenStreetMap contributors and licensed under the Open Database License (ODbL).
- Any cached tiles or routes remain subject to the terms of their respective data providers, independent of Arahin's code licenses.
