import * as THREE from './three.module.min.js';
import { TAU, clamp, lerp, damp, smooth, rr, pick, hash, mulberry32, vnoise, canvasTexture, radialTexture, Kit } from './util.js';
import {
  createBike, setLivery, LIVERIES, M as BM, MO, makeCones, makeBarrier, makeRock, makeLog, makeCar, makeOrb, makeHeart,
  makeGrassGeo, makeDandelionGeo, makePineGeo, makeBroadleafGeo, makeBoulderGeo, makeMassifGeo, makeCastle, makePedestalGeo,
} from './models.js';
import { bakeTextures } from './texgen.js';
import { patch } from './shaders.js';
import { t, setLang, locale } from './i18n.js';
import { platform, initPlatform } from './platform.js';

/* =====================================================================
   Небесная трасса — бесконечная поездка на мотоцикле по горному перевалу
   над морем облаков.

   Мир строится кусками по 120 м: дорога, склоны с травой и елями, отбойники,
   знаки на поворотах. Дальше стоят горы со снегом, ещё дальше — хребты.
   Кадр рисуется в HDR, потом свечение (bloom), цветокоррекция и «рыбий глаз»:
   при ускорении камера подъезжает к гонщику и расширяет угол так, что гонщик
   остаётся того же размера (dolly zoom), а края кадра изгибаются бочкой.
   ===================================================================== */

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
// площадка (Яндекс Игры) подключается первой: от неё зависит язык; на обычном сайте это мгновенно
await initPlatform();
setLang(platform.lang || navigator.language || 'ru');
const fmt = (n) => Math.round(n).toLocaleString(locale);
const fmtKm = (m) => `${(m / 1000).toFixed(2).replace('.', locale === 'ru-RU' ? ',' : '.')} ${t('km')}`;
const CAPTURE = /[?&]capture\b/.test(location.search); // режим съёмки видео и скриншотов: кадры по команде

/* ---------- настройки и рекорды: localStorage может быть недоступен ---------- */
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(`sky-road:${key}`); return v === null ? fallback : JSON.parse(v); } catch (_) { return fallback; } },
  set(key, value) { try { localStorage.setItem(`sky-road:${key}`, JSON.stringify(value)); } catch (_) { /* приватный режим */ } },
};
const settings = Object.assign({ sound: true, lens: 'full', control: 'touch', quality: 'auto', livery: 'teal' }, store.get('settings', {}));
if (!LIVERIES[settings.livery]) settings.livery = 'teal';
const best = Object.assign({ score: 0, dist: 0 }, store.get('best', {}));
const saveSettings = () => store.set('settings', settings);

const hasTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
const touchFirst = matchMedia('(pointer: coarse)').matches; // телефон или планшет
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
// игра в меню своего сайта: фрейм того же адреса, сверху справа там крестик, поэтому сдвигаем паузу
const inFrame = (() => { try { return window.self !== window.top && !!window.parent.location.href; } catch (_) { return false; } })();
document.documentElement.classList.toggle('no-touch', !touchFirst);
document.documentElement.classList.toggle('in-frame', inFrame);

function fatal(text) {
  $('#loading').hidden = true;
  $('#fatalText').textContent = text;
  $('#fatal').hidden = false;
}

/* =====================================================================
   Рендерер и качество
   ===================================================================== */
const canvas = $('#scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
} catch (err) {
  fatal(t('fatalGL'));
  throw err;
}
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  fatal(t('fatalLost'));
});
const HDR = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
const MAX_SAMPLES = renderer.capabilities.maxSamples || 0;

const DPR = window.devicePixelRatio || 1;
const PRESETS = {
  high: { pr: Math.min(DPR, 2), samples: 4, shadows: true, shadowSize: 2048, soft: true, bloom: true, post: true, rays: true, raysN: 32, blurN: 9, grass: 1000, grassDist: 300, trees: 90, leafy: 40, flowers: 380, rocks: 18, seaSeg: 160, puffs: 46, massifN: 88, texSize: 512, shadowEvery: 1, terrainShadow: false },
  medium: { pr: Math.min(DPR, 1.5), samples: 0, shadows: true, shadowSize: 1024, soft: false, bloom: true, post: true, rays: true, raysN: 20, blurN: 5, grass: 450, grassDist: 190, trees: 50, leafy: 20, flowers: 190, rocks: 12, seaSeg: 96, puffs: 32, massifN: 64, texSize: 512, shadowEvery: 2, terrainShadow: false },
  low: { pr: Math.min(DPR, 1), samples: 0, shadows: false, shadowSize: 512, soft: false, bloom: false, post: false, rays: false, raysN: 12, blurN: 1, grass: 170, grassDist: 130, trees: 32, leafy: 10, flowers: 80, rocks: 8, seaSeg: 72, puffs: 20, massifN: 44, texSize: 256, shadowEvery: 1, terrainShadow: false },
};
const Q = { drops: 0 };
function configureQuality() {
  const lvl = settings.quality === 'low' ? 'low' : settings.quality === 'high' ? 'high' : touchFirst ? 'medium' : 'high';
  Object.assign(Q, PRESETS[lvl], { level: lvl, drops: 0 });
  Q.cap = Q.pr;
  Q.minPr = Math.max(0.6, Q.cap * 0.5);
  if (!HDR) { Q.post = false; Q.bloom = false; Q.rays = false; }
  Q.samples = Math.min(Q.samples, MAX_SAMPLES);
}
configureQuality();
// текстуры асфальта, скал, травы, кладки, протектора и карбона рисуются на видеокарте
const TEX = bakeTextures(renderer, Q.texSize);

const scene = new THREE.Scene();
const FOG_BASE = 0.00125;
scene.fog = new THREE.FogExp2(0xffffff, FOG_BASE);
const camera = new THREE.PerspectiveCamera(57, 1, 0.3, 5200);
scene.add(camera);
const hemi = new THREE.HemisphereLight(0xffffff, 0x555577, 1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 3);
sun.shadow.camera.left = -44; sun.shadow.camera.right = 44; sun.shadow.camera.top = 44; sun.shadow.camera.bottom = -44;
sun.shadow.camera.near = 1; sun.shadow.camera.far = 420;
sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.05;
scene.add(sun, sun.target);

/* Общие униформы для шейдеров, которые дописываются к стандартным материалам (shaders.js) */
const U = {
  time: { value: 0 }, wind: { value: 1 }, mist: { value: new THREE.Color('#ffffff') },
  sunView: { value: new THREE.Vector3(0, 0, -1) }, fogSun: { value: new THREE.Color('#ffffff') }, heightFog: { value: 1.7 },
  wet: { value: 0 }, night: { value: 0 }, tex: TEX, road: { width: 12.4, lane: 12.4 / 3 },
  // фара: положение и направление луча в координатах камеры, цвет и сила (ночью)
  headPosV: { value: new THREE.Vector3() }, headDirV: { value: new THREE.Vector3(0, 0, -1) }, headCol: { value: new THREE.Color('#fff0d8') }, headI: { value: 0 },
};
const enhance = (mat, o) => patch(mat, U, o);

/* =====================================================================
   Конвейер кадра: сцена в HDR → свечение → композиция с линзой
   ===================================================================== */
const RT_TYPE = HDR ? THREE.HalfFloatType : THREE.UnsignedByteType;
const sceneRT = new THREE.WebGLRenderTarget(2, 2, { type: RT_TYPE, samples: Q.samples, depthBuffer: true });
if (!HDR) sceneRT.texture.colorSpace = THREE.SRGBColorSpace;
const BL = 5;
const bloomDown = [], bloomUp = [];
for (let i = 0; i < BL; i++) {
  bloomDown.push(new THREE.WebGLRenderTarget(2, 2, { type: RT_TYPE, depthBuffer: false }));
  bloomUp.push(new THREE.WebGLRenderTarget(2, 2, { type: RT_TYPE, depthBuffer: false }));
}
const raysA = new THREE.WebGLRenderTarget(2, 2, { type: RT_TYPE, depthBuffer: false });
const raysB = new THREE.WebGLRenderTarget(2, 2, { type: RT_TYPE, depthBuffer: false });
const blackTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
blackTex.needsUpdate = true;
const FS_VERT = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const passMat = (uniforms, fragmentShader) => new THREE.ShaderMaterial({ uniforms, vertexShader: FS_VERT, fragmentShader, depthTest: false, depthWrite: false });
const brightMat = passMat({ tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1.1 }, uKnee: { value: 0.6 } }, /* glsl */`
  uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold, uKnee; varying vec2 vUv;
  vec3 q(vec2 o) { return texture2D(tSrc, vUv + o * uTexel).rgb; }
  void main() {
    vec3 c = (q(vec2(-1.0, -1.0)) + q(vec2(1.0, -1.0)) + q(vec2(-1.0, 1.0)) + q(vec2(1.0, 1.0))) * 0.25;
    c = min(c, vec3(48.0));
    float br = max(c.r, max(c.g, c.b));
    float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    gl_FragColor = vec4(c * (max(soft, br - uThreshold) / max(br, 1e-4)), 1.0);
  }`);
const downMat = passMat({ tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } }, /* glsl */`
  uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
  void main() {
    vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
    s += texture2D(tSrc, vUv - uTexel).rgb + texture2D(tSrc, vUv + uTexel).rgb;
    s += texture2D(tSrc, vUv + vec2(uTexel.x, -uTexel.y)).rgb + texture2D(tSrc, vUv - vec2(uTexel.x, -uTexel.y)).rgb;
    gl_FragColor = vec4(s / 8.0, 1.0);
  }`);
const upMat = passMat({ tSrc: { value: null }, tCur: { value: null }, uTexel: { value: new THREE.Vector2() } }, /* glsl */`
  uniform sampler2D tSrc, tCur; uniform vec2 uTexel; varying vec2 vUv;
  void main() {
    vec2 t = uTexel;
    vec3 s = texture2D(tSrc, vUv + vec2(-2.0 * t.x, 0.0)).rgb + texture2D(tSrc, vUv + vec2(2.0 * t.x, 0.0)).rgb
           + texture2D(tSrc, vUv + vec2(0.0, 2.0 * t.y)).rgb + texture2D(tSrc, vUv + vec2(0.0, -2.0 * t.y)).rgb;
    s += (texture2D(tSrc, vUv + vec2(-t.x, t.y)).rgb + texture2D(tSrc, vUv + vec2(t.x, t.y)).rgb
        + texture2D(tSrc, vUv + vec2(t.x, -t.y)).rgb + texture2D(tSrc, vUv + vec2(-t.x, -t.y)).rgb) * 2.0;
    gl_FragColor = vec4(s / 12.0 + texture2D(tCur, vUv).rgb, 1.0);
  }`);
// источник лучей: небо (у неба альфа 0) рядом с солнцем, затем радиальное размытие к солнцу
const raySrcMat = passMat({ tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uSun: { value: new THREE.Vector2() }, uAspect: { value: 1 } }, /* glsl */`
  uniform sampler2D tSrc; uniform vec2 uTexel, uSun; uniform float uAspect; varying vec2 vUv;
  vec4 q(vec2 o) { return texture2D(tSrc, vUv + o * uTexel); }
  void main() {
    vec4 c = (q(vec2(-1.5, -1.5)) + q(vec2(1.5, -1.5)) + q(vec2(-1.5, 1.5)) + q(vec2(1.5, 1.5))) * 0.25;
    float sky = 1.0 - clamp(c.a, 0.0, 1.0);
    float m = sky * smoothstep(0.8, 0.0, length((vUv - uSun) * vec2(uAspect, 1.0)));
    gl_FragColor = vec4(min(c.rgb, vec3(6.0)) * m, 1.0);
  }`);
const rayBlurMat = passMat({ tSrc: { value: null }, uSun: { value: new THREE.Vector2() } }, /* glsl */`
  uniform sampler2D tSrc; uniform vec2 uSun; varying vec2 vUv;
  void main() {
    vec2 delta = (uSun - vUv) * (0.94 / float(RAYS_N));
    vec2 uv = vUv; vec3 acc = vec3(0.0); float w = 1.0;
    for (int i = 0; i < RAYS_N; i++) { uv += delta; acc += texture2D(tSrc, uv).rgb * w; w *= 0.96; }
    gl_FragColor = vec4(acc / float(RAYS_N), 1.0);
  }`);
rayBlurMat.defines = { RAYS_N: Q.raysN };
const compMat = new THREE.ShaderMaterial({
  uniforms: {
    tScene: { value: null }, tBloom: { value: blackTex }, tRays: { value: blackTex }, uCenter: { value: new THREE.Vector2(0.5, 0.4) }, uCurve: { value: 0 },
    uAspect: { value: 1 }, uMaxR2: { value: 1 }, uAberr: { value: 0 }, uBloom: { value: 0.12 }, uRays: { value: new THREE.Color(0, 0, 0) }, uSat: { value: 1 }, uContrast: { value: 1 },
    uTint: { value: new THREE.Color(1, 1, 1) }, uGrain: { value: 0.012 }, uTime: { value: 0 }, uBlur: { value: 0 }, uBlurC: { value: new THREE.Vector2(0.5, 0.4) },
  },
  defines: { BLUR_N: Q.blurN },
  vertexShader: FS_VERT,
  fragmentShader: /* glsl */`
    uniform sampler2D tScene, tBloom, tRays; uniform vec2 uCenter, uBlurC; uniform float uCurve, uAspect, uMaxR2, uAberr, uBloom, uSat, uContrast, uGrain, uTime, uBlur;
    uniform vec3 uTint, uRays; varying vec2 vUv;
    void main() {
      vec2 d = vUv - uCenter;
      vec2 da = d * vec2(uAspect, 1.0);
      float r2 = dot(da, da) / uMaxR2;
      vec2 uv = uCenter + d * (1.0 + uCurve * r2) / (1.0 + uCurve);
      vec2 off = (uv - uCenter) * uAberr * r2;
      vec3 col = vec3(texture2D(tScene, uv + off).r, texture2D(tScene, uv).g, texture2D(tScene, uv - off).b);
      #if BLUR_N > 1
      {
        // размытие скорости: к краям кадра сильнее, гонщик остаётся резким
        vec2 bd = uv - uBlurC;
        float amt = uBlur * smoothstep(0.1, 0.75, length(bd * vec2(uAspect, 1.0)));
        if (amt > 0.0005) {
          vec3 acc = col;
          for (int i = 1; i < BLUR_N; i++) acc += texture2D(tScene, uv - bd * amt * (float(i) / float(BLUR_N - 1))).rgb;
          col = acc / float(BLUR_N);
        }
      }
      #endif
      col += texture2D(tBloom, uv).rgb * uBloom;
      col += texture2D(tRays, uv).rgb * uRays;
      col *= uTint;
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(l), col, uSat), 0.0);
      col = max((col - 0.18) * uContrast + 0.18, 0.0);
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 91.7, vec2(12.9898, 78.233))) * 43758.5453);
      gl_FragColor.rgb += (n - 0.5) * uGrain;
    }`,
  depthTest: false, depthWrite: false,
});
const fsGeo = new THREE.BufferGeometry();
fsGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
const fsMesh = new THREE.Mesh(fsGeo, compMat);
fsMesh.frustumCulled = false;
const fsScene = new THREE.Scene();
fsScene.add(fsMesh);
const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
function pass(mat, target) { fsMesh.material = mat; renderer.setRenderTarget(target); renderer.render(fsScene, fsCam); }

const _v2 = new THREE.Vector2();
function resize() {
  const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
  renderer.setPixelRatio(Q.pr);
  renderer.setSize(w, h, false);
  renderer.getDrawingBufferSize(_v2);
  if (sceneRT.samples !== Q.samples) { sceneRT.dispose(); sceneRT.samples = Q.samples; }
  sceneRT.setSize(_v2.x, _v2.y);
  let bw = _v2.x, bh = _v2.y;
  for (let i = 0; i < BL; i++) {
    bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1);
    bloomDown[i].setSize(bw, bh); bloomUp[i].setSize(bw, bh);
  }
  raysA.setSize(Math.max(1, _v2.x >> 2), Math.max(1, _v2.y >> 2));
  raysB.setSize(Math.max(1, _v2.x >> 2), Math.max(1, _v2.y >> 2));
  raySrcMat.uniforms.uAspect.value = w / h;
  camera.aspect = w / h;
  compMat.uniforms.uAspect.value = w / h;
  G.needsRender = true;
}
const sunScreen = { uv: new THREE.Vector2(0.5, 0.8), on: false };
function renderFrame() {
  if (!Q.post && lens.curve <= 0) {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    return;
  }
  renderer.setRenderTarget(sceneRT);
  renderer.render(scene, camera);
  let bloomTex = blackTex;
  if (Q.bloom && Q.post) {
    brightMat.uniforms.tSrc.value = sceneRT.texture;
    brightMat.uniforms.uTexel.value.set(1 / sceneRT.width, 1 / sceneRT.height);
    pass(brightMat, bloomDown[0]);
    for (let i = 1; i < BL; i++) {
      downMat.uniforms.tSrc.value = bloomDown[i - 1].texture;
      downMat.uniforms.uTexel.value.set(1 / bloomDown[i - 1].width, 1 / bloomDown[i - 1].height);
      pass(downMat, bloomDown[i]);
    }
    let src = bloomDown[BL - 1];
    for (let i = BL - 2; i >= 0; i--) {
      upMat.uniforms.tSrc.value = src.texture;
      upMat.uniforms.tCur.value = bloomDown[i].texture;
      upMat.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      pass(upMat, bloomUp[i]);
      src = bloomUp[i];
    }
    bloomTex = bloomUp[0].texture;
  }
  compMat.uniforms.tRays.value = blackTex;
  if (Q.rays && Q.post && sunScreen.on) {
    raySrcMat.uniforms.tSrc.value = sceneRT.texture;
    raySrcMat.uniforms.uTexel.value.set(1 / sceneRT.width, 1 / sceneRT.height);
    raySrcMat.uniforms.uSun.value.copy(sunScreen.uv);
    pass(raySrcMat, raysA);
    rayBlurMat.uniforms.tSrc.value = raysA.texture;
    rayBlurMat.uniforms.uSun.value.copy(sunScreen.uv);
    pass(rayBlurMat, raysB);
    compMat.uniforms.tRays.value = raysB.texture;
  }
  compMat.uniforms.tScene.value = sceneRT.texture;
  compMat.uniforms.tBloom.value = bloomTex;
  compMat.uniforms.uTime.value = G.time;
  pass(compMat, null);
}

/* =====================================================================
   Текстуры, нарисованные в коде
   ===================================================================== */
const glowTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.22, 'rgba(255,255,255,.6)'], [1, 'rgba(255,255,255,0)']]);
const shadowTex = radialTexture([[0, 'rgba(0,0,0,.8)'], [0.5, 'rgba(0,0,0,.4)'], [1, 'rgba(0,0,0,0)']]);
const noiseTex = TEX.noise;
const chevronTex = canvasTexture(128, 128, (g, w, h) => {
  g.fillStyle = '#f2c230'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#16161a';
  for (const x of [30, 74]) { g.beginPath(); g.moveTo(x + 30, 14); g.lineTo(x + 6, 64); g.lineTo(x + 30, 114); g.lineTo(x + 46, 114); g.lineTo(x + 22, 64); g.lineTo(x + 46, 14); g.fill(); }
  g.strokeStyle = '#16161a'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6);
});
function puffTexture(seed) {
  return canvasTexture(256, 128, (g, w, h) => {
    const R = mulberry32(seed);
    for (let i = 0; i < 26; i++) {
      const x = 34 + R() * 188, mid = 1 - Math.abs(x - 128) / 118;
      const y = 92 - R() * 48 * mid, r = 14 + R() * 30 * (0.45 + mid);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,.95)'); gr.addColorStop(0.6, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    }
    g.globalCompositeOperation = 'destination-out';
    const fade = g.createLinearGradient(0, 94, 0, h);
    fade.addColorStop(0, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = fade; g.fillRect(0, 94, w, h - 94);
    g.globalCompositeOperation = 'source-atop';
    const sh = g.createLinearGradient(0, 28, 0, 112);
    sh.addColorStop(0, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(126,120,176,.5)');
    g.fillStyle = sh; g.fillRect(0, 0, w, h);
  });
}
const puffTextures = [puffTexture(3), puffTexture(17), puffTexture(42)];

/* =====================================================================
   Время суток и погода
   ===================================================================== */
const PALETTES = [
  { // золотой час
    zenith: '#2a4a96', mid: '#86a3e0', horizon: '#ffd4a8', below: '#f1c6bf', sun: '#ffcb85', sunElev: 0.12, sunAz: 0.35, disc: 1,
    fog: '#edc8b9', hemiSky: '#ffe3c8', hemiGround: '#6d6890', hemiI: 1.5, sunCol: '#ffd09a', sunI: 3.1, envI: 0.55, exposure: 1.0,
    cloudLit: '#fff1e4', cloudShade: '#aaa3d2', cLit: '#fff0de', cShade: '#a796bd', cover: 0.5,
    mount: ['#8f87c3', '#ae9fd2', '#d4bdd8'], stars: 0, night: 0.08, sat: 1.08, contrast: 1.05, tint: '#fff7ee', motes: 0.8, moteCol: '#ffe2b0',
  },
  { // сумерки
    zenith: '#1e2361', mid: '#5f50a0', horizon: '#ff9c85', below: '#c98aa7', sun: '#ff8a62', sunElev: 0.025, sunAz: 1.6, disc: 1,
    fog: '#c58aa0', hemiSky: '#e6b0c2', hemiGround: '#4a4178', hemiI: 1.3, sunCol: '#ff9470', sunI: 1.5, envI: 0.5, exposure: 1.12,
    cloudLit: '#ffc8bd', cloudShade: '#7a66a6', cLit: '#ffb39a', cShade: '#6d5a99', cover: 0.55,
    mount: ['#4f437f', '#6b5996', '#9c7fa8'], stars: 0.45, night: 0.7, sat: 1.1, contrast: 1.05, tint: '#fff0f0', motes: 0.3, moteCol: '#ffc9a6',
  },
  { // ночь: вместо солнца луна
    zenith: '#050822', mid: '#111a48', horizon: '#323870', below: '#252a58', sun: '#c8d4ff', sunElev: 0.45, sunAz: 2.8, disc: 0.15,
    fog: '#252c5e', hemiSky: '#5a6cb5', hemiGround: '#1c2044', hemiI: 1.45, sunCol: '#9fb0ff', sunI: 0.9, envI: 0.65, exposure: 1.62,
    cloudLit: '#8592cf', cloudShade: '#2a2f64', cLit: '#5d6aa8', cShade: '#1c2150', cover: 0.35,
    mount: ['#1b204c', '#252c5e', '#333d74'], stars: 1, night: 1, sat: 0.92, contrast: 1.04, tint: '#eef2ff', motes: 0.9, moteCol: '#d9ff8a',
  },
  { // рассвет
    zenith: '#34519f', mid: '#9cb0e6', horizon: '#ffc5ca', below: '#efc6d9', sun: '#ffd4c0', sunElev: 0.07, sunAz: 4.3, disc: 1,
    fog: '#edc5d1', hemiSky: '#ffdfe6', hemiGround: '#7772a8', hemiI: 1.5, sunCol: '#ffcfc2', sunI: 2.7, envI: 0.55, exposure: 1.0,
    cloudLit: '#fff1f3', cloudShade: '#b3aede', cLit: '#ffe6e8', cShade: '#a59bc8', cover: 0.45,
    mount: ['#8f8cc7', '#aaa6d9', '#cfc3e2'], stars: 0.1, night: 0.3, sat: 1.06, contrast: 1.04, tint: '#fff5f6', motes: 0.6, moteCol: '#ffe0e8',
  },
  { // день
    zenith: '#2465c8', mid: '#6ea8ee', horizon: '#d8ebff', below: '#cfe0f4', sun: '#fff4dc', sunElev: 0.6, sunAz: 5.4, disc: 1,
    fog: '#cfe2f6', hemiSky: '#e8f3ff', hemiGround: '#7d88a6', hemiI: 1.55, sunCol: '#fff3e0', sunI: 3.4, envI: 0.6, exposure: 0.95,
    cloudLit: '#ffffff', cloudShade: '#a9bfe0', cLit: '#ffffff', cShade: '#a7b8d6', cover: 0.42,
    mount: ['#7d97c8', '#9db3da', '#c2d3ec'], stars: 0, night: 0, sat: 1.04, contrast: 1.04, tint: '#ffffff', motes: 0.4, moteCol: '#ffffff',
  },
];
// закат в долине замка: розово-золотое небо, тёплый низкий свет, сиреневые горы
const VALLEY_PAL = {
  zenith: '#3f3a74', mid: '#b37ca3', horizon: '#ffb98c', below: '#e3aaa2', sun: '#ffcf98', fog: '#dcab9f',
  hemiSky: '#ffd3ba', hemiGround: '#5f5a7a', hemiI: 1.35, sunCol: '#ffc58c', sunI: 2.7, envI: 0.55, exposure: 1.02,
  cloudLit: '#ffd4c2', cloudShade: '#8f709f', cLit: '#ffcaa8', cShade: '#7d6597', cover: 0.55,
  mount: ['#7b6b9c', '#9b84b2', '#caa5ba'], stars: 0, night: 0.06, sat: 1.12, contrast: 1.06, tint: '#fff1e8', motes: 1, moteCol: '#fff3e2', disc: 1,
};
const COLOR_KEYS = ['zenith', 'mid', 'horizon', 'below', 'sun', 'fog', 'hemiSky', 'hemiGround', 'sunCol', 'cloudLit', 'cloudShade', 'cLit', 'cShade', 'tint', 'moteCol'];
const NUM_KEYS = ['hemiI', 'sunI', 'envI', 'exposure', 'cover', 'stars', 'night', 'sat', 'contrast', 'disc', 'motes'];
const toPal = (p) => {
  const o = {};
  for (const k of NUM_KEYS) o[k] = p[k];
  for (const k of COLOR_KEYS) o[k] = new THREE.Color(p[k]);
  o.mount = p.mount.map((c) => new THREE.Color(c));
  if (p.sunAz !== undefined) o.sunDir = new THREE.Vector3(Math.sin(p.sunAz) * Math.cos(p.sunElev), Math.sin(p.sunElev), Math.cos(p.sunAz) * Math.cos(p.sunElev));
  return o;
};
const PAL = PALETTES.map(toPal);
const VPAL = toPal(VALLEY_PAL);
const pal = { sunDir: new THREE.Vector3(0, 1, 0), mount: [new THREE.Color(), new THREE.Color(), new THREE.Color()], phaseKey: -1 };
for (const k of NUM_KEYS) pal[k] = 0;
for (const k of COLOR_KEYS) pal[k] = new THREE.Color();
const PAL_LEN = 2600;
const weather = { wet: 0, target: 0, next: 2600 + Math.random() * 1500, flash: 0, flashTimer: 4 };

/* =====================================================================
   Путь дороги: точки через каждые SEG метров, считаются по мере езды
   ===================================================================== */
const SEG = 2, CS = 60, CHUNK_LEN = SEG * CS;
const RW = 6.2, LANE = (RW * 2) / 3, XLIM = 5.3, CLOUD_Y = 0, ALT0 = 2050;
const LANES = [-LANE, 0, LANE];
const AHEAD = 1080;
const FIELDS = ['px', 'py', 'pz', 'h', 'c', 'tx', 'ty', 'tz', 'rx', 'ry', 'rz', 'ux', 'uy', 'uz'];

const path = {
  n: 0, cap: 0, ph: [],
  init() {
    this.ph = Array.from({ length: 10 }, () => Math.random() * TAU);
    this.grow(8192);
    this.n = 1;
    this.px[0] = 0; this.pz[0] = 0; this.py[0] = this.elev(0); this.h[0] = 0; this.c[0] = this.curv(0);
  },
  grow(cap) {
    for (const f of FIELDS) { const a = new Float64Array(cap); if (this[f]) a.set(this[f]); this[f] = a; }
    this.cap = cap;
  },
  curv(s) {
    const p = this.ph;
    const start = smooth(clamp((s - 160) / 420, 0, 1));
    const env = 0.25 + 0.75 * smooth(clamp(0.5 + 0.9 * Math.sin((s * TAU) / 2300 + p[0]), 0, 1));
    const w = 0.62 * Math.sin((s * TAU) / 760 + p[1]) + 0.38 * Math.sin((s * TAU) / 290 + p[2]);
    return (start * env * w) / 115;
  },
  elev(s) {
    const p = this.ph;
    return 62 + 20 * Math.sin((s * TAU) / 1800 + p[3]) + 9 * Math.sin((s * TAU) / 610 + p[4]) + 2.5 * Math.sin((s * TAU) / 230 + p[5]);
  },
  ensure(i) { while (this.n < i + 3) this.step(); },
  step() {
    const j = this.n - 1, s = j * SEG;
    if (this.n >= this.cap) this.grow(this.cap * 2);
    const k = this.n++;
    const h = this.h[j];
    this.px[k] = this.px[j] + Math.sin(h) * SEG;
    this.pz[k] = this.pz[j] + Math.cos(h) * SEG;
    this.py[k] = this.elev(s + SEG);
    this.c[k] = this.curv(s + SEG);
    this.h[k] = h + this.c[j] * SEG;
    this.frame(j);
  },
  // T — вперёд, R — вправо, U — вверх; на поворотах дорога накренена внутрь
  frame(j) {
    const a = j > 0 ? j - 1 : j, b = j + 1;
    let tx = this.px[b] - this.px[a], ty = this.py[b] - this.py[a], tz = this.pz[b] - this.pz[a];
    const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
    let rx = -tz, rz = tx; const rl = Math.hypot(rx, rz); rx /= rl; rz /= rl;
    const ux = -rz * ty, uy = rz * tx - rx * tz, uz = rx * ty;
    const bank = clamp(-this.c[j] * 11, -0.1, 0.1), cb = Math.cos(bank), sb = Math.sin(bank);
    this.tx[j] = tx; this.ty[j] = ty; this.tz[j] = tz;
    this.rx[j] = rx * cb - ux * sb; this.ry[j] = -uy * sb; this.rz[j] = rz * cb - uz * sb;
    this.ux[j] = ux * cb + rx * sb; this.uy[j] = uy * cb; this.uz[j] = uz * cb + rz * sb;
  },
  sample(s, o) {
    const f = Math.max(0, s) / SEG, i = Math.floor(f), t = f - i;
    this.ensure(i + 1);
    for (const k of FIELDS) { const A = this[k]; o[k] = A[i] + (A[i + 1] - A[i]) * t; }
    return o;
  },
  pos(s, x, y, out, o = SMP) {
    this.sample(s, o);
    return out.set(o.px + o.rx * x + o.ux * y, o.py + o.ry * x + o.uy * y, o.pz + o.rz * x + o.uz * y);
  },
  flatPos(s, lat, out) {
    const o = this.sample(s, SMP);
    return out.set(o.px - Math.cos(o.h) * lat, o.py, o.pz + Math.sin(o.h) * lat);
  },
  nearRoad(x, z, s, radius, span = 300, step = 8) {
    for (let q = s - span; q <= s + span; q += step) {
      const o = this.sample(q, SMP2);
      if (Math.hypot(o.px - x, o.pz - z) < radius) return true;
    }
    return false;
  },
};
const SMP = {}, SMP2 = {}, SMP_CAM = {}, SMP_BIKE = {};

const _mx = new THREE.Matrix4(), _ax = new THREE.Vector3(), _ay = new THREE.Vector3(), _az = new THREE.Vector3();
function orient(obj, o, yaw = 0) {
  _ax.set(-o.rx, -o.ry, -o.rz).normalize(); // у моделей +X смотрит влево
  _ay.set(o.ux, o.uy, o.uz).normalize();
  _az.set(o.tx, o.ty, o.tz).normalize();
  _mx.makeBasis(_ax, _ay, _az);
  obj.quaternion.setFromRotationMatrix(_mx);
  if (yaw) obj.rotateY(yaw);
}

/* =====================================================================
   Небо с облаками, море облаков, хребты на горизонте
   ===================================================================== */
const skyMat = new THREE.ShaderMaterial({
  uniforms: {
    uNoise: { value: noiseTex }, uTime: U.time, uStars: { value: 0 }, uCover: { value: 0.5 }, uGain: { value: 1.18 }, uDisc: { value: 1 },
    uMoon: { value: 0 }, uMoonDir: { value: new THREE.Vector3(0, 0.4, 1).normalize() },
    uZenith: { value: pal.zenith }, uMid: { value: pal.mid }, uHorizon: { value: pal.horizon }, uBelow: { value: pal.below },
    uSun: { value: pal.sun }, uSunDir: { value: pal.sunDir }, uCLit: { value: pal.cLit }, uCShade: { value: pal.cShade },
  },
  vertexShader: /* glsl */`
    varying vec3 vDir;
    void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D uNoise; uniform float uTime, uStars, uCover, uGain, uDisc, uMoon; uniform vec3 uMoonDir;
    uniform vec3 uZenith, uMid, uHorizon, uBelow, uSun, uSunDir, uCLit, uCShade;
    varying vec3 vDir;
    float fbm(vec2 p) {
      float v = 0.0, a = 0.5;
      for (int i = 0; i < 4; i++) { v += a * texture2D(uNoise, p).r; p = p * 2.03 + vec2(0.31, 0.17); a *= 0.5; }
      return v / 0.9375;
    }
    void main() {
      vec3 d = normalize(vDir);
      float h = d.y;
      float sd = max(dot(d, uSunDir), 0.0);
      float low = 1.0 - smoothstep(0.0, 0.45, uSunDir.y);
      vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.3, h));
      col = mix(col, uZenith, smoothstep(0.25, 0.95, h));
      col = mix(col, uBelow, smoothstep(0.0, -0.3, h));
      float az = max(dot(normalize(vec3(d.x, 0.0, d.z) + 1e-5), normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-5)), 0.0);
      col += uSun * pow(az, 4.0) * (1.0 - smoothstep(-0.05, 0.35, h)) * 0.22 * low;
      col += uSun * (pow(sd, 8.0) * 0.22 + pow(sd, 64.0) * 0.55);
      float dens = 0.0;
      if (h > 0.0) {
        vec2 uv = d.xz / (h + 0.07) * 0.075 + vec2(uTime * 0.0012, uTime * 0.0005);
        float n = fbm(uv) * 0.82 + texture2D(uNoise, uv * 4.7 + 0.37).g * 0.18;
        float c1 = smoothstep(1.0 - uCover, 1.0 - uCover + 0.24, n) * smoothstep(0.0, 0.1, h);
        vec2 toSun = normalize(uSunDir.xz + vec2(1e-4)) * 0.03;
        float sh = fbm(uv + toSun) * 0.6 + fbm(uv + toSun * 2.4) * 0.4;
        float lit = clamp(0.62 + (n - sh) * 3.4, 0.0, 1.0);
        vec3 cc = mix(uCShade, uCLit, lit) * (0.85 + 0.3 * smoothstep(0.0, 0.5, h));
        cc += uSun * pow(sd, 3.0) * (0.25 + 0.9 * (1.0 - c1)) * 0.9;
        vec2 uv2 = d.xz / (h + 0.25) * vec2(0.05, 0.17) + vec2(uTime * 0.0025, 0.0);
        float c2 = smoothstep(0.56, 0.86, fbm(uv2)) * smoothstep(0.05, 0.35, h) * 0.5 * (0.4 + uCover);
        vec3 cirrus = mix(uCLit, uSun, 0.25) * 1.05 + uSun * pow(sd, 4.0) * 0.6;
        col = mix(col, cirrus, c2);
        col = mix(col, cc, c1 * 0.96);
        dens = max(c1, c2);
        if (uStars > 0.0) {
          vec3 p = floor(d * 340.0);
          float s = fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          col += uStars * step(0.9974, s) * smoothstep(0.04, 0.3, h) * (1.0 - dens) * (0.5 + 0.5 * fract(s * 913.0)) * 1.6;
        }
      }
      col += uSun * smoothstep(0.99955, 0.9998, sd) * 16.0 * uDisc * (1.0 - dens * 0.85) * step(0.0, h);
      // луна над долиной замка: большой бледный диск с пятнами и мягким ореолом
      if (uMoon > 0.001) {
        float md = dot(d, uMoonDir);
        vec3 mside = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
        vec2 mq = vec2(dot(d, mside), dot(d, cross(mside, uMoonDir))) * 26.0;
        float maria = texture2D(uNoise, mq * 0.35 + 0.21).r * 0.6 + texture2D(uNoise, mq * 0.9 + 0.6).g * 0.4;
        float disc = smoothstep(0.99905, 0.99925, md);
        vec3 mcol = vec3(1.0, 0.95, 0.86) * (0.92 - 0.22 * smoothstep(0.45, 0.75, maria));
        col = mix(col, mcol * 1.25, disc * uMoon * (1.0 - dens * 0.55));
        col += vec3(1.0, 0.92, 0.82) * pow(max(md, 0.0), 900.0) * 0.35 * uMoon;
      }
      gl_FragColor = vec4(col * uGain, 0.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  side: THREE.BackSide, depthWrite: false, fog: false,
});
const sky = new THREE.Mesh(new THREE.SphereGeometry(4700, 40, 24), skyMat);
sky.renderOrder = -10;
sky.frustumCulled = false;
scene.add(sky);
// отдельная маленькая сфера неба для карты отражений
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat));
const pmrem = new THREE.PMREMGenerator(renderer);
let envRT = null, envKey = '', envCooldown = 0;
function updateEnv(dt, force = false) {
  envCooldown -= dt;
  const key = `${pal.phaseKey}|${Math.round(weather.wet * 5)}`;
  if (!force && (key === envKey || envCooldown > 0)) return;
  envKey = key; envCooldown = 1.2;
  const rt = pmrem.fromScene(envScene, 0, 0.1, 100);
  if (envRT) envRT.dispose();
  envRT = rt;
  scene.environment = rt.texture;
}

const seaMat = new THREE.ShaderMaterial({
  uniforms: {
    uNoise: { value: noiseTex }, uTime: U.time, uOff: { value: new THREE.Vector2() }, uAmp: { value: 15 },
    uLit: { value: pal.cloudLit }, uShade: { value: pal.cloudShade }, uFog: { value: pal.fog }, uSunCol: { value: pal.sun }, uSunDir: { value: pal.sunDir },
    uFogDensity: { value: FOG_BASE },
  },
  vertexShader: /* glsl */`
    uniform sampler2D uNoise; uniform vec2 uOff; uniform float uTime, uAmp;
    varying vec3 vRel; varying vec3 vN; varying float vH; varying vec2 vQ;
    float hgt(vec2 q) {
      float a = texture2D(uNoise, (q + vec2(uTime * 1.3, uTime * 0.5)) / 640.0).r;
      float b = texture2D(uNoise, (q - vec2(uTime * 0.8, -uTime * 0.3)) / 213.33333).g;
      return (a * 0.62 + b * 0.38 - 0.5) * uAmp;
    }
    void main() {
      vec4 w = modelMatrix * vec4(position, 1.0);
      vec2 q = position.xz + uOff;
      float h = hgt(q);
      float e = 18.0;
      vN = normalize(vec3(h - hgt(q + vec2(e, 0.0)), e, h - hgt(q + vec2(0.0, e))));
      w.y += h;
      vH = h / uAmp;
      vQ = q;
      vRel = w.xyz - cameraPosition;
      gl_Position = projectionMatrix * viewMatrix * w;
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D uNoise; uniform vec3 uLit, uShade, uFog, uSunCol, uSunDir; uniform float uFogDensity;
    varying vec3 vRel; varying vec3 vN; varying float vH; varying vec2 vQ;
    void main() {
      vec3 n = normalize(vN);
      float det = texture2D(uNoise, vQ / 37.647).b;
      float wrap = (dot(n, uSunDir) + 0.55) / 1.55;
      vec3 col = mix(uShade, uLit, clamp(wrap * 0.7 + vH * 0.7 + 0.28 + (det - 0.5) * 0.3, 0.0, 1.0));
      vec3 v = normalize(vRel);
      col += uSunCol * pow(max(dot(v, uSunDir), 0.0), 7.0) * 0.55;
      float dist = length(vRel);
      float fd = dist * uFogDensity * 0.55;
      col = mix(col, uFog, 1.0 - exp(-fd * fd));
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  fog: false,
});
let sea = null;
function buildSea() {
  if (sea) { scene.remove(sea); sea.geometry.dispose(); }
  const g = new THREE.PlaneGeometry(8000, 8000, Q.seaSeg, Q.seaSeg);
  g.rotateX(-Math.PI / 2);
  sea = new THREE.Mesh(g, seaMat);
  sea.frustumCulled = false;
  sea.userData.cell = 8000 / Q.seaSeg;
  scene.add(sea);
}

function makeRidge(radius, minH, maxH, seed) {
  const N = 260, R = mulberry32(seed), ph = [R() * TAU, R() * TAU, R() * TAU, R() * TAU];
  const pos = [], t = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * TAU;
    let n = 0.5 + 0.5 * (0.5 * Math.sin(a * 3 + ph[0]) + 0.3 * Math.sin(a * 7 + ph[1]) + 0.2 * Math.sin(a * 17 + ph[2]));
    n = Math.pow(n, 1.7) + (hash(i * 3.3 + seed) - 0.5) * 0.05 + 0.04 * Math.sin(a * 41 + ph[3]);
    const h = CLOUD_Y + minH + (maxH - minH) * clamp(n, 0, 1);
    const x = Math.sin(a) * radius, z = Math.cos(a) * radius;
    pos.push(x, CLOUD_Y - 80, z, x, h, z);
    t.push(0, 1);
    if (i < N) { const b = i * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1));
  g.setIndex(idx);
  const m = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() }, uFog: { value: pal.fog }, uRim: { value: pal.sun } },
    vertexShader: /* glsl */`
      attribute float aT; varying float vT;
      void main() { vT = aT; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor, uFog, uRim; varying float vT;
      void main() {
        vec3 col = mix(uFog, uColor, smoothstep(0.0, 0.62, vT));
        col = mix(col, uRim, smoothstep(0.86, 1.0, vT) * 0.18);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.DoubleSide, fog: false,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}
const ridges = [
  { mesh: makeRidge(4300, 300, 900, 5), haze: 0.55, spin: 0.000003 },
  { mesh: makeRidge(3700, 220, 680, 9), haze: 0.38, spin: 0.000006 },
  { mesh: makeRidge(3150, 150, 480, 13), haze: 0.22, spin: 0.00001 },
];

/* =====================================================================
   Склоны вдоль дороги: профиль зависит от «режима» стороны
   (гора вверх, луг, обрыв в облака) и шума в мировых координатах
   ===================================================================== */
const EDGE = [0, 0.8, 1.8, 3.2, 5, 7.5, 10.5, 14, 18.5, 24, 30.5, 38, 46.5, 56, 67, 80];
const NE = EDGE.length;
const SNOW_Y = 170, TREE_Y = 150;
/* ---------- Долина замка ----------
   Пологие луга с одуванчиками, грунтовка вместо асфальта, замок на холме у дороги.
   Первая долина начинается прямо на старте, дальше — примерно каждые 5,6 км */
const VAL_C0 = 420, VAL_STEP = 5600, VAL_CORE = 620, VAL_FADE = 260;
const valleyIndex = (s) => Math.round((s - VAL_C0) / VAL_STEP);
const valleyCenter = (k) => VAL_C0 + k * VAL_STEP;
function valleyW(s) { return 1 - smooth(clamp((Math.abs(s - valleyCenter(valleyIndex(s))) - VAL_CORE) / VAL_FADE, 0, 1)); }
const valleySide = (k) => (k % 2 === 0 ? 1 : -1); // в первой долине замок справа, как на картинке
const VC = { k: null, s: 0, side: 1, x: 0, z: 0, y: 0, r0: 52, r1: 76 };
// замок долины: центр, высота ровной площадки на холме
function valleyCastle(k) {
  if (VC.k === k) return VC;
  const sc = valleyCenter(k) + 160, side = valleySide(k), e = 90;
  const o = path.sample(sc, {});
  const lat = side * (RW + e), fx = -Math.cos(o.h), fz = Math.sin(o.h);
  VC.k = k; VC.s = sc; VC.side = side;
  VC.x = o.px + fx * lat; VC.z = o.pz + fz * lat;
  const ey = o.py + o.ry * RW * side, e0 = 60, wx = o.px + fx * side * (RW + e0), wz = o.pz + fz * side * (RW + e0);
  VC.y = ey + terrainOffset(e0, 0.3, wx, wz) + 3;
  return VC;
}
function castleFlatten(wx, wz, wy, s) {
  if (valleyW(s) <= 0) return wy;
  const C = valleyCastle(valleyIndex(s)), d = Math.hypot(wx - C.x, wz - C.z);
  return d >= C.r1 ? wy : lerp(wy, C.y, 1 - smooth(clamp((d - C.r0) / (C.r1 - C.r0), 0, 1)));
}
function nearValleyCastle(wx, wz, s, r) {
  if (valleyW(s) <= 0) return false;
  const C = valleyCastle(valleyIndex(s));
  return Math.hypot(wx - C.x, wz - C.z) < r;
}

function sideMode(s, sgn) {
  const p = path.ph;
  const a = Math.sin((s * TAU) / 1900 + p[6]) * 1.35 + Math.sin((s * TAU) / 620 + p[7]) * 0.45;
  let m = sgn > 0 ? clamp(a, -1, 1) : clamp(-a * 0.85 + Math.sin((s * TAU) / 1300 + p[8]) * 0.45, -1, 1);
  const w = valleyW(s);
  if (w > 0) m = lerp(m, sgn === valleySide(valleyIndex(s)) ? 0.3 : -0.05, w);
  return m;
}
function terrainOffset(e, m, wx, wz) {
  const n1 = vnoise(wx * 0.011, wz * 0.011), n2 = vnoise(wx * 0.037 + 5.2, wz * 0.037 + 1.3), n3 = vnoise(wx * 0.13, wz * 0.13);
  const up = -0.3 * Math.sin(Math.min(e / 2.2, 1) * Math.PI) + Math.pow(Math.max(0, e - 1.6), 1.22) * (0.5 + 0.75 * n2) + (n1 - 0.45) * e * 0.5;
  const down = -0.15 * Math.min(e, 1) - Math.pow(Math.max(0, e - 1.2), 1.32) * (0.55 + 0.55 * n2) + (n1 - 0.5) * e * 0.25;
  const flat = (n1 - 0.5) * e * 0.22 + (n2 - 0.5) * Math.min(e, 12) * 0.12;
  let h = m >= 0 ? lerp(flat, up, smooth(m)) : lerp(flat, down, smooth(-m));
  h += (n3 - 0.5) * Math.min(e, 16) * 0.07;
  return h;
}
function colWeights(c0, c1, f) {
  const cols = [], cum = [];
  let t = 0;
  for (let c = c0; c < c1; c++) { t += (EDGE[c + 1] - EDGE[c]) * f(EDGE[c]); cols.push(c); cum.push(t); }
  return { cols, cum, total: t };
}
function pickCol(W, r) {
  const x = r * W.total;
  for (let i = 0; i < W.cum.length; i++) if (x <= W.cum[i]) return W.cols[i];
  return W.cols[W.cols.length - 1];
}
const GRASS_COLS = colWeights(1, 10, (e) => 1 / (1 + e / 16));
const FLOWER_COLS = colWeights(1, 6, () => 1);
const TREE_COLS = colWeights(4, NE - 1, () => 1);
const ROCK_COLS = colWeights(2, NE - 1, () => 1);
const TC = {
  grass1: new THREE.Color('#52802f'), grass2: new THREE.Color('#93b04a'), dry: new THREE.Color().setRGB(0.62, 0.48, 0.24), rock1: new THREE.Color('#877e78'),
  rock2: new THREE.Color('#5e5863'), snow: new THREE.Color('#eef2f8'), gravel: new THREE.Color('#90877a'),
};
const FLOWER_COLORS = ['#f4f1ea', '#f2cc3c', '#9a74e0', '#ec8fb8', '#79a6ee'].map((c) => new THREE.Color(c));

/* ---------- материалы мира ---------- */
const SNOW_STRIP = { value: SNOW_Y }, SNOW_MASSIF = { value: 300 };
const roadMat = enhance(new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0 }), { mist: false, road: true });
const terrainMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { terrain: { snowY: SNOW_STRIP, scale: [3, 1] } });
const railMat = enhance(new THREE.MeshStandardMaterial({ color: '#c3c8d0', metalness: 0.85, roughness: 0.3, side: THREE.DoubleSide }), { mist: false });
const propsMat = enhance(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.15, side: THREE.DoubleSide }), { mist: false });
const reflMat = new THREE.MeshStandardMaterial({ color: '#ff8a1c', emissive: '#ff7a12', emissiveIntensity: 0.3, roughness: 0.4, side: THREE.DoubleSide });
const signMat = enhance(new THREE.MeshStandardMaterial({ map: chevronTex, emissiveMap: chevronTex, emissive: '#ffffff', emissiveIntensity: 0, roughness: 0.5 }), { mist: false });
const wallMat = enhance(new THREE.MeshStandardMaterial({ map: TEX.wall, normalMap: TEX.wallN, roughness: 0.9, side: THREE.DoubleSide }), { mist: false });
const grassMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), { wind: 1, upNormals: true, trans: true });
const flowerMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { wind: 1, trans: true });
const treeMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { wind: 0.004, trans: true });
const leafMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { wind: 0.006, trans: true });
const boulderMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }));
const grassGeo = makeGrassGeo(5);
const bloomGeo = makeDandelionGeo('bloom'), puffGeo = makeDandelionGeo('puff');
const pineGeo = makePineGeo(1);
const leafGeo = makeBroadleafGeo(4);
const boulderGeo = makeBoulderGeo(2);
// камешки у грунтовки: простая огранка, их много
const pebbleGeo = (() => { const g = new THREE.IcosahedronGeometry(1, 0); g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3)); return g; })();

const C = (hex) => new THREE.Color(hex);
const POST_COL = C('#8d939c'), WHITE_POST = C('#e9e6df'), BLACK_BAND = C('#202126'), SIGN_POST = C('#6c717b');
function pushBox(B, cx, cy, cz, ax, ay, az, hx, hy, hz, col) {
  const base = B.p.length / 3;
  for (let n = 0; n < 8; n++) {
    const sx = n & 1 ? hx : -hx, sy = n & 2 ? hy : -hy, sz = n & 4 ? hz : -hz;
    B.p.push(cx + ax[0] * sx + ay[0] * sy + az[0] * sz, cy + ax[1] * sx + ay[1] * sy + az[1] * sz, cz + ax[2] * sx + ay[2] * sy + az[2] * sz);
    if (B.c) B.c.push(col.r, col.g, col.b);
  }
  for (const f of [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]) B.i.push(base + f);
}
function geometryFrom(B, normals = true) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(B.p, 3));
  if (B.c) g.setAttribute('color', new THREE.Float32BufferAttribute(B.c, 3));
  if (B.n) g.setAttribute('normal', new THREE.Float32BufferAttribute(B.n, 3));
  if (B.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(B.uv, 2));
  g.setIndex(B.i);
  if (normals && !B.n) g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

const _tA = new THREE.Vector3(), _tB = new THREE.Vector3(), _tN = new THREE.Vector3(), _c = new THREE.Color(), _c2 = new THREE.Color();
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _sc = new THREE.Vector3(), _pp = new THREE.Vector3(), _nn = new THREE.Vector3();
const UPV = new THREE.Vector3(0, 1, 0);

function buildChunk(k) {
  const i0 = k * CS;
  path.ensure(i0 + CS + 4);
  const P = path, ox = P.px[i0], oy = P.py[i0], oz = P.pz[i0];
  const R = mulberry32(k * 7919 + 13);
  const ROWS = CS + 3;
  const grid = [new Float32Array(ROWS * NE * 3), new Float32Array(ROWS * NE * 3)];
  const nrm = [new Float32Array(ROWS * NE * 3), new Float32Array(ROWS * NE * 3)];
  const col = [new Float32Array(ROWS * NE * 3), new Float32Array(ROWS * NE * 3)];
  const grassy = [new Float32Array(ROWS * NE), new Float32Array(ROWS * NE)];
  const modes = [new Float32Array(ROWS), new Float32Array(ROWS)];
  for (let sd = 0; sd < 2; sd++) {
    const sgn = sd ? 1 : -1, G = grid[sd];
    for (let r = 0; r < ROWS; r++) {
      const i = Math.max(0, i0 + r - 1), s = i * SEG;
      const px = P.px[i], py = P.py[i], pz = P.pz[i], fx = -Math.cos(P.h[i]), fz = Math.sin(P.h[i]);
      const ex = px + P.rx[i] * RW * sgn, ey = py + P.ry[i] * RW * sgn, ez = pz + P.rz[i] * RW * sgn;
      const m = sideMode(s, sgn);
      modes[sd][r] = m;
      for (let c = 0; c < NE; c++) {
        const o = (r * NE + c) * 3;
        let wx, wy, wz;
        if (c === 0) { wx = ex; wy = ey - 0.03; wz = ez; }
        else {
          const lat = sgn * (RW + EDGE[c]);
          wx = px + fx * lat; wz = pz + fz * lat;
          wy = castleFlatten(wx, wz, Math.max(ey + terrainOffset(EDGE[c], m, wx, wz), CLOUD_Y - 30), s);
        }
        G[o] = wx - ox; G[o + 1] = wy - oy; G[o + 2] = wz - oz;
      }
    }
    // нормали по соседям сетки (в том числе за краями куска — без швов)
    const N = nrm[sd], CC = col[sd], GR = grassy[sd];
    for (let r = 1; r < ROWS - 1; r++) {
      for (let c = 0; c < NE; c++) {
        const o = (r * NE + c) * 3;
        const a = ((r + 1) * NE + c) * 3, b = ((r - 1) * NE + c) * 3;
        const c1 = (r * NE + Math.min(NE - 1, c + 1)) * 3, c0 = (r * NE + Math.max(0, c - 1)) * 3;
        _tA.set(G[a] - G[b], G[a + 1] - G[b + 1], G[a + 2] - G[b + 2]);
        _tB.set(G[c1] - G[c0], G[c1 + 1] - G[c0 + 1], G[c1 + 2] - G[c0 + 2]);
        _tN.crossVectors(_tA, _tB);
        if (_tN.y < 0) _tN.negate();
        _tN.normalize();
        N[o] = _tN.x; N[o + 1] = _tN.y; N[o + 2] = _tN.z;
        // оттенок травы (сухие пятна), затенение впадин; скалу и снег рисует шейдер по крутизне и высоте
        const wx = G[o] + ox, wy = G[o + 1] + oy, wz = G[o + 2] + oz, slope = 1 - _tN.y;
        const n2 = vnoise(wx * 0.013 + 7, wz * 0.013 + 3);
        let ao = 1;
        if (c > 0 && c < NE - 1) ao = clamp(1 + (G[o + 1] - (G[c0 + 1] + G[c1 + 1]) * 0.5) * 0.22, 0.72, 1.08);
        _c.setRGB(0.45, 0.45, 0.45).lerp(TC.dry, smooth(clamp((n2 - 0.55) * 3, 0, 1)) * 0.75).multiplyScalar(ao * (0.92 + vnoise(wx * 0.05, wz * 0.05) * 0.16));
        CC[o] = _c.r; CC[o + 1] = _c.g; CC[o + 2] = _c.b;
        const rk = smooth(clamp((slope - 0.26) / 0.2, 0, 1));
        const sn = smooth(clamp((wy - SNOW_Y + (n2 - 0.5) * 40) / 25, 0, 1)) * (1 - smooth(clamp((slope - 0.45) / 0.25, 0, 1)));
        GR[r * NE + c] = (1 - rk) * (1 - sn) * (c >= 1 ? 1 : 0) * (wy > CLOUD_Y + 9 ? 1 : 0);
      }
    }
  }

  const group = new THREE.Group();
  group.position.set(ox, oy, oz);

  // ---- склоны ----
  const T = { p: [], n: [], c: [], uv: [], i: [], d: [] };
  const uOff = (i0 * SEG) % 24;
  for (let sd = 0; sd < 2; sd++) {
    const base = T.p.length / 3, G = grid[sd], N = nrm[sd], CC = col[sd];
    for (let r = 1; r <= CS + 1; r++) {
      let along = 0;
      for (let c = 0; c < NE; c++) {
        const o = (r * NE + c) * 3;
        if (c > 0) along += Math.hypot(G[o] - G[o - 3], G[o + 1] - G[o - 2], G[o + 2] - G[o - 1]);
        T.p.push(G[o], G[o + 1], G[o + 2]);
        T.n.push(N[o], N[o + 1], N[o + 2]);
        T.c.push(CC[o], CC[o + 1], CC[o + 2]);
        T.d.push(c === 0 ? 1 : c === 1 ? 0.8 : c === 2 ? 0.25 : 0);
        T.uv.push((uOff + (r - 1) * SEG) / 12, along / 12);
      }
    }
    for (let j = 0; j < CS; j++) {
      for (let c = 0; c < NE - 1; c++) {
        const a = base + j * NE + c, b = a + 1, d = a + NE, e = d + 1;
        if (sd) T.i.push(a, b, d, b, e, d); else T.i.push(a, d, b, b, d, e);
      }
    }
  }
  const tg = geometryFrom(T);
  tg.setAttribute('aDirt', new THREE.Float32BufferAttribute(T.d, 1));
  const terrain = new THREE.Mesh(tg, terrainMat);
  terrain.receiveShadow = true;
  terrain.castShadow = Q.terrainShadow && Q.shadows;
  group.add(terrain);

  // ---- дорога ----
  const vOff = ((i0 * SEG) / 20) % 1;
  const RD = { p: [], n: [], uv: [], i: [] }, RV = [];
  for (let j = 0; j <= CS; j++) {
    const i = i0 + j, vw = valleyW(i * SEG);
    RV.push(vw, vw);
    const x = P.px[i] - ox, y = P.py[i] - oy, z = P.pz[i] - oz;
    RD.p.push(x - P.rx[i] * RW, y - P.ry[i] * RW, z - P.rz[i] * RW, x + P.rx[i] * RW, y + P.ry[i] * RW, z + P.rz[i] * RW);
    RD.n.push(P.ux[i], P.uy[i], P.uz[i], P.ux[i], P.uy[i], P.uz[i]);
    const v = vOff + (j * SEG) / 20;
    RD.uv.push(0, v, 1, v);
    if (j < CS) { const b = j * 2; RD.i.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); }
  }
  const roadGeo = geometryFrom(RD);
  roadGeo.setAttribute('aVal', new THREE.Float32BufferAttribute(RV, 1));
  const road = new THREE.Mesh(roadGeo, roadMat);
  road.receiveShadow = true;
  group.add(road);

  // ---- отбойники над обрывом, столбики, катафоты, знаки на поворотах ----
  const WP = [[0, -0.17], [0.05, -0.12], [0.05, -0.04], [0, 0], [0.05, 0.04], [0.05, 0.12], [0, 0.17]];
  const RL = { p: [], i: [] }, PR = { p: [], c: [], i: [] }, RF = { p: [], i: [] }, SG = { p: [], uv: [], i: [] };
  for (let sd = 0; sd < 2; sd++) {
    const sgn = sd ? 1 : -1;
    const has = (j) => modes[sd][j + 1] < -0.22;
    const rowBase = [];
    for (let j = 0; j <= CS; j++) {
      rowBase.push(RL.p.length / 3);
      const i = i0 + j, x = P.px[i] - ox, y = P.py[i] - oy, z = P.pz[i] - oz;
      for (const [out, up] of WP) {
        const lat = sgn * (RW + 0.45 - out), hh = 0.62 + up;
        RL.p.push(x + P.rx[i] * lat + P.ux[i] * hh, y + P.ry[i] * lat + P.uy[i] * hh, z + P.rz[i] * lat + P.uz[i] * hh);
      }
      const Rv = [P.rx[i], P.ry[i], P.rz[i]], Uv = [P.ux[i], P.uy[i], P.uz[i]], Tv = [P.tx[i], P.ty[i], P.tz[i]];
      const at = (lat, hh) => [x + Rv[0] * lat + Uv[0] * hh, y + Rv[1] * lat + Uv[1] * hh, z + Rv[2] * lat + Uv[2] * hh];
      if (has(j)) {
        if (i % 2 === 0) { const p = at(sgn * (RW + 0.55), 0.36); pushBox(PR, p[0], p[1], p[2], Rv, Uv, Tv, 0.05, 0.4, 0.045, POST_COL); }
      } else if (i % 12 === 0 && valleyW(i * SEG) < 0.3) {
        const p = at(sgn * (RW + 0.9), 0.5);
        pushBox(PR, p[0], p[1], p[2], Rv, Uv, Tv, 0.06, 0.5, 0.05, WHITE_POST);
        const b = at(sgn * (RW + 0.9), 0.86);
        pushBox(PR, b[0], b[1], b[2], Rv, Uv, Tv, 0.063, 0.1, 0.053, BLACK_BAND);
        pushBox(RF, b[0] - Tv[0] * 0.056, b[1] - Tv[1] * 0.056, b[2] - Tv[2] * 0.056, Rv, Uv, Tv, 0.03, 0.05, 0.004);
      }
      // шевроны на внешней стороне крутого поворота
      const cv = P.c[i];
      if (sd === 0 && Math.abs(cv) > 1 / 185 && i % 9 === 0 && valleyW(i * SEG) < 0.3) {
        const so = cv > 0 ? 1 : -1, lat = so * (RW + 1.4);
        const p = at(lat, 0.62);
        pushBox(PR, p[0], p[1], p[2], Rv, Uv, Tv, 0.035, 0.62, 0.035, SIGN_POST);
        const cx = at(lat, 1.45), hw = 0.36, hh = 0.3, bi = SG.p.length / 3;
        const u0 = cv > 0 ? 0 : 1, u1 = 1 - u0;
        for (const [a, b, u, v] of [[-1, -1, u0, 0], [1, -1, u1, 0], [-1, 1, u0, 1], [1, 1, u1, 1]]) {
          SG.p.push(cx[0] + Rv[0] * a * hw + Uv[0] * b * hh - Tv[0] * 0.05, cx[1] + Rv[1] * a * hw + Uv[1] * b * hh - Tv[1] * 0.05, cx[2] + Rv[2] * a * hw + Uv[2] * b * hh - Tv[2] * 0.05);
          SG.uv.push(u, v);
        }
        SG.i.push(bi, bi + 1, bi + 2, bi + 1, bi + 3, bi + 2);
      }
    }
    for (let j = 0; j < CS; j++) {
      if (!has(j) || !has(j + 1)) continue;
      for (let k2 = 0; k2 < WP.length - 1; k2++) {
        const a = rowBase[j] + k2, b = a + 1, d = rowBase[j + 1] + k2, e = d + 1;
        RL.i.push(a, b, d, b, e, d);
      }
    }
  }
  if (RL.i.length) { const m = new THREE.Mesh(geometryFrom(RL), railMat); m.castShadow = Q.shadows; m.receiveShadow = true; group.add(m); }
  if (PR.i.length) { const m = new THREE.Mesh(geometryFrom(PR), propsMat); m.castShadow = Q.shadows; group.add(m); }
  if (RF.i.length) group.add(new THREE.Mesh(geometryFrom(RF), reflMat));
  if (SG.i.length) group.add(new THREE.Mesh(geometryFrom(SG), signMat));
  // подпорная стена из камня там, где дорога врезана в склон
  const WL = { p: [], n: [], uv: [], i: [] };
  for (let sd = 0; sd < 2; sd++) {
    const sgn = sd ? 1 : -1, G = grid[sd];
    const wallAt = (r) => modes[sd][r] > 0.35;
    let prev = -1;
    for (let r = 1; r <= CS + 1; r++) {
      if (!wallAt(r)) { prev = -1; continue; }
      const i = i0 + r - 1, x = P.px[i] - ox, y = P.py[i] - oy, z = P.pz[i] - oz;
      const lat = sgn * (RW + 1.85), fx = -Math.cos(P.h[i]), fz = Math.sin(P.h[i]);
      const bx = x + fx * lat, bz = z + fz * lat;
      const y0 = G[(r * NE + 1) * 3 + 1] - 0.4, y1 = Math.max(G[(r * NE + 3) * 3 + 1] + 0.12, y0 + 0.9);
      const b = WL.p.length / 3, along = ((r - 1) * SEG) / 2.4;
      WL.p.push(bx, y0, bz, bx, y1, bz);
      WL.n.push(-fx * sgn, 0, -fz * sgn, -fx * sgn, 0, -fz * sgn);
      WL.uv.push(along, y0 / 2.4, along, y1 / 2.4);
      if (prev >= 0) { if (sd) WL.i.push(prev, prev + 1, b, b, prev + 1, b + 1); else WL.i.push(prev, b, prev + 1, b, b + 1, prev + 1); }
      prev = b;
    }
  }
  if (WL.i.length) { const m = new THREE.Mesh(geometryFrom(WL), wallMat); m.receiveShadow = true; group.add(m); }

  scene.add(group);
  const ch = { group, grass: null, flowers: null, trees: null, leafy: null, s0: k * CHUNK_LEN, veg: null };
  // ---- растительность строится отдельно, в следующих кадрах: так не бывает рывков ----
  ch.veg = () => {
    const tmpPos = new Float32Array(3), tmpNrm = new Float32Array(3), tmpCol = new Float32Array(3);
    const sMid = (i0 + CS / 2) * SEG, vw = valleyW(sMid);
    const noCastle = (wx, wz) => !nearValleyCastle(wx, wz, sMid, 78);
    const sampleGrid = (sd, j, fj, c, fc) => {
      const G = grid[sd], N = nrm[sd], CC = col[sd], GR = grassy[sd];
      const r = j + 1;
      const i00 = r * NE + c, i01 = i00 + 1, i10 = i00 + NE, i11 = i10 + 1;
      const w00 = (1 - fj) * (1 - fc), w01 = (1 - fj) * fc, w10 = fj * (1 - fc), w11 = fj * fc;
      for (let q = 0; q < 3; q++) {
        tmpPos[q] = G[i00 * 3 + q] * w00 + G[i01 * 3 + q] * w01 + G[i10 * 3 + q] * w10 + G[i11 * 3 + q] * w11;
        tmpNrm[q] = N[i00 * 3 + q] * w00 + N[i01 * 3 + q] * w01 + N[i10 * 3 + q] * w10 + N[i11 * 3 + q] * w11;
        tmpCol[q] = CC[i00 * 3 + q] * w00 + CC[i01 * 3 + q] * w01 + CC[i10 * 3 + q] * w10 + CC[i11 * 3 + q] * w11;
      }
      return GR[i00] * w00 + GR[i01] * w01 + GR[i10] * w10 + GR[i11] * w11;
    };
    const scatter = (geo, mat, count, W, accept, place) => {
      if (count <= 0) return null;
      const mesh = new THREE.InstancedMesh(geo, mat, count);
      let n = 0;
      for (let t = 0; t < count * 2.2 && n < count; t++) {
        const sd = R() < 0.5 ? 0 : 1, j = Math.floor(R() * CS), fj = R(), c = pickCol(W, R()), fc = R();
        const g = sampleGrid(sd, j, fj, c, fc);
        if (!accept(g, tmpNrm[1], tmpPos[1] + oy, tmpPos[0] + ox, tmpPos[2] + oz)) continue;
        place(_m4, _c);
        mesh.setMatrixAt(n, _m4);
        mesh.setColorAt(n, _c);
        n++;
      }
      if (!n) { mesh.dispose(); return null; }
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.receiveShadow = true;
      group.add(mesh);
      return mesh;
    };
    const tiltTo = (amount) => {
      _nn.set(tmpNrm[0], tmpNrm[1], tmpNrm[2]).normalize().lerp(UPV, 1 - amount).normalize();
      _q.setFromUnitVectors(UPV, _nn);
      _q2.setFromAxisAngle(UPV, R() * TAU);
      return _q.multiply(_q2);
    };
    ch.grass = scatter(grassGeo, grassMat, Q.grass, GRASS_COLS,
      (g, ny) => ny > 0.72 && g > 0.45 + R() * 0.35,
      (m, c) => {
        const s = 0.8 + R() * 0.65;
        m.compose(_pp.set(tmpPos[0], tmpPos[1] - 0.02, tmpPos[2]), tiltTo(0.6), _sc.set(s, s * (0.85 + R() * 0.5), s));
        const v = (0.85 + R() * 0.35) * 2.2;
        c.setRGB(tmpCol[0] * 0.15 * v, tmpCol[1] * 0.25 * v, tmpCol[2] * 0.05 * v);
      });
    // луг одуванчиков: жёлтые цветки и белые пушистые головки
    const dandelion = (m, c) => {
      const s = 1.0 + R() * 0.55, v = 0.9 + R() * 0.18;
      m.compose(_pp.set(tmpPos[0], tmpPos[1] - 0.02, tmpPos[2]), tiltTo(0.3), _sc.set(s, s * (0.85 + R() * 0.35), s));
      c.setRGB(v, v, v * 0.97);
    };
    // в долине одуванчиков больше: сплошной луг, как на картинке
    const fl = Math.round(Q.flowers * (1 + 1.2 * vw));
    ch.flowers = scatter(bloomGeo, flowerMat, fl, FLOWER_COLS, (g, ny, wy, wx, wz) => ny > 0.76 && g > 0.55 && R() < 0.85 && noCastle(wx, wz), dandelion);
    ch.seedheads = scatter(puffGeo, flowerMat, Math.round(fl * 0.32), FLOWER_COLS, (g, ny, wy, wx, wz) => ny > 0.76 && g > 0.55 && R() < 0.85 && noCastle(wx, wz), dandelion);
    // камни по краям грунтовки
    if (vw > 0.05) {
      const stones = new THREE.InstancedMesh(pebbleGeo, boulderMat, CS * 2);
      let n = 0;
      for (let j = 0; j < CS; j++) {
        const i = i0 + j;
        for (const sgn of [-1, 1]) {
          if (R() > 0.7 * valleyW(i * SEG)) continue;
          const lat = sgn * (RW - 0.35 + R() * 0.9), sc = 0.22 + Math.pow(R(), 2) * 0.42;
          _pp.set(P.px[i] + P.rx[i] * lat - ox, P.py[i] + P.ry[i] * lat - oy - sc * 0.25, P.pz[i] + P.rz[i] * lat - oz);
          _q.setFromEuler(new THREE.Euler(R() * 0.4, R() * TAU, R() * 0.4));
          _m4.compose(_pp, _q, _sc.set(sc * (1 + R() * 0.5), sc * (0.6 + R() * 0.4), sc * (1 + R() * 0.5)));
          stones.setMatrixAt(n, _m4);
          const v = 0.2 + R() * 0.14;
          stones.setColorAt(n, _c.setRGB(v, v * 0.96, v * 1.04));
          n++;
        }
      }
      if (n) { stones.count = n; stones.instanceMatrix.needsUpdate = true; stones.instanceColor.needsUpdate = true; stones.computeBoundingSphere(); stones.receiveShadow = true; group.add(stones); ch.stones = stones; }
      else stones.dispose();
    }
    const forest = (wx, wz) => vnoise(wx * 0.012 + 3, wz * 0.012 + 7);
    ch.trees = scatter(pineGeo, treeMat, Q.trees, TREE_COLS,
      (g, ny, wy, wx, wz) => ny > 0.74 && wy < TREE_Y + vnoise(wx * 0.02, wz * 0.02) * 30 && wy > 55 && forest(wx, wz) > 0.4 + R() * 0.22 && noCastle(wx, wz),
      (m, c) => {
        const s = 0.7 + R() * 0.8;
        m.compose(_pp.set(tmpPos[0], tmpPos[1] - 0.35, tmpPos[2]), tiltTo(0.08), _sc.set(s, s * (0.9 + R() * 0.35), s));
        const v = 0.82 + R() * 0.35;
        c.setRGB(v, v * (0.95 + R() * 0.1), v);
      });
    if (ch.trees) ch.trees.castShadow = Q.shadows;
    ch.leafy = scatter(leafGeo, leafMat, Q.leafy, TREE_COLS,
      (g, ny, wy, wx, wz) => ny > 0.8 && wy < 95 && wy > CLOUD_Y + 10 && g > 0.5 && forest(wx + 40, wz) > 0.45 + R() * 0.2 && noCastle(wx, wz),
      (m, c) => {
        const s = 0.8 + R() * 0.6;
        m.compose(_pp.set(tmpPos[0], tmpPos[1] - 0.2, tmpPos[2]), tiltTo(0.05), _sc.set(s, s * (0.9 + R() * 0.3), s));
        const v = 0.85 + R() * 0.3;
        c.setRGB(v * (0.95 + R() * 0.15), v, v * 0.9);
      });
    if (ch.leafy) ch.leafy.castShadow = Q.shadows;
    const rocks = scatter(boulderGeo, boulderMat, Q.rocks, ROCK_COLS,
      (g, ny, wy, wx, wz) => ny > 0.45 && (g < 0.6 || R() < 0.25) && noCastle(wx, wz),
      (m, c) => {
        const s = 0.4 + Math.pow(R(), 2) * 2.4;
        m.compose(_pp.set(tmpPos[0], tmpPos[1] - s * 0.2, tmpPos[2]), tiltTo(0.7), _sc.set(s, s * (0.7 + R() * 0.5), s * (0.8 + R() * 0.4)));
        const v = 0.85 + R() * 0.3;
        c.setRGB(v, v, v);
      });
    if (rocks) rocks.castShadow = Q.shadows;
    ch.veg = null;
  };
  return ch;
}
const chunks = new Map();
const stats = { chunkMs: 0, vegMs: 0 };
function disposeChunk(ch) {
  ch.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); else if (o.geometry) o.geometry.dispose(); });
  scene.remove(ch.group);
}
function updateChunks(s, force = false) {
  const k0 = Math.max(0, Math.floor((s - 60) / CHUNK_LEN));
  const k1 = Math.floor((s + AHEAD) / CHUNK_LEN);
  for (const [k, ch] of chunks) {
    if (k < k0 || k > k1) { disposeChunk(ch); chunks.delete(k); }
  }
  let built = 0;
  for (let k = k0; k <= k1; k++) {
    if (!chunks.has(k)) {
      const t0 = performance.now();
      const ch = buildChunk(k);
      chunks.set(k, ch);
      if (force) ch.veg();
      stats.chunkMs = performance.now() - t0;
      if (!force && ++built >= 1) break;
    }
  }
  if (!built) {
    // одна порция растительности за кадр, ближние куски первыми
    let next = null;
    for (const ch of chunks.values()) if (ch.veg && (!next || ch.s0 < next.s0)) next = ch;
    if (next) { const t0 = performance.now(); next.veg(); stats.vegMs = performance.now() - t0; }
  }
  for (const ch of chunks.values()) {
    const d = Math.max(0, ch.s0 - s, s - (ch.s0 + CHUNK_LEN));
    if (ch.grass) ch.grass.visible = d < Q.grassDist;
    if (ch.flowers) ch.flowers.visible = d < Q.grassDist * 0.7;
    if (ch.seedheads) ch.seedheads.visible = d < Q.grassDist * 0.7;
    if (ch.trees) ch.trees.visible = d < 820;
    if (ch.leafy) ch.leafy.visible = d < 700;
  }
}
function rebuildChunks() {
  for (const ch of chunks.values()) disposeChunk(ch);
  chunks.clear();
  updateChunks(rider.s, true);
}

/* =====================================================================
   Даль: горы со снегом, скалы из облаков, клубы облаков
   ===================================================================== */
const mountainMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { fogScale: 0.4, lamp: false, terrain: { snowY: SNOW_MASSIF, scale: [1 / 60, 2], tri: true } });
let massifGeos = [];
function buildMassifGeos() {
  for (const g of massifGeos) g.dispose();
  massifGeos = [11, 23, 37, 41, 59, 67].map((sd) => makeMassifGeo(sd, Q.massifN));
}
buildMassifGeos();
const mountains = [];
const _p = new THREE.Vector3();
function placeMountain(o, s0, s1) {
  for (let tries = 0; tries < 12; tries++) {
    const s = rr(s0, s1), side = Math.random() < 0.5 ? -1 : 1;
    const half = rr(850, 1600), h = rr(520, 1100), lat = side * rr(half * 0.75 + 450, half + 1700);
    path.flatPos(s, lat, _p);
    if (path.nearRoad(_p.x, _p.z, s, half * 0.92 + 140, half + 1300, 20)) continue;
    o.mesh.position.set(_p.x, CLOUD_Y - 40, _p.z);
    o.mesh.scale.set(half, h, half);
    o.mesh.rotation.y = Math.random() * TAU;
    o.s = s; o.rad = half;
    o.mesh.visible = true;
    return;
  }
  o.s = s1; o.mesh.visible = false;
}
function initMountains(s) {
  for (let i = 0; i < 7; i++) {
    const mesh = new THREE.Mesh(massifGeos[i % massifGeos.length], mountainMat);
    scene.add(mesh);
    const o = { mesh, s: 0, rad: 900 };
    placeMountain(o, s + 200, s + 3200);
    mountains.push(o);
  }
}

const spireMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { lamp: false });
const spireGeos = [0, 1, 2, 3].map((v) => {
  const R = mulberry32(100 + v);
  const g = new THREE.CylinderGeometry(0.16 + R() * 0.22, 1, 1, 9, 8, false);
  g.translate(0, 0.5, 0);
  const pos = g.attributes.position, colA = [];
  const top = C('#b09080'), mid = C('#8a6c62'), low = C('#6e6584');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const k = hash(Math.round(x * 100) * 0.37 + Math.round(y * 100) * 1.71 + Math.round(z * 100) * 2.93 + v * 13);
    pos.setXYZ(i, x * (0.8 + k * 0.4), y + (y > 0.01 && y < 0.99 ? (k - 0.5) * 0.05 : 0), z * (0.8 + k * 0.4));
    const c = y > 0.6 ? mid.clone().lerp(top, (y - 0.6) / 0.4) : low.clone().lerp(mid, y / 0.6);
    c.multiplyScalar(0.9 + k * 0.2);
    colA.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(colA, 3));
  g.computeVertexNormals();
  return g;
});
/* Замок на скале над облаками: появляется в стороне от дороги примерно раз в два-три километра */
const castleParts = makeCastle(7);
const pedestalGeo = makePedestalGeo(3);
const castleStoneMat = enhance(new THREE.MeshLambertMaterial({ vertexColors: true }), { lamp: false, fogScale: 0.55, castle: 'stone' });
const castleRoofMat = enhance(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.15 }), { lamp: false, fogScale: 0.55, mist: false, castle: 'roof' });
const castleGlowMat = enhance(new THREE.MeshLambertMaterial({ color: 0x000000, emissive: '#ffc977', emissiveIntensity: 0.2 }), { lamp: false, fogScale: 0.55, mist: false });
const castles = [];
const _road = new THREE.Vector3(), CASTLE_SCALE = 1.3;
function placeCastle(o, s0, s1) {
  for (let tries = 0; tries < 12; tries++) {
    // ставим со стороны обрыва: со стороны склона замок закроет гора; в долинах свой замок
    const s = rr(s0, s1), mP = sideMode(s, 1), mN = sideMode(s, -1);
    if (valleyW(s) > 0 || valleyW(s + 400) > 0 || valleyW(s - 400) > 0) continue;
    if (Math.min(mP, mN) > -0.15) continue;
    const side = mP < mN ? 1 : -1, lat = side * rr(210, 340);
    path.flatPos(s, lat, _p);
    if (path.nearRoad(_p.x, _p.z, s, 190, 700, 12)) continue;
    path.flatPos(s, 0, _road);
    const top = _road.y + rr(4, 30);
    o.group.position.set(_p.x, top, _p.z);
    o.group.scale.setScalar(CASTLE_SCALE);
    // ворота смотрят на дорогу
    o.group.rotation.y = Math.atan2(_p.x - _road.x, _p.z - _road.z) + rr(-0.35, 0.35);
    o.pedestal.scale.set(49, (top - (CLOUD_Y - 30)) / CASTLE_SCALE, 49);
    o.s = s;
    o.group.visible = true;
    return;
  }
  o.s = s1; o.group.visible = false;
}
function initCastles(s) {
  for (let i = 0; i < 2; i++) {
    const group = new THREE.Group();
    const pedestal = new THREE.Mesh(pedestalGeo, spireMat);
    group.add(pedestal, new THREE.Mesh(castleParts.stone, castleStoneMat), new THREE.Mesh(castleParts.roof, castleRoofMat), new THREE.Mesh(castleParts.glow, castleGlowMat));
    scene.add(group);
    const o = { group, pedestal, s: 0 };
    placeCastle(o, i === 0 ? s + 420 : s + 1900, i === 0 ? s + 700 : s + 2900);
    castles.push(o);
  }
}
/* Замок долины: на ровной площадке холма у дороги, ниже по склону — стена с башнями,
   у самой дороги беседка и фонари */
const VC_SCALE = 1.2;
const vCastle = { group: new THREE.Group(), extras: null, k: null };
{
  const g = vCastle.group;
  vCastle.pedestal = new THREE.Mesh(pedestalGeo, spireMat);
  g.add(vCastle.pedestal, new THREE.Mesh(castleParts.stone, castleStoneMat), new THREE.Mesh(castleParts.roof, castleRoofMat), new THREE.Mesh(castleParts.glow, castleGlowMat));
  g.visible = false;
  scene.add(g);
}
// высота местности в точке (s, lat) — как её строят куски склонов
function groundAt(s, lat, out) {
  const o = path.sample(s, SMP2), sgn = lat < 0 ? -1 : 1, e = Math.max(0, Math.abs(lat) - RW);
  const fx = -Math.cos(o.h), fz = Math.sin(o.h), wx = o.px + fx * lat, wz = o.pz + fz * lat, ey = o.py + o.ry * RW * sgn;
  return out.set(wx, castleFlatten(wx, wz, Math.max(ey + terrainOffset(e, sideMode(s, sgn), wx, wz), CLOUD_Y - 30), s), wz);
}
function placeValleyCastle(k) {
  const C = valleyCastle(k), g = vCastle.group, o = path.sample(C.s, SMP2);
  vCastle.k = k;
  g.position.set(C.x, C.y, C.z);
  g.rotation.y = Math.atan2(C.x - o.px, C.z - o.pz);
  g.scale.setScalar(VC_SCALE);
  // скала только под площадкой: на склоне её прячет земля, видна лишь там, где холм обрывается к облакам
  vCastle.pedestal.scale.set(35, (C.y - (CLOUD_Y - 30)) / VC_SCALE, 35);
  if (vCastle.extras) { scene.remove(vCastle.extras); vCastle.extras.traverse((m) => { if (m.geometry) m.geometry.dispose(); }); }
  const R = mulberry32(k * 31 + 7), kit = new Kit(true), base = new THREE.Vector3(C.x, C.y, C.z);
  const stone = () => _c2.set('#cdc5b7').multiplyScalar(0.86 + R() * 0.16).clone();
  const slate = () => _c2.set('#465069').multiplyScalar(0.88 + R() * 0.2).clone();
  const M = (x, y, z, ry = 0) => new THREE.Matrix4().compose(_pp.set(x - base.x, y - base.y, z - base.z), _q.setFromEuler(new THREE.Euler(0, ry, 0)), _sc.set(1, 1, 1));
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  // стена вдоль склона под замком, с башнями
  const lat = C.side * (RW + 33);
  let prev = null;
  for (let q = 0, n = 0; q <= 136; q += 8, n++) {
    groundAt(C.s - 110 + q, lat, b);
    if (prev) {
      const L = Math.hypot(b.x - prev.x, b.z - prev.z), ry = -Math.atan2(b.z - prev.z, b.x - prev.x);
      const y0 = Math.min(prev.y, b.y) - 2.5, y1 = (prev.y + b.y) / 2 + 4.5;
      kit.addMatrix('stone', new THREE.BoxGeometry(L + 0.3, y1 - y0, 1.8), M((prev.x + b.x) / 2, (y0 + y1) / 2, (prev.z + b.z) / 2, ry), stone());
      for (let m = 0; m < 3; m++) {
        const f = (m + 0.5) / 3;
        kit.addMatrix('stone', new THREE.BoxGeometry(1.1, 1.2, 1.8), M(prev.x + (b.x - prev.x) * f, y1 + 0.6, prev.z + (b.z - prev.z) * f, ry), stone());
      }
    }
    if (n % 5 === 0) {
      kit.addMatrix('stone', new THREE.CylinderGeometry(2.4, 2.6, 13, 14, 1, true), M(b.x, b.y + 3.5, b.z), stone());
      kit.addMatrix('stone', new THREE.CylinderGeometry(2.9, 2.4, 1.3, 14), M(b.x, b.y + 9.6, b.z), stone());
      kit.addMatrix('roof', new THREE.ConeGeometry(3.3, 6, 14), M(b.x, b.y + 13.2, b.z), slate());
      kit.addMatrix('glow', new THREE.BoxGeometry(0.6, 1.3, 5.3), M(b.x, b.y + 6.5, b.z, R() * TAU));
    }
    prev = b.clone();
  }
  // беседка у дороги и фонари
  groundAt(C.s - 95, C.side * (RW + 7.5), a);
  kit.addMatrix('stone', new THREE.CylinderGeometry(2.8, 3, 0.7, 12), M(a.x, a.y + 0.2, a.z), stone());
  for (let i = 0; i < 6; i++) {
    const t = (i / 6) * TAU;
    kit.addMatrix('roof', new THREE.CylinderGeometry(0.11, 0.13, 2.9, 6), M(a.x + Math.cos(t) * 2.3, a.y + 1.9, a.z + Math.sin(t) * 2.3), _c2.set('#3b3230').clone());
  }
  kit.addMatrix('roof', new THREE.ConeGeometry(3.4, 2.3, 6), M(a.x, a.y + 4.5, a.z), slate());
  for (const dq of [-95 - 9, -40, 30]) {
    groundAt(C.s + dq, C.side * (RW + 2.2), b);
    kit.addMatrix('roof', new THREE.CylinderGeometry(0.08, 0.1, 3.4, 6), M(b.x, b.y + 1.7, b.z), _c2.set('#2c2622').clone());
    kit.addMatrix('glow', new THREE.BoxGeometry(0.34, 0.5, 0.34), M(b.x, b.y + 3.6, b.z));
  }
  const ex = new THREE.Group();
  ex.position.copy(base);
  ex.add(new THREE.Mesh(kit.geometry('stone'), castleStoneMat), new THREE.Mesh(kit.geometry('roof'), castleRoofMat), new THREE.Mesh(kit.geometry('glow'), castleGlowMat));
  scene.add(ex);
  vCastle.extras = ex;
}
const _mf = new THREE.Vector3();
function aimMoon(k) {
  const o = path.sample(valleyCenter(k), SMP2), side = valleySide(k);
  _mf.set(o.tx, 0, o.tz).normalize();
  const rx = -Math.cos(o.h), rz = Math.sin(o.h); // в сторону положительного lat
  skyMat.uniforms.uMoonDir.value.set(_mf.x * 0.9 - rx * side * 0.4, 0.2, _mf.z * 0.9 - rz * side * 0.4).normalize();
}
function updateValleyCastle() {
  const k = valleyIndex(rider.s + 900);
  if (vCastle.k !== k) { placeValleyCastle(k); aimMoon(k); }
  const ahead = VC.s - rider.s, on = ahead > -500 && ahead < 2600;
  vCastle.group.visible = on;
  if (vCastle.extras) vCastle.extras.visible = on;
}

const spires = [];
function placeSpire(o, s0, s1) {
  for (let tries = 0; tries < 8; tries++) {
    const s = rr(s0, s1), side = Math.random() < 0.5 ? -1 : 1;
    const r = rr(10, 36), h = rr(50, 160), lat = side * rr(70 + r, 500);
    path.flatPos(s, lat, _p);
    if (path.nearRoad(_p.x, _p.z, s, r + 95)) continue;
    o.mesh.position.set(_p.x, CLOUD_Y - 28, _p.z);
    o.mesh.scale.set(r, h, r);
    o.mesh.rotation.y = Math.random() * TAU;
    o.s = s;
    o.mesh.visible = true;
    return;
  }
  o.s = s1; o.mesh.visible = false;
}
function initSpires(s) {
  for (let i = 0; i < 10; i++) {
    const mesh = new THREE.Mesh(pick(spireGeos), spireMat);
    scene.add(mesh);
    const o = { mesh, s: 0 };
    placeSpire(o, s + 80, s + 1400);
    spires.push(o);
  }
}

const puffs = [];
function placePuff(p, s0, s1) {
  const s = rr(s0, s1), side = Math.random() < 0.5 ? -1 : 1, r = Math.random();
  let lat, y, w;
  if (r < 0.1) { // туман прямо на дороге: через него проезжаешь
    lat = rr(-10, 10); path.sample(s, SMP); y = SMP.py + rr(0.5, 5); w = rr(22, 40);
  } else if (r < 0.78) {
    lat = side * rr(70, 320); y = CLOUD_Y + rr(2, 16); w = rr(40, 130);
  } else {
    lat = side * rr(120, 600); y = CLOUD_Y + rr(110, 230); w = rr(80, 190);
  }
  path.flatPos(s, lat, _p);
  p.sp.position.set(_p.x, y, _p.z);
  p.sp.scale.set(w, w * 0.5, 1);
  p.s = s; p.alpha = rr(0.65, 0.95);
  p.sp.material.map = pick(puffTextures);
}
function initPuffs(s) {
  for (let i = 0; i < Q.puffs; i++) {
    const m = new THREE.SpriteMaterial({ map: puffTextures[0], transparent: true, depthWrite: false, fog: true });
    const sp = new THREE.Sprite(m);
    scene.add(sp);
    const p = { sp, s: 0, alpha: 1 };
    placePuff(p, s - 30, s + 1100);
    puffs.push(p);
  }
}

/* ---------- птицы ---------- */
const BIRDS = 22;
const birdGeo = new THREE.BufferGeometry();
birdGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.24, 0, 0, -0.22, 0.95, 0.04, -0.14, -0.95, 0.04, -0.14, 0, 0.02, -0.4], 3));
birdGeo.setIndex([0, 2, 1, 0, 1, 3, 1, 2, 4, 1, 4, 3]);
birdGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(Float32Array.from({ length: BIRDS }, () => Math.random() * TAU), 1));
const birdMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.time, uColor: { value: new THREE.Color('#2a2533') }, uFog: { value: pal.fog }, uFogDensity: { value: FOG_BASE } },
  vertexShader: /* glsl */`
    attribute float aPhase; uniform float uTime; varying float vDist;
    void main() {
      vec3 p = position;
      float f = sin(uTime * 8.5 + aPhase);
      p.y += f * 0.5 * abs(p.x);
      p.x *= 1.0 - 0.12 * abs(f);
      vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
      vDist = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 uColor, uFog; uniform float uFogDensity; varying float vDist;
    void main() {
      float f = vDist * uFogDensity * 0.8;
      gl_FragColor = vec4(mix(uColor, uFog, 1.0 - exp(-f * f)), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  side: THREE.DoubleSide,
});
const birds = new THREE.InstancedMesh(birdGeo, birdMat, BIRDS);
birds.frustumCulled = false;
scene.add(birds);
const flocks = [0, 1].map(() => ({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), offs: [], s: 0 }));
function placeFlock(f, s) {
  const side = Math.random() < 0.5 ? -1 : 1;
  path.flatPos(s, side * rr(60, 260), _p);
  f.pos.set(_p.x, _p.y + rr(28, 90), _p.z);
  const a = Math.random() * TAU, sp = rr(9, 14);
  f.vel.set(Math.sin(a) * sp, 0, Math.cos(a) * sp);
  f.s = s;
  f.offs = Array.from({ length: BIRDS / 2 }, (_, i) => new THREE.Vector3((i % 2 ? 1 : -1) * (i >> 1) * 1.8 + rr(-0.6, 0.6), rr(-1.2, 1.2), -(i >> 1) * 1.6 + rr(-0.6, 0.6)));
}
function updateBirds(dt) {
  let n = 0;
  for (const f of flocks) {
    if (f.s < rider.s - 80 || f.pos.distanceTo(camera.position) > 1200) placeFlock(f, rider.s + rr(220, 520));
    f.pos.addScaledVector(f.vel, dt);
    f.pos.y += Math.sin(G.time * 0.6 + f.s) * 0.8 * dt;
    const yaw = Math.atan2(f.vel.x, f.vel.z);
    _q.setFromAxisAngle(UPV, yaw);
    for (const o of f.offs) {
      _pp.copy(o).applyQuaternion(_q).add(f.pos);
      _pp.y += Math.sin(G.time * 1.3 + o.x) * 0.4;
      _m4.compose(_pp, _q, _sc.set(1.2, 1.2, 1.2));
      birds.setMatrixAt(n++, _m4);
    }
  }
  birds.instanceMatrix.needsUpdate = true;
}

/* ---------- пылинки в лучах солнца (ночью — светлячки) и дождь ---------- */
const MOTES = 240;
const moteGeo = new THREE.BufferGeometry();
moteGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(MOTES * 3), 3));
moteGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(Float32Array.from({ length: MOTES * 3 }, () => Math.random()), 3));
const moteMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.time, uSpeed: { value: 0 }, uColor: { value: pal.moteCol }, uOpacity: { value: 0.5 }, uScale: { value: 300 }, uSeed: { value: 1 } },
  vertexShader: /* glsl */`
    attribute vec3 aSeed; uniform float uTime, uSpeed, uScale; varying float vTw;
    void main() {
      vec3 p;
      p.x = (aSeed.x - 0.5) * 34.0 + sin(uTime * 0.4 + aSeed.y * 20.0) * 1.2;
      p.y = mod(aSeed.y * 16.0 + uTime * 0.25, 16.0) - 6.0 + sin(uTime * 0.7 + aSeed.z * 30.0) * 0.6;
      p.z = -39.0 + mod(aSeed.z * 38.0 + uTime * uSpeed, 38.0);
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      gl_PointSize = uScale * (0.035 + aSeed.x * 0.03) / max(-mv.z, 0.5);
      vTw = 0.55 + 0.45 * sin(uTime * 3.0 + aSeed.y * 40.0);
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 uColor; uniform float uOpacity, uSeed; varying float vTw;
    void main() {
      // днём — пушинки одуванчика (лучики вокруг семечка), ночью — светлячки
      vec2 q = gl_PointCoord - 0.5;
      float d = length(q);
      float glow = smoothstep(0.5, 0.0, d);
      float rays = pow(abs(cos(atan(q.y, q.x) * 4.0)), 8.0);
      float fluff = smoothstep(0.5, 0.1, d) * (0.25 + 0.75 * rays) + smoothstep(0.1, 0.0, d);
      float a = mix(glow * vTw, fluff * (0.75 + 0.25 * vTw), uSeed) * uOpacity;
      gl_FragColor = vec4(uColor * a * 2.0, a);
    }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
const motes = new THREE.Points(moteGeo, moteMat);
motes.frustumCulled = false;
camera.add(motes);

const RAIN = 1500;
const rainGeo = new THREE.BufferGeometry();
{
  const corner = [], seed = [], idx = [];
  for (let i = 0; i < RAIN; i++) {
    const sx = Math.random(), sy = Math.random(), sz = Math.random();
    for (const [cx, cy] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) { corner.push(cx, cy); seed.push(sx, sy, sz); }
    const b = i * 4;
    idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  rainGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(RAIN * 12), 3));
  rainGeo.setAttribute('aCorner', new THREE.Float32BufferAttribute(corner, 2));
  rainGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 3));
  rainGeo.setIndex(idx);
}
const rainMat = new THREE.ShaderMaterial({
  uniforms: { uTime: U.time, uSpeed: { value: 0 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color('#c9d3e2') }, uHeadPosV: U.headPosV, uHeadDirV: U.headDirV, uHeadI: U.headI },
  vertexShader: /* glsl */`
    attribute vec2 aCorner; attribute vec3 aSeed; uniform float uTime, uSpeed; varying float vA;
    uniform vec3 uHeadPosV, uHeadDirV; uniform float uHeadI; varying float vB;
    void main() {
      float fall = 24.0;
      vec3 p;
      p.x = (aSeed.x - 0.5) * 30.0;
      p.y = mod(aSeed.y * 26.0 - uTime * fall, 26.0) - 10.0;
      p.z = -46.0 + mod(aSeed.z * 44.0 + uTime * uSpeed, 44.0);
      vec3 v = normalize(vec3(1.5, -fall, uSpeed));
      p -= v * aCorner.y * (0.5 + uSpeed * 0.012);
      p.x += aCorner.x * 0.011 * (1.0 + -p.z * 0.03);
      vA = aCorner.y;
      // капли в луче фары блестят (дождь привязан к камере, так что p уже в её координатах)
      vec3 hp = p - uHeadPosV; float al = dot(hp, uHeadDirV);
      float rr = length(hp - uHeadDirV * al);
      vB = uHeadI * (1.0 - smoothstep(0.3, 1.0, rr / (al * 0.3 + 0.9))) * smoothstep(1.0, 5.0, al) * max(1.0 - al / 45.0, 0.0);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform vec3 uColor; uniform float uOpacity; varying float vA; varying float vB;
    void main() { gl_FragColor = vec4(uColor * (1.0 + vB * 1.6) + vec3(1.0, 0.95, 0.86) * vB * 0.6, min(1.0, (uOpacity + vB * 0.22) * (1.0 - vA * 0.7))); }`,
  transparent: true, depthWrite: false,
});
const rain = new THREE.Mesh(rainGeo, rainMat);
rain.frustumCulled = false;
rain.visible = false;
camera.add(rain);

/* =====================================================================
   Мотоцикл, фара, тень-подложка на слабых устройствах
   ===================================================================== */
const bike = createBike(TEX);
setLivery(settings.livery);
scene.add(bike.root);
// прожектор фары освещает препятствия и машины; дорогу вдаль высвечивает пятно в шейдерах (U.head*)
const headlight = new THREE.SpotLight(0xfff0d2, 0, 150, 0.52, 0.9, 1.25);
headlight.position.set(0, 0.97, 0.75);
headlight.target.position.set(0, -0.5, 30);
bike.root.add(headlight, headlight.target);
const blobShadow = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 2.8), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.45, depthWrite: false }));
blobShadow.rotation.x = -Math.PI / 2;
blobShadow.position.y = 0.03;
blobShadow.renderOrder = 2;
bike.root.add(blobShadow);
// тень отбрасывают только крупные детали: мелочь в тени не видна, а вызовы отрисовки экономятся
const SHADOW_MATS = new Set([BM.paint, BM.paint2, BM.black, BM.matte, BM.rubber, BM.suit, BM.suit2, BM.helmet, BM.leather, BM.seat]);
bike.root.traverse((o) => { if (o.isMesh) o.castShadow = SHADOW_MATS.has(o.material); });

/* ---------- полосы ветра у камеры при ускорении ---------- */
const STREAKS = 40;
const streakPos = new Float32Array(STREAKS * 6);
const streakData = [];
for (let i = 0; i < STREAKS; i++) {
  let x, y;
  do { x = rr(-8, 8); y = rr(-4, 5); } while (Math.abs(x) < 3.2 && Math.abs(y) < 2.4);
  streakData.push({ x, y, z: rr(-60, -2), len: rr(2, 5) });
}
const streakGeo = new THREE.BufferGeometry();
streakGeo.setAttribute('position', new THREE.BufferAttribute(streakPos, 3));
const streakMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
const streaks = new THREE.LineSegments(streakGeo, streakMat);
streaks.frustumCulled = false;
camera.add(streaks);

/* =====================================================================
   Препятствия и находки
   ===================================================================== */
const MAKERS = { cones: makeCones, barrier: makeBarrier, rock: makeRock, log: makeLog, car: makeCar, orb: () => makeOrb(glowTex), heart: () => makeHeart(glowTex) };
const SPECS = { cones: { hw: 1.35, hl: 0.3 }, barrier: { hw: 1.6, hl: 0.32 }, rock: { hw: 1.05, hl: 0.95 }, log: { hw: 1.8, hl: 0.45 }, car: { hw: 0.95, hl: 2.15 } };
const pools = {};
function takeMesh(type) {
  const pool = pools[type] || (pools[type] = []);
  const m = pool.pop() || MAKERS[type]();
  if (!m.parent) scene.add(m);
  m.visible = true;
  return m;
}
function giveMesh(type, m) { m.visible = false; pools[type].push(m); }

const obstacles = [];
const pickups = [];
function addObstacle(type, s, x, extra = {}) {
  const ob = { type, s, x, ...SPECS[type], v: 0, lane: 1, targetX: x, mesh: takeMesh(type), knocked: false, ghost: 0, passed: false, hitPlayer: false, kx: 0, ky: 0, kvx: 0, kvy: 0, spin: 0, yaw: 0, ...extra };
  obstacles.push(ob);
  return ob;
}
function laneBlockedNear(lane, s, range) {
  const lx = LANES[lane];
  return obstacles.some((ob) => ob.type !== 'car' && !ob.knocked && Math.abs(ob.s - s) < range + ob.hl && Math.abs(ob.x - lx) < ob.hw + 1.1);
}
function addPickup(type, s, x) {
  const clear = !obstacles.some((ob) => ob.type !== 'car' && Math.abs(ob.s - s) < ob.hl + 3.5 && Math.abs(ob.x - x) < ob.hw + 0.9);
  if (!clear) return;
  pickups.push({ type, s, x, mesh: takeMesh(type), phase: Math.random() * TAU });
}
function clearEntities() {
  for (const ob of obstacles) giveMesh(ob.type, ob.mesh);
  for (const p of pickups) giveMesh(p.type, p.mesh);
  obstacles.length = 0;
  pickups.length = 0;
}

/* ---------- искры от собранных сфер ----------
   Искры летят вместе с мотоциклом: если оставить их на месте сбора, камера через полсекунды
   влетает в них, и они раздуваются в большие пятна на весь экран. */
const bursts = [];
for (let i = 0; i < 6; i++) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 3), 3));
  const m = new THREE.PointsMaterial({ map: glowTex, color: 0x9ff6ff, size: 0.34, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  const pts = new THREE.Points(g, m);
  pts.visible = false;
  pts.frustumCulled = false;
  bike.root.add(pts);
  bursts.push({ pts, vel: new Float32Array(16 * 3), life: 0 });
}
let burstIx = 0;
function burst(color) {
  const b = bursts[burstIx++ % bursts.length];
  b.pts.position.set(0, 1.0, 1.0);
  b.pts.material.color.set(color);
  const p = b.pts.geometry.attributes.position.array;
  for (let i = 0; i < 16; i++) {
    p[i * 3] = p[i * 3 + 1] = p[i * 3 + 2] = 0;
    const a = Math.random() * TAU, e = rr(-0.6, 1.2), sp = rr(3, 7);
    b.vel[i * 3] = Math.cos(a) * sp; b.vel[i * 3 + 1] = e * sp; b.vel[i * 3 + 2] = Math.sin(a) * sp;
  }
  b.life = 0.6;
  b.pts.visible = true;
}

/* =====================================================================
   Звук: мотор, ветер, дождь и короткие сигналы синтезируются в WebAudio
   ===================================================================== */
const sound = {
  ctx: null, nodes: null, lastUpdate: 0,
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    let ctx;
    try { ctx = new AC(); } catch (_) { return; }
    this.ctx = ctx;
    const master = ctx.createGain(); master.gain.value = settings.sound ? 0.9 : 0; master.connect(ctx.destination);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 500; lp.Q.value = 3;
    const eg = ctx.createGain(); eg.gain.value = 0;
    const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 60;
    const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 30;
    const g2 = ctx.createGain(); g2.gain.value = 0.45;
    o1.connect(lp); o2.connect(g2); g2.connect(lp); lp.connect(eg); eg.connect(master);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 16;
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.015;
    lfo.connect(lfoG); lfoG.connect(eg.gain);
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 600; bp.Q.value = 0.7;
    const wg = ctx.createGain(); wg.gain.value = 0;
    noise.connect(bp); bp.connect(wg); wg.connect(master);
    const rainSrc = ctx.createBufferSource(); rainSrc.buffer = buf; rainSrc.loop = true; rainSrc.playbackRate.value = 0.7;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
    const rg = ctx.createGain(); rg.gain.value = 0;
    rainSrc.connect(hp); hp.connect(rg); rg.connect(master);
    o1.start(); o2.start(); lfo.start(); noise.start(); rainSrc.start();
    this.nodes = { master, lp, eg, o1, o2, lfo, bp, wg, rg, buf };
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  },
  setEnabled(on) {
    if (!this.ctx) return;
    this.nodes.master.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.05);
  },
  update(speed, boost, active, wet) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = performance.now();
    if (now - this.lastUpdate < 66) return;
    this.lastUpdate = now;
    const t = this.ctx.currentTime, n = this.nodes;
    const f = 34 + speed * 1.7 + boost * 22;
    n.o1.frequency.setTargetAtTime(f, t, 0.08);
    n.o2.frequency.setTargetAtTime(f * 0.5, t, 0.08);
    n.lfo.frequency.setTargetAtTime(f / 3.2, t, 0.1);
    n.lp.frequency.setTargetAtTime(260 + speed * 20 + boost * 700, t, 0.1);
    n.eg.gain.setTargetAtTime(active ? 0.045 + speed * 0.0008 : 0.012, t, 0.2);
    n.bp.frequency.setTargetAtTime(380 + speed * 26, t, 0.2);
    n.wg.gain.setTargetAtTime(active ? 0.012 + speed * 0.0011 + boost * 0.05 : 0.02, t, 0.25);
    n.rg.gain.setTargetAtTime(wet * 0.07, t, 0.4);
  },
  tone(freq, dur = 0.16, type = 'sine', vol = 0.12, slide = 1.5) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(this.nodes.master); o.start(t); o.stop(t + dur + 0.02);
  },
  noise(dur, from, to, vol, type = 'lowpass') {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime, src = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this.nodes.buf; f.type = type;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(this.nodes.master); src.start(t, Math.random()); src.stop(t + dur + 0.05);
  },
  pickup(combo) { this.tone(660 * Math.pow(2, Math.min(combo, 12) / 12), 0.14, 'triangle', 0.1, 1.6); },
  heart() { this.tone(520, 0.12, 'triangle', 0.1, 1.5); setTimeout(() => this.tone(780, 0.2, 'triangle', 0.1, 1.5), 110); },
  crash() { this.noise(0.6, 2400, 120, 0.5); this.tone(90, 0.35, 'sine', 0.35, 0.4); },
  whoosh() { this.noise(0.55, 300, 2600, 0.22, 'bandpass'); },
  near() { this.noise(0.25, 1800, 500, 0.16, 'bandpass'); },
  smash() { this.noise(0.25, 3000, 600, 0.22, 'highpass'); },
  thunder() { this.noise(2.2, 400, 40, 0.5); },
  suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); },
  resume() { if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); },
};

/* =====================================================================
   Ввод: клавиатура, касания, наклон, геймпад, колесо, щипок и обзор в меню
   ===================================================================== */
const input = { keys: new Set(), touchSteer: 0, touchBrake: false, tilt: 0, tiltNeutral: null, tiltOn: false, tiltSeen: false, pad: { steer: 0, boost: false, brake: false, prevStart: false, prevA: false } };
const pointers = new Map();
let pointerSeq = 0;
const KEY = {
  left: ['ArrowLeft', 'KeyA'], right: ['ArrowRight', 'KeyD'], boost: ['ArrowUp', 'KeyW', 'Space', 'ShiftLeft', 'ShiftRight'], brake: ['ArrowDown', 'KeyS'],
};
const held = (list) => list.some((k) => input.keys.has(k));

addEventListener('keydown', (e) => {
  if (e.repeat && input.keys.has(e.code)) { if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault(); return; }
  input.keys.add(e.code);
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  if (e.code === 'KeyP' || (e.code === 'Escape' && !inFrame)) { togglePause(); return; }
  if (e.code === 'KeyM') { setSetting('sound', !settings.sound); return; }
  if (e.code === 'Enter' || e.code === 'NumpadEnter') {
    if (G.state === 'menu') { e.preventDefault(); startRun(); }
    else if (G.state === 'over') { e.preventDefault(); afterAd(startRun); }
    else if (G.state === 'paused') { e.preventDefault(); resume(); }
  }
  if (KEY.boost.includes(e.code) && G.state === 'play') sound.init();
});
addEventListener('keyup', (e) => input.keys.delete(e.code));
addEventListener('blur', () => { input.keys.clear(); pointers.clear(); updateTouchSteer(); });

const touchLayer = $('#touch');
function updateTouchSteer() {
  let latest = null;
  for (const p of pointers.values()) if (!latest || p.order > latest.order) latest = p;
  input.touchSteer = latest ? latest.side : 0;
}
touchLayer.addEventListener('pointerdown', (e) => {
  if (G.state !== 'play') return;
  e.preventDefault();
  sound.init();
  try { touchLayer.setPointerCapture(e.pointerId); } catch (_) { /* не все браузеры */ }
  pointers.set(e.pointerId, { x0: e.clientX, y0: e.clientY, t0: performance.now(), side: e.clientX < innerWidth / 2 ? -1 : 1, order: ++pointerSeq, swiped: false });
  updateTouchSteer();
  hideZonesSoon();
});
touchLayer.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dy = p.y0 - e.clientY, dx = Math.abs(e.clientX - p.x0);
  if (!p.swiped && dy > 55 && dx < dy * 0.8 && performance.now() - p.t0 < 450) { p.swiped = true; toggleBoost(); }
});
const endPointer = (e) => { if (pointers.delete(e.pointerId)) updateTouchSteer(); };
touchLayer.addEventListener('pointerup', endPointer);
touchLayer.addEventListener('pointercancel', endPointer);
touchLayer.addEventListener('lostpointercapture', endPointer);
touchLayer.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

const boostBtn = $('#boostBtn');
boostBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); sound.init(); toggleBoost(); });
boostBtn.addEventListener('click', (e) => e.preventDefault());
// тормоз на сенсорном экране (кнопка видна лёжа): держишь — тормозит
const brakeBtn = $('#brakeBtn');
const brakeOff = () => { input.touchBrake = false; brakeBtn.classList.remove('is-on'); };
brakeBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault(); e.stopPropagation(); sound.init();
  try { brakeBtn.setPointerCapture(e.pointerId); } catch (_) { /* не все браузеры */ }
  input.touchBrake = true; brakeBtn.classList.add('is-on');
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) brakeBtn.addEventListener(ev, brakeOff);
brakeBtn.addEventListener('click', (e) => e.preventDefault());

/* Наклон: вектор «вверх» в координатах экрана по углам устройства, затем калибровка */
function screenAngle() {
  const a = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (typeof window.orientation === 'number' ? window.orientation : 0);
  return ((a % 360) + 360) % 360;
}
function onOrientation(e) {
  if (e.beta === null || e.gamma === null) return;
  input.tiltSeen = true;
  const b = (e.beta * Math.PI) / 180, g = (e.gamma * Math.PI) / 180;
  const ux = -Math.cos(b) * Math.sin(g), uy = Math.sin(b);
  const a = screenAngle();
  const sx = a === 90 ? -uy : a === 180 ? -ux : a === 270 ? uy : ux;
  if (input.tiltNeutral === null) input.tiltNeutral = sx;
  input.tilt = clamp(-(sx - input.tiltNeutral) / 0.3, -1, 1);
}
async function enableTilt() {
  try {
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) throw new Error('no-api');
    if (typeof DOE.requestPermission === 'function') {
      const res = await DOE.requestPermission();
      if (res !== 'granted') throw new Error('denied');
    }
    if (!input.tiltOn) { addEventListener('deviceorientation', onOrientation); input.tiltOn = true; }
    input.tiltNeutral = null;
    setTimeout(() => {
      if (!input.tiltSeen && settings.control === 'tilt') { setSetting('control', 'touch'); toast(t('toastTiltNo'), 'bad'); }
    }, 1500);
    return true;
  } catch (_) {
    setSetting('control', 'touch');
    toast(t('toastTiltNo'), 'bad');
    return false;
  }
}

function pollPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let gp = null;
  for (const p of pads) if (p && p.connected) { gp = p; break; }
  const P = input.pad;
  if (!gp) { P.steer = 0; P.boost = false; P.brake = false; return; }
  if (!G.padSeen) { G.padSeen = true; updateHints(); }
  const btn = (i) => !!(gp.buttons[i] && gp.buttons[i].pressed);
  const ax = gp.axes[0] || 0;
  let st = Math.abs(ax) > 0.15 ? (ax - Math.sign(ax) * 0.15) / 0.85 : 0;
  if (btn(14)) st = -1;
  if (btn(15)) st = 1;
  P.steer = st;
  P.boost = btn(0) || btn(7) || btn(5);
  P.brake = btn(1) || btn(6) || btn(4);
  const start = btn(9), a = btn(0);
  if (start && !P.prevStart) togglePause();
  if (a && !P.prevA) {
    if (G.state === 'menu') startRun();
    else if (G.state === 'over') afterAd(startRun);
    else if (G.state === 'paused') resume();
  }
  P.prevStart = start;
  P.prevA = a;
}

/* Линза вручную: колесо мыши (вниз — шире) и щипок; в меню палец или мышь вращают камеру */
addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.metaKey || settings.lens === 'off') return;
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 16; else if (e.deltaMode === 2) dy *= innerHeight;
  lens.manual = clamp(lens.manual + dy / 900, 0, 1);
  e.preventDefault();
}, { passive: false });
const look = { yaw: 0, pitch: 0, idle: 0, drag: null };
const pinch = new Map();
let pinchStart = null;
const menuEl = $('#menu');
menuEl.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button, .panel')) return;
  pinch.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { menuEl.setPointerCapture(e.pointerId); } catch (_) { /* ок */ }
  if (pinch.size === 2) {
    const [a, b] = [...pinch.values()];
    pinchStart = { d: Math.hypot(a.x - b.x, a.y - b.y), w: lens.manual };
    look.drag = null;
  } else if (pinch.size === 1) look.drag = { x: e.clientX, y: e.clientY, yaw: look.yaw, pitch: look.pitch };
});
menuEl.addEventListener('pointermove', (e) => {
  if (!pinch.has(e.pointerId)) return;
  pinch.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch.size === 2 && pinchStart && settings.lens !== 'off') {
    const [a, b] = [...pinch.values()];
    lens.manual = clamp(pinchStart.w + (Math.hypot(a.x - b.x, a.y - b.y) - pinchStart.d) / 320, 0, 1);
  } else if (look.drag) {
    look.yaw = clamp(look.drag.yaw - (e.clientX - look.drag.x) * 0.006, -2.7, 2.7);
    look.pitch = clamp(look.drag.pitch + (e.clientY - look.drag.y) * 0.004, -0.25, 0.6);
    look.idle = 0;
  }
});
const endPinch = (e) => { pinch.delete(e.pointerId); if (pinch.size < 2) pinchStart = null; if (!pinch.size) look.drag = null; };
menuEl.addEventListener('pointerup', endPinch);
menuEl.addEventListener('pointercancel', endPinch);

/* =====================================================================
   Состояние игры
   ===================================================================== */
const G = {
  state: 'menu', time: 0, needsRender: true, padSeen: false,
  runStart: 0, nextRow: 0, carTimer: 6, sinceHeart: 0, score: 0, orbs: 0, near: 0, bonus: 0, combo: 0, comboTimer: 0,
  maxSpeed: 0, overTimer: 0, firstRun: true, nextKm: 1000, frameNo: 0, adOpen: false, revived: false,
};
const rider = { s: 40, x: 0, vx: 0, speed: 22, lean: 0, hearts: 3, meter: 0.5, boostToggle: false, boostLevel: 0, invuln: 0, wheel: 0, braking: false, steer: 0 };
const lens = { w: 0, manual: 0, curve: 0 };
const cam = { x: 0, lookX: 0, shake: 0 };

/* ---------- интерфейс ---------- */
const ui = {
  hud: $('#hud'), menu: $('#menu'), pause: $('#pause'), over: $('#over'), zones: $('#zones'), toasts: $('#toasts'), flash: $('#flash'), veil: $('#veil'),
  score: $('#hudScore'), km: $('#hudKm'), alt: $('#hudAlt'), speed: $('#hudSpeed'), hearts: $('#hudHearts'), kicker: $('#kicker'),
};
const HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 21s-7.4-4.5-9.5-9C1.1 8.7 3.1 5 6.7 5c2 0 3.4 1.1 4.3 2.4h2C13.9 6.1 15.3 5 17.3 5c3.6 0 5.6 3.7 4.2 7-2.1 4.5-9.5 9-9.5 9z"/></svg>';
ui.hearts.innerHTML = HEART_SVG.repeat(3);
const heartEls = Array.from(ui.hearts.children);
const lastHud = { score: -1, km: -1, alt: -1, speed: -1, hearts: -1, meter: -1, on: null };

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast${kind ? ` toast--${kind}` : ''}`;
  el.textContent = text;
  ui.toasts.append(el);
  while (ui.toasts.children.length > 3) ui.toasts.firstChild.remove();
  setTimeout(() => el.remove(), 1400);
}
let zonesTimer = 0;
function hideZonesSoon() { if (!ui.zones.hidden && !zonesTimer) zonesTimer = setTimeout(() => ui.zones.classList.add('is-gone'), 1800); }

