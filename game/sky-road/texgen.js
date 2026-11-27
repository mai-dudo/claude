import * as THREE from './three.module.min.js';

/* Текстуры рисуются на видеокарте один раз при загрузке: шейдер пишет цвет,
   высоту, нормали и шероховатость в текстуру с мип-уровнями. Ни одного файла
   картинок, и всё готово за доли секунды. Все текстуры бесшовные. */

const VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const LIB = /* glsl */`
  varying vec2 vUv;
  uniform float uPass, uTexel;
  float h12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  vec2 h22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
  float vn(vec2 p, vec2 P) {
    vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
    float a = h12(mod(i, P)), b = h12(mod(i + vec2(1.0, 0.0), P)), c = h12(mod(i + vec2(0.0, 1.0), P)), d = h12(mod(i + vec2(1.0, 1.0), P));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p, vec2 P, int oct) {
    float v = 0.0, a = 0.5, s = 0.0;
    for (int i = 0; i < 8; i++) { if (i >= oct) break; v += a * vn(p, P); s += a; p *= 2.0; P *= 2.0; a *= 0.5; }
    return v / s;
  }
  vec3 vor(vec2 p, vec2 P) {
    vec2 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0, id = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y)), c = mod(i + g, P);
      vec2 r = g + h22(c) - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = h12(c + 7.13); } else if (d < d2) d2 = d;
    }
    return vec3(sqrt(d1), sqrt(d2), id);
  }
  vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
`;
// В каждом теле: float H(vec2 uv) — высота, vec3 albedo(vec2 uv, float h) — цвет в sRGB, float rough(vec2 uv, float h)
const MAIN = /* glsl */`
  void main() {
    vec2 uv = vUv;
    float h = H(uv);
    if (uPass < 0.5) {
      gl_FragColor = vec4(lin(albedo(uv, h)), h);
    } else {
      float e = uTexel;
      float hx = H(uv + vec2(e, 0.0)) - H(uv - vec2(e, 0.0));
      float hy = H(uv + vec2(0.0, e)) - H(uv - vec2(0.0, e));
      vec3 n = normalize(vec3(-hx * STRENGTH, -hy * STRENGTH, 1.0));
      gl_FragColor = vec4(n.xy * 0.5 + 0.5, rough(uv, h), 1.0);
    }
  }
`;

