'use strict';

/**
 * Claude Code conversations on disk: find which account each one belongs to,
 * search inside them, and work out how to resume one.
 *
 * Transcripts live in <configDir>/projects/<project-key>/<session-id>.jsonl.
 * <configDir> is ~/.claude for Claude Code run normally, and
 * ~/.claude-switch/profiles/<name>/claude-code for Claude Code opened from
 * Claude Switcher, which tells us the account that created it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILE_BYTES = 40 * 1024 * 1024;

function roots(storeRoot, profiles) {
  const list = [{ profile: null, dir: path.join(os.homedir(), '.claude', 'projects') }];
  for (const name of profiles || []) {
    list.push({ profile: name, dir: path.join(storeRoot, 'profiles', name, 'claude-code', 'projects') });
  }
  return list.filter((r) => fs.existsSync(r.dir));
}

/** All transcripts, newest first. */
function listTranscripts(storeRoot, profiles, { limit = 2000 } = {}) {
  const out = [];
  for (const r of roots(storeRoot, profiles)) {
    let projects = [];
    try {
      projects = fs.readdirSync(r.dir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      continue;
    }
    for (const p of projects) {
      const pdir = path.join(r.dir, p.name);
      let files = [];
      try {
        files = fs.readdirSync(pdir).filter((f) => f.endsWith('.jsonl'));
      } catch {
        continue;
      }
      for (const f of files) {
        const full = path.join(pdir, f);
        let st;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        out.push({
          id: f.slice(0, -6),
          file: full,
          profile: r.profile,
          projectKey: p.name,
          mtime: st.mtimeMs,
          size: st.size
        });
      }
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit);
}

/** Text of a transcript line that a person would recognise (user/assistant words). */
function lineText(obj) {
  if (!obj || typeof obj !== 'object') return '';
  if (obj.type === 'summary' && typeof obj.summary === 'string') return obj.summary;
  const msg = obj.message;
  if (!msg) return '';
  const c = msg.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((part) => (part && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

/** Title, working folder and first prompt, read from the start of the file. */
function readHeader(file) {
  let title = null;
  let cwd = null;
  let firstPrompt = null;
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const lines = buf.subarray(0, n).toString('utf8').split(/\r?\n/);
    for (const line of lines.slice(0, 400)) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (!title && obj.type === 'summary' && obj.summary) title = String(obj.summary);
      if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd;
      if (!firstPrompt && obj.type === 'user' && obj.message && obj.message.role === 'user') {
        const t = lineText(obj).trim();
        if (t && !t.startsWith('<')) firstPrompt = t;
      }
      if (title && cwd && firstPrompt) break;
    }
  } catch (_) {}
  return { title, cwd, firstPrompt };
}

function snippetAround(text, idx, len) {
  const start = Math.max(0, idx - 60);
  const end = Math.min(text.length, idx + len + 80);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
}

/**
 * Search inside conversations. Matches every word of the query (any order,
 * any case) on one message. Reads line by line and pauses often, so the app
 * stays responsive while large conversations are searched.
 */
async function searchTranscripts(storeRoot, profiles, query, { limit = 60, maxFiles = 800, isCancelled = () => false } = {}) {
  const words = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
  if (!words.length) return [];
  // Quotes, backslashes and control characters are escaped in the file, so only plain words can be pre-checked.
  const plain = words.filter((w) => JSON.stringify(w) === `"${w}"`);
  const results = [];
  let sliceStart = Date.now();
  for (const t of listTranscripts(storeRoot, profiles, { limit: maxFiles })) {
    if (results.length >= limit || isCancelled()) break;
    if (t.size > MAX_FILE_BYTES) continue;
    let hit = null;
    let hits = 0;
    const visit = (line) => {
      if (!line) return;
      // Cheap pre-check before parsing the JSON.
      const lower = line.toLowerCase();
      if (!plain.every((w) => lower.includes(w))) return;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        return;
      }
      const text = lineText(obj);
      if (!text) return;
      const tl = text.toLowerCase();
      if (!words.every((w) => tl.includes(w))) return;
      hits += 1;
      if (!hit) hit = { text, idx: tl.indexOf(words[0]), role: obj.type };
    };
    const input = fs.createReadStream(t.file, { encoding: 'utf8' });
    try {
      for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
        visit(line);
        if (Date.now() - sliceStart > 15) {
          await new Promise((r) => setImmediate(r));
          sliceStart = Date.now();
          if (isCancelled()) break;
        }
      }
    } catch {
      continue; // deleted or unreadable
    } finally {
      input.destroy();
    }
    if (!hit) continue;
    const header = readHeader(t.file);
    results.push({
      id: t.id,
      profile: t.profile,
      title: header.title || (header.firstPrompt ? header.firstPrompt.slice(0, 90) : t.id),
      cwd: header.cwd,
      date: new Date(t.mtime).toISOString(),
      hits,
      snippet: snippetAround(hit.text, Math.max(0, hit.idx), words[0].length),
      role: hit.role,
      resumable: SESSION_ID.test(t.id)
    });
  }
  return results;
}

/** Locate one session for resuming. */
function findSession(storeRoot, profiles, id) {
  if (!SESSION_ID.test(String(id || ''))) return null;
  const t = listTranscripts(storeRoot, profiles).find((x) => x.id === id);
  if (!t) return null;
  const header = readHeader(t.file);
  return { ...t, cwd: header.cwd, title: header.title };
}

module.exports = { SESSION_ID, listTranscripts, searchTranscripts, findSession, readHeader, lineText };
