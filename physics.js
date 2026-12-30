// Gravity for the one model on the desk: it falls, lands on the board, rests there, tips over and slides off its edge.
// One rigid body against a flat board, so no physics library is needed. `step` allocates nothing.
const GRAVITY = 9.81, FRICTION = 0.6, BOUNCE = 0.18, SLIDE = 6;
const SUBSTEPS = 4, ITERATIONS = 8, MAX_CONTACTS = 640;
const UPRIGHT = Math.cos(35 * Math.PI / 180);   // let go of straighter than this, a model lands on its base
const LOST = 1.3;                               // this far below the board, it comes back

/* Directions in which the outermost points of a model are kept. */
const DIRECTIONS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const AROUND = 300;
for (let i = 0; i < AROUND; i++) {
  const y = 1 - (2 * i + 1) / AROUND, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  DIRECTIONS.push([r * Math.cos(a), y, r * Math.sin(a)]);
}

/**
 * The outermost points of a model, in metres at size 1, and how far each one travels when it is fully exploded.
 * parts: [{ mesh, from, to }] with the matrix of each part when assembled and when exploded.
 */
export function measure(THREE, parts) {
  const K = DIRECTIONS.length, v = new THREE.Vector3();
  const best = [new Float64Array(K).fill(-Infinity), new Float64Array(K).fill(-Infinity)];
  const found = [new Float64Array(K * 6), new Float64Array(K * 6)];
  const useful = new Uint16Array(K), centre = new THREE.Vector3();
  const own = new Float64Array(K), at = new Float64Array(K * 3);
  for (const { mesh, from, to } of parts) {
    const dx = to.elements[12] - from.elements[12], dy = to.elements[13] - from.elements[13], dz = to.elements[14] - from.elements[14];
    own.fill(-Infinity);
    // Most parts are inside the others: only look in the directions where this one could stick out.
    let n = 0, radius = Infinity;
    if (mesh.isMesh && !mesh.isSkinnedMesh && !mesh.isInstancedMesh && !mesh.morphTargetInfluences?.length) {
      if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
      centre.copy(mesh.geometry.boundingSphere.center).applyMatrix4(from);
      radius = mesh.geometry.boundingSphere.radius * from.getMaxScaleOnAxis();
    }
    for (let k = 0; k < K; k++) {
      const d = DIRECTIONS[k], most = d[0] * centre.x + d[1] * centre.y + d[2] * centre.z + radius;
      if (!(most <= best[0][k] && most + d[0] * dx + d[1] * dy + d[2] * dz <= best[1][k])) useful[n++] = k;
    }
    if (!n) continue;
    const take = (k) => {
      const d = DIRECTIONS[k], reach = d[0] * v.x + d[1] * v.y + d[2] * v.z;
      if (reach > own[k]) { own[k] = reach; at[k * 3] = v.x; at[k * 3 + 1] = v.y; at[k * 3 + 2] = v.z; }
    };
    if (mesh.isInstancedMesh) {
      if (!mesh.boundingBox) mesh.computeBoundingBox();
      const { min, max } = mesh.boundingBox;
      for (let i = 0; i < 8; i++) {
        v.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(from);
        for (let u = 0; u < n; u++) take(useful[u]);
      }
    } else {
      const p = mesh.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        (mesh.isMesh ? mesh.getVertexPosition(i, v) : v.fromBufferAttribute(p, i)).applyMatrix4(from);
        for (let u = 0; u < n; u++) take(useful[u]);
      }
    }
    for (let k = 0; k < K; k++) {
      if (own[k] === -Infinity) continue;
      const d = DIRECTIONS[k], more = d[0] * dx + d[1] * dy + d[2] * dz;
      for (let e = 0; e < 2; e++) {
        if (own[k] + e * more <= best[e][k]) continue;
        best[e][k] = own[k] + e * more;
        found[e].set([at[k * 3], at[k * 3 + 1], at[k * 3 + 2], dx, dy, dz], k * 6);
      }
    }
  }
  const seen = new Set(), points = [];
  for (const list of found) {
    for (let k = 0; k < K; k++) {
      const point = Array.from(list.subarray(k * 6, k * 6 + 6)), id = point.map((n) => Math.round(n * 1e4)).join();
      if (!seen.has(id)) { seen.add(id); points.push(...point); }
    }
  }
  const box = (b) => ({ x0: -b[1], x1: b[0], y0: -b[3], y1: b[2], z0: -b[5], z1: b[4] });
  return { points: new Float64Array(points), count: points.length / 6, boxes: [box(best[0]), box(best[1])] };
}

