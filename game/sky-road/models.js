import * as THREE from './three.module.min.js';
import { TAU, Kit, V, mulberry32, vnoise, canvasTexture, hash, clamp, smooth, lerp, setBetween } from './util.js';

/* Модели игры собраны в коде из десятков простых фигур: так мотоцикл, гонщик,
   машины и деревья не зависят от чужих файлов и весят ноль байт.
   Детали одного материала сливаются, чтобы видеокарте было легче. */

const std = (o) => new THREE.MeshStandardMaterial(o);
const phys = (o) => new THREE.MeshPhysicalMaterial(o);
const capsule = (r, len, cap = 6, rad = 14) => new THREE.CapsuleGeometry(r, Math.max(0.001, len), cap, rad);
const cylX = (r, len, seg = 20) => new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2);
const cylZ = (r1, r2, len, seg = 20) => new THREE.CylinderGeometry(r1, r2, len, seg).rotateX(Math.PI / 2);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const sphere = (seg = 18, rings = 12) => new THREE.SphereGeometry(1, seg, rings);
const tube = (pts, r, seg = 24, rad = 10) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, rad, false);

/** Профиль сбоку (z вперёд, y вверх), выдавленный поперёк по X и отцентрованный */
export function sideExtrude(pts, width, bevel = 0.02, smoothOutline = true) {
  const sh = new THREE.Shape();
  sh.moveTo(pts[0][0], pts[0][1]);
  if (smoothOutline) sh.splineThru(pts.slice(1).concat([pts[0]]).map(([a, b]) => new THREE.Vector2(a, b)));
  else for (const [a, b] of pts.slice(1)) sh.lineTo(a, b);
  const depth = Math.max(0.001, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 28, steps: 1 });
  g.rotateY(-Math.PI / 2);
  g.translate(depth / 2, 0, 0);
  return g;
}

/* =====================================================================
   Материалы мотоцикла и гонщика
   ===================================================================== */
const helmetTex = canvasTexture(512, 256, (g, w, h) => {
  g.fillStyle = '#f2eee6'; g.fillRect(0, 0, w, h);
  const stripe = (u, len, col, wd) => { g.fillStyle = col; g.fillRect(u * w - wd / 2, 0, wd, h * len); };
  stripe(0.25, 0.31, '#15838a', 34); stripe(0.75, 0.66, '#15838a', 34);
  stripe(0.25, 0.31, '#e0523b', 9); stripe(0.75, 0.66, '#e0523b', 9);
  g.fillStyle = '#24262d'; g.fillRect(0, h * 0.86, w, h * 0.14);
});

