/* Дописываем к стандартным материалам three.js свои куски шейдеров:
   - склоны и горы: трава, скала со слоями и снег смешиваются по крутизне и высоте,
     у каждого слоя своя карта нормалей;
   - дорога: асфальт, разметка без текстур (чёткая на любом расстоянии), колеи, лужи в дождь;
   - трава и деревья качаются на ветру, по лугам бегут порывы, трава светится против солнца;
   - туман светлее и теплее в сторону солнца и гуще у облаков, низ всего тонет в дымке;
   - ночью фара высвечивает дорогу и обочину конусом метров на сто, разметка в луче светится. */

const VS_DECL = /* glsl */`
varying float vWY;
uniform float uTime;
uniform float uWind;
#ifdef SR_TERRAIN
  varying vec3 vWN;
  varying vec3 vObj;
  varying vec2 vTUv;
  varying float vDirt;
  attribute float aDirt;
#endif
#ifdef SR_ROAD
  varying vec2 vTUv;
  attribute float aVal;
  varying float vVal;
#endif
#if defined(SR_CSTONE) || defined(SR_CROOF)
  varying vec3 vWP;
  varying vec3 vWNc;
#endif
`;
const VS_WIND = /* glsl */`
#ifdef SR_WIND
{
  float hgt = max(transformed.y, 0.0);
  #ifdef USE_INSTANCING
    vec4 ipw = modelMatrix * vec4(instanceMatrix[3].xyz, 1.0);
  #else
    vec4 ipw = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  #endif
  float gust = 0.5 + 0.5 * sin(dot(ipw.xz, vec2(0.045, 0.028)) - uTime * 1.6);
  float ph = uTime * 2.3 + ipw.x * 0.37 + ipw.z * 0.29;
  float sw = (sin(ph) * 0.55 + sin(ph * 2.7 + 1.7) * 0.2 + gust * 1.1) * hgt * hgt * uWind * SR_WIND;
  transformed.x += sw * 0.9;
  transformed.z += sw * 0.45;
}
#endif
`;
const VS_WORLD = /* glsl */`
{
  vec4 wq = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    wq = instanceMatrix * wq;
  #endif
  vec4 wpos = modelMatrix * wq;
  vWY = wpos.y;
  #ifdef SR_TERRAIN
    vWN = normalize(transpose(inverse(mat3(modelMatrix))) * objectNormal);
    vObj = wpos.xyz - modelMatrix[3].xyz;
    vTUv = uv;
    vDirt = aDirt;
  #endif
  #ifdef SR_ROAD
    vTUv = uv;
    vVal = aVal;
  #endif
  #if defined(SR_CSTONE) || defined(SR_CROOF)
    vWP = wpos.xyz;
    vWNc = normalize(mat3(modelMatrix) * objectNormal);
  #endif
}
`;
const FS_DECL = /* glsl */`
varying float vWY;
uniform vec3 uMist;
uniform float uFogScale;
uniform vec3 uSunView;
uniform vec3 uFogSun;
uniform float uHeightFog;
uniform float uTime;
#ifdef SR_TERRAIN
  varying vec3 vWN;
  varying vec3 vObj;
  varying vec2 vTUv;
  varying float vDirt;
  uniform sampler2D tGround, tGroundN, tRock, tRockN, tNoise;
  uniform float uSnowY;
  uniform vec2 uTexScale;
#endif
#ifdef SR_ROAD
  varying vec2 vTUv;
  varying float vVal;
  uniform sampler2D tAsp, tAspN, tNoise;
  uniform float uWet, uNight;
#endif
#ifdef SR_HEAD
  uniform vec3 uHeadPosV, uHeadDirV, uHeadCol;
  uniform float uHeadI;
#endif
#if defined(SR_CSTONE) || defined(SR_CROOF)
  varying vec3 vWP;
  varying vec3 vWNc;
  uniform sampler2D tWall, tWallN;
#endif
`;
const FS_FUNCS = /* glsl */`
vec3 srPerturb(vec3 N, vec3 tn, vec2 st) {
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec2 st0 = dFdx(st), st1 = dFdy(st);
  vec3 q1perp = cross(q1, N), q0perp = cross(N, q0);
  vec3 T = q1perp * st0.x + q0perp * st1.x, B = q1perp * st0.y + q0perp * st1.y;
  float det = max(dot(T, T), dot(B, B));
  float sc = det == 0.0 ? 0.0 : inversesqrt(det);
  return normalize(T * (tn.x * sc) + B * (tn.y * sc) + N * tn.z);
}
float srLine(float d, float w) { float fw = fwidth(d) + 1e-4; return 1.0 - smoothstep(w - fw, w + fw, d); }
`;
const FS_TERRAIN = /* glsl */`
#ifdef SR_TERRAIN
  vec3 srN = normalize(vWN);
  float srSlope = 1.0 - srN.y;
  #ifdef SR_TRI
    vec3 srP = vObj * uTexScale.x;
    vec3 srBw = pow(abs(srN), vec3(4.0));
    srBw /= srBw.x + srBw.y + srBw.z;
    vec4 srRk = texture2D(tRock, srP.zy) * srBw.x + texture2D(tRock, srP.xz) * srBw.y + texture2D(tRock, srP.xy) * srBw.z;
    vec4 srGr = texture2D(tGround, srP.xz * uTexScale.y);
    float srMac = texture2D(tNoise, vObj.xz * 0.0012).r;
    vec2 srSt = srP.xz;
  #else
    vec2 srSt = vTUv * uTexScale.x;
    vec4 srRk = texture2D(tRock, srSt * 0.5);
    vec4 srGr = texture2D(tGround, srSt * uTexScale.y);
    float srMac = texture2D(tNoise, vTUv * 0.07).r;
  #endif
  float srRockW = smoothstep(0.24, 0.44, srSlope + (srMac - 0.5) * 0.3 + (srRk.a - srGr.a) * 0.22);
  srRockW = max(srRockW, vDirt);
  float srSnowW = smoothstep(uSnowY - 25.0, uSnowY + 20.0, vWY + (srMac - 0.5) * 80.0) * (1.0 - smoothstep(0.46, 0.72, srSlope + (srRk.a - 0.5) * 0.25));
  vec3 srGround = srGr.rgb * vColor.rgb * 2.2;
  vec3 srRock = srRk.rgb * mix(vec3(1.0), vColor.rgb * 2.2, 0.3) * mix(1.0, 0.8, vDirt);
  vec3 srCol = mix(srGround, srRock, srRockW);
  srCol = mix(srCol, vec3(0.92, 0.94, 0.98) * (0.84 + 0.16 * srGr.a), srSnowW);
  diffuseColor.rgb = srCol;
#elif defined(SR_ROAD)
  float srAcross = (vTUv.x - 0.5) * ROAD_W;
  float srAlong = vTUv.y * 20.0;
  vec2 srSt = vec2(srAcross, srAlong) / 2.0;
  vec4 srA = texture2D(tAsp, srSt);
  vec4 srAN = texture2D(tAspN, srSt);
  vec3 srCol = srA.rgb;
  float srTrk = 0.0;
  for (int L = -1; L <= 1; L++) {
    float c = float(L) * LANE_W;
    srTrk += exp(-pow((srAcross - c - 0.55) / 0.26, 2.0)) + exp(-pow((srAcross - c + 0.55) / 0.26, 2.0));
  }
  srCol *= 1.0 - srTrk * 0.14;
  float srDash = step(fract(srAlong / 12.0), 0.34);
  float srPaint = max(srLine(abs(abs(srAcross) - (ROAD_W * 0.5 - 0.42)), 0.1), srLine(abs(abs(srAcross) - LANE_W * 0.5), 0.07) * srDash);
  srPaint *= mix(0.5, 1.0, smoothstep(0.2, 0.7, texture2D(tNoise, srSt * 0.37).g + srA.a * 0.35));
  srCol = mix(srCol, vec3(0.82, 0.81, 0.76), srPaint);
  // в долине замка вместо асфальта грунтовка: утоптанная земля с камешками, колеи, по краям трава
  float srDirtW = vVal;
  if (srDirtW > 0.001) {
    vec2 dq = vec2(srAcross, srAlong);
    float dn1 = texture2D(tNoise, dq * 0.045).r, dn2 = texture2D(tNoise, dq * 0.31 + 0.37).g;
    vec3 dirt = mix(vec3(0.12, 0.095, 0.075), vec3(0.27, 0.21, 0.155), dn1) * (0.8 + 0.4 * dn2);
    // гравий: редкие камешки разного размера, вдали растворяются, чтобы не рябило
    vec2 gq = dq * 5.5;
    vec2 gc = floor(gq), gf = fract(gq) - 0.5;
    float gh = fract(sin(dot(gc, vec2(127.1, 311.7))) * 43758.5453);
    vec2 go = vec2(fract(gh * 17.3), fract(gh * 31.7)) - 0.5;
    float gd = length(gf - go * 0.6);
    float pebble = (1.0 - smoothstep(0.1 + gh * 0.2, 0.16 + gh * 0.22, gd)) * step(gh, 0.34);
    pebble *= 1.0 - smoothstep(0.12, 0.35, fwidth(gq.y));
    dirt = mix(dirt, mix(vec3(0.07, 0.06, 0.055), vec3(0.42, 0.39, 0.34), step(0.17, gh)), pebble * 0.65);
    dirt *= 0.85 + 0.3 * srA.a;
    dirt *= 1.0 - srTrk * 0.12;
    float verge = smoothstep(3.7, 5.8, abs(srAcross) + (dn1 - 0.5) * 2.4);
    dirt = mix(dirt, vec3(0.12, 0.19, 0.055) * (0.75 + 0.5 * dn2), verge);
    srCol = mix(srCol, dirt, srDirtW);
    srPaint *= 1.0 - srDirtW;
  }
  float srPud = smoothstep(0.62, 0.74, texture2D(tNoise, vec2(srAcross, srAlong) / 26.0 + 0.3).b) * uWet * 0.85;
  srCol *= mix(1.0, 0.55, uWet) * mix(1.0, 0.6, srPud);
  diffuseColor.rgb = srCol;
  float srRough = mix(srAN.b, 0.5, srPaint) - srTrk * 0.1;
  srRough = mix(srRough, 0.4, uWet);
  srRough = mix(srRough, mix(0.94, 0.55, uWet), srDirtW);
  srRough = mix(srRough, 0.08, srPud);
#elif defined(SR_CSTONE)
  // каменная кладка замка: текстура стены по трём проекциям, крупные блоки чуть разного тона
  vec3 csN = normalize(vWNc);
  vec3 csW = pow(abs(csN), vec3(5.0));
  csW /= csW.x + csW.y + csW.z;
  vec3 csP = vWP * 0.3;
  vec3 csT = texture2D(tWall, csP.zy).rgb * csW.x + texture2D(tWall, csP.xz).rgb * csW.y + texture2D(tWall, csP.xy).rgb * csW.z;
  float csL = dot(csT, vec3(0.3, 0.55, 0.15));
  vec2 csSt = csW.x > max(csW.y, csW.z) ? csP.zy : (csW.y > csW.z ? csP.xz : csP.xy);
  // потёки и пятна: камень темнее у земли, светлее на гранях
  float csDirt = smoothstep(0.0, 1.0, fract(sin(dot(floor(vWP.xz * 0.35), vec2(12.9898, 78.233))) * 43758.5453));
  // берём из текстуры только светлоту: цвет камня задают вершины (светлый известняк)
  diffuseColor.rgb *= (0.62 + 0.8 * csL) * (0.93 + 0.12 * csDirt);
#elif defined(SR_CROOF)
  // черепица: ряды по высоте со сдвигом через ряд, каждая плитка своего оттенка
  float crY = vWP.y * 2.3;
  float crRow = floor(crY);
  float crU = (vWP.x + vWP.z) * 1.35 + crRow * 0.5;
  vec2 crCell = vec2(fract(crU), fract(crY));
  float crH = fract(sin(dot(vec2(floor(crU), crRow), vec2(12.9898, 78.233))) * 43758.5453);
  float crGap = smoothstep(0.0, 0.07, crCell.x) * smoothstep(1.0, 0.93, crCell.x);
  float crLip = smoothstep(0.0, 0.22, crCell.y);
  // вдали плитки сливаются в ровный тон, иначе рябят
  float crFade = 1.0 - smoothstep(0.1, 0.3, max(fwidth(crY), fwidth(crU)));
  float crHeight = mix(0.8, crLip * crGap, crFade);
  diffuseColor.rgb *= mix(0.95, 0.8 + crH * 0.32, crFade) * mix(0.55, 1.0, crHeight);
#else
  #include <map_fragment>
#endif
`;
const FS_NORMAL = /* glsl */`
#ifdef SR_TERRAIN
  #ifndef SR_TRI
  {
    vec2 ng = texture2D(tGroundN, srSt * uTexScale.y).xy * 2.0 - 1.0;
    vec2 nr = texture2D(tRockN, srSt * 0.5).xy * 2.0 - 1.0;
    vec2 nxy = mix(ng * 0.9, nr * 1.25, srRockW) * (1.0 - srSnowW * 0.75);
    normal = srPerturb(normal, normalize(vec3(nxy, 1.0)), srSt);
  }
  #endif
#elif defined(SR_ROAD)
  {
    vec2 an = (srAN.xy * 2.0 - 1.0) * (1.0 - srPud * 0.9) * (1.0 - srPaint * 0.6) * (1.0 - uWet * 0.8);
    vec2 rip = (texture2D(tNoise, vec2(srAcross, srAlong) / 1.6 + vec2(0.0, uTime * 0.9)).rg - 0.5) * 0.5 * uWet;
    normal = srPerturb(normal, normalize(vec3(an * 0.9 + rip, 1.0)), srSt);
  }
#elif defined(SR_CSTONE)
  {
    vec2 cn = (texture2D(tWallN, csSt).xy * 2.0 - 1.0) * 1.3;
    normal = srPerturb(normal, normalize(vec3(cn, 1.0)), csSt);
  }
#elif defined(SR_CROOF)
  {
    // бамп по высоте черепицы: кромка каждой плитки отбрасывает тень на нижнюю
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
    vec2 dh = vec2(dFdx(crHeight), dFdy(crHeight)) * 0.9 * crFade * crFade;
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1);
    vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
    normal = normalize(abs(det) * normal - grad);
  }
#else
  #include <normal_fragment_maps>
#endif
`;
/* Пятно фары. Обычный прожектор у земли бьёт по дороге почти по касательной, и даль остаётся
   чёрной, поэтому свет фары считаем отдельно: конус вдоль хода мотоцикла, яркость падает
   с расстоянием и почти не зависит от угла падения. Всё в координатах камеры. */
