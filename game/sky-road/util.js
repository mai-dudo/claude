import * as THREE from './three.module.min.js';

/* Общие помощники: математика, шум, текстуры из canvas и сборка моделей
   из простых фигур с объединением по материалам (меньше вызовов отрисовки). */

export const TAU = Math.PI * 2;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
export const smooth = (t) => t * t * (3 - 2 * t);
export const rr = (a, b) => a + Math.random() * (b - a);
export const pick = (arr) => arr[(Math.random() * arr.length) | 0];
export const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const vh = (x, z) => { const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return h - Math.floor(h); };
/** Плавный шум значений на плоскости, 0..1 */
export function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = vh(ix, iz), b = vh(ix + 1, iz), c = vh(ix, iz + 1), d = vh(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function canvasTexture(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
export const radialTexture = (stops) => canvasTexture(128, 128, (g) => {
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [o, col] of stops) gr.addColorStop(o, col);
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
});

/** Бесшовный многооктавный шум: три канала с разными наборами октав */
export function noiseData(size, seed, chans) {
  const data = new Uint8Array(size * size * 4);
  const R = mulberry32(seed);
  const octave = (p) => {
    const L = new Float32Array(p * p);
    for (let i = 0; i < L.length; i++) L[i] = R();
    return (x, y) => {
      const fx = x * p, fy = y * p, ix = Math.floor(fx), iy = Math.floor(fy);
      const tx = smooth(fx - ix), ty = smooth(fy - iy);
      const x0 = ix % p, x1 = (ix + 1) % p, y0 = iy % p, y1 = (iy + 1) % p;
      return lerp(lerp(L[y0 * p + x0], L[y0 * p + x1], tx), lerp(L[y1 * p + x0], L[y1 * p + x1], tx), ty);
    };
  };
  const fns = chans.map((ch) => ch.map(([p, a]) => [octave(p), a]));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) {
        const f = fns[Math.min(c, fns.length - 1)];
        let v = 0, sum = 0;
        for (const [fn, a] of f) { v += fn(x / size, y / size) * a; sum += a; }
        data[o + c] = clamp(v / sum, 0, 1) * 255;
      }
      data[o + 3] = 255;
    }
  }
  return data;
}
export function dataTexture(data, size, srgb = false) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/* ---------- сборка моделей ---------- */
const KEEP = ['position', 'normal', 'uv', 'color'];
function prepare(geo, withColor) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  for (const name of Object.keys(g.attributes)) if (!KEEP.includes(name)) g.deleteAttribute(name);
  if (!g.attributes.normal) g.computeVertexNormals();
  const n = g.attributes.position.count;
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  if (withColor && !g.attributes.color) {
    const c = new Float32Array(n * 3).fill(1);
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  }
  return g;
}
export function mergeGeos(list, withColor = false) {
  let n = 0;
  for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  const col = withColor ? new Float32Array(n * 3) : null;
  let o = 0;
  for (const g of list) {
    const c = g.attributes.position.count;
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    uv.set(g.attributes.uv.array, o * 2);
    if (col) col.set(g.attributes.color.array, o * 3);
    o += c;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);

/** Набор деталей: детали одного материала потом сливаются в одну сетку */
export class Kit {
  constructor(withColor = false) { this.parts = new Map(); this.withColor = withColor; }
  add(key, geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    const m = new THREE.Matrix4().compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
    return this.addMatrix(key, geo, m);
  }
  addMatrix(key, geo, m, color) {
    const g = prepare(geo, this.withColor);
    g.applyMatrix4(m);
    if (color && this.withColor) {
      const c = g.attributes.color;
      for (let i = 0; i < c.count; i++) c.setXYZ(i, color.r, color.g, color.b);
    }
    if (!this.parts.has(key)) this.parts.set(key, []);
    this.parts.get(key).push(g);
    return this;
  }
  /** Деталь вдоль отрезка a→b: geoFn(len) строит её вдоль оси Y с центром в нуле */
  between(key, geoFn, a, b, color) {
    const d = new THREE.Vector3().subVectors(b, a);
    const len = d.length();
    _q.setFromUnitVectors(_Y, d.normalize());
    const m = new THREE.Matrix4().compose(_p.addVectors(a, b).multiplyScalar(0.5), _q, _s.set(1, 1, 1));
    return this.addMatrix(key, geoFn(len), m, color);
  }
  geometry(key) { return mergeGeos(this.parts.get(key), this.withColor); }
  build(parent, mats, { cast = true, receive = false } = {}) {
    const meshes = {};
    for (const [key, list] of this.parts) {
      const mesh = new THREE.Mesh(mergeGeos(list, this.withColor), mats[key]);
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
      parent.add(mesh);
      meshes[key] = mesh;
    }
    this.parts.clear();
    return meshes;
  }
}

export function setBetween(mesh, a, b) {
  mesh.position.addVectors(a, b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(_Y, _p.subVectors(b, a).normalize());
}

/** Склеивает совпадающие вершины и пересчитывает гладкие нормали */
export function mergeVerts(geo, tol = 1e-4) {
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  const map = new Map(), old = geo.index ? geo.index.array : null;
  const n = pos.count, remap = new Uint32Array(n), P = [], UVs = [];
  for (let i = 0; i < n; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const key = `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
    let j = map.get(key);
    if (j === undefined) { j = P.length / 3; map.set(key, j); P.push(x, y, z); if (uv) UVs.push(uv.getX(i), uv.getY(i)); }
    remap[i] = j;
  }
  const count = old ? old.length : n, index = new Array(count);
  for (let k = 0; k < count; k++) index[k] = remap[old ? old[k] : k];
  geo.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(UVs, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