export const M = {
  paint: phys({ color: '#15838a', metalness: 0.4, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05, side: THREE.DoubleSide }),
  cream: phys({ color: '#efe4cf', metalness: 0.05, roughness: 0.34, clearcoat: 0.8, clearcoatRoughness: 0.08 }),
  black: std({ color: '#16171b', roughness: 0.48, metalness: 0.25, side: THREE.DoubleSide }),
  graphite: std({ color: '#3a3d45', roughness: 0.36, metalness: 0.8, side: THREE.DoubleSide }),
  steel: std({ color: '#dfe3e8', roughness: 0.14, metalness: 1 }),
  gold: std({ color: '#d4a24a', roughness: 0.26, metalness: 1 }),
  rubber: std({ color: '#121214', roughness: 0.88 }),
  leather: std({ color: '#2c2521', roughness: 0.6 }),
  indicator: std({ color: '#f08a18', roughness: 0.35, emissive: '#f08a18', emissiveIntensity: 0.2 }),
  head: std({ color: '#0d0d0d', emissive: '#fff2d6', emissiveIntensity: 6 }),
  tail: std({ color: '#1a0000', emissive: '#ff2424', emissiveIntensity: 3 }),
  jacket: std({ color: '#e0523b', roughness: 0.55 }),
  jacketDark: std({ color: '#24262d', roughness: 0.5 }),
  pants: std({ color: '#2a3145', roughness: 0.8 }),
  boot: std({ color: '#141416', roughness: 0.4, metalness: 0.15 }),
  helmet: phys({ map: helmetTex, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.04 }),
  visor: std({ color: '#151a26', roughness: 0.04, metalness: 1 }),
  flame: new THREE.MeshBasicMaterial({ color: '#8fe8ff', transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
};

/* =====================================================================
   Мотоцикл
   ===================================================================== */
function tireGeo(R, w) {
  const pts = [];
  const r0 = R - 0.09;
  for (let i = 0; i <= 16; i++) {
    const a = -Math.PI / 2 + (i / 16) * Math.PI;
    const ca = Math.cos(a), sa = Math.sin(a);
    pts.push(new THREE.Vector2(r0 + (R - r0) * Math.pow(Math.max(ca, 0), 0.55), (w / 2) * Math.sign(sa) * Math.pow(Math.abs(sa), 0.85)));
  }
  return new THREE.LatheGeometry(pts, 56).rotateZ(Math.PI / 2);
}
function buildWheel(front) {
  const g = new THREE.Group(), kit = new Kit();
  const w = front ? 0.12 : 0.16;
  kit.add('rubber', tireGeo(0.33, w));
  kit.add('graphite', new THREE.CylinderGeometry(0.242, 0.242, w * 0.78, 44, 1, true).rotateZ(Math.PI / 2));
  for (const x of [-w * 0.39, w * 0.39]) kit.add('steel', new THREE.TorusGeometry(0.244, 0.007, 6, 48).rotateY(Math.PI / 2), x, 0, 0);
  for (let k = 0; k < 5; k++) {
    for (const sg of [-1, 1]) {
      const a = (k / 5) * TAU + sg * 0.13;
      kit.add('graphite', box(0.018, 0.2, 0.026), 0, Math.cos(a) * 0.137, Math.sin(a) * 0.137, a, 0, 0);
    }
  }
  kit.add('graphite', cylX(0.048, w * 0.95, 16));
  const discs = front ? [w * 0.5 + 0.014, -(w * 0.5 + 0.014)] : [w * 0.5 + 0.012];
  for (const x of discs) { kit.add('steel', cylX(0.152, 0.006, 40), x, 0, 0); kit.add('graphite', cylX(0.07, 0.012, 20), x, 0, 0); }
  if (!front) kit.add('black', cylX(0.105, 0.012, 30), -(w * 0.5 + 0.012), 0, 0);
  kit.build(g, M);
  return g;
}

const RAKE = Math.atan2(0.24, 0.65);
const GRIP_LOCAL = [V(0.335, 0.135, -0.025), V(-0.335, 0.135, -0.025)];

function buildFork() {
  const base = new THREE.Group();
  base.position.set(0, 0.98, 0.5);
  base.rotation.x = -RAKE;
  const steer = new THREE.Group();
  base.add(steer);
  const kit = new Kit();
  const AX = -0.693;
  for (const x of [-0.085, 0.085]) {
    kit.add('gold', new THREE.CylinderGeometry(0.026, 0.026, 0.38, 16), x, -0.07, 0);
    kit.add('graphite', new THREE.CylinderGeometry(0.035, 0.03, 0.47, 16), x, -0.46, 0);
    kit.add('gold', box(0.05, 0.1, 0.1), x * 1.05, AX + 0.11, -0.085);
  }
  kit.add('graphite', box(0.27, 0.035, 0.09), 0, 0.1, -0.01);
  kit.add('graphite', box(0.27, 0.04, 0.08), 0, -0.13, -0.01);
  kit.add('black', tube([V(-0.36, 0.145, -0.035), V(-0.2, 0.12, 0), V(0, 0.11, 0.01), V(0.2, 0.12, 0), V(0.36, 0.145, -0.035)], 0.013, 28, 8));
  for (const s of [-1, 1]) {
    kit.add('rubber', cylX(0.02, 0.11, 14), s * 0.33, 0.137, -0.025);
    kit.add('steel', box(0.13, 0.008, 0.02), s * 0.3, 0.125, 0.06, 0, s * 0.2, 0);
    kit.add('black', tube([V(s * 0.24, 0.14, 0), V(s * 0.28, 0.24, 0.02), V(s * 0.31, 0.31, 0.04)], 0.007, 10, 6));
    kit.add('black', sphere(16, 10), s * 0.32, 0.325, 0.045, 0, 0, 0, 0.06, 0.038, 0.022);
    kit.add('steel', cylZ(0.034, 0.034, 0.004, 18), s * 0.32, 0.325, 0.022, 0, 0, 0, 1.4, 0.85, 1);
  }
  // фара и обтекатель
  kit.add('black', cylZ(0.1, 0.094, 0.13, 28), 0, -0.075, 0.14);
  kit.add('head', cylZ(0.088, 0.088, 0.012, 28), 0, -0.075, 0.207);
  kit.add('steel', new THREE.TorusGeometry(0.093, 0.008, 8, 32), 0, -0.075, 0.209);
  kit.add('paint', new THREE.CylinderGeometry(0.17, 0.17, 0.2, 28, 1, true, -0.7, 1.4), 0, 0.05, 0.0, -0.32, 0, 0);
  // крыло над передним колесом
  kit.add('paint', new THREE.CylinderGeometry(0.37, 0.37, 0.125, 36, 1, true, 0.25, 1.45).rotateZ(Math.PI / 2), 0, AX, 0);
  kit.build(steer, M);
  const wheel = buildWheel(true);
  wheel.position.set(0, AX, 0);
  steer.add(wheel);
  return { base, steer, wheel };
}

function buildBody(lean) {
  const kit = new Kit();
  // двигатель: картер, два цилиндра с рёбрами, золотые крышки клапанов
  kit.add('graphite', sideExtrude([[-0.24, 0.3], [0.17, 0.29], [0.27, 0.42], [0.22, 0.6], [-0.06, 0.66], [-0.26, 0.55]], 0.3, 0.025));
  const tilt = 0.42, cdir = V(0, Math.cos(tilt), Math.sin(tilt));
  for (const x of [-0.075, 0.075]) {
    const b = V(x, 0.6, 0.12);
    for (let f = 0; f < 6; f++) {
      const p = b.clone().addScaledVector(cdir, 0.03 + f * 0.034);
      kit.add('graphite', new THREE.CylinderGeometry(0.086, 0.086, 0.011, 22), p.x, p.y, p.z, tilt, 0, 0);
    }
    const c = b.clone().addScaledVector(cdir, 0.11);
    kit.add('black', new THREE.CylinderGeometry(0.06, 0.06, 0.22, 16), c.x, c.y, c.z, tilt, 0, 0);
    const h = b.clone().addScaledVector(cdir, 0.235);
    kit.add('black', box(0.13, 0.065, 0.13), h.x, h.y, h.z, tilt, 0, 0);
    const v = b.clone().addScaledVector(cdir, 0.28);
    kit.add('gold', box(0.112, 0.032, 0.112), v.x, v.y, v.z, tilt, 0, 0);
    kit.add('steel', tube([V(x, 0.8, 0.29), V(x * 0.8, 0.6, 0.38), V(x * 0.5, 0.38, 0.33), V(-0.08, 0.28, 0.12), V(-0.15, 0.33, -0.15), V(-0.175, 0.44, -0.36)], 0.022, 44, 10));
  }
  // глушитель справа, задранный назад
  kit.add('steel', cylZ(0.06, 0.07, 0.44, 26), -0.18, 0.52, -0.56, 0.2, 0, 0);
  kit.add('black', cylZ(0.042, 0.042, 0.03, 20), -0.18, 0.564, -0.777, 0.2, 0, 0);
  // рама и маятник
  for (const s of [-1, 1]) {
    kit.add('graphite', tube([V(s * 0.06, 0.98, 0.47), V(s * 0.14, 0.9, 0.28), V(s * 0.15, 0.72, 0.02), V(s * 0.12, 0.52, -0.12)], 0.024, 26, 10));
    kit.add('graphite', tube([V(s * 0.13, 0.74, -0.04), V(s * 0.1, 0.84, -0.4), V(s * 0.075, 0.9, -0.78)], 0.014, 20, 8));
    kit.between('graphite', (len) => box(0.04, len, 0.075), V(s * 0.1, 0.5, -0.12), V(s * 0.1, 0.335, -0.72));
    kit.add('steel', cylX(0.014, 0.1, 10), s * 0.2, 0.46, -0.16);
  }
  kit.add('graphite', new THREE.CylinderGeometry(0.042, 0.042, 0.2, 18), 0, 0.96, 0.5, -RAKE, 0, 0);
  kit.add('graphite', cylX(0.04, 0.26, 16), 0, 0.5, -0.12);
  kit.add('gold', box(0.05, 0.085, 0.1), 0.095, 0.4, -0.79);
  // амортизатор с пружиной
  const sa = V(0, 0.47, -0.4), sb = V(0, 0.8, -0.26);
  kit.between('steel', (len) => new THREE.CylinderGeometry(0.016, 0.016, len, 10), sa, sb);
  const ax = sb.clone().sub(sa), L = ax.length();
  ax.normalize();
  const p1 = V(1, 0, 0), p2 = new THREE.Vector3().crossVectors(ax, p1).normalize();
  const spring = [];
  for (let i = 0; i <= 120; i++) {
    const t = i / 120, ang = t * 7 * TAU;
    spring.push(sa.clone().addScaledVector(ax, L * (0.14 + t * 0.7)).addScaledVector(p1, Math.cos(ang) * 0.034).addScaledVector(p2, Math.sin(ang) * 0.034));
  }
  kit.add('gold', tube(spring, 0.0065, 200, 6));
  // цепь
  kit.between('black', (len) => box(0.014, len, 0.012), V(-0.092, 0.46, -0.08), V(-0.092, 0.435, -0.72));
  kit.between('black', (len) => box(0.014, len, 0.012), V(-0.092, 0.38, -0.08), V(-0.092, 0.225, -0.72));
  // бак с двойной полосой
  const tankM = new THREE.Matrix4().compose(V(0, 1.0, 0.16), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.14, 0, 0)), V(0.2, 0.14, 0.3));
  kit.addMatrix('paint', new THREE.SphereGeometry(1, 44, 26), tankM);
  for (const t0 of [Math.PI / 2 - 0.2, Math.PI / 2 + 0.12]) {
    kit.addMatrix('cream', new THREE.SphereGeometry(1.012, 48, 2, Math.PI / 2 + 0.15, Math.PI - 0.3, t0, 0.08).rotateZ(Math.PI / 2), tankM);
  }
  kit.add('steel', new THREE.CylinderGeometry(0.035, 0.035, 0.012, 20), 0, 1.137, 0.12, -0.14, 0, 0);
  for (const s of [-1, 1]) kit.add('black', sphere(16, 12), s * 0.165, 0.97, 0.02, 0, 0, 0, 0.03, 0.06, 0.09);
  // светлые щитки по бокам бака, сиденье, хвост
  kit.add('cream', sideExtrude([[0.36, 0.95], [0.26, 0.72], [0.08, 0.7], [0.04, 0.82], [0.16, 0.98]], 0.405, 0.02));
  kit.add('leather', sideExtrude([[0.0, 0.9], [-0.2, 0.92], [-0.4, 0.93], [-0.52, 0.98], [-0.66, 1.02], [-0.8, 1.02], [-0.82, 0.96], [-0.7, 0.9], [-0.3, 0.86], [-0.02, 0.85]], 0.27, 0.03));
  kit.add('paint', sideExtrude([[-0.55, 0.88], [-0.75, 0.93], [-0.98, 0.98], [-1.02, 1.0], [-0.96, 1.02], [-0.7, 1.0], [-0.55, 0.97]], 0.21, 0.02));
  kit.add('paint', sideExtrude([[-0.12, 0.72], [-0.46, 0.8], [-0.5, 0.88], [-0.1, 0.88]], 0.24, 0.015));
  kit.add('tail', box(0.15, 0.03, 0.03), 0, 0.995, -1.012);
  kit.add('black', box(0.05, 0.12, 0.03), 0, 0.9, -0.97, 0.3, 0, 0);
  kit.add('cream', box(0.17, 0.11, 0.008), 0, 0.84, -1.0, 0.25, 0, 0);
  for (const s of [-1, 1]) kit.add('indicator', sphere(10, 8), s * 0.11, 0.92, -0.97, 0, 0, 0, 0.022, 0.018, 0.032);
  kit.add('black', new THREE.CylinderGeometry(0.37, 0.37, 0.14, 30, 1, true, 0.6, 1.3).rotateZ(Math.PI / 2), 0, 0.33, -0.72);
  kit.build(lean, M);
}

