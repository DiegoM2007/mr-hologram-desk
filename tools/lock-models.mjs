#!/usr/bin/env node
// Encrypts .private/models/*.glb into models/locked/, so only locked files reach the public repo.
//
//   node tools/lock-models.mjs --set-password   choose or change the password (asks, never shown)
//   node tools/lock-models.mjs                  lock new and changed models with the saved key
//
// The password itself is never stored. The key made from it stays in .private/, which git ignores.
import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ITERATIONS = 600_000, MIN_LENGTH = 12;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, '.private', 'models'), locked = join(root, 'models', 'locked');
const keyFile = join(root, '.private', 'key.json'), mapFile = join(root, '.private', 'locked.json');
const read = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback);
const write = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
mkdirSync(source, { recursive: true });
mkdirSync(locked, { recursive: true });

function ask(question) {
  if (!process.stdin.isTTY) { console.error('Run this in a terminal, so that the password can be typed in.'); process.exit(1); }
  return new Promise((resolve) => {
    let text = '';
    process.stdout.write(question);
    process.stdin.setRawMode(true).setEncoding('utf8').resume();
    const onData = (data) => {
      for (const c of data) {
        if (c === '\r' || c === '\n') {
          process.stdin.off('data', onData).setRawMode(false).pause();
          process.stdout.write('\n');
          return resolve(text);
        }
        if (c === '\u0003') { process.stdout.write('\nCancelled.\n'); process.exit(1); }
        if (c === '\b' || c === '\u007f') { if (text) { text = text.slice(0, -1); process.stdout.write('\b \b'); } }
        else if (c >= ' ') { text += c; process.stdout.write('*'); }
      }
    };
    process.stdin.on('data', onData);
  });
}

let key = read(keyFile, null);
const changing = process.argv.includes('--set-password');
if (changing) {
  console.log(`Choose a password of at least ${MIN_LENGTH} characters. Four or more random words work well.`);
  let password;
  for (;;) {
    password = (await ask('Password: ')).normalize('NFC');
    if (password.length < MIN_LENGTH) { console.log(`Too short: use at least ${MIN_LENGTH} characters.`); continue; }
    if (password === (await ask('Again:    ')).normalize('NFC')) break;
    console.log('Those did not match. Try again.');
  }
  const salt = randomBytes(16);
  key = { salt: salt.toString('base64'), iterations: ITERATIONS, key: pbkdf2Sync(password, salt, ITERATIONS, 32, 'sha256').toString('base64') };
  write(keyFile, key);
}
if (!key) { console.error('No password yet. Run: node tools/lock-models.mjs --set-password'); process.exit(1); }

const map = changing ? {} : read(mapFile, {});
const names = read(join(root, '.private', 'names.json'), {});
const files = readdirSync(source).filter((f) => /\.glb$/i.test(f)).sort();
const next = {};
for (const file of files) {
  const glb = readFileSync(join(source, file));
  const header = Buffer.from(JSON.stringify({ name: names[file] ?? basename(file, '.glb').replace(/[-_]+/g, ' ') }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  const plain = Buffer.concat([size, header, glb]);
  const hash = createHash('sha256').update(plain).digest('hex');
  if (map[file]?.hash === hash && existsSync(join(locked, map[file].out))) { next[file] = map[file]; continue; }
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(key.key, 'base64'), iv);
  const out = randomBytes(8).toString('hex') + '.bin';
  writeFileSync(join(locked, out), Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
  next[file] = { out, hash };
  console.log('Locked ' + file);
}
const keep = new Set(Object.values(next).map((m) => m.out));
for (const f of readdirSync(locked)) if (f.endsWith('.bin') && !keep.has(f)) rmSync(join(locked, f));
write(join(locked, 'key-info.json'), { salt: key.salt, iterations: key.iterations });
write(mapFile, next);
execFileSync(process.execPath, [join(root, 'scan-models.js')], { stdio: 'inherit' });
console.log(`Done: ${files.length} locked model(s).${changing ? ' Unlock them on the page with your new password.' : ''}`);
