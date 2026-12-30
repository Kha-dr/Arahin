# Routing

Arahin supports both online turn-by-turn routing on the phone and offline road-graph routing when you have no internet connection.

## 1. Online Routing Providers (Phone)

When planning a route in the web app, Arahin can use:

- **OSRM** (default free fallback): Public OpenStreetMap routing.
- **BRouter**: Automatic fallback if OSRM is unreachable, with two-wheeler and cycling profiles.
- **Google Routes API v2 (BYOK)**: Optional user-supplied API key stored locally in the browser for motorcycle (`TWO_WHEELER`) routing and traffic-aware maneuvers.

The planner also parses shared Google Maps links, multi-stop waypoints, and imported GPX tracks.

## 2. Offline Road-Graph Routing

Whenever the web app downloads OpenStreetMap road data for an area (via Overpass API), it caches both:

- `.akt` **vector map tiles** (road tiers 0, 1, and 2, elevation levels, and one-way direction flags in `.akt` v2).
- **Compact road graph** in IndexedDB for offline A* routing on the phone.

On ESP32-S3 boards with PSRAM, the firmware also includes a local A* router (`route_reroute.c`) that builds a road graph directly from the `.akt` tiles stored in `/sd/maps` or `/spiflash/maps` and splices a rejoin path back into the active `.akr` route.

## 3. Elevation Layers (Flyovers and Underpasses)

Complex interchanges with stacked roads are tagged with four elevation levels in both `.akt` map tiles and `.akr` routes:

- `0` Tunnel / Underpass
- `1` Ground
- `2` Bridge / Flyover
- `3` Upper Flyover

Both the web canvas and the ESP32 HUD draw layers in vertical order so overpasses cross above ground roads. When your active route runs underneath an overpass, a translucent x-ray pass keeps the route visible through the bridge instead of hiding it. When approaching a ground-to-flyover or ground-to-underpass transition within 250 m, the HUD displays a `FLYOVER` or `UNDERPASS` ramp cue.

## 4. Staying Locked to the Right Lane

On cloverleafs and parallel carriageways where another leg of the same route runs nearby, both the web app and the ESP32 firmware use a tight forward progress window around your last matched vertex (`-8` to `+40` vertices) combined with a heading alignment check (penalizing opposite-direction lanes). This prevents the display from jumping to a return lane or drawing lines across lanes on a U-turn.

## 5. Off-Route Detection and Rerouting

Off-route checks run on both phone and board using the same thresholds:

- **Standard threshold**: `35 m` off the route polyline for 3 consecutive checks.
- **Fork / ramp split threshold**: Tightens to `20 m` when moving at `>= 10 km/h` and your heading diverges by `>= 25°` from the route bearing.

What happens next depends on your Auto-Reroute setting:

- **Auto-Reroute ON**: Triggers rerouting automatically (phone recalculates online/offline and pushes the new `.akr`; if disconnected, the board reroutes locally on cached `.akt` tiles).
- **Auto-Reroute OFF**: Flashes an amber edge alert. You can hold touch or the hardware button on the board (a progress ring fills around the screen) to trigger a manual reroute only when you want one.
