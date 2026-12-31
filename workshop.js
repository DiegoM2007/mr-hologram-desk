// The workshop: runs the modelling code that Claude writes, and gives back plain shapes.
// The code runs in a worker inside a sandboxed frame. It can't reach this page, its key or saved data, the
// user's files, or any server except the CDN that the 3D libraries come from. A stuck build is stopped.
const NPM = 'https://cdn.jsdelivr.net/npm/', THREE_VERSION = '0.188.0';
const LIBRARIES = { bvh: NPM + 'three-mesh-bvh@0.10.1/build/index.module.js', csg: NPM + 'three-bvh-csg@0.0.19/build/index.module.js' };
const START_LIMIT = 30000, RUN_LIMIT = 25000;         // ms
const MAX_PARTS = 400, MAX_TRIANGLES = 500000, MAX_MOTIONS = 4;

/** A mesh as one plain geometry in its root's space. Also used inside the worker. */
export function bake(THREE, mesh, toRoot) {
  const from = mesh.geometry, count = mesh.isInstancedMesh ? mesh.count : 1;
  const at = from.attributes, n = at.position.count, index = from.index, m = from.drawRange;
  const first = m.start, last = Math.min(first + m.count, index ? index.count : n), size = last - first;
  const position = new Float32Array(n * count * 3), normal = at.normal ? new Float32Array(n * count * 3) : null;
  const uv = at.uv ? new Float32Array(n * count * 2) : null, faces = new Uint32Array(size * count);
  const matrix = new THREE.Matrix4(), turn = new THREE.Matrix3(), v = new THREE.Vector3();
  for (let c = 0; c < count; c++) {
    if (mesh.isInstancedMesh) { mesh.getMatrixAt(c, matrix); matrix.premultiply(toRoot); } else matrix.copy(toRoot);
    turn.getNormalMatrix(matrix);
    const base = c * n, mirrored = matrix.determinant() < 0;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(at.position, i).applyMatrix4(matrix).toArray(position, (base + i) * 3);
      if (normal) v.fromBufferAttribute(at.normal, i).applyMatrix3(turn).normalize().toArray(normal, (base + i) * 3);
      if (uv) { uv[(base + i) * 2] = at.uv.getX(i); uv[(base + i) * 2 + 1] = at.uv.getY(i); }
    }
    for (let i = 0; i < size; i++) {
      const j = mirrored ? i - (i % 3) + (2 - (i % 3)) : i;
      faces[c * size + i] = base + (index ? index.getX(first + j) : first + j);
    }
  }
  return { position, normal, uv, index: faces };
}