function updateHints() {
  const landscape = innerWidth > innerHeight;
  const key = G.padSeen ? 'hintPad' : touchFirst && settings.control === 'tilt' ? 'hintTilt' : touchFirst ? (landscape ? 'hintTouchLand' : 'hintTouch') : 'hintKeys';
  $('#controlsHint').innerHTML = t(key);
  $('#lensHint').textContent = t(touchFirst ? 'lensHintTouch' : 'lensHintMouse');
  $('#boostKey').textContent = t(G.padSeen ? 'keyPad' : touchFirst ? 'keyTouch' : 'keyKeys');
}
function updateBest() {
  $('#bestLine').innerHTML = best.score > 0 ? t('best', { score: fmt(best.score), dist: fmtKm(best.dist) }) : t('bestNone');
}
function markAllMaterials() { scene.traverse((o) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { m.needsUpdate = true; }); }); }
function applyShadows() {
  renderer.shadowMap.enabled = Q.shadows;
  renderer.shadowMap.type = Q.soft ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  sun.castShadow = Q.shadows;
  if (sun.shadow.map && sun.shadow.mapSize.x !== Q.shadowSize) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  sun.shadow.mapSize.set(Q.shadowSize, Q.shadowSize);
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  blobShadow.visible = !Q.shadows;
}
function setSetting(key, value) {
  settings[key] = value;
  saveSettings();
  syncSettingsUI();
  if (key === 'sound') sound.setEnabled(value);
  if (key === 'quality') {
    configureQuality(); applyShadows(); resize(); buildSea(); rebuildChunks();
    buildMassifGeos();
    mountains.forEach((o, i) => { o.mesh.geometry = massifGeos[i % massifGeos.length]; });
    compMat.defines.BLUR_N = Q.blurN; rayBlurMat.defines.RAYS_N = Q.raysN;
    markAllMaterials(); compMat.needsUpdate = true; rayBlurMat.needsUpdate = true;
  }
  if (key === 'livery') setLivery(value);
  if (key === 'control') { updateHints(); if (value === 'tilt') enableTilt(); }
  if (key === 'lens' && value === 'off') lens.manual = 0;
}
function syncSettingsUI() {
  for (const seg of $$('.seg')) {
    const key = seg.dataset.setting;
    for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(settings[key] === b.dataset.value));
  }
  for (const chip of $$('[data-toggle="sound"]')) { chip.setAttribute('aria-pressed', String(settings.sound)); chip.textContent = t(settings.sound ? 'soundOn' : 'soundOff'); }
}
for (const seg of $$('.seg')) {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-value]');
    if (b) setSetting(seg.dataset.setting, b.dataset.value);
  });
}
for (const chip of $$('[data-toggle="sound"]')) chip.addEventListener('click', () => { sound.init(); setSetting('sound', !settings.sound); });
if (!hasTouch) for (const el of $$('[data-touch-only]')) el.remove();

