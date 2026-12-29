import type {
  LatLng,
  HudConfig,
  SpatialResult,
  ScreenSegment,
  ScreenGhostBranch,
  ScreenPoint,
  RoadIntersection,
  RoadElevation,
} from "./types";
import { GeoMath } from "./GeoMath";
import { NAVIGATION_CONFIG } from "../config/navigationConfig";

export interface GhostIntersection {
  center: LatLng;
  branches: LatLng[][];
}

export function computeHudRiderYRatio(
  is3D: boolean,
  tiltDeg: number,
  showTbt: boolean,
  tbtHeightPercent?: number
): number {
  const clampedTilt = is3D ? Math.min(65, Math.max(0, Number(tiltDeg) || 0)) : 0;
  const sinTilt = Math.sin((clampedTilt * Math.PI) / 180);
  if (!showTbt) {
    return is3D && clampedTilt > 0 ? 0.50 + 0.20 * sinTilt : 0.58;
  }
  const tbtFrac = Math.min(0.40, Math.max(0.12, (Number(tbtHeightPercent) || 22) / 100));
  const usableFrac = 1.0 - tbtFrac;
  if (!is3D || clampedTilt <= 0) {
    return Math.min(usableFrac - 0.10, usableFrac * 0.62);
  }
  const baseFrac = usableFrac * (0.58 + 0.18 * sinTilt);
  return Math.min(usableFrac - 0.10, Math.max(0.38, baseFrac));
}

/**
 * Generates real intersecting cross roads and curved side street branches.
 */
export function generateGhostRoads(
  realIntersections?: RoadIntersection[],
  branchLengthMeters: number = 30,
): GhostIntersection[] {
  if (!realIntersections || realIntersections.length === 0) return [];

  const intersections: GhostIntersection[] = [];

  for (const inter of realIntersections) {
    const branches: LatLng[][] = [];

    if (inter.geometryBranches && inter.geometryBranches.length > 0) {
      for (const geom of inter.geometryBranches) {
        if (geom.length >= 2) branches.push(geom);
      }
    } else if (inter.nonRouteBearings && inter.nonRouteBearings.length > 0) {
      for (let bIdx = 0; bIdx < inter.nonRouteBearings.length; bIdx++) {
        const baseBearing = inter.nonRouteBearings[bIdx];
        const path: LatLng[] = [inter.location];
        const numSteps = 5;
        const stepDist = branchLengthMeters / numSteps;
        const hash = Math.sin(inter.location.lat * 1000 + inter.location.lng * 1000 + bIdx) * 10;
        const curveRateDegPerStep = hash % 4.5;

        let currentPoint = inter.location;
        let currentBearing = baseBearing;

        for (let s = 1; s <= numSteps; s++) {
          currentBearing = (currentBearing + curveRateDegPerStep * (s * 0.4) + 360) % 360;
          currentPoint = GeoMath.offsetCoordinate(currentPoint, stepDist, currentBearing);
          path.push(currentPoint);
        }

        branches.push(path);
      }
    }

    if (branches.length > 0) {
      intersections.push({ center: inter.location, branches });
    }
  }

  return intersections;
}

export class GhostRoadEngine {
  generateGhostRoads = generateGhostRoads;
}

export class SpatialTransformationEngine {
  static readonly DEFAULT_SCALE_FACTOR = 2.0;
  private cumulativeDistancesCache = new WeakMap<LatLng[], Float64Array>();

  private getCumulativeDistances(nodes: LatLng[]): Float64Array {
    const cached = this.cumulativeDistancesCache.get(nodes);
    if (cached && cached.length === nodes.length) {
      return cached;
    }
    const cum = new Float64Array(nodes.length);
    for (let i = 0; i < nodes.length - 1; i++) {
      cum[i + 1] = cum[i] + GeoMath.calculateDistance(nodes[i], nodes[i + 1]);
    }
    this.cumulativeDistancesCache.set(nodes, cum);
    return cum;
  }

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
   * @param segmentElevations Optional per-segment elevation levels (length = nodes.length - 1).
   * @returns SpatialResult with binary byte array and curved intersecting ghost road branches.
   */
  transform(
    currentLocation: LatLng,
    nodes: LatLng[],
    deviceBearing: number = 0,
    config: HudConfig,
    realIntersections?: RoadIntersection[],
    segmentElevations?: RoadElevation[],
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
    const isCube = config.shape === "cube";
    const isQuarterTurn = isCube && (config.displayRotation === 90 || config.displayRotation === 270);
    const rawW = Math.max(32, Number(isCube ? config.width : config.diameter) || 240);
    const rawH = Math.max(32, Number(isCube ? config.height : config.diameter) || 240);
    const width = isQuarterTurn ? rawH : rawW;
    const height = isQuarterTurn ? rawW : rawH;
    // Keep 2.5D perspective scale consistent across all display sizes
    const baseScaleFactor = Math.max(0.1, Number(config.scaleFactor) || 2.0);
    const minDim = Math.min(width, height);
    const safeScaleFactor = baseScaleFactor * (minDim / 240);
    const centerX = width / 2;
    const centerY = height / 2;
    const radius = width / 2;

    // Viewport padding (extend points 40px outside boundary for smooth vector rendering)
    const padding = 40;
    const outerRadius = radius + padding;
    const outerRadiusSq = outerRadius * outerRadius;

    const coords: number[] = [];
    const hasSegmentElevations = Boolean(
      segmentElevations && nodes.length >= 2 && segmentElevations.length === nodes.length - 1
    );
    const routeSegmentElevations: RoadElevation[] | undefined = hasSegmentElevations ? [] : undefined;
    let prevSrcIdx = -1;
    let minDistanceSq = Infinity;
    let nearestIndex = 0;

    // 1. Find closest route node to vehicle location using fast equirectangular comparison
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!node || isNaN(node.lat) || isNaN(node.lng)) continue;

