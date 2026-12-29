import type { LatLng, RouteInfo, RouteStep, TbtGuidanceState } from './types';
import { GeoMath } from './GeoMath';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';

interface CachedRouteGuidanceMeta {
  points: LatLng[];
  steps: RouteStep[];
  stepPolylineIndices: number[];
  cumulativeDistances: Float64Array;
}

export class NavigationGuidanceEngine {
  private routeMetaCache = new WeakMap<RouteInfo, CachedRouteGuidanceMeta>();

  private getOrComputeRouteMeta(route: RouteInfo): CachedRouteGuidanceMeta {
    const points = route.points;
    const steps = route.steps!;
    const cached = this.routeMetaCache.get(route);
    if (cached && cached.points === points && cached.steps === steps) {
      return cached;
    }

    const stepPolylineIndices = steps.map((step, sIdx) => {
      if (sIdx === 0) return 0;
      if (sIdx === steps.length - 1) return points.length - 1;

      let closestIdx = 0;
      let minDSq = Infinity;
      for (let pIdx = 0; pIdx < points.length; pIdx++) {
        const dSq = GeoMath.calculateDistanceFastSq(step.location, points[pIdx]);
        if (dSq < minDSq) {
          minDSq = dSq;
          closestIdx = pIdx;
        }
      }
      return closestIdx;
    });

    const cumulativeDistances = new Float64Array(points.length);
    for (let i = 0; i < points.length - 1; i++) {
      cumulativeDistances[i + 1] =
        cumulativeDistances[i] + GeoMath.calculateDistance(points[i], points[i + 1]);
    }

    const meta: CachedRouteGuidanceMeta = {
      points,
      steps,
      stepPolylineIndices,
      cumulativeDistances
    };
    this.routeMetaCache.set(route, meta);
    return meta;
  }

  /**
   * Calculates the current active turn maneuver, countdown distance along the route, and lane guidance.
   *
   * @param currentLocation Live GPS position of the vehicle.
   * @param route Active route with polyline points and steps.
   * @param nearestNodeIndex Optional pre-calculated nearest node index on the polyline.
   * @returns TbtGuidanceState with active step, remaining meters to turn, and lane indicators.
   */
  calculateGuidance(
    currentLocation: LatLng | null,
    route: RouteInfo | null,
    nearestNodeIndex?: number
  ): TbtGuidanceState {
    const emptyState: TbtGuidanceState = {
      currentStep: null,
      nextStep: null,
      distanceToManeuverMeters: 0,
      stepIndex: 0,
      totalSteps: 0,
      isApproachingManeuver: false,
      showLanes: false
    };

    if (!currentLocation || !route || !route.steps || route.steps.length === 0 || !route.points || route.points.length === 0) {
      return emptyState;
    }

    const steps = route.steps;
    const points = route.points;
    const totalSteps = steps.length;

    // 1. Find the vehicle's progress on the polyline
    let vehicleIdx = nearestNodeIndex ?? -1;
    if (vehicleIdx < 0 || vehicleIdx >= points.length) {
      let minDistSq = Infinity;
      for (let i = 0; i < points.length; i++) {
        const dSq = GeoMath.calculateDistanceFastSq(currentLocation, points[i]);
        if (dSq < minDistSq) {
          minDistSq = dSq;
          vehicleIdx = i;
        }
      }
    }

    // 2. Reuse cached step->polyline index mapping and cumulative distances per route
    const { stepPolylineIndices, cumulativeDistances } = this.getOrComputeRouteMeta(route);

    // 3. Find the upcoming maneuver: the first step whose polyline index is ahead of the vehicle
    let targetStepIdx = 0;

    if (steps.length > 1) {
      targetStepIdx = 1;
      for (let i = 1; i < steps.length; i++) {
        const stepPolyIdx = stepPolylineIndices[i];

        // Advance to next step once vehicle moves past this step's polyline index
        if (vehicleIdx > stepPolyIdx) {
          if (i + 1 < steps.length) {
            targetStepIdx = i + 1;
          } else {
            targetStepIdx = i; // Final arrival step
          }
        } else {
          targetStepIdx = i;
          break;
        }
      }
    }

    const currentStep = steps[targetStepIdx] || steps[0] || null;
    const nextStep = targetStepIdx + 1 < steps.length ? steps[targetStepIdx + 1] : null;

    // 4. Calculate accurate route distance ALONG the polyline from vehicle to upcoming step in O(1)
    let distanceToManeuverMeters = 0;
    if (currentStep) {
      const targetPolyIdx = stepPolylineIndices[targetStepIdx] ?? (points.length - 1);

      if (vehicleIdx >= targetPolyIdx) {
        // Vehicle is right at or past the waypoint
        distanceToManeuverMeters = Math.round(GeoMath.calculateDistance(currentLocation, currentStep.location));
      } else {
        const polyDist =
          GeoMath.calculateDistance(currentLocation, points[vehicleIdx]) +
          Math.max(0, cumulativeDistances[targetPolyIdx] - cumulativeDistances[vehicleIdx]);
        distanceToManeuverMeters = Math.round(polyDist);
      }
    }

    const isApproachingManeuver = distanceToManeuverMeters <= NAVIGATION_CONFIG.TBT_APPROACH_DISTANCE_METERS;
    const showLanes = isApproachingManeuver && Boolean(currentStep?.lanes && currentStep.lanes.length > 1);

    return {
      currentStep,
      nextStep,
      distanceToManeuverMeters,
      stepIndex: targetStepIdx,
      totalSteps,
      isApproachingManeuver,
      showLanes
    };
  }
}

export const guidanceEngine = new NavigationGuidanceEngine();