/* =====================================================================
   Гонщик: ноги неподвижны, корпус наклоняется, руки держат руль (IK)
   ===================================================================== */
function buildRider(lean) {
  const root = new THREE.Group();
  lean.add(root);
  const legs = new Kit();
  for (const s of [-1, 1]) {
    const hip = V(s * 0.11, 0.99, -0.29), knee = V(s * 0.215, 0.9, 0.07), ankle = V(s * 0.205, 0.53, -0.12);
    legs.between('pants', (len) => capsule(0.075, len), hip, knee);
    legs.between('pants', (len) => capsule(0.058, len), knee, ankle);
    legs.add('boot', sphere(14, 10), s * 0.272, 0.885, 0.075, 0, 0, 0, 0.03, 0.045, 0.05);
    legs.between('boot', (len) => capsule(0.06, len), V(s * 0.205, 0.62, -0.12), V(s * 0.205, 0.5, -0.135));
    legs.between('boot', (len) => capsule(0.052, len), V(s * 0.205, 0.49, -0.16), V(s * 0.2, 0.465, 0.06));
  }
  legs.add('pants', sphere(22, 14), 0, 0.99, -0.31, 0, 0, 0, 0.165, 0.115, 0.155);
  legs.build(root, M);

  const upper = new THREE.Group();
  upper.position.set(0, 1.0, -0.3);
  root.add(upper);
  const ub = new Kit();
  const tA = V(0, 0.05, 0), tB = V(0, 0.36, 0.25);
  const dir = tB.clone().sub(tA), tl = dir.length();
  dir.normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir);
  ub.addMatrix('jacket', capsule(0.15, tl, 8, 20), new THREE.Matrix4().compose(tA.clone().add(tB).multiplyScalar(0.5), q, V(1.28, 1, 0.84)));
  ub.between('jacket', (len) => capsule(0.085, len), V(-0.15, 0.37, 0.23), V(0.15, 0.37, 0.23));
  for (const s of [-1, 1]) {
    ub.add('jacketDark', sphere(16, 12), s * 0.2, 0.39, 0.22, 0, 0, 0, 0.072, 0.056, 0.076);
    ub.between('jacketDark', (len) => capsule(0.02, len), V(s * 0.188, 0.08, 0.02), V(s * 0.188, 0.33, 0.21));
  }
  const back = V(0, 0.62, -0.78).normalize();
  ub.addMatrix('jacket', sphere(22, 14), new THREE.Matrix4().compose(V(0, 0.205, 0.125).addScaledVector(back, 0.1), q, V(0.13, 0.17, 0.05)));
  ub.add('jacketDark', new THREE.TorusGeometry(0.07, 0.025, 8, 22), 0, 0.43, 0.29, Math.PI / 2 - 0.7, 0, 0);
  ub.between('jacketDark', (len) => capsule(0.05, len), V(0, 0.4, 0.27), V(0, 0.47, 0.32));
  ub.build(upper, M);

  const head = new THREE.Group();
  head.position.set(0, 0.46, 0.31);
  upper.add(head);
  const hk = new Kit();
  hk.add('helmet', new THREE.SphereGeometry(0.155, 40, 28), 0, 0.1, 0.03, 0, 0, 0, 0.96, 1.0, 1.1);
  hk.add('visor', new THREE.SphereGeometry(0.1585, 32, 12, Math.PI / 2 - 0.95, 1.9, 1.05, 0.62), 0, 0.1, 0.03, 0, 0, 0, 0.96, 1.0, 1.1);
  hk.add('jacketDark', box(0.06, 0.03, 0.03), 0, 0.0, 0.18);
  hk.add('jacketDark', box(0.1, 0.02, 0.07), 0, 0.2, -0.13, 0.35, 0, 0);
  hk.build(head, M);

  const arms = [];
  for (const s of [-1, 1]) {
    const parts = {
      upperArm: new THREE.Mesh(capsule(0.056, 0.26), M.jacket),
      fore: new THREE.Mesh(capsule(0.05, 0.25), M.jacket),
      elbow: new THREE.Mesh(new THREE.SphereGeometry(0.058, 14, 10), M.jacketDark),
      glove: new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), M.boot),
      cuff: new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.056, 0.06, 14), M.jacketDark),
    };
    parts.glove.scale.set(0.05, 0.044, 0.078);
    for (const m of Object.values(parts)) { m.castShadow = true; root.add(m); }
    arms.push({ s, ...parts, shoulder: V(s * 0.2, 0.37, 0.22) });
  }
  return { root, upper, head, arms };
}