      const distSq = GeoMath.calculateDistanceFastSq(currentLocation, node);
      if (distSq < minDistanceSq) {
        minDistanceSq = distSq;
        nearestIndex = i;
      }
    }

    const minDistance = Number.isFinite(minDistanceSq)
      ? GeoMath.calculateDistance(currentLocation, nodes[nearestIndex])
      : Infinity;

    // 2. Focus transformation on visible path with generous trailing route behind vehicle
    const startIndex = Math.max(0, nearestIndex - 12);
    const endIndex = Math.min(nodes.length, nearestIndex + 24);

    const is3D = config.spatialTilt !== false;
    const tiltDeg = is3D ? Math.min(65, Math.max(0, Number(config.tiltAngle ?? 45))) : 0;
    const tiltRad = (tiltDeg * Math.PI) / 180;
    const sinTilt = Math.sin(tiltRad);
    const cosTiltHalf = Math.cos(tiltRad * 0.5);
    const showTbt = config.showTurnByTurn !== false;
    const riderY = height * computeHudRiderYRatio(is3D, tiltDeg, showTbt, config.tbtHeightPercent);

    for (let i = startIndex; i < endIndex; i++) {
      const node = nodes[i];
      if (!node || isNaN(node.lat) || isNaN(node.lng)) continue;

      const distance = GeoMath.calculateDistance(currentLocation, node);
      const absoluteBearing = GeoMath.calculateBearing(currentLocation, node);
      const relativeBearingRad =
        ((absoluteBearing - safeBearing) * Math.PI) / 180;

      const dx = distance * Math.sin(relativeBearingRad);
      const dy = distance * Math.cos(relativeBearingRad);

      let rawX: number;
      let rawY: number;

      if (is3D && tiltDeg > 0) {
        if (dy >= 0) {
          const depth = 1.0 + (dy / 40.0) * sinTilt;
          rawX = centerX + (dx * safeScaleFactor) / depth;
          rawY = riderY - (dy * safeScaleFactor * cosTiltHalf) / depth;
        } else {
          rawX = centerX + dx * safeScaleFactor;
          rawY = riderY - dy * safeScaleFactor * (1.0 - 0.25 * sinTilt);
        }
      } else {
        rawX = centerX + dx * safeScaleFactor;
        rawY = riderY - dy * safeScaleFactor;
      }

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
        const dy2 = rawY - riderY;
        isInside = dx2 * dx2 + dy2 * dy2 <= outerRadiusSq;
      }

      if (isInside) {
        // Normalize >255px displays (e.g. 466x466 AMOLED) into 0..240 uint8 wire space
        const wireX = width > 255 ? (rawX * 240) / width : rawX;
        const wireY = height > 255 ? (rawY * 240) / height : rawY;
        const x = Math.min(255, Math.max(0, Math.round(wireX)));
        const y = Math.min(255, Math.max(0, Math.round(wireY)));
        coords.push(x, y);
        if (routeSegmentElevations !== undefined) {
          if (prevSrcIdx >= 0) {
            routeSegmentElevations.push(
              segmentElevations![Math.min(prevSrcIdx, segmentElevations!.length - 1)]
            );
          }
          prevSrcIdx = i;
        }
      }
    }

    // Calculate remaining route distance to destination from nearest node in O(1)
    let distanceToDestinationMeters = 0;
    if (nodes.length > 0) {
      if (Number.isFinite(minDistance)) distanceToDestinationMeters += minDistance;
      const cumDistances = this.getCumulativeDistances(nodes);
      distanceToDestinationMeters += Math.max(0, cumDistances[nodes.length - 1] - cumDistances[nearestIndex]);
    }

    // Transform curved real-world road intersections from OpenStreetMap
    const ghostSegments: ScreenSegment[] = [];
    const ghostBranches: ScreenGhostBranch[] = [];

    if (
      config.showGhostRoads !== false &&
      realIntersections &&
      realIntersections.length > 0
    ) {
      const viewRadiusMeters = outerRadius / safeScaleFactor;
      const cullRadius = viewRadiusMeters + 40;
      const cullRadiusSq = cullRadius * cullRadius;
      const nearbyIntersections = realIntersections.filter(
        (inter) => GeoMath.calculateDistanceFastSq(currentLocation, inter.location) <= cullRadiusSq
      );
      const intersections = generateGhostRoads(
        nearbyIntersections,
        42,
      );

      for (const inter of intersections) {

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
              is3D,
              riderY,
              tiltDeg
            );
            if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
              screenPoints.push(p);
            }
          }

          if (screenPoints.length >= 2 && coords.length >= 4) {
            // Snap junction root directly to the closest segment of the visible main route polyline;
            // drop orphaned/hanging ghost branches that are not connected to the visible route.
            let minSq = Infinity;
            let snapX = screenPoints[0].x;
            let snapY = screenPoints[0].y;
            const cScaleX = width > 255 ? width / 240 : 1;
            const cScaleY = height > 255 ? height / 240 : 1;

            for (let ci = 0; ci < coords.length - 2; ci += 2) {
              const ax = coords[ci] * cScaleX;
              const ay = coords[ci + 1] * cScaleY;
              const bx = coords[ci + 2] * cScaleX;
              const by = coords[ci + 3] * cScaleY;

              const abx = bx - ax;
              const aby = by - ay;
              const abLenSq = abx * abx + aby * aby;
              if (abLenSq === 0) continue;

              const apx = screenPoints[0].x - ax;
              const apy = screenPoints[0].y - ay;
              const t = Math.max(0, Math.min(1, (apx * abx + apy * aby) / abLenSq));

              const projX = ax + t * abx;
              const projY = ay + t * aby;

              const dSq = (screenPoints[0].x - projX) * (screenPoints[0].x - projX) +
                          (screenPoints[0].y - projY) * (screenPoints[0].y - projY);
              if (dSq < minSq) {
                minSq = dSq;
                snapX = projX;
                snapY = projY;
              }
            }

            const snapRadius = Math.max(18, (width / 240) * 18);
            if (minSq > snapRadius * snapRadius) {
              continue;
            }

            // Ensure the connected junction root is inside the visible HUD boundary
            if (config.shape === "cube") {
              if (snapX < 0 || snapX > width || snapY < 0 || snapY > height) continue;
            } else {
              const rdx = snapX - centerX;
              const rdy = snapY - centerY;
              if (rdx * rdx + rdy * rdy > radius * radius) continue;
            }

            screenPoints[0] = { x: snapX, y: snapY };
            ghostBranches.push({ points: screenPoints });

            const gScaleX = width > 255 ? 240 / width : 1;
            const gScaleY = height > 255 ? 240 / height : 1;
            ghostSegments.push({
              x1: Math.min(255, Math.max(0, Math.round(screenPoints[0].x * gScaleX))),
              y1: Math.min(255, Math.max(0, Math.round(screenPoints[0].y * gScaleY))),
              x2: Math.min(255, Math.max(0, Math.round(screenPoints[screenPoints.length - 1].x * gScaleX))),
              y2: Math.min(255, Math.max(0, Math.round(screenPoints[screenPoints.length - 1].y * gScaleY))),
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
      ...(routeSegmentElevations !== undefined ? { routeSegmentElevations } : {}),
    };
  }

  private transformPointToScreen(
    currentLocation: LatLng,
    point: LatLng,
    deviceBearing: number,
    scaleFactor: number,
    centerX: number,
    centerY: number,
    is3D: boolean = false,
    riderY: number = centerY,
    tiltDeg: number = 45
  ): ScreenPoint {
    const distance = GeoMath.calculateDistance(currentLocation, point);
    const absoluteBearing = GeoMath.calculateBearing(currentLocation, point);
    const relativeBearingRad =
      ((absoluteBearing - deviceBearing) * Math.PI) / 180;

    const dx = distance * Math.sin(relativeBearingRad);
    const dy = distance * Math.cos(relativeBearingRad);

    let x: number;
    let y: number;

    if (is3D && tiltDeg > 0) {
      const tiltRad = (tiltDeg * Math.PI) / 180;
      const sinTilt = Math.sin(tiltRad);
      const cosTiltHalf = Math.cos(tiltRad * 0.5);
      if (dy >= 0) {
        const depth = 1.0 + (dy / 40.0) * sinTilt;
        x = Math.round(centerX + (dx * scaleFactor) / depth);
        y = Math.round(riderY - (dy * scaleFactor * cosTiltHalf) / depth);
      } else {
        x = Math.round(centerX + dx * scaleFactor);
        y = Math.round(riderY - dy * scaleFactor * (1.0 - 0.25 * sinTilt));
      }
    } else {
      x = Math.round(centerX + dx * scaleFactor);
      y = Math.round(centerY - dy * scaleFactor);
    }

    return { x, y };
  }

  calculateDistance(start: LatLng, end: LatLng): number {
    return GeoMath.calculateDistance(start, end);
  }

  calculateBearing(start: LatLng, end: LatLng): number {
    return GeoMath.calculateBearing(start, end);
  }
}