const docEl = document.documentElement;
const fsBtn = $('#fsBtn');
// на Яндекс Играх полным экраном управляет сама площадка
if (platform.name === 'web' && (document.fullscreenEnabled || document.webkitFullscreenEnabled) && (docEl.requestFullscreen || docEl.webkitRequestFullscreen)) {
  fsBtn.hidden = false;
  fsBtn.addEventListener('click', () => {
    const on = document.fullscreenElement || document.webkitFullscreenElement;
    try {
      const r = on ? (document.exitFullscreen || document.webkitExitFullscreen).call(document) : (docEl.requestFullscreen ? docEl.requestFullscreen({ navigationUI: 'hide' }) : docEl.webkitRequestFullscreen());
      if (r && r.catch) r.catch(() => {});
    } catch (_) { /* браузер отказал */ }
  });
  const syncFs = () => { fsBtn.textContent = t((document.fullscreenElement || document.webkitFullscreenElement) ? 'fsOff' : 'fsOn'); };
  syncFs();
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
  } catch (_) { wakeLock = null; }
}

function showScreen(name) {
  ui.menu.hidden = name !== 'menu';
  ui.pause.hidden = name !== 'pause';
  ui.over.hidden = name !== 'over';
  const playing = name === 'play';
  ui.hud.hidden = !(playing || name === 'pause');
  boostBtn.hidden = !playing;
  brakeBtn.hidden = !(playing && touchFirst);
  if (!playing) brakeOff();
  if (name === 'menu') updateBest();
  platform.setBack(name !== 'menu');
}

