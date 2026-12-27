'use strict';

/**
 * Tiny usage gauge for tray-menu items, as a raw BGRA bitmap
 * (nativeImage.createFromBitmap). 16×16 points at 2× scale: a horizontal bar
 * for the 5-hour limit and a thinner one under it for the 7-day limit.
 */

const W = 32;
const H = 32;

const COLORS = {
  ok: [74, 222, 128],
  warn: [251, 191, 36],
  hot: [248, 113, 113],
  track: [128, 128, 128],
  unknown: [150, 150, 150]
};

function level(pct) {
  if (pct === null) return 'unknown';
  if (pct >= 90) return 'hot';
  if (pct >= 75) return 'warn';
  return 'ok';
}

function usageGaugeBitmap(fiveHour, sevenDay) {
  const buf = Buffer.alloc(W * H * 4, 0); // fully transparent
  const put = (x, y, [r, g, b], a = 255) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    buf[i] = b;
    buf[i + 1] = g;
    buf[i + 2] = r;
    buf[i + 3] = a;
  };
  const bar = (y0, h, pct, color) => {
    const x0 = 2;
    const width = W - 4;
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + width; x += 1) put(x, y, COLORS.track, 90);
    }
    if (pct === null) return;
    const fill = Math.max(pct > 0 ? 2 : 0, Math.round((Math.min(100, Math.max(0, pct)) / 100) * width));
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + fill; x += 1) put(x, y, color, 255);
    }
  };
  const five = typeof fiveHour === 'number' ? fiveHour : null;
  const seven = typeof sevenDay === 'number' ? sevenDay : null;
  bar(9, 8, five, COLORS[level(five)]);
  bar(20, 4, seven, COLORS[level(seven)]);
  return { buffer: buf, width: W, height: H, scaleFactor: 2 };
}

module.exports = { usageGaugeBitmap };
