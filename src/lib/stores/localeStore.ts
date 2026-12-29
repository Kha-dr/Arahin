import { writable, derived } from 'svelte/store';

export type SupportedLocale = 'id' | 'en';

export interface TranslationDictionary {
  app: {
    title: string;
    subtitle: string;
    searchPlaceholder: string;
    paste: string;
    route: string;
    loadingRoute: string;
    clear: string;
  };
  nav: {
    sideBySide: string;
    hudFocus: string;
    fullMap: string;
    liveNavDisplay: string;
    settings: string;
    theme: string;
  };
  ble: {
    kilas: string;
    connect: string;
    connected: string;
    pairing: string;
    reconnecting: string;
    unsupported: string;
    disconnected: string;
    scanConnect: string;
    disconnect: string;
    searching: string;
    liveMetrics: string;
    packetsSent: string;
    dataTransferred: string;
    dispatchMode: string;
    compression: string;
    quickGuide: string;
    guideTurnOn: string;
    guideScan: string;
    guideAndroid: string;
    guideIos: string;
    modalTitle: string;
    ota: {
      title: string;
      currentVersion: string;
      latestVersion: string;
      upToDate: string;
      updateAvailable: string;
      checkUpdate: string;
      startUpdate: string;
      flashLocalBin: string;
      cancel: string;
      checking: string;
      flashing: string;
      verifying: string;
      rebooting: string;
      done: string;
      unsupported: string;
    };
  };
  trip: {
    navigationMapAria: string;
    savedBtn: string;
    savedRoutes: string;
    noSavedRoutes: string;
    deleteRoute: string;
    swapEndpoints: string;
    fitRoute: string;
    fitShort: string;
    recenter: string;
    close: string;
    modeMoto: string;
    modeCar: string;
    modeBike: string;
    routeStopsCount: string;
    myLocation: string;
    stopN: string;
    destination: string;
    moveUp: string;
    moveDown: string;
    favoriteBtn: string;
    favoriteRoute: string;
    exportGpx: string;
    start: string;
    stop: string;
    stopJourney: string;
    rerouting: string;
    toStart: string;
    rejoinTrail: string;
    offRoute: string;
    kilasBleAria: string;
    connecting: string;
    showHudPreview: string;
    collapseHudPreview: string;
    modeDash: string;
    modeRoute: string;
    modeCompass: string;
    startGps: string;
    startGpsTracking: string;
    gpsLocking: string;
    gpsLabel: string;
    simLabel: string;
    hourUnit: string;
    minUnit: string;
    scrollToLab: string;
    tripOdometer: string;
    resetTrip: string;
    autoResetTripOnStart: string;
    autoResetTripHint: string;
    maxSpeedShort: string;
  };
  hud: {
    vectorPreview: string;
    opticsPreview: string;
    crossroads: string;
    demoCrossroads: string;
    intersectionsOn: string;
    shapeCircle: string;
    shapeCube: string;
    pxMeter: string;
    arrow: string;
    crossStreets: string;
  };
  map: {
    titleOverview: string;
    simLive: string;
    waitingGps: string;
    acquiringGps: string;
    acquireBtn: string;
    origin: string;
    destination: string;
    distance: string;
    estTime: string;
    totalNodes: string;
    fullRouteModal: string;
    clearRoute: string;
    setCompassTarget: string;
    routeHere: string;
    newRouteHere: string;
    addNextStop: string;
    addViaStop: string;
    removeStop: string;
    stopLabel: string;
    setAsStart: string;
    customStart: string;
    clearStart: string;
    originLabel: string;
    destinationLabel: string;
    startingPoint: string;
    endPoint: string;
    offRoadWaypoint: string;
    targetFallback: string;
    tacticalTrailMap: string;
    autoFollowing: string;
    followVehicle: string;
    fitFullRouteOrCenter: string;
    zoomIn: string;
    zoomOut: string;
    gpsLoadingDesc: string;
  };
  telemetry: {
    heading: string;
    speed: string;
    remaining: string;
    gpsActive: string;
    acquiringGps: string;
    noRoute: string;
  };
  settings: {
    title: string;
    opticsTab: string;
    navTab: string;
    bleTab: string;
    appTheme: string;
    darkTheme: string;
    lightTheme: string;
    language: string;
    langId: string;
    langEn: string;
    colorPalette: string;
    colorPaletteHelper: string;
    boundaryGeo: string;
    boundaryHelper: string;
    circularHud: string;
    cubeHud: string;
    canvasRes: string;
    diameter: string;
    width: string;
    height: string;
    scaleFactor: string;
    scaleHelper: string;
    roadWidth: string;
    roadWidthHelper: string;
    arrowSize: string;
    arrowHelper: string;
    spatialTilt: string;
    spatialTiltHelper: string;
    tiltAngle: string;
    tiltAngleHelper: string;
    ghostRoadStyle: string;
    ghostRoadStyleHelper: string;
    ghostStyleSolid: string;
    ghostStyleOutline: string;
    ghostStyleDashed: string;
    routingEngine: string;
    routingHelper: string;
    travelMode: string;
    travelModeHelper: string;
    modeMotorcycle: string;
    modeCar: string;
    modeBicycle: string;
    tbtToggle: string;
    tbtToggleHelper: string;
    tbtHeight: string;
    tbtHeightHelper: string;
    tbtFont: string;
    tbtFontHelper: string;
    tbtOpacity: string;
    tbtOpacityHelper: string;
    intersectionsToggle: string;
    intersectionsHelper: string;
    kilasConn: string;
    kilasConnConnected: string;
    kilasPairing: string;
    kilasReconnecting: string;
    kilasUnsupported: string;
    kilasDisconnected: string;
    kilasBrightness: string;
    kilasBrightnessHelper: string;
    bleArch: string;
    bleArchHelper: string;
    ble3x: string;
    ble1x: string;
    bleRefreshRate: string;
    bleRefreshRateHelper: string;
    displayOrientation: string;
    displayOrientationHelper: string;
    ultraComp: string;
    ultraCompHelper: string;
    deadband: string;
    deadbandHelper: string;
    hardwareLockedTitle: string;
    hardwareLockedDesc: string;
    systemInfoTitle: string;
    pwaAppVersion: string;
    connectedFwVersion: string;
    targetFwVersion: string;
    protocolVersion: string;
    compatStatus: string;
    compatFully: string;
    compatUpdateNeeded: string;
    notConnected: string;
    done: string;
    closeSettings: string;
    sectionsAria: string;
    tabHud: string;
    tabDeviceOta: string;
    tabMapsRoutes: string;
    universalHud: string;
    scaleIndicatorDetails: string;
    boardSettings: string;
    syncedFrom: string;
    lockedToHardware: string;
    protocolSummary: string;
    sourceLocalShort: string;
    googleApiKeyLabel: string;
    googleApiKeyHelper: string;
    showApiKey: string;
    hideApiKey: string;
    save: string;
    clear: string;
    saved: string;
    cleared: string;
    savedRoutesAndLogs: string;
    savedTab: string;
    rideLogsTab: string;
    syncToHud: string;
    syncHud: string;
    rideLogsDesc: string;
    syncFromHud: string;
    syncing: string;
    activeLiveTrail: string;
    gpsCoordsCaptured: string;
    noRideLogs: string;
    pointsUnit: string;
    viewLog: string;
    exportLogGpx: string;
    deleteLog: string;
    working: string;
    logSyncNeedBle: string;
    logSyncQuerying: string;
    logSyncNone: string;
    logSyncFound: string;
    logSyncDone: string;
    logSyncFail: string;
    logStart: string;
    logEnd: string;
  };
  sim: {
    title: string;
    demoRoutes: string;
    startSim: string;
    pauseSim: string;
    resumeSim: string;
    speed: string;
    bleInspector: string;
    rawBinary: string;
    copy: string;
    copied: string;
  };
  tbt: {
    turnLeft: string;
    turnRight: string;
    slightLeft: string;
    slightRight: string;
    sharpLeft: string;
    sharpRight: string;
    uTurn: string;
    straight: string;
    roundabout: string;
    destination: string;
    proceed: string;
  };
  offline: {
    title: string;
    offlineBadge: string;
    onlineBadge: string;
    noCachedRoutes: string;
    cachedRoutesDesc: string;
    loadRoute: string;
    delete: string;
    favorite: string;
    unfavorite: string;
    cachedAt: string;
    savedRoutesCount: string;
    clearAll: string;
  };
  flasher: {
    title: string;
    subtitle: string;
    compatMatrixTitle: string;
    pwaVersionLabel: string;
    firmwareReleaseLabel: string;
    protocolVersionLabel: string;
    supportedBoardsLabel: string;
    supportedBoardsDesc: string;
    releaseChangelog: string;
    settingsLinkTitle: string;
    settingsLinkDesc: string;
    openFlasherBtn: string;
    selectDisplay: string;
    displayPreset: string;
    baudRate: string;
    connectFlash: string;
    eraseFlash: string;
    flashing: string;
    flashSuccess: string;
    flashError: string;
    instructionsTitle: string;
    step1: string;
    step2: string;
    step3: string;
    customBin: string;
    backToNav: string;
    pageTitle: string;
    webSerialReady: string;
    webSerialUnsupported: string;
    selectBoardDesc: string;
    loadingCatalog: string;
    catalogErrorTitle: string;
    retry: string;
    touchYes: string;
    touchNo: string;
    firmwareSource: string;
    sourceLocal: string;
    sourceGithub: string;
    localPathLabel: string;
    mergedOffset: string;
    selectBoardPrompt: string;
    repoLabel: string;
    loading: string;
    refresh: string;
    assetMatched: string;
    assetNotFound: string;
    eraseFlashDesc: string;
    serialConsoleTitle: string;
    clearTerminal: string;
    errSerialUnsupported: string;
    errNoBoardSelected: string;
    errAssetMissing: string;
    errFlashInterrupted: string;
  };
  pwa: {
    bannerTitle: string;
    bannerDesc: string;
    installBtn: string;
    laterBtn: string;
    iosTitle: string;
    iosStep1: string;
    iosStep2: string;
  };
  offlineMaps: {
    title: string;
    topBarTooltip: string;
    routingEngineTitle: string;
    modeAuto: string;
    modeOpenSource: string;
    modeOffline: string;
    modeGoogle: string;
    roadGraphsTitle: string;
    roadGraphsDesc: string;
    pickerHint: string;
    areaSizeLabel: string;
    estSizeLabel: string;
    largeAreaWarn: string;
    includeMapTilesLabel: string;
    tilesUnit: string;
    regionNameLabel: string;
    downloadSelectedArea: string;
    importGraph: string;
    noGraphs: string;
    nodes: string;
    edges: string;
    vectorMapsTitle: string;
    vectorMapsDesc: string;
    importPmtiles: string;
    downloadUrlToggle: string;
    urlPlaceholder: string;
    packNamePlaceholder: string;
    downloadBtn: string;
    noPmtiles: string;
    activeBadge: string;
    useOnlineTiles: string;
    opfsPersisted: string;
    opfsStandard: string;
    opfsUnsupported: string;
    offlineVectorBadge: string;
    deletePack: string;
    modeAutoDesc: string;
    offlineMapsSection: string;
  };
}