function workerMain(THREE, CSG, extras, bake) {
  const look = ({ color = '#b8bcc4', metalness = 0.1, roughness = 0.6, opacity = 1, emissive, emissiveIntensity = 1, flatShading = false, doubleSided = false } = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, metalness, roughness, opacity, transparent: opacity < 1, flatShading, side: doubleSided ? THREE.DoubleSide : THREE.FrontSide });
    if (emissive) { m.emissive.set(emissive); m.emissiveIntensity = emissiveIntensity; }
    return m;
  };
  const material = (style) => (style?.isMaterial ? style : look(typeof style === 'object' && style ? style : { color: style ?? undefined }));
  const evaluator = new CSG.Evaluator();
  evaluator.useGroups = false;

  function run({ code, parts }) {
    const model = new THREE.Group(), originals = [];
    parts.forEach((p, id) => {
      const mesh = new THREE.Mesh(toGeometry(p), look(p.look));
      mesh.name = p.name;
      mesh.visible = p.visible;
      mesh.userData.source = id;
      if (p.motion) mesh.userData.motion = p.motion;
      originals.push({ material: mesh.material, look: JSON.stringify(mesh.material.toJSON()) });
      model.add(mesh);
    });
    const add = (name, geometry, style, position = [0, 0, 0], rotation = [0, 0, 0]) => {
      const mesh = new THREE.Mesh(geometry, material(style));
      mesh.name = String(name);
      mesh.position.fromArray(position);
      mesh.rotation.set(...rotation);
      model.add(mesh);
      return mesh;
    };
    const solid = (mesh) => {
      mesh.updateWorldMatrix(true, false);
      const g = toGeometry(bake(THREE, mesh, mesh.matrixWorld));
      if (!g.attributes.normal) g.computeVertexNormals();
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const brush = new CSG.Brush(g);
      brush.updateMatrixWorld(true);
      return brush;
    };
    const combine = (how) => (a, ...others) => {
      let brush = solid(a);
      for (const b of others.flat()) {
        const next = new CSG.Brush();
        evaluator.evaluate(brush, solid(b), how, next);
        brush = next;
        b.removeFromParent();
      }
      if (!brush.geometry.attributes.position?.count) throw new Error(`Nothing is left of "${a.name}" after that.`);
      a.geometry = brush.geometry.applyMatrix4(a.matrixWorld.clone().invert());
      return a;
    };
    const box = (object) => { object.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(object, true); };
    // Motions are kept as plain numbers, in the mesh's own space, so they follow it if the code moves it afterwards.
    const way = (axis) => new THREE.Vector3(...({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis] ?? axis)).normalize();
    const moving = (things, axis, at, motion) => {
      for (const mesh of [things].flat()) {
        if (!mesh?.isMesh) throw new Error('Only a mesh can be given a motion.');
        const centre = at ? new THREE.Vector3(...at) : box(mesh).getCenter(new THREE.Vector3());
        mesh.updateWorldMatrix(true, false);
        const back = mesh.matrixWorld.clone().invert();
        (mesh.userData.motion = [...(mesh.userData.motion ?? [])]).push({ ...motion, axis: way(axis).transformDirection(back).toArray(), at: centre.applyMatrix4(back).toArray() });
      }
      return things;
    };
    const spin = (mesh, axis, rpm, at) => moving(mesh, axis, at, { kind: 'spin', amount: rpm, period: 1, phase: 0 });
    const swing = (mesh, axis, degrees, seconds, at, phase = 0) => moving(mesh, axis, at, { kind: 'swing', amount: degrees, period: seconds, phase });
    const slide = (mesh, axis, distance, seconds, phase = 0) => moving(mesh, axis, null, { kind: 'slide', amount: distance, period: seconds, phase });
    const still = (things) => { for (const mesh of [things].flat()) delete mesh.userData.motion; return things; };
    const names = ['THREE', 'model', 'add', 'cut', 'join', 'intersect', 'box', 'material', 'RoundedBoxGeometry', 'BufferGeometryUtils', 'spin', 'swing', 'slide', 'still'];
    const values = [THREE, model, add, combine(CSG.SUBTRACTION), combine(CSG.ADDITION), combine(CSG.INTERSECTION), box, material, extras.RoundedBoxGeometry, extras.BufferGeometryUtils, spin, swing, slide, still];
    new Function(...names, '"use strict";\n' + code)(...values);

    model.updateMatrixWorld(true);
    const out = [], buffers = [];
    model.traverse((o) => {
      if (!o.isMesh) return;
      const shape = bake(THREE, o, o.matrixWorld), m = [o.material].flat()[0], was = originals[o.userData.source];
      if (!shape.index.length) return;
      if (!shape.normal) { const g = toGeometry(shape); g.computeVertexNormals(); shape.normal = g.attributes.normal.array; }
      for (const n of shape.position) if (!Number.isFinite(n)) throw new Error(`"${o.name}" has points that are not numbers.`);
      out.push({
        ...shape, name: o.name || 'part', visible: o.visible,
        motion: o.userData.motion?.map((m) => ({
          ...m, axis: new THREE.Vector3(...m.axis).transformDirection(o.matrixWorld).toArray(), at: new THREE.Vector3(...m.at).applyMatrix4(o.matrixWorld).toArray(),
        })) ?? null,
        source: was && was.material === m && was.look === JSON.stringify(m.toJSON()) ? o.userData.source : null,
        look: {
          color: '#' + (m.color?.getHexString() ?? 'b8bcc4'), metalness: m.metalness ?? 0, roughness: m.roughness ?? 0.7, opacity: m.transparent ? m.opacity : 1,
          emissive: m.emissive?.getHex() ? '#' + m.emissive.getHexString() : null, emissiveIntensity: m.emissiveIntensity ?? 1, flatShading: !!m.flatShading, doubleSided: m.side === THREE.DoubleSide,
        },
      });
      for (const a of [shape.position, shape.normal, shape.uv, shape.index]) if (a) buffers.push(a.buffer);
    });
    return { out, buffers };
  }
  function toGeometry({ position, normal, uv, index }) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(position, 3));
    if (normal) g.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
    if (uv) g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(index, 1));
    return g;
  }
  self.onmessage = ({ data }) => {
    try {
      const { out, buffers } = run(data);
      self.postMessage({ parts: out }, buffers);
    } catch (err) {
      const line = /<anonymous>:(\d+):\d+/.exec(err.stack ?? '')?.[1];
      self.postMessage({ error: `${err.name}: ${err.message}` + (line ? ` (line ${Math.max(1, line - 3)} of the code)` : '') });
    }
  };
  self.postMessage({ ready: true });
}

