#!/usr/bin/env node
'use strict';

/**
 * cswitch — Claude Switcher from the terminal.
 * Talks to the running Claude Switcher app on 127.0.0.1 (it must be open).
 *
 *   cswitch                    same as `cswitch status`
 *   cswitch status             accounts, usage and reset times
 *   cswitch use <account>      switch Claude Desktop to an account
 *   cswitch best               switch to the account with the most room left
 *   cswitch code [folder] [-a <account>]
 *                              open Claude Code in a folder (project rules pick the account)
 *   cswitch capacity           room left across all accounts
 *   cswitch backup             back up every account now
 *   cswitch help
 */

const path = require('path');

const PORT = Number(process.env.CLAUDE_SWITCH_PORT || 47821);
const BASE = `http://127.0.0.1:${PORT}`;
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = (s) => c(2, s);
const bold = (s) => c(1, s);
const green = (s) => c(32, s);
const yellow = (s) => c(33, s);
const red = (s) => c(31, s);

class CliError extends Error {}

async function api(pathname, body) {
  let res;
  try {
    res = await fetch(BASE + pathname, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new CliError('Claude Switcher is not running. Open the app first, then try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CliError(data.error || `Request failed (${res.status})`);
  return data;
}

function until(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso) - Date.now();
  if (!(ms > 0)) return '';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function pct(n) {
  if (typeof n !== 'number') return dim('  —');
  const v = Math.round(n);
  const s = `${String(v).padStart(3)}%`;
  return v >= 90 ? red(s) : v >= 75 ? yellow(s) : s;
}

function findAccount(profiles, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  const name = (p) => String(p.DisplayName || p.Name).toLowerCase();
  return (
    profiles.find((p) => p.Name.toLowerCase() === q || name(p) === q) ||
    profiles.find((p) => name(p).startsWith(q) || p.Name.toLowerCase().startsWith(q)) ||
    profiles.find((p) => name(p).includes(q) || String(p.Email || '').toLowerCase().includes(q)) ||
    null
  );
}

function headroom(p) {
  const u = p.Usage || {};
  const five = typeof u.fiveHour === 'number' ? u.fiveHour : null;
  const seven = typeof u.sevenDay === 'number' ? u.sevenDay : null;
  if (five === null && seven === null) return null;
  return Math.min(five === null ? 100 : 100 - five, seven === null ? 100 : 100 - seven);
}

async function status() {
  const st = await api('/api/status');
  const profiles = st.Profiles || [];
  if (!profiles.length) return console.log('No accounts yet. Add one in the Claude Switcher app.');
  const width = Math.max(7, ...profiles.map((p) => String(p.DisplayName || p.Name).length));
  console.log(dim(`  ${'Account'.padEnd(width)}    5h    7d  Resets   Status`));
  for (const p of profiles) {
    const u = p.Usage || {};
    const bad = p.Health === 'expired' || p.Health === 'needs-login';
    const mark = p.Active ? green('●') : ' ';
    const flags = [p.Active ? (p.Status === 'Running' ? 'running' : 'active') : '', p.Spare ? 'spare' : '', p.Locked ? 'locked' : '', bad ? red('sign-in needed') : '']
      .filter(Boolean)
      .join(', ');
    console.log(
      `${mark} ${(p.Active ? bold : String)(String(p.DisplayName || p.Name).padEnd(width))}  ${pct(u.fiveHour)}  ${pct(u.sevenDay)}  ${until(u.fiveHourResetsAt).padEnd(7)}  ${flags}`
    );
  }
  printCapacity(st.Capacity);
}

function printCapacity(cap) {
  if (!cap) return;
  const parts = [];
  if (typeof cap.room === 'number') parts.push(`${cap.room}% room left across ${cap.measured} account${cap.measured === 1 ? '' : 's'}`);
  if (cap.limited) parts.push(`${cap.limited} at the limit`);
  if (cap.nextFree) parts.push(`next free: ${cap.nextFree.name} in ${until(cap.nextFree.at) || 'a moment'}`);
  if (parts.length) console.log(dim(`\n  ${parts.join(' · ')}`));
}

async function use(query) {
  if (!query) throw new CliError('Usage: cswitch use <account>');
  const st = await api('/api/status');
  const p = findAccount(st.Profiles || [], query);
  if (!p) throw new CliError(`No account matches “${query}”. Run \`cswitch status\` to see them.`);
  if (p.Active) return console.log(`${p.DisplayName || p.Name} is already active.`);
  await api('/api/switch', { name: p.Name });
  console.log(green(`Switched to ${p.DisplayName || p.Name}.`));
}

async function best() {
  const st = await api('/api/status');
  const candidates = (st.Profiles || [])
    .filter((p) => !p.Active && p.Health !== 'expired' && p.Health !== 'needs-login')
    .filter((p) => (headroom(p) === null ? true : headroom(p) > 0))
    .sort((a, b) => (!!a.Spare - !!b.Spare) || (headroom(b) ?? -1) - (headroom(a) ?? -1));
  const p = candidates[0];
  if (!p) throw new CliError('No other signed-in account has room left right now.');
  await api('/api/switch', { name: p.Name });
  const room = headroom(p);
  console.log(green(`Switched to ${p.DisplayName || p.Name}${room === null ? '' : ` (${room}% room left)`}.`));
}

async function code(args) {
  let folder = '';
  let account = '';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '-a' || args[i] === '--account') account = args[++i] || '';
    else if (!folder) folder = args[i];
  }
  folder = path.resolve(folder || process.cwd());
  let name = '';
  if (account) {
    const st = await api('/api/status');
    const p = findAccount(st.Profiles || [], account);
    if (!p) throw new CliError(`No account matches “${account}”.`);
    name = p.Name;
  }
  const res = await api('/api/launch-cli', { folder, name });
  const via = res.rule ? dim(` (rule: ${res.rule.pattern})`) : '';
  console.log(green(`Opened Claude Code for ${res.profile} in ${folder}`) + via);
}

async function capacity() {
  const st = await api('/api/status');
  printCapacity(st.Capacity);
}

async function backup() {
  const res = await api('/api/backup', {});
  console.log(green(`Backup saved: ${res.path} (${res.sizeMB} MB${res.verified ? ', verified' : ''})`));
}

function help() {
  console.log(`${bold('cswitch')} — Claude Switcher from the terminal

  cswitch status              accounts, usage and reset times
  cswitch use <account>       switch Claude Desktop to an account
  cswitch best                switch to the account with the most room left
  cswitch code [folder] [-a <account>]
                              open Claude Code in a folder (project rules pick the account)
  cswitch capacity            room left across all accounts
  cswitch backup              back up every account now

Account names can be shortened: "cswitch use wo" picks "Work".
The Claude Switcher app must be running.`);
}

async function main(argv) {
  const [cmd = 'status', ...rest] = argv;
  switch (cmd) {
    case 'status':
    case 'ls':
    case 'list':
      return status();
    case 'use':
    case 'switch':
      return use(rest.join(' '));
    case 'best':
      return best();
    case 'code':
      return code(rest);
    case 'capacity':
      return capacity();
    case 'backup':
      return backup();
    case 'help':
    case '-h':
    case '--help':
      return help();
    case '-v':
    case '--version': {
      const v = await api('/api/version');
      return console.log(v.version);
    }
    default:
      throw new CliError(`Unknown command “${cmd}”. Run \`cswitch help\`.`);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(red(err instanceof CliError ? err.message : err.stack || String(err)));
    process.exit(1);
  });
}

module.exports = { main, findAccount };
