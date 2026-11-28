import * as THREE from './three.module.min.js';
import { TAU, Kit, V, mulberry32, vnoise, canvasTexture, hash, clamp, smooth, lerp, setBetween, mergeVerts } from './util.js';

/* Модели игры собраны в коде: спортбайк, гонщик, машины, деревья, горы.
   Формы — профили сбоку, выдавленные поперёк и сужающиеся к носу и хвосту,
   со сглаженными нормалями. Детали одного материала сливаются в одну сетку,
   так видеокарте нужно меньше вызовов отрисовки. */

const std = (o) => new THREE.MeshStandardMaterial(o);
const phys = (o) => new THREE.MeshPhysicalMaterial(o);
const capsule = (r, len, cap = 6, rad = 14) => new THREE.CapsuleGeometry(r, Math.max(0.001, len), cap, rad);
const cylX = (r, len, seg = 20) => new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2);
const cylZ = (r1, r2, len, seg = 20) => new THREE.CylinderGeometry(r1, r2, len, seg).rotateX(Math.PI / 2);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const sphere = (seg = 18, rings = 12) => new THREE.SphereGeometry(1, seg, rings);
const tube = (pts, r, seg = 24, rad = 10) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), seg, r, rad, false);

/** Профиль сбоку (z вперёд, y вверх), выдавленный поперёк по X и отцентрованный */
export function sideExtrude(pts, width, bevel = 0.02, smoothOutline = true, seg = 28) {
  const sh = new THREE.Shape();
  sh.moveTo(pts[0][0], pts[0][1]);
  if (smoothOutline) sh.splineThru(pts.slice(1).concat([pts[0]]).map(([a, b]) => new THREE.Vector2(a, b)));
  else for (const [a, b] of pts.slice(1)) sh.lineTo(a, b);
  const depth = Math.max(0.001, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: seg, steps: 1 });
  g.rotateY(-Math.PI / 2);
  g.translate(depth / 2, 0, 0);
  return g;
}
/** Обтекаемая деталь: профиль сбоку, ширина меняется функцией w(z, y), гладкие нормали */
function shell(pts, width, wfn, bevel = 0.035) {
  const g = sideExtrude(pts, width, bevel, true, 36);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) * wfn(p.getZ(i), p.getY(i)));
  return mergeVerts(g, 1e-5);
}

/* =====================================================================
   Раскраски: краска, второй цвет, диски, костюм и шлем
   ===================================================================== */
export const LIVERIES = {
  teal: { paint: '#0d7a84', accent: '#efe4cf', rim: '#d4a24a', suit: '#e0523b', suit2: '#1c1e24', helmet: ['#f2eee6', '#0d7a84', '#e0523b'] },
  red: { paint: '#c3141b', accent: '#f4f2ee', rim: '#17181c', suit: '#17181c', suit2: '#c3141b', helmet: ['#f4f2ee', '#c3141b', '#17181c'] },
  black: { paint: '#141519', accent: '#d4a24a', rim: '#d4a24a', suit: '#f08a24', suit2: '#141519', helmet: ['#141519', '#f08a24', '#d4a24a'] },
  white: { paint: '#ebeae6', accent: '#2457d6', rim: '#2457d6', suit: '#2457d6', suit2: '#ebeae6', helmet: ['#ebeae6', '#2457d6', '#e8483c'] },
};
const helmetCanvas = document.createElement('canvas');
helmetCanvas.width = 512; helmetCanvas.height = 256;
const helmetTex = new THREE.CanvasTexture(helmetCanvas);
helmetTex.colorSpace = THREE.SRGBColorSpace;
function drawHelmet([base, c1, c2]) {
  const g = helmetCanvas.getContext('2d'), w = 512, h = 256;
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  const stripe = (u, len, col, wd) => { g.fillStyle = col; g.fillRect(u * w - wd / 2, 0, wd, h * len); };
  for (const u of [0.25, 0.75]) { stripe(u, u < 0.5 ? 0.31 : 0.7, c1, 46); stripe(u, u < 0.5 ? 0.31 : 0.7, c2, 12); }
  g.fillStyle = c1;
  g.beginPath(); g.moveTo(0, h * 0.62); g.lineTo(w, h * 0.5); g.lineTo(w, h * 0.58); g.lineTo(0, h * 0.7); g.fill();
  g.fillStyle = '#1e2026'; g.fillRect(0, h * 0.86, w, h * 0.14);
  helmetTex.needsUpdate = true;
}

