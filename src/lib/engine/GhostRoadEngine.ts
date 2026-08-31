import type { LatLng, RoadIntersection } from "./types";
import { GeoMath } from "./GeoMath";

export interface GhostIntersection {
  center: LatLng;
  branches: LatLng[][]; // Array of multi-point curved road paths
}

export class GhostRoadEngine {
  /**
   * Generates real intersecting cross roads and curved side street branches.
   * Generates multi-point curved road geometry rather than rigid straight sticks.
   */
  generateGhostRoads(
    realIntersections?: RoadIntersection[],
    branchLengthMeters: number = 30,
  ): GhostIntersection[] {
    if (!realIntersections || realIntersections.length === 0) {
      return [];
    }

    const intersections: GhostIntersection[] = [];

    for (const inter of realIntersections) {
      const branches: LatLng[][] = [];

      // 1. If real curved geometry is available, use it directly
      if (inter.geometryBranches && inter.geometryBranches.length > 0) {
        for (const geom of inter.geometryBranches) {
          if (geom.length >= 2) {
            branches.push(geom);
          }
        }
      } else if (inter.nonRouteBearings && inter.nonRouteBearings.length > 0) {
        // 2. Generate natural curved road paths along intersection compass bearings
        for (let bIdx = 0; bIdx < inter.nonRouteBearings.length; bIdx++) {
          const baseBearing = inter.nonRouteBearings[bIdx];
          const path: LatLng[] = [inter.location];

          // Subdivide the 42m branch into 5 curved segments
          const numSteps = 5;
          const stepDist = branchLengthMeters / numSteps;

          // Deterministic natural street curve factor based on location hash
          const hash =
            Math.sin(
              inter.location.lat * 1000 + inter.location.lng * 1000 + bIdx,
            ) * 10;
          const curveRateDegPerStep = hash % 4.5; // Subtle -4.5 to +4.5 deg/step natural road curvature

          let currentPoint = inter.location;
          let currentBearing = baseBearing;

          for (let s = 1; s <= numSteps; s++) {
            currentBearing =
              (currentBearing + curveRateDegPerStep * (s * 0.4) + 360) % 360;
            currentPoint = GeoMath.offsetCoordinate(
              currentPoint,
              stepDist,
              currentBearing,
            );
            path.push(currentPoint);
          }

          branches.push(path);
        }
      }

      if (branches.length > 0) {
        intersections.push({
          center: inter.location,
          branches,
        });
      }
    }

    return intersections;
  }
}
