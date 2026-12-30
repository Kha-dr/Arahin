<script lang="ts">
  import './global.css';
  import { onMount, onDestroy } from 'svelte';
  import { browser, dev } from '$app/environment';
  import { appTheme } from '$lib/stores/themeStore';
  import { hudConfig } from '$lib/stores/spatialStore';

  const unsubTheme = appTheme.subscribe((theme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
  });

  const unsubHudConfig = hudConfig.subscribe((cfg) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-accent', cfg.colorTheme || 'white');
    }
  });

  onDestroy(() => {
    unsubTheme();
    unsubHudConfig();
  });

  onMount(() => {
    if (browser && 'serviceWorker' in navigator) {
      if (dev) {
        // In development: unregister any leftover service workers so live code is never cached
        navigator.serviceWorker.getRegistrations().then((registrations) => {
          for (const registration of registrations) {
            registration.unregister();
          }
        });
      } else {
        // In production: register service worker for offline PWA & HUD caching
        navigator.serviceWorker.register('/service-worker.js', {
          type: 'classic'
        }).catch((err) => {
          console.warn('[SW] Registration failed:', err);
        });
      }
    }
  });
</script>

<svelte:head>
  <title>Arahin — HUD Navigation Engine</title>
</svelte:head>

<slot />
