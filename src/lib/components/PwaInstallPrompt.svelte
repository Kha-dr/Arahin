<script lang="ts">
  import { onMount } from 'svelte';
  import { fade, fly } from 'svelte/transition';
  import { t } from '../stores/localeStore';

  let deferredPrompt: any = null;
  let isVisible = false;
  let isIos = false;
  let showIosInstructions = false;

  const STORAGE_KEY = 'arahin_pwa_dismissed';
  const COOLDOWN_DAYS = 7;

  onMount(() => {
    if (typeof window === 'undefined') return;

    // Check if already running in standalone PWA mode
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;

    if (isStandalone) return;

    // Check dismissal cooldown
    const dismissedAt = localStorage.getItem(STORAGE_KEY);
    if (dismissedAt) {
      const daysSince = (Date.now() - parseInt(dismissedAt, 10)) / (1000 * 60 * 60 * 24);
      if (daysSince < COOLDOWN_DAYS) return;
    }

    // Android / Chromium beforeinstallprompt handler
    window.addEventListener('beforeinstallprompt', (e: Event) => {
      e.preventDefault();
      deferredPrompt = e;
      isVisible = true;
    });

    // iOS Safari detection
    const userAgent = window.navigator.userAgent.toLowerCase();
    const isAppleDevice = /iphone|ipad|ipod/.test(userAgent);
    const isSafari = /safari/.test(userAgent) && !/chrome|crios|fxios/.test(userAgent);

    if (isAppleDevice && isSafari && !isStandalone) {
      isIos = true;
      // Show prompt on iOS after 3 seconds
      setTimeout(() => {
        if (!deferredPrompt && !isVisible) {
          isVisible = true;
        }
      }, 3000);
    }
  });

  async function handleInstall() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        isVisible = false;
      }
      deferredPrompt = null;
    } else if (isIos) {
      showIosInstructions = true;
    }
  }

  function handleDismiss() {
    isVisible = false;
    showIosInstructions = false;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, Date.now().toString());
    }
  }
</script>

{#if isVisible}
  <!-- svelte-ignore a11y-click-events-have-key-events -->
  <!-- svelte-ignore a11y-no-static-element-interactions -->
  <div class="pwa-prompt-container" transition:fly={{ y: 60, duration: 300 }}>
    <div class="m3-pwa-card">
      <div class="pwa-card-content">
        <div class="app-icon-badge">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor">
            <polygon points="12,4.8 18.8,18.4 12,14.8 5.2,18.4" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
            <polygon points="12,8.8 15.6,16 12,14 8.4,16" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" />
          </svg>
        </div>

        <div class="pwa-texts">
          <span class="pwa-title">{$t.pwa.bannerTitle}</span>
          <span class="pwa-desc">{$t.pwa.bannerDesc}</span>
        </div>
      </div>

      {#if showIosInstructions}
        <div class="ios-instructions-box" transition:fade={{ duration: 150 }}>
          <span class="ios-inst-title">{$t.pwa.iosTitle}</span>
          <div class="ios-step">
            <span class="material-symbols-outlined step-icon">ios_share</span>
            <span>{$t.pwa.iosStep1}</span>
          </div>
          <div class="ios-step">
            <span class="material-symbols-outlined step-icon">add_box</span>
            <span>{$t.pwa.iosStep2}</span>
          </div>
        </div>
      {/if}

      <div class="pwa-actions">
        <button class="m3-button m3-button-text" on:click={handleDismiss}>
          {$t.pwa.laterBtn}
        </button>
        <button class="m3-button m3-button-filled" on:click={handleInstall}>
          <span class="material-symbols-outlined" style="font-size: 16px;">download</span>
          <span>{$t.pwa.installBtn}</span>
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .pwa-prompt-container {
    position: fixed;
    bottom: 20px;
    left: 16px;
    right: 16px;
    max-width: 480px;
    margin: 0 auto;
    z-index: 1000;
    pointer-events: none;
  }

  .m3-pwa-card {
    pointer-events: auto;
    background: var(--md-sys-color-surface-container-highest);
    border: 1px solid var(--md-sys-color-primary);
    border-radius: var(--md-shape-corner-extra-large);
    padding: 16px;
    box-shadow: var(--md-elevation-3);
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .pwa-card-content {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .app-icon-badge {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .pwa-texts {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .pwa-title {
    font-size: 0.95rem;
    font-weight: 700;
    color: var(--md-sys-color-on-surface);
  }

  .pwa-desc {
    font-size: 0.8rem;
    color: var(--md-sys-color-on-surface-variant);
    line-height: 1.35;
  }

  .ios-instructions-box {
    background: var(--md-sys-color-surface-container);
    border: 1px solid var(--md-sys-color-outline-variant);
    border-radius: var(--md-shape-corner-medium);
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .ios-inst-title {
    font-size: 0.82rem;
    font-weight: 700;
    color: var(--md-sys-color-primary);
  }

  .ios-step {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.78rem;
    color: var(--md-sys-color-on-surface);
  }

  .step-icon {
    font-size: 16px;
    color: var(--md-sys-color-primary);
  }

  .pwa-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .m3-button {
    border-radius: var(--md-shape-corner-full);
    border: none;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: inherit;
    font-weight: 700;
    transition: opacity 0.15s ease;
  }

  .m3-button-filled {
    background: var(--md-sys-color-primary);
    color: var(--md-sys-color-on-primary);
    padding: 8px 18px;
    font-size: 0.82rem;
    gap: 6px;
  }

  .m3-button-text {
    background: transparent;
    color: var(--md-sys-color-on-surface-variant);
    padding: 8px 14px;
    font-size: 0.82rem;
  }
</style>