// Runs in the sandboxed frame: starts a worker and passes messages on.
function frameMain() {
  let worker = null;
  addEventListener('message', ({ data, ports }) => {
    const port = ports[0];
    if (!port) return;
    const blob = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
    const bvh = blob(data.bvh.replaceAll(/from\s*'three'/g, `from '${data.three}'`));
    const csg = blob(data.csg.replaceAll(/from\s*'three'/g, `from '${data.three}'`).replaceAll(/from\s*'three-mesh-bvh'/g, `from '${bvh}'`));
    const rounded = blob(data.rounded.replaceAll(/from\s*'three'/g, `from '${data.three}'`));
    const utils = blob(data.utils.replaceAll(/from\s*'three'/g, `from '${data.three}'`));
    worker = new Worker(blob(`(async () => {
      const load = (name, url) => import(url).catch((err) => { throw new Error('The workshop could not load ' + name + ': ' + err.message); });
      const THREE = await load('three', '${data.three}');
      const CSG = await load('the solid tools', '${csg}'), { RoundedBoxGeometry } = await load('rounded boxes', '${rounded}');
      const BufferGeometryUtils = await load('the geometry tools', '${utils}');
      (${data.main})(THREE, CSG, { RoundedBoxGeometry, BufferGeometryUtils }, ${data.bake});
    })().catch((err) => self.postMessage({ failed: err.message }));`));
    worker.onmessage = (e) => port.postMessage(e.data, (e.data.parts ?? []).flatMap((p) => [p.position, p.normal, p.uv, p.index].filter(Boolean).map((a) => a.buffer)));
    worker.onerror = (e) => port.postMessage({ failed: e.message || 'The workshop could not start.' });
    port.onmessage = (e) => { worker.postMessage(e.data); };
  }, { once: true });
}

let bench = null;      // { frame, port, ready }
function close() { bench?.frame.remove(); bench?.port.close(); bench = null; }

