# Online and Offline Modes

Arahin works across three levels of connectivity: full phone link, weak or intermittent phone link, and completely standalone on the board.

## 1. Connected Mode (Phone + Board)

With the phone connected over BLE:

1. You pick a destination or load a GPX track in the web app.
2. The web app checks which `.akt` tiles along the corridor are missing from the board and syncs only the missing ones, followed by the active `.akr` route.
3. While riding, the phone streams lightweight pose, turn-by-turn, and telemetry updates over BLE.
4. If the board has an onboard LC76G GPS with a strong fix (and you are not running a phone simulation), the board can prioritize its own GPS fix and speed while still receiving turn-by-turn updates from the phone.

## 2. Weak or Interrupted Connection

Mobile Bluetooth and cellular connections drop often on motorcycles. Arahin handles this without blanking the HUD:

- **Map tiles stay on the board**: Because `.akt` tiles are stored in flash or MicroSD, the road network remains visible even if BLE drops.
- **Onboard IMU smooths heading**: On boards with a QMI8658 6-axis IMU, the gyroscope rotates the map and compass smoothly between GPS fixes and while turning at intersections or low speed. Whenever you move above 5 km/h, a complementary filter locks the gyro back to GPS heading so it does not drift.
- **Stale pose fallback**: If phone BLE poses stop arriving for more than 4 seconds and the board has an onboard GPS fix, the board switches smoothly to its onboard GNSS feed.

## 3. Standalone Board Mode (No Phone Needed)

On hardware with onboard GPS (such as the Waveshare ESP32-S3-Touch-AMOLED-1.75-G with LC76G GNSS):

- **Independent map HUD and Tele Dash**: You can turn on the board and ride without connecting a phone. It renders cached `.akt` roads around your live GPS position, shows speed, heading, and trip stats on the Tele Dash, and supports Explore pan/zoom.
- **Local offline rerouting**: If you already uploaded a route before disconnecting, the board tracks your position on that route and can recalculate a rejoin path locally in PSRAM using cached `.akt` tiles.
- **Offline trip recording (`.atp`)**: Double-tap on the Tele Dash to start or stop recording a ride manually (no accidental auto-recording). Points are batched in RAM and flushed every 30 seconds to `/sd/trips/` (up to 64 MB) or `/spiflash/trips/` (up to 2 MB) with FIFO cleanup to protect flash wear.
- **Sync trips later**: The next time you connect to the web app, recorded `.atp` trips can be listed, pulled over BLE, viewed, or exported as GPX from the Device tab.

## 4. Boards Without Onboard GPS or IMU

Smaller or lower-cost boards without GPS or IMU still work cleanly as a phone-tethered HUD:

- When disconnected, the board stays on Standby (with QR / connect prompt) and Options, skipping the blank map/dash views until a phone connects.
- All sensor-dependent features (IMU heading fusion, motion wake, standalone GPS loop, offline trip recording) are gated at compile time so they add zero RAM or flash overhead on simpler boards.
