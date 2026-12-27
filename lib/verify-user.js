'use strict';

/**
 * Ask the person at the computer to prove it's them before a locked account
 * is used: Windows Hello (face, fingerprint or PIN) or Touch ID on a Mac.
 * Fails closed: if neither is available, locked accounts can't be unlocked.
 */

const { spawnPowerShell } = require('./powershell');

let electron = null;
try {
  electron = require('electron');
} catch (_) {}

// Windows Hello through the WinRT UserConsentVerifier API (PowerShell 5.1).
const HELLO_PS = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1'
  } | Select-Object -First 1
  function Await($op, [Type]$type) {
    $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    $null = $t.Wait(-1)
    $t.Result
  }
  $null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
  $avail = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
  if ($env:CS_VERIFY_MODE -eq 'check' -or "$avail" -ne 'Available') { Write-Output "AVAIL:$avail"; exit 0 }
  $r = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync($env:CS_VERIFY_MSG)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
  Write-Output "RESULT:$r"
} catch {
  Write-Output "ERROR:$($_.Exception.Message)"
}
`;

function runHello(mode, message) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawnPowerShell(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', HELLO_PS], {
      env: { ...process.env, CS_VERIFY_MODE: mode, CS_VERIFY_MSG: String(message || 'Claude Switcher') },
      onSpawnError: () => resolve('ERROR:PowerShell could not start')
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch (_) {}
      resolve('RESULT:Timeout');
    }, mode === 'check' ? 20000 : 120000);
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim().split(/\r?\n/).pop() || 'ERROR:no output');
    });
  });
}

let availability = null; // cached { available, method, reason }

async function canVerifyUser() {
  if (availability) return availability;
  if (process.platform === 'darwin' && electron && electron.systemPreferences) {
    const ok = typeof electron.systemPreferences.canPromptTouchID === 'function' && electron.systemPreferences.canPromptTouchID();
    availability = ok
      ? { available: true, method: 'Touch ID' }
      : { available: false, method: 'Touch ID', reason: 'Touch ID is not set up on this Mac.' };
    return availability;
  }
  if (process.platform === 'win32') {
    const line = await runHello('check');
    const ok = line === 'AVAIL:Available';
    availability = ok
      ? { available: true, method: 'Windows Hello' }
      : {
          available: false,
          method: 'Windows Hello',
          reason: /AVAIL:/.test(line)
            ? 'Windows Hello is not set up. Add a PIN, fingerprint or face in Settings → Accounts → Sign-in options.'
            : `Windows Hello is unavailable (${line.replace(/^\w+:/, '')}).`
        };
    if (!ok) setTimeout(() => (availability = null), 60000); // re-check later (user may set it up)
    return availability;
  }
  return { available: false, method: null, reason: 'Account locks need Windows Hello or Touch ID.' };
}

/** Resolves true when verified, false when cancelled. Throws when it can't verify at all. */
async function verifyUser(reason, { window = null } = {}) {
  const av = await canVerifyUser();
  if (!av.available) throw new Error(av.reason);
  const text = `Claude Switcher: ${reason}`;
  if (process.platform === 'darwin') {
    try {
      await electron.systemPreferences.promptTouchID(text);
      return true;
    } catch {
      return false;
    }
  }
  // Bring our window forward so the Windows Hello dialog isn't hidden behind other apps.
  try {
    if (window && !window.isDestroyed()) window.focus();
  } catch (_) {}
  const line = await runHello('verify', text);
  if (line === 'RESULT:Verified') return true;
  if (/^RESULT:(Canceled|RetriesExhausted|Timeout)/.test(line)) return false;
  if (/^RESULT:/.test(line)) throw new Error(`Windows Hello: ${line.slice(7)}`);
  throw new Error(line.replace(/^\w+:/, '') || 'Windows Hello failed');
}

module.exports = { canVerifyUser, verifyUser, HELLO_PS };