export const M = {
  paint: phys({ color: '#0d7a84', metalness: 0.35, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.04, side: THREE.DoubleSide }),
  paint2: phys({ color: '#efe4cf', metalness: 0.1, roughness: 0.32, clearcoat: 0.9, clearcoatRoughness: 0.06 }),
  rim: std({ color: '#d4a24a', roughness: 0.3, metalness: 0.9 }),
  black: std({ color: '#141519', roughness: 0.45, metalness: 0.2, side: THREE.DoubleSide }),
  matte: std({ color: '#1b1c20', roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide }),
  carbon: phys({ color: '#ffffff', roughness: 0.35, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.03 }),
  alu: std({ color: '#b9bcc3', roughness: 0.34, metalness: 1 }),
  steel: std({ color: '#e2e5ea', roughness: 0.12, metalness: 1 }),
  gold: std({ color: '#d6a347', roughness: 0.24, metalness: 1 }),
  titanium: std({ color: '#9da2ac', roughness: 0.28, metalness: 1 }),
  rubber: std({ color: '#141416', roughness: 0.86 }),
  seat: std({ color: '#1c1a1b', roughness: 0.66 }),
  glass: std({ color: '#1a2431', roughness: 0.04, metalness: 0.2, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }),
  indicator: std({ color: '#f08a18', roughness: 0.3, emissive: '#f08a18', emissiveIntensity: 0.25 }),
  head: std({ color: '#0c0c0c', emissive: '#f6f8ff', emissiveIntensity: 7 }),
  tail: std({ color: '#160000', emissive: '#ff1e1e', emissiveIntensity: 3 }),
  suit: std({ color: '#e0523b', roughness: 0.5 }),
  suit2: std({ color: '#1c1e24', roughness: 0.48 }),
  leather: std({ color: '#15161a', roughness: 0.42, metalness: 0.1 }),
  helmet: phys({ map: helmetTex, roughness: 0.2, clearcoat: 1, clearcoatRoughness: 0.03 }),
  visor: phys({ color: '#10131b', roughness: 0.05, metalness: 0.9, iridescence: 1, iridescenceIOR: 1.35, iridescenceThicknessRange: [180, 520] }),
  flame: new THREE.MeshBasicMaterial({ color: '#8fe8ff', transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
};
export function setLivery(name) {
  const L = LIVERIES[name] || LIVERIES.teal;
  M.paint.color.set(L.paint); M.paint2.color.set(L.accent); M.rim.color.set(L.rim);
  M.suit.color.set(L.suit); M.suit2.color.set(L.suit2);
  drawHelmet(L.helmet);
}
setLivery('teal');

/* =====================================================================
   Спортбайк: колёса 17", перевёрнутая вилка, дуги рамы, обтекатель
   ===================================================================== */
const R_REAR = 0.31, R_FRONT = 0.3;
const HEAD = V(0, 0.93, 0.47), AXLE_F = V(0, R_FRONT, 0.72), AXLE_R = V(0, R_REAR, -0.7);
const RAKE = Math.atan2(AXLE_F.z - HEAD.z, HEAD.y - AXLE_F.y);
const FORK_LEN = Math.hypot(AXLE_F.z - HEAD.z, HEAD.y - AXLE_F.y);
const GRIP_LOCAL = [V(0.28, 0.045, -0.03), V(-0.28, 0.045, -0.03)];

function tireGeo(R, w) {
  const pts = [];
  const r0 = R - 0.095;
  for (let i = 0; i <= 18; i++) {
    const a = -Math.PI / 2 + (i / 18) * Math.PI;
    const ca = Math.cos(a), sa = Math.sin(a);
    pts.push(new THREE.Vector2(r0 + (R - r0) * Math.pow(Math.max(ca, 0), 0.5), (w / 2) * Math.sign(sa) * Math.pow(Math.abs(sa), 0.8)));
  }
  const g = new THREE.LatheGeometry(pts, 64);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * 26);
  return g.rotateZ(Math.PI / 2);
}
function buildWheel(front) {
  const g = new THREE.Group(), kit = new Kit();
  const R = front ? R_FRONT : R_REAR, w = front ? 0.125 : 0.19, rim = 0.216;
  kit.add('rubber', tireGeo(R, w));
  kit.add('rim', new THREE.CylinderGeometry(rim, rim, w * 0.82, 48, 1, true).rotateZ(Math.PI / 2));
  for (const x of [-w * 0.41, w * 0.41]) kit.add('rim', new THREE.TorusGeometry(rim + 0.004, 0.008, 6, 56).rotateY(Math.PI / 2), x, 0, 0);
  for (let k = 0; k < 3; k++) {
    for (const sg of [-1, 1]) {
      const a = (k / 3) * TAU + sg * 0.2;
      kit.add('rim', box(0.016, 0.17, 0.03), 0, Math.cos(a) * 0.125, Math.sin(a) * 0.125, a - sg * 0.12, 0, 0);
    }
  }
  kit.add('rim', cylX(0.05, w * 0.9, 18));
  kit.add('alu', cylX(0.022, w * 1.05, 12));
  const discs = front ? [w * 0.5 + 0.018, -(w * 0.5 + 0.018)] : [-(w * 0.5 + 0.012)];
  for (const x of discs) {
    kit.add('steel', cylX(front ? 0.16 : 0.11, 0.006, 48), x, 0, 0);
    kit.add('gold', cylX(front ? 0.08 : 0.06, 0.01, 20), x, 0, 0);
  }
  if (!front) kit.add('black', cylX(0.1, 0.012, 32), w * 0.5 + 0.014, 0, 0);
  kit.build(g, M);
  return g;
}

function buildFork() {
  const base = new THREE.Group();
  base.position.copy(HEAD);
  base.rotation.x = -RAKE;
  const steer = new THREE.Group();
  base.add(steer);
  const kit = new Kit();
  const AX = -FORK_LEN;
  for (const x of [-0.088, 0.088]) {
    kit.add('gold', new THREE.CylinderGeometry(0.033, 0.033, 0.42, 20), x, -0.12, 0);
    kit.add('steel', new THREE.CylinderGeometry(0.025, 0.025, 0.36, 18), x, AX + 0.2, 0);
    kit.add('black', box(0.05, 0.09, 0.07), x, AX + 0.02, 0.01);
    kit.add('gold', box(0.045, 0.12, 0.085), x * 1.06, AX + 0.12, -0.095);
  }
  kit.add('alu', box(0.28, 0.035, 0.1), 0, 0.09, -0.01);
  kit.add('alu', box(0.27, 0.045, 0.09), 0, -0.1, -0.01);
  for (const s of [-1, 1]) {
    kit.between('black', (len) => new THREE.CylinderGeometry(0.014, 0.014, len, 10), V(s * 0.1, 0.06, 0), V(s * 0.3, 0.035, -0.045));
    kit.add('rubber', cylX(0.019, 0.1, 14), s * 0.27, 0.042, -0.03, 0, s * 0.18, 0);
    kit.add('alu', box(0.14, 0.007, 0.02), s * 0.25, 0.03, 0.05, 0, s * 0.35, 0);
  }
  kit.add('black', new THREE.CylinderGeometry(0.022, 0.022, 0.035, 12), 0.1, 0.13, 0.0);
  kit.add('paint', new THREE.CylinderGeometry(R_FRONT + 0.035, R_FRONT + 0.035, 0.13, 40, 1, true, 0.15, 1.75).rotateZ(Math.PI / 2), 0, AX, 0);
  kit.build(steer, M);
  const wheel = buildWheel(true);
  wheel.position.set(0, AX, 0);
  steer.add(wheel);
  return { base, steer, wheel };
}

function buildBody(lean) {
  const kit = new Kit();
  const bodyW = (z, y) => 1 - 0.18 * smooth(clamp((y - 0.75) / 0.3, 0, 1));
  // двигатель, радиатор, выпуск 4-в-1 и короткий глушитель справа
  kit.add('black', sideExtrude([[-0.26, 0.24], [0.2, 0.22], [0.3, 0.36], [0.26, 0.66], [-0.04, 0.7], [-0.26, 0.54]], 0.4, 0.03));
  kit.add('alu', sideExtrude([[-0.1, 0.26], [0.12, 0.25], [0.12, 0.42], [-0.1, 0.44]], 0.44, 0.02));
  kit.add('matte', box(0.42, 0.3, 0.04), 0, 0.6, 0.42, -0.35, 0, 0);
  for (let k = 0; k < 4; k++) {
    const x = -0.09 + k * 0.06;
    kit.add('titanium', tube([V(x, 0.62, 0.33), V(x, 0.42, 0.4), V(x * 0.6, 0.22, 0.25), V(-0.02, 0.17, 0.0), V(-0.06, 0.2, -0.18)], 0.019, 36, 8));
  }
  kit.add('titanium', tube([V(-0.06, 0.2, -0.18), V(-0.12, 0.27, -0.3), V(-0.17, 0.4, -0.36)], 0.035, 20, 12));
  const mufDir = V(-0.02, 0.24, -0.33).normalize(), mufC = V(-0.18, 0.5, -0.5);
  const mufQ = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), mufDir);
  kit.addMatrix('titanium', new THREE.CylinderGeometry(0.072, 0.072, 0.4, 6), new THREE.Matrix4().compose(mufC, mufQ, V(1, 1, 1)));
  kit.addMatrix('carbon', new THREE.CylinderGeometry(0.076, 0.072, 0.12, 6), new THREE.Matrix4().compose(mufC.clone().addScaledVector(mufDir, 0.2), mufQ, V(1, 1, 1)));
  kit.addMatrix('black', new THREE.CylinderGeometry(0.038, 0.038, 0.02, 14), new THREE.Matrix4().compose(mufC.clone().addScaledVector(mufDir, 0.265), mufQ, V(1, 1, 1)));
  // алюминиевая рама-дуги и банановидный маятник
  for (const s of [-1, 1]) {
    kit.add('alu', sideExtrude([[0.5, 0.98], [0.38, 0.97], [0.0, 0.8], [-0.18, 0.62], [-0.2, 0.5], [-0.1, 0.5], [0.05, 0.68], [0.42, 0.88]], 0.05, 0.012), s * 0.16, 0, 0);
    kit.add('alu', tube([V(s * 0.15, 0.5, -0.16), V(s * 0.13, 0.43, -0.42), V(s * 0.11, R_REAR + 0.02, -0.7)], 0.034, 20, 10));
    kit.add('alu', cylX(0.012, 0.11, 10), s * 0.2, 0.5, -0.32);
    kit.add('alu', box(0.008, 0.1, 0.07), s * 0.16, 0.52, -0.33);
  }
  kit.add('alu', cylX(0.035, 0.34, 16), 0, 0.5, -0.16);
  kit.add('gold', box(0.05, 0.09, 0.1), -0.115, R_REAR + 0.07, -0.79);
  kit.between('gold', (len) => new THREE.CylinderGeometry(0.03, 0.03, len, 12), V(0, 0.44, -0.36), V(0, 0.72, -0.24));
  kit.between('black', (len) => box(0.012, len, 0.012), V(0.11, 0.45, -0.1), V(0.11, R_REAR + 0.1, -0.7));
  kit.between('black', (len) => box(0.012, len, 0.012), V(0.11, 0.37, -0.1), V(0.11, R_REAR - 0.1, -0.7));
  // обтекатель: нос с фарами, бока, брюхо
  kit.add('paint', shell([[1.0, 0.84], [0.95, 0.72], [0.78, 0.6], [0.6, 0.56], [0.5, 0.72], [0.52, 0.97], [0.64, 1.05], [0.84, 0.99]], 0.52,
    (z, y) => lerp(1, 0.3, smooth(clamp((z - 0.55) / 0.46, 0, 1))) * lerp(1, 0.72, smooth(clamp((y - 0.88) / 0.18, 0, 1)))));
  for (const s of [-1, 1]) {
    kit.add('head', box(0.075, 0.026, 0.05), s * 0.06, 0.8, 0.968, 0.25, s * 0.55, s * 0.18);
    kit.add('black', box(0.2, 0.012, 0.03), s * 0.214, 0.74, 0.7, 0, s * 0.5, 0);
  }
  kit.add('black', box(0.09, 0.05, 0.06), 0, 0.68, 0.94);
  kit.add('paint', shell([[0.66, 0.88], [0.62, 0.6], [0.5, 0.36], [0.12, 0.29], [-0.05, 0.37], [0.04, 0.56], [0.24, 0.78], [0.46, 0.9]], 0.56,
    (z, y) => lerp(0.78, 1, smooth(clamp((y - 0.3) / 0.3, 0, 1)))));
  kit.add('paint2', shell([[0.56, 0.72], [0.5, 0.56], [0.36, 0.42], [0.3, 0.45], [0.42, 0.6], [0.5, 0.74]], 0.566, () => 1, 0.008));
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) kit.add('matte', box(0.006, 0.022, 0.17), s * 0.283, 0.66 - k * 0.05, 0.32 - k * 0.02, -0.25, 0, 0);
  kit.add('matte', shell([[0.42, 0.3], [0.12, 0.17], [-0.16, 0.19], [-0.12, 0.3]], 0.36, () => 1, 0.02));
  // ветровое стекло, зеркала
  const screen = new THREE.SphereGeometry(0.32, 28, 12, Math.PI / 2 - 0.62, 1.24, 0.25, 0.85);
  kit.add('glass', screen, 0, 0.73, 0.6, -0.42, 0, 0, 0.72, 1.15, 1);
  for (const s of [-1, 1]) {
    kit.between('black', (len) => new THREE.CylinderGeometry(0.008, 0.01, len, 8), V(s * 0.2, 0.98, 0.66), V(s * 0.29, 1.03, 0.63));
    kit.add('black', sphere(16, 10), s * 0.31, 1.04, 0.62, 0, 0, 0, 0.06, 0.032, 0.026);
    kit.add('steel', cylZ(0.035, 0.035, 0.003, 18), s * 0.31, 1.04, 0.597, 0, 0, 0, 1.55, 0.8, 1);
  }
  // бак с полосой, сиденье, хвост с LED-стопом, держатель номера
  const tankM = new THREE.Matrix4().compose(V(0, 1.0, 0.2), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0, 0)), V(0.21, 0.125, 0.28));
  kit.addMatrix('paint', new THREE.SphereGeometry(1, 44, 26), tankM);
  kit.addMatrix('paint2', new THREE.SphereGeometry(1.012, 48, 2, Math.PI / 2 + 0.15, Math.PI - 0.3, Math.PI / 2 - 0.09, 0.18).rotateZ(Math.PI / 2), tankM);
  kit.add('alu', new THREE.CylinderGeometry(0.04, 0.04, 0.01, 22), 0, 1.123, 0.15, -0.2, 0, 0);
  kit.add('seat', shell([[0.05, 0.93], [-0.38, 0.91], [-0.47, 0.97], [-0.4, 0.985], [0.0, 0.975]], 0.27, (z) => lerp(1, 0.8, smooth(clamp(-z / 0.45, 0, 1))), 0.025));
  kit.add('paint', shell([[-0.32, 0.86], [-0.6, 0.93], [-0.9, 1.07], [-1.01, 1.12], [-0.98, 1.05], [-0.72, 0.9], [-0.46, 0.8]], 0.32,
    (z) => lerp(1, 0.36, smooth(clamp((-z - 0.38) / 0.62, 0, 1)))));
  kit.add('paint2', shell([[-0.5, 0.97], [-0.72, 1.02], [-0.82, 1.06], [-0.66, 1.07], [-0.5, 1.02]], 0.22, (z) => lerp(1, 0.6, smooth(clamp((-z - 0.5) / 0.3, 0, 1))), 0.02));
  kit.add('tail', box(0.11, 0.018, 0.03), 0, 1.075, -0.985, 0.55, 0, 0);
  for (const s of [-1, 1]) kit.add('tail', box(0.045, 0.012, 0.12), s * 0.07, 1.0, -0.92, 0.35, s * 0.25, 0);
  kit.between('black', (len) => box(0.06, len, 0.02), V(0, 0.88, -0.86), V(0, 0.73, -0.98));
  kit.add('paint2', box(0.17, 0.11, 0.006), 0, 0.7, -1.0, 0.2, 0, 0);
  for (const s of [-1, 1]) kit.add('indicator', sphere(10, 8), s * 0.085, 0.79, -0.97, 0, 0, 0, 0.02, 0.016, 0.034);
  kit.add('matte', new THREE.CylinderGeometry(R_REAR + 0.04, R_REAR + 0.04, 0.2, 32, 1, true, 0.6, 1.2).rotateZ(Math.PI / 2), 0, R_REAR, -0.7);
  kit.build(lean, M);
}

