import { writable } from 'svelte/store';

export class WakeLockService {
  private wakeLock: WakeLockSentinel | null = null;
  private shouldBeActive = false;
  public isActive = writable<boolean>(false);

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'visible' && this.shouldBeActive && !this.wakeLock) {
          await this.acquire();
        }
      });
    }
  }

  /**
   * Requests a Screen Wake Lock to prevent the screen from sleeping
   * and stop Chrome from throttling/discarding tab memory.
   */
  async request(): Promise<boolean> {
    this.shouldBeActive = true;
    return await this.acquire();
  }

  private async acquire(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) {
      return false;
    }

    try {
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.isActive.set(true);

      this.wakeLock.addEventListener('release', () => {
        this.wakeLock = null;
        if (!this.shouldBeActive) {
          this.isActive.set(false);
        }
      });

      return true;
    } catch (err) {
      console.warn('[WakeLock] Screen Wake Lock request failed:', err);
      this.isActive.set(false);
      return false;
    }
  }

  /**
   * Releases the active Screen Wake Lock.
   */
  async release(): Promise<void> {
    this.shouldBeActive = false;
    if (this.wakeLock) {
      try {
        await this.wakeLock.release();
      } catch {
        // Ignore release error
      }
      this.wakeLock = null;
    }
    this.isActive.set(false);
  }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  }
}

export const wakeLockService = new WakeLockService();
