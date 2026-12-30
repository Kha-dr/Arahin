import type { LatLng, RouteInfo } from './types';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';

export interface AutoRerouteOptions {
  offRouteThresholdMeters?: number; // Distance in meters to consider vehicle off-route (default: NAVIGATION_CONFIG.OFF_ROUTE_THRESHOLD_METERS)
  forkThresholdMeters?: number; // Tighter threshold when heading diverges from route at speed (default: NAVIGATION_CONFIG.OFF_ROUTE_FORK_THRESHOLD_METERS)
  headingDivergenceDeg?: number; // Heading divergence threshold in degrees (default: NAVIGATION_CONFIG.OFF_ROUTE_HEADING_DIVERGENCE_DEG)
  forkMinSpeedKmh?: number; // Minimum speed in km/h to activate fork threshold (default: NAVIGATION_CONFIG.OFF_ROUTE_FORK_MIN_SPEED_KMH)
  consecutiveTicksRequired?: number; // Number of consecutive off-route ticks before triggering (default: NAVIGATION_CONFIG.OFF_ROUTE_CONSECUTIVE_TICKS)
  cooldownMs?: number; // Minimum cooldown between recalculations in ms (default: NAVIGATION_CONFIG.REROUTE_COOLDOWN_MS)
}

export interface AutoRerouteProcessOptions {
  routeBearingDeg?: number;
  speedKmh?: number;
}

export type RerouteCallback = (
  origin: LatLng,
  destination: LatLng,
  heading?: number
) => Promise<boolean>;

export class AutoRerouteEngine {
  public offRouteThresholdMeters: number;
  public forkThresholdMeters: number;
  public headingDivergenceDeg: number;
  public forkMinSpeedKmh: number;
  public consecutiveTicksRequired: number;
  public cooldownMs: number;

  private consecutiveOffRouteTicks = 0;
  private lastRerouteTimestamp = 0;
  private isRecalculating = false;

  constructor(options?: AutoRerouteOptions) {
    this.offRouteThresholdMeters = options?.offRouteThresholdMeters ?? NAVIGATION_CONFIG.OFF_ROUTE_THRESHOLD_METERS;
    this.forkThresholdMeters = options?.forkThresholdMeters ?? NAVIGATION_CONFIG.OFF_ROUTE_FORK_THRESHOLD_METERS;
    this.headingDivergenceDeg = options?.headingDivergenceDeg ?? NAVIGATION_CONFIG.OFF_ROUTE_HEADING_DIVERGENCE_DEG;
    this.forkMinSpeedKmh = options?.forkMinSpeedKmh ?? NAVIGATION_CONFIG.OFF_ROUTE_FORK_MIN_SPEED_KMH;
    this.consecutiveTicksRequired = options?.consecutiveTicksRequired ?? NAVIGATION_CONFIG.OFF_ROUTE_CONSECUTIVE_TICKS;
    this.cooldownMs = options?.cooldownMs ?? NAVIGATION_CONFIG.REROUTE_COOLDOWN_MS;
  }

  /**
   * Evaluates current vehicle position against the active route and triggers reroute if needed.
   *
   * @param currentLocation Live GPS coordinates of the vehicle.
   * @param heading Current vehicle heading in degrees (0..360).
   * @param currentRoute The active route polyline and destination.
   * @param crossTrackDistance Distance from vehicle to the closest polyline point in meters.
   * @param onReroute Async callback to execute the actual route recalculation.
   * @param opts Optional route bearing and speed context for fork heading-divergence detection.
   * @returns boolean indicating if a reroute was initiated.
   */
  async process(
    currentLocation: LatLng | null,
    heading: number,
    currentRoute: RouteInfo | null,
    crossTrackDistance: number,
    onReroute: RerouteCallback,
    opts?: AutoRerouteProcessOptions
  ): Promise<boolean> {
    if (!currentLocation || !currentRoute || !currentRoute.points || currentRoute.points.length === 0) {
      this.reset();
      return false;
    }

    let effectiveThreshold = this.offRouteThresholdMeters;
    const routeBearingDeg = opts?.routeBearingDeg;
    const speedKmh = opts?.speedKmh ?? 0;
    if (
      routeBearingDeg !== undefined &&
      Number.isFinite(routeBearingDeg) &&
      Number.isFinite(heading) &&
      speedKmh >= this.forkMinSpeedKmh
    ) {
      let angleDiff = Math.abs(heading - routeBearingDeg) % 360;
      if (angleDiff > 180) angleDiff = 360 - angleDiff;
      if (angleDiff >= this.headingDivergenceDeg) {
        effectiveThreshold = this.forkThresholdMeters;
      }
    }

    // Check if vehicle has deviated beyond the effective threshold
    if (crossTrackDistance > effectiveThreshold) {
      this.consecutiveOffRouteTicks++;

      const now = Date.now();
      const hasCooledDown = now - this.lastRerouteTimestamp >= this.cooldownMs;

      if (this.consecutiveOffRouteTicks >= this.consecutiveTicksRequired && hasCooledDown && !this.isRecalculating) {
        this.isRecalculating = true;
        this.lastRerouteTimestamp = now;

        try {
          const success = await onReroute(currentLocation, currentRoute.destination, heading);
          if (success) {
            this.consecutiveOffRouteTicks = 0;
          }
          return success;
        } catch (err) {
          console.warn('[AutoRerouteEngine] Background reroute failed:', err);
          return false;
        } finally {
          this.isRecalculating = false;
        }
      }
    } else {
      // Vehicle is within route tolerance
      this.consecutiveOffRouteTicks = 0;
    }

    return false;
  }

  /**
   * Resets off-route counters (e.g. when route changes or tracking stops).
   */
  reset(): void {
    this.consecutiveOffRouteTicks = 0;
    this.isRecalculating = false;
  }

  getOffRouteTicks(): number {
    return this.consecutiveOffRouteTicks;
  }

  isBusy(): boolean {
    return this.isRecalculating;
  }
}