/* =====================================================================
   Гонщик в гоночной посадке. Ноги — отдельные группы (колено наружу в повороте),
   корпус пригибается, руки держат руль (IK)
   ===================================================================== */
function limb(r0, r1, len, seg = 16) {
  // капсула с разной толщиной концов, вдоль Y, центр в нуле
  const pts = [];
  const steps = 6;
  for (let i = 0; i <= steps; i++) { const a = -Math.PI / 2 + (i / steps) * (Math.PI / 2); pts.push(new THREE.Vector2(Math.cos(a) * r1, -len / 2 + Math.sin(a) * r1)); }
  for (let i = 0; i <= steps; i++) { const a = (i / steps) * (Math.PI / 2); pts.push(new THREE.Vector2(Math.cos(a) * r0, len / 2 + Math.sin(a) * r0)); }
  return new THREE.LatheGeometry(pts, seg);
}
function buildRider(lean) {
  const root = new THREE.Group();
  lean.add(root);
  const legs = [];
  for (const s of [-1, 1]) {
    const hip = V(s * 0.1, 0.99, -0.33);
    const g = new THREE.Group();
    g.position.copy(hip);
    root.add(g);
    const k = new Kit();
    const knee = V(s * 0.115, -0.13, 0.4), ankle = V(s * 0.075, -0.44, 0.07), toe = V(s * 0.07, -0.5, 0.22);
    k.between('suit2', (len) => limb(0.085, 0.064, len), V(0, 0, 0), knee);
    k.between('suit2', (len) => limb(0.062, 0.048, len), knee, ankle);
    k.add('suit', sphere(16, 12), knee.x + s * 0.03, knee.y + 0.01, knee.z + 0.01, 0, 0, 0, 0.055, 0.06, 0.07);
    k.add('leather', sphere(12, 8), knee.x + s * 0.068, knee.y - 0.01, knee.z, 0, 0, 0, 0.018, 0.04, 0.05);
    k.between('leather', (len) => limb(0.058, 0.05, len), V(s * 0.075, -0.28, 0.14), ankle);
    k.between('leather', (len) => limb(0.048, 0.04, len), ankle, toe);
    k.add('suit2', box(0.06, 0.012, 0.18), s * 0.072, -0.535, 0.15, -0.18, 0, 0);
    k.build(g, M);
    legs.push({ s, g });
  }
  const pk = new Kit();
  pk.add('suit2', sphere(22, 14), 0, 0.99, -0.34, 0, 0, 0, 0.16, 0.11, 0.155);
  pk.build(root, M);

  const upper = new THREE.Group();
  upper.position.set(0, 1.0, -0.33);
  root.add(upper);
  const ub = new Kit();
  const spineTop = V(0, 0.31, 0.38), dir = spineTop.clone().normalize(), L = spineTop.length();
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir);
  const torso = new THREE.LatheGeometry([[0.0, -0.02], [0.13, 0.0], [0.145, 0.08], [0.132, 0.18], [0.15, 0.3], [0.168, 0.4], [0.15, 0.47], [0.07, 0.52], [0.0, 0.53]].map(([r, y]) => new THREE.Vector2(r, y * (L / 0.5))), 28);
  ub.addMatrix('suit', torso, new THREE.Matrix4().compose(V(0, 0, 0), q, V(1.25, 1, 0.8)));
  for (const s of [-1, 1]) {
    ub.between('suit2', (len) => limb(0.03, 0.03, len, 10), V(s * 0.178, 0.04, -0.03), V(s * 0.19, 0.26, 0.3));
    ub.add('suit2', sphere(16, 12), s * 0.19, 0.3, 0.34, 0, 0, 0, 0.075, 0.06, 0.08);
  }
  ub.between('suit', (len) => capsule(0.08, len), V(-0.15, 0.3, 0.35), V(0.15, 0.3, 0.35));
  ub.addMatrix('suit2', sphere(24, 14), new THREE.Matrix4().compose(V(0, 0.33, 0.25), q, V(0.11, 0.17, 0.09)));
  ub.add('suit2', new THREE.TorusGeometry(0.068, 0.024, 8, 22), 0, 0.37, 0.43, 0.75, 0, 0);
  ub.build(upper, M);

  const head = new THREE.Group();
  head.position.set(0, 0.4, 0.45);
  upper.add(head);
  const hk = new Kit();
  hk.add('helmet', new THREE.SphereGeometry(0.155, 44, 30), 0, 0.08, 0.04, 0, 0, 0, 0.96, 1.0, 1.12);
  hk.add('visor', new THREE.SphereGeometry(0.159, 36, 14, Math.PI / 2 - 0.95, 1.9, 1.0, 0.6), 0, 0.08, 0.04, 0, 0, 0, 0.96, 1.0, 1.12);
  hk.add('black', box(0.06, 0.03, 0.03), 0, -0.02, 0.2);
  hk.add('paint', sideExtrude([[-0.08, 0.2], [-0.2, 0.17], [-0.17, 0.22], [-0.06, 0.235]], 0.12, 0.01), 0, 0, 0);
  hk.build(head, M);

  const arms = [];
  for (const s of [-1, 1]) {
    const parts = {
      upperArm: new THREE.Mesh(limb(0.06, 0.05, 0.22), M.suit),
      fore: new THREE.Mesh(limb(0.052, 0.042, 0.21), M.suit2),
      elbow: new THREE.Mesh(new THREE.SphereGeometry(0.056, 14, 10), M.suit),
      glove: new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), M.leather),
      cuff: new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.052, 0.06, 14), M.suit),
    };
    parts.glove.scale.set(0.048, 0.04, 0.075);
    for (const m of Object.values(parts)) { m.castShadow = true; root.add(m); }
    arms.push({ s, ...parts, shoulder: V(s * 0.19, 0.3, 0.34) });
  }
  return { root, upper, head, arms, legs };
}

