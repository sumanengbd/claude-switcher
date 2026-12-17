#!/usr/bin/env node
'use strict';

/**
 * Saves the Supabase anon (public) key for anonymous usage stats into
 * telemetry-config.json (used by the app), docs/stats/index.html (stats page) and
 * docs/index.html (landing page contact form).
 *
 *   node scripts/set-telemetry-key.js <anon key>
 *
 * Only the anon/public key belongs here, never the service_role key.
 */

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const key = String(process.argv[2] || '').trim();

function role(jwt) {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(part, 'base64').toString('utf8')).role || null;
  } catch {
    return null;
  }
}

if (!key) {
  console.error('Usage: node scripts/set-telemetry-key.js <anon key>');
  process.exit(1);
}
const isPublishable = key.startsWith('sb_publishable_');
const jwtRole = isPublishable ? null : role(key);
if (key.startsWith('sb_secret_') || jwtRole === 'service_role') {
  console.error('That is the SECRET service_role key. Use the anon / publishable key instead.');
  process.exit(1);
}
if (!isPublishable && jwtRole !== 'anon') {
  console.error('That does not look like a Supabase anon or publishable key.');
  process.exit(1);
}

const cfgPath = path.join(root, 'telemetry-config.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
cfg.anonKey = key;
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8');

const pagePath = path.join(root, 'docs', 'stats', 'index.html');
const page = fs.readFileSync(pagePath, 'utf8');
const updated = page.replace(/const ANON_KEY = '[^']*';/, `const ANON_KEY = '${key}';`);
fs.writeFileSync(pagePath, updated, 'utf8');

console.log('Saved the public key to telemetry-config.json and docs/stats/index.html.');
