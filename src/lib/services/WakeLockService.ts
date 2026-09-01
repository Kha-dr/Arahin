import { writable } from 'svelte/store';

export class WakeLockService {
  private sentinel: WakeLockSentinel | null = null;
  public isActive = writable<boolean>(false);

  async request(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return false;
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.onrelease = () => {
        this.sentinel = null;
        this.isActive.set(false);
      };
      this.isActive.set(true);
      return true;
    } catch {
      this.isActive.set(false);
      return false;
    }
  }

  async release(): Promise<void> {
    if (this.sentinel) {
      await this.sentinel.release().catch(() => {});
      this.sentinel = null;
    }
    this.isActive.set(false);
  }

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  }
}

export const wakeLockService = new WakeLockService();
