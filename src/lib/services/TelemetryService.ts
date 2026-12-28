import { writable } from 'svelte/store';
import type { LatLng, TelemetryData } from '../engine/types';
import { GeoMath } from '../engine/GeoMath';
import { wakeLockService } from './WakeLockService';
import { backgroundKeepAliveService } from './BackgroundKeepAliveService';

export class TelemetryService {
  private data: TelemetryData = {
    currentLocation: null,
    heading: 0,
    speed: null,
    accuracy: null,
    isTracking: false,
    isSimulating: false,
    simulationSpeed: 45,
    simulationProgress: 0
  };

  private store = writable<TelemetryData>(this.data);
  public subscribe = this.store.subscribe;

  private watchId: number | null = null;
  private orientationHandler: ((event: Event) => void) | null = null;
  private simulationTimer: number | null = null;
  private simulationWorker: Worker | null = null;
  private simulationWorkerUrl: string | null = null;

  constructor() {
    if (typeof window !== 'undefined' && navigator.geolocation) {
      this.getCurrentGpsLocation().catch(() => {});
    }
  }

  private notify() {
    this.store.set({ ...this.data });
  }

  /**
   * Prompts and acquires current real-world hardware GPS coordinates.
   */
  async getCurrentGpsLocation(): Promise<LatLng> {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      if (this.data.currentLocation) return this.data.currentLocation;
      throw new Error('Geolocation is not supported by your browser/device.');
    }

