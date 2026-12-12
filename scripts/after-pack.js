'use strict';

/**
 * electron-builder afterPack hook.
 *
 * macOS: we ship without an Apple Developer ID, so electron-builder skips
 * signing (mac.identity = null). But Apple Silicon refuses to run binaries
 * whose signature no longer matches (electron-builder edits Info.plist and
 * renames the executable), reporting the app as "damaged". An ad-hoc
 * signature ("-") re-seals the bundle so it launches after the usual
 * Gatekeeper "Open Anyway" step.
 */

const path = require('path');
const { execFileSync } = require('child_process');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.platform !== 'darwin') {
    console.warn('[after-pack] Not on macOS — skipping ad-hoc codesign.');
    return;
  }
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  console.log(`[after-pack] Ad-hoc signing ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit'
  });
};
