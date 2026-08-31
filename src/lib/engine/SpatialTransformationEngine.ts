import type {
  LatLng,
  HudConfig,
  SpatialResult,
  ScreenSegment,
  ScreenGhostBranch,
  ScreenPoint,
  RoadIntersection,
} from "./types";
import { GeoMath } from "./GeoMath";
import { GhostRoadEngine } from "./GhostRoadEngine";
import { NAVIGATION_CONFIG } from "../config/navigationConfig";

export class SpatialTransformationEngine {
  static readonly DEFAULT_SCALE_FACTOR = 2.0;
  private ghostEngine = new GhostRoadEngine();

  /**
   * Transforms a list of LatLng nodes into a localized binary byte array and screen vectors.
   * Current location is mapped to the center of the HUD.
   * Heading-up orientation: device bearing is rotated to 0 degrees (pointing straight UP).
   * Extends vector points past the viewport boundary to guarantee smooth continuous vector rendering.
   *
   * @param currentLocation The current GPS coordinates.
   * @param nodes The polyline nodes to transform.
   * @param deviceBearing Device azimuth/heading in degrees (0..360).
   * @param config HUD shape, scale factor, road width, and canvas dimensions.
   * @param realIntersections Optional actual road network intersections from OpenStreetMap.
   * @returns SpatialResult with binary byte array and curved intersecting ghost road branches.
   */
  transform(
    currentLocation: LatLng,
    nodes: LatLng[],
    deviceBearing: number = 0,
    config: HudConfig,
    realIntersections?: RoadIntersection[],
  ): SpatialResult {
    if (!nodes || nodes.length === 0 || !currentLocation || isNaN(currentLocation.lat) || isNaN(currentLocation.lng)) {
      return {
        binaryData: new Uint8Array(0),
        visiblePointsCount: 0,
        totalRoutePoints: 0,
        nearestNodeIndex: -1,
        distanceToDestinationMeters: 0,
        crossTrackDistanceMeters: 0,
        isOffRoute: false,
        ghostSegments: [],
        ghostBranches: [],
      };
    }

    const safeBearing = Number.isFinite(deviceBearing) ? deviceBearing : 0;
    const safeScaleFactor = Math.max(0.1, Number(config.scaleFactor) || 2.0);
    const width = Math.max(32, Number(config.shape === "cube" ? config.width : config.diameter) || 240);
    const height = Math.max(32, Number(config.shape === "cube" ? config.height : config.diameter) || 240);
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = width / 2;

    // Viewport padding (extend points 40px outside boundary for smooth vector rendering)
    const padding = 40;
    const outerRadius = radius + padding;
    const outerRadiusSq = outerRadius * outerRadius;

    const coords: number[] = [];
    let minDistance = Infinity;
    let nearestIndex = 0;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node || isNaN(node.lat) || isNaN(node.lng)) continue;

      const distance = GeoMath.calculateDistance(currentLocation, node);

      if (distance < minDistance) {
        minDistance = distance;
        nearestIndex = i;
      }

      const absoluteBearing = GeoMath.calculateBearing(currentLocation, node);
      const relativeBearingRad =
        ((absoluteBearing - safeBearing) * Math.PI) / 180;

      const dx = distance * Math.sin(relativeBearingRad);
      const dy = distance * Math.cos(relativeBearingRad);

      const rawX = centerX + dx * safeScaleFactor;
      const rawY = centerY - dy * safeScaleFactor;

      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;

      let isInside = false;
      if (config.shape === "cube") {
        isInside =
          rawX >= -padding &&
          rawX <= width + padding &&
          rawY >= -padding &&
          rawY <= height + padding;
      } else {
        const dx2 = rawX - centerX;
        const dy2 = rawY - centerY;
        isInside = dx2 * dx2 + dy2 * dy2 <= outerRadiusSq;
      }

      if (isInside) {
        // Clamp to 0..255 byte coordinate range
        const x = Math.min(255, Math.max(0, Math.round(rawX)));
        const y = Math.min(255, Math.max(0, Math.round(rawY)));
        coords.push(x, y);
      }
    }

    // Calculate remaining route distance to destination from nearest node
    let distanceToDestinationMeters = 0;
    if (nodes.length > 0) {
      if (Number.isFinite(minDistance)) distanceToDestinationMeters += minDistance;
      for (let j = nearestIndex; j < nodes.length - 1; j++) {
        distanceToDestinationMeters += GeoMath.calculateDistance(
          nodes[j],
          nodes[j + 1],
        );
      }
    }

    // Transform curved real-world road intersections from OpenStreetMap
    const ghostSegments: ScreenSegment[] = [];
    const ghostBranches: ScreenGhostBranch[] = [];

    if (
      config.showGhostRoads !== false &&
      realIntersections &&
      realIntersections.length > 0
    ) {
      const intersections = this.ghostEngine.generateGhostRoads(
        realIntersections,
        42,
      );
      const viewRadiusMeters = outerRadius / safeScaleFactor;

      for (const inter of intersections) {
        const distToCenter = GeoMath.calculateDistance(
          currentLocation,
          inter.center,
        );
        if (distToCenter > viewRadiusMeters + 40) continue;

        for (const branchPath of inter.branches) {
          if (branchPath.length < 2) continue;

          const screenPoints: ScreenPoint[] = [];
          for (const pt of branchPath) {
            const p = this.transformPointToScreen(
              currentLocation,
              pt,
              safeBearing,
              safeScaleFactor,
              centerX,
              centerY,
            );
            if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
              screenPoints.push(p);
            }
          }

          if (screenPoints.length >= 2) {
            ghostBranches.push({ points: screenPoints });

            ghostSegments.push({
              x1: screenPoints[0].x,
              y1: screenPoints[0].y,
              x2: screenPoints[screenPoints.length - 1].x,
              y2: screenPoints[screenPoints.length - 1].y,
            });
          }
        }
      }
    }

    const crossTrackDistanceMeters = Number.isFinite(minDistance) ? Math.round(minDistance) : 0;
    const isOffRoute = crossTrackDistanceMeters > NAVIGATION_CONFIG.OFF_ROUTE_THRESHOLD_METERS;

    return {
      binaryData: new Uint8Array(coords),
      visiblePointsCount: coords.length / 2,
      totalRoutePoints: nodes.length,
      nearestNodeIndex: nearestIndex,
      distanceToDestinationMeters: Math.round(distanceToDestinationMeters),
      crossTrackDistanceMeters,
      isOffRoute,
      ghostSegments,
      ghostBranches,
    };
  }

  private transformPointToScreen(
    currentLocation: LatLng,
    point: LatLng,
    deviceBearing: number,
    scaleFactor: number,
    centerX: number,
    centerY: number,
  ): ScreenPoint {
    const distance = GeoMath.calculateDistance(currentLocation, point);
    const absoluteBearing = GeoMath.calculateBearing(currentLocation, point);
    const relativeBearingRad =
      ((absoluteBearing - deviceBearing) * Math.PI) / 180;

    const dx = distance * Math.sin(relativeBearingRad);
    const dy = distance * Math.cos(relativeBearingRad);

    const x = Math.round(centerX + dx * scaleFactor);
    const y = Math.round(centerY - dy * scaleFactor);

    return { x, y };
  }

  calculateDistance(start: LatLng, end: LatLng): number {
    return GeoMath.calculateDistance(start, end);
  }

  calculateBearing(start: LatLng, end: LatLng): number {
    return GeoMath.calculateBearing(start, end);
  }
}