/* ---------- переходы между состояниями ---------- */
function startRun() {
  sound.init();
  if (settings.control === 'tilt' && hasTouch) { input.tiltNeutral = null; if (!input.tiltOn) enableTilt(); }
  clearEntities();
  Object.assign(G, { runStart: rider.s, nextRow: rider.s + 240, carTimer: 7, sinceHeart: 0, score: 0, orbs: 0, near: 0, bonus: 0, combo: 0, comboTimer: 0, maxSpeed: 0, nextKm: 1000, revived: false });
  Object.assign(rider, { hearts: 3, meter: 0.5, boostToggle: false, invuln: 0 });
  G.state = 'play';
  showScreen('play');
  for (const k in lastHud) lastHud[k] = -1;
  if (touchFirst && G.firstRun && settings.control !== 'tilt') {
    ui.zones.hidden = false;
    ui.zones.classList.remove('is-gone');
    clearTimeout(zonesTimer);
    zonesTimer = setTimeout(() => ui.zones.classList.add('is-gone'), 4500);
  }
  G.firstRun = false;
  keepAwake(true);
  platform.start();
  platform.lockOrientation(true);
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
}
function pause() {
  if (G.state !== 'play') return;
  G.state = 'paused';
  G.needsRender = true;
  pointers.clear();
  updateTouchSteer();
  showScreen('pause');
  sound.suspend();
  keepAwake(false);
  platform.stop();
}
function resume() {
  if (G.state !== 'paused') return;
  G.state = 'play';
  showScreen('play');
  sound.init();
  input.tiltNeutral = null;
  keepAwake(true);
  platform.start();
  last = performance.now();
}
function togglePause() { if (G.state === 'play') pause(); else if (G.state === 'paused') resume(); }
function toMenu() {
  clearEntities();
  G.state = 'menu';
  ui.zones.hidden = true;
  showScreen('menu');
  sound.init();
  keepAwake(false);
  platform.stop();
  platform.lockOrientation(false);
}
function gameOver() {
  G.state = 'over';
  G.overTimer = 0;
  rider.boostToggle = false;
  keepAwake(false);
  const dist = rider.s - G.runStart;
  const score = Math.floor(G.score);
  const isRecord = score > best.score;
  if (isRecord) { best.score = score; best.dist = dist; store.set('best', best); platform.cloudSet('best', JSON.stringify(best)); }
  platform.haptic(isRecord ? 'record' : 'over');
  platform.lockOrientation(false);
  $('#overRecord').hidden = !isRecord;
  $('#overTitle').textContent = t(isRecord ? 'overBest' : 'overTitle');
  $('#overSub').textContent = isRecord ? t('overSaved') : t('overRecord', { score: fmt(best.score) });
  $('#reviveBtn').hidden = !(platform.rewarded && !G.revived);
  platform.stop();
  platform.submitScore(best.score);
  $('#stScore').textContent = fmt(score);
  $('#stDist').textContent = fmtKm(dist);
  $('#stOrbs').textContent = fmt(G.orbs);
  $('#stSpeed').textContent = `${fmt(G.maxSpeed * 3.6)} ${t('kmh')}`;
}
$('#startBtn').addEventListener('click', startRun);
$('#pauseBtn').addEventListener('click', pause);
$('#resumeBtn').addEventListener('click', resume);
$('#restartBtn').addEventListener('click', startRun);
$('#menuBtn').addEventListener('click', toMenu);
/* Реклама Яндекса: полноэкранная — только между поездками (как часто, решает площадка),
   за награду — по желанию игрока, чтобы продолжить поездку с одной жизнью */
