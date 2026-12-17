'use strict';

/**
 * Password protection for share packs / backup zips.
 *
 * File layout (.cspack):
 *   "CSPACK1\n" (8 bytes) | salt (16) | iv (12) | auth tag (16) | ciphertext
 * Key: scrypt(password, salt, 32). Cipher: AES-256-GCM.
 */

const fs = require('fs');
const crypto = require('crypto');

const MAGIC = Buffer.from('CSPACK1\n', 'utf8');
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const EXT = '.cspack';

function deriveKey(password, salt) {
  return crypto.scryptSync(String(password), salt, 32, SCRYPT);
}

function isEncryptedFile(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = Buffer.alloc(MAGIC.length);
      const n = fs.readSync(fd, head, 0, MAGIC.length, 0);
      return n === MAGIC.length && head.equals(MAGIC);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function encryptFile(srcPath, destPath, password) {
  if (!password || String(password).length < 6) {
    throw new Error('Password must be at least 6 characters');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(fs.readFileSync(srcPath)), cipher.final()]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(destPath, Buffer.concat([MAGIC, salt, iv, tag, body]));
  return destPath;
}

function decryptFile(srcPath, destPath, password) {
  if (!password) {
    const err = new Error('This pack is password-protected. Enter its password.');
    err.code = 'PASSWORD_REQUIRED';
    throw err;
  }
  const buf = fs.readFileSync(srcPath);
  if (buf.length < MAGIC.length + 44 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Not a Claude Switcher encrypted pack');
  }
  let o = MAGIC.length;
  const salt = buf.subarray(o, (o += 16));
  const iv = buf.subarray(o, (o += 12));
  const tag = buf.subarray(o, (o += 16));
  const body = buf.subarray(o);
  const key = deriveKey(password, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  let plain;
  try {
    plain = Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    const err = new Error('Wrong password (or the pack is damaged).');
    err.code = 'PASSWORD_WRONG';
    throw err;
  }
  fs.writeFileSync(destPath, plain);
  return destPath;
}

module.exports = { EXT, isEncryptedFile, encryptFile, decryptFile };