const FS_HEAD = /* glsl */`
#ifdef SR_HEAD
if (uHeadI > 0.001) {
  vec3 srHp = -vViewPosition - uHeadPosV;
  float srAl = dot(srHp, uHeadDirV);
  // слабый отсвет вокруг мотоцикла, чтобы дорога под ним не тонула в черноте
  outgoingLight += diffuseColor.rgb * uHeadCol * uHeadI * 0.16 * exp(-dot(srHp, srHp) / 50.0);
  if (srAl > 0.5) {
    float srRr = length(srHp - uHeadDirV * srAl);
    float srCone = 1.0 - smoothstep(0.35, 1.0, srRr / (srAl * 0.3 + 0.9));
    float srFall = smoothstep(2.5, 10.0, srAl) * pow(max(1.0 - srAl / 135.0, 0.0), 1.5);
    float srFace = clamp(dot(normal, -normalize(srHp)), 0.0, 1.0);
    float srHI = uHeadI * srCone * srFall * (0.45 + 0.55 * sqrt(srFace));
    outgoingLight += diffuseColor.rgb * uHeadCol * srHI;
    #ifdef SR_ROAD
      outgoingLight += uHeadCol * srPaint * srHI * 0.5;
    #endif
  }
}
#endif
`;
const FS_FOG = /* glsl */`
#ifdef SR_MIST
  gl_FragColor.rgb = mix(gl_FragColor.rgb, uMist, smoothstep(16.0, -4.0, vWY) * 0.92);
#endif
#ifdef USE_FOG
  {
    vec3 srVd = normalize(-vViewPosition);
    float srSun = pow(max(dot(srVd, uSunView), 0.0), 6.0);
    vec3 srFog = mix(fogColor, uFogSun, srSun * 0.8);
    float srD = fogDensity * uFogScale * mix(uHeightFog, 1.0, smoothstep(0.0, 160.0, vWY));
    float srF = 1.0 - exp(-srD * srD * vFogDepth * vFogDepth);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, srFog, srF);
  }
#endif
`;

