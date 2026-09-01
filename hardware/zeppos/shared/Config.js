/**
 * Kilas Arahin Zepp OS — Configuration & AMOLED Color Palettes
 */

export const ZEPP_APP_VERSION = '1.0.0';
export const ZEPP_PROTOCOL_VERSION = '1.0';

/**
 * Central Configurable Tuning Parameters for Zepp OS HUD
 */
export const HUD_CONFIG = {
  // Navigation & Look-Ahead Scrubbing
  LOOK_AHEAD_STEP_METERS: 50,          // Distance increment per swipe/crown click
  MAX_LOOK_AHEAD_METERS: 2500,         // Maximum look-ahead distance limit
  INACTIVITY_RECENTER_TIMEOUT_MS: 5000,// Auto-recenter to GPS after 5s idle

  // Touchscreen & Gesture Sensitivity
  TOUCH_LONG_PRESS_MS: 1000,           // Duration to trigger theme cycle (1s)
  TOUCH_DOUBLE_TAP_WINDOW_MS: 300,     // Max interval between 2 taps for recenter (300ms)
  TOUCH_SWIPE_MIN_PX: 30,              // Minimum vertical swipe distance (px)
  TOUCH_TAP_MAX_DRIFT_PX: 15,          // Max finger jitter drift allowed for tap

  // Visual Styling & Dimensions
  CHEVRON_HEIGHT: 12,                  // Rider position chevron height (px)
  CHEVRON_HALF_WIDTH: 8,               // Rider position chevron half-width (px)
  RANGE_RING_OUTER_SCALE: 0.65,        // Outer compass ring (65% of screen radius)
  RANGE_RING_INNER_SCALE: 0.35,        // Inner compass ring (35% of screen radius)
  DEFAULT_ROAD_WIDTH: 4,               // Default vector polyline stroke width (px)

  // Distance Formatting Thresholds
  NOW_DISTANCE_METERS: 20,             // Distance below which turns show 'NOW'
  KM_CONVERSION_THRESHOLD_METERS: 1000,// Distance above which meters convert to '1.2km'

  // Website & Boot Parameters
  PWA_WEBSITE_URL: 'https://arahin.pages.dev',
  PWA_DISPLAY_DOMAIN: 'arahin.pages.dev',
  BOOT_SPLASH_MS: 1500                 // Boot splash logo duration (ms)
};

/**
 * Configurable UI Text Strings (Zero Hardcoded Strings)
 */
export const HUD_STRINGS = {
  BRAND_NAME: 'KILAS ARAHIN',
  BRAND_SUBTITLE: 'ZEPP OS HUD',
  BOOT_STATUS: 'INITIALIZING...',
  SCAN_TO_CONNECT: 'SCAN TO CONNECT',
  READY_TO_PAIR: 'READY TO PAIR',
  NOW: 'NOW',
  AHEAD: 'AHEAD'
};

export const WATCH_TARGETS = {
  ACTIVE_2_ROUND: {
    id: 'amazfit_active_2_round',
    name: 'Amazfit Active 2 / Mini (Round)',
    shape: 'circle',
    width: 390,
    height: 390,
    screenType: 'AMOLED',
    hasCrown: true,
    hasTouch: true
  },
  BALANCE_ROUND: {
    id: 'amazfit_balance_round',
    name: 'Amazfit Balance / GTR 4 (Round)',
    shape: 'circle',
    width: 466,
    height: 466,
    screenType: 'AMOLED',
    hasCrown: true,
    hasTouch: true
  },
  TREX_ULTRA_ROUND: {
    id: 'amazfit_trex_round',
    name: 'Amazfit T-Rex Ultra / GTR 3 (Round)',
    shape: 'circle',
    width: 454,
    height: 454,
    screenType: 'AMOLED',
    hasCrown: true,
    hasTouch: true
  },
  ACTIVE_SQUARE: {
    id: 'amazfit_active_square',
    name: 'Amazfit Active / GTS 4 (Square)',
    shape: 'cube',
    width: 390,
    height: 450,
    screenType: 'AMOLED',
    hasCrown: true,
    hasTouch: true
  }
};

/**
 * 5 High-Contrast AMOLED Optical Color Themes (with pure #000000 background)
 */
export const AMOLED_PALETTES = {
  0x01: {
    id: 'white',
    name: 'Classic White',
    bg: 0x000000,
    roadSolid: 0xffffff,
    roadFade: 0x88ffffff,
    accent: 0x38bdf8,
    ticks: 0x64748b,
    text: 0xffffff,
    cardBg: 0x1e293b,
    cardBorder: 0x38bdf8,
    bezel: 0x334155
  },
  0x02: {
    id: 'cyan',
    name: 'Fighter-Jet Cyan',
    bg: 0x000000,
    roadSolid: 0x00f5ff,
    roadFade: 0x8800f5ff,
    accent: 0x00f5ff,
    ticks: 0x0e7490,
    text: 0xffffff,
    cardBg: 0x082f49,
    cardBorder: 0x00f5ff,
    bezel: 0x164e63
  },
  0x03: {
    id: 'amber',
    name: 'High-Vis Amber',
    bg: 0x000000,
    roadSolid: 0xffb703,
    roadFade: 0x88ffb703,
    accent: 0xffb703,
    ticks: 0xb45309,
    text: 0xffffff,
    cardBg: 0x451a03,
    cardBorder: 0xffb703,
    bezel: 0x78350f
  },
  0x04: {
    id: 'emerald',
    name: 'Matrix Emerald',
    bg: 0x000000,
    roadSolid: 0x10b981,
    roadFade: 0x8810b981,
    accent: 0x10b981,
    ticks: 0x047857,
    text: 0xffffff,
    cardBg: 0x064e3b,
    cardBorder: 0x10b981,
    bezel: 0x065f46
  },
  0x05: {
    id: 'monochrome',
    name: 'Stealth Monochrome',
    bg: 0x000000,
    roadSolid: 0xe2e8f0,
    roadFade: 0x88e2e8f0,
    accent: 0x94a3b8,
    ticks: 0x475569,
    text: 0xffffff,
    cardBg: 0x1e293b,
    cardBorder: 0x64748b,
    bezel: 0x334155
  }
};