/** pos and quat are the model's own target pose: they are read and written. onHit(speed) runs when it lands. */
export function createBody(pos, quat, onHit = () => {}) {
  let shape = null, weightless = false, mode = 'rest', upright = true, quiet = 0, above = true, gap = 0, low = 0;
  let vx = 0, vy = 0, vz = 0, wx = 0, wy = 0, wz = 0;        // speed and spin
  let cx = 0, cy = 0, cz = 0;                                // centre of mass, from the model's origin, turned
  let bx = 0, by = 0, bz = 0;                                // the same, not turned
  let ix = 1, iy = 1, iz = 1;                                // 1 / inertia, for a mass of 1
  let tx = 0, ty = 0, tz = 0;                                // result of turn()
  const base = new Float64Array(12);                         // corners under the model: an invisible stand
  const c = new Float64Array(MAX_CONTACTS * 18);             // r, normal/x/z responses, masses, impulses

  function turn(x, y, z, back) {
    const s = back ? -1 : 1, qx = quat.x * s, qy = quat.y * s, qz = quat.z * s, qw = quat.w;
    const ax = 2 * (qy * z - qz * y), ay = 2 * (qz * x - qx * z), az = 2 * (qx * y - qy * x);
    tx = x + qw * ax + qy * az - qz * ay;
    ty = y + qw * ay + qz * ax - qx * az;
    tz = z + qw * az + qx * ay - qy * ax;
  }
  /** 1/inertia applied to a turning force. */
  function respond(x, y, z) {
    turn(x, y, z, true);
    turn(tx * ix, ty * iy, tz * iz, false);
  }
  function fit(scale, explode) {
    const a = shape.boxes[0], b = shape.boxes[1], mix = (key) => (a[key] + (b[key] - a[key]) * explode) * scale;
    const x0 = mix('x0'), x1 = mix('x1'), y0 = mix('y0'), y1 = mix('y1'), z0 = mix('z0'), z1 = mix('z1');
    bx = (x0 + x1) / 2; by = y0 + (y1 - y0) * 0.4; bz = (z0 + z1) / 2;
    const least = Math.max(x1 - x0, y1 - y0, z1 - z0, 0.01) * 0.15;
    const w = Math.max(x1 - x0, least), h = Math.max(y1 - y0, least), d = Math.max(z1 - z0, least);
    ix = 12 / (h * h + d * d); iy = 12 / (w * w + d * d); iz = 12 / (w * w + h * h);
    // At least a third as wide as it is tall, so narrow models such as a motorcycle stay up.
    const half = Math.max((x1 - x0) / 2, h / 6), deep = Math.max((z1 - z0) / 2, h / 6);
    for (let i = 0; i < 4; i++) {
      base[i * 3] = bx + (i & 1 ? half : -half); base[i * 3 + 1] = y0; base[i * 3 + 2] = bz + (i & 2 ? deep : -deep);
    }
    turn(bx, by, bz, false);
    cx = tx; cy = ty; cz = tz;
  }
  const over = (board, x, z) => {
    const dx = x - board.x, dz = z - board.z;
    return Math.abs(dx * board.cos - dz * board.sin) <= board.halfW && Math.abs(dx * board.sin + dz * board.cos) <= board.halfD;
  };
  /** Turns point i of the model, or of its stand, into tx ty tz. */
  function corner(i, scale, explode) {
    const p = shape.points, k = i * 6;
    if (i < shape.count) turn((p[k] + p[k + 3] * explode) * scale, (p[k + 1] + p[k + 4] * explode) * scale, (p[k + 2] + p[k + 5] * explode) * scale, false);
    else { const b = (i - shape.count) * 3; turn(base[b], base[b + 1], base[b + 2], false); }
  }
  /** How far the lowest point is from the model's origin. */
  function lowest(scale, explode) {
    let y = Infinity;
    for (let i = 0; i < shape.count; i++) {
      corner(i, scale, explode);
      if (ty < y) y = ty;
    }
    return y;
  }

  function simulate(h, board, scale, explode) {
    let x = pos.x + cx, y = pos.y + cy, z = pos.z + cz;
    const n = shape.count + (upright ? 4 : 0);
    vy -= GRAVITY * h;
    if (upright) {                                           // straightens up on its way down
      turn(0, 1, 0, false);
      wx += -tz * 120 * h; wz += tx * 120 * h;
      const calm = Math.max(0, 1 - 20 * h);
      wx *= calm; wz *= calm;
    }
    // A model stays up while its centre of mass is over the board, also one that is wider than the board.
    const held = over(board, x, z);
    let contacts = 0, deepest = 0, impact = 0;
    for (let i = 0; i < n && contacts < MAX_CONTACTS; i++) {
      corner(i, scale, explode);
      const rx = tx - cx, ry = ty - cy, rz = tz - cz, depth = board.y - (y + ry);
      if (depth < -0.002 || !(held || over(board, x + rx, z + rz)) || (y < board.y && (!held || depth > 0.03))) continue;
      const k = contacts++ * 18;
      c[k] = rx; c[k + 1] = ry; c[k + 2] = rz;
      respond(-rz, 0, rx); c[k + 3] = tx; c[k + 4] = ty; c[k + 5] = tz; c[k + 12] = 1 / (1 - tx * rz + tz * rx);
      respond(0, rz, -ry); c[k + 6] = tx; c[k + 7] = ty; c[k + 8] = tz; c[k + 13] = 1 / (1 + ty * rz - tz * ry);
      respond(ry, -rx, 0); c[k + 9] = tx; c[k + 10] = ty; c[k + 11] = tz; c[k + 14] = 1 / (1 + tx * ry - ty * rx);
      const speed = vy + wz * rx - wx * rz;
      c[k + 15] = 0; c[k + 16] = held && speed < -0.5 ? -speed * BOUNCE : 0;
      if (-speed > impact) impact = -speed;
      if (depth > deepest) deepest = depth;
    }
    const friction = held ? FRICTION : 0;
    if (contacts && !held) {                                 // over the edge: it slides off, away from the board
      const dx = x - board.x, dz = z - board.z, lx = dx * board.cos - dz * board.sin, lz = dx * board.sin + dz * board.cos;
      const ox = Math.abs(lx) > board.halfW ? Math.sign(lx) : 0, oz = Math.abs(lz) > board.halfD ? Math.sign(lz) : 0;
      vx += (ox * board.cos + oz * board.sin) * SLIDE * h;
      vz += (oz * board.cos - ox * board.sin) * SLIDE * h;
    }
    for (let round = 0; round < ITERATIONS && contacts; round++) {
      for (let i = 0; i < contacts; i++) {
        const k = i * 18, rx = c[k], ry = c[k + 1], rz = c[k + 2];
        let j = (c[k + 16] - (vy + wz * rx - wx * rz)) * c[k + 12];
        const total = Math.max(0, c[k + 15] + j);
        j = total - c[k + 15]; c[k + 15] = total;
        vy += j; wx += c[k + 3] * j; wy += c[k + 4] * j; wz += c[k + 5] * j;
        const grip = Math.abs(j) + total * 0.5, most = friction * grip;
        j = Math.max(-most, Math.min(most, -(vx + wy * rz - wz * ry) * c[k + 13]));
        vx += j; wx += c[k + 6] * j; wy += c[k + 7] * j; wz += c[k + 8] * j;
        j = Math.max(-most, Math.min(most, -(vz + wx * ry - wy * rx) * c[k + 14]));
        vz += j; wx += c[k + 9] * j; wy += c[k + 10] * j; wz += c[k + 11] * j;
      }
    }
    const drag = Math.max(0, 1 - (contacts ? 4 : 0.6) * h);
    wx *= drag; wy *= drag; wz *= drag;
    if (contacts) { vx *= Math.max(0, 1 - 1.5 * h); vz *= Math.max(0, 1 - 1.5 * h); }
    x += vx * h; y += vy * h; z += vz * h;
    if (deepest > 0.0005) y += Math.min(deepest * 0.25, h);    // eases out of the board without a kick
    const { x: qx, y: qy, z: qz, w: qw } = quat, a = h / 2;
    let nx = qx + a * (wx * qw + wy * qz - wz * qy), ny = qy + a * (wy * qw + wz * qx - wx * qz);
    let nz = qz + a * (wz * qw + wx * qy - wy * qx), nw = qw - a * (wx * qx + wy * qy + wz * qz);
    const size = 1 / Math.hypot(nx, ny, nz, nw);
    quat.set(nx * size, ny * size, nz * size, nw * size);
    turn(bx, by, bz, false);
    cx = tx; cy = ty; cz = tz;
    pos.set(x - cx, y - cy, z - cz);
    if (impact > 0.6) onHit(impact);
    if (upright && (!over(board, x, z) || y < board.y)) upright = false;      // it is going over the edge
    const still = contacts && deepest < 0.003 && vx * vx + vy * vy + vz * vz < 0.0009 && wx * wx + wy * wy + wz * wz < 0.02;
    quiet = still ? quiet + h : 0;
  }

  const body = {
    get mode() { return mode; },
    get upright() { return upright; },
    set shape(value) { shape = value; },
    /** Without gravity a model stays in the air where it is let go. */
    set gravity(on) {
      weightless = !on;
      if (weightless && mode === 'free') mode = 'float';
      if (!weightless && mode === 'float') body.release();
    },
    float() { mode = 'float'; },
    /** Stands at its place on the board. With now, it doesn't glide there. */
    rest(now = false) { mode = 'rest'; upright = true; above = true; quiet = 0; if (now) gap = 0; else gap = NaN; },
    hold() { mode = 'held'; },
    release(x = 0, y = 0, z = 0) {
      if (weightless) { mode = 'float'; return; }
      mode = 'free'; quiet = 0;
      vx = x; vy = y; vz = z; wx = wy = wz = 0;
      turn(0, 1, 0, false);
      upright = ty > UPRIGHT;
    },
    /**
     * shown is the object on screen. board: { x, y, z, halfW, halfD, cos, sin, homeX, homeZ }, with y at its top.
     * A model that fell off comes back at homeX, homeZ.
     * Moves pos and quat, and says whether shown must copy them exactly instead of gliding there.
     */
    step(dt, shown, scale, explode, board) {
      if (!shape) return false;
      fit(scale, explode);
      if (mode === 'held' || mode === 'float') {             // neither a hand nor its size pushes it through the board
        const inside = over(board, pos.x + cx, pos.z + cz);
        if (inside && above) pos.y = Math.max(pos.y, board.y - lowest(scale, explode));
        above = !inside || pos.y + cy > board.y;
        return false;
      }
      if (mode === 'free') {
        for (let i = 0; i < SUBSTEPS; i++) simulate(dt / SUBSTEPS, board, scale, explode);
        if (quiet > 0.3) { mode = 'rest'; gap = 0; }
        else if (pos.y + cy < board.y - LOST) {              // it fell: drop it on the board again
          const yaw = Math.atan2(board.sin, board.cos) / 2;
          quat.set(0, Math.sin(yaw), 0, Math.cos(yaw));
          fit(scale, explode);
          pos.set(board.homeX, board.y - lowest(scale, explode) + 0.12, board.homeZ);
          body.release();
          above = true;
        }
        return true;
      }
      if (!over(board, pos.x + cx, pos.z + cz)) { body.release(); return true; }
      // It stays on the board while the board, its size or the explosion changes.
      low = lowest(scale, explode);
      if (Number.isNaN(gap)) gap = shown.position.y + low - board.y;
      gap *= Math.exp(-18 * dt);
      pos.y = board.y - low;
      shown.position.y = pos.y + gap;
      return false;
    },
  };
  return body;
}
