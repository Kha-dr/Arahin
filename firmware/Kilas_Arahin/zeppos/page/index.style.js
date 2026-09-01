// @ts-nocheck
/**
 * Kilas Arahin Zepp OS — Responsive Dynamic Layout Styles
 */

export function getDeviceInfo() {
  let width = 390;
  let height = 390;
  let isRound = true;

  try {
    if (typeof hmSetting !== 'undefined' && hmSetting.getDeviceInfo) {
      const info = hmSetting.getDeviceInfo();
      width = info.width || 390;
      height = info.height || 390;
      isRound = info.screenShape === 0 || width === height;
    }
  } catch (_) {}

  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const radius = Math.floor(Math.min(width, height) / 2);

  return {
    width,
    height,
    isRound,
    cx,
    cy,
    radius,
    // Turn-by-Turn Card Box
    tbtCard: {
      x: 16,
      y: height - 100,
      w: width - 32,
      h: 84,
      radius: 16
    },
    // Top Look-Ahead Scrubber Pill
    scrubberPill: {
      x: cx - 60,
      y: 20,
      w: 120,
      h: 28,
      radius: 14
    }
  };
}