async function open() {
  const addons = NPM + `three@${THREE_VERSION}/examples/jsm/`;
  const read = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('The 3D tools could not be downloaded.');
    return res.text();
  };
  const [bvh, csg, rounded, utils] = await Promise.all([LIBRARIES.bvh, LIBRARIES.csg, addons + 'geometries/RoundedBoxGeometry.js', addons + 'utils/BufferGeometryUtils.js'].map(read));
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  const policy = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net/npm/; worker-src blob: https://cdn.jsdelivr.net/npm/";
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><script>(${frameMain})()</` + 'script>';
  const loaded = new Promise((resolve) => { frame.onload = resolve; });
  document.body.append(frame);
  await loaded;
  const { port1, port2 } = new MessageChannel();
  bench = { frame, port: port1 };
  const ready = answer(port1, START_LIMIT, 'The workshop took too long to start.');
  frame.contentWindow.postMessage({ bvh, csg, rounded, utils, three: NPM + `three@${THREE_VERSION}/build/three.module.js`, main: String(workerMain), bake: String(bake) }, '*', [port2]);
  await ready;
}
function answer(port, limit, late) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { close(); reject(new Error(late)); }, limit);
    port.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.failed) { close(); reject(new Error(data.failed)); }
      else if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
  });
}

/** Motions come from code or a file, so only the expected numbers are kept. Null when there are none. */
export function cleanMotion(list) {
  if (!Array.isArray(list)) return null;
  const good = (v, most) => Number.isFinite(v) && Math.abs(v) <= most;
  const kept = list.filter((m) => ['spin', 'swing', 'slide'].includes(m?.kind) && good(m.amount, 1e5) && good(m.phase, 1e5) && m.period >= 0.05 && m.period <= 3600
    && [m.axis, m.at].every((v) => Array.isArray(v) && v.length === 3 && v.every((n) => good(n, 1e6))) && Math.hypot(...m.axis) > 0.5)
    .slice(0, MAX_MOTIONS).map(({ kind, amount, period, phase, axis, at }) => ({ kind, amount: kind === 'spin' ? Math.max(-600, Math.min(600, amount)) : amount, period, phase, axis, at }));
  return kept.length ? kept : null;
}

/** Runs code on a copy of `parts` (an empty list for a new model) and returns the new list of parts. */
let queue = Promise.resolve();
export function build(code, parts = []) {
  const job = queue.then(async () => {
    if (!bench) await open();
    const done = answer(bench.port, RUN_LIMIT, 'The code ran for too long and was stopped. Make it simpler.');
    bench.port.postMessage({ code: String(code), parts });
    const { parts: made } = await done;
    if (!made.length) throw new Error('The code left no parts. Add meshes to `model`, for example with add().');
    if (made.length > MAX_PARTS) throw new Error(`That is ${made.length} parts; the most is ${MAX_PARTS}. Merge small repeated ones.`);
    const triangles = made.reduce((sum, p) => sum + p.index.length / 3, 0);
    if (triangles > MAX_TRIANGLES) throw new Error(`That is ${Math.round(triangles)} triangles; the most is ${MAX_TRIANGLES}. Use fewer segments.`);
    for (const part of made) part.motion = cleanMotion(part.motion);
    return made;
  });
  queue = job.catch(() => {});
  return job;
}

/* ------------------------------------------------------ saved in this browser */
function shelf(mode, action) {
  return new Promise((resolve, reject) => {
    const db = indexedDB.open('hologram-desk-builds', 1);
    db.onupgradeneeded = () => db.result.createObjectStore('builds', { keyPath: 'file' });
    db.onerror = () => reject(db.error);
    db.onsuccess = () => {
      const tx = db.result.transaction('builds', mode), request = action(tx.objectStore('builds'));
      tx.oncomplete = () => { db.result.close(); resolve(request.result); };
      tx.onabort = () => { db.result.close(); reject(tx.error); };
    };
  });
}
const GONE = 'hologram-desk-deleted';                  // { file: when it was deleted }, until the PC knows
const gone = () => { try { return JSON.parse(localStorage.getItem(GONE)) ?? {}; } catch { return {}; } };
const setGone = (list) => { if (Object.keys(list).length) localStorage.setItem(GONE, JSON.stringify(list)); else localStorage.removeItem(GONE); };
export const saved = {
  all: () => shelf('readonly', (s) => s.getAll()),
  get: (file) => shelf('readonly', (s) => s.get(file)),
  put: (record) => shelf('readwrite', (s) => s.put(record)),
  remove: (file) => shelf('readwrite', (s) => s.delete(file)),
  gone,
  markGone(file, when) { const list = gone(); list[file] = when; setGone(list); },
  forgetGone(file) { const list = gone(); delete list[file]; setGone(list); },
};

/* ---------------------------------------------- one build as a file, for the PC */
const MAGIC = 0x31424448;                               // "HDB1"
const ARRAYS = [['position', Float32Array, 3], ['normal', Float32Array, 3], ['uv', Float32Array, 2], ['index', Uint32Array, 3]];
/** The start of the file, the length of a JSON header, the header, then all the arrays one after another. */
export function pack({ file, name, keepPlace, time, real, parts }) {
  const arrays = [], head = { file, name, keepPlace, time, real, parts: parts.map(({ name, visible, look, ref, motion, ...p }) => {
    const sizes = ARRAYS.map(([key]) => { if (p[key]) arrays.push(p[key]); return p[key]?.length ?? 0; });
    return { name, visible, look, ref, motion, sizes };
  }) };
  const text = new TextEncoder().encode(JSON.stringify(head)), pad = -text.length & 3;
  return new Blob([new Uint32Array([MAGIC, text.length + pad]), text, ' '.repeat(pad), ...arrays]);
}
export function unpack(buffer) {
  const [magic, length] = new Uint32Array(buffer, 0, 2);
  if (magic !== MAGIC || length > buffer.byteLength - 8) throw new Error('This is not a saved build.');
  const { parts, ...record } = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  let at = 8 + length;
  record.parts = parts.map(({ sizes, ...part }) => {
    ARRAYS.forEach(([key, Kind], i) => {
      if (!sizes[i]) { part[key] = null; return; }
      part[key] = new Kind(buffer.slice(at, at += sizes[i] * 4));
      if (part[key].length !== sizes[i]) throw new Error('This saved build is incomplete.');
    });
    part.motion = cleanMotion(part.motion);
    const count = part.position.length / 3;
    if (part.normal?.length !== part.position.length || part.index.some((n) => n >= count)) throw new Error('This saved build is damaged.');
    return part;
  });
  return record;
}

/* ------------------------------------------------------- for a 3D printer */
/** A binary STL in millimetres, standing on z = 0. parts: { position, index } with y up; scale turns their units into mm. */
export function stl(parts, scale) {
  let low = Infinity, count = 0;
  for (const { position, index } of parts) {
    for (const i of index) low = Math.min(low, position[i * 3 + 1]);
    count += index.length / 3;
  }
  const view = new DataView(new ArrayBuffer(84 + count * 50)), v = new Float32Array(9);
  view.setUint32(80, count, true);
  let at = 84;
  for (const { position, index } of parts) {
    for (let i = 0; i < index.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        const p = index[i + c] * 3;
        v[c * 3] = position[p] * scale; v[c * 3 + 1] = -position[p + 2] * scale; v[c * 3 + 2] = (position[p + 1] - low) * scale;
      }
      const ax = v[3] - v[0], ay = v[4] - v[1], az = v[5] - v[2], bx = v[6] - v[0], by = v[7] - v[1], bz = v[8] - v[2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx, long = Math.hypot(nx, ny, nz) || 1;
      view.setFloat32(at, nx / long, true); view.setFloat32(at + 4, ny / long, true); view.setFloat32(at + 8, nz / long, true);
      for (let k = 0; k < 9; k++) view.setFloat32(at + 12 + k * 4, v[k], true);
      at += 50;
    }
  }
  return new Blob([view], { type: 'model/stl' });
}