const BODIES = {
  // асфальт: щебень в битуме, пятна, мелкая шероховатость
  asphalt: /* glsl */`
    float H(vec2 uv) {
      vec3 v = vor(uv * 70.0, vec2(70.0));
      float stone = smoothstep(0.5, 0.2, v.x) * (0.5 + 0.5 * v.z);
      vec3 v2 = vor(uv * 160.0 + 0.5, vec2(160.0));
      float grit = smoothstep(0.42, 0.15, v2.x) * v2.z;
      return stone * 0.55 + grit * 0.3 + fbm(uv * 64.0, vec2(64.0), 3) * 0.15;
    }
    vec3 albedo(vec2 uv, float h) {
      float big = fbm(uv * 4.0, vec2(4.0), 4);
      vec3 c = mix(vec3(0.2, 0.205, 0.215), vec3(0.27, 0.27, 0.28), big);
      vec3 v = vor(uv * 70.0, vec2(70.0));
      c = mix(c, vec3(0.31, 0.305, 0.3) * (0.8 + 0.4 * v.z), smoothstep(0.5, 0.2, v.x) * 0.35);
      c *= 0.9 + 0.2 * fbm(uv * 128.0, vec2(128.0), 2);
      float tar = smoothstep(0.7, 0.78, fbm(uv * 5.0 + 3.0, vec2(5.0), 4));
      return mix(c, vec3(0.16, 0.16, 0.17), tar * 0.25);
    }
    float rough(vec2 uv, float h) { return 0.72 + 0.22 * (1.0 - h); }
  `,
  // скала: слои породы, трещины, пятна лишайника
  rock: /* glsl */`
    float strata(vec2 uv) { float w = fbm(uv * 3.0, vec2(3.0), 4); return (uv.y + w * 0.22) * 7.0; }
    float crackMask(vec2 uv) { return smoothstep(0.45, 0.6, fbm(uv * 3.0 + 5.0, vec2(3.0), 3)); }
    float H(vec2 uv) {
      float s = fract(strata(uv));
      float layer = smoothstep(0.0, 0.18, s) * smoothstep(1.0, 0.75, s);
      vec3 v = vor(uv * vec2(5.0, 8.0) + fbm(uv * 4.0, vec2(4.0), 3) * 0.9, vec2(5.0, 8.0));
      float cracks = mix(1.0, smoothstep(0.0, 0.03, v.y - v.x), crackMask(uv));
      float n = fbm(uv * 16.0, vec2(16.0), 5);
      float fine = fbm(uv * 64.0, vec2(64.0), 3);
      return layer * 0.38 + cracks * 0.2 + n * 0.3 + fine * 0.12;
    }
    vec3 albedo(vec2 uv, float h) {
      float band = h12(vec2(floor(strata(uv)), 3.7));
      vec3 c = mix(vec3(0.47, 0.44, 0.42), vec3(0.6, 0.55, 0.5), band);
      c = mix(c, vec3(0.4, 0.4, 0.44), smoothstep(0.5, 0.9, fbm(uv * 6.0 + 9.0, vec2(6.0), 4)) * 0.6);
      c *= 0.7 + 0.45 * h;
      float lichen = smoothstep(0.64, 0.74, fbm(uv * 11.0 + 1.7, vec2(11.0), 4));
      return mix(c, vec3(0.62, 0.62, 0.36), lichen * 0.45);
    }
    float rough(vec2 uv, float h) { return 0.82 + 0.15 * (1.0 - h); }
  `,
  // земля под травой: стебли, мох, проплешины с почвой и камешками
  ground: /* glsl */`
    float H(vec2 uv) {
      float n = fbm(uv * 20.0, vec2(20.0), 4);
      float blades = vn(vec2(uv.x * 220.0, uv.y * 60.0), vec2(220.0, 60.0)) * vn(vec2(uv.x * 70.0 + 3.0, uv.y * 210.0), vec2(70.0, 210.0));
      vec3 v = vor(uv * 30.0, vec2(30.0));
      float peb = smoothstep(0.32, 0.12, v.x) * step(0.72, v.z);
      return n * 0.45 + blades * 0.45 + peb * 0.3;
    }
    vec3 albedo(vec2 uv, float h) {
      float n = fbm(uv * 8.0, vec2(8.0), 5);
      vec3 c = mix(vec3(0.24, 0.36, 0.11), vec3(0.47, 0.58, 0.2), smoothstep(0.3, 0.75, n));
      c *= 0.7 + 0.55 * h;
      float soil = smoothstep(0.66, 0.78, fbm(uv * 6.0 + 4.0, vec2(6.0), 4));
      c = mix(c, vec3(0.42, 0.34, 0.24) * (0.8 + 0.4 * h), soil * 0.8);
      return c;
    }
    float rough(vec2 uv, float h) { return 0.95; }
  `,
  // кладка подпорной стены: ряды камней разной длины, раствор
  wall: /* glsl */`
    vec3 brick(vec2 uv) {
      float rows = 7.0;
      float r = floor(uv.y * rows);
      float x = uv.x * 4.0 + h12(vec2(r, 1.3)) * 3.0;
      float cell = floor(x);
      float cid = mod(cell, 4.0);
      float w = 0.85 + h12(vec2(cid, r)) * 0.3;
      vec2 f = vec2(fract(x), fract(uv.y * rows));
      float m = min(min(f.x, 1.0 - f.x) / 4.0 * w, min(f.y, 1.0 - f.y) / rows);
      return vec3(m * 40.0, h12(vec2(cid, r) + 0.37), r);
    }
    float H(vec2 uv) {
      vec3 b = brick(uv);
      float mortar = smoothstep(0.0, 0.25, b.x);
      return mortar * (0.75 + 0.25 * fbm(uv * 18.0, vec2(18.0), 4)) ;
    }
    vec3 albedo(vec2 uv, float h) {
      vec3 b = brick(uv);
      vec3 c = mix(vec3(0.5, 0.47, 0.42), vec3(0.66, 0.61, 0.53), b.y);
      c *= 0.8 + 0.3 * fbm(uv * 14.0, vec2(14.0), 4);
      return mix(vec3(0.3, 0.29, 0.27), c, smoothstep(0.0, 0.3, b.x));
    }
    float rough(vec2 uv, float h) { return 0.9; }
  `,
  // протектор шины: ёлочка по бокам, гладкая середина
  tread: /* glsl */`
    float H(vec2 uv) {
      float side = abs(uv.y - 0.5);
      float g = abs(fract(uv.x * 4.0 + side * 2.2) - 0.5);
      float groove = smoothstep(0.03, 0.06, g);
      return mix(1.0, groove, smoothstep(0.12, 0.18, side) * (1.0 - smoothstep(0.44, 0.48, side)));
    }
    vec3 albedo(vec2 uv, float h) { return vec3(0.08) * (0.7 + 0.3 * h); }
    float rough(vec2 uv, float h) { return 0.8 + 0.15 * (1.0 - h); }
  `,
  // карбон: саржевое плетение 2×2
  carbon: /* glsl */`
    float H(vec2 uv) {
      vec2 p = uv * 32.0;
      vec2 c = floor(p), f = fract(p);
      float dir = mod(c.x + c.y, 4.0) < 2.0 ? 1.0 : 0.0;
      float t = dir > 0.5 ? f.x : f.y;
      return 0.5 + 0.5 * sin(t * 3.14159);
    }
    vec3 albedo(vec2 uv, float h) {
      vec2 p = uv * 32.0;
      vec2 c = floor(p);
      float dir = mod(c.x + c.y, 4.0) < 2.0 ? 1.0 : 0.0;
      return vec3(0.05, 0.055, 0.06) + vec3(0.05) * dir * h;
    }
    float rough(vec2 uv, float h) { return 0.35; }
  `,
  // шум для шейдеров: три канала разного масштаба и ячейки в альфе
  noise: /* glsl */`
    float H(vec2 uv) { return vor(uv * 12.0, vec2(12.0)).x; }
    vec3 albedo(vec2 uv, float h) { return vec3(0.0); }
    float rough(vec2 uv, float h) { return 0.0; }
  `,
};
const NOISE_MAIN = /* glsl */`
  void main() {
    vec2 uv = vUv;
    gl_FragColor = vec4(fbm(uv * 4.0, vec2(4.0), 5), fbm(uv * 6.0 + 7.0, vec2(6.0), 5), fbm(uv * 16.0 + 3.0, vec2(16.0), 4), vor(uv * 12.0, vec2(12.0)).x);
  }
`;

