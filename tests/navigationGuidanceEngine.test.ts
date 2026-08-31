import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { NavigationGuidanceEngine } from '../src/lib/engine/NavigationGuidanceEngine';
import type { RouteInfo } from '../src/lib/engine/types';

describe('NavigationGuidanceEngine Tests', () => {
  const mockRouteWithLanes: RouteInfo = {
    points: [
      { lat: -6.2088, lng: 106.8456 },
      { lat: -6.2070, lng: 106.8456 },
      { lat: -6.2050, lng: 106.8456 },
      { lat: -6.2050, lng: 106.8480 },
      { lat: -6.2050, lng: 106.8500 }
    ],
    origin: { lat: -6.2088, lng: 106.8456 },
    destination: { lat: -6.2050, lng: 106.8500 },
    originName: 'Start',
    destinationName: 'End',
    distanceMeters: 1000,
    durationSeconds: 120,
    summary: 'Route with Lanes',
    source: 'osrm',
    steps: [
      {
        instruction: 'Head north on Main St',
        streetName: 'Main St',
        maneuver: 'DEPART',
        location: { lat: -6.2088, lng: 106.8456 },
        distanceMeters: 420
      },
      {
        instruction: 'Turn right onto Grand Ave',
        streetName: 'Grand Ave',
        maneuver: 'TURN_RIGHT',
        location: { lat: -6.2050, lng: 106.8456 },
        distanceMeters: 580,
        lanes: [
          { directions: ['LEFT'], isRecommended: false },
          { directions: ['STRAIGHT'], isRecommended: false },
          { directions: ['RIGHT'], isRecommended: true }
        ]
      },
      {
        instruction: 'Arrive at destination',
        streetName: 'Grand Ave',
        maneuver: 'DESTINATION',
        location: { lat: -6.2050, lng: 106.8500 },
        distanceMeters: 0
      }
    ]
  };

  test('should return empty state when no route is loaded', () => {
    const engine = new NavigationGuidanceEngine();
    const result = engine.calculateGuidance({ lat: -6.2088, lng: 106.8456 }, null);

    assert.equal(result.currentStep, null);
    assert.equal(result.distanceToManeuverMeters, 0);
    assert.equal(result.showLanes, false);
  });

  test('should decrease distance countdown monotonically as vehicle moves towards turn', () => {
    const engine = new NavigationGuidanceEngine();

    // 1. Vehicle at start (~420m away)
    const res1 = engine.calculateGuidance({ lat: -6.2088, lng: 106.8456 }, mockRouteWithLanes, 0);
    assert.equal(res1.currentStep?.maneuver, 'TURN_RIGHT');
    assert.ok(res1.distanceToManeuverMeters > 380);

    // 2. Vehicle half-way towards turn (~200m away)
    const res2 = engine.calculateGuidance({ lat: -6.2070, lng: 106.8456 }, mockRouteWithLanes, 1);
    assert.equal(res2.currentStep?.maneuver, 'TURN_RIGHT');
    assert.ok(res2.distanceToManeuverMeters < res1.distanceToManeuverMeters);
    assert.ok(res2.distanceToManeuverMeters < 250);

    // 3. Vehicle approaching turn (~15m away)
    const res3 = engine.calculateGuidance({ lat: -6.2051, lng: 106.8456 }, mockRouteWithLanes, 2);
    assert.equal(res3.currentStep?.maneuver, 'TURN_RIGHT');
    assert.ok(res3.distanceToManeuverMeters <= 25);
  });

  test('should automatically advance to next step when turn is completed and not increase distance', () => {
    const engine = new NavigationGuidanceEngine();

    // Vehicle has turned right onto Grand Ave past the intersection (node index 3)
    const resPastTurn = engine.calculateGuidance({ lat: -6.2050, lng: 106.8480 }, mockRouteWithLanes, 3);
    assert.equal(resPastTurn.currentStep?.maneuver, 'DESTINATION');
    assert.ok(resPastTurn.distanceToManeuverMeters > 0);
    assert.equal(resPastTurn.stepIndex, 2);
  });

  test('should enable showLanes when approaching multi-lane intersection within 500m', () => {
    const engine = new NavigationGuidanceEngine();
    // 200 meters from turn
    const currentLocation = { lat: -6.2070, lng: 106.8456 };
    const result = engine.calculateGuidance(currentLocation, mockRouteWithLanes, 1);

    assert.equal(result.currentStep?.maneuver, 'TURN_RIGHT');
    assert.equal(result.showLanes, true);
    assert.equal(result.currentStep?.lanes?.length, 3);
    assert.equal(result.currentStep?.lanes?.[2].isRecommended, true);
  });
});