let adBusy = false;
function afterAd(fn) {
  if (adBusy) return;
  if (platform.name !== 'yandex') { fn(); return; }
  adBusy = true;
  platform.fullscreenAd().then(() => { adBusy = false; fn(); });
}
function revive() {
  G.revived = true;
  for (let i = obstacles.length - 1; i >= 0; i--) {
    const d = obstacles[i].s - rider.s;
    if (d > -12 && d < 90) { giveMesh(obstacles[i].type, obstacles[i].mesh); obstacles.splice(i, 1); }
  }
  Object.assign(rider, { hearts: 1, invuln: 3, boostToggle: false });
  rider.speed = Math.max(rider.speed, 16);
  G.state = 'play';
  showScreen('play');
  for (const k in lastHud) lastHud[k] = -1;
  keepAwake(true);
  platform.start();
  toast(t('toastRevived'));
}
$('#againBtn').addEventListener('click', () => afterAd(startRun));
$('#overMenuBtn').addEventListener('click', () => afterAd(toMenu));
$('#reviveBtn').addEventListener('click', () => {
  if (adBusy || G.state !== 'over') return;
  adBusy = true;
  platform.rewardedAd().then((ok) => { adBusy = false; if (ok && G.state === 'over') revive(); });
});
platform.hooks.adOpen = () => { G.adOpen = true; sound.suspend(); };
platform.hooks.adClose = () => { G.adOpen = false; if (!document.hidden && G.state !== 'paused') sound.resume(); last = performance.now(); try { window.focus(); } catch (_) { /* фокус вернёт клик игрока */ } };
platform.hooks.pause = () => { if (G.state === 'play') pause(); sound.suspend(); };
platform.hooks.resume = () => { if (G.state === 'paused') platform.stop(true); else sound.resume(); last = performance.now(); };

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pause(); sound.suspend(); keepAwake(false); }
  else { if (G.state !== 'paused') sound.resume(); if (G.state === 'play') keepAwake(true); last = performance.now(); }
});
// потеря фокуса (клик мимо игры, шторка уведомлений, другое окно): пауза и тишина, как просит площадка
addEventListener('blur', () => { pause(); sound.suspend(); });
addEventListener('focus', () => { if (!document.hidden && !G.adOpen && G.state !== 'paused') sound.resume(); last = performance.now(); });
// SDK Яндекса ответил позже, чем загрузилась игра: язык площадки и без своей кнопки полного экрана
// «Назад» в Telegram: в поездке — пауза, на паузе — продолжить, после аварии — в меню
platform.hooks.back = () => {
  if (G.state === 'play') pause();
  else if (G.state === 'paused') resume();
  else if (G.state === 'over') toMenu();
};
platform.hooks.attached = () => {
  if (platform.lang && G.state === 'menu') { setLang(platform.lang); updateHints(); updateBest(); syncSettingsUI(); lastHud.alt = -1; }
  fsBtn.hidden = true;
};
addEventListener('resize', resize);
addEventListener('resize', updateHints); // подсказка зависит от того, как держат телефон
// игра только горизонтальная: телефон или планшет поставили — пауза под заставкой «поверни»
const uprightQuery = matchMedia('(orientation: portrait) and (pointer: coarse)');
addEventListener('resize', () => { if (uprightQuery.matches && G.state === 'play') pause(); });
// в браузере на Android касание заставки открывает игру во весь экран и сам разворачивает экран
document.getElementById('rotate').addEventListener('click', () => {
  if (platform.name !== 'web' || !docEl.requestFullscreen) return;
  Promise.resolve(document.fullscreenElement || docEl.requestFullscreen({ navigationUI: 'hide' }))
    .then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape'))
    .catch(() => {});
});
if (window.visualViewport) visualViewport.addEventListener('resize', resize);
addEventListener('orientationchange', () => { setTimeout(resize, 250); input.tiltNeutral = null; });

