import type { LatLng, RouteInfo, RouteStep, TbtGuidanceState } from './types';
import { GeoMath } from './GeoMath';

export class NavigationGuidanceEngine {
  /**
   * Calculates the current active turn maneuver, countdown distance, and lane guidance.
   *
   * @param currentLocation Live GPS position of the vehicle.
   * @param route Active route with steps.
   * @returns TbtGuidanceState with active step, remaining meters to turn, and lane indicators.
   */
  calculateGuidance(
    currentLocation: LatLng | null,
    route: RouteInfo | null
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

    if (!currentLocation || !route || !route.steps || route.steps.length === 0) {
      return emptyState;
    }

    const steps = route.steps;
    const totalSteps = steps.length;

    // Find the active upcoming step
    // Step 0 is usually the departure. We want the next upcoming turn that hasn't been completed yet.
    let activeIndex = 0;

    // Find closest step or first step ahead
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const distToStep = GeoMath.calculateDistance(currentLocation, step.location);

      // If we are more than 30m away from this step, or if it's the destination/last step, this is our upcoming target
      if (distToStep > 25 || i === steps.length - 1) {
        activeIndex = i;
        break;
      }
    }

    const currentStep = steps[activeIndex] || null;
    const nextStep = activeIndex + 1 < steps.length ? steps[activeIndex + 1] : null;

    let distanceToManeuverMeters = 0;
    if (currentStep) {
      distanceToManeuverMeters = Math.round(GeoMath.calculateDistance(currentLocation, currentStep.location));
    }

    const isApproachingManeuver = distanceToManeuverMeters <= 500;
    const showLanes = isApproachingManeuver && Boolean(currentStep?.lanes && currentStep.lanes.length > 1);

    return {
      currentStep,
      nextStep,
      distanceToManeuverMeters,
      stepIndex: activeIndex,
      totalSteps,
      isApproachingManeuver,
      showLanes
    };
  }
}

export const guidanceEngine = new NavigationGuidanceEngine();
