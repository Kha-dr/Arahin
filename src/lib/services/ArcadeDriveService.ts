import { get, writable } from 'svelte/store';
import type { LatLng } from '../engine/types';
import { telemetryService, telemetry, currentRoute } from '../stores/spatialStore';

export interface ArcadeDriveState {
  active: boolean;
  speedKmh: number;
  targetSpeedKmh: number;
  heading: number;
  steering: -1 | 0 | 1;
}

export interface ArcadeKeyState {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
}

const DEFAULT_FALLBACK_ORIGIN: LatLng = { lat: -6.2088, lng: 106.8456 };
const TICK_INTERVAL_MS = 40; // 25 Hz
const MAX_SPEED_KMH = 90;
const THROTTLE_RATE_KMH_PER_SEC = 40;
const COAST_DECEL_KMH_PER_SEC = 18;
const BRAKE_RATE_KMH_PER_SEC = 70;

const initialState: ArcadeDriveState = {
  active: false,
  speedKmh: 0,
  targetSpeedKmh: 0,
  heading: 0,
  steering: 0
};

export const arcadeDriveState = writable<ArcadeDriveState>({ ...initialState });

export class ArcadeDriveService {
  private active = false;
  private lat = DEFAULT_FALLBACK_ORIGIN.lat;
  private lng = DEFAULT_FALLBACK_ORIGIN.lng;
  private speedKmh = 0;
  private targetSpeedKmh = 0;
  private heading = 0;
  private keys: ArcadeKeyState = {
    up: false,
    down: false,
    left: false,
    right: false
  };
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTickAt = 0;

  private publishState(): void {
    const steering: -1 | 0 | 1 =
      this.keys.left === this.keys.right ? 0 : this.keys.right ? 1 : -1;
    arcadeDriveState.set({
      active: this.active,
      speedKmh: Math.round(this.speedKmh * 10) / 10,
      targetSpeedKmh: Math.round(this.targetSpeedKmh * 10) / 10,
      heading: Math.round(((this.heading % 360) + 360) % 360),
      steering
    });
  }

  start(): void {
    if (this.active) return;

    const curTelemetry = get(telemetry);
    const route = get(currentRoute);
    const origin =
      curTelemetry.currentLocation ??
      (route && route.points.length > 0 ? route.points[0] : null) ??
      DEFAULT_FALLBACK_ORIGIN;

    this.lat = origin.lat;
    this.lng = origin.lng;
    this.speedKmh = 0;
    this.targetSpeedKmh = 0;
    this.heading = ((curTelemetry.heading || 0) % 360 + 360) % 360;
    this.keys = { up: false, down: false, left: false, right: false };
    this.active = true;
    this.lastTickAt = Date.now();

    telemetryService.pushSimulatedSample(
      { lat: this.lat, lng: this.lng },
      this.speedKmh,
      this.heading
    );
    this.publishState();

    this.timer = setInterval(() => {
      if (!this.active) return;
      const now = Date.now();
      const dtSec = Math.min(0.1, Math.max(0.001, (now - this.lastTickAt) / 1000));
      this.lastTickAt = now;
      this.step(dtSec);
    }, TICK_INTERVAL_MS);
  }

  stop(): void {
    const wasActive = this.active;
    this.active = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.keys = { up: false, down: false, left: false, right: false };
    this.speedKmh = 0;
    this.targetSpeedKmh = 0;

    if (wasActive) {
      telemetryService.pushSimulatedSample(
        { lat: this.lat, lng: this.lng },
        0,
        this.heading
      );
    }
    this.publishState();
  }

  setKeyState(next: Partial<ArcadeKeyState>): void {
    this.keys = {
      up: next.up ?? this.keys.up,
      down: next.down ?? this.keys.down,
      left: next.left ?? this.keys.left,
      right: next.right ?? this.keys.right
    };
    this.publishState();
  }

  instantStop(): void {
    this.targetSpeedKmh = 0;
    this.speedKmh = 0;
    if (this.active) {
      telemetryService.pushSimulatedSample(
        { lat: this.lat, lng: this.lng },
        0,
        this.heading
      );
    }
    this.publishState();
  }

  nudgeSpeed(deltaKmh: number): void {
    if (!Number.isFinite(deltaKmh)) return;
    this.targetSpeedKmh = Math.min(MAX_SPEED_KMH, Math.max(0, this.targetSpeedKmh + deltaKmh));
    this.publishState();
  }

  /**
   * Advances bike kinematics by dtSec seconds and pushes the updated sample to TelemetryService.
   */
  step(dtSec: number): void {
    if (!this.active || !Number.isFinite(dtSec) || dtSec <= 0) return;

    // 1. Hold W = accelerate, release = coast down, hold S = brake
    if (this.keys.down) {
      this.speedKmh = Math.max(0, this.speedKmh - BRAKE_RATE_KMH_PER_SEC * dtSec);
      this.targetSpeedKmh = this.speedKmh;
    } else if (this.keys.up) {
      this.speedKmh = Math.min(MAX_SPEED_KMH, this.speedKmh + THROTTLE_RATE_KMH_PER_SEC * dtSec);
      this.targetSpeedKmh = this.speedKmh;
    } else if (this.speedKmh > 0) {
      this.speedKmh = Math.max(0, this.speedKmh - COAST_DECEL_KMH_PER_SEC * dtSec);
      this.targetSpeedKmh = this.speedKmh;
    }

    // 3. Speed-scaled steering: ~95 deg/s at 0..20 km/h down to ~35 deg/s at 90 km/h
    const steeringDir = this.keys.left === this.keys.right ? 0 : this.keys.right ? 1 : -1;
    if (steeringDir !== 0) {
      const speedFactor = Math.min(1, Math.max(0, (this.speedKmh - 20) / 70));
      const turnRateDegPerSec = 95 - speedFactor * (95 - 35);
      this.heading = ((this.heading + steeringDir * turnRateDegPerSec * dtSec) % 360 + 360) % 360;
    }

    // 4. Advance spherical coordinates
    if (this.speedKmh > 0) {
      const distM = (this.speedKmh / 3.6) * dtSec;
      const rad = (this.heading * Math.PI) / 180;
      const latRad = (this.lat * Math.PI) / 180;
      const dLat = (distM * Math.cos(rad)) / 111320;
      const dLng = (distM * Math.sin(rad)) / (111320 * Math.max(0.01, Math.cos(latRad)));
      this.lat += dLat;
      this.lng += dLng;
    }

    telemetryService.pushSimulatedSample(
      { lat: this.lat, lng: this.lng },
      this.speedKmh,
      this.heading
    );
    this.publishState();
  }
}

export const arcadeDriveService = new ArcadeDriveService();
