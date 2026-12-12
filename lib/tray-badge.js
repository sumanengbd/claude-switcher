'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnPowerShellSync } = require('./powershell');

function usageColor(pct) {
  if (pct == null || Number.isNaN(pct)) return '#6b7280';
  if (pct >= 90) return '#ef4444';
  if (pct >= 75) return '#f59e0b';
  return '#22c55e';
}

/**
 * Renders a 32x32 tray badge PNG showing 5h % (and tint by level).
 * Returns file path or null.
 */
function renderTrayBadgePng({ fiveHour = null, sevenDay = null } = {}) {
  const five = typeof fiveHour === 'number' ? Math.round(fiveHour) : null;
  const seven = typeof sevenDay === 'number' ? Math.round(sevenDay) : null;
  const label = five != null ? String(Math.min(99, five)) : '--';
  const color = usageColor(five != null ? five : seven);
  const out = path.join(os.tmpdir(), `claude-switcher-tray-badge.png`);

  const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 32, 32
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'ClearTypeGridFit'
$g.Clear([System.Drawing.Color]::FromArgb(255, 28, 28, 30))
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('${color}'))
$g.FillEllipse($brush, 2, 2, 28, 28)
$brush.Dispose()
$font = New-Object System.Drawing.Font 'Segoe UI', ${(label.length > 2 ? 8 : 10)}.0, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel
$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = 'Center'
$sf.LineAlignment = 'Center'
$white = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::White)
$rect = New-Object System.Drawing.RectangleF 0, 1, 32, 30
$g.DrawString('${label.replace(/'/g, "''")}', $font, $white, $rect, $sf)
$white.Dispose(); $font.Dispose(); $sf.Dispose(); $g.Dispose()
$bmp.Save('${out.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;

  const r = spawnPowerShellSync(['-NoProfile', '-Command', ps], { timeout: 8000 });
  if (r.status !== 0 || !fs.existsSync(out)) return null;
  return out;
}

module.exports = {
  usageColor,
  renderTrayBadgePng
};
