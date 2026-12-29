#!/usr/bin/env node
// Turns a 3D Builds export (model.export with a .json file) into one GLB, with a named mesh per part.
// Usage: node tools/build-glb.mjs design.json out.glb
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const [input, output] = process.argv.slice(2);
if (!input || !output) { console.error('Usage: node tools/build-glb.mjs design.json out.glb'); process.exit(1); }
const design = JSON.parse(readFileSync(input, 'utf8'));
if (!design.format?.startsWith('built ')) throw new Error('Not a 3D Builds .json export');

const typed = (T, base64) => { const b = Buffer.from(base64, 'base64'); return new T(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const shapes = Object.fromEntries(Object.entries(design.shapes).map(([id, s]) => [id, {
  positions: typed(Float32Array, s.positions), normals: typed(Float32Array, s.normals), indices: typed(Uint32Array, s.indices),
}]));

/** Splits a mesh into its unconnected solids. Inner cavities stay with the solid that they are in. */
function islands({ positions, normals, indices }) {
  const ids = new Map(), parent = [];
  const point = Array.from({ length: positions.length / 3 }, (_, i) => {
    const k = [0, 1, 2].map((a) => Math.round(positions[i * 3 + a] * 1e4)).join();
    if (!ids.has(k)) { ids.set(k, parent.length); parent.push(parent.length); }
    return ids.get(k);
  });
  const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
  for (let i = 0; i < indices.length; i += 3) for (const j of [1, 2]) parent[find(point[indices[i + j]])] = find(point[indices[i]]);
  const groups = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    const root = find(point[indices[i]]);
    if (!groups.has(root)) groups.set(root, { tris: [], volume: 0 });
    const g = groups.get(root), [a, b, c] = [0, 1, 2].map((j) => positions.subarray(indices[i + j] * 3, indices[i + j] * 3 + 3));
    g.tris.push(indices[i], indices[i + 1], indices[i + 2]);
    g.volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  const all = [...groups.values()].sort((x, y) => y.volume - x.volume);
  const solids = all.filter((g) => g.volume > 0);
  if (solids.length < 2) return [{ positions, normals, indices }];
  for (const g of all) if (g.volume <= 0) solids[0].tris.push(...g.tris);
  return solids.map(({ tris }) => {
    const map = new Map(), p = [], n = [];
    const idx = tris.map((v) => {
      if (!map.has(v)) { map.set(v, map.size); p.push(...positions.subarray(v * 3, v * 3 + 3)); n.push(...normals.subarray(v * 3, v * 3 + 3)); }
      return map.get(v);
    });
    return { positions: Float32Array.from(p), normals: Float32Array.from(n), indices: Uint32Array.from(idx) };
  });
}

let parts = design.bodies.map((b) => ({ name: b.path.at(-1), mesh: shapes[b.shape], key: b.shape, matrix: b.matrix, color: b.color, material: b.material }));
if (parts.length === 1) {
  const pieces = islands(parts[0].mesh);
  if (pieces.length > 1) parts = pieces.map((mesh, i) => ({ ...parts[0], mesh, key: `${parts[0].key}/${i}`, name: `${parts[0].name} ${i + 1}` }));
}

const gltf = {
  asset: { version: '2.0', generator: 'mr-hologram-desk' }, scene: 0, scenes: [{ nodes: [0] }],
  // The designs are in mm with Z up; glTF is in metres with Y up.
  nodes: [{ name: 'design', rotation: design.up === 'y' ? [0, 0, 0, 1] : [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], scale: [0.001, 0.001, 0.001], children: [] }],
  meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }],
};
const chunks = [];
function accessor(array, type, target, bounds) {
  const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  gltf.bufferViews.push({ buffer: 0, byteOffset: gltf.buffers[0].byteLength, byteLength: bytes.length, target });
  gltf.buffers[0].byteLength += bytes.length;
  chunks.push(bytes);
  const size = type === 'VEC3' ? 3 : 1;
  const a = { bufferView: gltf.bufferViews.length - 1, componentType: size === 3 ? 5126 : 5125, count: array.length / size, type };
  if (bounds) {
    a.min = [Infinity, Infinity, Infinity]; a.max = [-Infinity, -Infinity, -Infinity];
    array.forEach((v, i) => { a.min[i % 3] = Math.min(a.min[i % 3], v); a.max[i % 3] = Math.max(a.max[i % 3], v); });
  }
  return gltf.accessors.push(a) - 1;
}
const linear = (hex) => [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const materials = new Map(), geometry = new Map(), meshes = new Map(), copies = new Map();
for (const part of parts) {
  const color = /^#[0-9a-f]{6}$/i.test(part.color ?? '') ? part.color : '#aeb5c4';
  const metal = /steel|alumin|brass|copper|iron|titanium|zinc/i.test(part.material ?? '');
  const look = `${color}${metal}`;
  if (!materials.has(look)) materials.set(look, gltf.materials.push({
    pbrMetallicRoughness: { baseColorFactor: [...linear(color), 1], metallicFactor: metal ? 0.85 : 0, roughnessFactor: metal ? 0.35 : 0.6 },
  }) - 1);
  if (!geometry.has(part.key)) geometry.set(part.key, {
    attributes: { POSITION: accessor(part.mesh.positions, 'VEC3', 34962, true), NORMAL: accessor(part.mesh.normals, 'VEC3', 34962) },
    indices: accessor(part.mesh.indices, 'SCALAR', 34963),
  });
  const meshKey = part.key + look;
  if (!meshes.has(meshKey)) meshes.set(meshKey, gltf.meshes.push({ primitives: [{ ...geometry.get(part.key), material: materials.get(look) }] }) - 1);
  const n = (copies.get(part.name) ?? 0) + 1;
  copies.set(part.name, n);
  gltf.nodes[0].children.push(gltf.nodes.push({ name: n > 1 ? `${part.name} (${n})` : part.name, mesh: meshes.get(meshKey), matrix: part.matrix }) - 1);
}

let json = Buffer.from(JSON.stringify(gltf));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
const bin = Buffer.concat(chunks);
const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x, i * 4)); return b; };
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, Buffer.concat([u32(0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a), json, u32(bin.length, 0x004e4942), bin]));
console.log(`${parts.length} part(s), ${bin.length + json.length + 28} bytes -> ${output}`);
