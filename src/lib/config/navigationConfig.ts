/**
 * Global Navigation & Auto-Reroute Configuration Constants
 *
 * Easily adjust these values to customize off-route detection sensitivity,
 * debounce durations, and turn-by-turn countdown thresholds.
 */
export const NAVIGATION_CONFIG = {
  /**
   * Distance in meters the vehicle must deviate from the active route polyline
   * to be considered "off-route".
   * Default: 35 meters
   */
  OFF_ROUTE_THRESHOLD_METERS: 35,

  /**
   * Tighter off-route threshold (meters) used when heading diverges significantly
   * from the active route bearing at driving speed (e.g., missed fork / flyover split).
   * Default: 20 meters
   */
  OFF_ROUTE_FORK_THRESHOLD_METERS: 20,

  /**
   * Heading divergence (degrees) relative to local route bearing required to activate
   * the tighter fork off-route threshold.
   * Default: 25 degrees
   */
  OFF_ROUTE_HEADING_DIVERGENCE_DEG: 25,

  /**
   * Minimum vehicle speed (km/h) required before applying the tighter fork off-route
   * threshold (avoids false triggers from stationary GPS compass jitter).
   * Default: 10 km/h
   */
  OFF_ROUTE_FORK_MIN_SPEED_KMH: 10,

  /**
   * Lookahead distance (meters) ahead of the vehicle for showing upcoming
   * FLYOVER / UNDERPASS ramp level cues in the TBT banner.
   * Default: 250 meters
   */
  RAMP_LEVEL_CUE_LOOKAHEAD_METERS: 250,

  /**
   * Tolerance in meters to consider the vehicle already at the shared start location.
   * If distance between live GPS and shared origin <= threshold, route starts directly from GPS.
   * If distance > threshold, the shared origin is inserted as Stop 1 (Waypoint).
   * Default: 100 meters
   */
  SHARED_ORIGIN_TOLERANCE_METERS: 100,

  /**
   * Number of consecutive GPS samples/ticks the vehicle must remain off-route
   * before triggering an automatic recalculation (prevents GPS jitter from false triggers).
   * Default: 3 ticks (approx. 3 seconds during standard 1Hz GPS tracking)
   */
  OFF_ROUTE_CONSECUTIVE_TICKS: 3,

  /**
   * Minimum cooldown period (in milliseconds) between successive reroute requests
   * to prevent server request spamming while driving.
   * Default: 6000 ms (6 seconds)
   */
  REROUTE_COOLDOWN_MS: 6000,

  /**
   * Distance in meters to an upcoming maneuver before activating the Turn-by-Turn
   * approach state and displaying the Lane Guidance strip.
   * Default: 500 meters
   */
  TBT_APPROACH_DISTANCE_METERS: 500,

  /**
   * Distance in meters at which a turn maneuver is considered reached / "Turn Now".
   * Default: 25 meters
   */
  TBT_MANEUVER_TRIGGER_METERS: 25,

  /**
   * Spatial Deadband Thresholds (to suppress redundant BLE transmission frames when stationary)
   */
  DEADBAND_POSITION_METERS: 1.5,
  DEADBAND_HEADING_DEGREES: 2.0,

  /**
   * Scale-Aware Look-Ahead Route Scrubbing Configuration
   */
  LOOK_AHEAD_DEFAULT_STEP_METERS: 50,
  LOOK_AHEAD_MIN_STEP_METERS: 25,
  LOOK_AHEAD_MAX_STEP_METERS: 150,
  LOOK_AHEAD_MAX_TOTAL_METERS: 2500,
  LOOK_AHEAD_INACTIVITY_TIMEOUT_MS: 5000,

  /**
   * Geolocation Watch Position Tuning Parameters
   */
  GPS_HIGH_ACCURACY_TIMEOUT_MS: 10000,
  GPS_MAXIMUM_AGE_MS: 1000
} as const;

export type NavigationConfig = typeof NAVIGATION_CONFIG;