const _sh = new THREE.Vector3(), _el = new THREE.Vector3(), _wr = new THREE.Vector3(), _d = new THREE.Vector3(), _pl = new THREE.Vector3(), _gr = new THREE.Vector3();
const _Z = new THREE.Vector3(0, 0, 1);
function solveArm(A, grip) {
  const a = 0.29, b = 0.28;
  _d.subVectors(grip, _sh);
  let Ld = _d.length();
  Ld = clamp(Ld, Math.abs(a - b) + 0.01, a + b - 0.005);
  _d.normalize();
  const cosA = clamp((a * a + Ld * Ld - b * b) / (2 * a * Ld), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
  _pl.set(A.s * 0.8, -0.7, -0.15);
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

export function createBike(tex) {
  if (tex) {
    M.rubber.normalMap = tex.treadN; M.rubber.normalScale.set(1.2, 1.2);
    M.carbon.map = tex.carbon; M.carbon.normalMap = tex.carbonN;
    M.rubber.needsUpdate = true; M.carbon.needsUpdate = true;
  }
  const root = new THREE.Group();
  const lean = new THREE.Group();
  root.add(lean);
  buildBody(lean);
  const rear = buildWheel(false);
  rear.position.copy(AXLE_R);
  lean.add(rear);
  const fork = buildFork();
  lean.add(fork.base);
  const rider = buildRider(lean);
  const flameGeo = new THREE.ConeGeometry(0.05, 0.5, 14, 1, true).translate(0, -0.25, 0);
  const flame = new THREE.Mesh(flameGeo, M.flame);
  const mufDir = V(-0.02, 0.24, -0.33).normalize();
  flame.position.copy(V(-0.18, 0.5, -0.5).addScaledVector(mufDir, 0.28));
  flame.quaternion.setFromUnitVectors(V(0, -1, 0), mufDir);
  flame.visible = false;
  lean.add(flame);
  const grip = new THREE.Vector3();
  return {
    root, lean, flame, chest: 1.16,
    update(dt, st) {
      rear.rotation.x = st.spin;
      fork.wheel.rotation.x = st.spin;
      lean.rotation.z = st.lean;
      fork.steer.rotation.y = clamp(-st.steer * 0.08 + st.lean * 0.05, -0.2, 0.2);
      rider.root.position.x = -st.lean * 0.12;
      rider.root.position.y = st.bounce;
      rider.root.rotation.z = st.lean * 0.16;
      rider.upper.rotation.x = st.tuck * 0.14 - 0.05;
      rider.upper.position.y = 1.0 - st.tuck * 0.03;
      rider.head.rotation.set(-st.tuck * 0.3, st.steer * 0.12, -st.lean * 0.6);
      for (const Lg of rider.legs) Lg.g.rotation.z = Lg.s < 0 ? -1.1 * Math.max(st.lean, 0) : -1.1 * Math.min(st.lean, 0);
      M.tail.emissiveIntensity = st.brake ? 10 : 3;
      flame.visible = st.boost > 0.4;
      if (flame.visible) { const f = 0.75 + Math.random() * 0.5; flame.scale.set(f, 0.8 + Math.random() * 0.7, f); }
      fork.base.updateMatrix();
      fork.steer.updateMatrix();
      rider.root.updateMatrix();
      rider.upper.updateMatrix();
      for (const A of rider.arms) {
        grip.copy(GRIP_LOCAL[A.s > 0 ? 0 : 1]).applyMatrix4(fork.steer.matrix).applyMatrix4(fork.base.matrix);
        _gr.copy(grip).sub(rider.root.position).applyAxisAngle(_Z, -rider.root.rotation.z);
        _sh.copy(A.shoulder).applyMatrix4(rider.upper.matrix);
        solveArm(A, _gr);
      }
    },
  };
}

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
  glass: std({ color: '#141b28', roughness: 0.06, metalness: 0.9, side: THREE.DoubleSide }),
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
  kit.add('glass', new THREE.PlaneGeometry(1.5, 0.78), 0, 1.265, 0.456, Math.atan2(-0.72, 0.43), 0, 0);
  kit.add('glass', new THREE.PlaneGeometry(1.4, 0.62), 0, 1.32, -1.71, 0.991, 0, 0);
  for (const sx of [-0.86, 0.86]) {
    for (const z of [-1.32, 1.3]) {
      kit.add('tyre', cylX(0.33, 0.24, 20), sx, 0.33, z);
      kit.add('rim', cylX(0.2, 0.25, 16), sx, 0.33, z);
    }
  }
  kit.add('trim', box(1.8, 0.16, 0.12), 0, 0.42, 2.1);
  kit.add('trim', box(1.8, 0.16, 0.12), 0, 0.42, -2.12);
  for (const s of [-1, 1]) {
    kit.add('carTail', box(0.36, 0.13, 0.04), s * 0.66, 0.86, -2.15);
    kit.add('carHead', box(0.34, 0.11, 0.04), s * 0.62, 0.72, 2.13);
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
  g.userData.glow = glow;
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
  g.userData.glow = glow;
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

/* Одуванчики: жёлтый цветок и белая пушистая головка на тонком стебле.
   Крупнее настоящих, чтобы читались с мотоцикла. Цвет из вершин, без текстур */
export function makeDandelionGeo(kind = 'bloom') {
  const kit = new Kit(true);
  const stem = new THREE.Color(0.32, 0.5, 0.19);
  const puff = kind === 'puff', h = puff ? 0.5 : 0.42;
  kit.addMatrix('d', new THREE.CylinderGeometry(0.007, 0.011, h, 4).translate(0, h / 2, 0), new THREE.Matrix4(), stem);
  // два зубчатых листа у земли
  for (const a of [0.4, 2.6, 4.4]) {
    const leaf = new THREE.PlaneGeometry(0.05, 0.24).translate(0, 0.12, 0);
    kit.addMatrix('d', leaf, new THREE.Matrix4().compose(V(0, 0.01, 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.15, a, 0, 'YXZ')), V(1, 1, 1)), new THREE.Color(0.28, 0.46, 0.16));
  }
  if (puff) {
    kit.addMatrix('d', new THREE.IcosahedronGeometry(1, 1), new THREE.Matrix4().compose(V(0, h + 0.05, 0), new THREE.Quaternion(), V(0.068, 0.064, 0.068)), new THREE.Color(0.97, 0.97, 0.95));
  } else {
    const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, 0, 0));
    kit.addMatrix('d', new THREE.CylinderGeometry(1, 0.62, 1, 9), new THREE.Matrix4().compose(V(0, h + 0.008, 0.01), tilt, V(0.07, 0.014, 0.07)), new THREE.Color(1.0, 0.82, 0.13));
    kit.addMatrix('d', new THREE.SphereGeometry(1, 7, 3), new THREE.Matrix4().compose(V(0, h + 0.016, 0.012), tilt, V(0.048, 0.024, 0.048)), new THREE.Color(1.0, 0.74, 0.06));
  }
  return kit.geometry('d');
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


/* ---------- деревья ---------- */
export function makePineGeo(seed = 1) {
  const R = mulberry32(seed);
  const kit = new Kit(true);
  kit.addMatrix('t', new THREE.CylinderGeometry(0.09, 0.2, 2.2, 7).translate(0, 1.1, 0), new THREE.Matrix4(), new THREE.Color('#3f2f24'));
  const dark = new THREE.Color('#183326'), light = new THREE.Color('#4d7148'), c = new THREE.Color();
  const levels = 6;
  for (let l = 0; l < levels; l++) {
    const t = l / (levels - 1);
    const r = lerp(1.9, 0.35, Math.pow(t, 0.9)), h = lerp(2.4, 1.3, t), y = 1.1 + t * 5.0;
    const cone = new THREE.ConeGeometry(r, h, 11, 2, true);
    cone.translate(0, y + h / 2, 0);
    const p = cone.attributes.position, col = new Float32Array(p.count * 3);
    const ph = R() * TAU;
    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i), yy = p.getY(i), z = p.getZ(i);
      const a = Math.atan2(z, x), k = (yy - y) / h;
      const jag = 1 + 0.22 * Math.sin(a * 5 + ph) + 0.1 * Math.sin(a * 11 + ph * 2);
      const droop = k < 0.05 ? -0.35 * r : 0;
      x *= jag; z *= jag;
      p.setXYZ(i, x, yy + droop, z);
      c.copy(dark).lerp(light, clamp(0.35 + (1 - k) * 0.25 + (jag - 1) * 1.2 + t * 0.2, 0, 1));
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    cone.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    cone.computeVertexNormals();
    kit.addMatrix('t', cone, new THREE.Matrix4());
  }
  return kit.geometry('t');
}