    return new Promise<LatLng>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const loc: LatLng = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude
          };
          this.data.currentLocation = loc;
          this.data.accuracy = pos.coords.accuracy !== null ? Math.round(pos.coords.accuracy) : null;
          if (pos.coords.speed !== null) {
            this.data.speed = Math.round(pos.coords.speed * 3.6);
          }
          if (pos.coords.heading !== null && !isNaN(pos.coords.heading)) {
            this.data.heading = Math.round(pos.coords.heading);
          }
          this.notify();
          resolve(loc);
        },
        (err) => {
          console.warn('Geolocation query warning:', err.message);
          if (this.data.currentLocation) {
            resolve(this.data.currentLocation);
          } else {
            reject(err);
          }
        },
        {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 5000
        }
      );
    });
  }

  /**
   * Starts live HTML5 GPS Location Tracking and Compass Orientation.
   */
  startTracking(): boolean {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      console.warn('Geolocation is not supported by this browser.');
      return false;
    }

    this.stopSimulation();
    this.data.isTracking = true;
    this.notify();

    wakeLockService.request().catch(() => {});
    backgroundKeepAliveService.start().catch(() => {});
    this.getCurrentGpsLocation().catch(() => {});

    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.data.currentLocation = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude
        };
        this.data.speed = pos.coords.speed !== null ? Math.round(pos.coords.speed * 3.6) : null;
        this.data.accuracy = pos.coords.accuracy !== null ? Math.round(pos.coords.accuracy) : null;

        if (pos.coords.heading !== null && !isNaN(pos.coords.heading)) {
          this.data.heading = Math.round(pos.coords.heading);
        }
        this.notify();
      },
      (err) => {
        console.warn('Geolocation watch error:', err);
      },
      {
        enableHighAccuracy: true,
        maximumAge: 1000,
        timeout: 10000
      }
    );

    if (typeof window !== 'undefined' && 'DeviceOrientationEvent' in window) {
      let lastEmitTime = 0;
      let lastEmittedHeading: number | null = null;

      this.orientationHandler = (e: Event) => {
        const orient = e as DeviceOrientationEvent;
        const webkitHeading = (orient as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
        let rawHeading: number | null = null;
        if (typeof webkitHeading === 'number' && !isNaN(webkitHeading)) {
          rawHeading = webkitHeading;
        } else if (orient.alpha !== null && !isNaN(orient.alpha)) {
          rawHeading = 360 - orient.alpha;
        }
        if (rawHeading === null) return;

        const normalized = ((rawHeading % 360) + 360) % 360;
        const now = Date.now();
        const elapsed = now - lastEmitTime;

        if (lastEmittedHeading !== null) {
          let delta = Math.abs(normalized - lastEmittedHeading);
          if (delta > 180) delta = 360 - delta;
          if (elapsed < 150 && (elapsed < 45 || delta < 1.5)) {
            return;
          }
        }

        lastEmitTime = now;
        lastEmittedHeading = normalized;
        this.data.heading = Math.round(normalized);
        this.notify();
      };

      window.addEventListener('deviceorientation', this.orientationHandler as EventListener, true);
    }

    return true;
  }

  startLiveTracking(): boolean {
    return this.startTracking();
  }

  stopTracking() {
    this.data.isTracking = false;
    if (!this.data.isSimulating) {
      this.data.speed = 0;
    }
    backgroundKeepAliveService.stop();
    if (this.watchId !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(this.watchId);
      this.watchId = null;
    }
    if (this.orientationHandler && typeof window !== 'undefined') {
      window.removeEventListener('deviceorientation', this.orientationHandler as EventListener, true);
      this.orientationHandler = null;
    }
    if (!this.data.isSimulating) {
      wakeLockService.release().catch(() => {});
    }
    this.notify();
  }

  stopLiveTracking() {
    this.stopTracking();
  }

  /**
   * Starts a smooth physics-based route simulation with continuous interpolation and realistic turn dynamics.
   */
  startSimulation(routePoints: LatLng[], speedKmh: number = 45) {
    if (!routePoints || routePoints.length < 2) return;

    this.stopTracking();
    this.stopSimulation();

    this.data.isSimulating = true;
    this.data.simulationSpeed = speedKmh;
    this.data.speed = speedKmh;

    wakeLockService.request().catch(() => {});

    const distances: number[] = [0];
    let totalDistance = 0;
    for (let i = 0; i < routePoints.length - 1; i++) {
      const d = GeoMath.calculateDistance(routePoints[i], routePoints[i + 1]);
      totalDistance += d;
      distances.push(totalDistance);
    }

    if (totalDistance <= 0) return;

    let currentDistance = 0;
    let currentHeading = GeoMath.calculateBearing(routePoints[0], routePoints[1]);
    this.data.heading = Math.round(currentHeading);
    this.data.currentLocation = routePoints[0];
    this.data.simulationProgress = 0;
    this.notify();

    let lastTime = Date.now();
    const TICK_INTERVAL_MS = 25; // 40 FPS

    const stepTick = () => {
      if (!this.data.isSimulating) return;
      const now = Date.now();
      const dt = Math.min(1.5, Math.max(0, (now - lastTime) / 1000));
      lastTime = now;

      const speedMs = (this.data.simulationSpeed * 1000) / 3600;
      currentDistance += speedMs * dt;

      if (currentDistance >= totalDistance) {
        currentDistance = 0;
      }

      this.data.simulationProgress = currentDistance / totalDistance;

      let segIdx = 0;
      while (segIdx < distances.length - 2 && distances[segIdx + 1] < currentDistance) {
        segIdx++;
      }

      const segStartDist = distances[segIdx];
      const segEndDist = distances[segIdx + 1];
      const segLength = segEndDist - segStartDist;
      const frac = segLength > 0 ? (currentDistance - segStartDist) / segLength : 0;

      this.data.currentLocation = GeoMath.interpolate(
        routePoints[segIdx],
        routePoints[segIdx + 1],
        Math.min(1.0, Math.max(0.0, frac))
      );

      const currentSegmentBearing = GeoMath.calculateBearing(
        routePoints[segIdx],
        routePoints[segIdx + 1]
      );

      let targetHeading = currentSegmentBearing;

      const distToSegmentEnd = segEndDist - currentDistance;
      if (distToSegmentEnd < 2.5 && segIdx < routePoints.length - 2) {
        const nextSegmentBearing = GeoMath.calculateBearing(
          routePoints[segIdx + 1],
          routePoints[segIdx + 2]
        );
        const blendFactor = 1.0 - (distToSegmentEnd / 2.5);
        targetHeading = GeoMath.lerpAngle(currentSegmentBearing, nextSegmentBearing, blendFactor);
      }

      currentHeading = GeoMath.lerpAngle(currentHeading, targetHeading, dt * 8.0);
      this.data.heading = Math.round(currentHeading);

      this.notify();
    };

    // Use a Web Worker ticker so Chrome does not throttle simulation to 1Hz in background tabs
    if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      try {
        const blob = new Blob([`setInterval(() => postMessage(0), ${TICK_INTERVAL_MS});`], { type: 'application/javascript' });
        this.simulationWorkerUrl = URL.createObjectURL(blob);
        this.simulationWorker = new Worker(this.simulationWorkerUrl);
        this.simulationWorker.onmessage = stepTick;
        return;
      } catch {
        // Fallback to window.setInterval below
      }
    }

    this.simulationTimer = window.setInterval(stepTick, TICK_INTERVAL_MS);
  }

  stopSimulation() {
    this.data.isSimulating = false;
    if (!this.data.isTracking) {
      this.data.speed = 0;
    }
    if (this.simulationWorker !== null) {
      this.simulationWorker.terminate();
      this.simulationWorker = null;
    }
    if (this.simulationWorkerUrl !== null && typeof URL !== 'undefined') {
      URL.revokeObjectURL(this.simulationWorkerUrl);
      this.simulationWorkerUrl = null;
    }
    if (this.simulationTimer !== null) {
      clearInterval(this.simulationTimer);
      this.simulationTimer = null;
    }
    if (!this.data.isTracking) {
      wakeLockService.release().catch(() => {});
    }
    this.notify();
  }

  setSimulationSpeed(kmh: number) {
    this.data.simulationSpeed = kmh;
    if (this.data.isSimulating) {
      this.data.speed = kmh;
    }
    this.notify();
  }

  setHeading(heading: number) {
    this.data.heading = ((heading % 360) + 360) % 360;
    this.notify();
  }

  setLocation(loc: LatLng) {
    this.data.currentLocation = loc;
    this.notify();
  }

  /**
   * Pushes a simulated telemetry sample (e.g. from ArcadeDriveService) while cleanly
   * stopping any active live GPS watch or scripted route simulation.
   */
  pushSimulatedSample(loc: LatLng, speedKmh: number, heading: number) {
    if (this.data.isTracking) {
      this.stopTracking();
    }
    if (this.data.isSimulating) {
      this.stopSimulation();
    }
    this.data.currentLocation = loc;
    this.data.speed = Math.max(0, Math.round(speedKmh));
    this.data.heading = Math.round(((heading % 360) + 360) % 360);
    this.data.accuracy = 3;
    this.notify();
  }
}
