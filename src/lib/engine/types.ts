export interface LatLng {
  lat: number;
  lng: number;
}

export type HudShape = 'circle' | 'cube';

export type ManeuverType =
  | 'TURN_LEFT'
  | 'TURN_RIGHT'
  | 'TURN_SLIGHT_LEFT'
  | 'TURN_SLIGHT_RIGHT'
  | 'TURN_SHARP_LEFT'
  | 'TURN_SHARP_RIGHT'
  | 'UTURN_LEFT'
  | 'UTURN_RIGHT'
  | 'RAMP_LEFT'
  | 'RAMP_RIGHT'
  | 'FORK_LEFT'
  | 'FORK_RIGHT'
  | 'ROUNDABOUT'
  | 'STRAIGHT'
  | 'MERGE'
  | 'DEPART'
  | 'DESTINATION';

export interface LaneIndicator {
  directions: ('STRAIGHT' | 'LEFT' | 'RIGHT' | 'SLIGHT_LEFT' | 'SLIGHT_RIGHT' | 'UTURN')[];
  isRecommended: boolean;
}

export interface RouteStep {
  instruction: string;
  streetName: string;
  maneuver: ManeuverType;
  location: LatLng;
  distanceMeters: number;
  lanes?: LaneIndicator[];
}

export interface TbtGuidanceState {
  currentStep: RouteStep | null;
  nextStep: RouteStep | null;
  distanceToManeuverMeters: number;
  stepIndex: number;
  totalSteps: number;
  isApproachingManeuver: boolean; // within 500m of turn
  showLanes: boolean; // lanes available and approaching
}

export interface HudConfig {
  shape: HudShape;
  width: number;
  height: number;
  diameter: number;
  scaleFactor: number; // Pixels per meter (default 2.0)
  roadWidthMeters: number; // Real-world road width in meters (default 5.0m)
  arrowSize: number; // Vehicle chevron indicator size in pixels (default 14)
  showGhostRoads: boolean; // Show intersecting crossroads
  showTurnByTurn?: boolean; // Show Turn-by-Turn & Lane Guidance below HUD
}

export interface TelemetryData {
  currentLocation: LatLng | null;
  heading: number; // 0..360 degrees
  speed: number | null; // km/h
  accuracy: number | null; // meters
  isTracking: boolean;
  isSimulating: boolean;
  simulationSpeed: number; // km/h
  simulationProgress: number; // 0..1
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface ScreenSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ScreenGhostBranch {
  points: ScreenPoint[]; // Multi-point curved crossroad path
}

export interface SpatialResult {
  binaryData: Uint8Array; // [x1, y1, x2, y2, ...]
  visiblePointsCount: number;
  totalRoutePoints: number;
  nearestNodeIndex: number;
  distanceToDestinationMeters: number;
  crossTrackDistanceMeters: number; // Distance from current location to closest route segment
  isOffRoute: boolean; // True if vehicle has deviated beyond threshold (> 45m)
  ghostSegments: ScreenSegment[]; // 2-point segments (compat)
  ghostBranches: ScreenGhostBranch[]; // Curved multi-point crossroad paths
}

export interface RoadIntersection {
  location: LatLng;
  nonRouteBearings: number[]; // Actual compass angles of intersecting side streets
  geometryBranches?: LatLng[][]; // Optional real curved OSM way geometries
}

export interface RouteInfo {
  points: LatLng[];
  origin: LatLng;
  destination: LatLng;
  originName: string;
  destinationName: string;
  distanceMeters: number;
  durationSeconds: number;
  summary: string;
  source: 'google' | 'osrm' | 'preset' | 'custom';
  intersections?: RoadIntersection[];
  steps?: RouteStep[];
}