export function makeBroadleafGeo(seed = 4) {
  const R = mulberry32(seed);
  const kit = new Kit(true);
  const trunk = new THREE.CylinderGeometry(0.1, 0.16, 3.2, 7).translate(0, 1.6, 0);
  const tp = trunk.attributes.position, tc = new Float32Array(tp.count * 3);
  for (let i = 0; i < tp.count; i++) { const v = hash(Math.round(tp.getY(i) * 7) * 3.1 + i % 7) > 0.7 ? 0.18 : 0.85; tc[i * 3] = v; tc[i * 3 + 1] = v * 0.98; tc[i * 3 + 2] = v * 0.94; }
  trunk.setAttribute('color', new THREE.Float32BufferAttribute(tc, 3));
  kit.addMatrix('t', trunk, new THREE.Matrix4());
  const c1 = new THREE.Color('#3f6b2c'), c2 = new THREE.Color('#87a845'), c = new THREE.Color();
  for (let b = 0; b < 6; b++) {
    const a = R() * TAU, rad = b === 0 ? 0 : 0.6 + R() * 0.5;
    const s = b === 0 ? 1.5 : 0.9 + R() * 0.5;
    const blob = new THREE.IcosahedronGeometry(1, 1);
    const p = blob.attributes.position, col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const k = 0.82 + vnoise(x * 2.7 + b * 3, z * 2.7 + y * 1.9) * 0.36;
      p.setXYZ(i, x * k, y * k * 0.85, z * k);
      c.copy(c1).lerp(c2, clamp(0.35 + y * 0.35 + (k - 1) * 1.5, 0, 1));
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    blob.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    blob.computeVertexNormals();
    kit.addMatrix('t', blob, new THREE.Matrix4().compose(V(Math.cos(a) * rad, 3.6 + R() * 1.2 + (b === 0 ? 0.6 : 0), Math.sin(a) * rad), new THREE.Quaternion(), V(s, s, s)));
  }
  return kit.geometry('t');
}