export const translations: Record<SupportedLocale, TranslationDictionary> = {
  id: {
    app: {
      title: 'Arahin',
      subtitle: 'Mesin Navigasi HUD Motor Real-Time',
      searchPlaceholder: 'Tempel link Google Maps, koordinat (lat, lng), atau nama tempat...',
      paste: 'TEMPEL',
      route: 'RUTE',
      loadingRoute: 'MEMUAT...',
      clear: 'HAPUS'
    },
    nav: {
      sideBySide: 'BERDAMPINGAN',
      hudFocus: 'HUD',
      fullMap: 'PETA LENGKAP',
      liveNavDisplay: 'TAMPILAN NAVIGASI LANGSUNG',
      settings: 'Pengaturan',
      theme: 'Tema'
    },
    ble: {
      kilas: 'KILAS',
      connect: 'Sambungkan',
      connected: 'Tersambung',
      pairing: 'Menyandingkan...',
      reconnecting: 'Menyambung Ulang...',
      unsupported: 'Web Bluetooth Tidak Didukung',
      disconnected: 'Terputus',
      scanConnect: 'Pindai & Sambungkan Kilas',
      disconnect: 'Putuskan',
      searching: 'Mencari...',
      liveMetrics: 'Metrik Transmisi Langsung',
      packetsSent: 'Paket Terkirim',
      dataTransferred: 'Data Ditransfer',
      dispatchMode: 'Mode Pengiriman',
      compression: 'Kompresi',
      quickGuide: 'Panduan Singkat Bluetooth',
      guideTurnOn: 'Nyalakan display Kilas Arahin Anda (iklan sebagai Kilas Arahin).',
      guideScan: 'Klik Pindai & Sambungkan Kilas dan pilih perangkat dari popup browser.',
      guideAndroid: 'Android & PC: Didukung langsung di Google Chrome & Edge melalui HTTPS.',
      guideIos: 'iPhone / iOS: Web Bluetooth membutuhkan browser gratis Bluefy.',
      modalTitle: 'Display Kilas Arahin',
      ota: {
        title: 'Firmware OTA',
        currentVersion: 'Versi Saat Ini',
        latestVersion: 'Versi Terbaru',
        upToDate: 'Sudah Terbaru',
        updateAvailable: 'Pembaruan Tersedia',
        checkUpdate: 'Cek Pembaruan',
        startUpdate: 'Perbarui Firmware',
        flashLocalBin: 'Local .bin',
        cancel: 'Batal',
        checking: 'Memeriksa pembaruan...',
        flashing: 'Mengirim firmware...',
        verifying: 'Memverifikasi SHA-256...',
        rebooting: 'Memulai ulang perangkat...',
        done: 'Pembaruan selesai!',
        unsupported: 'Tidak didukung pada firmware saat ini'
      }
    },
    trip: {
      navigationMapAria: 'Peta navigasi',
      savedBtn: 'Tersimpan',
      savedRoutes: 'Rute Tersimpan',
      noSavedRoutes: 'Belum ada rute tersimpan',
      deleteRoute: 'Hapus rute',
      swapEndpoints: 'Tukar Titik Awal & Tujuan',
      fitRoute: 'Sesuaikan rute',
      fitShort: 'Sesuaikan',
      recenter: 'Pusatkan ke lokasi saya',
      close: 'Tutup',
      modeMoto: 'Motor',
      modeCar: 'Mobil',
      modeBike: 'Sepeda',
      routeStopsCount: 'Rute ({count} titik)',
      myLocation: 'Lokasi Saya',
      stopN: 'Titik',
      destination: 'Tujuan',
      moveUp: 'Naikkan',
      moveDown: 'Turunkan',
      favoriteBtn: 'Favorit',
      favoriteRoute: 'Simpan rute favorit',
      exportGpx: 'Ekspor GPX',
      start: 'Mulai',
      stop: 'Berhenti',
      stopJourney: 'Hentikan perjalanan',
      rerouting: 'MENGHITUNG ULANG...',
      toStart: 'KE TITIK AWAL',
      rejoinTrail: 'KEMBALI KE JALUR',
      offRoute: 'KELUAR RUTE',
      kilasBleAria: 'Bluetooth Kilas Arahin',
      connecting: 'Menyambungkan...',
      showHudPreview: 'Tampilkan Pratinjau HUD',
      collapseHudPreview: 'Ciutkan pratinjau HUD',
      modeDash: 'Dasbor',
      modeRoute: 'Rute',
      modeCompass: 'Kompas',
      startGps: 'Mulai GPS',
      startGpsTracking: 'Mulai pelacakan GPS',
      gpsLocking: 'Mengunci...',
      gpsLabel: 'GPS',
      simLabel: 'SIM',
      hourUnit: 'j',
      minUnit: 'mnt',
      scrollToLab: 'Gulir ke Lab Uji',
      tripOdometer: 'Odometer Perjalanan',
      resetTrip: 'Reset Trip',
      autoResetTripOnStart: 'Reset trip otomatis saat Mulai',
      autoResetTripHint: 'Nolkan TRIP, WAKTU & kecepatan maks setiap kali memulai perjalanan.',
      maxSpeedShort: 'Maks'
    },
    hud: {
      vectorPreview: 'Pratinjau Vektor HUD',
      opticsPreview: 'Pratinjau Optik HUD',
      crossroads: 'PERSIMPANGAN',
      demoCrossroads: '2 PERSIMPANGAN DEMO',
      intersectionsOn: 'PERSIMPANGAN AKTIF',
      shapeCircle: 'BULAT',
      shapeCube: 'KOTAK',
      pxMeter: 'px/m',
      arrow: 'panah',
      crossStreets: 'jalan simpang'
    },
    map: {
      titleOverview: 'Ringkasan Rute Lengkap',
      simLive: 'SIM AKTIF',
      waitingGps: 'MENUNGGU GPS',
      acquiringGps: 'Mencari Sinyal GPS',
      acquireBtn: 'Dapatkan Lokasi GPS',
      origin: 'ASAL',
      destination: 'TUJUAN',
      distance: 'JARAK TOTAL',
      estTime: 'EST. WAKTU TEMPUH',
      totalNodes: 'TOTAL TITIK',
      fullRouteModal: 'PETA RUTE LENGKAP',
      clearRoute: 'Hapus Rute',
      setCompassTarget: 'Target Kompas',
      routeHere: 'Rute ke Sini',
      newRouteHere: 'Rute Baru ke Sini',
      addNextStop: '+ Lanjutkan ke Sini',
      addViaStop: '+ Sisipkan Singgah',
      removeStop: 'Hapus Titik',
      stopLabel: 'Singgah',
      setAsStart: 'Jadikan Titik Awal',
      customStart: 'Titik Awal Kustom',
      clearStart: 'Hapus Titik Awal',
      originLabel: 'Asal',
      destinationLabel: 'Tujuan',
      startingPoint: 'Titik Awal',
      endPoint: 'Titik Akhir',
      offRoadWaypoint: 'Titik Off-Road',
      targetFallback: 'Target',
      tacticalTrailMap: 'Peta Jalur Taktis & Kompas',
      autoFollowing: 'Mengikuti kendaraan otomatis',
      followVehicle: 'Ikuti kendaraan',
      fitFullRouteOrCenter: 'Sesuaikan Rute Penuh / Pusatkan Lokasi',
      zoomIn: 'Perbesar',
      zoomOut: 'Perkecil',
      gpsLoadingDesc: 'Peta ikhtisar langsung akan dimuat otomatis setelah lokasi GPS perangkat ditemukan.'
    },
    telemetry: {
      heading: 'ARAH',
      speed: 'KECEPATAN',
      remaining: 'SISA JARAK',
      gpsActive: 'GPS AKTIF',
      acquiringGps: 'MENCARI GPS...',
      noRoute: 'TIDAK ADA RUTE'
    },
    settings: {
      title: 'Pengaturan Tampilan & Optik',
      opticsTab: 'Optik & Kanvas',
      navTab: 'Panduan & TBT',
      bleTab: 'BLE & Perangkat Keras',
      appTheme: 'Tema Aplikasi',
      darkTheme: 'Tema Gelap',
      lightTheme: 'Tema Terang',
      language: 'Bahasa (Language)',
      langId: 'Bahasa Indonesia 🇮🇩',
      langEn: 'English 🇬🇧',
      colorPalette: 'Palet Warna HUD',
      colorPaletteHelper: 'Pilih tema optik HUD dengan kontras tinggi (tersinkronisasi langsung ke Kilas Arahin via Bluetooth).',
      boundaryGeo: 'Geometri Batas HUD',
      boundaryHelper: 'Pilih bentuk pembatas tampilan vektor.',
      circularHud: 'HUD Bulat',
      cubeHud: 'Kotak / Persegi',
      canvasRes: 'Resolusi Kanvas (px)',
      diameter: 'Diameter',
      width: 'Lebar',
      height: 'Tinggi',
      scaleFactor: 'Faktor Skala (Zoom)',
      scaleHelper: 'Piksel layar per meter nyata. Skala zoom dan jalan menyesuaikan secara proporsional.',
      roadWidth: 'Lebar Jalan Fisik (m)',
      roadWidthHelper: 'Lebar jalur jalan fisik yang dirender pada kanvas HUD.',
      arrowSize: 'Ukuran Indikator Pengendara',
      arrowHelper: 'Ukuran ikon chevron segitiga pengendara di titik pusat HUD.',
      spatialTilt: 'Perspektif Spasial 3D (Miring ke Depan)',
      spatialTiltHelper: 'Memiringkan proyeksi rute ke depan dengan efek horizon perspektif 2.5D untuk persepsi kedalaman jalan pengendara.',
      tiltAngle: 'Sudut Kemiringan Perspektif (°)',
      tiltAngleHelper: 'Derajat kemiringan sudut pandang maju ke depan (0° = 2D Datar, 45° = Standar HUD 3D, 60° = Kedalaman Tajam).',
      ghostRoadStyle: 'Gaya Visual Persimpangan (Ghost Roads)',
      ghostRoadStyleHelper: 'Pilih tampilan cabang jalan samping persimpangan: Solid Halus, Garis Luar (Outline), atau Putus-putus (Dashes).',
      ghostStyleSolid: 'Solid (Bawaan)',
      ghostStyleOutline: 'Garis Luar',
      ghostStyleDashed: 'Putus-putus',
      routingEngine: 'Penyedia Mesin Rute',
      routingHelper: 'Pilih mesin rute navigasi.',
      travelMode: 'Moda Kendaraan Rute',
      travelModeHelper: 'Pilih jenis kendaraan untuk kalkulasi jalur optimal (motor memilih gang & menghindari tol mobil).',
      modeMotorcycle: 'Sepeda Motor 🏍️',
      modeCar: 'Mobil 🚗',
      modeBicycle: 'Sepeda 🚲',
      tbtToggle: 'Panduan Belokan & Jalur (TBT)',
      tbtToggleHelper: 'Menampilkan kartu instruksi belokan dan navigasi lajur di bagian bawah HUD.',
      tbtHeight: 'Tinggi Wadah TBT (%)',
      tbtHeightHelper: 'Proporsi vertikal layar bawah HUD untuk kartu manuver belokan.',
      tbtFont: 'Ukuran Font Nama Jalan',
      tbtFontHelper: 'Ukuran teks label nama jalan 2-baris di dalam wadah bawah HUD.',
      tbtOpacity: 'Opasitas Latar Belakang TBT',
      tbtOpacityHelper: 'Kegelapan latar belakang penutup tanda kompas bawah.',
      intersectionsToggle: 'Persimpangan Jalan Nyata (Crossroads)',
      intersectionsHelper: 'Merender cabang jalan samping dan persimpangan nyata dari data OpenStreetMap.',
      kilasConn: 'Koneksi Kilas Arahin',
      kilasConnConnected: 'Tersambung ke',
      kilasPairing: 'Menyandingkan dengan Kilas Arahin...',
      kilasReconnecting: 'Menyambung ulang ke Kilas...',
      kilasUnsupported: 'Web Bluetooth tidak didukung pada browser ini',
      kilasDisconnected: 'Tidak ada perangkat Kilas Arahin tersambung',
      kilasBrightness: 'Kecerahan Lampu Latar Kilas',
      kilasBrightnessHelper: 'Mengatur PWM kecerahan layar Kilas Arahin secara real-time via Bluetooth.',
      bleArch: 'Arsitektur Transmisi BLE',
      bleArchHelper: 'Pilih model pengiriman BLE: 3 karakteristik GATT terpisah (universal tanpa fragmentasi) vs 1 frame gabungan.',
      ble3x: '3x GATT (Uji Bench / Fallback)',
      ble1x: '1x Unified Frame (Disarankan)',
      bleRefreshRate: 'Refresh Rate BLE',
      bleRefreshRateHelper: 'Frekuensi pengiriman bingkai navigasi ke Kilas Arahin (20 Hz standar, 30 Hz lebih mulus, 10–15 Hz hemat baterai).',
      displayOrientation: 'Orientasi Layar Kilas',
      displayOrientationHelper: 'Putar orientasi tampilan fisik pada layar ESP32 sesuai posisi pemasangan di kokpit.',
      ultraComp: 'Pembaruan Delta & Vektor Jalur Sederhana',
      ultraCompHelper: 'Mengirim pembaruan delta pra-kalkulasi, ikon belokan (opcode 1B), integer jarak (uint8/uint16), serta titik jalur yang disederhanakan (nibble 4-bit) untuk memangkas transmisi data hingga 90%.',
      deadband: 'Throttling Deadband Spasial',
      deadbandHelper: 'Mencegah transmisi radio berulang saat kendaraan berhenti di lampu merah untuk menghemat baterai.',
      hardwareLockedTitle: 'Terkunci ke Layar Fisik Kilas',
      hardwareLockedDesc: 'Bentuk dan resolusi kanvas dikunci otomatis sesuai spesifikasi hardware display yang tersambung.',
      systemInfoTitle: 'Informasi Versi & Kompatibilitas',
      pwaAppVersion: 'Versi Web App',
      connectedFwVersion: 'Versi Firmware Alat',
      targetFwVersion: 'Target Firmware',
      protocolVersion: 'Protokol BLE',
      compatStatus: 'Status Kompatibilitas',
      compatFully: 'Kompatibel Penuh',
      compatUpdateNeeded: 'Pembaruan Disarankan',
      notConnected: 'Belum Tersambung',
      done: 'Selesai',
      closeSettings: 'Tutup pengaturan',
      sectionsAria: 'Bagian pengaturan',
      tabHud: 'HUD',
      tabDeviceOta: 'Perangkat & OTA',
      tabMapsRoutes: 'Peta & Rute',
      universalHud: 'HUD Universal',
      scaleIndicatorDetails: 'Detail Skala & Indikator',
      boardSettings: 'Pengaturan Board',
      syncedFrom: 'Tersinkron dari',
      lockedToHardware: 'Terkunci ke Hardware',
      protocolSummary: 'Terpadu · Delta 4-bit',
      sourceLocalShort: 'Lokal',
      googleApiKeyLabel: 'Kunci API Google Routes',
      googleApiKeyHelper: 'Opsional — kosongkan untuk memakai OSRM/BRouter gratis',
      showApiKey: 'Tampilkan kunci API',
      hideApiKey: 'Sembunyikan kunci API',
      save: 'Simpan',
      clear: 'Hapus',
      saved: 'Tersimpan',
      cleared: 'Dihapus',
      savedRoutesAndLogs: 'Rute Tersimpan & Log Perjalanan',
      savedTab: 'Tersimpan',
      rideLogsTab: 'Log Perjalanan',
      syncToHud: 'Sinkron ke HUD',
      syncHud: 'Sinkron HUD',
      rideLogsDesc: 'Log perjalanan flash ESP32 & jejak GPS aktif',
      syncFromHud: 'Sinkron dari HUD',
      syncing: 'Menyinkronkan...',
      activeLiveTrail: 'Jejak Sesi GPS Aktif',
      gpsCoordsCaptured: 'koordinat GPS terekam',
      noRideLogs: 'Belum ada log perjalanan terekam.',
      pointsUnit: 'ttk',
      viewLog: 'Lihat',
      exportLogGpx: 'Ekspor Log GPX',
      deleteLog: 'Hapus Log',
      working: 'Memproses...',
      logSyncNeedBle: 'Sambungkan Kilas Arahin via Bluetooth terlebih dahulu.',
      logSyncQuerying: 'Memeriksa log perjalanan di ESP32...',
      logSyncNone: 'Tidak ada log perjalanan baru di flash ESP32.',
      logSyncFound: 'Ditemukan {count} log perjalanan. Menyinkronkan...',
      logSyncDone: 'Berhasil menyinkronkan {count} log perjalanan!',
      logSyncFail: 'Gagal menyinkronkan log dari ESP32.',
      logStart: 'Awal Log',
      logEnd: 'Akhir Log'
    },
    sim: {
      title: 'Lab Uji: Preset & Simulasi',
      demoRoutes: 'Rute Demo Siap Pakai',
      startSim: 'MULAI SIM',
      pauseSim: 'JEDA SIM',
      resumeSim: 'LANJUT SIM',
      speed: 'Kecepatan',
      bleInspector: 'Inspektor Paket BLE',
      rawBinary: 'Biner Mentah',
      copy: 'SALIN',
      copied: 'TERSALIN'
    },
    tbt: {
      turnLeft: '↰ Belok Kiri',
      turnRight: '↱ Belok Kanan',
      slightLeft: '↖ Agak ke Kiri',
      slightRight: '↗ Agak ke Kanan',
      sharpLeft: '⮢ Belok Tajam ke Kiri',
      sharpRight: '⮣ Belok Tajam ke Kanan',
      uTurn: '⮌ Putar Balik',
      straight: '↑ Lurus Terus',
      roundabout: '⭮ Bundaran',
      destination: '📍 Sampai di Tujuan',
      proceed: '↑ Terus Maju'
    },
    offline: {
      title: 'Rute Tersimpan & Offline',
      offlineBadge: 'OFFLINE',
      onlineBadge: 'ONLINE',
      noCachedRoutes: 'Belum ada rute offline tersimpan',
      cachedRoutesDesc: 'Rute yang pernah dimuat tersimpan secara otomatis untuk navigasi tanpa koneksi internet/sinyal seluler.',
      loadRoute: 'Gunakan Rute',
      delete: 'Hapus',
      favorite: 'Favorit',
      unfavorite: 'Hapus Favorit',
      cachedAt: 'Tersimpan',
      savedRoutesCount: 'Rute Tersimpan',
      clearAll: 'Hapus Semua'
    },
    flasher: {
      title: 'Flasher Firmware Kilas Arahin',
      subtitle: 'Flash atau perbarui firmware board ESP32 langsung dari browser via USB (Web Serial).',
      compatMatrixTitle: 'Matriks Versi & Kompatibilitas',
      pwaVersionLabel: 'Versi Web App (PWA)',
      firmwareReleaseLabel: 'Rilis Firmware Kilas',
      protocolVersionLabel: 'Versi Protokol GATT',
      supportedBoardsLabel: 'Board MCU Didukung',
      supportedBoardsDesc: 'ESP32 (WROOM/WROVER), ESP32-S3, ESP32-C3',
      releaseChangelog: 'Fitur & Catatan Rilis',
      settingsLinkTitle: 'Flasher & Pembaruan Firmware',
      settingsLinkDesc: 'Flash board ESP32 Anda dalam 1-klik langsung via kabel USB browser.',
      openFlasherBtn: 'Buka Web Flasher',
      selectDisplay: 'Firmware Hardware',
      displayPreset: 'Preset Display',
      baudRate: 'Kecepatan Baud',
      connectFlash: 'Sambungkan & Flash Board',
      eraseFlash: 'Hapus Flash Sebelum Menulis',
      flashing: 'Mem-flash Firmware...',
      flashSuccess: 'Firmware Berhasil Di-flash!',
      flashError: 'Gagal Mem-flash Firmware',
      instructionsTitle: 'Panduan Flashing Cepat',
      step1: '1. Hubungkan board ESP32 ke laptop/PC menggunakan kabel data USB.',
      step2: '2. Klik tombol "Sambungkan & Flash Board" dan pilih port COM board Anda.',
      step3: '3. Tunggu proses transfer firmware selesai (~15 detik) hingga layar Kilas menyala.',
      customBin: 'Unggah File .bin Kustom',
      backToNav: 'Kembali ke Navigasi',
      pageTitle: 'Flasher Firmware Kilas Arahin (Web Serial)',
      webSerialReady: 'Web Serial Siap',
      webSerialUnsupported: 'Web Serial Tidak Didukung',
      selectBoardDesc: 'Pilih board hardware Anda dari katalog untuk mem-flash biner gabungan pabrik pada offset 0x0.',
      loadingCatalog: 'Memuat katalog board dari /firmware/boards.json...',
      catalogErrorTitle: 'Gagal memuat katalog board',
      retry: 'Coba Lagi',
      touchYes: 'Layar Sentuh',
      touchNo: 'Tanpa Sentuh',
      firmwareSource: 'Sumber Firmware',
      sourceLocal: 'Lokal Dev',
      sourceGithub: 'GitHub Releases',
      localPathLabel: 'Jalur',
      mergedOffset: 'gabungan 0x0',
      selectBoardPrompt: 'Pilih board di atas untuk melihat jalur biner lokalnya.',
      repoLabel: 'Repo',
      loading: 'Memuat...',
      refresh: 'Segarkan',
      assetMatched: 'Aset cocok',
      assetNotFound: 'Aset {bin} tidak ditemukan pada rilis {tag}.',
      eraseFlashDesc: 'Instalasi bersih — menghapus NVS & data flash sebelumnya sebelum menulis',
      serialConsoleTitle: 'Log Konsol Serial',
      clearTerminal: 'Bersihkan Terminal',
      errSerialUnsupported: 'Web Serial API tidak didukung pada browser ini. Gunakan Google Chrome atau Microsoft Edge di PC/Mac.',
      errNoBoardSelected: 'Belum ada board yang dipilih dari katalog.',
      errAssetMissing: 'Aset rilis "{bin}" tidak ditemukan di rilis GitHub {tag}.',
      errFlashInterrupted: 'Proses flash terhenti atau port terputus.'
    },
    pwa: {
      bannerTitle: 'Pasang Aplikasi Kilas Arahin',
      bannerDesc: 'Pasang aplikasi di layar utama untuk navigasi layar penuh yang lebih cepat dan lancar di jalan.',
      installBtn: 'Pasang Sekarang',
      laterBtn: 'Nanti',
      iosTitle: 'Pasang di iPhone / iPad',
      iosStep1: '1. Ketuk tombol Bagikan (Share) di menu bawah Safari.',
      iosStep2: '2. Gulir ke bawah lalu pilih "Tambah ke Layar Utama" (Add to Home Screen).'
    },
    offlineMaps: {
      title: 'Peta & Routing Offline',
      topBarTooltip: 'Manajer Peta & Routing Offline',
      routingEngineTitle: 'Mesin Routing',
      modeAuto: 'Otomatis',
      modeOpenSource: 'OSM Open-Source (∞ Titik)',
      modeOffline: 'Offline Saja',
      modeGoogle: 'Google',
      roadGraphsTitle: 'Grafik Jalan Offline (OPFS)',
      roadGraphsDesc: 'Routing & rerouting 100% di HP tanpa internet.',
      pickerHint: 'Geser atau ketuk peta untuk memilih area',
      areaSizeLabel: 'Ukuran Area',
      estSizeLabel: 'Perkiraan',
      largeAreaWarn: 'Area besar (Overpass lebih lambat di kota padat)',
      includeMapTilesLabel: 'Sertakan Visual Peta Offline (z11–z15)',
      tilesUnit: 'tile',
      regionNameLabel: 'Nama wilayah (opsional)',
      downloadSelectedArea: 'Unduh Area Terpilih',
      importGraph: 'Impor .geojson / .json',
      noGraphs: 'Belum ada grafik jalan tersimpan. Unduh area sekitar atau impor file GeoJSON.',
      nodes: 'simpul',
      edges: 'ruas',
      vectorMapsTitle: 'Peta Vektor Offline (.pmtiles)',
      vectorMapsDesc: 'Render peta vektor lokal langsung dari OPFS.',
      importPmtiles: 'Impor .pmtiles',
      downloadUrlToggle: 'Unduh dari URL',
      urlPlaceholder: 'https://contoh.com/wilayah.pmtiles',
      packNamePlaceholder: 'Nama paket peta (opsional)',
      downloadBtn: 'Unduh',
      noPmtiles: 'Belum ada paket .pmtiles tersimpan.',
      activeBadge: 'Aktif',
      useOnlineTiles: 'Gunakan Peta Online',
      opfsPersisted: 'OPFS Persisten',
      opfsStandard: 'OPFS Aktif',
      opfsUnsupported: 'OPFS Tidak Didukung',
      offlineVectorBadge: 'VEKTOR OFFLINE',
      deletePack: 'Hapus paket',
      modeAutoDesc: 'Otomatis (online + cadangan offline)',
      offlineMapsSection: 'Peta Offline'
    }
  },
  en: {
    app: {
      title: 'Arahin',
      subtitle: 'Real-Time Motorcycle HUD Navigation Engine',
      searchPlaceholder: 'Paste Google Maps link, coordinates (lat, lng), or place name...',
      paste: 'PASTE',
      route: 'ROUTE',
      loadingRoute: 'LOADING...',
      clear: 'CLEAR'
    },
    nav: {
      sideBySide: 'SIDE-BY-SIDE',
      hudFocus: 'HUD',
      fullMap: 'FULL MAP',
      liveNavDisplay: 'LIVE NAVIGATION DISPLAY',
      settings: 'Settings',
      theme: 'Theme'
    },
    ble: {
      kilas: 'KILAS',
      connect: 'Connect',
      connected: 'Connected',
      pairing: 'Pairing...',
      reconnecting: 'Reconnecting...',
      unsupported: 'Web Bluetooth Unsupported',
      disconnected: 'Disconnected',
      scanConnect: 'Scan & Connect Kilas',
      disconnect: 'Disconnect',
      searching: 'Searching...',
      liveMetrics: 'Live Transmission Metrics',
      packetsSent: 'Packets Sent',
      dataTransferred: 'Data Transferred',
      dispatchMode: 'Dispatch Mode',
      compression: 'Compression',
      quickGuide: 'Bluetooth Quick Guide',
      guideTurnOn: 'Turn on your Kilas Arahin display (advertising as Kilas Arahin).',
      guideScan: 'Click Scan & Connect Kilas and select your device from the browser popup.',
      guideAndroid: 'Android & PC: Supported natively in Google Chrome & Edge over HTTPS.',
      guideIos: 'iPhone / iOS: Web Bluetooth requires the free Bluefy browser.',
      modalTitle: 'Kilas Arahin Display',
      ota: {
        title: 'Firmware OTA',
        currentVersion: 'Current Version',
        latestVersion: 'Latest Version',
        upToDate: 'Up to date',
        updateAvailable: 'Update Available',
        checkUpdate: 'Check Update',
        startUpdate: 'Update Firmware',
        flashLocalBin: 'Local .bin',
        cancel: 'Cancel',
        checking: 'Checking for updates...',
        flashing: 'Flashing firmware...',
        verifying: 'Verifying SHA-256...',
        rebooting: 'Rebooting device...',
        done: 'Update complete!',
        unsupported: 'Not supported on current firmware'
      }
    },
    trip: {
      navigationMapAria: 'Navigation map',
      savedBtn: 'Saved',
      savedRoutes: 'Saved Routes',
      noSavedRoutes: 'No saved routes yet',
      deleteRoute: 'Delete route',
      swapEndpoints: 'Swap Start & Destination',
      fitRoute: 'Fit route',
      fitShort: 'Fit',
      recenter: 'Recenter',
      close: 'Close',
      modeMoto: 'Moto',
      modeCar: 'Car',
      modeBike: 'Bike',
      routeStopsCount: 'Route ({count} stops)',
      myLocation: 'My Location',
      stopN: 'Stop',
      destination: 'Destination',
      moveUp: 'Move up',
      moveDown: 'Move down',
      favoriteBtn: 'Favorite',
      favoriteRoute: 'Save favorite route',
      exportGpx: 'Export GPX',
      start: 'Start',
      stop: 'Stop',
      stopJourney: 'Stop journey',
      rerouting: 'REROUTING...',
      toStart: 'TO START',
      rejoinTrail: 'REJOIN TRAIL',
      offRoute: 'OFF ROUTE',
      kilasBleAria: 'Kilas Arahin Bluetooth',
      connecting: 'Connecting...',
      showHudPreview: 'Show HUD Preview',
      collapseHudPreview: 'Collapse HUD preview',
      modeDash: 'Dash',
      modeRoute: 'Route',
      modeCompass: 'Compass',
      startGps: 'Start GPS',
      startGpsTracking: 'Start GPS tracking',
      gpsLocking: 'Locking...',
      gpsLabel: 'GPS',
      simLabel: 'SIM',
      hourUnit: 'h',
      minUnit: 'min',
      scrollToLab: 'Scroll to Lab Uji',
      tripOdometer: 'Trip Odometer',
      resetTrip: 'Reset Trip',
      autoResetTripOnStart: 'Auto-reset trip on Start',
      autoResetTripHint: 'Zero TRIP, TIME & Max speed each time you start a journey.',
      maxSpeedShort: 'Max'
    },
    hud: {
      vectorPreview: 'HUD Vector Preview',
      opticsPreview: 'HUD Optics Live Preview',
      crossroads: 'CROSSROADS',
      demoCrossroads: '2 DEMO CROSSROADS',
      intersectionsOn: 'INTERSECTIONS ON',
      shapeCircle: 'CIRCLE',
      shapeCube: 'CUBE',
      pxMeter: 'px/m',
      arrow: 'arrow',
      crossStreets: 'cross streets'
    },
    map: {
      titleOverview: 'Full Route Live Overview',
      simLive: 'SIM LIVE',
      waitingGps: 'WAITING GPS',
      acquiringGps: 'Acquiring Device GPS Signal',
      acquireBtn: 'Acquire GPS Location',
      origin: 'ORIGIN',
      destination: 'DESTINATION',
      distance: 'TOTAL DISTANCE',
      estTime: 'EST. TRAVEL TIME',
      totalNodes: 'TOTAL NODES',
      fullRouteModal: 'FULL ROUTE MAP',
      clearRoute: 'Clear Route',
      setCompassTarget: 'Set Compass Target',
      routeHere: 'Route Here',
      newRouteHere: 'New Route Here',
      addNextStop: '+ Extend Destination',
      addViaStop: '+ Add Stop (Via)',
      removeStop: 'Remove Stop',
      stopLabel: 'Stop',
      setAsStart: 'Set as Start',
      customStart: 'Custom Start',
      clearStart: 'Clear Start',
      originLabel: 'Origin',
      destinationLabel: 'Destination',
      startingPoint: 'Starting Point',
      endPoint: 'End Point',
      offRoadWaypoint: 'Off-Road Waypoint',
      targetFallback: 'Target',
      tacticalTrailMap: 'Tactical Trail & Compass Map',
      autoFollowing: 'Auto-following vehicle',
      followVehicle: 'Follow vehicle',
      fitFullRouteOrCenter: 'Fit Full Route / Center Location',
      zoomIn: 'Zoom In',
      zoomOut: 'Zoom Out',
      gpsLoadingDesc: 'Live overview map will load automatically as soon as your device GPS location is acquired.'
    },
    telemetry: {
      heading: 'HEADING',
      speed: 'SPEED',
      remaining: 'REMAINING',
      gpsActive: 'GPS ACTIVE',
      acquiringGps: 'ACQUIRING GPS...',
      noRoute: 'NO ROUTE'
    },
    settings: {
      title: 'Display & Optics Settings',
      opticsTab: 'Optics & Canvas',
      navTab: 'Guidance & TBT',
      bleTab: 'BLE & Hardware',
      appTheme: 'App Theme',
      darkTheme: 'Dark Theme',
      lightTheme: 'Light Theme',
      language: 'Language',
      langId: 'Bahasa Indonesia 🇮🇩',
      langEn: 'English 🇬🇧',
      colorPalette: 'HUD Color Palette',
      colorPaletteHelper: 'Select high-visibility HUD optical theme (synced live to Kilas Arahin over Bluetooth).',
      boundaryGeo: 'HUD Boundary Geometry',
      boundaryHelper: 'Select vector clipping boundary shape.',
      circularHud: 'Circular HUD',
      cubeHud: 'Cube / Rectangular',
      canvasRes: 'Canvas Resolution (px)',
      diameter: 'Diameter',
      width: 'Width',
      height: 'Height',
      scaleFactor: 'Scale Factor (Zoom)',
      scaleHelper: 'Screen pixels per real meter. Viewport zoom and road geometry scale proportionally.',
      roadWidth: 'Physical Road Width (m)',
      roadWidthHelper: 'Real-world physical road lane width rendered on the HUD canvas.',
      arrowSize: 'Rider Chevron Size',
      arrowHelper: 'Center indicator size for vehicle orientation.',
      spatialTilt: '3D Spatial Perspective (Forward Tilt)',
      spatialTiltHelper: 'Tilts route projection forward with 2.5D horizon vanishing perspective for realistic driver depth perception.',
      tiltAngle: 'Perspective Pitch Angle (°)',
      tiltAngleHelper: 'Forward viewpoint pitch angle (0° = Flat 2D, 45° = Standard 3D HUD, 60° = Steep Depth Horizon).',
      ghostRoadStyle: 'Intersection Crossroads Visual Style',
      ghostRoadStyleHelper: 'Select the visual style for intersecting side street branches: Smooth Solid, Outline Border, or Dashes.',
      ghostStyleSolid: 'Solid (Default)',
      ghostStyleOutline: 'Outline',
      ghostStyleDashed: 'Dashes',
      routingEngine: 'Routing Engine Provider',
      routingHelper: 'Select navigation routing engine.',
      travelMode: 'Vehicle Travel Mode',
      travelModeHelper: 'Select vehicle mode for optimal navigation (motorcycles take alleys & bypass car tolls).',
      modeMotorcycle: 'Motorcycle 🏍️',
      modeCar: 'Car 🚗',
      modeBicycle: 'Bicycle 🚲',
      tbtToggle: 'Turn-by-Turn & Lane Guidance',
      tbtToggleHelper: 'Displays turn instruction card and lane arrows docked at the bottom of the HUD.',
      tbtHeight: 'TBT Container Height (%)',
      tbtHeightHelper: 'Vertical proportion of the HUD bottom display reserved for the turn maneuver card.',
      tbtFont: 'Road Name Font Size',
      tbtFontHelper: 'Text size for the 2-line street name label inside the HUD bottom container.',
      tbtOpacity: 'TBT Backdrop Opacity',
      tbtOpacityHelper: 'Backdrop darkness covering the lower compass ticks and range rings.',
      intersectionsToggle: 'Real Road Intersections (Crossroads)',
      intersectionsHelper: 'Renders actual intersecting cross streets and side roads from OpenStreetMap topology.',
      kilasConn: 'Kilas Arahin Connection',
      kilasConnConnected: 'Connected to',
      kilasPairing: 'Pairing with Kilas Arahin...',
      kilasReconnecting: 'Reconnecting to Kilas...',
      kilasUnsupported: 'Web Bluetooth not supported on this browser',
      kilasDisconnected: 'No Kilas Arahin hardware connected',
      kilasBrightness: 'Kilas Arahin Backlight Brightness',
      kilasBrightnessHelper: 'Adjusts Kilas Arahin display backlight PWM in real-time over Bluetooth.',
      bleArch: 'BLE Transmission Architecture',
      bleArchHelper: 'Select Bluetooth Low Energy dispatch model: 3 separate GATT characteristics vs 1 unified combined frame.',
      ble3x: '3x GATT (Test Bench / Fallback)',
      ble1x: '1x Unified Frame (Recommended)',
      bleRefreshRate: 'BLE Refresh Rate',
      bleRefreshRateHelper: 'Frame transmission rate to Kilas Arahin (20 Hz default, 30 Hz smoother, 10–15 Hz battery saver).',
      displayOrientation: 'Screen Orientation',
      displayOrientationHelper: 'Rotate the physical display orientation on the ESP32 HUD to match your cockpit mount.',
      ultraComp: 'Pre-calculated Delta & Simplified Vertices',
      ultraCompHelper: 'Sends pre-calculated delta updates, turn icons (1-byte opcode), distance integers (uint8/uint16), and simplified 4-bit path vertices to reduce data transmission by up to 90%.',
      deadband: 'Spatial Deadband Throttling',
      deadbandHelper: 'Suppresses redundant continuous radio transmissions when vehicle is stationary at red lights to maximize battery life.',
      hardwareLockedTitle: 'Locked to Kilas Display Hardware',
      hardwareLockedDesc: 'Canvas shape and dimensions are automatically locked to the physical connected screen specifications.',
      systemInfoTitle: 'System & Version Compatibility',
      pwaAppVersion: 'PWA Web App Version',
      connectedFwVersion: 'Connected Hardware Firmware',
      targetFwVersion: 'Target Firmware',
      protocolVersion: 'BLE Protocol',
      compatStatus: 'Compatibility Status',
      compatFully: 'Fully Compatible',
      compatUpdateNeeded: 'Update Recommended',
      notConnected: 'Not Connected',
      done: 'Done',
      closeSettings: 'Close settings',
      sectionsAria: 'Settings sections',
      tabHud: 'HUD',
      tabDeviceOta: 'Device & OTA',
      tabMapsRoutes: 'Maps & Routes',
      universalHud: 'Universal HUD',
      scaleIndicatorDetails: 'Scale & Indicator Details',
      boardSettings: 'Board Settings',
      syncedFrom: 'Synced from',
      lockedToHardware: 'Locked to Hardware',
      protocolSummary: 'Unified · 4-bit Delta',
      sourceLocalShort: 'Local',
      googleApiKeyLabel: 'Google Routes API Key',
      googleApiKeyHelper: 'Optional — leave blank to use free OSRM/BRouter',
      showApiKey: 'Show API key',
      hideApiKey: 'Hide API key',
      save: 'Save',
      clear: 'Clear',
      saved: 'Saved',
      cleared: 'Cleared',
      savedRoutesAndLogs: 'Saved Routes & Ride Logs',
      savedTab: 'Saved',
      rideLogsTab: 'Ride Logs',
      syncToHud: 'Sync to HUD',
      syncHud: 'Sync HUD',
      rideLogsDesc: 'ESP32 flash ride logs & active live GPS trail',
      syncFromHud: 'Sync from HUD',
      syncing: 'Syncing...',
      activeLiveTrail: 'Active Live Session Trail',
      gpsCoordsCaptured: 'GPS coordinates captured',
      noRideLogs: 'No recorded ride logs yet.',
      pointsUnit: 'pts',
      viewLog: 'View',
      exportLogGpx: 'Export Log GPX',
      deleteLog: 'Delete Log',
      working: 'Working...',
      logSyncNeedBle: 'Connect Kilas Arahin via Bluetooth first.',
      logSyncQuerying: 'Querying ESP32 ride logs...',
      logSyncNone: 'No new ride logs found on ESP32 flash.',
      logSyncFound: 'Found {count} ride log(s). Syncing...',
      logSyncDone: 'Synced {count} ride log(s) successfully!',
      logSyncFail: 'Failed to sync logs from ESP32.',
      logStart: 'Log Start',
      logEnd: 'Log End'
    },
    sim: {
      title: 'Test Lab: Presets & Simulation',
      demoRoutes: 'Demo Preset Routes',
      startSim: 'START SIM',
      pauseSim: 'PAUSE SIM',
      resumeSim: 'RESUME SIM',
      speed: 'Speed',
      bleInspector: 'BLE Packet Inspector',
      rawBinary: 'Raw Binary',
      copy: 'COPY',
      copied: 'COPIED'
    },
    tbt: {
      turnLeft: '↰ Turn Left',
      turnRight: '↱ Turn Right',
      slightLeft: '↖ Slight Left',
      slightRight: '↗ Slight Right',
      sharpLeft: '⮢ Sharp Left',
      sharpRight: '⮣ Sharp Right',
      uTurn: '⮌ U-Turn',
      straight: '↑ Continue Straight',
      roundabout: '⭮ Roundabout',
      destination: '📍 Arrive at Destination',
      proceed: '↑ Proceed'
    },
    offline: {
      title: 'Saved & Offline Routes',
      offlineBadge: 'OFFLINE',
      onlineBadge: 'ONLINE',
      noCachedRoutes: 'No offline routes cached yet',
      cachedRoutesDesc: 'Previously calculated routes are cached automatically for signal-free navigation.',
      loadRoute: 'Use Route',
      delete: 'Delete',
      favorite: 'Favorite',
      unfavorite: 'Unfavorite',
      cachedAt: 'Saved',
      savedRoutesCount: 'Saved Routes',
      clearAll: 'Clear All'
    },
    flasher: {
      title: 'Kilas Arahin Firmware Flasher',
      subtitle: 'Flash or update your ESP32 board firmware directly in the browser over USB (Web Serial).',
      compatMatrixTitle: 'Version & Compatibility Matrix',
      pwaVersionLabel: 'Web App Version (PWA)',
      firmwareReleaseLabel: 'Kilas Firmware Release',
      protocolVersionLabel: 'GATT Protocol Version',
      supportedBoardsLabel: 'Supported MCU Boards',
      supportedBoardsDesc: 'ESP32 (WROOM/WROVER), ESP32-S3, ESP32-C3',
      releaseChangelog: 'Features & Release Notes',
      settingsLinkTitle: 'Firmware Flasher & Updates',
      settingsLinkDesc: 'Flash your ESP32 board in 1-click directly via browser USB cable.',
      openFlasherBtn: 'Open Web Flasher',
      selectDisplay: 'Hardware Firmware',
      displayPreset: 'Display Preset',
      baudRate: 'Baud Rate',
      connectFlash: 'Connect & Flash Board',
      eraseFlash: 'Erase Flash Before Writing',
      flashing: 'Flashing Firmware...',
      flashSuccess: 'Firmware Flashed Successfully!',
      flashError: 'Failed to Flash Firmware',
      instructionsTitle: 'Quick Flashing Guide',
      step1: '1. Connect your ESP32 board to your PC/laptop using a USB data cable.',
      step2: '2. Click "Connect & Flash Board" and select your board\'s COM port.',
      step3: '3. Wait for the flashing progress to finish (~15 seconds) until Kilas display turns on.',
      customBin: 'Upload Custom .bin File',
      backToNav: 'Back to Navigation',
      pageTitle: 'Kilas Arahin Firmware Flasher (Web Serial)',
      webSerialReady: 'Web Serial Ready',
      webSerialUnsupported: 'Web Serial Unsupported',
      selectBoardDesc: 'Select your hardware board from the catalog to flash the merged factory binary at offset 0x0.',
      loadingCatalog: 'Loading board catalog from /firmware/boards.json...',
      catalogErrorTitle: 'Board catalog failed to load',
      retry: 'Retry',
      touchYes: 'Touch',
      touchNo: 'No Touch',
      firmwareSource: 'Firmware Source',
      sourceLocal: 'Local Dev',
      sourceGithub: 'GitHub Releases',
      localPathLabel: 'Path',
      mergedOffset: 'merged 0x0',
      selectBoardPrompt: 'Select a board above to resolve its local binary path.',
      repoLabel: 'Repo',
      loading: 'Loading...',
      refresh: 'Refresh',
      assetMatched: 'Asset matched',
      assetNotFound: 'Asset {bin} not found in release {tag}.',
      eraseFlashDesc: 'Clean install — wipes NVS & previous flash data before writing',
      serialConsoleTitle: 'Serial Console Log',
      clearTerminal: 'Clear Terminal',
      errSerialUnsupported: 'Web Serial API is not supported in this browser. Please use Google Chrome or Microsoft Edge on PC/Mac.',
      errNoBoardSelected: 'No board selected from catalog.',
      errAssetMissing: 'Release asset "{bin}" not found in GitHub release {tag}.',
      errFlashInterrupted: 'Flashing interrupted or port closed.'
    },
    pwa: {
      bannerTitle: 'Install Kilas Arahin App',
      bannerDesc: 'Install on your home screen for faster, fullscreen, distraction-free motorcycle navigation.',
      installBtn: 'Install Now',
      laterBtn: 'Later',
      iosTitle: 'Install on iPhone / iPad',
      iosStep1: '1. Tap the Share button in the bottom Safari menu.',
      iosStep2: '2. Scroll down and tap "Add to Home Screen".'
    },
    offlineMaps: {
      title: 'Offline Maps & Routing',
      topBarTooltip: 'Offline Maps & Routing Manager',
      routingEngineTitle: 'Routing Engine',
      modeAuto: 'Auto',
      modeOpenSource: 'Open-Source OSM (∞ Waypoints)',
      modeOffline: 'Offline Only',
      modeGoogle: 'Google',
      roadGraphsTitle: 'Offline Road Graphs (OPFS)',
      roadGraphsDesc: '100% in-phone offline routing & automatic rerouting.',
      pickerHint: 'Pan or tap map to position area',
      areaSizeLabel: 'Box Size',
      estSizeLabel: 'Est. size',
      largeAreaWarn: 'Large area (Overpass may be slower in dense cities)',
      includeMapTilesLabel: 'Include Offline Map Visuals (z11–z15)',
      tilesUnit: 'tiles',
      regionNameLabel: 'Region name (optional)',
      downloadSelectedArea: 'Download Selected Area',
      importGraph: 'Import .geojson / .json',
      noGraphs: 'No road graphs saved yet. Download your current area or import a GeoJSON file.',
      nodes: 'nodes',
      edges: 'edges',
      vectorMapsTitle: 'Offline Vector Maps (.pmtiles)',
      vectorMapsDesc: 'Render vector map tiles locally straight from OPFS.',
      importPmtiles: 'Import .pmtiles',
      downloadUrlToggle: 'Download URL',
      urlPlaceholder: 'https://example.com/region.pmtiles',
      packNamePlaceholder: 'Pack name (optional)',
      downloadBtn: 'Download',
      noPmtiles: 'No .pmtiles packs saved yet.',
      activeBadge: 'Active',
      useOnlineTiles: 'Use Online Tiles',
      opfsPersisted: 'OPFS Persisted',
      opfsStandard: 'OPFS Ready',
      opfsUnsupported: 'OPFS Unsupported',
      offlineVectorBadge: 'OFFLINE VECTOR',
      deletePack: 'Delete pack',
      modeAutoDesc: 'Auto (online + offline fallback)',
      offlineMapsSection: 'Offline Maps'
    }
  }
};

function getInitialLocale(): SupportedLocale {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('arahin_locale');
    if (saved === 'id' || saved === 'en') {
      return saved as SupportedLocale;
    }
    if (navigator.language && navigator.language.toLowerCase().startsWith('id')) {
      return 'id';
    }
  }
  return 'id'; // Default to Indonesian
}

export const locale = writable<SupportedLocale>(getInitialLocale());

locale.subscribe((loc) => {
  if (typeof window !== 'undefined') {
    localStorage.setItem('arahin_locale', loc);
    document.documentElement.lang = loc;
  }
});

export const t = derived(locale, ($loc) => {
  return translations[$loc] || translations.id;
});

export function setLocale(newLocale: SupportedLocale) {
  locale.set(newLocale);
}