/* =====================================================================
   Игровая логика
   ===================================================================== */
function toggleBoost() {
  if (G.state !== 'play') return;
  if (rider.boostToggle) { rider.boostToggle = false; return; }
  if (rider.meter > 0.06) { rider.boostToggle = true; sound.whoosh(); platform.haptic('boost'); }
  else toast(t('toastNeedOrbs'), 'bad');
}
function pickType(d) {
  const r = Math.random();
  if (r < 0.28) return 'cones';
  if (r < 0.28 + lerp(0.22, 0.3, d)) return 'barrier';
  if (r < 0.8) return 'rock';
  return 'log';
}

function spawnRow(s, d) {
  const reserved = new Set();
  const eta = (s - rider.s) / Math.max(rider.speed, 20);
  for (const ob of obstacles) {
    if (ob.type === 'car' && !ob.knocked && Math.abs(ob.s + ob.v * eta - s) < 55) reserved.add(ob.lane);
  }
  const all = [0, 1, 2];
  if (Math.random() < 0.15) { // передышка: только сферы
    const free = all.filter((l) => !reserved.has(l));
    if (free.length) orbLine(pick(free), s - 20, 7);
    return;
  }
  const want = Math.random() < lerp(0.18, 0.62, d) ? 2 : 1;
  const nBlock = Math.max(0, Math.min(want, 2 - reserved.size));
  const cand = all.filter((l) => !reserved.has(l)).sort(() => Math.random() - 0.5);
  const blocked = cand.slice(0, nBlock);
  for (const l of blocked) addObstacle(pickType(d), s + rr(-3, 3), LANES[l] + rr(-0.45, 0.45));
  const free = all.filter((l) => !blocked.includes(l) && !reserved.has(l));
  if (!free.length) return;
  if (rider.hearts < 3 && G.sinceHeart > 1500) { addPickup('heart', s, LANES[pick(free)]); G.sinceHeart = 0; }
  else if (Math.random() < 0.62) orbLine(pick(free), s - rr(20, 30), 5 + ((Math.random() * 3) | 0));
}
function orbLine(lane, s0, n) {
  const zig = Math.random() < 0.25 && lane !== 1;
  for (let k = 0; k < n; k++) {
    const x = zig ? lerp(LANES[lane], 0, smooth(clamp(k / (n - 1), 0, 1))) : LANES[lane];
    addPickup('orb', s0 + k * 4.6, x);
  }
}
function trySpawnCar() {
  if (obstacles.filter((o) => o.type === 'car').length >= 3) return;
  const v = rr(13, 19);
  if (rider.speed - v < 7) return;
  const s = rider.s + 310;
  const lanes = [0, 1, 2].filter((l) => !laneBlockedNear(l, s, 16));
  if (!lanes.length) return;
  const lane = pick(lanes);
  addObstacle('car', s, LANES[lane], { v, lane, targetX: LANES[lane] });
}
function carAI(car, dt) {
  car.s += car.v * dt;
  // впереди препятствие в своей полосе: перестраиваемся туда, где свободно, но не под колёса игроку
  const ahead = obstacles.find((o) => o.type !== 'car' && !o.knocked && o.s > car.s && o.s - car.s < 34 && Math.abs(o.x - car.targetX) < o.hw + 1.2);
  if (ahead) {
    const riderLane = Math.round(rider.x / LANE) + 1;
    const opts = [0, 1, 2].filter((l) => l !== car.lane && !laneBlockedNear(l, ahead.s, 12) && (car.s - rider.s > 45 || l !== riderLane));
    if (opts.length) { car.lane = opts.sort((a, b) => Math.abs(a - car.lane) - Math.abs(b - car.lane))[0]; car.targetX = LANES[car.lane]; }
    else car.v = Math.max(0, car.v - 9 * dt);
  }
  const dx = car.targetX - car.x;
  const step = Math.sign(dx) * Math.min(Math.abs(dx), 2.8 * dt);
  car.x += step;
  car.yaw = damp(car.yaw, -Math.atan2(step / Math.max(dt, 1e-4), Math.max(car.v, 1)), 8, dt);
}

function hit(ob) {
  if (ob.type === 'cones' && rider.boostLevel > 0.5) {
    knock(ob, 1); G.bonus += 20; sound.smash(); toast(t('toastCones'));
    return;
  }
  ob.hitPlayer = true;
  if (rider.invuln > 0) return;
  rider.hearts -= 1;
  rider.invuln = 2;
  rider.speed *= 0.45;
  rider.boostToggle = false;
  G.combo = 0;
  cam.shake = reducedMotion ? 0.2 : 1;
  ui.flash.classList.add('is-on');
  requestAnimationFrame(() => requestAnimationFrame(() => ui.flash.classList.remove('is-on')));
  sound.crash();
  if (!platform.haptic('crash') && navigator.vibrate) try { navigator.vibrate(140); } catch (_) { /* нет вибро */ }
  knock(ob, 0.6);
  if (rider.hearts <= 0) gameOver();
  else toast(t(rider.hearts === 1 ? 'toastOneLife' : 'toastCareful'), 'bad');
}
function knock(ob, power) {
  if (ob.type === 'car') { ob.ghost = 1.6; ob.v += 4; return; }
  ob.knocked = true;
  ob.kvx = (ob.x >= rider.x ? 1 : -1) * rr(3, 6) * power;
  ob.kvy = rr(4, 7) * power;
  ob.spin = rr(-9, 9);
}

const _pos = new THREE.Vector3(), _chest = new THREE.Vector3(), _camN = new THREE.Vector3(), _look = new THREE.Vector3(), _ndc0 = new THREE.Vector3(), _ndc1 = new THREE.Vector3(), _tmp = new THREE.Vector3();

function updateRider(dt) {
  const play = G.state === 'play';
  const d = clamp((rider.s - G.runStart) / 7000, 0, 1);
  let steer = 0, brake = false, boostHeld = false;
  if (play) {
    const kb = (held(KEY.right) ? 1 : 0) - (held(KEY.left) ? 1 : 0);
    const tilt = settings.control === 'tilt' && hasTouch ? input.tilt : 0;
    steer = clamp(kb + input.touchSteer + input.pad.steer + tilt, -1, 1);
    brake = held(KEY.brake) || input.pad.brake || input.touchBrake;
    boostHeld = held(KEY.boost) || input.pad.boost;
  } else if (G.state === 'menu') {
    const xt = Math.sin(G.time * 0.33) * 2.6 + Math.sin(G.time * 0.81) * 0.8;
    steer = clamp((xt - rider.x) * 0.45, -0.7, 0.7);
  }
  rider.steer = damp(rider.steer, steer, 10, dt);
  rider.braking = brake;
  const boosting = play && (boostHeld || rider.boostToggle) && rider.meter > 0;
  if (boosting) {
    rider.meter = Math.max(0, rider.meter - 0.29 * dt);
    if (rider.meter <= 0) { rider.boostToggle = false; toast(t('toastBoostEmpty'), 'bad'); }
  }
  rider.boostLevel = damp(rider.boostLevel, boosting ? 1 : 0, boosting ? 4 : 2.2, dt);

  let target;
  if (play) target = (24 + 20 * d) * (boosting ? 1.45 : 1) * (brake ? 0.55 : 1) * (1 - weather.wet * 0.08);
  else if (G.state === 'menu') target = 22;
  else target = 0;
  rider.speed = damp(rider.speed, target, target > rider.speed ? (boosting ? 1.8 : 0.7) : (G.state === 'over' ? 0.9 : 1.6), dt);
  if (G.state === 'over' && rider.speed < 0.3) rider.speed = 0;

  const sN = clamp(rider.speed / 44, 0, 1.5);
  const vxMax = 8.5 + 3 * sN;
  rider.vx = damp(rider.vx, steer * vxMax, steer ? 7 : 5, dt);
  const curv = path.curv(rider.s);
  const drift = play ? curv * rider.speed * rider.speed * 0.11 : 0;
  rider.x += (rider.vx + drift) * dt;
  if (Math.abs(rider.x) > XLIM) {
    rider.x = Math.sign(rider.x) * XLIM;
    if (Math.sign(rider.vx) === Math.sign(rider.x)) rider.vx *= 0.2;
    if (play) { rider.speed *= 1 - 0.5 * dt; if (Math.random() < dt * 6) sound.noise(0.12, 4000, 1500, 0.05, 'highpass'); }
  }
  const prevS = rider.s;
  rider.s += rider.speed * dt;
  rider.invuln = Math.max(0, rider.invuln - dt);
  rider.lean = damp(rider.lean, clamp((rider.vx / vxMax) * 0.5 - curv * rider.speed * rider.speed * 0.0024, -0.62, 0.62), 6, dt);
  rider.wheel += (rider.speed / 0.33) * dt;
  if (play) {
    G.maxSpeed = Math.max(G.maxSpeed, rider.speed);
    G.sinceHeart += rider.speed * dt;
  }
  return { prevS, d, boosting };
}

function updateWorld(dt, prevS, d) {
  const play = G.state === 'play';
  if (play) {
    while (G.nextRow < rider.s + 560) { spawnRow(G.nextRow, d); G.nextRow += lerp(78, 38, d) * rr(0.85, 1.25); }
    if (rider.s - G.runStart > 480) {
      G.carTimer -= dt;
      if (G.carTimer <= 0) { trySpawnCar(); G.carTimer = lerp(8, 3.6, d) * rr(0.8, 1.3); }
    }
  }
  for (let i = obstacles.length - 1; i >= 0; i--) {
    const ob = obstacles[i];
    const dsPrev = ob.s - prevS;
    if (ob.type === 'car') carAI(ob, dt);
    if (ob.knocked) {
      ob.kvy -= 16 * dt; ob.kx += ob.kvx * dt; ob.ky = Math.max(0, ob.ky + ob.kvy * dt); ob.s += rider.speed * 0.35 * dt;
      if (ob.ky === 0 && ob.kvy < 0) { ob.kvy = -ob.kvy * 0.3; ob.kvx *= 0.6; ob.spin *= 0.6; }
    }
    ob.ghost = Math.max(0, ob.ghost - dt);
    const ds = ob.s - rider.s;
    if (play && !ob.knocked && ob.ghost <= 0 && !ob.hitPlayer) {
      const reach = ob.hl + 1.0;
      if (Math.min(ds, dsPrev) < reach && Math.max(ds, dsPrev) > -reach && Math.abs(ob.x - rider.x) < ob.hw + 0.38) hit(ob);
    }
    if (play && !ob.passed && ds < -(ob.hl + 1.0)) {
      ob.passed = true;
      if (!ob.hitPlayer && !ob.knocked && ob.ghost <= 0 && Math.abs(ob.x - rider.x) < ob.hw + 0.38 + 0.95) {
        G.near++; G.bonus += 40; sound.near(); toast(t('toastNear'));
      }
    }
    if (ds < -40 || ds > 950) { giveMesh(ob.type, ob.mesh); obstacles.splice(i, 1); continue; }
    const m = ob.mesh;
    m.visible = ds < 760;
    if (!m.visible) continue;
    path.sample(ob.s, SMP);
    const lx = ob.x + ob.kx;
    m.position.set(SMP.px + SMP.rx * lx + SMP.ux * ob.ky, SMP.py + SMP.ry * lx + SMP.uy * ob.ky, SMP.pz + SMP.rz * lx + SMP.uz * ob.ky);
    orient(m, SMP, ob.yaw);
    if (ob.knocked) { m.rotateZ(ob.spin * (ob.ky * 0.15 + 0.2)); m.rotateX(ob.spin * 0.1 * ob.ky); }
  }
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    const ds = p.s - rider.s, dsPrev = p.s - prevS;
    if (play && Math.min(ds, dsPrev) < 1.6 && Math.max(ds, dsPrev) > -1.6 && Math.abs(p.x - rider.x) < 1.25) {
      if (p.type === 'orb') {
        G.orbs++;
        rider.meter = Math.min(1, rider.meter + 0.1);
        G.combo = G.comboTimer > 0 ? G.combo + 1 : 0;
        G.comboTimer = 1.1;
        sound.pickup(G.combo);
        platform.haptic('orb');
        burst(0x9ff6ff);
      } else {
        rider.hearts = Math.min(3, rider.hearts + 1);
        sound.heart();
        platform.haptic('heart');
        burst(0xff8a7e);
        toast(t('toastLife'));
      }
      giveMesh(p.type, p.mesh);
      pickups.splice(i, 1);
      continue;
    }
    if (ds < -20) { giveMesh(p.type, p.mesh); pickups.splice(i, 1); continue; }
    p.mesh.visible = ds < 720;
    if (!p.mesh.visible) continue;
    path.sample(p.s, SMP);
    const bob = 1.05 + Math.sin(G.time * 3 + p.phase) * 0.12;
    p.mesh.position.set(SMP.px + SMP.rx * p.x + SMP.ux * bob, SMP.py + SMP.ry * p.x + SMP.uy * bob, SMP.pz + SMP.rz * p.x + SMP.uz * bob);
    orient(p.mesh, SMP, G.time * 2 + p.phase);
    if (p.mesh.userData.ring) p.mesh.userData.ring.rotation.x = G.time * 2.4 + p.phase;
    // ореол гаснет у самой камеры, иначе пролетающая мимо сфера раздувается в пятно
    const glow = p.mesh.userData.glow;
    if (glow) glow.material.opacity = 0.6 * smooth(clamp((p.mesh.position.distanceTo(camera.position) - 3) / 7, 0, 1));
  }
  G.comboTimer = Math.max(0, G.comboTimer - dt);
  for (const b of bursts) {
    if (b.life <= 0) continue;
    b.life -= dt;
    const a = b.pts.geometry.attributes.position;
    for (let i = 0; i < 16; i++) {
      a.array[i * 3] += b.vel[i * 3] * dt; a.array[i * 3 + 1] += b.vel[i * 3 + 1] * dt; a.array[i * 3 + 2] += b.vel[i * 3 + 2] * dt;
      b.vel[i * 3 + 1] -= 9 * dt;
    }
    a.needsUpdate = true;
    b.pts.material.opacity = clamp(b.life / 0.6, 0, 1);
    if (b.life <= 0) b.pts.visible = false;
  }
  if (play) {
    G.score = (rider.s - G.runStart) + G.orbs * 25 + G.bonus;
    if (rider.s - G.runStart >= G.nextKm) { toast(t('toastKm', { n: G.nextKm / 1000 })); G.nextKm += 1000; }
  }
}

function updateScenery() {
  updateChunks(rider.s);
  for (const p of puffs) {
    if (p.s < rider.s - 45) placePuff(p, rider.s + 760, rider.s + 1100);
    const dist = p.sp.position.distanceTo(camera.position);
    p.sp.material.opacity = p.alpha * smooth(clamp((dist - 7) / 24, 0, 1)) * (1 - smooth(clamp((dist - 960) / 200, 0, 1))) * (1 + weather.wet * 0.3);
    p.sp.material.color.copy(pal.cloudLit);
  }
  for (const o of spires) if (o.s < rider.s - 160) placeSpire(o, rider.s + 900, rider.s + 1500);
  for (const o of castles) if (o.s < rider.s - 300) placeCastle(o, rider.s + 1700, rider.s + 3200);
  updateValleyCastle();
  for (const o of mountains) if (o.s < rider.s - o.rad - 700) placeMountain(o, rider.s + 2200, rider.s + 3600);
  sky.position.copy(camera.position);
  const cell = sea.userData.cell;
  const sx = Math.round(camera.position.x / cell) * cell, sz = Math.round(camera.position.z / cell) * cell;
  sea.position.set(sx, CLOUD_Y, sz);
  const m = 640;
  seaMat.uniforms.uOff.value.set(((sx % m) + m) % m, ((sz % m) + m) % m);
  for (const r of ridges) { r.mesh.position.set(camera.position.x, 0, camera.position.z); r.mesh.rotation.y = -rider.s * r.spin; }
}