/* ---------- горный массив: острые хребты, долины, края уходят под облака ---------- */
export function makeMassifGeo(seed, N = 80) {
  const R = mulberry32(seed);
  const peaks = [];
  const np = 2 + ((R() * 3) | 0);
  for (let i = 0; i < np; i++) peaks.push({ x: (R() - 0.5) * 0.9, z: (R() - 0.5) * 0.9, h: 0.55 + R() * 0.45, w: 0.3 + R() * 0.3 });
  const ox = R() * 50, oz = R() * 50;
  const S = N + 1, H = new Float32Array(S * S);
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      const x = (i / N) * 2 - 1, z = (j / N) * 2 - 1;
      const wx = x + (vnoise(x * 2.3 + ox, z * 2.3 + oz) - 0.5) * 0.4, wz = z + (vnoise(x * 2.3 + oz + 9, z * 2.3 + ox + 3) - 0.5) * 0.4;
      let base = 0;
      for (const p of peaks) { const d = Math.hypot(wx - p.x, wz - p.z) / p.w; base += p.h * Math.exp(-d * d * 1.2); }
      base = 1 - Math.exp(-base * 1.4);
      let freq = 2.1, amp = 0.5, sum = 0, weight = 1;
      for (let o = 0; o < 6; o++) {
        let n = 1 - Math.abs(vnoise(wx * freq + ox + o * 17.3, wz * freq + oz + o * 31.7) * 2 - 1);
        n = n * n * weight;
        weight = clamp(n * 2, 0, 1);
        sum += n * amp;
        freq *= 2.03; amp *= 0.5;
      }
      let h = base * (0.45 + sum * 1.05);
      const edge = Math.max(Math.abs(x), Math.abs(z));
      h = h * smooth(clamp((1 - edge) / 0.32, 0, 1)) - 0.1 * smooth(clamp((edge - 0.55) / 0.45, 0, 1)) - 0.03;
      H[j * S + i] = h;
    }
  }
  const pos = new Float32Array(S * S * 3), col = new Float32Array(S * S * 3), idx = [];
  for (let j = 0; j < S; j++) {
    for (let i = 0; i < S; i++) {
      const k = j * S + i, h = H[k];
      pos[k * 3] = (i / N) * 2 - 1; pos[k * 3 + 1] = h; pos[k * 3 + 2] = (j / N) * 2 - 1;
      let avg = 0, cnt = 0;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        const ii = clamp(i + di, 0, N), jj = clamp(j + dj, 0, N);
        avg += H[jj * S + ii]; cnt++;
      }
      const ao = clamp(1 + (h - avg / cnt) * 6, 0.55, 1.15);
      const warm = vnoise(i * 0.08 + ox, j * 0.08 + oz) * 0.08;
      col[k * 3] = 0.45 * ao + warm; col[k * 3 + 1] = 0.45 * ao; col[k * 3 + 2] = 0.45 * ao - warm * 0.5;
      if (i < N && j < N) { const a = k, b = k + 1, c = k + S, d = k + S + 1; idx.push(a, c, b, b, c, d); }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/* =====================================================================
   Замок на скале над облаками: круглые башни с конусными крышами, зубчатые стены,
   дворец со скатной крышей, тонкий шпиль с флагом. Три части: камень, крыши, окна
   ===================================================================== */
export function makeCastle(seed = 7) {
  const R = mulberry32(seed);
  const kit = new Kit(true);
  const stone = () => new THREE.Color('#cdc5b7').multiplyScalar(0.9 + R() * 0.16);
  const slate = () => new THREE.Color('#465069').multiplyScalar(0.88 + R() * 0.22);
  const dark = new THREE.Color('#3a3432'), flagCol = new THREE.Color('#c63a31'), grass = new THREE.Color('#71904a');
  const Q = (ry) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0));
  const M = (x, y, z, ry = 0, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(V(x, y, z), Q(ry), V(sx, sy, sz));
  const win = (x, y, z, ry, w = 0.8, hh = 1.8) => kit.addMatrix('glow', new THREE.BoxGeometry(w, hh, 0.24), M(x, y, z, ry));
  const flag = (x, y, z, ry) => {
    kit.addMatrix('roof', new THREE.CylinderGeometry(0.09, 0.09, 4.2, 4), M(x, y + 2.1, z), dark);
    kit.addMatrix('roof', new THREE.BoxGeometry(2.8, 1.6, 0.08), M(x + Math.cos(ry) * 1.4, y + 3.3, z - Math.sin(ry) * 1.4, ry), flagCol);
  };
  const merlons = (x0, z0, x1, z1, y, t) => {
    const L = Math.hypot(x1 - x0, z1 - z0), n = Math.floor(L / 2.3), ry = -Math.atan2(z1 - z0, x1 - x0);
    for (let k = 0; k < n; k++) {
      const f = (k + 0.5) / n;
      kit.addMatrix('stone', new THREE.BoxGeometry(1.15, 1.3, t), M(x0 + (x1 - x0) * f, y + 0.65, z0 + (z1 - z0) * f, ry), stone());
    }
  };
  const tower = (x, z, r, h, roofH, { flagged = false, windows = 3 } = {}) => {
    kit.addMatrix('stone', new THREE.CylinderGeometry(r, r * 1.07, h, 18, 1, true), M(x, h / 2, z), stone());
    kit.addMatrix('stone', new THREE.CylinderGeometry(r + 0.6, r, 1.7, 18), M(x, h - 0.5, z), stone());
    kit.addMatrix('roof', new THREE.ConeGeometry(r + 1, roofH, 18), M(x, h + 0.35 + roofH / 2, z), slate());
    if (flagged) flag(x, h + roofH - 0.3, z, R() * TAU);
    for (let i = 0; i < windows; i++) {
      const a = R() * TAU, wy = h * (0.38 + 0.45 * (i + R() * 0.6) / windows);
      win(x + Math.cos(a) * r, wy, z + Math.sin(a) * r, Math.PI / 2 - a);
    }
  };
  const block = (x, z, w, d, h, ry, roofH) => {
    kit.addMatrix('stone', new THREE.BoxGeometry(w, h, d), M(x, h / 2, z, ry), stone());
    const sh = new THREE.Shape([new THREE.Vector2(-d / 2 - 0.6, 0), new THREE.Vector2(d / 2 + 0.6, 0), new THREE.Vector2(0, roofH)]);
    const roof = new THREE.ExtrudeGeometry(sh, { depth: w + 0.8, bevelEnabled: false }).translate(0, 0, -(w + 0.8) / 2).rotateY(Math.PI / 2);
    kit.addMatrix('roof', roof, M(x, h, z, ry), slate());
    // окна рядами по длинным сторонам
    const cos = Math.cos(ry), sin = Math.sin(ry);
    for (let row = 0; row < Math.floor(h / 6.5); row++) {
      for (let k = 0, n = Math.floor(w / 4.2); k < n; k++) {
        const u = -w / 2 + (k + 0.5) * (w / n), wy = 3.6 + row * 6.2;
        for (const sd of [-1, 1]) win(x + u * cos + sd * (d / 2) * sin, wy, z - u * sin + sd * (d / 2) * cos, ry);
      }
    }
  };

  // площадка с травой на вершине скалы
  kit.addMatrix('stone', new THREE.CylinderGeometry(47, 48, 2, 28), M(0, -1, 0), grass);
  // крепостная стена: башни по эллипсу, между ними зубчатые стены
  const N = 7, ring = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * TAU + 0.3 + (R() - 0.5) * 0.25;
    ring.push([Math.cos(a) * 35, Math.sin(a) * 27]);
  }
  for (let i = 0; i < N; i++) {
    const [x0, z0] = ring[i], [x1, z1] = ring[(i + 1) % N];
    const L = Math.hypot(x1 - x0, z1 - z0), ry = -Math.atan2(z1 - z0, x1 - x0);
    kit.addMatrix('stone', new THREE.BoxGeometry(L, 13, 2.4), M((x0 + x1) / 2, 6.5, (z0 + z1) / 2, ry), stone());
    merlons(x0, z0, x1, z1, 13, 2.4);
    tower(x0, z0, 4.6 + R() * 1.1, 19 + R() * 5, 10 + R() * 3, { windows: 2 });
  }
  // ворота спереди (к дороге смотрит сторона -z): две башенки и тёмная арка
  const gz = -27.5;
  tower(-5.2, gz, 3.1, 16, 8, { windows: 1 }); tower(5.2, gz, 3.1, 16, 8, { windows: 1 });
  kit.addMatrix('stone', new THREE.BoxGeometry(7.4, 14, 3), M(0, 7, gz), stone());
  kit.addMatrix('glow', new THREE.BoxGeometry(3.6, 6.2, 3.2), M(0, 3.1, gz));
  // дворец и его башни
  block(0, 9, 32, 17, 22, 0, 11);
  tower(-16.5, 0.5, 6.2, 32, 15, { flagged: true, windows: 4 });
  tower(16.5, 0.5, 6.2, 32, 15, { flagged: true, windows: 4 });
  tower(-14, 17.5, 2.2, 30, 8, { windows: 2 });
  tower(14, 17.5, 2.2, 30, 8, { windows: 2 });
  tower(0, 18.5, 3.1, 46, 14, { flagged: true, windows: 5 });
  // хозяйственные постройки во дворе
  block(-17, -12, 13, 9, 14, 0.5, 6);
  block(18, -10, 12, 9, 13, -0.45, 6);

  // камень темнее у земли и светлее к верху
  const out = { stone: kit.geometry('stone'), roof: kit.geometry('roof'), glow: kit.geometry('glow') };
  const pos = out.stone.attributes.position, col = out.stone.attributes.color;
  for (let i = 0; i < pos.count; i++) {
    const k = 0.74 + 0.32 * smooth(clamp(pos.getY(i) / 18, 0, 1));
    col.setXYZ(i, col.getX(i) * k, col.getY(i) * k, col.getZ(i) * k);
  }
  return out;
}

