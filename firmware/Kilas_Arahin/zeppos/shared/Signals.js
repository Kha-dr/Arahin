/**
 * Kilas Arahin Zepp OS — Unified Signal Codes
 * 100% binary parity with KilasSignals.h (ESP32) and BlePacketProtocol.ts (PWA).
 */

export const KilasSignal = {
  NONE: 0x00,
  TOGGLE_TBT: 0x01,          // Single Tap -> Show/Hide Turn Card
  RECENTER_GPS: 0x02,        // Double Tap -> Instant Snap to Live Vehicle Location
  LOOK_AHEAD_FORWARD: 0x03,  // Swipe Up / Crown Turn Clockwise -> Scrub Ahead (+50m)
  LOOK_AHEAD_BACK: 0x04,     // Swipe Down / Crown Counter-Clockwise -> Pan Back
  CYCLE_THEME: 0x05,         // Long Press -> Cycle 5 Optical AMOLED Themes
  STEP_BRIGHTNESS: 0x06      // Step Display Brightness (25% / 50% / 75% / 100%)
};

export const MANEUVER_OPCODES = {
  STRAIGHT: 0x01,
  TURN_LEFT: 0x02,
  TURN_RIGHT: 0x03,
  TURN_SLIGHT_LEFT: 0x04,
  TURN_SLIGHT_RIGHT: 0x05,
  TURN_SHARP_LEFT: 0x06,
  TURN_SHARP_RIGHT: 0x07,
  UTURN_LEFT: 0x08,
  UTURN_RIGHT: 0x09,
  ROUNDABOUT: 0x0A,
  RAMP_LEFT: 0x0B,
  RAMP_RIGHT: 0x0C,
  FORK_LEFT: 0x0D,
  FORK_RIGHT: 0x0E,
  MERGE: 0x0F,
  DEPART: 0x10,
  DESTINATION: 0x11
};

export const MANEUVER_ICONS = {
  0x01: '↑',
  0x02: '↰',
  0x03: '↱',
  0x04: '↖',
  0x05: '↗',
  0x06: '⮢',
  0x07: '⮣',
  0x08: '⮌',
  0x09: '⮍',
  0x0A: '⭮',
  0x0B: '↖',
  0x0C: '↗',
  0x0D: '⑂',
  0x0E: '⑂',
  0x0F: '⤹',
  0x10: '▲',
  0x11: '📍'
};