const RAIN_TINT = new THREE.Color(0.93, 0.97, 1.05);
function updatePalette(dt) {
  const f = (rider.s / PAL_LEN) % PAL.length, i = Math.floor(f);
  const t = smooth(clamp((f - i - 0.6) / 0.4, 0, 1));
  pal.phaseKey = i * 100 + Math.round(t * 10);
  const A = PAL[i], Bp = PAL[(i + 1) % PAL.length];
  for (const k of COLOR_KEYS) pal[k].copy(A[k]).lerp(Bp[k], t);
  for (let j = 0; j < 3; j++) pal.mount[j].copy(A.mount[j]).lerp(Bp.mount[j], t);
  pal.sunDir.copy(A.sunDir).lerp(Bp.sunDir, t).normalize();
  for (const k of NUM_KEYS) pal[k] = lerp(A[k], Bp[k], t);
  // в долине замка — закат, как на картинке (кроме глубокой ночи); над долиной встаёт луна
  const vw = valleyW(rider.s) * (1 - smooth(clamp((pal.night - 0.3) / 0.4, 0, 1)));
  if (vw > 0.001) {
    for (const k of COLOR_KEYS) pal[k].lerp(VPAL[k], vw);
    for (let j = 0; j < 3; j++) pal.mount[j].lerp(VPAL.mount[j], vw);
    for (const k of NUM_KEYS) pal[k] = lerp(pal[k], VPAL[k], vw);
    const el = Math.asin(clamp(pal.sunDir.y, -1, 1)), elv = lerp(el, 0.08, vw), hz = Math.hypot(pal.sunDir.x, pal.sunDir.z) || 1;
    pal.sunDir.set(pal.sunDir.x / hz * Math.cos(elv), Math.sin(elv), pal.sunDir.z / hz * Math.cos(elv));
  }
  pal.valley = vw;
  skyMat.uniforms.uMoon.value = vw;

  // погода: дождь начинается и кончается сам, по пути
  if (rider.s > weather.next) {
    if (weather.target === 0) { weather.target = 1; weather.next = rider.s + rr(500, 900); }
    else { weather.target = 0; weather.next = rider.s + rr(2600, 4600); }
  }
  weather.wet = damp(weather.wet, weather.target, 0.35, dt);
  const w = weather.wet;
  if (w > 0.001) {
    for (const k of ['zenith', 'mid', 'horizon', 'below', 'fog', 'cloudLit', 'cLit', 'cloudShade', 'cShade']) {
      const c = pal[k], l = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
      _c.setRGB(l, l, l).multiply(RAIN_TINT);
      c.lerp(_c, w * 0.7).multiplyScalar(1 - w * 0.22);
    }
    pal.sunI *= 1 - w * 0.75;
    pal.cover = lerp(pal.cover, 0.95, w);
    pal.motes *= 1 - w;
    pal.disc *= 1 - w;
  }
  // молния в ночной грозе
  weather.flash = Math.max(0, weather.flash - dt * 6);
  if (w > 0.6 && pal.night > 0.5) {
    weather.flashTimer -= dt;
    if (weather.flashTimer <= 0) { weather.flash = 1; weather.flashTimer = rr(5, 12); setTimeout(() => sound.thunder(), rr(300, 1400)); }
  }

  scene.fog.color.copy(pal.fog);
  scene.fog.density = FOG_BASE * (1 + w * 1.3);
  seaMat.uniforms.uFogDensity.value = scene.fog.density;
  birdMat.uniforms.uFogDensity.value = scene.fog.density;
  hemi.color.copy(pal.hemiSky); hemi.groundColor.copy(pal.hemiGround); hemi.intensity = pal.hemiI * (1 + weather.flash * 2);
  sun.color.copy(pal.sunCol); sun.intensity = pal.sunI;
  scene.environmentIntensity = pal.envI;
  skyMat.uniforms.uStars.value = pal.stars * (1 - w);
  skyMat.uniforms.uCover.value = pal.cover;
  skyMat.uniforms.uDisc.value = pal.disc;
  ridges.forEach((r, j) => r.mesh.material.uniforms.uColor.value.copy(pal.mount[j]).lerp(pal.fog, r.haze));
  U.mist.value.copy(pal.cloudLit).lerp(pal.fog, 0.3);
  U.wind.value = 1 + w * 1.2 + rider.boostLevel * 0.3;
  renderer.toneMappingExposure = pal.exposure * (1 + weather.flash * 1.4);
  compMat.uniforms.uSat.value = pal.sat * (1 - w * 0.12);
  compMat.uniforms.uContrast.value = pal.contrast;
  compMat.uniforms.uTint.value.copy(pal.tint);
  compMat.uniforms.uBloom.value = 0.11 + pal.night * 0.08;
  U.wet.value = w;
  U.night.value = pal.night;
  U.fogSun.value.copy(pal.sun).multiplyScalar(0.75).lerp(pal.fog, 0.35);
  U.heightFog.value = 1.8 + w * 0.6 + pal.valley * 0.9;
  // ночью светятся фара, катафоты, шевроны и огни машин
  const nightGlow = pal.night;
  const lamp = smooth(clamp((nightGlow - 0.25) / 0.5, 0, 1));
  headlight.intensity = 340 * lamp + w * 50;
  U.headI.value = 2.3 * lamp * (1 + w * 0.15);
  reflMat.emissiveIntensity = 0.3 + nightGlow * 3.5;
  signMat.emissiveIntensity = nightGlow * 0.45;
  castleGlowMat.emissiveIntensity = 0.12 + 3.2 * smooth(clamp((nightGlow - 0.15) / 0.6, 0, 1));
  MO.coneBand.emissiveIntensity = nightGlow * 0.8;
  MO.carHead.emissiveIntensity = 1 + nightGlow * 3;
  MO.carTail.emissiveIntensity = 2 + nightGlow * 2.5;
  MO.beacon.emissiveIntensity = Math.sin(G.time * 7) > -0.1 ? 3 + nightGlow * 4 : 0.2;
  moteMat.uniforms.uOpacity.value = pal.motes * 0.6;
  moteMat.uniforms.uSeed.value = 1 - smooth(clamp(nightGlow / 0.7, 0, 1));
  rainMat.uniforms.uOpacity.value = w * 0.42;
  rain.visible = w > 0.02;
}

function placeBike(dt) {
  path.sample(rider.s, SMP_BIKE);
  const o = SMP_BIKE;
  bike.root.position.set(o.px + o.rx * rider.x, o.py + o.ry * rider.x, o.pz + o.rz * rider.x);
  orient(bike.root, o, -Math.atan2(rider.vx, Math.max(rider.speed, 4)) * 0.8);
  bike.update(dt, { spin: rider.wheel, lean: rider.lean, steer: rider.steer, tuck: rider.boostLevel, brake: rider.braking && G.state === 'play', boost: rider.boostLevel, bounce: Math.sin(G.time * 13) * 0.004 * clamp(rider.speed / 30, 0, 1.5) });
  // мигает только модель: если спрятать весь root, вместе с ним пропадёт фара, число источников света
  // изменится, и three.js пересоберёт шейдеры почти всех материалов — игра встанет на несколько секунд
  bike.lean.visible = !(rider.invuln > 0 && Math.sin(G.time * 34) > 0.3);
  _chest.set(o.ux, o.uy, o.uz).multiplyScalar(bike.chest).add(bike.root.position);
  // свет следует за гонщиком; центр теней привязан к сетке текселей, чтобы тень не дрожала
  if (Q.shadows) {
    const texel = 88 / Q.shadowSize;
    _ax.crossVectors(pal.sunDir, UPV);
    if (_ax.lengthSq() < 1e-6) _ax.set(1, 0, 0);
    _ax.normalize();
    _ay.crossVectors(_ax, pal.sunDir).normalize();
    const p = bike.root.position;
    const a = Math.round(p.dot(_ax) / texel) * texel, b = Math.round(p.dot(_ay) / texel) * texel, c = p.dot(pal.sunDir);
    sun.target.position.copy(_ax).multiplyScalar(a).addScaledVector(_ay, b).addScaledVector(pal.sunDir, c);
    sun.position.copy(sun.target.position).addScaledVector(pal.sunDir, 220);
  } else {
    sun.target.position.copy(bike.root.position);
    sun.position.copy(bike.root.position).addScaledVector(pal.sunDir, 100);
  }
}

const _sv = new THREE.Vector3();
function updateSunView() {
  _sv.copy(pal.sunDir).transformDirection(camera.matrixWorldInverse);
  U.sunView.value.copy(_sv);
  _sv.copy(camera.position).addScaledVector(pal.sunDir, 2000).project(camera);
  const front = camera.getWorldDirection(_tmp).dot(pal.sunDir) > 0.05;
  const edge = Math.max(Math.abs(_sv.x), Math.abs(_sv.y));
  const fade = front ? 1 - smooth(clamp((edge - 0.8) / 0.7, 0, 1)) : 0;
  sunScreen.on = fade > 0.01;
  sunScreen.uv.set(_sv.x * 0.5 + 0.5, _sv.y * 0.5 + 0.5);
  compMat.uniforms.uRays.value.copy(pal.sun).multiplyScalar(fade * (1 - pal.night) * (1 - weather.wet * 0.85) * 0.6);
  compMat.uniforms.uBlur.value = G.state === 'play' && Q.blurN > 1 ? clamp((rider.speed - 26) / 30, 0, 1) * 0.045 + rider.boostLevel * 0.05 : 0;
  compMat.uniforms.uBlurC.value.set(clamp(_ndc0.x * 0.5 + 0.5, 0, 1), clamp(_ndc0.y * 0.5 + 0.5, 0, 1));
  // фара в координатах камеры для пятна света в шейдерах
  if (U.headI.value > 0) {
    _hp.copy(HEAD_LOCAL).applyQuaternion(bike.root.quaternion).add(bike.root.position).applyMatrix4(camera.matrixWorldInverse);
    U.headPosV.value.copy(_hp);
    U.headDirV.value.copy(HEAD_AXIS).applyQuaternion(bike.root.quaternion).transformDirection(camera.matrixWorldInverse);
  }
}
const _hp = new THREE.Vector3(), HEAD_LOCAL = new THREE.Vector3(0, 0.97, 0.75), HEAD_AXIS = new THREE.Vector3(0, -0.03, 1).normalize();

/* Камера: обычная поза, затем dolly zoom к груди гонщика и сдвиг проекции,
   чтобы гонщик остался в той же точке экрана */
function updateCamera(dt) {
  const aspect = camera.aspect;
  const portrait = clamp((1.25 - aspect) / 0.75, 0, 1);
  const back = 6 + portrait * 0.8, up = 2.15 + portrait * 1.0;
  const tanBase = Math.max(Math.tan((57 * Math.PI) / 360), Math.min(0.68 / aspect, Math.tan((38 * Math.PI) / 180)));
  cam.x = damp(cam.x, rider.x * (0.72 + portrait * 0.14), 5, dt);
  cam.lookX = damp(cam.lookX, rider.x * 0.9, 7, dt);
  path.pos(rider.s - back, cam.x, up, _camN, SMP_CAM);
  camera.up.set(SMP_CAM.ux, SMP_CAM.uy, SMP_CAM.uz).lerp(UPV, 0.45).normalize();
  path.pos(rider.s + 5.5 + portrait * 3, cam.lookX, 1.0 + portrait * 0.2, _look);
  // обзор в меню: мышь или палец вращают камеру вокруг гонщика; без касаний — медленный облёт
  if (G.state === 'menu') {
    look.idle += dt;
    if (!look.drag && look.idle > 4) { look.yaw = damp(look.yaw, Math.sin(G.time * 0.12) * 0.5, 0.4, dt); look.pitch = damp(look.pitch, 0.05, 0.4, dt); }
  } else { look.yaw = damp(look.yaw, 0, 3, dt); look.pitch = damp(look.pitch, 0, 3, dt); }
  if (Math.abs(look.yaw) > 1e-3 || Math.abs(look.pitch) > 1e-3) {
    _tmp.subVectors(_camN, _chest);
    _q.setFromAxisAngle(UPV, look.yaw);
    _tmp.applyQuaternion(_q);
    _ax.crossVectors(_tmp, UPV).normalize();
    _q.setFromAxisAngle(_ax, -look.pitch);
    _tmp.applyQuaternion(_q);
    _camN.copy(_chest).add(_tmp);
    _look.lerp(_chest, smooth(clamp(Math.abs(look.yaw) / 0.9 + look.pitch, 0, 1)));
    path.sample(rider.s - back * Math.cos(look.yaw), SMP2);
    _camN.y = Math.max(_camN.y, SMP2.py + 0.6);
  }
  if (cam.shake > 0) {
    const a = cam.shake * cam.shake * 0.35;
    _camN.x += (Math.random() - 0.5) * a; _camN.y += (Math.random() - 0.5) * a; _camN.z += (Math.random() - 0.5) * a;
    cam.shake = Math.max(0, cam.shake - dt * 2.2);
  }
  if (!reducedMotion && G.state === 'play') {
    const v = clamp((rider.speed - 30) / 40, 0, 1) * 0.025 + rider.boostLevel * 0.03;
    _camN.y += Math.sin(G.time * 41) * v;
    _camN.x += Math.sin(G.time * 33 + 1) * v;
  }
  camera.position.copy(_camN);
  camera.lookAt(_look);
  camera.fov = (2 * Math.atan(tanBase) * 180) / Math.PI;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  _ndc0.copy(_chest).project(camera);

  // ширина линзы: ускорение, немного скорость, плюс ручная настройка колесом или щипком
  const factor = { off: 0, soft: 0.55, full: 1 }[settings.lens] ?? 1;
  const speedN = G.state === 'play' ? clamp((rider.speed - 30) / 40, 0, 1) : 0;
  const target = Math.max(factor * clamp(rider.boostLevel * 0.92 + speedN * 0.2, 0, 1), settings.lens === 'off' ? 0 : lens.manual);
  lens.w = damp(lens.w, target, 2.6, dt);
  if (lens.w < 0.002) { lens.curve = 0; compMat.uniforms.uCurve.value = 0; compMat.uniforms.uAberr.value = 0; return; }
  const spread = 1 + 0.72 * lens.w, curve = 0.3 * lens.w * lens.w;
  lens.curve = curve;
  camera.position.copy(_chest).addScaledVector(_tmp.copy(_camN).sub(_chest), 1 / spread);
  const tanW = tanBase * spread * (1 + curve);
  camera.fov = (2 * Math.atan(tanW) * 180) / Math.PI;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  _ndc1.copy(_chest).project(camera);
  const e = camera.projectionMatrix.elements;
  e[8] += _ndc1.x - _ndc0.x;
  e[9] += _ndc1.y - _ndc0.y;
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  const cx = clamp(_ndc0.x * 0.5 + 0.5, 0, 1), cy = clamp(_ndc0.y * 0.5 + 0.5, 0, 1);
  compMat.uniforms.uCenter.value.set(cx, cy);
  let maxR2 = 0;
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) maxR2 = Math.max(maxR2, ((x - cx) * aspect) ** 2 + (y - cy) ** 2);
  compMat.uniforms.uMaxR2.value = maxR2;
  compMat.uniforms.uCurve.value = curve;
  compMat.uniforms.uAberr.value = curve * 0.02;
}

function updateEffects(dt) {
  const amt = G.state === 'play' ? rider.boostLevel * 0.3 + clamp((rider.speed - 34) / 30, 0, 1) * 0.07 : 0;
  streakMat.opacity = amt;
  streaks.visible = amt > 0.01;
  if (streaks.visible) {
    const v = rider.speed * 1.6;
    for (let i = 0; i < STREAKS; i++) {
      const s = streakData[i];
      s.z += v * dt;
      if (s.z > -1) { s.z = rr(-70, -40); s.len = rr(2, 6); }
      const L = s.len * (0.6 + rider.boostLevel);
      streakPos.set([s.x, s.y, s.z, s.x, s.y, s.z - L], i * 6);
    }
    streakGeo.attributes.position.needsUpdate = true;
  }
  moteMat.uniforms.uSpeed.value = rider.speed * 0.7;
  moteMat.uniforms.uScale.value = renderer.getPixelRatio() * window.innerHeight * 0.9;
  rainMat.uniforms.uSpeed.value = rider.speed * 0.9;
  updateBirds(dt);
}

function updateHud() {
  ui.veil.style.setProperty('--vig', (0.24 + rider.boostLevel * 0.22).toFixed(3));
  if (G.state === 'menu') {
    const alt = Math.round(ALT0 + SMP_BIKE.py);
    if (alt !== lastHud.alt) { lastHud.alt = alt; ui.kicker.textContent = t('kicker', { alt: fmt(alt) }); }
    return;
  }
  if (ui.hud.hidden) return;
  const score = Math.floor(G.score);
  if (score !== lastHud.score) { lastHud.score = score; ui.score.textContent = fmt(score); }
  const km = Math.floor((rider.s - G.runStart) / 10);
  if (km !== lastHud.km) { lastHud.km = km; ui.km.textContent = fmtKm(km * 10); }
  const alt = Math.round(ALT0 + SMP_BIKE.py);
  if (alt !== lastHud.alt) { lastHud.alt = alt; ui.alt.textContent = `${fmt(alt)} ${t('m')}`; }
  const sp = Math.round(rider.speed * 3.6);
  if (sp !== lastHud.speed) { lastHud.speed = sp; ui.speed.textContent = sp; }
  if (rider.hearts !== lastHud.hearts) { lastHud.hearts = rider.hearts; heartEls.forEach((h, i) => h.classList.toggle('is-lost', i >= rider.hearts)); }
  const m = Math.round(rider.meter * 100);
  if (m !== lastHud.meter) { lastHud.meter = m; boostBtn.style.setProperty('--m', (m / 100).toFixed(2)); boostBtn.classList.toggle('is-empty', m < 6); }
  const on = rider.boostLevel > 0.5;
  if (on !== lastHud.on) { lastHud.on = on; boostBtn.classList.toggle('is-on', on); }
}

/* =====================================================================
   Кадр
   ===================================================================== */
let last = performance.now();
const perf = { acc: 0, n: 0, warm: 0, cool: 0 };
function frame(now) {
  requestAnimationFrame(frame);
  const raw = (now - last) / 1000;
  last = now;
  tick(raw);
}
function tick(raw, noRender = false) {
  pollPad();
  if (G.adOpen) return;
  if (G.state === 'paused') {
    if (G.needsRender) { renderFrame(); G.needsRender = false; }
    return;
  }
  const dt = clamp(raw, 0, 0.05);
  G.time += dt;
  U.time.value = G.time;
  const { prevS, d } = updateRider(dt);
  updatePalette(dt);
  placeBike(dt);
  updateWorld(dt, prevS, d);
  updateCamera(dt);
  updateSunView();
  updateScenery();
  updateEffects(dt);
  updateEnv(dt);
  updateHud();
  if (G.state === 'over') {
    G.overTimer += dt;
    if (G.overTimer > 0.9 && ui.over.hidden) showScreen('over');
  }
  sound.update(rider.speed, rider.boostLevel, G.state === 'play', weather.wet);
  renderer.shadowMap.needsUpdate = (G.frameNo++ % Q.shadowEvery) === 0;
  if (!noRender) renderFrame();
  // качество подстраивается под устройство: разрешение вверх и вниз, потом дорогие эффекты
  if (settings.quality === 'auto' && !document.hidden) {
    perf.warm += raw;
    perf.cool -= raw;
    if (perf.warm > 3) {
      perf.acc += raw; perf.n++;
      if (perf.acc > 1.5) {
        const avg = perf.acc / perf.n;
        perf.acc = 0; perf.n = 0;
        if (avg > 1 / 45) {
          if (Q.pr > Q.minPr + 0.01) { Q.pr = Math.max(Q.minPr, Q.pr - 0.15); resize(); perf.cool = 8; }
          else if (Q.drops < 5) {
            Q.drops++;
            if (Q.rays) Q.rays = false;
            else if (Q.blurN > 1) Q.blurN = 1; // размытие гасим униформой: смена define пересобрала бы шейдер посреди поездки
            else if (Q.bloom) Q.bloom = false;
            else if (Q.shadows && Q.shadowEvery < 6) { Q.shadowEvery = 6; if (Q.shadowSize > 512) { Q.shadowSize = 512; applyShadows(); } }
            else Q.grassDist *= 0.6;
            perf.cool = 10;
          }
        } else if (avg < 1 / 56 && perf.cool <= 0 && Q.pr < Q.cap - 0.01) { Q.pr = Math.min(Q.cap, Q.pr + 0.1); resize(); perf.cool = 6; }
      }
    }
  }
}

/* =====================================================================
   Запуск
   ===================================================================== */
path.init();
rider.s = 40;
applyShadows();
buildSea();
updatePalette(0);
updateChunks(rider.s, true);
initMountains(rider.s);
initSpires(rider.s);
initCastles(rider.s);
updateValleyCastle();
initPuffs(rider.s);
placeFlock(flocks[0], rider.s + 300);
placeFlock(flocks[1], rider.s + 520);
resize();
syncSettingsUI();
updateHints();
showScreen('menu');
// рекорд из облака Telegram, если на другом устройстве он больше
platform.cloudGet('best').then((v) => {
  try { const c = v && JSON.parse(v); if (c && c.score > best.score) { Object.assign(best, { score: c.score, dist: c.dist || 0 }); store.set('best', best); if (G.state === 'menu') updateBest(); } } catch (_) { /* в облаке мусор — оставляем свой */ }
});
placeBike(0);
updateCamera(0.016);
updateEnv(0, true);
if (settings.control === 'tilt' && hasTouch) {
  // разрешение на наклон на iPhone можно спросить только по нажатию: ждём кнопку «Поехали»
  if (typeof (window.DeviceOrientationEvent || {}).requestPermission !== 'function') enableTilt();
}
// все шейдеры собираем заранее и параллельно, заодно греем запасы препятствий: в поездке не будет подвисаний
// препятствия и находки ставим на дорогу впереди, в кадр и в зону теней: так соберутся и их варианты для карты теней
const warm = Object.keys(MAKERS).map((type, k) => { const m = takeMesh(type); path.pos(rider.s + 14 + k * 5, LANES[k % 3], 0, m.position); return [type, m]; });
const warmShow = [rain, streaks, bike.flame, ...bursts.map((b) => b.pts), ...castles.map((o) => o.group)];
const warmWas = warmShow.map((o) => o.visible);
for (const o of warmShow) o.visible = true;
(renderer.compileAsync ? renderer.compileAsync(scene, camera) : Promise.resolve()).catch(() => {}).then(() => {
  // один прогревочный кадр за экраном загрузки: compileAsync не собирает шейдеры теней и всё, что включается по ходу
  try { renderer.shadowMap.needsUpdate = true; renderFrame(); } catch (_) { /* не страшно: соберётся в поездке */ }
  for (const [type, m] of warm) giveMesh(type, m);
  warmShow.forEach((o, i) => { o.visible = warmWas[i]; });
  if (CAPTURE) { $('#loading').hidden = true; window.skyRoadReady = true; return; }
  requestAnimationFrame((now) => {
    last = now;
    frame(now);
    requestAnimationFrame(() => { $('#loading').hidden = true; platform.ready(); });
  });
});

// для отладки в консоли
// переход в другую точку пути (для съёмки ролика): мир вокруг строится сразу
function jumpTo(s) {
  rider.s = s;
  clearEntities();
  G.nextRow = s + 200;
  rebuildChunks();
  for (const o of mountains) placeMountain(o, s + 200, s + 3200);
  for (const o of spires) placeSpire(o, s + 80, s + 1400);
  castles.forEach((o, i) => placeCastle(o, s + (i ? 1900 : 420), s + (i ? 2900 : 700)));
  vCastle.k = null; updateValleyCastle();
  for (const p of puffs) placePuff(p, s - 30, s + 1100);
  placeFlock(flocks[0], s + 300);
  placeFlock(flocks[1], s + 520);
}
window.skyRoad = { U, headlight, castles, vCastle, VC, valleyW, G, rider, lens, settings, Q, weather, look, pal, renderer, chunks, stats, obstacles, pickups, LANES, input, tick, jumpTo, startRun, gameOver, platform, camera, bike, renderFrame, updateSunView, sideMode, path };