/** Скала под замок: верх в y = 0, низ в y = -1, масштабируется по высоте */
export function makePedestalGeo(seed = 3) {
  const R = mulberry32(seed);
  const g = new THREE.CylinderGeometry(1, 1.28, 1, 16, 10, true).translate(0, -0.5, 0);
  const pos = g.attributes.position, colA = [];
  const top = new THREE.Color('#9c8474'), mid = new THREE.Color('#86695f'), low = new THREE.Color('#6d6483'), moss = new THREE.Color('#6d8a46');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = hash(Math.round(x * 100) * 0.37 + Math.round(y * 100) * 1.71 + Math.round(z * 100) * 2.93 + seed * 13);
    const edge = y > -0.02;
    const j = edge ? 1 : 0.86 + k * 0.28;
    pos.setXYZ(i, x * j, y + (!edge && y > -0.98 ? (k - 0.5) * 0.04 : 0), z * j);
    const f = -y;
    const c = f < 0.08 ? moss.clone() : f < 0.45 ? top.clone().lerp(mid, (f - 0.08) / 0.37) : mid.clone().lerp(low, (f - 0.45) / 0.55);
    c.multiplyScalar(0.9 + k * 0.2);
    colA.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(colA, 3));
  g.computeVertexNormals();
  void R;
  return g;
}