/**
 * S — общие униформы: time, wind, mist, sunView, fogSun, heightFog, wet, night, headPosV, headDirV, headCol, headI,
 *     tex (текстуры) и road ({ width, lane })
 * o — что включить: fogScale, mist, wind (сила), upNormals, trans, terrain ({ snowY, scale: [a, b], tri }), road,
 *     lamp (свет фары, по умолчанию включён; далёким горам не нужен), castle ('stone' — кладка, 'roof' — черепица)
 */
export function patch(mat, S, o = {}) {
  const fogScale = o.fogScale ?? 1, mist = o.mist ?? true, wind = o.wind || 0, terrain = o.terrain || null, road = !!o.road, lamp = o.lamp ?? true, castle = o.castle || '';
  const defs = [];
  if (terrain) defs.push('#define SR_TERRAIN');
  if (terrain && terrain.tri) defs.push('#define SR_TRI');
  if (road) defs.push('#define SR_ROAD', `#define ROAD_W ${(S.road.width).toFixed(3)}`, `#define LANE_W ${(S.road.lane).toFixed(3)}`);
  if (wind) defs.push(`#define SR_WIND ${wind.toFixed(4)}`);
  if (o.trans) defs.push('#define SR_TRANS');
  if (mist) defs.push('#define SR_MIST');
  if (o.upNormals) defs.push('#define SR_UPN');
  if (lamp) defs.push('#define SR_HEAD');
  if (castle === 'stone') defs.push('#define SR_CSTONE');
  if (castle === 'roof') defs.push('#define SR_CROOF');
  const head = `${defs.join('\n')}\n`;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      uMist: S.mist, uTime: S.time, uWind: S.wind, uSunView: S.sunView, uFogSun: S.fogSun, uHeightFog: S.heightFog, uFogScale: { value: fogScale },
    });
    if (terrain) {
      Object.assign(sh.uniforms, {
        tGround: { value: S.tex.ground }, tGroundN: { value: S.tex.groundN }, tRock: { value: S.tex.rock }, tRockN: { value: S.tex.rockN }, tNoise: { value: S.tex.noise },
        uSnowY: terrain.snowY, uTexScale: { value: { x: terrain.scale[0], y: terrain.scale[1], isVector2: true } },
      });
    }
    if (castle) Object.assign(sh.uniforms, { tWall: { value: S.tex.wall }, tWallN: { value: S.tex.wallN } });
    if (lamp) Object.assign(sh.uniforms, { uHeadPosV: S.headPosV, uHeadDirV: S.headDirV, uHeadCol: S.headCol, uHeadI: S.headI });
    if (road) Object.assign(sh.uniforms, { tAsp: { value: S.tex.asphalt }, tAspN: { value: S.tex.asphaltN }, tNoise: { value: S.tex.noise }, uWet: S.wet, uNight: S.night });
    let vs = sh.vertexShader, fs = sh.fragmentShader;
    vs = head + vs.replace('#include <common>', `#include <common>\n${VS_DECL}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VS_WIND}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VS_WORLD}`);
    fs = head + fs.replace('#include <common>', `#include <common>\n${FS_DECL}`)
      .replace('void main() {', `${FS_FUNCS}\nvoid main() {`)
      .replace('#include <map_fragment>', FS_TERRAIN)
      .replace('#include <color_fragment>', '#ifndef SR_TERRAIN\n#include <color_fragment>\n#endif')
      .replace('#include <normal_fragment_maps>', FS_NORMAL)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n#ifdef SR_UPN\nnormal = normalize(vNormal);\n#endif')
      .replace('#include <fog_fragment>', FS_FOG);
    if (road) {
      fs = fs.replace('#include <roughnessmap_fragment>', 'float roughnessFactor = srRough;')
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(0.9, 0.9, 0.85) * srPaint * uNight * 0.08;');
    }
    if (o.trans) {
      fs = fs.replace('#include <opaque_fragment>', `{
        vec3 vd = normalize(-vViewPosition);
        float bl = pow(max(dot(vd, uSunView), 0.0), 4.0);
        outgoingLight += uFogSun * bl * diffuseColor.rgb * 1.8;
      }
      #include <opaque_fragment>`);
    }
    if (lamp) fs = fs.replace('#include <opaque_fragment>', `${FS_HEAD}\n#include <opaque_fragment>`);
    sh.vertexShader = vs;
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => `sr|${defs.join('|')}|${fogScale}`;
  return mat;
}
