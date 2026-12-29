#!/usr/bin/env node
// Rebuilds models/manifest.json from the files in models/.   Usage: node scan-models.js
// Picks up models/*.js plus .glb/.gltf at any depth. Edited "name" values are kept.
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, 'models');
const out = path.join(dir, 'manifest.json');

const names = new Map();
if (fs.existsSync(out)) {
  try {
    for (const m of JSON.parse(fs.readFileSync(out, 'utf8')).models) if (m.name) names.set(m.file, m.name);
  } catch {
    console.warn('Existing manifest.json is unreadable; rebuilding it from scratch.');
  }
}

const title = (file) => path.basename(file, path.extname(file))
  .replace(/[-_]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());

const models = fs.readdirSync(dir, { recursive: true })
  .map((f) => f.split(path.sep).join('/'))
  .filter((f) => !f.startsWith('locked/'))
  .filter((f) => /\.(glb|gltf)$/i.test(f) || /^[^/]+\.js$/i.test(f))
  .sort()
  .map((file) => ({ file, name: names.get(file) ?? title(file) }));

// Password-protected models (see tools/lock-models.mjs) are listed by their random names only.
const lockedDir = path.join(dir, 'locked');
const locked = fs.existsSync(lockedDir) ? fs.readdirSync(lockedDir).filter((f) => f.endsWith('.bin')).sort() : [];

fs.writeFileSync(out, JSON.stringify({ models, locked }, null, 2) + '\n');
console.log(`manifest.json: ${models.length} model(s), ${locked.length} locked`);
for (const m of models) console.log('  ' + m.file);