const _sh = new THREE.Vector3(), _el = new THREE.Vector3(), _wr = new THREE.Vector3(), _d = new THREE.Vector3(), _pl = new THREE.Vector3(), _gr = new THREE.Vector3();
function solveArm(A, grip) {
  const a = 0.3, b = 0.29;
  _d.subVectors(grip, _sh);
  let L = _d.length();
  L = clamp(L, Math.abs(a - b) + 0.01, a + b - 0.005);
  _d.normalize();
  const cosA = clamp((a * a + L * L - b * b) / (2 * a * L), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
  _pl.set(A.s * 0.75, -0.55, -0.35);
  _pl.addScaledVector(_d, -_pl.dot(_d)).normalize();
  _el.copy(_sh).addScaledVector(_d, a * cosA).addScaledVector(_pl, a * sinA);
  _wr.copy(grip).addScaledVector(_d.subVectors(grip, _el).normalize(), -0.05);
  setBetween(A.upperArm, _sh, _el);
  setBetween(A.fore, _el, _wr);
  A.elbow.position.copy(_el);
  A.cuff.position.copy(_wr);
  A.cuff.quaternion.copy(A.fore.quaternion);
  A.glove.position.copy(grip);
  A.glove.quaternion.copy(A.fore.quaternion);
  A.glove.rotateX(Math.PI / 2);
}

export function createBike() {
  const root = new THREE.Group();
  const lean = new THREE.Group();
  root.add(lean);
  buildBody(lean);
  const rear = buildWheel(false);
  rear.position.set(0, 0.33, -0.72);
  lean.add(rear);
  const fork = buildFork();
  lean.add(fork.base);
  const rider = buildRider(lean);
  // пламя из глушителя при ускорении
  const flameGeo = new THREE.ConeGeometry(0.055, 0.55, 14, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.27);
  const flame = new THREE.Mesh(flameGeo, M.flame);
  flame.position.set(-0.18, 0.566, -0.79);
  flame.rotation.x = 0.2;
  flame.visible = false;
  lean.add(flame);

  const grip = [new THREE.Vector3(), new THREE.Vector3()];
  return {
    root, lean, flame,
    update(dt, st) {
      // st: { spin, lean, steer, tuck, brake, boost, time }
      rear.rotation.x = st.spin;
      fork.wheel.rotation.x = st.spin;
      lean.rotation.z = st.lean;
      fork.steer.rotation.y = clamp(-st.steer * 0.09 + st.lean * 0.05, -0.2, 0.2);
      rider.root.position.x = -st.lean * 0.07;
      rider.root.rotation.z = st.lean * 0.12;
      rider.upper.rotation.x = st.tuck * 0.2;
      rider.upper.position.y = 1.0 - st.tuck * 0.025;
      rider.head.rotation.set(-st.tuck * 0.32, st.steer * 0.12, -st.lean * 0.55);
      M.tail.emissiveIntensity = st.brake ? 9 : 3;
      flame.visible = st.boost > 0.4;
      if (flame.visible) { const f = 0.75 + Math.random() * 0.5; flame.scale.set(f, f, 0.8 + Math.random() * 0.7); }
      // руки тянутся к грипсам
      fork.base.updateMatrix();
      fork.steer.updateMatrix();
      rider.root.updateMatrix();
      rider.upper.updateMatrix();
      for (let i = 0; i < 2; i++) {
        const A = rider.arms[i];
        grip[i].copy(GRIP_LOCAL[A.s > 0 ? 0 : 1]).applyMatrix4(fork.steer.matrix).applyMatrix4(fork.base.matrix);
        // координаты руля → в систему гонщика (у неё свой сдвиг при перевесе)
        _gr.copy(grip[i]).sub(rider.root.position);
        _gr.applyAxisAngle(_Z, -rider.root.rotation.z);
        _sh.copy(A.shoulder).applyMatrix4(rider.upper.matrix);
        solveArm(A, _gr);
      }
    },
  };
}
const _Z = new THREE.Vector3(0, 0, 1);

/* =====================================================================
   Препятствия и находки
   ===================================================================== */
export const MO = {
  cone: std({ color: '#ff6a1f', roughness: 0.5 }),
  coneBand: std({ color: '#f3f1ea', roughness: 0.25, emissive: '#ffffff', emissiveIntensity: 0 }),
  base: std({ color: '#1d1e22', roughness: 0.8 }),
  red: phys({ color: '#d33a2f', roughness: 0.42, clearcoat: 0.4 }),
  white: phys({ color: '#ecebe6', roughness: 0.42, clearcoat: 0.4 }),
  beacon: std({ color: '#331a00', emissive: '#ffa51f', emissiveIntensity: 4 }),
  rock: std({ vertexColors: true, roughness: 0.93 }),
  bark: std({ color: '#5b4231', roughness: 0.95 }),
  wood: std({ color: '#b48d62', roughness: 0.85 }),
  needles: std({ color: '#2e4a36', roughness: 0.9 }),
  glass: std({ color: '#141b28', roughness: 0.06, metalness: 0.9 }),
  tyre: std({ color: '#151517', roughness: 0.9 }),
  rim: std({ color: '#a8aeb6', roughness: 0.3, metalness: 1 }),
  carHead: std({ color: '#111', emissive: '#fff4dd', emissiveIntensity: 1.5 }),
  carTail: std({ color: '#200', emissive: '#ff1f1f', emissiveIntensity: 2.5 }),
  trim: std({ color: '#202228', roughness: 0.55, metalness: 0.3 }),
  orb: std({ color: '#0a2a30', emissive: '#59f0ff', emissiveIntensity: 3.2, roughness: 0.2 }),
  orbCore: std({ color: '#ffffff', emissive: '#e8ffff', emissiveIntensity: 5 }),
  heart: std({ color: '#300', emissive: '#ff5548', emissiveIntensity: 3 }),
};
const CAR_PAINTS = ['#e9d8a6', '#94d2bd', '#ee9b00', '#5b6ee1', '#e5e7ea', '#c8553d', '#2f4b6e', '#7a2e3a']
  .map((c) => phys({ color: c, metalness: 0.5, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05 }));

export function makeCones() {
  const g = new THREE.Group(), kit = new Kit();
  const prof = [[0.0, 0.74], [0.02, 0.74], [0.032, 0.72], [0.15, 0.12], [0.172, 0.07], [0.172, 0.05]].map(([a, b]) => new THREE.Vector2(a, b));
  for (const x of [-0.95, 0, 0.95]) {
    const px = x + (Math.random() - 0.5) * 0.2, rz = (Math.random() - 0.5) * 0.08;
    kit.add('cone', new THREE.LatheGeometry(prof, 24), px, 0, 0, 0, 0, rz);
    kit.add('coneBand', new THREE.LatheGeometry([new THREE.Vector2(0.113, 0.33), new THREE.Vector2(0.087, 0.46)], 24), px, 0, 0, 0, 0, rz);
    kit.add('base', box(0.42, 0.05, 0.42), px, 0.025, 0, 0, Math.random(), 0);
  }
  kit.build(g, MO);
  return g;
}

const JERSEY = [[-0.3, 0], [0.3, 0], [0.3, 0.06], [0.13, 0.24], [0.1, 0.82], [-0.1, 0.82], [-0.13, 0.24], [-0.3, 0.06]];
export function makeBarrier() {
  const g = new THREE.Group(), kit = new Kit();
  kit.add('red', sideExtrude(JERSEY, 1.56, 0.03, false), -0.79, 0, 0);
  kit.add('white', sideExtrude(JERSEY, 1.56, 0.03, false), 0.79, 0, 0);
  kit.add('base', new THREE.CylinderGeometry(0.05, 0.06, 0.06, 14), 0.79, 0.85, 0);
  kit.add('beacon', new THREE.SphereGeometry(0.075, 16, 10, 0, TAU, 0, Math.PI / 2), 0.79, 0.88, 0);
  kit.build(g, MO);
  return g;
}

const rockGeos = [1, 2, 3].map((v) => {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const p = geo.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c1 = new THREE.Color('#8a817b'), c2 = new THREE.Color('#5f5963'), moss = new THREE.Color('#7d8a46'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = vnoise(x * 2.1 + v * 7, z * 2.1 + y * 1.7) * 0.6 + vnoise(x * 5 + 3, y * 5 + z * 2) * 0.4;
    const k = 0.72 + n * 0.5;
    p.setXYZ(i, x * k * 1.05, y * k * 0.78, z * k);
    c.copy(c1).lerp(c2, vnoise(x * 4 + v, z * 4)).lerp(moss, smooth(clamp((y - 0.35) * 2.5, 0, 1)) * 0.45);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
});
export function makeRock() {
  const g = new THREE.Group();
  const a = new THREE.Mesh(rockGeos[(Math.random() * 3) | 0], MO.rock);
  a.scale.setScalar(0.95); a.position.y = 0.5; a.rotation.y = Math.random() * TAU;
  g.add(a);
  for (let i = 0; i < 3; i++) {
    const b = new THREE.Mesh(rockGeos[i], MO.rock);
    b.scale.setScalar(0.14 + Math.random() * 0.18);
    b.position.set((Math.random() - 0.5) * 2.2, 0.08, 0.6 + Math.random() * 0.8);
    g.add(b);
  }
  g.traverse((m) => { if (m.isMesh) m.castShadow = true; });
  return g;
}

export function makeLog() {
  const g = new THREE.Group(), kit = new Kit();
  kit.add('bark', new THREE.CylinderGeometry(0.26, 0.32, 3.5, 14).rotateZ(Math.PI / 2), 0, 0.3, 0, 0, 0.12, 0);
  kit.add('wood', new THREE.CylinderGeometry(0.3, 0.3, 0.02, 14).rotateZ(Math.PI / 2), -1.75, 0.31, -0.2, 0, 0.12, 0);
  for (const [x, a] of [[-0.6, 0.9], [0.3, -1.1], [0.9, 0.6]]) kit.add('bark', new THREE.CylinderGeometry(0.04, 0.07, 0.6, 7), x, 0.55, 0.05, a * 0.4, 0, a);
  for (const [x, s] of [[1.45, 1], [1.9, 0.8]]) kit.add('needles', new THREE.ConeGeometry(0.75 * s, 1.5 * s, 8).rotateZ(-Math.PI / 2), x, 0.6, -0.12, 0, 0.12, 0);
  kit.build(g, MO);
  return g;
}

export function makeCar() {
  const g = new THREE.Group(), kit = new Kit();
  const paint = CAR_PAINTS[(Math.random() * CAR_PAINTS.length) | 0];
  const mats = { ...MO, paint };
  const sh = new THREE.Shape();
  sh.moveTo(-2.03, 0.34);
  sh.lineTo(1.98, 0.34);
  sh.lineTo(2.06, 0.62);
  sh.quadraticCurveTo(2.04, 0.84, 1.6, 0.9);
  sh.lineTo(0.78, 0.99);
  sh.lineTo(0.06, 1.42);
  sh.lineTo(-1.35, 1.45);
  sh.quadraticCurveTo(-1.8, 1.4, -1.95, 1.08);
  sh.lineTo(-2.07, 0.92);
  sh.lineTo(-2.03, 0.34);
  const body = new THREE.ExtrudeGeometry(sh, { depth: 1.66, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 3, curveSegments: 12 });
  body.rotateY(-Math.PI / 2);
  body.translate(0.83, 0, 0);
  kit.add('paint', body);
  // стёкла: боковые, лобовое и заднее
  const side = new THREE.Shape();
  side.moveTo(0.7, 1.03); side.lineTo(0.08, 1.38); side.lineTo(-1.3, 1.4); side.lineTo(-1.82, 1.07); side.lineTo(0.7, 1.03);
  for (const s of [-1, 1]) {
    const sg = new THREE.ShapeGeometry(side);
    sg.rotateY(s > 0 ? -Math.PI / 2 : Math.PI / 2);
    kit.add('glass', sg, s * 0.9, 0, 0);
  }
  const wsDir = V(0, 1.42 - 0.99, 0.06 - 0.78), wsLen = wsDir.length();
  kit.add('glass', new THREE.PlaneGeometry(1.5, wsLen * 0.92), 0, (0.99 + 1.42) / 2 + 0.012, (0.78 + 0.06) / 2 + 0.02, -Math.atan2(-wsDir.z, wsDir.y) - Math.PI / 2 + Math.PI, 0, 0);
  kit.add('glass', new THREE.PlaneGeometry(1.4, 0.5), 0, 1.25, -1.9, -0.62 + Math.PI, 0, 0);
  for (const sx of [-0.86, 0.86]) {
    for (const z of [-1.32, 1.3]) {
      kit.add('tyre', cylX(0.33, 0.24, 20), sx, 0.33, z);
      kit.add('rim', cylX(0.2, 0.25, 16), sx, 0.33, z);
    }
  }
  kit.add('trim', box(1.8, 0.16, 0.12), 0, 0.42, 2.03);
  kit.add('trim', box(1.8, 0.16, 0.12), 0, 0.42, -2.06);
  for (const s of [-1, 1]) {
    kit.add('carTail', box(0.36, 0.13, 0.04), s * 0.66, 0.86, -2.09);
    kit.add('carHead', box(0.34, 0.11, 0.04), s * 0.62, 0.72, 2.08);
  }
  kit.build(g, mats);
  return g;
}

const heartShape = (() => {
  const s = new THREE.Shape();
  s.moveTo(0, -0.35);
  s.bezierCurveTo(-0.15, -0.2, -0.45, -0.05, -0.45, 0.16);
  s.bezierCurveTo(-0.45, 0.36, -0.28, 0.45, -0.15, 0.45);
  s.bezierCurveTo(-0.05, 0.45, 0, 0.38, 0, 0.3);
  s.bezierCurveTo(0, 0.38, 0.05, 0.45, 0.15, 0.45);
  s.bezierCurveTo(0.28, 0.45, 0.45, 0.36, 0.45, 0.16);
  s.bezierCurveTo(0.45, -0.05, 0.15, -0.2, 0, -0.35);
  return s;
})();
export function makeOrb(glowTex) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.26, 24, 16), MO.orb));
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), MO.orbCore);
  g.add(core);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.022, 8, 40), MO.orb);
  g.add(ring);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x48dcff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.55 }));
  glow.scale.set(1.7, 1.7, 1);
  g.add(glow);
  g.userData.ring = ring;
  return g;
}
export function makeHeart(glowTex) {
  const g = new THREE.Group();
  const geo = new THREE.ExtrudeGeometry(heartShape, { depth: 0.16, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 3 });
  geo.center();
  const h = new THREE.Mesh(geo, MO.heart);
  h.scale.setScalar(1.25);
  g.add(h);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff5a4e, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.6 }));
  glow.scale.set(2, 2, 1);
  g.add(glow);
  return g;
}

