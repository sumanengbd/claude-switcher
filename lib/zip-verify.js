'use strict';

/**
 * Structural check of a .zip without unpacking it: the end-of-central-directory
 * record must be present, every central-directory entry must point at a real
 * local file header, and the archive must hold at least `minFiles` files.
 * Catches truncated or half-written backups (disk full, sync clients, crashes).
 */

const fs = require('fs');

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

function verifyZip(file, { minFiles = 0 } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 22) return { ok: false, error: 'file too small' };
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) return { ok: false, error: 'end of archive not found' };
    let total = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== ZIP64_LOCATOR) return { ok: false, error: 'zip64 locator missing' };
      const z64Off = Number(tail.readBigUInt64LE(loc + 8));
      const z = Buffer.alloc(56);
      fs.readSync(fd, z, 0, 56, z64Off);
      if (z.readUInt32LE(0) !== ZIP64_EOCD) return { ok: false, error: 'zip64 record missing' };
      total = Number(z.readBigUInt64LE(32));
      cdSize = Number(z.readBigUInt64LE(40));
      cdOffset = Number(z.readBigUInt64LE(48));
    }
    if (cdOffset + cdSize > size) return { ok: false, error: 'archive is truncated' };
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    let p = 0;
    let files = 0;
    const head = Buffer.alloc(4);
    for (let i = 0; i < total; i += 1) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CEN) return { ok: false, error: `entry ${i + 1} is damaged` };
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localOff = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen);
      if (localOff === 0xffffffff) {
        // zip64 extra field: the offset is the last 8-byte value present
        const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
        for (let e = 0; e + 4 <= extra.length; ) {
          const id = extra.readUInt16LE(e);
          const len = extra.readUInt16LE(e + 2);
          if (id === 0x0001 && len >= 8) localOff = Number(extra.readBigUInt64LE(e + 4 + len - 8));
          e += 4 + len;
        }
      }
      if (localOff >= size) return { ok: false, error: `entry ${name} points past the end` };
      fs.readSync(fd, head, 0, 4, localOff);
      if (head.readUInt32LE(0) !== LOC) return { ok: false, error: `entry ${name} is damaged` };
      if (!/[\\/]$/.test(name)) files += 1;
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (files < minFiles) return { ok: false, error: `only ${files} of ${minFiles} files were stored` };
    return { ok: true, entries: total, files };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}

module.exports = { verifyZip };
