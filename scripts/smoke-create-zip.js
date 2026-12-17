'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'ui/app.js'), 'utf8');
const srv = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

const checks = [
  [html.includes('value="zip"'), 'html zip option'],
  [html.includes('createZipBlock'), 'html zip block'],
  [html.includes('btnPickCreateZip'), 'html browse btn'],
  [app.includes("source === 'zip'"), 'app zip mode'],
  [app.includes('fromZip'), 'app fromZip'],
  [srv.includes('fromZip'), 'server fromZip'],
  [srv.includes('importBackupZip(fromZip'), 'server import after create'],
  [srv.includes("runPs('switch'"), 'server switch after restore']
];

let ok = true;
for (const [pass, label] of checks) {
  console.log(pass ? 'OK' : 'FAIL', label);
  if (!pass) ok = false;
}

// Functional: create a tiny share-like zip and restore into a temp profile name via server helpers.
// Start a short-lived server on an alternate port if needed, or call functions by requiring after patch.
process.env.CLAUDE_SWITCH_PORT = '47899';
process.env.CLAUDE_SWITCH_NO_OPEN = '1';

const store = path.join(process.env.USERPROFILE || os.homedir(), '.claude-switch');
const profilesDir = path.join(store, 'profiles');
const srcProfiles = fs.existsSync(profilesDir)
  ? fs.readdirSync(profilesDir).filter((n) => fs.statSync(path.join(profilesDir, n)).isDirectory())
  : [];

if (!srcProfiles.length) {
  console.log('SKIP restore smoke — no existing profiles');
  if (!ok) process.exit(1);
  console.log('checks passed');
  process.exit(0);
}

const srcName = srcProfiles[0];
const testName = `__smoke_zip_${Date.now()}`;
const stage = path.join(os.tmpdir(), `cs-smoke-stage-${Date.now()}`);
const zipPath = path.join(os.tmpdir(), `cs-smoke-${Date.now()}.zip`);

function copyPath(src, dest) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      copyPath(path.join(src, ent.name), path.join(dest, ent.name));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

try {
  const leanSrc = path.join(profilesDir, srcName);
  const leanDst = path.join(stage, 'profiles', srcName);
  fs.mkdirSync(path.join(leanDst, 'desktop'), { recursive: true });
  for (const f of ['meta.json', 'code-credentials.json']) {
    const p = path.join(leanSrc, f);
    if (fs.existsSync(p)) fs.copyFileSync(p, path.join(leanDst, f));
  }
  const desktop = path.join(leanSrc, 'desktop');
  if (fs.existsSync(desktop)) {
    for (const item of ['Local Storage', 'Session Storage', 'IndexedDB', 'Preferences', 'Network', 'Shared Dictionary']) {
      const from = path.join(desktop, item);
      if (fs.existsSync(from)) copyPath(from, path.join(leanDst, 'desktop', item));
    }
  }
  fs.writeFileSync(path.join(stage, 'README-SHARE.md'), 'smoke', 'utf8');

  const zip = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stage.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`
    ],
    { encoding: 'utf8', windowsHide: true }
  );
  if (zip.status !== 0 || !fs.existsSync(zipPath)) {
    throw new Error(`zip failed: ${zip.stderr || zip.stdout || zip.status}`);
  }
  console.log('OK built smoke zip', path.basename(zipPath), 'from', srcName);

  // Hit create API against a temporary server module listen — reuse HTTP if something already on 47821
  const http = require('http');
  function request(port, method, pathname, body) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: pathname,
          method,
          headers: data
            ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
            : {}
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let json = {};
            try {
              json = JSON.parse(raw || '{}');
            } catch (_) {}
            resolve({ status: res.statusCode, json });
          });
        }
      );
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }

  (async () => {
    // Prefer isolated server on 47899
    const { startServer } = require(path.join(root, 'server.js'));
    await startServer({ openBrowser: false });
    const port = Number(process.env.CLAUDE_SWITCH_PORT || 47899);

    const created = await request(port, 'POST', '/api/create', {
      name: testName,
      source: 'zip',
      fromZip: zipPath,
      color: '#22c55e',
      includeCode: false
    });
    console.log('create status', created.status, created.json.error || created.json.note || 'ok');
    if (created.status >= 400 && !created.json.created) {
      ok = false;
      console.log('FAIL create-from-zip', created.json);
    } else {
      const dest = path.join(profilesDir, testName);
      const exists = fs.existsSync(dest);
      console.log(exists ? 'OK' : 'FAIL', 'profile folder exists', testName);
      if (!exists) ok = false;
      // cleanup test profile
      try {
        fs.rmSync(dest, { recursive: true, force: true });
        console.log('OK cleaned test profile');
      } catch (e) {
        console.log('WARN cleanup', e.message);
      }
    }

    try {
      fs.rmSync(stage, { recursive: true, force: true });
      fs.unlinkSync(zipPath);
    } catch (_) {}

    if (!ok) process.exit(1);
    console.log('checks passed');
    process.exit(0);
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} catch (err) {
  console.error(err);
  process.exit(1);
}
