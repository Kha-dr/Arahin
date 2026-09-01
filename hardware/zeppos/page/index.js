// @ts-nocheck
/**
 * Kilas Arahin Zepp OS — Main HUD Canvas & Touchscreen Engine
 * 
 * Features:
 *   - 60 FPS Hardware-Accelerated Canvas Rendering
 *   - Full Touchscreen Gesture System (Swipe Up/Down, Single Tap, Double Tap, Long Press)
 *   - Physical Digital Crown / Rotary Bezel Scrubbing
 *   - Auto-Recenter 5-second Inactivity Timeout
 */

import { getDeviceInfo } from './index.style.js';
import { PacketParser } from '../shared/PacketParser.js';
import { KilasSignal, MANEUVER_ICONS } from '../shared/Signals.js';
import { AMOLED_PALETTES, HUD_CONFIG, HUD_STRINGS, ZEPP_APP_VERSION } from '../shared/Config.js';
import { generateQrMatrix } from '../shared/QrCode.js';

Page({
  data: {
    device: null,
    canvasWidget: null,
    renderTimer: null,
    lookAheadOffsetMeters: 0,
    lastInteractionTick: 0,
    isConnected: false,
    pulseRadius: 30,
    bootSplashUntil: 0,
    qrMatrix: null,
    // Touch tracking state
    touchStartTime: 0,
    lastTapTime: 0,
    touchStartX: 0,
    touchStartY: 0,
    longPressTimer: null
  },

  onInit() {
    this.data.device = getDeviceInfo();
    this.data.bootSplashUntil = Date.now() + HUD_CONFIG.BOOT_SPLASH_MS;
    try {
      this.data.qrMatrix = generateQrMatrix(HUD_CONFIG.PWA_WEBSITE_URL);
    } catch (e) {
      console.log('[Kilas HUD] QR Gen error:', e);
    }
    console.log('[Kilas HUD] Initialized for device:', this.data.device);
  },

  build() {
    const { width, height } = this.data.device;

    // 1. Create Base Fullscreen Canvas Widget for 60 FPS Vector Drawing
    this.data.canvasWidget = hmUI.createWidget(hmUI.widget.CANVAS, {
      x: 0,
      y: 0,
      w: width,
      h: height
    });

    // 2. Register Physical Digital Crown / Rotary Bezel Event Handler
    this.registerRotaryCrown();

    // 3. Register Full Touchscreen Event Handlers
    this.registerTouchscreenGestures();

    // 4. Start 60 FPS Animation & Render Loop (16ms)
    this.data.renderTimer = timer.createTimer(0, 16, () => {
      this.renderFrame();
    });
  },

  /**
   * Dispatches unified signal (matching ESP32 SDK dispatchSignal)
   */
  dispatchSignal(signal, param1 = 0, param2 = 0) {
    this.data.lastInteractionTick = Date.now();

    switch (signal) {
      case KilasSignal.TOGGLE_TBT:
        PacketParser.tbt.valid = !PacketParser.tbt.valid;
        break;

      case KilasSignal.RECENTER_GPS:
        this.data.lookAheadOffsetMeters = 0;
        break;

      case KilasSignal.LOOK_AHEAD_FORWARD: {
        const step = HUD_CONFIG.LOOK_AHEAD_STEP_METERS;
        this.data.lookAheadOffsetMeters = Math.min(HUD_CONFIG.MAX_LOOK_AHEAD_METERS, this.data.lookAheadOffsetMeters + step);
        break;
      }

      case KilasSignal.LOOK_AHEAD_BACK: {
        const step = HUD_CONFIG.LOOK_AHEAD_STEP_METERS;
        this.data.lookAheadOffsetMeters = Math.max(0, this.data.lookAheadOffsetMeters - step);
        break;
      }

      case KilasSignal.CYCLE_THEME: {
        const nextTheme = (PacketParser.control.themeOpcode % 5) + 1;
        PacketParser.control.themeOpcode = nextTheme;
        break;
      }
    }
  },

  /**
   * Registers Physical Digital Crown / Rotary Wheel
   */
  registerRotaryCrown() {
    try {
      if (typeof hmApp !== 'undefined' && hmApp.registerKeyEvent) {
        hmApp.registerKeyEvent((key, action) => {
          if (key === hmApp.key.UP || key === 1) {
            // Clockwise rotation -> Look Ahead Forward
            this.dispatchSignal(KilasSignal.LOOK_AHEAD_FORWARD);
            return true;
          } else if (key === hmApp.key.DOWN || key === 2) {
            // Counter-Clockwise rotation -> Look Ahead Back
            this.dispatchSignal(KilasSignal.LOOK_AHEAD_BACK);
            return true;
          }
          return false;
        });
      }
    } catch (e) {
      console.log('[Rotary] Crown registration warning:', e);
    }
  },

  /**
   * Registers Full Touchscreen Gestures
   *   - Swipe Up (↑)   -> Look Ahead Forward
   *   - Swipe Down (↓) -> Look Ahead Back
   *   - Single Tap     -> Toggle TBT Card
   *   - Double Tap     -> Instant Re-center
   *   - Long Press     -> Cycle Optical Theme
   */
  registerTouchscreenGestures() {
    if (!this.data.canvasWidget) return;

    this.data.canvasWidget.addEventListener(hmUI.event.CLICK_DOWN, (info) => {
      const now = Date.now();
      this.data.touchStartTime = now;
      this.data.touchStartX = info.x;
      this.data.touchStartY = info.y;

      // Long press detection
      this.data.longPressTimer = timer.createTimer(HUD_CONFIG.TOUCH_LONG_PRESS_MS, 0, () => {
        this.dispatchSignal(KilasSignal.CYCLE_THEME);
        this.data.longPressTimer = null;
      });
    });

    this.data.canvasWidget.addEventListener(hmUI.event.CLICK_UP, (info) => {
      const now = Date.now();
      const holdDuration = now - this.data.touchStartTime;

      if (this.data.longPressTimer) {
        timer.stopTimer(this.data.longPressTimer);
        this.data.longPressTimer = null;
      }

      if (holdDuration >= HUD_CONFIG.TOUCH_LONG_PRESS_MS) {
        return; // Long press already triggered
      }

      const dx = info.x - this.data.touchStartX;
      const dy = info.y - this.data.touchStartY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);

      // Swipe detection
      if (absDy > HUD_CONFIG.TOUCH_SWIPE_MIN_PX && absDy > absDx) {
        if (dy < 0) {
          // Swipe Up -> Look Ahead Forward
          this.dispatchSignal(KilasSignal.LOOK_AHEAD_FORWARD);
        } else {
          // Swipe Down -> Look Ahead Back
          this.dispatchSignal(KilasSignal.LOOK_AHEAD_BACK);
        }
        return;
      }

      // Tap detection
      if (absDx < HUD_CONFIG.TOUCH_TAP_MAX_DRIFT_PX && absDy < HUD_CONFIG.TOUCH_TAP_MAX_DRIFT_PX) {
        if (now - this.data.lastTapTime < HUD_CONFIG.TOUCH_DOUBLE_TAP_WINDOW_MS) {
          // Double Tap -> Re-center GPS
          this.dispatchSignal(KilasSignal.RECENTER_GPS);
          this.data.lastTapTime = 0;
        } else {
          // Single Tap -> Toggle TBT Card
          this.data.lastTapTime = now;
          timer.createTimer(HUD_CONFIG.TOUCH_DOUBLE_TAP_WINDOW_MS, 0, () => {
            if (this.data.lastTapTime > 0) {
              this.dispatchSignal(KilasSignal.TOGGLE_TBT);
              this.data.lastTapTime = 0;
            }
          });
        }
      }
    });
  },

  /**
   * Main Frame Renderer (runs at 60 FPS)
   */
  renderFrame() {
    const ctx = this.data.canvasWidget;
    if (!ctx) return;

    const { width, height, cx, cy, radius, isRound, tbtCard, scrubberPill } = this.data.device;
    const pal = AMOLED_PALETTES[PacketParser.control.themeOpcode] || AMOLED_PALETTES[0x01];

    // 0. Boot Splash Screen (shows icon on startup)
    if (Date.now() < this.data.bootSplashUntil) {
      this.renderBootSplash(ctx, pal, cx, cy, radius, isRound);
      return;
    }

    // Auto-Recenter after Inactivity Timeout
    if (this.data.lookAheadOffsetMeters > 0) {
      if (Date.now() - this.data.lastInteractionTick > HUD_CONFIG.INACTIVITY_RECENTER_TIMEOUT_MS) {
        this.data.lookAheadOffsetMeters = 0;
      }
    }

    // 1. Clear Screen to Deep Pure AMOLED Black
    ctx.clear({ x: 0, y: 0, w: width, h: height, color: pal.bg });

    // 2. Standby Mode if no data / disconnected (Shows PWA QR Code)
    if (!this.data.isConnected && PacketParser.roadSegments.length === 0) {
      this.renderStandbyScreen(ctx, pal, cx, cy, radius, isRound);
      return;
    }

    // 3. Draw Outer Bezel & Range Rings
    this.drawRangeRings(ctx, pal, cx, cy, radius, isRound);

    // 4. Draw Ghost Crossroads
    this.drawCrossroads(ctx, pal, cx, cy);

    // 5. Draw Active Road Polyline
    this.drawRoadPolyline(ctx, pal, cx, cy);

    // 6. Draw Vehicle Chevron (Center)
    this.drawVehicleChevron(ctx, pal, cx, cy);

    // 7. Draw Turn-by-Turn Card (if enabled)
    if (PacketParser.tbt.valid) {
      this.drawTbtCard(ctx, pal, tbtCard);
    }

    // 8. Draw Look-Ahead Scrubber Pill (if active)
    if (this.data.lookAheadOffsetMeters > 0) {
      this.drawScrubberPill(ctx, pal, scrubberPill, this.data.lookAheadOffsetMeters);
    }
  },

  renderBootSplash(ctx, pal, cx, cy, radius, isRound) {
    const { width, height } = this.data.device;
    ctx.clear({ x: 0, y: 0, w: width, h: height, color: 0x000000 });

    if (isRound) {
      ctx.drawCircle({ x: cx, y: cy, radius: radius - 4, color: 0x1E293B, style: 'stroke', lineWidth: 2 });
    }

    // 1. Kilas Brand Icon: Double Chevron Fighter Jet Mark
    // Upper Forward Chevron (Electric Cyan)
    ctx.drawTriangle({
      x1: cx,
      y1: cy - 45,
      x2: cx - 30,
      y2: cy - 10,
      x3: cx + 30,
      y3: cy - 10,
      color: 0x00F0FF,
      style: 'fill'
    });
    ctx.drawTriangle({
      x1: cx,
      y1: cy - 25,
      x2: cx - 22,
      y2: cy - 10,
      x3: cx + 22,
      y3: cy - 10,
      color: 0x000000,
      style: 'fill'
    });

    // Lower Trailing Chevron (Deep Blue)
    ctx.drawTriangle({
      x1: cx,
      y1: cy - 12,
      x2: cx - 24,
      y2: cy + 18,
      x3: cx + 24,
      y3: cy + 18,
      color: 0x0284C7,
      style: 'fill'
    });
    ctx.drawTriangle({
      x1: cx,
      y1: cy + 2,
      x2: cx - 18,
      y2: cy + 18,
      x3: cx + 18,
      y3: cy + 18,
      color: 0x000000,
      style: 'fill'
    });

    // 2. Brand Typography
    ctx.drawText({
      x: cx - 75,
      y: cy + 36,
      text: HUD_STRINGS.BRAND_NAME,
      color: 0xFFFFFF,
      size: 22,
      align: 'center'
    });

    ctx.drawText({
      x: cx - 60,
      y: cy + 64,
      text: `${HUD_STRINGS.BRAND_SUBTITLE} v${ZEPP_APP_VERSION}`,
      color: 0x00F0FF,
      size: 14,
      align: 'center'
    });
  },

  drawQrCode(ctx, cx, cy, qrPixelSize) {
    if (!this.data.qrMatrix) return;
    const { size, matrix } = this.data.qrMatrix;
    const scale = Math.floor(qrPixelSize / size) || 3;
    const totalW = size * scale;
    const startX = cx - Math.floor(totalW / 2);
    const startY = cy - Math.floor(totalW / 2);

    // White Card Backdrop
    ctx.drawRoundRect({
      x: startX - 6,
      y: startY - 6,
      w: totalW + 12,
      h: totalW + 12,
      radius: 8,
      color: 0xFFFFFF,
      style: 'fill'
    });

    // Draw QR Modules
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (matrix[y][x]) {
          ctx.drawRect({
            x: startX + (x * scale),
            y: startY + (y * scale),
            w: scale,
            h: scale,
            color: 0x000000,
            style: 'fill'
          });
        }
      }
    }
  },

  renderStandbyScreen(ctx, pal, cx, cy, radius, isRound) {
    const qrSize = Math.floor(this.data.device.width * 0.46); // ~46% screen width

    if (isRound) {
      ctx.drawCircle({ x: cx, y: cy, radius: radius - 4, color: pal.bezel, style: 'stroke', lineWidth: 2 });
    }

    // Top Header: Scan Instructions
    ctx.drawText({
      x: cx - 75,
      y: cy - Math.floor(qrSize / 2) - 40,
      text: HUD_STRINGS.SCAN_TO_CONNECT,
      color: pal.accent,
      size: 18,
      align: 'center'
    });

    // Center: Scannable PWA QR Code
    this.drawQrCode(ctx, cx, cy - 6, qrSize);

    // Bottom Status & URL
    this.data.pulseRadius = 6 + ((this.data.pulseRadius + 1) % 12);
    ctx.drawCircle({ x: cx, y: cy + Math.floor(qrSize / 2) + 24, radius: this.data.pulseRadius, color: pal.accent, style: 'stroke', lineWidth: 1 });

    ctx.drawText({
      x: cx - 60,
      y: cy + Math.floor(qrSize / 2) + 16,
      text: HUD_CONFIG.PWA_DISPLAY_DOMAIN,
      color: pal.text,
      size: 14,
      align: 'center'
    });
  },

  drawRangeRings(ctx, pal, cx, cy, radius, isRound) {
    if (isRound) {
      ctx.drawCircle({ x: cx, y: cy, radius: radius - 4, color: pal.bezel, style: 'stroke', lineWidth: 2 });
      ctx.drawCircle({ x: cx, y: cy, radius: Math.floor(radius * HUD_CONFIG.RANGE_RING_OUTER_SCALE), color: pal.bezel, style: 'stroke', lineWidth: 1 });
      ctx.drawCircle({ x: cx, y: cy, radius: Math.floor(radius * HUD_CONFIG.RANGE_RING_INNER_SCALE), color: pal.bezel, style: 'stroke', lineWidth: 1 });
    }
  },

  drawCrossroads(ctx, pal, cx, cy) {
    const scale = (this.data.device.width / 240.0);
    for (const branch of PacketParser.intersections) {
      ctx.drawLine({
        x1: Math.round(branch.x1 * scale),
        y1: Math.round(branch.y1 * scale),
        x2: Math.round(branch.x2 * scale),
        y2: Math.round(branch.y2 * scale),
        color: pal.ticks,
        lineWidth: 2
      });
    }
  },

  drawRoadPolyline(ctx, pal, cx, cy) {
    const scale = (this.data.device.width / 240.0);
    const width = PacketParser.control.roadWidth || HUD_CONFIG.DEFAULT_ROAD_WIDTH;

    for (const seg of PacketParser.roadSegments) {
      ctx.drawLine({
        x1: Math.round(seg.x1 * scale),
        y1: Math.round(seg.y1 * scale),
        x2: Math.round(seg.x2 * scale),
        y2: Math.round(seg.y2 * scale),
        color: pal.roadSolid,
        lineWidth: width
      });
    }
  },

  drawVehicleChevron(ctx, pal, cx, cy) {
    const h = HUD_CONFIG.CHEVRON_HEIGHT;
    const hw = HUD_CONFIG.CHEVRON_HALF_WIDTH;
    ctx.drawTriangle({
      x1: cx,
      y1: cy - h,
      x2: cx - hw,
      y2: cy + Math.round(h * 0.67),
      x3: cx + hw,
      y3: cy + Math.round(h * 0.67),
      color: pal.accent,
      style: 'fill'
    });
  },

  drawTbtCard(ctx, pal, card) {
    ctx.drawRoundRect({
      x: card.x,
      y: card.y,
      w: card.w,
      h: card.h,
      radius: card.radius,
      color: pal.cardBg,
      style: 'fill'
    });

    ctx.drawRoundRect({
      x: card.x,
      y: card.y,
      w: card.w,
      h: card.h,
      radius: card.radius,
      color: pal.cardBorder,
      style: 'stroke',
      lineWidth: 2
    });

    // Maneuver Icon
    const icon = MANEUVER_ICONS[PacketParser.tbt.maneuverType] || '↑';
    ctx.drawText({
      x: card.x + 14,
      y: card.y + 18,
      text: icon,
      color: pal.accent,
      size: 32
    });

    // Distance Text
    let distStr = `${PacketParser.tbt.distanceMeters}m`;
    if (PacketParser.tbt.distanceMeters <= HUD_CONFIG.NOW_DISTANCE_METERS) {
      distStr = HUD_STRINGS.NOW;
    } else if (PacketParser.tbt.distanceMeters >= HUD_CONFIG.KM_CONVERSION_THRESHOLD_METERS) {
      distStr = `${(PacketParser.tbt.distanceMeters / 1000).toFixed(1)}km`;
    }

    ctx.drawText({
      x: card.x + 55,
      y: card.y + 12,
      text: distStr,
      color: pal.text,
      size: 24
    });

    // Street Name
    if (PacketParser.tbt.streetName) {
      ctx.drawText({
        x: card.x + 55,
        y: card.y + 44,
        text: PacketParser.tbt.streetName.slice(0, 20),
        color: pal.ticks,
        size: 16
      });
    }
  },

  drawScrubberPill(ctx, pal, pill, offsetMeters) {
    ctx.drawRoundRect({
      x: pill.x,
      y: pill.y,
      w: pill.w,
      h: pill.h,
      radius: pill.radius,
      color: pal.cardBg,
      style: 'fill'
    });

    ctx.drawRoundRect({
      x: pill.x,
      y: pill.y,
      w: pill.w,
      h: pill.h,
      radius: pill.radius,
      color: pal.accent,
      style: 'stroke',
      lineWidth: 1
    });

    ctx.drawText({
      x: pill.x + 10,
      y: pill.y + 6,
      text: `+${offsetMeters}m ${HUD_STRINGS.AHEAD}`,
      color: pal.accent,
      size: 14,
      align: 'center'
    });
  },

  onDestroy() {
    if (this.data.renderTimer) {
      timer.stopTimer(this.data.renderTimer);
      this.data.renderTimer = null;
    }
  }
});
