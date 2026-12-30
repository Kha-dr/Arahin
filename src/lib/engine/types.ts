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

export type HudColorTheme = 'white' | 'cyan' | 'amber' | 'emerald' | 'monochrome' | 'gta6_pink';

export type MapEngineMode = 'minimal' | 'flat_map';

export interface BoardCapabilities {
  supportsBrightness: boolean;
  supportsColorTheme: boolean;
  supportsRotation: boolean;
  supportsMapStore?: boolean;
}

export interface HudConfig {
  shape: HudShape;
  width: number;
  height: number;
  diameter: number;
  scaleFactor: number; // Pixels per meter (default 2.0)
  autoZoom?: boolean; // Optional speed & turn-proximity auto-zoom (default false)
  roadWidthMeters: number; // Real-world road width in meters (default 5.0m)
  arrowSize: number; // Vehicle chevron indicator size in pixels (default 14)
  colorTheme?: HudColorTheme; // HUD Color Palette ('white' | 'cyan' | 'amber' | 'emerald' | 'monochrome' | 'gta6_pink')
  brightness?: number; // Screen Brightness: 10..100% (default 100%)
  showGhostRoads: boolean; // Show intersecting crossroads
  showTurnByTurn?: boolean; // Show Turn-by-Turn & Lane Guidance below HUD
  tbtHeightPercent?: number; // TBT Docked height proportion: 15..35% (default 20%)
  tbtFontSize?: number; // Road name text size in px: 8..14px (default 10px)
  tbtOpacity?: number; // TBT background opacity: 0.5..1.0 (default 0.95)
  routingProvider?: 'google' | 'osrm'; // Google Routes API vs OpenStreetMap (OSRM)
  travelMode?: 'TWO_WHEELER' | 'DRIVE' | 'BICYCLE'; // Vehicle travel mode for routing engine
  bleRefreshHz?: 10 | 15 | 20 | 30; // BLE frame TX refresh rate in Hz (default 20)
  displayRotation?: 0 | 90 | 180 | 270; // Hardware display orientation in degrees (default 0)
  bleDeadband?: boolean; // Spatial Deadband Throttling: Suppress redundant radio ticks when stationary
  dashboardMode?: 'hud' | 'bike_computer' | 'options'; // HUD Navigation view vs Standby Bike Computer vs Options
  navigationMode?: 'route' | 'compass'; // On-road Turn-by-Turn vs Off-road Waypoint Compass
  spatialTilt?: boolean; // 2.5D Spatial Perspective: Tilted forward for depth perception & horizon vanishing look
  tiltAngle?: number; // Perspective tilt pitch angle: 0..65 degrees (default 45)
  autoResetTripOnStart?: boolean; // Automatically reset trip odometer when starting a journey (default false)
  mapEngineMode?: MapEngineMode; // 'minimal' (Minimal Route Engine) vs 'flat_map' (Flat Map Engine)
}

export interface TripStats {
  totalDistanceMeters: number;
  elapsedTimeSeconds: number;
  maxSpeedKmh: number;
  isMoving: boolean;
  startTime: number;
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

export interface HudPaletteDef {
  id: HudColorTheme;
  name: string;
  opcode: number;
  previewColor: string;
  routeSolid: string;
  routeFade: string;
  accent: string;
  compassTicks: string;
  vehicleFill: string;
  lookAheadColor: string;
}

export const HUD_COLOR_PALETTES: Record<HudColorTheme, HudPaletteDef> = {
  white: {
    id: 'white',
    name: 'Default',
    opcode: 0x01,
    previewColor: '#7eb6ff',
    routeSolid: '#7eb6ff',
    routeFade: 'rgba(126, 182, 255, 0.70)',
    accent: '#5b9bf0',
    compassTicks: '#475569',
    vehicleFill: '#e2f1ff',
    lookAheadColor: '#ffb703'
  },
  cyan: {
    id: 'cyan',
    name: 'Cyan',
    opcode: 0x02,
    previewColor: '#00f5ff',
    routeSolid: '#00f5ff',
    routeFade: 'rgba(0, 245, 255, 0.70)',
    accent: '#00f5ff',
    compassTicks: '#0e7490',
    vehicleFill: '#ffb703',
    lookAheadColor: '#ff5e5b'
  },
  amber: {
    id: 'amber',
    name: 'Amber',
    opcode: 0x03,
    previewColor: '#ffb703',
    routeSolid: '#ffb703',
    routeFade: 'rgba(255, 183, 3, 0.70)',
    accent: '#ffb703',
    compassTicks: '#b45309',
    vehicleFill: '#00e5ff',
    lookAheadColor: '#ffffff'
  },
  emerald: {
    id: 'emerald',
    name: 'Emerald',
    opcode: 0x04,
    previewColor: '#10b981',
    routeSolid: '#10b981',
    routeFade: 'rgba(16, 185, 129, 0.70)',
    accent: '#10b981',
    compassTicks: '#047857',
    vehicleFill: '#ffb703',
    lookAheadColor: '#38bdf8'
  },
  monochrome: {
    id: 'monochrome',
    name: 'Mono',
    opcode: 0x05,
    previewColor: '#e2e8f0',
    routeSolid: '#e2e8f0',
    routeFade: 'rgba(226, 232, 240, 0.65)',
    accent: '#94a3b8',
    compassTicks: '#475569',
    vehicleFill: '#38bdf8',
    lookAheadColor: '#ffb703'
  },
  gta6_pink: {
    id: 'gta6_pink',
    name: 'Pink',
    opcode: 0x06,
    previewColor: '#ff2e93',
    routeSolid: '#ff2e93',
    routeFade: 'rgba(255, 46, 147, 0.72)',
    accent: '#ff70b8',
    compassTicks: '#9d174d',
    vehicleFill: '#00f5ff',
    lookAheadColor: '#ffe066'
  }
};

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
  isOffRoute: boolean; // True if vehicle has deviated beyond threshold
  routeBearingDeg?: number; // Local forward route bearing (0..360) at nearestNodeIndex
  ghostSegments: ScreenSegment[]; // 2-point segments (compat)
  ghostBranches: ScreenGhostBranch[]; // Curved multi-point crossroad paths
  routeSegmentElevations?: RoadElevation[];
}

export interface RoadIntersection {
  location: LatLng;
  nonRouteBearings: number[]; // Actual compass angles of intersecting side streets
  geometryBranches?: LatLng[][]; // Optional real curved OSM way geometries
}

export type RoadElevation = 0 | 1 | 2 | 3;

export const ROAD_ELEV_TUNNEL: RoadElevation = 0;
export const ROAD_ELEV_GROUND: RoadElevation = 1;
export const ROAD_ELEV_BRIDGE: RoadElevation = 2;
export const ROAD_ELEV_UPPER: RoadElevation = 3;

export interface RouteInfo {
  points: LatLng[];
  origin: LatLng;
  destination: LatLng;
  originName: string;
  destinationName: string;
  distanceMeters: number;
  durationSeconds: number;
  summary: string;
  source: 'google' | 'osrm' | 'brouter' | 'offline' | 'preset' | 'custom';
  intersections?: RoadIntersection[];
  steps?: RouteStep[];
  waypoints?: LatLng[];
  segmentElevations?: RoadElevation[];
}
