import type { LatLng, RouteInfo, RouteStep, TbtGuidanceState } from './types';
import { GeoMath } from './GeoMath';
import { NAVIGATION_CONFIG } from '../config/navigationConfig';

export class NavigationGuidanceEngine {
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
      let minDist = Infinity;
      for (let i = 0; i < points.length; i++) {
        const d = GeoMath.calculateDistance(currentLocation, points[i]);
        if (d < minDist) {
          minDist = d;
          vehicleIdx = i;
        }
      }
    }

    // 2. Map each step to its corresponding index along the route polyline
    const stepPolylineIndices: number[] = steps.map((step, sIdx) => {
      if (sIdx === 0) return 0;
      if (sIdx === steps.length - 1) return points.length - 1;

      let closestIdx = 0;
      let minD = Infinity;
      for (let pIdx = 0; pIdx < points.length; pIdx++) {
        const d = GeoMath.calculateDistance(step.location, points[pIdx]);
        if (d < minD) {
          minD = d;
          closestIdx = pIdx;
        }
      }
      return closestIdx;
    });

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

    // 4. Calculate accurate route distance ALONG the polyline from vehicle to upcoming step
    let distanceToManeuverMeters = 0;
    if (currentStep) {
      const targetPolyIdx = stepPolylineIndices[targetStepIdx] ?? (points.length - 1);

      if (vehicleIdx >= targetPolyIdx) {
        // Vehicle is right at or past the waypoint
        distanceToManeuverMeters = Math.round(GeoMath.calculateDistance(currentLocation, currentStep.location));
      } else {
        // Sum polyline segment distances from vehicle to target waypoint
        let polyDist = GeoMath.calculateDistance(currentLocation, points[vehicleIdx]);
        for (let k = vehicleIdx; k < targetPolyIdx && k < points.length - 1; k++) {
          polyDist += GeoMath.calculateDistance(points[k], points[k + 1]);
        }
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
