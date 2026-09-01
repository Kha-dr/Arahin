App({
  globalData: {
    isConnected: false,
    lookAheadOffset: 0
  },

  onCreate(options) {
    console.log('[Kilas ZeppOS] App Created');
    try {
      // Prevent watch screen from sleeping during motorcycle ride
      if (typeof hmApp !== 'undefined' && hmApp.setScreenKeep) {
        hmApp.setScreenKeep(true);
      }
    } catch (e) {
      console.log('[Kilas ZeppOS] App init error:', e);
    }
  },

  onDestroy(options) {
    console.log('[Kilas ZeppOS] App Destroyed');
    try {
      if (typeof hmApp !== 'undefined' && hmApp.setScreenKeep) {
        hmApp.setScreenKeep(false);
      }
    } catch (e) {
      console.log('[Kilas ZeppOS] App cleanup error:', e);
    }
  }
});