export function bakeTextures(renderer, size = 512) {
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const mesh = new THREE.Mesh(geo);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const prev = renderer.getRenderTarget();
  const bake = (name, sz, { pass = 0, srgb = false, strength = 4, main = MAIN } = {}) => {
    const rt = new THREE.WebGLRenderTarget(sz, sz, {
      type: THREE.UnsignedByteType, depthBuffer: false, generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
    });
    if (srgb) rt.texture.colorSpace = THREE.SRGBColorSpace;
    rt.texture.anisotropy = aniso;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: LIB + BODIES[name] + main,
      uniforms: { uPass: { value: pass }, uTexel: { value: 1 / sz } }, defines: { STRENGTH: strength.toFixed(2) },
      depthTest: false, depthWrite: false,
    });
    mesh.material = mat;
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    mat.dispose();
    return rt.texture;
  };
  const s = size, h = Math.max(128, size >> 1);
  const out = {
    asphalt: bake('asphalt', s, { srgb: true }), asphaltN: bake('asphalt', s, { pass: 1, strength: 1.6 }),
    rock: bake('rock', s, { srgb: true }), rockN: bake('rock', s, { pass: 1, strength: 5 }),
    ground: bake('ground', s, { srgb: true }), groundN: bake('ground', s, { pass: 1, strength: 3 }),
    wall: bake('wall', h, { srgb: true }), wallN: bake('wall', h, { pass: 1, strength: 5 }),
    tread: bake('tread', 256, { srgb: true }), treadN: bake('tread', 256, { pass: 1, strength: 6 }),
    carbon: bake('carbon', 256, { srgb: true }), carbonN: bake('carbon', 256, { pass: 1, strength: 1.5 }),
    noise: bake('noise', 256, { main: NOISE_MAIN }),
  };
  renderer.setRenderTarget(prev);
  geo.dispose();
  return out;
}