/* =====================================================================
   Растительность и горы (геометрия с цветом в вершинах)
   ===================================================================== */
export function makeGrassGeo(seed = 5) {
  const R = mulberry32(seed);
  const pos = [], nor = [], col = [], idx = [];
  const BLADES = 9;
  for (let b = 0; b < BLADES; b++) {
    const ang = R() * TAU, rad = Math.sqrt(R()) * 0.3;
    const bx = Math.cos(ang) * rad, bz = Math.sin(ang) * rad;
    const face = R() * TAU, px = Math.cos(face), pz = Math.sin(face);
    const h = 0.3 + R() * 0.38, w = 0.045 + R() * 0.03;
    const bend = 0.12 + R() * 0.16, bdx = Math.cos(face + Math.PI / 2) * bend, bdz = Math.sin(face + Math.PI / 2) * bend;
    const base = pos.length / 3;
    for (let lv = 0; lv < 3; lv++) {
      const t = lv / 3, y = h * t, off = t * t, hw = (w * (1 - t * 0.8)) / 2;
      const cx = bx + bdx * off * h, cz = bz + bdz * off * h;
      pos.push(cx + px * hw, y, cz + pz * hw, cx - px * hw, y, cz - pz * hw);
      const shade = 0.5 + t * 0.55;
      col.push(shade, shade, shade, shade, shade, shade);
      nor.push(0, 1, 0, 0, 1, 0);
    }
    pos.push(bx + bdx * h, h, bz + bdz * h);
    col.push(1.12, 1.12, 1.05);
    nor.push(0, 1, 0);
    const t = base;
    idx.push(t, t + 1, t + 2, t + 1, t + 3, t + 2, t + 2, t + 3, t + 4, t + 3, t + 5, t + 4, t + 4, t + 5, t + 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

export function makeFlowerGeo() {
  const kit = new Kit(true);
  const stem = new THREE.Color(0.35, 0.55, 0.22), head = new THREE.Color(1, 1, 1), eye = new THREE.Color(1.0, 0.85, 0.3);
  kit.addMatrix('f', new THREE.CylinderGeometry(0.006, 0.008, 0.32, 4).translate(0, 0.16, 0), new THREE.Matrix4(), stem);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU;
    kit.addMatrix('f', new THREE.SphereGeometry(1, 6, 4), new THREE.Matrix4().compose(V(Math.cos(a) * 0.03, 0.33, Math.sin(a) * 0.03), new THREE.Quaternion(), V(0.028, 0.008, 0.028)), head);
  }
  kit.addMatrix('f', new THREE.SphereGeometry(1, 6, 4), new THREE.Matrix4().compose(V(0, 0.335, 0), new THREE.Quaternion(), V(0.014, 0.01, 0.014)), eye);
  return kit.geometry('f');
}

export function makePineGeo(seed = 1) {
  const R = mulberry32(seed);
  const kit = new Kit(true);
  kit.addMatrix('t', new THREE.CylinderGeometry(0.1, 0.18, 1.6, 6).translate(0, 0.8, 0), new THREE.Matrix4(), new THREE.Color('#4a3729'));
  const levels = [[1.75, 2.6, 1.0], [1.4, 2.3, 2.3], [1.05, 2.0, 3.5], [0.68, 1.7, 4.6], [0.34, 1.2, 5.6]];
  const dark = new THREE.Color('#1f3a2c'), light = new THREE.Color('#4a6b45');
  for (const [r, h, y] of levels) {
    const cone = new THREE.ConeGeometry(r, h, 9, 2);
    cone.translate(0, y + h / 2, 0);
    const p = cone.attributes.position;
    const col = new Float32Array(p.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), yy = p.getY(i), z = p.getZ(i);
      const k = hash(Math.round(x * 40) * 1.3 + Math.round(yy * 40) * 2.7 + Math.round(z * 40) * 3.1 + seed) - 0.5;
      p.setXYZ(i, x * (1 + k * 0.25), yy + k * 0.12, z * (1 + k * 0.25));
      const t = clamp((yy - y) / h, 0, 1);
      c.copy(dark).lerp(light, (1 - t) * 0.65 + R() * 0.1);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    cone.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    cone.computeVertexNormals();
    kit.addMatrix('t', cone, new THREE.Matrix4());
  }
  return kit.geometry('t');
}

export function makeBoulderGeo(seed = 2) {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const p = geo.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c1 = new THREE.Color('#8c847e'), c2 = new THREE.Color('#5c5660'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 0.7 + vnoise(x * 2.3 + seed * 5, z * 2.3 + y) * 0.55;
    p.setXYZ(i, x * k, y * k * 0.7, z * k);
    c.copy(c1).lerp(c2, vnoise(x * 3 + seed, y * 3 + z));
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Гора единичного радиуса и высоты: острые хребты, снег сверху, основание уходит под облака */
export function makeMountainGeo(seed) {
  const R = mulberry32(seed);
  const rings = 34, segs = 64;
  const ox = R() * 100, oz = R() * 100;
  const px = (R() - 0.5) * 0.3, pz = (R() - 0.5) * 0.3;
  const pos = [], idx = [];
  for (let i = 0; i <= rings; i++) {
    const r = i / rings;
    for (let j = 0; j < segs; j++) {
      const a = (j / segs) * TAU;
      const x = Math.cos(a) * r + px * (1 - r), z = Math.sin(a) * r + pz * (1 - r);
      const rid = 1 - Math.abs(vnoise(x * 3.1 + ox, z * 3.1 + oz) * 2 - 1);
      const rid2 = 1 - Math.abs(vnoise(x * 7.7 + oz, z * 7.7 + ox) * 2 - 1);
      let h = Math.pow(Math.max(0, 1 - r), 1.3) * (0.62 + rid * 0.42 + rid2 * 0.14);
      h += (vnoise(x * 15 + 3, z * 15 + 5) - 0.5) * 0.05 * (1 - r) - 0.14 * r * r;
      pos.push(x, h, z);
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < segs; j++) {
      const a = i * segs + j, b = i * segs + ((j + 1) % segs), c = (i + 1) * segs + j, d = (i + 1) * segs + ((j + 1) % segs);
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const n = geo.attributes.normal, p = geo.attributes.position;
  const col = new Float32Array(p.count * 3);
  const rock = new THREE.Color('#7b7270'), rock2 = new THREE.Color('#544d58'), snow = new THREE.Color('#f1f4fa'), grass = new THREE.Color('#5f7040'), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const ny = n.getY(i);
    c.copy(rock).lerp(rock2, vnoise(x * 9 + ox, z * 9 + oz));
    c.lerp(grass, smooth(clamp((0.22 - y) * 5, 0, 1)) * smooth(clamp((ny - 0.5) * 3, 0, 1)) * 0.7);
    const sn = smooth(clamp((y - 0.5 + (vnoise(x * 6, z * 6) - 0.5) * 0.25) * 6, 0, 1)) * smooth(clamp((ny - 0.35) * 4, 0, 1));
    c.lerp(snow, sn);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  return geo;
}
