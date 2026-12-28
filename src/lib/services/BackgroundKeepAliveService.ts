import { writable } from 'svelte/store';
import type { RouteStep } from '../engine/types';

/**
 * Service to maintain continuous background execution on iOS & Android
 * when the phone is locked in the rider's pocket.
 *
 * Utilizes a silent audio loop and the standard MediaSession API to:
 * 1. Prevent mobile OS aggressive sleep/suspension of GPS & Web Bluetooth threads.
 * 2. Display live glanceable Turn-by-Turn guidance in the phone's Lock Screen & Notification shade.
 */
export class BackgroundKeepAliveService {
  private audioElement: HTMLAudioElement | null = null;
  private isRunning = false;
  private lastNotifKey: string | null = null;
  public isActive = writable<boolean>(false);

  // Minimal 1-second silent WAV base64
  private static readonly SILENT_WAV_BASE64 =
    'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAP8A/w==';

  private static readonly MANEUVER_SYMBOLS: Record<string, string> = {
    TURN_LEFT: '↰ Turn Left',
    TURN_RIGHT: '↱ Turn Right',
    TURN_SLIGHT_LEFT: '↖ Slight Left',
    TURN_SLIGHT_RIGHT: '↗ Slight Right',
    TURN_SHARP_LEFT: '⮢ Sharp Left',
    TURN_SHARP_RIGHT: '⮣ Sharp Right',
    UTURN_LEFT: '⮌ U-Turn',
    UTURN_RIGHT: '⮍ U-Turn',
    STRAIGHT: '↑ Straight',
    ROUNDABOUT: '⭮ Roundabout',
    DESTINATION: '📍 Arrive at Destination'
  };

  /**
   * Starts the background audio keep-alive session and sets up MediaSession metadata.
   */
  async start(): Promise<boolean> {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return false;
    }

    if (this.isRunning) return true;

    try {
      if (!this.audioElement) {
        this.audioElement = new Audio(BackgroundKeepAliveService.SILENT_WAV_BASE64);
        this.audioElement.loop = true;
        this.audioElement.volume = 0.01; // Silent / minimal volume
      }

      await this.audioElement.play();
      this.isRunning = true;
      this.isActive.set(true);

      this.initMediaSession();
      return true;
    } catch (err) {
      console.warn('[KeepAlive] Audio keep-alive could not start automatically (requires user gesture):', err);
      return false;
    }
  }

  /**
   * Stops the background keep-alive audio session.
   */
  stop(): void {
    if (this.audioElement) {
      try {
        this.audioElement.pause();
        this.audioElement.currentTime = 0;
      } catch {
        // Ignore pause errors
      }
    }
    this.isRunning = false;
    this.lastNotifKey = null;
    this.isActive.set(false);

    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      navigator.mediaSession.metadata = null;
    }
  }

  /**
   * Updates Lock Screen & Notification Shade Turn-by-Turn guidance via MediaSession.
   */
  updateGuidanceNotification(
    currentStep: RouteStep | null,
    distanceMeters: number,
    isTurnNow: boolean,
    stepIndex: number = -1
  ): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !this.isRunning) {
      return;
    }

    if (!currentStep) {
      const emptyKey = 'NO_STEP';
      if (this.lastNotifKey === emptyKey) return;
      this.lastNotifKey = emptyKey;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: 'Kilas Arahin Navigation',
        artist: 'Kilas Connected & Streaming',
        album: 'Kilas Arahin HUD'
      });
      return;
    }

    const distStr = isTurnNow ? 'NOW' : distanceMeters >= 1000 ? `${(distanceMeters / 1000).toFixed(1)}km` : `${distanceMeters}m`;
    const notifKey = `${stepIndex}|${currentStep.instruction || ''}|${currentStep.streetName || ''}|${currentStep.maneuver}|${distStr}`;
    if (this.lastNotifKey === notifKey) {
      return;
    }
    this.lastNotifKey = notifKey;

    const cleanStreet = currentStep.streetName && currentStep.streetName !== 'Unnamed Road'
      ? currentStep.streetName.replace(/^(Head|Turn left onto|Turn right onto|Belok kiri ke|Belok kanan ke|Belok kiri|Belok kanan|Belok sedikit ke kiri|Belok sedikit ke kanan|Putar balik|Masuk ke|Ambil jalur ke|Tiba di|Continue onto|Take the ramp onto|Arrive at destination|Head towards destination|ke arah|menuju ke|menuju|ke|Ke)\s+/i, '').trim()
      : 'Continue along route';

    const symbol = BackgroundKeepAliveService.MANEUVER_SYMBOLS[currentStep.maneuver] || '↑ Proceed';

    navigator.mediaSession.metadata = new MediaMetadata({
      title: `[ ${distStr} ] ${cleanStreet}`,
      artist: `${symbol} • Kilas Arahin Active`,
      album: 'Kilas Arahin BLE Connected'
    });
  }

  private initMediaSession(): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    this.lastNotifKey = null;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: 'Kilas Arahin Navigation',
      artist: 'Kilas Active & Streaming',
      album: 'Transmitting in background'
    });

    // Provide media action handlers to keep media controls responsive
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        if (this.audioElement) this.audioElement.play().catch(() => {});
      });
      navigator.mediaSession.setActionHandler('pause', () => {});
    } catch {
      // Some browsers don't support all media actions
    }
  }
}

export const backgroundKeepAliveService = new BackgroundKeepAliveService();
