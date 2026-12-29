import * as THREE from 'three';
import { MapControls } from './../vendor/addons/controls/MapControls.js';
import { criarMapa } from './detalhe.js';
import { GLTFLoader } from './../vendor/addons/loaders/GLTFLoader.js';
import { lerZip } from './zipleitor.js';
import { lerPacote } from './pacote.js';
import { criarNormalAgua } from './agua.js';
import { criarCena3D } from './cena3d.js';
import { criarFauna } from './fauna.js';
import { criarPos } from './pos.js';

(function () {

  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return n.toLocaleString('pt-BR'); };
  var fix = function (n, d) { return n.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }); };

  var statusEl = $('status');
  var statusTimer = null;
  function setStatus(msg, kind, keep) {
    clearTimeout(statusTimer);
    if (!msg) { statusEl.hidden = true; return; }
    statusEl.hidden = false;
    statusEl.textContent = msg;
    statusEl.className = 'overlay' + (kind ? ' ' + kind : '');
    if (!keep && kind !== 'err') statusTimer = setTimeout(function () { statusEl.hidden = true; }, 4500);
  }


  /* ---------- Cena, câmera, controles ---------- */
  var stage = $('stage');
  var canvas = $('gl');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, stencil: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x000000, 0);
  var maxAniso = renderer.capabilities.getMaxAnisotropy();

  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(50, 1, 1, 10000);
  camera.position.set(400, 300, 400);
  /* mesmos controles do mapa 3D principal: esquerdo move, direito gira e inclina, roda dá zoom */
  var controls = new MapControls(camera, canvas);

  var world = new THREE.Group();
  scene.add(world);

  var dirty = true;
  controls.addEventListener('change', function () { dirty = true; });

  /* ---------- Estado ---------- */
  var state = {
    regioes: [],
    blocks: [], meta: null, geoRings: null, hgrid: null,
    bounds: new THREE.Box3(), span: 500, exag: 1, urls: [],
    measure: false, mPts: [], hasDetail: false, hasWater: false, isDemo: false
  };

  /* ---------- Texturas auxiliares e uniformes compartilhados ---------- */
  function solidTex(r, g, b) {
    var t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1, THREE.RGBAFormat);
    t.needsUpdate = true;
    return t;
  }
  var whiteTex = solidTex(255, 255, 255);
  var blackTex = solidTex(0, 0, 0);
  var grayTex = solidTex(128, 128, 128);

  var shared = {
    uN1: { value: grayTex }, uN2: { value: grayTex }, uN3: { value: grayTex }, uN4: { value: grayTex }, uHasNormals: { value: 0 }, uNStr: { value: 1 },
    uM1: { value: grayTex }, uM2: { value: grayTex }, uM3: { value: grayTex }, uM4: { value: grayTex },
    uSnowG: { value: 0 }, uGrain: { value: criarMapa() }, uDetail: { value: 1 },
    uShade: { value: 0.35 }, uFlat: { value: Math.sin(40 * Math.PI / 180) },
    uLight: { value: new THREE.Vector3(0, 1, 0) },
    uMode: { value: 0 }, uExag: { value: 1 }, uMinY: { value: 0 }, uMaxY: { value: 100 },
    
    uWave: { value: new THREE.Vector3(0.3, 0, 0) }, uWN: { value: grayTex }, uTime: { value: 0 }, uWaterOn: { value: 1 }, uWQ: { value: 0 }, uUnder: { value: 0 }, uLite: { value: 0 }, uRipple: { value: 1 }, uSky: { value: 1 },
    uSunW: { value: new THREE.Vector3(0, 1, 0) },
    uTint: { value: new THREE.Vector3(1, 1, 1) }, uFogCol: { value: new THREE.Vector3(0.7, 0.8, 0.9) }, uFogDen: { value: 0 }, uShK: { value: 0.5 },
    uEdgeTex: { value: null }, uEdgeBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uEdgeOn: { value: 0 }
  };

  shared.uGrain.value.anisotropy = maxAniso;

  var WAVEGL = [
    'float waveH(vec2 p, float t) {',
    '  return 0.50 * sin(dot(p, vec2(0.62, 0.78)) * 0.20 - t * 1.25) + 0.30 * sin(dot(p, vec2(-0.80, 0.60)) * 0.33 - t * 1.60 + 1.7) + 0.20 * sin(dot(p, vec2(0.95, -0.31)) * 0.55 - t * 2.05 + 4.1);',
    '}',
    'vec2 waveG(vec2 p, float t) {',
    '  return 0.50 * 0.20 * cos(dot(p, vec2(0.62, 0.78)) * 0.20 - t * 1.25) * vec2(0.62, 0.78) + 0.30 * 0.33 * cos(dot(p, vec2(-0.80, 0.60)) * 0.33 - t * 1.60 + 1.7) * vec2(-0.80, 0.60) + 0.20 * 0.55 * cos(dot(p, vec2(0.95, -0.31)) * 0.55 - t * 2.05 + 4.1) * vec2(0.95, -0.31);',
    '}'
  ].join('\n');
  var VS = [
    'uniform sampler2D uWMask; uniform float uHasWater, uWaterOn, uTime, uExag, uWQ; uniform vec3 uWave;',
    WAVEGL,
    'varying vec2 vUv;',
    'varying vec3 vWorld;',
    'varying vec3 vN;',
    'void main() {',
    '  vUv = uv;',
    '  vec3 pos = position;',
    '  if (uHasWater > 0.5 && uWaterOn > 0.5 && uWQ > 0.5) { float wmv = smoothstep(0.35, 0.65, texture2D(uWMask, uv).r); if (wmv > 0.0) { vec4 w0 = modelMatrix * vec4(position, 1.0); pos.y += uWave.x * waveH(w0.xz, uTime) * wmv / max(uExag, 0.01); } }',
    '  vec4 w = modelMatrix * vec4(pos, 1.0);',
    '  vWorld = w.xyz;',
    '  vN = normalMatrix * normal;',
    '  gl_Position = projectionMatrix * viewMatrix * w;',
    '}'
  ].join('\n');

  var FS = [
    'precision highp float;',
    'uniform sampler2D uBase;',
    'uniform sampler2D uMask;',
    'uniform sampler2D uM1;',
    'uniform sampler2D uM2;',
    'uniform sampler2D uM3;',
    'uniform sampler2D uM4;',
    'uniform sampler2D uN1;', 'uniform sampler2D uN2;', 'uniform sampler2D uN3;', 'uniform sampler2D uN4;',
    'uniform float uHasNormals;', 'uniform float uNStr;',
    'uniform sampler2D uFlow;', 'uniform float uHasFlow;',
    'uniform float uHasMask;',
    'uniform sampler2D uGrain;',
    'uniform float uShade;',
    'uniform float uFlat;',
    'uniform float uExag;', 'uniform vec3 uWave;',
    'uniform float uMinY;',
    'uniform float uMaxY;',
    'uniform int uMode;',
    'uniform sampler2D uWMask;',
    'uniform sampler2D uWN;',
    'uniform float uHasWater;',
    'uniform sampler2D uSurf; uniform float uHasSurf;',
    'uniform sampler2D uUso; uniform float uHasUso;',
    'uniform float uWaterOn, uWQ, uLite, uUnder, uSnowG;',
    'uniform float uTime;',
    'uniform float uRipple;',
    'uniform float uSky;',
    'uniform vec3 uSunW;',
    'uniform vec3 uLight;',
    'uniform vec3 uTint, uFogCol;',
    'uniform float uFogDen, uShK, uHasShadow;',
    'uniform vec4 uBox, uEdgeBox;',
    'uniform sampler2D uEdgeTex;',
    'uniform float uEdgeOn;',
    'uniform sampler2D uShadow;',
    'varying vec2 vUv;',
    'varying vec3 vWorld;',
    'varying vec3 vN;',
    'vec3 ramp(float t) {',
    '  t = clamp(t, 0.0, 1.0);',
    '  vec3 c0 = vec3(0.16, 0.33, 0.42);',
    '  vec3 c1 = vec3(0.30, 0.52, 0.33);',
    '  vec3 c2 = vec3(0.74, 0.70, 0.43);',
    '  vec3 c3 = vec3(0.55, 0.40, 0.28);',
    '  vec3 c4 = vec3(0.93, 0.93, 0.92);',
    '  if (t < 0.25) return mix(c0, c1, t / 0.25);',
    '  if (t < 0.5) return mix(c1, c2, (t - 0.25) / 0.25);',
    '  if (t < 0.75) return mix(c2, c3, (t - 0.5) / 0.25);',
    '  return mix(c3, c4, (t - 0.75) / 0.25);',
    '}',
    'float poolK(vec2 p) {',
    '  float f = 0.5 + 0.25 * sin(p.x * 0.013 + p.y * 0.009) + 0.25 * sin(p.y * 0.017 - p.x * 0.006 + 1.3);',
    '  return 0.35 + 0.65 * f;',
    '}',
    WAVEGL,
    'vec3 waterColor(vec3 baseCol, float depth, float edge) {',
    '  vec3 V = normalize(cameraPosition - vWorld);',
    '  if (uWQ < 0.5) { float fr = 0.04 + 0.5 * pow(1.0 - clamp(V.y, 0.0, 1.0), 4.0); return mix(baseCol * mix(1.05, 0.85, depth), vec3(0.66, 0.77, 0.88) * uSky, clamp(fr, 0.0, 0.7)); }',
    '  vec2 p = vWorld.xz;',
    '  vec4 fk = (uHasFlow > 0.5) ? texture2D(uFlow, vUv) : vec4(0.5, 0.5, 0.0, 1.0);',
    '  vec2 fdir = fk.xy * 2.0 - 1.0; float fsp = fk.z * 1.5;',
    '  float still = 1.0 - step(0.02, fsp);',
    '  float tc = uTime / 6.0; float ph0 = fract(tc), ph1 = fract(tc + 0.5);',
    '  float wt = abs(2.0 * ph0 - 1.0);',
    '  vec2 d0 = fdir * fsp * ph0 * 6.0, d1 = fdir * fsp * ph1 * 6.0;',
    '  vec2 amb1 = vec2(uTime * 0.020, uTime * 0.013) * still, amb2 = vec2(-uTime * 0.011, uTime * 0.017) * still;',
    '  vec3 n1a = texture2D(uWN, (p - d0) / 11.0 + amb1).xyz * 2.0 - 1.0;',
    '  vec3 n1b = texture2D(uWN, (p - d1) / 11.0 + amb1 + 0.37).xyz * 2.0 - 1.0;',
    '  vec3 n1 = mix(n1a, n1b, wt);',
    '  vec3 n2a = texture2D(uWN, (p - d0 * 1.3) / 27.0 + amb2).xyz * 2.0 - 1.0;',
    '  vec3 n2b = texture2D(uWN, (p - d1 * 1.3) / 27.0 + amb2 + 0.61).xyz * 2.0 - 1.0;',
    '  vec3 n2 = mix(n2a, n2b, wt);',
    '  vec2 s = (n1.xy + n2.xy * 0.8) * uRipple * 0.6 + waveG(p, uTime) * uWave.x * 1.4;',
    '  vec3 N = normalize(vec3(s.x, 1.0, s.y));',
    '  float ndv = clamp(dot(N, V), 0.0, 1.0);',
    '  float fres = 0.07 + 0.93 * pow(1.0 - ndv, 5.0);',
    '  vec3 R = reflect(-V, N);',
    '  float up = clamp(R.y, 0.0, 1.0);',
    '  vec3 sky = mix(vec3(0.70, 0.80, 0.90), vec3(0.28, 0.50, 0.82), pow(up, 0.6)) * uSky;',
    '  float spec = pow(max(dot(R, normalize(uSunW)), 0.0), 140.0) * 0.7;',
    '  vec3 deepC = baseCol * mix(1.05, 0.85, depth);',
    '  vec3 col = mix(deepC * (0.94 + 0.12 * n1.x * uRipple), sky, clamp(fres * 0.85, 0.0, 0.9)) + vec3(1.0, 0.95, 0.85) * spec;',
    '  col += vec3(0.9) * edge * 0.10 * (0.5 + 0.5 * n1.x) * uRipple;',
    '  float cr = smoothstep(0.55, 0.95, waveH(p, uTime) + 0.25 * n1.x); col = mix(col, vec3(0.92, 0.96, 0.98), cr * uWave.y * 0.75);',
    '  return col;',
    '}',
    'vec3 grainK(vec3 c) {',
    '  if (uLite > 0.5) return vec3(1.0);',
    '  float dist = length(cameraPosition - vWorld);',
    '  float perto = 1.0 - smoothstep(6.0, 70.0, dist);',
    '  if (perto <= 0.0) return vec3(1.0);',
    '  float maximo = max(c.r, max(c.g, c.b)), minimo = min(c.r, min(c.g, c.b));',
    '  float grama = smoothstep(0.0, 0.18, (c.g - max(c.r * 0.92, c.b)) / (maximo + 0.001));',
    '  float piso = (1.0 - grama) * (1.0 - smoothstep(0.15, 0.45, (maximo - minimo) / (maximo + 0.001)));',
    '  float terra = max(0.0, 1.0 - grama - piso);',
    '  float agua = smoothstep(0.05, 0.25, (c.b - max(c.r, c.g * 0.95)) / (maximo + 0.001));',
    '  vec2 ch = mod(vWorld.xz, 64.0);',
    '  vec3 fino = texture2D(uGrain, ch / 2.0).rgb - 0.5;',
    '  vec3 largo = texture2D(uGrain, ch.yx / 16.0).rgb - 0.5;',
    '  float grao = dot(fino + largo * 0.6, vec3(grama, terra, piso));',
    '  return vec3(max(0.0, 1.0 + grao * 1.5 * perto * (1.0 - agua)));',
    '}',
    'void main() {',
    '  vec3 base = texture2D(uBase, vUv).rgb;',
    '  vec4 sf = (uHasSurf > 0.5) ? texture2D(uSurf, vUv) : vec4(0.0);',
    '  float sAr = smoothstep(0.25, 0.75, sf.r), sNe = smoothstep(0.25, 0.75, sf.g), sTe = smoothstep(0.25, 0.75, sf.b);',
    '  if (sTe > 0.0) { float rt = texture2D(uGrain, vWorld.xz / 9.0).r; float lu = dot(base, vec3(0.33)); base = mix(base, vec3(0.45, 0.34, 0.23) * (0.8 + 0.4 * rt) * (0.7 + 0.6 * lu), sTe * 0.8); }',
    '  if (sAr > 0.0 || sNe > 0.0) { float rz = 0.5 + 0.5 * sin(vWorld.x * 3.1 + sin(vWorld.z * 2.3) * 2.0) * sin(vWorld.z * 2.7); base = mix(base, vec3(0.80, 0.70, 0.49) * (0.92 + 0.14 * rz), sAr); base = mix(base, vec3(0.93, 0.95, 0.98) * (0.96 + 0.04 * rz), sNe); }',
    '  if (uHasUso > 0.5) { vec3 us = texture2D(uUso, vUv).rgb; float fo = smoothstep(0.35, 0.65, us.r), cr = smoothstep(0.35, 0.65, us.g), gr = smoothstep(0.35, 0.65, us.b); float rz = texture2D(uGrain, vWorld.xz / 17.0).r;',
    '    base = mix(base, base * vec3(0.74, 0.86, 0.70) * (0.9 + 0.2 * rz), fo * 0.5);',
    '    float ang = 0.6 + 2.0 * fract(sin(dot(floor(vWorld.xz / 120.0), vec2(12.9898, 78.233))) * 43758.5453); float rows = 0.5 + 0.5 * sin(dot(vWorld.xz, vec2(cos(ang), sin(ang))) * 2.1);',
    '    base = mix(base, base * vec3(0.96, 1.04, 0.90) * (0.84 + 0.28 * rows), cr * 0.6);',
    '    base = mix(base, base * vec3(0.95, 1.06, 0.92) * (0.94 + 0.12 * rz), gr * 0.4); }',
    '  vec4 wk = vec4(0.0);',
    '  float wm = 0.0;',
    '  if (uHasWater > 0.5) { wk = texture2D(uWMask, vUv); wm = smoothstep(0.35, 0.65, wk.r); }',
    '  if (uUnder > 0.5 && wm > 0.5 && uMode < 2) discard;',
    '  if (uSnowG > 0.01 && wm < 0.5 && uMode < 2) { vec3 wn = normalize(cross(dFdx(vWorld), dFdy(vWorld))); wn *= sign(wn.y + 1e-5); float pat = texture2D(uGrain, vWorld.xz / 37.0).r; float cov = uSnowG * 1.15 - pat * 0.5 - (1.0 - smoothstep(0.35, 0.85, wn.y)) * 0.9; base = mix(base, vec3(0.94, 0.96, 0.99), smoothstep(0.0, 0.25, cov)); }',
    '  vec3 n = normalize(vN);',
    '  float lam = max(dot(n, normalize(uLight)), 0.0);',
    '  float shade = mix(1.0, clamp(lam / uFlat, 0.0, 1.6), uShade);',
    '  vec3 col;',
    '  if (uMode == 0) {',
    '    col = base * grainK(base) * shade;',
    '    if (wm > 0.0 && uWaterOn > 0.5) col = mix(col, waterColor(base, wk.g * poolK(vWorld.xz), 1.0 - smoothstep(0.5, 0.85, wk.r)), wm);',
    '    if (wk.r > 0.05 && uWaterOn > 0.5 && uWQ > 0.5) {',
    '      float dM = 30.0 * pow(clamp(wk.g, 0.0, 1.0), 1.6667);',
    '      float rr = texture2D(uGrain, vWorld.xz / 23.0).r, r2 = texture2D(uGrain, vWorld.zx / 9.0 + uTime * 0.01).g;',
    '      float fase = fract(dM / 5.5 + uTime * 0.16 + rr * 0.35);',
    '      float crista = exp(-pow((fase - 0.5) * 7.0, 2.0)) * (1.0 - smoothstep(3.0, 11.0, dM)) * (0.55 + 0.9 * r2) * smoothstep(0.8, 2.5, dM);',
    '      float espuma = smoothstep(1.7, 0.0, dM + sin(uTime * 0.8 + rr * 6.28) * 0.9) * (0.65 + 0.5 * r2);',
    '      float f = clamp(crista * 0.8 + espuma, 0.0, 1.0) * smoothstep(0.1, 0.5, wk.r);',
    '      col = mix(col, vec3(0.94, 0.97, 0.98), f * 0.85);',
    '    }',
    '    if (wk.r > 0.02 && wk.r < 0.5 && uWaterOn > 0.5) col *= 1.0 - 0.16 * (1.0 - wm);',
    '  } else if (uMode == 1) {',
    '    col = base * shade;',
    '  } else if (uMode == 5) {',
    '    col = mix(vec3(0.20, 0.22, 0.21) * (0.6 + 0.4 * shade), mix(vec3(0.35, 0.72, 0.85), vec3(0.08, 0.25, 0.55), wk.g * poolK(vWorld.xz)), wm);',
    '  } else {',
    '    float yy = vWorld.y / uExag;',
    '    col = ramp((yy - uMinY) / max(uMaxY - uMinY, 0.001)) * shade;',
    '  }',
    '  if (uMode < 2) {',
    '    float sh = 1.0;',
    '    if (uHasShadow > 0.5) sh = texture2D(uShadow, (vWorld.xz - uBox.xy) / uBox.zw).r;',
    '    col *= uTint * mix(1.0 - uShK, 1.0, sh);',
    '    if (uEdgeOn > 0.5) { float de = texture2D(uEdgeTex, (vWorld.xz - uEdgeBox.xy) / uEdgeBox.zw).r; col = mix(col, uFogCol, 0.7 * (1.0 - smoothstep(0.0, 1.0, de))); }',
    '    float fd = length(cameraPosition - vWorld);',
    '    col = mix(col, uFogCol, 1.0 - exp(-pow(uFogDen * fd, 2.0)));',
    '  }',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  function makeMaterial(baseTex, maskTex, waterTex) {
    var u = {
      uBase: { value: baseTex || whiteTex },
      uMask: { value: maskTex || blackTex },
      uHasMask: { value: maskTex ? 1 : 0 },
      uSurf: { value: blackTex }, uHasSurf: { value: 0 }, uUso: { value: blackTex }, uHasUso: { value: 0 },
      uWMask: { value: waterTex || blackTex },
      uHasWater: { value: waterTex ? 1 : 0 },
      uFlow: { value: grayTex }, uHasFlow: { value: 0 },
      uShadow: { value: blackTex }, uHasShadow: { value: 0 }, uBox: { value: new THREE.Vector4(0, 0, 1, 1) }
    };
    Object.keys(shared).forEach(function (k) { u[k] = shared[k]; });
    return new THREE.ShaderMaterial({
      uniforms: u, vertexShader: VS, fragmentShader: FS,
      side: THREE.DoubleSide
    });
  }

  /* ---------- Utilidades de imagem e textura ---------- */
  function loadImage(blob) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(blob);
      state.urls.push(url);
      var img = new Image();
      img.onload = function () { res(img); };
      img.onerror = function () { rej(new Error('Imagem inválida: ' + (blob.name || ''))); };
      img.src = url;
    });
  }
  function texFrom(src, repeat) {
    var t = new THREE.Texture(src);
    t.flipY = false;
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.anisotropy = maxAniso;
    t.needsUpdate = true;
    return t;
  }

  /* ---------- Blocos ---------- */
  function prepGeometry(g) {
    if (!g.attributes.normal) g.computeVertexNormals();
    var n = g.attributes.normal, step = Math.max(1, Math.floor(n.count / 2000)), s = 0;
    for (var i = 0; i < n.count; i += step) s += n.getY(i);
    if (s < 0) {
      for (var j = 0; j < n.count; j++) n.setXYZ(j, -n.getX(j), -n.getY(j), -n.getZ(j));
      n.needsUpdate = true;
    }
    despikeGeometry(g);
    g.computeBoundingBox();
    g.computeBoundingSphere();
  }
  /* pontos isolados que afundam/sobem muito em relação aos vizinhos voltam à altura do entorno */
  function despikeGeometry(g) {
    var p = g.attributes.position, idx = g.index, nv = p.count;
    if (!idx || nv < 16) return;
    var adj = new Array(nv);
    for (var t = 0; t < idx.count; t += 3) {
      var a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
      [[a, b], [b, c], [c, a]].forEach(function (e) {
        (adj[e[0]] || (adj[e[0]] = [])).push(e[1]); (adj[e[1]] || (adj[e[1]] = [])).push(e[0]);
      });
    }
    for (var pass = 0; pass < 3; pass++) {
      var novo = new Float32Array(nv), mudou = 0;
      for (var i = 0; i < nv; i++) {
        novo[i] = p.getY(i);
        var nb = adj[i]; if (!nb || nb.length < 3) continue;
        var ys = nb.map(function (q) { return p.getY(q); }).sort(function (u, v) { return u - v; });
        var med = ys[ys.length >> 1];
        if (Math.abs(novo[i] - med) > Math.max(1.5, 1.2 * (ys[ys.length - 1] - ys[0]))) { novo[i] = med; mudou++; }
      }
      for (var k = 0; k < nv; k++) p.setY(k, novo[k]);
      if (!mudou) break;
    }
    p.needsUpdate = true;
  }

  function addBlock(o) {
    prepGeometry(o.geometry);
    var mesh = new THREE.Mesh(o.geometry, makeMaterial(o.baseTex, o.maskTex, o.waterTex));
    world.add(mesh);
    var tris = o.geometry.index ? o.geometry.index.count / 3 : o.geometry.attributes.position.count / 3;
    state.blocks.push({
      name: o.name, mesh: mesh, tris: Math.round(tris),
      baseTex: o.baseTex || null, maskTex: o.maskTex || null, maskSrc: o.maskSrc || null, maskData: null,
      waterTex: o.waterTex || null, waterSrc: o.waterSrc || null, waterData: null
    });
  }

  function clearScene() {
    if (typeof walkStop === 'function') walkStop();
    walk.grids = null;
    if (typeof CENA !== 'undefined' && CENA) { CENA.limpar(); FAUNA.reset(); }
    if (typeof oceanoLimpar === 'function') oceanoLimpar();
    lodLimpar(); MAPA.for_ = null; NAV.for_ = null; MAPA.rota = null;
    state.blocks.forEach(function (b) { if (b.flowTex) b.flowTex.dispose(); });
    state.blocks.forEach(function (b) {
      world.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh.material.dispose();
      if (b.baseTex) b.baseTex.dispose();
      if (b.maskTex) b.maskTex.dispose();
      if (b.waterTex) b.waterTex.dispose();
    });
    state.blocks = [];
    state.hasWater = false;
    if (shared.uWN.value !== grayTex) shared.uWN.value.dispose();
    shared.uWN.value = grayTex;
    removeOutline();
    state.mPts = [];
    placeMeasure();
    state.urls.forEach(function (u) { URL.revokeObjectURL(u); });
    state.urls = [];
    state.meta = null; state.geoRings = null; state.hgrid = null;
    $('metaPre').textContent = 'Nenhum metadados.json carregado.';
  }

  /* ---------- Entrada de arquivos ---------- */
  function isJunk(path) {
    var base = path.split('/').pop();
    return base.charAt(0) === '.' || path.indexOf('__MACOSX') !== -1;
  }
  async function collect(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      if (/\.zip$/i.test(f.name)) {
        var entradas = await lerZip(f);
        for (var k = 0; k < entradas.length; k++) {
          if (isJunk(entradas[k].path)) continue;
          out.push({ name: entradas[k].name, blob: entradas[k].blob });
        }
      } else if (!isJunk(f.name)) {
        out.push({ name: f.name, blob: f });
      }
    }
    return out;
  }
  async function filesFromDrop(dt) {
    var items = dt.items ? Array.prototype.slice.call(dt.items) : [];
    if (items.length && items[0].webkitGetAsEntry) {
      var entries = items.map(function (i) { return i.webkitGetAsEntry(); }).filter(Boolean);
      var files = [];
      var walk = async function (e) {
        if (e.isFile) {
          files.push(await new Promise(function (res, rej) { e.file(res, rej); }));
        } else if (e.isDirectory) {
          var r = e.createReader(), batch;
          do {
            batch = await new Promise(function (res, rej) { r.readEntries(res, rej); });
            for (var i = 0; i < batch.length; i++) await walk(batch[i]);
          } while (batch.length);
        }
      };
      for (var i = 0; i < entries.length; i++) await walk(entries[i]);
      return files;
    }
    return Array.prototype.slice.call(dt.files);
  }

  function classify(list) {
    var pack = { glbs: [], masks: {}, water: {}, cena: {}, uso: {}, waterNormal: null, mats: {}, meta: null, geo: null };
    list.forEach(function (f) {
      var n = f.name.toLowerCase(), m;
      if (/\.glb$/.test(n)) {
        pack.glbs.push({ file: f, label: f.name.replace(/\.glb$/i, ''), id: n.replace(/\.glb$/, '').replace(/^bloco_?/, '') });
      } else if ((m = /^mascara_bloco_?(.+)\.(png|webp|jpe?g)$/.exec(n))) {
        pack.masks[m[1]] = f;
      } else if ((m = /^agua_bloco_?(.+)\.(png|webp|jpe?g)$/.exec(n))) {
        pack.water[m[1]] = f;
      } else if ((m = /^cena_bloco_?(.+)\.json$/.exec(n))) {
        pack.cena[m[1]] = f;
      } else if ((m = /^solo_bloco_?(.+)\.(png|webp)$/.exec(n))) {
        pack.solo = pack.solo || {}; pack.solo[m[1]] = f;
      } else if ((m = /^uso_bloco_?(.+)\.(png|webp)$/.exec(n))) {
        pack.uso[m[1]] = f;
      } else if (/^agua_normal\.(png|webp|jpe?g)$/.test(n)) {
        pack.waterNormal = f;
      } else if ((m = /^material_([1-4])_normal\.(png|webp|jpe?g)$/.exec(n))) {
        pack.nrms = pack.nrms || {}; pack.nrms[m[1]] = f;
      } else if ((m = /^material_([1-4])\.(jpe?g|png|webp)$/.exec(n))) {
        pack.mats[m[1]] = f;
      } else if (n === 'metadados.json') {
        pack.meta = f;
      } else if (/\.geojson$/.test(n)) {
        pack.geo = f;
      }
    });
    pack.glbs.sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
    return pack;
  }

  var gltfLoader = new GLTFLoader();
  function parseGLB(buf) {
    return new Promise(function (res, rej) { gltfLoader.parse(buf, '', res, rej); });
  }

  var busy = false;
  async function loadFromList(rawList, label, anexar) {
    if (busy) return;
    busy = true;
    var notes = [];
    try {
      setStatus('Lendo arquivos…', '', true);
      var list = await collect(rawList);
      var pack = classify(list);
      if (!pack.glbs.length) {
        setStatus('Nenhum arquivo bloco_*.glb encontrado nessa seleção.', 'err');
        busy = false; return;
      }
      anexar = !!anexar && state.blocks.length > 0;
      var off = { x: 0, y: 0, z: 0 }, metaNova = null, regNome = label || ('região ' + ((state.regioes ? state.regioes.length : 0) + 1));
      if (pack.meta) { try { metaNova = JSON.parse(await pack.meta.blob.text()); } catch (e0) { metaNova = null; } }
      if (anexar) {
        if (typeof walkStop === 'function') walkStop();
        walk.grids = null; EDGE.for_ = null; VEG.for_ = null; RING.for_ = null; TOD.sombraAz = -99;
        var o0 = state.meta && state.meta.origem, o1 = metaNova && metaNova.origem;
        if (o0 && o1 && isFinite(+o0.latitude) && isFinite(+o1.latitude)) {
          var la0 = +o0.latitude, lo0 = +o0.longitude, kx0 = 111320 * Math.cos(la0 * Math.PI / 180);
          off.x = (+o1.longitude - lo0) * kx0; off.z = -(+o1.latitude - la0) * 110540;
          off.y = (+o1.altitude_do_zero_m || 0) - (+o0.altitude_do_zero_m || 0);
        } else {
          /* sem coordenadas: encosta o pacote novo à direita do conjunto atual */
          off.x = state.bounds.max.x + 40 - 0; notes.push('Pacote sem coordenadas no metadados.json: foi colocado ao lado (leste) da área atual.');
        }
      } else { clearScene(); state.regioes = []; }
      var nIni = state.blocks.length;
      if (!anexar) state.packsRaw = []; (state.packsRaw = state.packsRaw || []).push({ label: regNome, lista: Array.prototype.slice.call(rawList) });

      var singleMask = Object.keys(pack.masks).length === 1 && pack.glbs.length === 1 ? Object.keys(pack.masks)[0] : null;

      for (var gi = 0; gi < pack.glbs.length; gi++) {
        var g = pack.glbs[gi];
        setStatus('Carregando bloco ' + (gi + 1) + ' de ' + pack.glbs.length + '…', '', true);
        var buf = await g.file.blob.arrayBuffer();
        var gltf;
        try { gltf = await parseGLB(buf); }
        catch (err) {
          var msg = String(err && err.message || err);
          if (/DRACO/i.test(msg)) throw new Error(g.label + ' usa compressão Draco, que este visualizador não lê.');
          throw new Error(g.label + ': ' + msg);
        }
        gltf.scene.updateMatrixWorld(true);
        var maskFile = pack.masks[g.id] || (singleMask ? pack.masks[singleMask] : null);
        var maskTex = null, maskSrc = null;
        if (maskFile) {
          try {
            maskSrc = await loadImage(maskFile.blob);
            maskTex = texFrom(maskSrc, false);
          } catch (e2) { notes.push('Máscara de ' + g.label + ' não pôde ser lida.'); }
        } else {
        }
        var waterFile = pack.water[g.id], waterTex = null, waterSrc = null;
        if (waterFile) {
          try { waterSrc = await loadImage(waterFile.blob); waterTex = texFrom(waterSrc, false); }
          catch (e6) { notes.push('Máscara de água de ' + g.label + ' não pôde ser lida.'); }
        }
        var meshes = [];
        gltf.scene.traverse(function (o) { if (o.isMesh) meshes.push(o); });
        for (var mi = 0; mi < meshes.length; mi++) {
          var mesh = meshes[mi];
          var geo = mesh.geometry.clone();
          geo.applyMatrix4(mesh.matrixWorld);
          var mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
          var baseTex = null;
          if (mat && mat.map) {
            baseTex = mat.map;
            baseTex.colorSpace = THREE.NoColorSpace; /* o shader usa os valores da imagem como estão */
            baseTex.anisotropy = maxAniso;
            baseTex.needsUpdate = true;
          } else if (mat && mat.color) {
            var c = mat.color.clone();
            if (c.convertLinearToSRGB) c.convertLinearToSRGB();
            baseTex = solidTex(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255));
          }
          if (!geo.attributes.uv) notes.push(g.label + ' não tem coordenadas UV; textura não será aplicada.');
          if (anexar && (off.x || off.y || off.z)) geo.translate(off.x, off.y, off.z);
          addBlock({
            name: (anexar ? regNome + ' · ' : '') + (meshes.length > 1 ? g.label + ' (' + (mi + 1) + ')' : g.label),
            geometry: geo, baseTex: baseTex,
            maskTex: maskTex, maskSrc: maskSrc, waterTex: waterTex, waterSrc: waterSrc
          });
          var nb = state.blocks[state.blocks.length - 1], cf = pack.cena[g.id], uf = pack.uso[g.id];
          if (nb && (cf || uf) && mi === 0) {
            var cjs = null, usrc = null;
            try {
              if (cf) cjs = JSON.parse(await cf.blob.text());
              if (uf) { usrc = await loadImage(uf.blob); nb.usoTex = texFrom(usrc, false); var uu = nb.mesh.material.uniforms; uu.uUso.value = nb.usoTex; uu.uHasUso.value = 1; }
            } catch (e8) { notes.push('Cena de ' + g.label + ' não pôde ser lida.'); }
            CENA.carregarBloco(nb, cjs, { x: off.x, z: off.z }, usrc);
          }
          var sf2 = pack.solo && pack.solo[g.id];
          if (nb && sf2 && mi === 0) {
            try { var simg = await loadImage(sf2.blob), scv = edSurfCanvas(nb), sg = scv.getContext('2d', { willReadFrequently: true }); sg.imageSmoothingEnabled = true; sg.drawImage(simg, 0, 0, 1024, 1024); nb.edStex.needsUpdate = true; CENA.carregarSolo(nb, simg); } catch (e9) { notes.push('Mapa de solo de ' + g.label + ' não pôde ser lido.'); }
          }
        }
      }

      var nWater = state.blocks.filter(function (b) { return b.waterTex; }).length;
      state.hasWater = nWater > 0;
      if (nWater) {
        if (pack.waterNormal && shared.uWN.value === grayTex) {
          try { shared.uWN.value = texFrom(await loadImage(pack.waterNormal.blob), true); }
          catch (e7) { notes.push('agua_normal.png não pôde ser lido; a água fica sem ondas.'); }
        } else notes.push('Sem agua_normal.png: a água fica sem ondas.');
      }
      if (pack.meta && !anexar) {
        if (metaNova) { state.meta = metaNova; $('metaPre').textContent = JSON.stringify(state.meta, null, 2).slice(0, 12000); }
        else notes.push('metadados.json não pôde ser lido.');
      }
      state.regioes.push({ nome: regNome, ini: nIni, fim: state.blocks.length, off: off, origem: metaNova && metaNova.origem || null });
      if (pack.geo && !anexar) {
        try {
          var gj = JSON.parse(await pack.geo.blob.text());
          var rings = [];
          collectRings(gj, rings);
          state.geoRings = rings.length ? rings : null;
        } catch (e5) { notes.push('area.geojson não pôde ser lido.'); }
      }

      finishLoad(anexar ? state.regioes.length + ' regiões' : (label || 'pacote'), notes);
      setStatus((anexar ? 'Região adicionada: ' : 'Pacote carregado: ') + state.blocks.length + (state.blocks.length === 1 ? ' bloco.' : ' blocos.'));
    } catch (err) {
      setStatus(String(err && err.message || err), 'err');
    }
    busy = false;
  }

  function finishLoad(label, notes) {
    walk.grids = null; EDGE.for_ = null; VEG.for_ = null; RING.for_ = null; MAPA.for_ = null; NAV.for_ = null;
    try { repararBuracos(); } catch (e) { console.warn('buracos', e); }
    try { aplanarAgua(); } catch (e) { console.warn('aplanar', e); }
    try { costurarBlocos(); } catch (e) { console.warn('costura', e); }
    setTimeout(buildFlows, 60);
    $('packName').textContent = label;
    computeBounds();
    buildHGrid();
    applyExag(parseFloat($('rExag').value));
    updateStats();
    renderBlockList();
    renderNotes(notes);
    oceanoBuild();
    frame();
    setTimeout(function () { try { if (!walk.grids) buildWalkGrids(); FAUNA.reset(); CENA.construir(); var es = CENA.estatisticas(), mc = state.meta && state.meta.cena; if ($('cenaInfo')) $('cenaInfo').textContent = es.predios + ' prédio(s), ' + es.vias + ' via(s) lidos do pacote' + (mc && mc.aviso ? ' — ' + mc.aviso : '') + (!es.predios && mc ? ' — o OpenStreetMap não trouxe prédios para esta área.' : ''); } catch (e) { console.warn('cena', e); } }, 120);
  }


  /* buracos e picos na TERRA (grupos de pontos que despencam ou disparam em relação ao entorno): voltam à altura do terreno em volta.
     A referência é a mediana de uma célula grande; encostas e penhascos têm espalhamento grande e não são tocados; água fica por conta de aplanarAgua */
  function repararBuracos() {
    var total = 0;
    state.blocks.forEach(function (bl) {
      var g = bl.mesh.geometry, p = g.attributes.position, idx = g.index, uvA = g.attributes.uv; if (!idx || p.count < 64) return;
      g.computeBoundingBox(); var bb = g.boundingBox, nv = p.count, sx = bb.max.x - bb.min.x, sz = bb.max.z - bb.min.z;
      var esp = Math.sqrt(sx * sz / nv), flag = new Uint8Array(nv), nf = 0, dev = new Float32Array(nv), medV = new Float32Array(nv).fill(NaN), i, k;
      [6, 18].forEach(function (esc) {
        var cc = Math.max(esp * esc, 4 * esc / 6), W = Math.ceil(sx / cc) + 1, Hc = Math.ceil(sz / cc) + 1, cel = new Array(W * Hc), cid = new Int32Array(nv);
        for (i = 0; i < nv; i++) { k = Math.floor((p.getZ(i) - bb.min.z) / cc) * W + Math.floor((p.getX(i) - bb.min.x) / cc); cid[i] = k; (cel[k] || (cel[k] = [])).push(p.getY(i)); }
        var med = new Float32Array(W * Hc).fill(NaN), spr = new Float32Array(W * Hc);
        for (k = 0; k < cel.length; k++) { var a = cel[k]; if (!a || a.length < 6) continue; a.sort(function (u, v) { return u - v; }); med[k] = a[a.length >> 1]; spr[k] = a[Math.floor(a.length * 0.65)] - a[Math.floor(a.length * 0.35)]; }
        for (i = 0; i < nv; i++) {
          k = cid[i]; if (Number.isNaN(med[k])) continue;
          if (uvA && bl.waterSrc) { var wv = waterAt(bl, { x: uvA.getX(i), y: uvA.getY(i) }); if (wv && wv[0] > 0.02) continue; }
          var dv = p.getY(i) - med[k];
          if (Math.abs(dv) > Math.max(3.5, 2.5 * spr[k]) && !flag[i]) { flag[i] = 1; nf++; dev[i] = dv; medV[i] = med[k]; }
        }
      });
      if (!nf || nf > nv * 0.15) return;
      var adj = new Array(nv); for (var t = 0; t < idx.count; t += 3) { var A = idx.getX(t), B = idx.getX(t + 1), C = idx.getX(t + 2); [[A, B], [B, C], [C, A]].forEach(function (e) { (adj[e[0]] || (adj[e[0]] = [])).push(e[1]); (adj[e[1]] || (adj[e[1]] = [])).push(e[0]); }); }
      /* borda do buraco: vizinhos que já estão fora do normal também entram */
      var extra = []; for (i = 0; i < nv; i++) if (flag[i] && adj[i]) adj[i].forEach(function (q) { if (!flag[q] && !Number.isNaN(medV[i]) && Math.abs(p.getY(q) - medV[i]) > 1.5) extra.push(q); });
      extra.forEach(function (q) { if (!flag[q]) { flag[q] = 1; nf++; } });
      var pend = flag.slice();
      for (var it = 0; it < 80; it++) {
        var res = [];
        for (i = 0; i < nv; i++) { if (!pend[i] || !adj[i]) continue; var s2 = 0, c2 = 0; adj[i].forEach(function (q) { if (!pend[q]) { s2 += p.getY(q); c2++; } }); if (c2) res.push([i, s2 / c2]); }
        if (!res.length) break;
        res.forEach(function (r) { p.setY(r[0], r[1]); }); res.forEach(function (r) { pend[r[0]] = 0; });
      }
      for (i = 0; i < nv; i++) if (pend[i]) p.setY(i, Number.isNaN(medV[i]) ? p.getY(i) : medV[i]);
      p.needsUpdate = true; normaisDe(g); g.computeBoundingBox(); g.computeBoundingSphere(); total += nf;
    });
    return total;
  }

  /* ---------- água sempre plana: buracos e \"montanhas\" de água viram a superfície que acompanha a borda da terra ---------- */
  function aplanarAgua() {
    if (!state.blocks.some(function (b) { return b.waterSrc; })) return 0;
    var bb = new THREE.Box3(); state.blocks.forEach(function (b) { b.mesh.geometry.computeBoundingBox(); bb.union(b.mesh.geometry.boundingBox); });
    var sx = bb.max.x - bb.min.x, sz = bb.max.z - bb.min.z, cell, W, Hh, N, i, j, k;
    var esp = 1e9; state.blocks.forEach(function (b) { var g = b.mesh.geometry, bx = g.boundingBox; esp = Math.min(esp, Math.sqrt((bx.max.x - bx.min.x) * (bx.max.z - bx.min.z) / Math.max(1, g.attributes.position.count))); });
    cell = Math.max(1, Math.max(sx, sz) / 1024, esp * 1.6); W = Math.ceil(sx / cell) + 2; Hh = Math.ceil(sz / cell) + 2; N = W * Hh;
    var wat = new Uint8Array(N), mx = new Float32Array(N).fill(-1e9), tem = new Uint8Array(N), aguaY = [];
    var cel = function (p, q) { return Math.floor((p.getZ(q) - bb.min.z) / cell) * W + Math.floor((p.getX(q) - bb.min.x) / cell); };
    var wms = state.blocks.map(function (bl) {
      var p = bl.mesh.geometry.attributes.position, uv = bl.mesh.geometry.attributes.uv, a = new Float32Array(p.count);
      if (bl.waterSrc && uv) for (var q = 0; q < p.count; q++) { var wv = waterAt(bl, { x: uv.getX(q), y: uv.getY(q) }); a[q] = wv ? smoothstep01(0.35, 0.65, wv[0]) : 0; }
      for (var q2 = 0; q2 < p.count; q2++) {
        var ci = cel(p, q2), y = p.getY(q2);
        if (a[q2] > 0.12) wat[ci] = 1; if (a[q2] > 0.5) { if (aguaY.length < 20000) aguaY.push(y); if (y > mx[ci]) mx[ci] = y; tem[ci] = 1; }
      }
      return a;
    });
    if (!aguaY.length) return 0;
    aguaY.sort(function (x, y) { return x - y; }); var mediana = aguaY[aguaY.length >> 1];
    var dilatar = function (src, n) { var d = src.slice(); for (var it = 0; it < n; it++) { var nd = d.slice(); for (var jj = 0; jj < Hh; jj++) for (var ii = 0; ii < W; ii++) { var kk = jj * W + ii; if (d[kk]) continue; var hit = false; for (var dj2 = -1; dj2 <= 1 && !hit; dj2++) for (var di2 = -1; di2 <= 1; di2++) { var x2 = ii + di2, y2 = jj + dj2; if (x2 >= 0 && x2 < W && y2 >= 0 && y2 < Hh && d[y2 * W + x2]) { hit = true; break; } } if (hit) nd[kk] = 1; } d = nd; } return d; };
    var zona = dilatar(wat, Math.max(2, Math.ceil(Math.max(14, esp * 2.3) / cell)));
    /* margem conhecida = terra perto da água; o valor da célula é o MAIS ALTO (buracos nunca puxam o nível para baixo) e depois uma mediana 3x3 tira picos */
    var base = new Float32Array(N).fill(NaN);
    for (k = 0; k < N; k++) if (tem[k]) base[k] = mx[k];     /* o nível vem da própria água (o ponto mais alto de cada célula: buracos nunca puxam para baixo) */
    var conhecido = new Float32Array(N).fill(NaN);
    for (j = 0; j < Hh; j++) for (i = 0; i < W; i++) {
      k = j * W + i; if (Number.isNaN(base[k])) continue;
      var v = []; for (var dj = -2; dj <= 2; dj++) for (var di = -2; di <= 2; di++) { if (i + di < 0 || i + di >= W || j + dj < 0 || j + dj >= Hh) continue; var t = base[k + dj * W + di]; if (!Number.isNaN(t)) v.push(t); }
      v.sort(function (x, y) { return x - y; }); conhecido[k] = v[v.length >> 1];
    }
    var niv = [{ w: W, h: Hh, s: new Float32Array(N), c: new Float32Array(N) }];
    for (k = 0; k < N; k++) if (!Number.isNaN(conhecido[k])) { niv[0].s[k] = conhecido[k]; niv[0].c[k] = 1; }
    while (niv[niv.length - 1].w > 2 && niv[niv.length - 1].h > 2) {
      var P = niv[niv.length - 1], nw = Math.ceil(P.w / 2), nh = Math.ceil(P.h / 2), L = { w: nw, h: nh, s: new Float32Array(nw * nh), c: new Float32Array(nw * nh) };
      for (j = 0; j < P.h; j++) for (i = 0; i < P.w; i++) { var o = (j >> 1) * nw + (i >> 1), kk2 = j * P.w + i; L.s[o] += P.s[kk2] * P.c[kk2]; L.c[o] += P.c[kk2]; }
      for (k = 0; k < L.s.length; k++) L.s[k] = L.c[k] > 0 ? L.s[k] / L.c[k] : 0;
      niv.push(L);
    }
    var val = niv.map(function (L) { var v2 = new Float32Array(L.s.length); for (var q = 0; q < v2.length; q++) v2[q] = L.c[q] > 0 ? L.s[q] : NaN; return v2; });
    var top = val[val.length - 1]; for (k = 0; k < top.length; k++) if (Number.isNaN(top[k])) top[k] = mediana;
    for (var lv = val.length - 2; lv >= 0; lv--) {
      var Lf = niv[lv], Lp = niv[lv + 1], vf = val[lv], vp = val[lv + 1];
      for (j = 0; j < Lf.h; j++) for (i = 0; i < Lf.w; i++) {
        k = j * Lf.w + i; if (!Number.isNaN(vf[k])) continue;
        var fx = (i + 0.5) / 2 - 0.5, fy = (j + 0.5) / 2 - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0, a2 = 0, ws = 0;
        [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]].forEach(function (d) { var xx = Math.min(Lp.w - 1, Math.max(0, x0 + d[0])), yy = Math.min(Lp.h - 1, Math.max(0, y0 + d[1])), vv = vp[yy * Lp.w + xx]; if (!Number.isNaN(vv)) { a2 += vv * d[2]; ws += d[2]; } });
        vf[k] = ws > 0 ? a2 / ws : mediana;
      }
    }
    var F = val[0], fixo = new Uint8Array(N); for (k = 0; k < N; k++) fixo[k] = Number.isNaN(conhecido[k]) ? 0 : 1;
    for (var sm = 0; sm < 14; sm++) { var F2 = F.slice(); for (j = 1; j < Hh - 1; j++) for (i = 1; i < W - 1; i++) { k = j * W + i; if (fixo[k]) continue; F2[k] = (F[k] * 4 + F[k - 1] + F[k + 1] + F[k - W] + F[k + W] + F[k - W - 1] + F[k - W + 1] + F[k + W - 1] + F[k + W + 1]) / 12; } F = F2; }
    var amostra = function (x, z) { var fx = (x - bb.min.x) / cell, fz = (z - bb.min.z) / cell, ix = Math.min(W - 2, Math.max(0, Math.floor(fx))), iz = Math.min(Hh - 2, Math.max(0, Math.floor(fz))), tx = fx - ix, tz = fz - iz, b = iz * W + ix; return (F[b] * (1 - tx) + F[b + 1] * tx) * (1 - tz) + (F[b + W] * (1 - tx) + F[b + W + 1] * tx) * tz; };
    var mexidos = 0;
    state.blocks.forEach(function (bl, bi) {
      var g = bl.mesh.geometry, p = g.attributes.position, a = wms[bi], mudou = false;
      for (var q = 0; q < p.count; q++) {
        var y = p.getY(q), ci = cel(p, q), alvo = null;
        if (a[q] > 0.12) { var Fw = amostra(p.getX(q), p.getZ(q)); alvo = y < Fw - 0.3 ? Fw : y + (Fw - y) * smoothstep01(0.12, 0.45, a[q]); }
        else if (zona[ci]) { var Fq = amostra(p.getX(q), p.getZ(q)); if (y < Fq - 0.3) alvo = Fq; }      /* buraco na beira: sobe até o nível da água */
        if (alvo !== null && Math.abs(alvo - y) > 1e-4) { p.setY(q, alvo); mudou = true; mexidos++; }
      }
      if (mudou) { p.needsUpdate = true; normaisDe(g); g.computeBoundingBox(); g.computeBoundingSphere(); }
    });
    return mexidos;
  }
  /* ---------- emenda invisível: vértices coincidentes entre blocos ficam com a mesma altura e a mesma normal ---------- */
  function costurarBlocos() {
    if (state.blocks.length < 2) return;
    var mapa = new Map(), key = function (x, z) { return Math.round(x * 10) + ',' + Math.round(z * 10); };
    state.blocks.forEach(function (bl, bi) {
      var g = bl.mesh.geometry, p = g.attributes.position, bb = g.boundingBox || (g.computeBoundingBox(), g.boundingBox), tol = 0.35;
      for (var i = 0; i < p.count; i++) {
        var x = p.getX(i), z = p.getZ(i);
        if (x - bb.min.x > tol && bb.max.x - x > tol && z - bb.min.z > tol && bb.max.z - z > tol) continue;     /* só a borda do bloco */
        var k = key(x, z), a = mapa.get(k); if (!a) mapa.set(k, a = []); a.push([bl, i]);
      }
    });
    var tocados = new Set();
    mapa.forEach(function (arr) {
      if (arr.length < 2) return;
      var ys = 0, nx = 0, ny = 0, nz = 0;
      arr.forEach(function (q) { var g = q[0].mesh.geometry, p = g.attributes.position, n = g.attributes.normal; ys += p.getY(q[1]); if (n) { nx += n.getX(q[1]); ny += n.getY(q[1]); nz += n.getZ(q[1]); } });
      ys /= arr.length; var l = Math.hypot(nx, ny, nz) || 1;
      arr.forEach(function (q) { var g = q[0].mesh.geometry, p = g.attributes.position, n = g.attributes.normal; p.setY(q[1], ys); if (n) n.setXYZ(q[1], nx / l, ny / l, nz / l); tocados.add(q[0]); });
    });
    tocados.forEach(function (bl) { var g = bl.mesh.geometry; g.attributes.position.needsUpdate = true; if (g.attributes.normal) g.attributes.normal.needsUpdate = true; g.computeBoundingBox(); g.computeBoundingSphere(); });
  }

  /* ---------- Limites, estatísticas, grade de alturas ---------- */
  function computeBounds() {
    var b = new THREE.Box3();
    state.blocks.forEach(function (bl) { b.union(bl.mesh.geometry.boundingBox); });
    state.bounds = b;
    var s = b.getSize(new THREE.Vector3());
    state.span = Math.max(s.x, s.z, 1);
    shared.uMinY.value = b.min.y;
    shared.uMaxY.value = b.max.y;
  }
  function updateStats() {
    var tris = 0;
    state.blocks.forEach(function (b) { tris += b.tris; });
    var s = state.bounds.getSize(new THREE.Vector3());
    $('stBlocks').textContent = fmt(state.blocks.length);
    $('stTris').textContent = fmt(tris);
    $('stExt').textContent = fix(s.x, 0) + ' × ' + fix(s.z, 0) + ' m';
    $('stAlt').textContent = fix(state.bounds.min.y, 1) + ' a ' + fix(state.bounds.max.y, 1) + ' m';
    var nw = state.blocks.filter(function (b) { return b.waterTex; }).length;
    var m2 = state.meta && state.meta.agua && state.meta.agua.areaMetrosQuadrados;
    $('stWater').textContent = nw ? fmt(nw) + ' bloco(s)' + (m2 ? ' · ' + fix(m2 / 1e4, 1) + ' ha' : '') : 'nenhuma';
  }
  function renderNotes(notes) {
    var ul = $('notes');
    ul.textContent = '';
    ul.hidden = !notes.length;
    notes.forEach(function (t) {
      var li = document.createElement('li');
      li.textContent = t;
      ul.appendChild(li);
    });
  }
  function renderBlockList() {
    var ul = $('blockList');
    ul.textContent = '';
    state.blocks.forEach(function (b, i) {
      var li = document.createElement('li');
      var label = document.createElement('label');
      var cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = b.mesh.visible; cb.setAttribute('data-vis', i);
      cb.setAttribute('aria-label', 'Mostrar ' + b.name);
      var btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'lnk'; btn.textContent = b.name; btn.setAttribute('data-focus', i);
      label.appendChild(cb); label.appendChild(btn);
      var tri = document.createElement('span');
      tri.className = 'tri'; tri.textContent = fmt(b.tris) + ' tri';
      li.appendChild(label); li.appendChild(tri);
      ul.appendChild(li);
    });
  }

  function buildHGrid() {
    var b = state.bounds;
    var sx = b.max.x - b.min.x, sz = b.max.z - b.min.z;
    var cell = Math.max(sx, sz) / 900 || 1;
    var w = Math.ceil(sx / cell) + 2, h = Math.ceil(sz / cell) + 2;
    var sum = new Float32Array(w * h), cnt = new Uint16Array(w * h);
    state.blocks.forEach(function (bl) {
      var p = bl.mesh.geometry.attributes.position;
      for (var i = 0; i < p.count; i++) {
        var ix = Math.round((p.getX(i) - b.min.x) / cell), iz = Math.round((p.getZ(i) - b.min.z) / cell);
        var k = iz * w + ix;
        sum[k] += p.getY(i); cnt[k]++;
      }
    });
    state.hgrid = { x0: b.min.x, z0: b.min.z, cell: cell, w: w, h: h, sum: sum, cnt: cnt };
  }
  function heightAt(x, z) {
    var g = state.hgrid;
    if (!g) return null;
    var ix = Math.round((x - g.x0) / g.cell), iz = Math.round((z - g.z0) / g.cell);
    for (var r = 0; r <= 3; r++) {
      var s = 0, c = 0;
      for (var dz = -r; dz <= r; dz++) {
        for (var dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          var jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= g.w || jz >= g.h) continue;
          var k = jz * g.w + jx;
          if (g.cnt[k]) { s += g.sum[k] / g.cnt[k]; c++; }
        }
      }
      if (c) return s / c;
    }
    return null;
  }

  /* ---------- Contorno da área (GeoJSON) ---------- */
  function collectRings(g, out) {
    if (!g) return;
    switch (g.type) {
      case 'Polygon': g.coordinates.forEach(function (r) { out.push(r); }); break;
      case 'MultiPolygon': g.coordinates.forEach(function (p) { p.forEach(function (r) { out.push(r); }); }); break;
      case 'LineString': out.push(g.coordinates); break;
      case 'MultiLineString': g.coordinates.forEach(function (r) { out.push(r); }); break;
      case 'GeometryCollection': g.geometries.forEach(function (x) { collectRings(x, out); }); break;
      case 'Feature': collectRings(g.geometry, out); break;
      case 'FeatureCollection': g.features.forEach(function (f) { collectRings(f, out); }); break;
    }
  }
  var outlineObj = null;
  function removeOutline() {
    if (outlineObj) {
      world.remove(outlineObj);
      outlineObj.geometry.dispose();
      outlineObj.material.dispose();
      outlineObj = null;
    }
  }
  function buildOutline() {
    removeOutline();
    if (!state.geoRings || !state.blocks.length || !state.hgrid) return;
    var rings = state.geoRings;
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    rings.forEach(function (r) { r.forEach(function (p) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    }); });
    var mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
    var isGeo = Math.abs(minX) <= 180 && Math.abs(maxX) <= 180 && Math.abs(minY) <= 90 && Math.abs(maxY) <= 90;
    var kx = isGeo ? 111320 * Math.cos(my * Math.PI / 180) : 1;
    var ky = isGeo ? 110574 : 1;
    var cx = (state.bounds.min.x + state.bounds.max.x) / 2, cz = (state.bounds.min.z + state.bounds.max.z) / 2;
    var conv = rings.map(function (r) {
      return r.map(function (p) { return [(p[0] - mx) * kx + cx, -(p[1] - my) * ky + cz]; });
    });
    var total = 0;
    conv.forEach(function (r) { for (var i = 1; i < r.length; i++) total += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]); });
    var step = Math.max(total / 700, 1.5);
    var pos = [];
    conv.forEach(function (r) {
      var pts = [];
      for (var i = 0; i < r.length - 1; i++) {
        var a = r[i], b = r[i + 1];
        var len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        var k = Math.max(1, Math.ceil(len / step));
        for (var t = 0; t < k; t++) pts.push([a[0] + (b[0] - a[0]) * t / k, a[1] + (b[1] - a[1]) * t / k]);
      }
      if (r.length) pts.push(r[r.length - 1]);
      var prev = null;
      pts.forEach(function (p) {
        var y = heightAt(p[0], p[1]);
        var cur = y === null ? null : [p[0], y + 1.5, p[1]];
        if (prev && cur) pos.push(prev[0], prev[1], prev[2], cur[0], cur[1], cur[2]);
        prev = cur;
      });
    });
    if (!pos.length) { setStatus('O contorno ficou fora da área dos blocos.', 'warn'); return; }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    outlineObj = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xe0b050 }));
    outlineObj.frustumCulled = false;
    world.add(outlineObj);
    dirty = true;
  }

  /* ---------- Câmera ---------- */
  function worldCenter() {
    var c = state.bounds.getCenter(new THREE.Vector3());
    return new THREE.Vector3(c.x, c.y * state.exag, c.z);
  }
  function frame(box) {
    if (!state.blocks.length) return;
    var b = box || state.bounds;
    var c = b.getCenter(new THREE.Vector3());
    c.y *= state.exag;
    var s = b.getSize(new THREE.Vector3());
    var dist = Math.max(s.x, s.z, 50) * 1.25;
    controls.target.copy(c);
    camera.position.copy(c).add(new THREE.Vector3(0.55, 0.6, 0.8).normalize().multiplyScalar(dist));
    controls.update();
    dirty = true;
  }
  function topView() {
    if (!state.blocks.length) return;
    var c = worldCenter();
    var dist = state.span * 1.35;
    controls.target.copy(c);
    camera.position.set(c.x, c.y + dist, c.z + 0.01);
    controls.update();
    dirty = true;
  }
  function resize() {
    var r = stage.getBoundingClientRect();
    var w = Math.max(1, Math.floor(r.width)), h = Math.max(1, Math.floor(r.height));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    dirty = true;
  }
  new ResizeObserver(resize).observe(stage);

  /* ---------- Controles do painel ---------- */
  function applyExag(e) {
    state.exag = e;
    world.scale.y = e;
    shared.uExag.value = e;
    $('vExag').textContent = fix(e, 1) + '×';
    placeMeasure();
    dirty = true;
  }
  var lightWorld = new THREE.Vector3(0, 1, 0);
  /* qualidade gráfica: Leve (resolução 1×, água simples, sem textura fina de chão), Normal (padrão: água simples), Alta (água com ondas e espuma) */
  function aplicaQual(q) {
    var dpr = window.devicePixelRatio || 1;
    renderer.setPixelRatio(q === 'leve' ? 1 : q === 'alta' ? Math.min(dpr, 2) : Math.min(dpr, 1.5));
    shared.uWQ.value = q === 'alta' ? 1 : 0; shared.uLite.value = q === 'leve' ? 1 : 0;
    if (typeof POS !== 'undefined' && POS) { POS.cfg.grade = q === 'leve' ? 'nenhum' : 'natural'; POS.cfg.bloom = q === 'alta'; POS.cfg.luz = q === 'alta'; if ($('selCor')) { $('selCor').value = POS.cfg.grade; $('chkBloom').checked = POS.cfg.bloom; $('chkLuz').checked = POS.cfg.luz; } }
    resize(); dirty = true;
    try { localStorage.setItem('verticeQual', q); } catch (e) {}
  }
  $('selQual').addEventListener('change', function (e) { aplicaQual(e.target.value); });
  (function () { var q = 'normal'; try { q = localStorage.getItem('verticeQual') || 'normal'; } catch (e) {} if (['leve', 'normal', 'alta'].indexOf(q) < 0) q = 'normal'; $('selQual').value = q; shared.uWQ.value = q === 'alta' ? 1 : 0; shared.uLite.value = q === 'leve' ? 1 : 0; renderer.setPixelRatio(q === 'leve' ? 1 : q === 'alta' ? Math.min(window.devicePixelRatio || 1, 2) : Math.min(window.devicePixelRatio || 1, 1.5)); })();
  $('rExag').addEventListener('input', function (e) { applyExag(parseFloat(e.target.value)); });
  $('modeSeg').addEventListener('click', function (e) {
    var btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    var mode = parseInt(btn.getAttribute('data-mode'), 10);
    shared.uMode.value = mode;
    Array.prototype.forEach.call($('modeSeg').children, function (b) { b.classList.toggle('on', b === btn); });
    dirty = true;
  });
  $('blockList').addEventListener('change', function (e) {
    var i = e.target.getAttribute('data-vis');
    if (i === null) return;
    var bq = state.blocks[+i]; bq.oculto = !e.target.checked; bq.mesh.visible = !bq.oculto && !bq.far; if (bq.lod) bq.lod.visible = !bq.oculto && !!bq.far;
    dirty = true;
  });
  $('blockList').addEventListener('click', function (e) {
    var i = e.target.getAttribute('data-focus');
    if (i === null) return;
    e.preventDefault();
    var box = state.blocks[+i].mesh.geometry.boundingBox;
    frame(box);
  });
  $('btnFrame').addEventListener('click', function () { frame(); });
  $('btnTop').addEventListener('click', topView);

  /* ---------- Leitura sob o cursor e medição ---------- */
  var raycaster = new THREE.Raycaster();
  var ndc = new THREE.Vector2();
  function pick(cx, cy) {
    var r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    var meshes = state.blocks.filter(function (b) { return b.mesh.visible; }).map(function (b) { return b.mesh; });
    if (!meshes.length) return null;
    var hits = raycaster.intersectObjects(meshes, false);
    return hits.length ? hits[0] : null;
  }
  function maskAt(block, uv) {
    var src = block.maskSrc;
    if (!src || !uv) return null;
    if (!block.maskData) {
      var c = document.createElement('canvas');
      c.width = src.naturalWidth || src.width; c.height = src.naturalHeight || src.height;
      var ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(src, 0, 0);
      block.maskData = ctx.getImageData(0, 0, c.width, c.height);
    }
    var d = block.maskData;
    var px = Math.min(d.width - 1, Math.max(0, Math.floor(uv.x * d.width)));
    var py = Math.min(d.height - 1, Math.max(0, Math.floor(uv.y * d.height)));
    var k = (py * d.width + px) * 4;
    var r = d.data[k], g = d.data[k + 1], b = d.data[k + 2];
    var w4 = Math.max(0, 255 - r - g - b);
    var tot = r + g + b + w4 || 1;
    return [r / tot, g / tot, b / tot, w4 / tot];
  }
  function waterAt(block, uv) {
    var src = block.waterSrc;
    if (!src || !uv) return null;
    if (!block.waterData) {
      var c = document.createElement('canvas');
      c.width = src.naturalWidth || src.width; c.height = src.naturalHeight || src.height;
      var ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(src, 0, 0);
      block.waterData = ctx.getImageData(0, 0, c.width, c.height);
    }
    var d = block.waterData;
    var px = Math.min(d.width - 1, Math.max(0, Math.floor(uv.x * d.width)));
    var py = Math.min(d.height - 1, Math.max(0, Math.floor(uv.y * d.height)));
    var k = (py * d.width + px) * 4;
    return [d.data[k] / 255, d.data[k + 1] / 255];
  }
  function mkSphere(color) {
    var m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: color }));
    m.visible = false; m.renderOrder = 5;
    scene.add(m);
    return m;
  }
  var hoverMk = mkSphere(0x86b6e6);
  var mk = [mkSphere(0xe0b050), mkSphere(0xe0b050)];
  var mLineGeo = new THREE.BufferGeometry();
  mLineGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
  var mLine = new THREE.Line(mLineGeo, new THREE.LineBasicMaterial({ color: 0xe0b050, depthTest: false, transparent: true, opacity: 0.9 }));
  mLine.visible = false; mLine.frustumCulled = false; mLine.renderOrder = 4;
  scene.add(mLine);

  function placeMeasure() {
    var n = state.mPts.length;
    for (var i = 0; i < 2; i++) {
      if (i < n) {
        var p = state.mPts[i];
        mk[i].position.set(p.x, p.y * state.exag, p.z);
        mk[i].visible = true;
      } else mk[i].visible = false;
    }
    if (n === 2) {
      var arr = mLineGeo.attributes.position.array;
      for (var j = 0; j < 2; j++) {
        arr[j * 3] = state.mPts[j].x; arr[j * 3 + 1] = state.mPts[j].y * state.exag; arr[j * 3 + 2] = state.mPts[j].z;
      }
      mLineGeo.attributes.position.needsUpdate = true;
      mLine.visible = true;
      var a = state.mPts[0], b = state.mPts[1];
      var h = Math.hypot(b.x - a.x, b.z - a.z), dy = b.y - a.y, d = Math.hypot(h, dy);
      var slope = Math.atan2(Math.abs(dy), h) * 180 / Math.PI;
      $('measureOut').textContent = 'Distância ' + fix(d, 1) + ' m · horizontal ' + fix(h, 1) + ' m · desnível ' + (dy >= 0 ? '+' : '−') + fix(Math.abs(dy), 1) + ' m · inclinação ' + fix(slope, 1) + '°';
    } else {
      mLine.visible = false;
      $('measureOut').textContent = state.measure
        ? (n === 1 ? 'Clique no segundo ponto.' : 'Clique no primeiro ponto.')
        : 'Ative “Medir” e clique em dois pontos do relevo.';
    }
    dirty = true;
  }
  function setMeasure(on) {
    state.measure = on;
    $('btnMeasure').classList.toggle('on', on);
    $('btnMeasure').setAttribute('aria-pressed', on ? 'true' : 'false');
    if (!on) { state.mPts = []; }
    placeMeasure();
  }
  $('btnMeasure').addEventListener('click', function () { setMeasure(!state.measure); });

  var hoverTimer = null;
  function showHover(cx, cy) {
    if (walk.on) return;
    var hit = pick(cx, cy);
    var ro = $('readout');
    if (!hit) { hoverMk.visible = false; ro.innerHTML = '<span class="dim">Passe o cursor sobre o relevo.</span>'; dirty = true; return; }
    var p = hit.point;
    hoverMk.position.copy(p); hoverMk.visible = true;
    var txt = 'L ' + fix(p.x, 1) + ' m · S ' + fix(p.z, 1) + ' m · alt ' + fix(p.y / state.exag, 1) + ' m';
    var block = state.blocks.filter(function (b) { return b.mesh === hit.object; })[0];
    var mm = block ? maskAt(block, hit.uv) : null;
    if (mm) {
      var parts = [];
      mm.forEach(function (v, i) { if (v >= 0.05) parts.push((i + 1) + ' ' + Math.round(v * 100) + '%'); });
      if (parts.length) txt += ' · mat ' + parts.join(' / ');
    }
    var ww = block ? waterAt(block, hit.uv) : null;
    if (ww && ww[0] > 0.5) txt += ' · água, profundidade ' + Math.round(ww[1] * 100) + '%';
    ro.textContent = txt;
    dirty = true;
  }
  var downPos = null;
  canvas.addEventListener('pointerdown', function (e) { downPos = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', function (e) {
    if (!downPos) return;
    var moved = Math.hypot(e.clientX - downPos[0], e.clientY - downPos[1]);
    downPos = null;
    if (moved > 5 || !state.measure) return;
    var hit = pick(e.clientX, e.clientY);
    if (!hit) return;
    if (state.mPts.length >= 2) state.mPts = [];
    state.mPts.push(new THREE.Vector3(hit.point.x, hit.point.y / state.exag, hit.point.z));
    placeMeasure();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (e.buttons) return;
    clearTimeout(hoverTimer);
    var cx = e.clientX, cy = e.clientY;
    hoverTimer = setTimeout(function () { showHover(cx, cy); }, 70);
  });
  canvas.addEventListener('pointerleave', function () {
    clearTimeout(hoverTimer);
    hoverMk.visible = false; dirty = true;
  });

  /* ---------- Teclado ---------- */
  var keys = {};
  window.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var k = e.key.toLowerCase();
    if ('wasdqe'.indexOf(k) !== -1 && k.length === 1) { keys[k] = true; e.preventDefault(); }
    else if (k === 'f') { if (walk.on) toggleFly(); else frame(); }
    else if (k === 't' && !walk.on) topView();
    else if (k === 'm' && !walk.on) setMeasure(!state.measure);
  });
  window.addEventListener('keyup', function (e) { delete keys[e.key.toLowerCase()]; });
  window.addEventListener('blur', function () { keys = {}; });
  var fwd = new THREE.Vector3(), rgt = new THREE.Vector3(), mv = new THREE.Vector3();
  function applyKeys(dt) {
    var dist = camera.position.distanceTo(controls.target);
    var sp = dist * 0.9 * dt * (keys.shift ? 3 : 1);
    camera.getWorldDirection(fwd); fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    rgt.set(-fwd.z, 0, fwd.x);
    mv.set(0, 0, 0);
    if (keys.w) mv.addScaledVector(fwd, sp);
    if (keys.s) mv.addScaledVector(fwd, -sp);
    if (keys.d) mv.addScaledVector(rgt, sp);
    if (keys.a) mv.addScaledVector(rgt, -sp);
    if (keys.e) mv.y += sp;
    if (keys.q) mv.y -= sp;
    camera.position.add(mv);
    controls.target.add(mv);
  }
  window.addEventListener('keydown', function (e) { if (e.key === 'Shift') keys.shift = true; });
  window.addEventListener('keyup', function (e) { if (e.key === 'Shift') delete keys.shift; });

  /* ---------- Andar e nadar (primeira pessoa) ---------- */
  var walk = { fly: false, flySpeed: 30, on: false, pos: new THREE.Vector3(), vy: 0, yaw: 0, pitch: 0, swim: false, grounded: false, locked: false, prevExag: 1, grids: null, status: '' };
  var EYE = 1.7;
  var smoothstep01 = function (a, b, x) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  /* grade de alturas por bloco: cada célula guarda altura e coordenada de textura (para ler a água) */
  function buildWalkGrids() {
    if (typeof lodLimpar === 'function') lodLimpar();
    walk.grids = state.blocks.map(function (bl) {
      var g = bl.mesh.geometry, p = g.attributes.position, uvA = g.attributes.uv, idx = g.index;
      var bb = g.boundingBox, sx = bb.max.x - bb.min.x, sz = bb.max.z - bb.min.z;
      var cell = Math.max(1, Math.max(sx, sz) / 1024), w = Math.ceil(sx / cell) + 1, h = Math.ceil(sz / cell) + 1;
      var H = new Float32Array(w * h).fill(NaN), U = new Float32Array(w * h), V = new Float32Array(w * h);
      var n = idx ? idx.count / 3 : p.count / 3;
      for (var t = 0; t < n; t++) {
        var a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        var ax = (p.getX(a) - bb.min.x) / cell, az = (p.getZ(a) - bb.min.z) / cell;
        var bx = (p.getX(b) - bb.min.x) / cell, bz = (p.getZ(b) - bb.min.z) / cell;
        var cx = (p.getX(c) - bb.min.x) / cell, cz = (p.getZ(c) - bb.min.z) / cell;
        var den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(den) < 1e-9) continue;
        var x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
        var z0 = Math.max(0, Math.floor(Math.min(az, bz, cz))), z1 = Math.min(h - 1, Math.ceil(Math.max(az, bz, cz)));
        for (var iz = z0; iz <= z1; iz++) {
          for (var ix = x0; ix <= x1; ix++) {
            var l1 = ((bz - cz) * (ix - cx) + (cx - bx) * (iz - cz)) / den, l2 = ((cz - az) * (ix - cx) + (ax - cx) * (iz - cz)) / den, l3 = 1 - l1 - l2;
            if (l1 < -0.02 || l2 < -0.02 || l3 < -0.02) continue;
            var k = iz * w + ix;
            H[k] = l1 * p.getY(a) + l2 * p.getY(b) + l3 * p.getY(c);
            if (uvA) { U[k] = l1 * uvA.getX(a) + l2 * uvA.getX(b) + l3 * uvA.getX(c); V[k] = l1 * uvA.getY(a) + l2 * uvA.getY(b) + l3 * uvA.getY(c); }
          }
        }
      }
      return { block: bl, x0: bb.min.x, z0: bb.min.z, x1: bb.max.x, z1: bb.max.z, cell: cell, w: w, h: h, H: H, U: U, V: V };
    });
  }
  /* terreno em (x, z): { h, u, v, block } ou null fora da área */
  /* terreno em (x, z); frestas entre blocos (uma malha que falta na emenda) são preenchidas se há terreno dos dois lados */
  function terrainAt(x, z) {
    var t = terrainAt0(x, z);
    if (t || !walk.grids) return t;
    var m = 14, pares = [[[x - m, z], [x + m, z]], [[x, z - m], [x, z + m]], [[x - m * 0.5, z - m * 0.5], [x + m * 0.5, z + m * 0.5]], [[x - m * 0.5, z + m * 0.5], [x + m * 0.5, z - m * 0.5]]];
    for (var i = 0; i < pares.length; i++) {
      var a = terrainAt0(pares[i][0][0], pares[i][0][1]), b = terrainAt0(pares[i][1][0], pares[i][1][1]);
      if (a && b && Math.abs(a.h - b.h) < 40) { var n = Math.hypot(x - pares[i][0][0], z - pares[i][0][1]) < Math.hypot(x - pares[i][1][0], z - pares[i][1][1]) ? a : b; return { h: (a.h + b.h) / 2, u: n.u, v: n.v, block: n.block }; }
    }
    return null;
  }
  function terrainAt0(x, z) {
    var gs = walk.grids;
    for (var i = 0; i < gs.length; i++) {
      var g = gs[i];
      if (x < g.x0 || x > g.x1 || z < g.z0 || z > g.z1) continue;
      var fx = (x - g.x0) / g.cell, fz = (z - g.z0) / g.cell, ix = Math.min(g.w - 1, Math.floor(fx)), iz = Math.min(g.h - 1, Math.floor(fz));
      var k = iz * g.w + ix, hh = g.H[k];
      if (Number.isNaN(hh)) {
        var found = false;
        for (var dz = -1; dz <= 1 && !found; dz++) for (var dx = -1; dx <= 1 && !found; dx++) {
          var jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= g.w || jz >= g.h) continue;
          var kk = jz * g.w + jx;
          if (!Number.isNaN(g.H[kk])) { k = kk; hh = g.H[kk]; found = true; }
        }
        if (!found) continue;
      } else {
        /* interpolação bilinear quando os 4 vizinhos existem */
        var tx = fx - ix, tz = fz - iz;
        if (ix + 1 < g.w && iz + 1 < g.h) {
          var h10 = g.H[k + 1], h01 = g.H[k + g.w], h11 = g.H[k + g.w + 1];
          if (!Number.isNaN(h10) && !Number.isNaN(h01) && !Number.isNaN(h11)) hh = (hh * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
        }
      }
      return { h: hh, u: g.U[k], v: g.V[k], block: g.block };
    }
    return null;
  }
  /* água em (x, z): superfície, fundo virtual e fator de água (0 a 1) */
  function waterState(x, z, t) {
    if (!t || !t.block.waterSrc) return { wm: 0, surface: 0, bottom: t ? t.h : 0 };
    var wv = waterAt(t.block, { x: t.u, y: t.v });
    var wm = smoothstep01(0.35, 0.65, wv[0]);
    if (wm <= 0) return { wm: 0, surface: t.h, bottom: t.h };
    var S = t.h, o = [[6, 0], [-6, 0], [0, 6], [0, -6]];
    for (var i = 0; i < o.length; i++) { var q = terrainAt(x + o[i][0], z + o[i][1]); if (q && q.h > S) S = q.h; }
    var depth = Math.max(0.5, wv[1] * walkDepth() * poolK(x, z));
    return { wm: wm, surface: S, bottom: Math.min(t.h, t.h + (S - depth - t.h) * wm), depth: depth };
  }
  var walkDepth = function () { return 6; };
  /* trechos mais fundos e mais rasos ao longo do rio (mesma função do shader) */
  function poolK(x, z) { return 0.35 + 0.65 * (0.5 + 0.25 * Math.sin(x * 0.013 + z * 0.009) + 0.25 * Math.sin(z * 0.017 - x * 0.006 + 1.3)); }

  /* ---------- Correnteza: do ponto mais alto para o mais baixo do rio ---------- */
  function buildFlows() {
    if (!state.hasWater || !state.blocks.length) return;
    try {
      if (!walk.grids) buildWalkGrids();
      state.blocks.forEach(function (bl, bi) { if (bl.waterSrc) buildFlow(bl, walk.grids[bi]); });
      dirty = true;
    } catch (e) { console.warn('correnteza', e); }
  }
  function buildFlow(bl, g) {
    var N = 256, geo = bl.mesh.geometry, p = geo.attributes.position, uv = geo.attributes.uv;
    var umin = 9, umax = -9, vmin = 9, vmax = -9, xu0, xu1, zv0, zv1;
    for (var i = 0; i < p.count; i++) {
      var u = uv.getX(i), v = uv.getY(i);
      if (u < umin) { umin = u; xu0 = p.getX(i); } if (u > umax) { umax = u; xu1 = p.getX(i); }
      if (v < vmin) { vmin = v; zv0 = p.getZ(i); } if (v > vmax) { vmax = v; zv1 = p.getZ(i); }
    }
    if (umax - umin < 1e-4) return;
    var tam = (xu1 - xu0) / (umax - umin), sz = (zv1 - zv0) / (vmax - vmin), tamZ = Math.abs(sz);   /* x e z são lineares em u e v */
    var xOf = function (u) { return xu0 + (u - umin) * tam; }, zOf = function (v) { return zv0 + (v - vmin) * sz; };
    var cm = tam / N, X0 = xOf(0), Z0 = zOf(0), H = new Float32Array(N * N), M = new Float32Array(N * N);
    for (var j = 0; j < N; j++) for (var k = 0; k < N; k++) {
      var uu = (k + 0.5) / N, vv = (j + 0.5) / N, x = xOf(uu), z = zOf(vv);
      var gx = Math.min(g.w - 1, Math.max(0, Math.floor((x - g.x0) / g.cell))), gz = Math.min(g.h - 1, Math.max(0, Math.floor((z - g.z0) / g.cell)));
      var h = g.H[gz * g.w + gx], wv = waterAt(bl, { x: uu, y: vv });
      if (!Number.isNaN(h) && wv && wv[0] > 0.5) { H[j * N + k] = h; M[j * N + k] = 1; }
    }
    var r = Math.max(2, Math.round(70 / cm)), num = new Float32Array(N * N), den = Float32Array.from(M);
    for (var q = 0; q < N * N; q++) num[q] = M[q] ? H[q] : 0;
    var box = function (src, horiz) {
      var out = new Float32Array(N * N);
      for (var a = 0; a < N; a++) {
        var sum = 0, at = function (b) { return horiz ? a * N + b : b * N + a; };
        for (var b = 0; b < Math.min(N, r + 1); b++) sum += src[at(b)];
        for (var b2 = 0; b2 < N; b2++) { out[at(b2)] = sum; if (b2 - r >= 0) sum -= src[at(b2 - r)]; if (b2 + r + 1 < N) sum += src[at(b2 + r + 1)]; }
      }
      return out;
    };
    for (var pass = 0; pass < 3; pass++) { num = box(box(num, true), false); den = box(box(den, true), false); }
    var S = new Float32Array(N * N); for (var s2 = 0; s2 < N * N; s2++) S[s2] = den[s2] > 1e-3 ? num[s2] / den[s2] : NaN;
    var step = Math.max(2, Math.round(12 / cm)), data = new Uint8Array(N * N * 4), fl = new Float32Array(N * N * 3), has = 0;
    for (var j2 = 0; j2 < N; j2++) for (var k2 = 0; k2 < N; k2++) {
      var id = j2 * N + k2, o = id * 4;
      data[o] = 128; data[o + 1] = 128; data[o + 2] = 0; data[o + 3] = 255;
      if (!M[id]) continue;
      var sx0 = S[j2 * N + Math.max(0, k2 - step)], sx1 = S[j2 * N + Math.min(N - 1, k2 + step)];
      var sz0 = S[Math.max(0, j2 - step) * N + k2], sz1 = S[Math.min(N - 1, j2 + step) * N + k2];
      var kx = Math.min(N - 1, k2 + step) - Math.max(0, k2 - step), kz = Math.min(N - 1, j2 + step) - Math.max(0, j2 - step);
      if (Number.isNaN(sx0) || Number.isNaN(sx1) || Number.isNaN(sz0) || Number.isNaN(sz1) || !kx || !kz) continue;
      /* coluna da textura = +x; linha: dz/dv = sz */
      var gxm = (sx1 - sx0) / (kx * cm), gzm = (sz1 - sz0) / (kz * cm * Math.sign(sz));   /* gradiente em (x, z) do mundo */
      var mag = Math.hypot(gxm, gzm);
      if (mag < 6e-5) continue;
      var dx = -gxm / mag, dz = -gzm / mag, sp = Math.min(1.5, 0.3 + mag * 120);
      data[o] = Math.round((dx * 0.5 + 0.5) * 255); data[o + 1] = Math.round((dz * 0.5 + 0.5) * 255); data[o + 2] = Math.round(sp / 1.5 * 255);
      fl[id * 3] = dx; fl[id * 3 + 1] = dz; fl[id * 3 + 2] = sp; has++;
    }
    var tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.needsUpdate = true;
    if (bl.flowTex) bl.flowTex.dispose();
    bl.flowTex = tex; bl.flow = { N: N, d: fl, has: has, X0: X0, Z0: Z0, tam: tam, sz: sz };
    bl.mesh.material.uniforms.uFlow.value = tex; bl.mesh.material.uniforms.uHasFlow.value = has ? 1 : 0;
  }
  function flowAt(t) {
    if (!t || !t.block.flow) return null;
    var f = t.block.flow, k = Math.min(f.N - 1, Math.max(0, Math.floor(t.u * f.N))), j = Math.min(f.N - 1, Math.max(0, Math.floor(t.v * f.N))), id = (j * f.N + k) * 3;
    return f.d[id + 2] ? { x: f.d[id] * f.d[id + 2], z: f.d[id + 1] * f.d[id + 2] } : null;
  }

  /* leito do rio/lago: cópia da malha rebaixada onde há água, só aparece no modo andar */
  function buildBeds() { state.blocks.forEach(function (bl) { if (bl.far) { if (bl.bed) { world.remove(bl.bed); bl.bed.geometry.dispose(); bl.bed = null; } return; } bedDe(bl); }); }
  function bedDe(bl) {
    {
      if (bl.bed) { world.remove(bl.bed); bl.bed.geometry.dispose(); bl.bed = null; }
      if (!bl.waterSrc) return;
      var g = bl.mesh.geometry.clone();
      Object.keys(g.attributes).forEach(function (k) { if (k !== 'position' && k !== 'uv') g.deleteAttribute(k); });
      var p = g.attributes.position, uv = g.attributes.uv;
      for (var i = 0; i < p.count; i++) {
        var t = terrainAt(p.getX(i), p.getZ(i));
        if (!t) continue;
        var ws = waterState(p.getX(i), p.getZ(i), t);
        if (ws.wm > 0.02) p.setY(i, Math.min(p.getY(i), ws.bottom));
      }
      p.needsUpdate = true;
      var m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x0c1513, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }));
      m.visible = false; world.add(m); bl.bed = m;
    }
  }
  /* ponto de terreno válido mais próximo (prefere terra firme a menos de 40 m da água, senão qualquer célula) */
  function achaTerrenoPerto(x, z) {
    var melhor = null, md = Infinity, melhorT = null, mdT = Infinity;
    (walk.grids || []).forEach(function (g) {
      var st = Math.max(1, Math.floor(g.w / 300));
      for (var iz = 0; iz < g.h; iz += st) for (var ix = 0; ix < g.w; ix += st) {
        if (Number.isNaN(g.H[iz * g.w + ix])) continue;
        var px = g.x0 + ix * g.cell, pz = g.z0 + iz * g.cell, d = Math.hypot(px - x, pz - z);
        if (d < md) { md = d; melhor = [px, pz]; }
        if (d < mdT) { var tt = terrainAt(px, pz); if (tt && waterState(px, pz, tt).wm < 0.3) { mdT = d; melhorT = [px, pz]; } }
      }
    });
    return melhorT || melhor;
  }
  function walkStart(x, z, yaw) {
    if (!state.blocks.length) return;
    if (!walk.grids) buildWalkGrids();
    var t = terrainAt(x, z);
    if (!t) { var pr = achaTerrenoPerto(x, z); if (pr) { x = pr[0]; z = pr[1]; t = terrainAt(x, z); } }
    if (!t) { var c = state.bounds.getCenter(new THREE.Vector3()); x = c.x; z = c.z; t = terrainAt(x, z); }
    if (!t) { var pr2 = achaTerrenoPerto(c ? c.x : x, c ? c.z : z); if (pr2) { x = pr2[0]; z = pr2[1]; t = terrainAt(x, z); } }
    if (!t) { setStatus('Não encontrei terreno para começar a andar.', 'warn'); return; }
    buildBeds(); state.blocks.forEach(function (b) { if (b.bed) b.bed.visible = true; });
    var ws = waterState(x, z, t);
    walk.pos.set(x, Math.max(ws.bottom, ws.wm > 0.5 ? ws.surface - 1.6 : t.h), z);
    walk.vy = 0; walk.yaw = yaw; walk.pitch = -0.1; walk.swim = false; walk.on = true;
    camera.fov = parseFloat($('rFov').value); camera.updateProjectionMatrix();
    skyBg(); sunUpdate();
    controls.enabled = false;
    document.body.classList.add('walking');
    $('walkHud').hidden = false; $('btnWalk').classList.add('on'); $('btnWalk').textContent = 'Sair';
    try { var pr = canvas.requestPointerLock(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
    setStatus('Modo andar: WASD move, mouse olha, Shift corre, Espaço pula, F liga o voo, C desce na água, Esc sai.', 'ok');
    camera.near = 0.1; camera.far = Math.max(state.span * 8, 12000); camera.updateProjectionMatrix();
    dirty = true;
  }
  function toggleFly() {
    if (!walk.on) return;
    walk.fly = !walk.fly;
    if (walk.fly) { walk.swim = false; walk.vy = 0; setStatus('Voo ligado: Espaço sobe, C desce, roda do mouse muda a velocidade, F desliga.', 'ok'); }
    else setStatus('Voo desligado.', 'ok');
    var b = $('btnFly'); if (b) b.classList.toggle('on', walk.fly);
    dirty = true;
  }
  window.addEventListener('wheel', function (e) {
    if (!walk.on || !walk.fly) return;
    walk.flySpeed = Math.max(3, Math.min(600, walk.flySpeed * (e.deltaY < 0 ? 1.2 : 1 / 1.2))); e.preventDefault();
  }, { passive: false });
  function walkStop() {
    if (!walk.on) return;
    walk.on = false; walk.swim = false; walk.fly = false; keys = {};
    if ($('btnFly')) $('btnFly').classList.remove('on');
    controls.enabled = true;
    document.body.classList.remove('walking');
    $('walkHud').hidden = true; $('underwater').hidden = true; $('btnWalk').classList.remove('on'); $('btnWalk').textContent = 'Andar';
    state.blocks.forEach(function (b) { if (b.bed) b.bed.visible = false; });
    mapaAbrir(false); streamTick(performance.now(), true);
    shared.uFogDen.value = 0; shared.uEdgeOn.value = 0; PER.risco = 0; PER.morto = 0; PER.seguro = null; $('perigo').hidden = true; $('desmaio').style.opacity = '0'; $('borda').style.opacity = '0'; if (RING.mesh) RING.mesh.visible = false; if (VEG.grupo) VEG.grupo.visible = false; CEU.lua.visible = false; CEU.sol.visible = false; CEU.estrelas.visible = false; camera.fov = 50; camera.updateProjectionMatrix(); stage.style.background = '';
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    /* volta para a vista de órbita ao redor de onde o jogador estava */
    var tgt = new THREE.Vector3(walk.pos.x, walk.pos.y * state.exag, walk.pos.z);
    controls.target.copy(tgt);
    camera.position.set(tgt.x - Math.sin(walk.yaw) * 80, tgt.y + 60, tgt.z - Math.cos(walk.yaw) * 80);
    controls.update(); lastNear = 0; lastFar = 0; dirty = true;
  }
  function walkBlocked(x, z, fromY, onGround) {
    var t = terrainAt(x, z);
    if (!t) return true;                                   /* fora da área */
    if (!onGround) return false;
    var ws = waterState(x, z, t);
    return ws.bottom - fromY > 1.1;                        /* degrau alto demais */
  }
  function updateWalk(dt) {
    var run = keys.shift ? 1 : 0, sp = 1;
    var s0 = limiteS(walk.pos.x, walk.pos.y, walk.pos.z);
    if (RING.for_ !== walk.grids) buildRing();
    if (VEG.for_ !== walk.grids) buildVeg();
    var bioP = biomaAt(walk.pos.x, walk.pos.z), amb = AMB[bioP] || AMB[6];
    sp = 1 - amb.lento * smooth(0.35, 1, s0);            /* o passo pesa: mato, neve funda, areia, água agitada */
    var fx = -Math.sin(walk.yaw), fz = -Math.cos(walk.yaw), rx = -fz, rz = fx;
    var inF = (keys.w ? 1 : 0) - (keys.s ? 1 : 0), inR = (keys.d ? 1 : 0) - (keys.a ? 1 : 0);
    if (PER.morto > 0) { inF = 0; inR = 0; perigoMorte(dt); }
    var t = terrainAt(walk.pos.x, walk.pos.z), ws = waterState(walk.pos.x, walk.pos.z, t);
    var inWater = ws.wm > 0.5, feetDepth = inWater ? ws.surface - walk.pos.y : 0;
    var sup = !inWater && !walk.fly ? surfAt(t) : null, supA = sup ? sup.a : 0, supN = Math.max(sup ? sup.n : 0, inWater || walk.fly ? 0 : WX.neve * 0.9);
    sp *= 1 - 0.18 * supA - 0.40 * supN;                      /* areia fofa e neve muito fofa pesam o passo */
    walk.sink = (walk.sink || 0) + ((walk.grounded ? 0.07 * supA + 0.30 * supN : 0) - (walk.sink || 0)) * Math.min(1, dt * 4);
    if (walk.fly) walk.swim = false;
    else if (!walk.swim && inWater && feetDepth > 0.9) walk.swim = true;
    else if (walk.swim && (!inWater || (walk.pos.y - ws.bottom < 0.1 && feetDepth < 0.6))) walk.swim = false;

    if (walk.fly) {
      var spf = walk.flySpeed * (run ? 3 : 1) * sp, cpf = Math.cos(walk.pitch), spt = Math.sin(walk.pitch);
      var wx = (fx * cpf * inF + rx * inR) * spf, wz = (fz * cpf * inF + rz * inR) * spf, wy = spt * inF * spf + ((keys.space ? 1 : 0) - (keys.c ? 1 : 0)) * spf * 0.6;
      var fnx = walk.pos.x + wx * dt, fnz = walk.pos.z + wz * dt;
      if (terrainAt(fnx, fnz)) { walk.pos.x = fnx; walk.pos.z = fnz; }
      walk.pos.y += wy * dt;
      var gf = t ? Math.max(t.h, ws.wm > 0.5 ? ws.surface : t.h) : walk.pos.y;
      if (walk.pos.y < gf + 0.3) walk.pos.y = gf + 0.3;        /* não atravessa o chão */
      walk.vy = 0; walk.grounded = false;
    } else if (walk.swim) {
      var speed = (run ? 1.8 : 1.0) * sp, cp = Math.cos(walk.pitch), vx = 0, vz = 0, vyIn = 0;
      vx = (fx * cp * inF + rx * inR) * speed; vz = (fz * cp * inF + rz * inR) * speed;
      vyIn = Math.sin(walk.pitch) * inF * speed + (keys.space ? 2.4 : 0) - (keys.c ? 2.4 : 0);
      var fw = flowAt(t); if (fw) { vx += fw.x; vz += fw.z; }
      var nx = walk.pos.x + vx * dt, nz = walk.pos.z + vz * dt;
      if (!walkBlocked(nx, nz, walk.pos.y, false)) { walk.pos.x = nx; walk.pos.z = nz; }
      var vert = vyIn;
      if (!keys.space && !keys.c && Math.abs(inF) < 0.01) vert += (ws.surface - 1.6 - walk.pos.y) * 1.6;   /* boia até a superfície */
      walk.pos.y += vert * dt; walk.vy = 0;
      walk.pos.y = Math.min(walk.pos.y, ws.surface - 1.3);   /* cabeça no máximo um palmo fora d'água */
      walk.pos.y = Math.max(walk.pos.y, ws.bottom);
    } else {
      var wade = inWater && feetDepth > 0.3 ? 0.6 : 1, speed2 = (run ? 3.0 : 1.4) * sp * wade;   /* 1,4 m/s: passo de uma pessoa */
      var l = Math.hypot(inF, inR) || 1, dx = (fx * inF + rx * inR) / l * speed2 * dt, dz = (fz * inF + rz * inR) / l * speed2 * dt;
      if (inF || inR) {
        var onG = walk.grounded;
        if (!walkBlocked(walk.pos.x + dx, walk.pos.z + dz, walk.pos.y, onG)) { walk.pos.x += dx; walk.pos.z += dz; }
        else if (!walkBlocked(walk.pos.x + dx, walk.pos.z, walk.pos.y, onG)) walk.pos.x += dx;
        else if (!walkBlocked(walk.pos.x, walk.pos.z + dz, walk.pos.y, onG)) walk.pos.z += dz;
      }
      t = terrainAt(walk.pos.x, walk.pos.z); ws = waterState(walk.pos.x, walk.pos.z, t);
      var gnd = t ? ws.bottom : walk.pos.y;
      if (t && !walk.fly && ws.wm < 0.3) { var vv = CENA.viaAt(walk.pos.x, walk.pos.z, walk.pos.y); if (vv) gnd = vv.y !== undefined ? Math.max(gnd, vv.y) : gnd + vv.dy; }
      if (keys.space && walk.grounded && !PER.morto) { walk.vy = 7.2 * (1 - 0.15 * supA - 0.35 * supN); walk.grounded = false; }
      walk.vy -= 22 * dt; walk.pos.y += walk.vy * dt;
      if (walk.pos.y <= gnd) { walk.pos.y = gnd; walk.vy = 0; walk.grounded = true; }
      else walk.grounded = walk.pos.y - gnd < 0.05 && walk.vy <= 0;
    }
    /* sem "parede": árvores e moitas barram o caminho; no fim real do terreno o personagem só desliza ao longo da borda */
    var sx0 = walk.pos.x, sz0 = walk.pos.z;
    if (!walk.fly && (inF || inR)) { var vc = vegColisao(walk.pos.x, walk.pos.z); if (terrainAt(vc[0], vc[1])) { walk.pos.x = vc[0]; walk.pos.z = vc[1]; } }
    if (edgeDist(walk.pos.x, walk.pos.z) < 5) {
      var px0 = walk.pos.x, pz0 = walk.pos.z, gx = edgeDist(px0 + 3, pz0) - edgeDist(px0 - 3, pz0), gz = edgeDist(px0, pz0 + 3) - edgeDist(px0, pz0 - 3), gl = Math.hypot(gx, gz) || 1;
      gx /= gl; gz /= gl;
      var dist0 = edgeDist(px0, pz0), alvo = 5 - dist0;
      if (alvo > 0 && terrainAt(px0 + gx * alvo, pz0 + gz * alvo)) { walk.pos.x = px0 + gx * alvo; walk.pos.z = pz0 + gz * alvo; }   /* encosta e desliza */
    }
    if (walk.fly) { var tt0 = terrainAt(walk.pos.x, walk.pos.z); if (tt0 && walk.pos.y > tt0.h + 150) walk.pos.y = tt0.h + 150; }
    var s1 = limiteS(walk.pos.x, walk.pos.y, walk.pos.z);
    shared.uEdgeOn.value = (state.meta && state.meta.ilha) ? 0 : 1;
    shared.uFogDen.value = WX.fogK / VIS.value + (amb.den / 170 - WX.fogK / VIS.value) * Math.pow(s1, 1.6);
    var dayK = Math.max(0.1, Math.min(1.1, (SKY.fog[0] + SKY.fog[1] + SKY.fog[2]) / 2.4)), mf = s1 * 0.85;
    shared.uFogCol.value.set(SKY.fog[0] + (amb.fog[0] * dayK - SKY.fog[0]) * mf, SKY.fog[1] + (amb.fog[1] * dayK - SKY.fog[1]) * mf, SKY.fog[2] + (amb.fog[2] * dayK - SKY.fog[2]) * mf);
    if (PER.vigBio !== bioP) { PER.vigBio = bioP; $('borda').style.background = 'radial-gradient(ellipse at center, rgba(' + amb.vig + ',0) 35%, rgba(' + amb.vig + ',.6) 100%)'; }
    $('borda').style.opacity = String(Math.min(0.85, s1 * (bioP === BIO.NEVE || bioP === BIO.DESERTO ? 0.95 : 0.6)));
    perigoTick(dt, bioP, s1, inWater);
    if (VEG.grupo) VEG.grupo.visible = !walk.fly || true;
    if (RING.mesh) RING.mesh.visible = !(state.meta && state.meta.ilha);
    t = terrainAt(walk.pos.x, walk.pos.z); ws = waterState(walk.pos.x, walk.pos.z, t);
    var eye = walk.pos.y + EYE;
    camera.rotation.order = 'YXZ'; camera.rotation.set(walk.pitch, walk.yaw, 0);
    camera.position.set(walk.pos.x, walk.pos.y * state.exag + EYE - (walk.sink || 0), walk.pos.z);   /* o terreno pode estar com exagero vertical */
    var under = ws.wm > 0.5 && eye < ws.surface;
    $('underwater').hidden = !under; shared.uUnder.value = under ? 1 : 0;
    if (under) { shared.uFogDen.value = Math.max(shared.uFogDen.value, 0.007); shared.uFogCol.value.set(0.07, 0.27, 0.32); }
    var alt = fix(walk.pos.y, 1) + ' m';
    walk.status = walk.fly ? 'Voando · altura ' + fix(Math.max(0, walk.pos.y - (t ? t.h : 0)), 0) + ' m · ' + fix(walk.flySpeed, 0) + ' m/s · altitude ' + alt : walk.swim ? 'Nadando · profundidade ' + fix(Math.max(0, ws.surface - walk.pos.y), 1) + ' m' : (ws.wm > 0.5 ? 'Na água rasa' : supN > 0.5 ? 'Andando na neve (muito fofa)' : supA > 0.5 ? 'Andando na areia (fofa)' : 'Andando') + ' · altitude ' + alt;
    $('walkInfo').textContent = walk.status;
    dirty = true;
  }
  document.addEventListener('mousemove', function (e) {
    if (!walk.on || document.pointerLockElement !== canvas) return;
    walk.yaw -= e.movementX * 0.0024; walk.pitch = Math.max(-1.5, Math.min(1.5, walk.pitch - e.movementY * 0.0024));
  });
  var lookDrag = null;
  canvas.addEventListener('pointerdown', function (e) { if (walk.on && document.pointerLockElement !== canvas) lookDrag = [e.clientX, e.clientY]; });
  window.addEventListener('pointerup', function () { lookDrag = null; });
  window.addEventListener('pointermove', function (e) {
    if (!walk.on || !lookDrag) return;
    walk.yaw -= (e.clientX - lookDrag[0]) * 0.004; walk.pitch = Math.max(-1.5, Math.min(1.5, walk.pitch - (e.clientY - lookDrag[1]) * 0.004));
    lookDrag = [e.clientX, e.clientY];
  });
  document.addEventListener('pointerlockchange', function () {
    if (document.pointerLockElement === canvas) walk.locked = true;
    else if (walk.locked) { walk.locked = false; walkStop(); }   /* Esc solta o mouse e sai do modo andar */
  });
  window.addEventListener('keydown', function (e) {
    if (!walk.on) return;
    var k = e.key.toLowerCase();
    if (k === ' ') { keys.space = true; e.preventDefault(); }
    else if (k === 'c') keys.c = true;
    else if (k === 'escape') { if (!MAPA.aberto) walkStop(); }
  });
  window.addEventListener('keyup', function (e) { var k = e.key.toLowerCase(); if (k === ' ') delete keys.space; if (k === 'c') delete keys.c; });
  function startWalkFromView() {
    var d = new THREE.Vector3(); camera.getWorldDirection(d);
    var yaw = Math.atan2(-d.x, -d.z);
    if (Math.hypot(d.x, d.z) < 0.2) yaw = 0;
    walkStart(controls.target.x, controls.target.z, yaw);
  }
  $('btnFly').addEventListener('click', toggleFly);
  $('btnWalk').addEventListener('click', function () { walk.on ? walkStop() : startWalkFromView(); });
  canvas.addEventListener('dblclick', function (e) {
    if (walk.on || state.measure) return;
    var hit = pick(e.clientX, e.clientY);
    if (hit) { var d = new THREE.Vector3(); camera.getWorldDirection(d); walkStart(hit.point.x, hit.point.z, Math.hypot(d.x, d.z) < 0.2 ? 0 : Math.atan2(-d.x, -d.z)); }
  });
  window.visualizador = { pos: function () { return POS; }, cena: function () { return CENA; }, fauna: function () { return FAUNA; }, clima: function (k) { mudarClima(k); }, get wx() { return WX; }, get objs() { return ED.objs; }, surfAt: function (x, z) { return surfAt(terrainAt(x, z)); }, qualidade: function (q) { $('selQual').value = q; aplicaQual(q); }, buracos: function () { return repararBuracos(); }, aplanar: function () { return aplanarAgua(); }, get walk() { return walk; }, terrainAt: terrainAt, waterState: waterState, start: walkStart, stop: walkStop, caminho: caminho, viajar: viajarPara, mapa: mapaAbrir, get stream() { return STR; }, get nav() { return NAV; }, streamTick: streamTick, get blocos() { return state.blocks; }, get state() { return state; } };


  /* ---------- Céu dinâmico: clima aleatório e realista (sol, poucas nuvens, nublado, chuva, temporal, neblina), nuvens em movimento e cor do céu opcional ---------- */
  var CLIMAS = {
    ensolarado: { nome: 'Ensolarado', cover: 0.04, dark: 0, rain: 0, fog: 0, trov: 0, w: 1.5 },
    poucas: { nome: 'Poucas nuvens', cover: 0.28, dark: 0.03, rain: 0, fog: 0, trov: 0, w: 1.5 },
    nublado: { nome: 'Nublado', cover: 0.88, dark: 0.45, rain: 0, fog: 0.08, trov: 0, w: 1 },
    chuva: { nome: 'Chuva', cover: 0.95, dark: 0.62, rain: 0.55, fog: 0.22, trov: 0, w: 1 },
    temporal: { nome: 'Temporal', cover: 1, dark: 0.92, rain: 1, fog: 0.3, trov: 1, w: 0.8 },
    neblina: { nome: 'Neblina', cover: 0.6, dark: 0.2, rain: 0, fog: 1, trov: 0, w: 0.7 },
    nevasca: { nome: 'Nevasca', cover: 1, dark: 0.3, rain: 0, snow: 1, fog: 0.8, trov: 0, w: 0.7 }
  };
  var ORDEM_CLIMA = ['ensolarado', 'poucas', 'nublado', 'chuva', 'temporal', 'neblina', 'nevasca'];
  var WX = { estado: 'ensolarado', cover: 0.04, dark: 0, rain: 0, fog: 0, wet: 0, flash: 0, fogK: 1, dur: 180, proximo: 0, vento: 1, relampago: 0, trovao: [],
             snow: 0, neve: 0, custom: false, top: [0.23, 0.47, 0.78], hor: [0.72, 0.82, 0.92], som: true, ultSun: 0 };
  function climasAtivos() {
    var l = ORDEM_CLIMA.filter(function (k) { var e = $('cl_' + k); return e && e.checked; });
    return l.length ? l : ['ensolarado'];
  }
  function sortearClima() {
    var at = climasAtivos(), cur = ORDEM_CLIMA.indexOf(WX.estado);
    if (at.length === 1) return at[0];
    var pesos = at.map(function (k) { return k === WX.estado ? 0 : CLIMAS[k].w * Math.exp(-Math.abs(ORDEM_CLIMA.indexOf(k) - cur) * 0.6); }), tot = pesos.reduce(function (a, b) { return a + b; }, 0), r = Math.random() * tot;
    for (var i = 0; i < at.length; i++) { r -= pesos[i]; if (r <= 0) return at[i]; }
    return at[at.length - 1];
  }
  function mudarClima(k) {
    WX.estado = k; WX.proximo = WX.dur * (0.6 + Math.random() * 0.8);
    var el = $('climaAtual'); if (el) el.textContent = 'Agora: ' + CLIMAS[k].nome + (climasAtivos().length > 1 ? ' (muda sozinho)' : '');
  }
  /* ---------- Lua (com fase) e estrelas, desenhadas no céu em 3D (o relevo as esconde) ---------- */
  var CEU = { cv: document.createElement('canvas'), fase: -9, lua: null, estrelas: null };
  CEU.cv.width = CEU.cv.height = 128;
  var luaTex = new THREE.CanvasTexture(CEU.cv);
  CEU.lua = new THREE.Sprite(new THREE.SpriteMaterial({ map: luaTex, transparent: true, depthWrite: false, fog: false }));
  CEU.lua.visible = false; CEU.lua.renderOrder = -2; scene.add(CEU.lua);
  (function () {
    var c = document.createElement('canvas'); c.width = c.height = 256; var x = c.getContext('2d'), g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.07, 'rgba(255,255,255,1)'); g.addColorStop(0.1, 'rgba(255,250,225,0.9)'); g.addColorStop(0.2, 'rgba(255,235,180,0.45)'); g.addColorStop(0.5, 'rgba(255,220,150,0.12)'); g.addColorStop(1, 'rgba(255,220,150,0)');
    x.fillStyle = g; x.fillRect(0, 0, 256, 256);
    CEU.sol = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    CEU.sol.visible = false; CEU.sol.renderOrder = -2; scene.add(CEU.sol);
  })();
  (function () {
    var n = 1100, p = new Float32Array(n * 3), c = new Float32Array(n * 3);
    for (var i = 0; i < n; i++) {
      var u = Math.random() * 2 - 1, a = Math.random() * 2 * Math.PI, r = Math.sqrt(1 - u * u), b = 0.45 + Math.random() * 0.55;
      p[i * 3] = r * Math.cos(a); p[i * 3 + 1] = u; p[i * 3 + 2] = r * Math.sin(a); c[i * 3] = b; c[i * 3 + 1] = b; c[i * 3 + 2] = b * (0.9 + Math.random() * 0.1);
    }
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    CEU.estrelas = new THREE.Points(g, new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false }));
    CEU.estrelas.visible = false; CEU.estrelas.frustumCulled = false; CEU.estrelas.renderOrder = -3; scene.add(CEU.estrelas);
  })();
  function luaFase(k, elong, lat) {
    var key = Math.round(elong * 100) + (lat < 0 ? 1000 : 0);
    if (key === CEU.fase) return; CEU.fase = key;
    var cv = CEU.cv, ctx = cv.getContext('2d'), N = 128, R = 26, img = ctx.createImageData(N, N), cs = Math.cos(elong), sg = (elong < Math.PI ? 1 : -1) * (lat < 0 ? -1 : 1);
    for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
      var dx = (x - N / 2 + 0.5) / R, dy = (y - N / 2 + 0.5) / R, r2 = dx * dx + dy * dy, o = (y * N + x) * 4, rr = Math.sqrt(r2), al = 0, v = 0;
      if (rr <= 1) {
        var lim = Math.sqrt(1 - dy * dy), lit = Math.min(1, Math.max(0, (sg * dx - cs * lim) * R * 0.5 + 0.5));
        var mare = 0.82 + 0.18 * Math.sin(dx * 5 + Math.sin(dy * 4) * 2) * Math.cos(dy * 3.5 + dx);
        v = (0.06 + 0.94 * lit) * mare * (0.85 + 0.15 * (1 - rr)); al = 1;
        img.data[o] = 255 * v * 0.98; img.data[o + 1] = 255 * v * 0.97; img.data[o + 2] = 255 * v * 0.9; img.data[o + 3] = 255;
      } else {
        var halo = Math.max(0, 1 - (rr - 1) / 2.2); halo = halo * halo * 0.35 * (0.2 + k);
        img.data[o] = 200; img.data[o + 1] = 215; img.data[o + 2] = 255; img.data[o + 3] = 255 * halo;
      }
    }
    ctx.putImageData(img, 0, 0); luaTex.needsUpdate = true; dirty = true;
  }
  function ceuTick() {
    var on = walk.on && TOD.moon, noite = 1 - smooth(-6, 4, TOD.el), D = camera.far * 0.8;
    CEU.estrelas.visible = !!on && noite > 0.02;
    CEU.lua.visible = !!on && TOD.moon.el > -1;
    CEU.sol.visible = !!on && TOD.el > -3;
    if (!on) return;
    var se = TOD.el * Math.PI / 180, q = Math.exp(-Math.pow((TOD.el - 2) / 12, 2));
    CEU.sol.position.set(camera.position.x + D * Math.sin(TOD.az) * Math.cos(se), camera.position.y + D * Math.sin(se), camera.position.z - D * Math.cos(TOD.az) * Math.cos(se));
    CEU.sol.scale.setScalar(D * (0.30 + 0.1 * q));
    CEU.sol.material.color.setRGB(1, 1 - 0.3 * q, 1 - 0.6 * q);
    CEU.sol.material.opacity = smooth(-3, 2, TOD.el) * (1 - 0.92 * Math.min(1, WX.cover * 1.15));
    CEU.estrelas.material.opacity = noite * (1 - 0.7 * TOD.moon.k * smooth(0, 15, TOD.moon.el)) * (1 - Math.min(1, WX.cover * 1.1));
    CEU.estrelas.position.copy(camera.position); CEU.estrelas.scale.setScalar(D);
    CEU.estrelas.rotation.y = -(TOD.hora - 12) * Math.PI / 12; CEU.estrelas.rotation.x = 0.4;
    var m = TOD.moon, e = m.el * Math.PI / 180;
    CEU.lua.position.set(camera.position.x + D * Math.sin(m.az) * Math.cos(e), camera.position.y + D * Math.sin(e), camera.position.z - D * Math.cos(m.az) * Math.cos(e));
    CEU.lua.scale.setScalar(D * 0.12);
    CEU.lua.material.opacity = Math.min(1, 0.35 + noite * 0.65) * (1 - 0.9 * Math.min(1, WX.cover * 1.15));
  }

  /* ---------- Dia e noite: o sol anda sozinho, muda a luz, as cores do céu e as sombras do terreno ---------- */
  var TOD = { hora: 10, auto: true, vel: 24 / 720, el: 40, az: 0, sombraAz: -99, sombraEl: -99, filaSombra: [], ultSombra: 0, ultUi: 0 };
  function smooth(a, b, x) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
  function mixc(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function css(c) { return 'rgb(' + c.map(function (v) { return Math.round(Math.max(0, Math.min(1, v)) * 255); }).join(',') + ')'; }
  var SKY = { fog: [0.7, 0.8, 0.9], top: [0.23, 0.47, 0.78] };
  function sunUpdate() {
    var lat = (state.meta && state.meta.origem && Number(state.meta.origem.latitude)) || -27;
    var d = new Date(), doy = Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5);
    var dec = 23.44 * Math.sin(2 * Math.PI * (doy - 81) / 365) * Math.PI / 180, ph = lat * Math.PI / 180, H = (TOD.hora - 12) * 15 * Math.PI / 180;
    var sinEl = Math.sin(ph) * Math.sin(dec) + Math.cos(ph) * Math.cos(dec) * Math.cos(H), el = Math.asin(Math.max(-1, Math.min(1, sinEl)));
    var cosAz = (Math.sin(dec) - sinEl * Math.sin(ph)) / Math.max(1e-6, Math.cos(el) * Math.cos(ph)), az = Math.acos(Math.max(-1, Math.min(1, cosAz)));
    if (H > 0) az = 2 * Math.PI - az;
    var elDeg = el * 180 / Math.PI;
    TOD.el = elDeg; TOD.az = az;
    var dia = smooth(-6, 8, elDeg), quente = Math.exp(-Math.pow((elDeg - 3) / 9, 2));
    /* luz: sol de dia; lua (fixa e fraca) à noite */
    /* lua: fase pela data (lua nova de referência 2000-01-06 18:14 UTC), posição pelo ângulo horário */
    var jd = d.getTime() / 864e5 + 2440587.5 + (d.getTimezoneOffset() ? 0 : 0), idade = (((jd - 2451550.26) % 29.530588) + 29.530588) % 29.530588, elong = 2 * Math.PI * idade / 29.530588;
    var Hm = H - elong, decM = 23.44 * Math.sin(2 * Math.PI * (doy - 81) / 365 + elong) * Math.PI / 180;
    var sinM = Math.sin(ph) * Math.sin(decM) + Math.cos(ph) * Math.cos(decM) * Math.cos(Hm), mEl = Math.asin(Math.max(-1, Math.min(1, sinM)));
    var cosM = (Math.sin(decM) - sinM * Math.sin(ph)) / Math.max(1e-6, Math.cos(mEl) * Math.cos(ph)), mAz = Math.acos(Math.max(-1, Math.min(1, cosM)));
    if (Math.sin(Hm) > 0) mAz = 2 * Math.PI - mAz;
    var mDeg = mEl * 180 / Math.PI, brilho = (1 - Math.cos(elong)) / 2, luaAlta = smooth(0, 12, mDeg);
    TOD.moon = { el: mDeg, az: mAz, k: brilho, elong: elong, idade: idade };
    var useMoon = elDeg <= 0 && mDeg > 2;
    var Ln = elDeg > 0 ? el : useMoon ? mEl : 35 * Math.PI / 180, Laz = elDeg > 0 ? az : useMoon ? mAz : az + Math.PI;
    var noite = 1 - dia;
    TOD.sEl = elDeg > 1 ? elDeg : (elDeg < -3 && mDeg > 2 ? mDeg : -99); TOD.sAz = elDeg > 1 ? az : mAz;
    lightWorld.set(Math.sin(Laz) * Math.cos(Ln), Math.sin(Ln), -Math.cos(Laz) * Math.cos(Ln));
    shared.uSunW.value.copy(lightWorld);
    shared.uFlat.value = Math.max(Math.sin(Ln), 0.03);
    shared.uShade.value = (0.35 + 0.15 * (1 - Math.min(1, Math.max(0, Math.sin(Ln))))) * (1 - 0.5 * WX.cover);
    var luz = mixc([0.55, 0.62, 0.95], mixc([1, 0.97, 0.93], [1, 0.70, 0.46], quente * 0.85), dia);
    var br = (0.3 + 0.28 * brilho * luaAlta) * noite + dia;
    var wk = (1 - 0.45 * WX.dark - 0.15 * WX.cover) * (1 + WX.flash * 0.8) * (1 - 0.18 * WX.wet), cz = 0.9 * WX.cover;
    luz = mixc(luz, [0.8, 0.84, 0.9], cz * dia);
    br *= wk;
    shared.uTint.value.set(luz[0] * br, luz[1] * br, luz[2] * br);
    shared.uShK.value = (0.5 * dia + 0.4 * brilho * luaAlta * noite) * (1 - 0.92 * Math.min(1, WX.cover * 1.1));
    var hor = mixc(mixc([0.04, 0.07, 0.15], [0.72, 0.82, 0.92], dia), [0.96, 0.62, 0.42], quente * 0.8 * dia), top = mixc([0.01, 0.02, 0.07], [0.23, 0.47, 0.78], dia);
    if (WX.custom) { var cd = 0.06 + 0.94 * dia; hor = mixc(mixc([0, 0, 0], WX.hor, cd), [0.96, 0.62, 0.42], quente * 0.25 * dia); top = mixc([0, 0, 0], WX.top, cd); }
    var gz = mixc([0.55, 0.58, 0.62], [0.12, 0.13, 0.16], WX.dark), gk = Math.min(1, WX.cover * 0.85), gb = 0.15 + 0.85 * dia;
    hor = mixc(hor, [gz[0] * gb, gz[1] * gb, gz[2] * gb], gk * (WX.custom ? 0.5 : 1)); top = mixc(top, [gz[0] * gb * 0.9, gz[1] * gb * 0.9, gz[2] * gb * 0.95], gk * (WX.custom ? 0.5 : 1));
    SKY.fog = hor; SKY.top = top;
    if (CENA) CENA.noite(smooth(0.1, 0.7, noite));
    luaFase(brilho, elong, lat);
    var h = Math.floor(TOD.hora), m = Math.floor((TOD.hora - h) * 60);
    $('vHora').textContent = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ' · ' + (elDeg > 8 ? 'dia' : elDeg > -6 ? (TOD.hora < 12 ? 'amanhecer' : 'entardecer') : 'noite' + (mDeg > 0 ? ' · lua ' + Math.round(brilho * 100) + '%' : ' · sem lua'));
    if (walk.on) skyBg();
    /* sombras do terreno: refaz quando o sol andou o bastante */
    if (TOD.sEl > 1 && (Math.abs(TOD.sEl - TOD.sombraEl) > 0.6 || Math.abs(TOD.sAz - TOD.sombraAz) > 0.01)) {
      TOD.sombraEl = TOD.sEl; TOD.sombraAz = TOD.sAz;
      if (state.blocks.length && !walk.grids) buildWalkGrids();
      TOD.filaSombra = (walk.grids || []).slice();
    }
    state.blocks.forEach(function (b) { if (b.mesh.material.uniforms) b.mesh.material.uniforms.uHasShadow.value = TOD.sEl > 1 && b.sombraTex ? 1 : 0; });
    dirty = true;
  }
  function skyBg() { stage.style.background = 'linear-gradient(' + css(SKY.top) + ' 0%, ' + css(SKY.fog) + ' 52%, ' + css(SKY.fog) + ' 100%)'; }
  function alturaGrade(g, x, z) {
    var fx = (x - g.x0) / g.cell, fz = (z - g.z0) / g.cell;
    if (fx < 0 || fz < 0) return NaN;
    var ix = Math.min(g.w - 1, Math.floor(fx)), iz = Math.min(g.h - 1, Math.floor(fz)); return g.H[iz * g.w + ix];
  }
  function calcularSombra(g) {
    var nx = Math.min(256, g.w), nz = Math.min(256, g.h), dat = new Float32Array(nx * nz);
    var ux = Math.sin(TOD.sAz), uz = -Math.cos(TOD.sAz), tg = Math.tan(TOD.sEl * Math.PI / 180), step = Math.max(g.cell * 1.5, 4), maxD = 800;
    var sx = g.x1 - g.x0, sz = g.z1 - g.z0;
    for (var j = 0; j < nz; j++) for (var i = 0; i < nx; i++) {
      var x = g.x0 + (i + 0.5) / nx * sx, z = g.z0 + (j + 0.5) / nz * sz, h0 = alturaGrade(g, x, z), lit = 1;
      if (!Number.isNaN(h0)) {
        for (var dd = step; dd < maxD; dd += step) {
          var px = x + ux * dd, pz = z + uz * dd;
          if (px < g.x0 || px > g.x1 || pz < g.z0 || pz > g.z1) break;
          var hh = alturaGrade(g, px, pz);
          if (Number.isNaN(hh)) continue;
          /* sombra suave: quanto mais longe do que faz sombra, mais larga a penumbra */
          var v = (h0 + dd * tg - hh) / (0.06 * dd + 2.5) * 0.5 + 0.5;
          if (v < lit) { lit = v < 0 ? 0 : v; if (lit <= 0) break; }
        }
      }
      dat[j * nx + i] = lit;
    }
    /* alisa 2 vezes (média 3x3) e converte para 8 bits */
    var tmp = new Float32Array(nx * nz);
    for (var pass = 0; pass < 2; pass++) {
      for (j = 0; j < nz; j++) for (i = 0; i < nx; i++) {
        var sum = 0, c = 0;
        for (var dj = -1; dj <= 1; dj++) for (var di = -1; di <= 1; di++) { var a2 = i + di, b2 = j + dj; if (a2 >= 0 && b2 >= 0 && a2 < nx && b2 < nz) { sum += dat[b2 * nx + a2]; c++; } }
        tmp[j * nx + i] = sum / c;
      }
      dat.set(tmp);
    }
    var out = new Uint8Array(nx * nz);
    for (var q = 0; q < out.length; q++) { var t = Math.min(1, Math.max(0, dat[q])); out[q] = Math.round(255 * t * t * (3 - 2 * t)); }
    var bl = g.block, tex = bl.sombraTex;
    if (!tex || tex.image.width !== nx || tex.image.height !== nz) {
      if (tex) tex.dispose();
      tex = new THREE.DataTexture(out, nx, nz, THREE.RedFormat, THREE.UnsignedByteType);
      tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.generateMipmaps = false;
      bl.sombraTex = tex;
    } else tex.image.data.set(out);
    tex.needsUpdate = true;
    var u = bl.mesh.material.uniforms; u.uShadow.value = tex; u.uBox.value.set(g.x0, g.z0, sx, sz); u.uHasShadow.value = TOD.sEl > 1 ? 1 : 0;
  }
  function sombraTick() {
    if (!TOD.filaSombra.length) return;
    var t0 = performance.now(); calcularSombra(TOD.filaSombra.shift()); TOD.ultSombra = t0; dirty = true;
  }
  function sunTick(dt) {
    if (TOD.auto && TOD.vel > 0) {
      TOD.hora = (TOD.hora + TOD.vel * dt) % 24;
      if (performance.now() - TOD.ultUi > 250) { TOD.ultUi = performance.now(); $('rHora').value = TOD.hora; }
      sunUpdate();
    }
    sombraTick();
  }
  $('rFov').addEventListener('input', function (e) { var v = parseFloat(e.target.value); $('vFov').textContent = v + '°'; if (walk.on) { camera.fov = v; camera.updateProjectionMatrix(); dirty = true; } });
  $('rVis').addEventListener('input', function (e) { VIS.value = parseFloat(e.target.value); $('vVis').textContent = VIS.value >= 1000 ? (VIS.value / 1000).toFixed(1).replace('.', ',') + ' km' : VIS.value + ' m'; dirty = true; });
  $('selBioma').addEventListener('change', function (e) {
    VEG.forcar = parseInt(e.target.value, 10) || 0; RING.for_ = null; VEG.for_ = null; PER.vigBio = -1;
    if (VEG.forcar) $('limiteInfo').textContent = 'Limite escolhido manualmente: ' + BIO_NOME[VEG.forcar] + '.';
  });
  $('rHora').addEventListener('input', function (e) { TOD.hora = parseFloat(e.target.value); sunUpdate(); });
  $('selVel').addEventListener('change', function (e) { var v = parseFloat(e.target.value); TOD.vel = v; TOD.auto = v > 0; });
  sunUpdate();

  /* cúpula do céu: gradiente + nuvens procedurais */
  var DOMO = (function () {
    var mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, depthTest: false,
      uniforms: { uTop: { value: new THREE.Vector3() }, uHor: { value: new THREE.Vector3() }, uCover: { value: 0 }, uDark: { value: 0 }, uTime: { value: 0 }, uSun: { value: new THREE.Vector3(0, 1, 0) }, uTint: shared.uTint, uFlash: { value: 0 }, uVento: { value: 1 } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position,1.0); }',
      fragmentShader: [
        'precision highp float; varying vec3 vD; uniform vec3 uTop,uHor,uSun,uTint; uniform float uCover,uDark,uTime,uFlash,uVento;',
        'float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }',
        'float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }',
        'float fbm(vec2 p){ float a=0.5,s=0.0; for(int i=0;i<5;i++){ s+=a*n(p); p=p*2.03+vec2(17.3,9.1); a*=0.5; } return s; }',
        'void main(){',
        '  vec3 d = normalize(vD); float y = max(d.y, 0.0);',
        '  vec3 sky = mix(uHor, uTop, pow(y, 0.55));',
        '  float k = 1.0 / (y + 0.16);',
        '  vec2 uv = d.xz * k * 0.9 + vec2(uTime * 0.0022 * uVento, uTime * 0.0009 * uVento);',
        '  float dens = fbm(uv * 1.4);',
        '  float thr = 1.0 - uCover * 1.12;',
        '  float c = smoothstep(thr, thr + 0.22, dens);',
        '  float dens2 = fbm(uv * 1.4 + uSun.xz * 0.07);',
        '  float luz = clamp(0.62 + (dens - dens2) * 2.6, 0.4, 1.15);',
        '  vec3 branco = vec3(1.0, 0.99, 0.97), cinza = vec3(0.30, 0.32, 0.36);',
        '  vec3 cc = mix(branco, cinza, uDark) * luz * (uTint * 0.9 + 0.1);',
        '  cc = mix(cc, vec3(0.95, 0.97, 1.0) * 0.55, 0.0);',
        '  c *= smoothstep(0.0, 0.22, d.y + 0.02) * 0.96;',
        '  vec3 col = mix(sky, cc, c);',
        '  col += vec3(0.75, 0.8, 1.0) * uFlash * (0.4 + 0.8 * c);',
        '  gl_FragColor = vec4(col, 1.0);',
        '}'].join('\n')
    });
    var m = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat); m.frustumCulled = false; m.renderOrder = -10; m.visible = false; scene.add(m);
    return m;
  })();
  /* chuva: riscos que caem em volta da câmera */
  var CHUVA = (function () {
    var n = 3500, pos = new Float32Array(n * 2 * 3), fim = new Float32Array(n * 2), rnd = new Float32Array(n * 2);
    for (var i = 0; i < n; i++) {
      var x = Math.random(), y = Math.random(), z = Math.random(), r = Math.random();
      for (var e = 0; e < 2; e++) { var k = i * 2 + e; pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z; fim[k] = e; rnd[k] = r; }
    }
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aEnd', new THREE.BufferAttribute(fim, 1)); g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 1));
    var mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uRain: { value: 0 }, uCam: { value: new THREE.Vector3() }, uWind: { value: new THREE.Vector2(0.5, 0.2) }, uCor: { value: new THREE.Vector3(0.75, 0.8, 0.88) } },
      vertexShader: 'attribute float aEnd; attribute float aRnd; uniform float uTime,uRain; uniform vec3 uCam; uniform vec2 uWind; varying float vA; void main(){ vec3 box=vec3(70.,40.,70.); float q=fract(position.y - uTime*(16.0+aRnd*5.0)/box.y); vec2 xz=fract(position.xz - uCam.xz/box.xz); vec3 w=vec3(uCam.x+(xz.x-0.5)*box.x, uCam.y+(q-0.5)*box.y, uCam.z+(xz.y-0.5)*box.z); w.xz += uWind*(q-0.5)*-5.0; if(aEnd>0.5){ w.y += 1.1; w.xz -= uWind*0.18; } vA = step(aRnd, uRain)*(0.18+0.22*aEnd); gl_Position = projectionMatrix*viewMatrix*vec4(w,1.0); }',
      fragmentShader: 'precision highp float; uniform vec3 uCor; varying float vA; void main(){ if(vA<0.01) discard; gl_FragColor=vec4(uCor, vA); }'
    });
    var l = new THREE.LineSegments(g, mat); l.frustumCulled = false; l.visible = false; l.renderOrder = 5; scene.add(l); return l;
  })();

  var NEVE = (function () {
    var n = 7000, pos = new Float32Array(n * 3), rnd = new Float32Array(n);
    for (var i = 0; i < n; i++) { pos[i * 3] = Math.random(); pos[i * 3 + 1] = Math.random(); pos[i * 3 + 2] = Math.random(); rnd[i] = Math.random(); }
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 1));
    var mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uTime: { value: 0 }, uSnow: { value: 0 }, uCam: { value: new THREE.Vector3() }, uPx: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
      vertexShader: 'attribute float aRnd; uniform float uTime,uSnow,uPx; uniform vec3 uCam; varying float vA; void main(){ vec3 box=vec3(60.,36.,60.); float y=fract(position.y-uTime*(1.6+aRnd*1.8)/box.y); vec2 xz=fract(position.xz-uCam.xz/box.xz); vec3 p=vec3(xz.x*box.x,y*box.y,xz.y*box.z)-vec3(box.x/2.,0.,box.z/2.); p.x+=sin(uTime*0.9+aRnd*40.0+y*9.0)*1.4+uTime*0.0; p.z+=cos(uTime*0.7+aRnd*30.0+y*7.0)*1.1; vec3 w=vec3(uCam.x,uCam.y-box.y*0.35,uCam.z)+p; vec4 mv=viewMatrix*vec4(w,1.0); float d=-mv.z; vA=(aRnd<uSnow*1.0?1.0:0.0)*smoothstep(0.4,3.0,d)*(1.0-smoothstep(30.0,58.0,d))*0.85; gl_PointSize=(1.6+aRnd*2.4)*uPx*clamp(28.0/max(d,1.0),0.8,3.5); gl_Position=projectionMatrix*mv; }',
      fragmentShader: 'precision highp float; varying float vA; void main(){ vec2 c=gl_PointCoord-0.5; float a=vA*smoothstep(0.5,0.1,length(c)); if(a<0.01) discard; gl_FragColor=vec4(0.96,0.97,1.0,a); }'
    });
    var l = new THREE.Points(g, mat); l.frustumCulled = false; l.visible = false; l.renderOrder = 6; scene.add(l); return l;
  })();
  function under_() { return !$('underwater').hidden; }
  /* sons do clima (chuva e trovão), feitos na hora com ruído */
  var AUD = { ctx: null, chuva: null, ganho: null };
  function audioIniciar() {
    if (AUD.ctx || !WX.som) return;
    try {
      var C = window.AudioContext || window.webkitAudioContext; if (!C) return;
      var ctx = new C(), len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      var src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      var f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2600; f.Q.value = 0.35;
      var gn = ctx.createGain(); gn.gain.value = 0; src.connect(f); f.connect(gn); gn.connect(ctx.destination); src.start();
      AUD.ctx = ctx; AUD.ganho = gn; AUD.buf = buf;
    } catch (e) { AUD.ctx = null; }
  }
  function trovao(forca) {
    if (!AUD.ctx || !WX.som) return;
    try {
      var ctx = AUD.ctx, s = ctx.createBufferSource(); s.buffer = AUD.buf; s.loop = true;
      var f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 160; var g = ctx.createGain(), t = ctx.currentTime;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.7 * forca, t + 0.15); g.gain.exponentialRampToValueAtTime(0.001, t + 3.2);
      s.connect(f); f.connect(g); g.connect(ctx.destination); s.start(t); s.stop(t + 3.4);
    } catch (e) {}
  }
  function climaTick(dt) {
    var alvo = CLIMAS[WX.estado], a = 1 - Math.exp(-dt / 9), mudou = false;
    ['cover', 'dark', 'rain', 'fog', 'snow'].forEach(function (k) { var v = WX[k] + ((alvo[k] || 0) - WX[k]) * a; if (Math.abs(v - WX[k]) > 1e-4) mudou = true; WX[k] = v; });
    WX.wet += (Math.min(1, WX.rain * 1.6) - WX.wet) * (1 - Math.exp(-dt / (WX.rain > 0.05 ? 12 : 60)));
    WX.fogK = 1 + 7 * WX.fog + 1.4 * WX.rain;
    /* a neve se acumula no chão durante a nevasca (~2,5 min até cobrir tudo) e derrete devagar depois */
    if (WX.snow > 0.3) WX.neve = Math.min(1, WX.neve + dt / 150 * WX.snow); else WX.neve = Math.max(0, WX.neve - dt / (WX.rain > 0.1 ? 60 : 500));
    if (Math.abs(shared.uSnowG.value - WX.neve) > 1e-4) { shared.uSnowG.value = WX.neve; dirty = true; }
    NEVE.visible = WX.snow > 0.03 && !under_(); if (NEVE.visible) { var nu = NEVE.material.uniforms; nu.uTime.value = performance.now() / 1000; nu.uSnow.value = Math.min(1, WX.snow); nu.uCam.value.copy(camera.position); dirty = true; }
    /* próximo clima */
    WX.proximo -= dt; if (WX.proximo <= 0) mudarClima(sortearClima());
    /* relâmpagos no temporal */
    var fl = WX.flash; WX.flash = Math.max(0, WX.flash - dt * 3.2);
    if (WX.rain > 0.7 && alvo.trov) {
      WX.relampago -= dt;
      if (WX.relampago <= 0) { WX.relampago = 4 + Math.random() * 12; WX.flash = 0.9; WX.trovao.push(0.4 + Math.random() * 2.6); }
    }
    for (var i = WX.trovao.length - 1; i >= 0; i--) { WX.trovao[i] -= dt; if (WX.trovao[i] <= 0) { WX.trovao.splice(i, 1); trovao(0.6 + Math.random() * 0.4); } }
    if (mudou || fl !== WX.flash) { var agora = performance.now(); if (agora - WX.ultSun > 120 || WX.flash > 0 || fl > 0) { WX.ultSun = agora; sunUpdate(); } }
    var on = walk.on;
    DOMO.visible = on; CHUVA.visible = on && WX.rain > 0.03;
    if (!on) { if (AUD.ganho) AUD.ganho.gain.value = 0; return; }
    audioIniciar();
    var D = camera.far * 0.7, u = DOMO.material.uniforms;
    DOMO.position.copy(camera.position); DOMO.scale.setScalar(D);
    u.uTop.value.set(SKY.top[0], SKY.top[1], SKY.top[2]); u.uHor.value.set(SKY.fog[0], SKY.fog[1], SKY.fog[2]);
    u.uCover.value = WX.cover; u.uDark.value = WX.dark; u.uTime.value = performance.now() / 1000; u.uSun.value.copy(lightWorld); u.uFlash.value = WX.flash; u.uVento.value = 1 + 1.2 * WX.rain;
    if (CHUVA.visible) {
      var cu = CHUVA.material.uniforms; cu.uTime.value = performance.now() / 1000; cu.uRain.value = Math.min(1, WX.rain); cu.uCam.value.copy(camera.position);
      var luzC = Math.max(0.25, (shared.uTint.value.x + shared.uTint.value.y + shared.uTint.value.z) / 3); cu.uCor.value.set(0.8 * luzC + 0.1, 0.85 * luzC + 0.1, 0.92 * luzC + 0.1);
      cu.uWind.value.set(0.3 + 0.9 * WX.rain, 0.15);
    }
    if (AUD.ganho) AUD.ganho.gain.value = WX.som ? Math.min(0.22, Math.max(WX.rain * 0.2, WX.snow * 0.07)) * (walk.swim ? 0.4 : 1) : 0;
  }
  ORDEM_CLIMA.forEach(function (k) { var e = $('cl_' + k); if (e) e.addEventListener('change', function () { if (!climasAtivos().includes(WX.estado)) mudarClima(sortearClima()); else mudarClima(WX.estado); }); });
  $('selDuracao').addEventListener('change', function (e) { WX.dur = parseFloat(e.target.value); WX.proximo = Math.min(WX.proximo, WX.dur); });
  $('btnClima').addEventListener('click', function () { mudarClima(sortearClima()); });
  $('chkSomClima').addEventListener('change', function (e) { WX.som = e.target.checked; if (WX.som) audioIniciar(); });
  function hexRgb(h) { return [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]; }
  function ceuCor() { WX.custom = $('selCeu').value === 'custom'; WX.top = hexRgb($('cCeuTopo').value); WX.hor = hexRgb($('cCeuHor').value); $('corCeu').hidden = !WX.custom; sunUpdate(); }
  ['selCeu', 'cCeuTopo', 'cCeuHor'].forEach(function (id) { $(id).addEventListener('input', ceuCor); });
  mudarClima(climasAtivos().includes('ensolarado') ? 'ensolarado' : climasAtivos()[0]);


  /* ---------- Limite que não parece limite: névoa que fecha, passo que pesa e um empurrão suave para dentro ---------- */
  var EDGE = { grid: null, for_: null };
  function buildEdge() {
    var gs = walk.grids, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    gs.forEach(function (g) { x0 = Math.min(x0, g.x0); z0 = Math.min(z0, g.z0); x1 = Math.max(x1, g.x1); z1 = Math.max(z1, g.z1); });
    var span0 = Math.max(x1 - x0, z1 - z0), N = Math.min(640, Math.max(200, Math.ceil(span0 / 8) + 2)), cs = span0 / (N - 2), w = Math.ceil((x1 - x0) / cs) + 3, h = Math.ceil((z1 - z0) / cs) + 3;
    var D = new Float32Array(w * h), INF = 1e9;
    for (var j = 0; j < h; j++) for (var i = 0; i < w; i++) {
      var inside = i > 0 && j > 0 && i < w - 1 && j < h - 1 && !!terrainAt(x0 + (i - 1 + 0.5) * cs, z0 + (j - 1 + 0.5) * cs);
      D[j * w + i] = inside ? INF : 0;
    }
    /* fechamento morfológico: frestas finas entre blocos não viram borda; só o contorno externo da área total fica */
    (function () {
      var pas = Math.max(1, Math.min(4, Math.round(24 / cs)));
      for (var r = 0; r < pas; r++) {
        var T = D.slice(); for (var q = 1; q < h - 1; q++) for (var p = 1; p < w - 1; p++) { var m = q * w + p; if (!D[m] && (D[m - 1] || D[m + 1] || D[m - w] || D[m + w] || D[m - w - 1] || D[m - w + 1] || D[m + w - 1] || D[m + w + 1])) T[m] = 1e9; }
        D.set(T);
      }
      for (var r2 = 0; r2 < pas; r2++) {
        var U = D.slice(); for (var q2 = 1; q2 < h - 1; q2++) for (var p2 = 1; p2 < w - 1; p2++) { var m2 = q2 * w + p2; if (D[m2] && (!D[m2 - 1] || !D[m2 + 1] || !D[m2 - w] || !D[m2 + w])) U[m2] = 0; }
        D.set(U);
      }
    })();
    var a = 1, b = 1.4142;
    for (j = 1; j < h; j++) for (i = 1; i < w - 1; i++) { var k = j * w + i; D[k] = Math.min(D[k], D[k - 1] + a, D[k - w] + a, D[k - w - 1] + b, D[k - w + 1] + b); }
    for (j = h - 2; j >= 0; j--) for (i = w - 2; i > 0; i--) { k = j * w + i; D[k] = Math.min(D[k], D[k + 1] + a, D[k + w] + a, D[k + w + 1] + b, D[k + w - 1] + b); }
    var mx = 0; for (k = 0; k < D.length; k++) { D[k] *= cs; if (D[k] < INF * cs && D[k] > mx) mx = D[k]; }
    EDGE.grid = { x0: x0 - cs, z0: z0 - cs, cs: cs, w: w, h: h, D: D };
    EDGE.margem = Math.max(25, Math.min(90, 0.08 * Math.max(x1 - x0, z1 - z0), 0.3 * mx));
    EDGE.for_ = gs;
    /* mapa de distância à borda para a neblina de transição (o terreno vai esmaecendo até a borda e o terreno de fundo continua dali) */
    EDGE.haze = Math.max(60, EDGE.margem * 1.6);
    var tex8 = new Uint8Array(w * h);
    for (k = 0; k < D.length; k++) tex8[k] = Math.round(255 * Math.min(1, D[k] / EDGE.haze));
    if (EDGE.tex) EDGE.tex.dispose();
    EDGE.tex = new THREE.DataTexture(tex8, w, h, THREE.RedFormat, THREE.UnsignedByteType);
    EDGE.tex.minFilter = EDGE.tex.magFilter = THREE.LinearFilter; EDGE.tex.wrapS = EDGE.tex.wrapT = THREE.ClampToEdgeWrapping; EDGE.tex.generateMipmaps = false; EDGE.tex.needsUpdate = true;
    shared.uEdgeTex.value = EDGE.tex; shared.uEdgeBox.value.set(EDGE.grid.x0, EDGE.grid.z0, w * cs, h * cs);
  }
  function edgeDist(x, z) {
    var g = EDGE.grid, fx = (x - g.x0) / g.cs - 0.5, fz = (z - g.z0) / g.cs - 0.5;
    var ix = Math.max(0, Math.min(g.w - 2, Math.floor(fx))), iz = Math.max(0, Math.min(g.h - 2, Math.floor(fz))), tx = Math.min(1, Math.max(0, fx - ix)), tz = Math.min(1, Math.max(0, fz - iz));
    var k = iz * g.w + ix, D = g.D;
    return (D[k] * (1 - tx) + D[k + 1] * tx) * (1 - tz) + (D[k + g.w] * (1 - tx) + D[k + g.w + 1] * tx) * tz;
  }
  /* 0 = bem dentro, 1 = no limite (ou no teto de voo) */
  function limiteS(x, y, z) {
    if (EDGE.for_ !== walk.grids) buildEdge();
    var s = 1 - Math.min(1, Math.max(0, edgeDist(x, z) / EDGE.margem));
    var t = terrainAt(x, z), alt = t ? y - t.h : 0, teto = smooth(70, 130, alt);
    return Math.max(s, teto);
  }




  /* ---------- Limites naturais por tipo de terreno ----------
     O sistema reconhece o tipo de terreno em cada trecho da borda (imagem, relevo e água) e cria um limite que existe
     naquele lugar: floresta fechada, paredão de pedras, nevasca com montes de neve, dunas e tempestade de areia,
     cerca-viva com eucaliptos no campo, e mar aberto onde há água (cansaço, afogamento e retorno à margem). */
  var BIO = { AGUA: 1, NEVE: 2, MONTANHA: 3, DESERTO: 4, FLORESTA: 5, CAMPO: 6 };
  var BIO_NOME = ['', 'Mar, rio ou lago', 'Neve', 'Montanha', 'Deserto', 'Floresta', 'Campo aberto'];
  /* ambiente: cor da névoa, força da névoa, lentidão do passo, cor da vinheta, risco (o que acontece se insistir) */
  var AMB = [
    null,
    { fog: [0.52, 0.64, 0.78], den: 1.0, lento: 0.5, vig: '20,60,100', risco: 'agua', tx: 'Você está ficando sem fôlego, volte para a margem' },
    { fog: [0.93, 0.95, 0.98], den: 1.9, lento: 0.7, vig: '240,246,252', risco: 'frio', tx: 'Nevasca forte: você está congelando, volte' },
    { fog: [0.62, 0.65, 0.70], den: 1.2, lento: 0.5, vig: '70,72,78', risco: null, tx: '' },
    { fog: [0.86, 0.70, 0.47], den: 1.6, lento: 0.7, vig: '214,170,100', risco: 'calor', tx: 'Tempestade de areia e calor: volte antes de desmaiar' },
    { fog: [0.50, 0.60, 0.52], den: 1.0, lento: 0.6, vig: '8,24,12', risco: null, tx: '' },
    { fog: [0.80, 0.84, 0.88], den: 1.0, lento: 0.5, vig: '120,130,120', risco: null, tx: '' }
  ];
  var VEG = { grupo: null, for_: null, hash: new Map(), banda: 34, bio: null, forcar: 0, comp: '' };

  /* --- reconhecimento do tipo de terreno --- */
  function amostraCor(x, z, raio) {
    var B = RING.box, cw = RING.cw, ch = RING.ch, mpp = B[2] / cw, r = Math.max(2, Math.min(32, Math.round(raio / mpp)));
    var px = Math.floor((x - B[0]) / B[2] * cw), py = Math.floor((z - B[1]) / B[3] * ch), st = Math.max(1, Math.floor(r / 6)), d = RING.pix;
    var c = { neve: 0, areia: 0, verde: 0, escuro: 0, cinza: 0, lum: 0 }, n = 0;
    for (var dy = -r; dy <= r; dy += st) for (var dx = -r; dx <= r; dx += st) {
      var ix = Math.max(0, Math.min(cw - 1, px + dx)), iy = Math.max(0, Math.min(ch - 1, py + dy)), o = (iy * cw + ix) * 4, R = d[o], G = d[o + 1], Bl = d[o + 2];
      var mx = Math.max(R, G, Bl), mn = Math.min(R, G, Bl), lum = 0.299 * R + 0.587 * G + 0.114 * Bl; n++; c.lum += lum;
      if (lum > 185 && mx - mn < 35) c.neve++;
      if (R >= G && G >= Bl && R - Bl > 25 && R - Bl < 115 && lum > 105 && lum < 235) c.areia++;
      if (G > R + 4 && G > Bl + 4) { c.verde++; if (lum < 100) c.escuro++; }
      if (mx - mn < 28 && lum > 60 && lum < 185) c.cinza++;
    }
    for (var k in c) if (k !== 'lum') c[k] /= n; c.lum /= n;
    return c;
  }
  function declMedio(x, z) {
    var s = 0, c = 0, o = [[8, 0], [0, 8]];
    for (var i = 0; i < 2; i++) { var a = terrainAt(x + o[i][0], z + o[i][1]), b = terrainAt(x - o[i][0], z - o[i][1]); if (a && b) { s += Math.abs(a.h - b.h) / 16; c++; } }
    return c ? s / c : 0;
  }
  function bioLocal(x, z) {
    var t = terrainAt(x, z); if (!t) return 0;
    if (waterState(x, z, t).wm > 0.5) return BIO.AGUA;
    var ag = 0, o = [[14, 0], [-14, 0], [0, 14], [0, -14]];
    for (var i = 0; i < 4; i++) { var q = terrainAt(x + o[i][0], z + o[i][1]); if (q && waterState(x + o[i][0], z + o[i][1], q).wm > 0.5) ag++; }
    if (ag >= 3) return BIO.AGUA;
    var c = amostraCor(x, z, 30), sl = declMedio(x, z);
    if (c.neve > 0.4) return BIO.NEVE;
    if (sl > 0.42 || (c.cinza > 0.5 && sl > 0.25)) return BIO.MONTANHA;
    if (c.areia > 0.45 && c.verde < 0.2) return BIO.DESERTO;
    if (c.escuro > 0.4 || (c.verde > 0.55 && c.lum < 105)) return BIO.FLORESTA;
    return BIO.CAMPO;
  }
  function calcularBiomas() {
    var g = EDGE.grid, w = g.w, h = g.h, bio = new Uint8Array(w * h), i, j, k, banda = VEG.banda;
    for (j = 1; j < h - 1; j++) for (i = 1; i < w - 1; i++) { k = j * w + i; var d = g.D[k]; if (d > 0 && d <= banda + g.cs * 2) bio[k] = bioLocal(g.x0 + (i + 0.5) * g.cs, g.z0 + (j + 0.5) * g.cs); }
    for (var pass = 0; pass < 2; pass++) {          /* maioria 3x3: tira manchas isoladas */
      var novo = bio.slice();
      for (j = 1; j < h - 1; j++) for (i = 1; i < w - 1; i++) {
        k = j * w + i; if (!bio[k]) continue;
        var cont = [0, 0, 0, 0, 0, 0, 0];
        for (var dj = -1; dj <= 1; dj++) for (var di = -1; di <= 1; di++) cont[bio[k + dj * w + di]]++;
        var melhor = bio[k], mc = cont[melhor]; for (var b = 1; b <= 6; b++) if (cont[b] > mc) { mc = cont[b]; melhor = b; }
        novo[k] = melhor;
      }
      bio = novo;
    }
    /* o resto da área herda o tipo da borda mais próxima (varredura a partir da borda) */
    var fila = [], cont2 = new Uint8Array(w * h);
    for (k = 0; k < w * h; k++) if (bio[k]) { fila.push(k); cont2[k] = 1; }
    for (var ini = 0; ini < fila.length; ini++) {
      var p = fila[ini], pi = p % w;
      [pi > 0 ? p - 1 : -1, pi < w - 1 ? p + 1 : -1, p >= w ? p - w : -1, p < w * (h - 1) ? p + w : -1].forEach(function (q) { if (q >= 0 && !cont2[q] && g.D[q] > 0) { cont2[q] = 1; bio[q] = bio[p]; fila.push(q); } });
    }
    VEG.bio = bio;
    var tot = [0, 0, 0, 0, 0, 0, 0], soma = 0;
    for (k = 0; k < w * h; k++) { var dd = g.D[k]; if (dd > 0 && dd <= banda + g.cs && bio[k]) { tot[bio[k]]++; soma++; } }
    VEG.comp = soma ? [1, 2, 3, 4, 5, 6].filter(function (b) { return tot[b]; }).sort(function (a, b) { return tot[b] - tot[a]; }).map(function (b) { return BIO_NOME[b] + ' ' + Math.round(100 * tot[b] / soma) + '%'; }).join(' · ') : 'sem borda';
    var el = $('limiteInfo'); if (el) el.textContent = 'Tipos de limite reconhecidos na borda: ' + VEG.comp + '.';
  }
  function biomaAt(x, z) {
    if (VEG.forcar) return VEG.forcar;
    var g = EDGE.grid; if (!g || !VEG.bio) return 0;
    var i = Math.floor((x - g.x0) / g.cs), j = Math.floor((z - g.z0) / g.cs);
    if (i < 0 || j < 0 || i >= g.w || j >= g.h) return 0;
    return VEG.bio[j * g.w + i];
  }

  /* --- peças (cada uma é uma malha instanciada leve) --- */
  function mesclar(partes) {
    var P = [], N = [], C = [];
    partes.forEach(function (pt) {
      var g = pt.geo.index ? pt.geo.toNonIndexed() : pt.geo; if (pt.m) g.applyMatrix4(pt.m);
      var p = g.attributes.position.array, n = g.attributes.normal.array;
      for (var i = 0; i < p.length; i++) { P.push(p[i]); N.push(n[i]); }
      for (var j = 0; j < p.length / 3; j++) C.push(pt.cor[0], pt.cor[1], pt.cor[2]);
    });
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    return geo;
  }
  function matVeg() {
    return new THREE.ShaderMaterial({
      uniforms: { uTint: shared.uTint, uFogCol: shared.uFogCol, uFogDen: shared.uFogDen, uSunW: shared.uSunW },
      vertexShader: 'attribute vec3 color; varying vec3 vC; varying vec3 vW; varying vec3 vN; void main(){ mat4 M=modelMatrix*instanceMatrix; vec4 w=M*vec4(position,1.0); vW=w.xyz; vN=normalize(mat3(M)*normal); vC=color*instanceColor; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: 'precision highp float; uniform vec3 uTint,uFogCol,uSunW; uniform float uFogDen; varying vec3 vC; varying vec3 vW; varying vec3 vN; void main(){ float l=0.38+0.62*max(dot(normalize(vN),normalize(uSunW)),0.0); vec3 c=vC*l*uTint; float fd=length(cameraPosition-vW); float f=1.0-exp(-pow(uFogDen*fd,2.0)); gl_FragColor=vec4(mix(c,uFogCol,f),1.0); }'
    });
  }
  function pecas() {
    var T = function (x, y, z) { return new THREE.Matrix4().makeTranslation(x, y, z); };
    var S = function (x, y, z, px, py, pz) { return new THREE.Matrix4().makeScale(x, y, z).setPosition(px, py, pz); };
    var ico = new THREE.IcosahedronGeometry(1, 0);
    return {
      arvore: { r: 0.55, vy: 1, y: 0, geo: mesclar([
        { geo: new THREE.CylinderGeometry(0.2, 0.3, 2.4, 5), m: T(0, 1.2, 0), cor: [0.30, 0.21, 0.13] },
        { geo: new THREE.ConeGeometry(1.7, 5.2, 6), m: T(0, 4.6, 0), cor: [0.13, 0.30, 0.15] },
        { geo: new THREE.ConeGeometry(1.25, 3.6, 6), m: T(0, 7.0, 0), cor: [0.16, 0.34, 0.17] }]) },
      arbusto: { r: 1.0, vy: 1, y: 0, geo: mesclar([{ geo: ico, m: S(1.25, 0.9, 1.25, 0, 0.75, 0), cor: [0.17, 0.33, 0.14] }]) },
      rocha: { r: 0.85, vy: 0.7, y: -0.2, geo: mesclar([{ geo: ico, m: S(1.1, 1, 0.95, 0, 0.45, 0), cor: [0.40, 0.38, 0.35] }]) },
      pinheiroNevado: { r: 0.55, vy: 1, y: 0, geo: mesclar([
        { geo: new THREE.CylinderGeometry(0.2, 0.3, 2.4, 5), m: T(0, 1.2, 0), cor: [0.28, 0.2, 0.14] },
        { geo: new THREE.ConeGeometry(1.7, 5.2, 6), m: T(0, 4.6, 0), cor: [0.82, 0.88, 0.90] },
        { geo: new THREE.ConeGeometry(1.25, 3.6, 6), m: T(0, 7.0, 0), cor: [0.93, 0.96, 0.98] }]) },
      pedraNeve: { r: 0.85, vy: 0.75, y: -0.2, geo: mesclar([{ geo: ico, m: S(1.1, 1, 0.95, 0, 0.7, 0), cor: [0.90, 0.93, 0.96] }]) },
      monteNeve: { r: 0.8, vy: 0.4, y: -0.3, geo: mesclar([{ geo: ico, m: S(1.5, 0.8, 1.5, 0, 0.3, 0), cor: [0.95, 0.97, 1.0] }]) },
      duna: { r: 0.8, vy: 0.3, y: -0.6, geo: mesclar([{ geo: new THREE.IcosahedronGeometry(1, 2), m: S(1.4, 1, 1.4, 0, 0.4, 0), cor: [0.80, 0.65, 0.42] }]) },
      pedraAreia: { r: 0.85, vy: 0.7, y: -0.2, geo: mesclar([{ geo: ico, m: S(1.1, 1, 0.95, 0, 0.7, 0), cor: [0.62, 0.50, 0.36] }]) },
      arbustoSeco: { r: 0.9, vy: 1, y: 0, geo: mesclar([{ geo: ico, m: S(1.2, 0.7, 1.2, 0, 0.55, 0), cor: [0.50, 0.42, 0.22] }]) },
      eucalipto: { r: 0.4, vy: 1, y: 0, geo: mesclar([
        { geo: new THREE.CylinderGeometry(0.22, 0.34, 10, 5), m: T(0, 5, 0), cor: [0.62, 0.56, 0.46] },
        { geo: ico, m: S(1.9, 2.8, 1.9, 0, 10.2, 0), cor: [0.22, 0.36, 0.24] }]) },
      sebe: { r: 1.25, vy: 1, y: 0, geo: mesclar([{ geo: ico, m: S(1.7, 1.2, 1.7, 0, 1.0, 0), cor: [0.19, 0.36, 0.16] }]) },
      poste: { r: 0.3, vy: 1, y: 0, geo: mesclar([{ geo: new THREE.BoxGeometry(0.14, 1.4, 0.14), m: T(0, 0.7, 0), cor: [0.36, 0.28, 0.2] }]) },
      arame: { r: 0.3, vy: 1, y: 0, geo: mesclar([{ geo: new THREE.BoxGeometry(2.2, 0.05, 0.05), cor: [0.55, 0.55, 0.55] }]) }
    };
  }
  /* o que nasce em cada tipo: [peça, chance, escala mínima, escala máxima] */
  var REGRA = {
    5: { dens: 1.0, itens: [['arvore', 0.5, 0.8, 1.5], ['arbusto', 0.5, 0.8, 1.5]] },
    3: { dens: 0.55, itens: [['rocha', 0.85, 1.8, 4.6], ['arbusto', 0.15, 0.7, 1.1]] },
    2: { dens: 0.8, itens: [['pinheiroNevado', 0.3, 0.8, 1.4], ['pedraNeve', 0.35, 1.4, 3.2], ['monteNeve', 0.35, 2.2, 4.2]] },
    4: { dens: 0.9, itens: [['duna', 0.03, 3.5, 6], ['pedraAreia', 0.35, 0.9, 2.2], ['arbustoSeco', 0.62, 0.8, 1.5]] },
    6: { dens: 0.9, itens: [['sebe', 0.85, 0.9, 1.5], ['eucalipto', 0.15, 0.9, 1.3]] }
  };
  function buildVeg() {
    if (VEG.grupo) { world.remove(VEG.grupo); VEG.grupo.children.forEach(function (m) { m.material.dispose(); }); VEG.grupo = null; }
    VEG.hash = new Map(); VEG.for_ = walk.grids;
    var g = EDGE.grid, banda = VEG.banda, seed = 7, rnd = function () { seed |= 0; seed = seed + 0x6D2B79F5 | 0; var t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    var esp = 1.6, pts = [], i, j, lista = {}, pc = pecas();
    var add = function (nome, x, y, z, esc, rot, vyk) { (lista[nome] = lista[nome] || []).push([x, y, z, esc, rot, vyk]); };
    var hash = function (x, z, r) { var key = Math.floor(x / 4) * 100003 + Math.floor(z / 4), arr = VEG.hash.get(key); if (!arr) VEG.hash.set(key, arr = []); arr.push(x, z, r); };
    for (j = 1; j < g.h - 1; j++) for (i = 1; i < g.w - 1; i++) {
      var dc = g.D[j * g.w + i]; if (dc > banda + g.cs * 1.5 || dc <= 0) continue;
      var n = Math.max(1, Math.round(g.cs * g.cs / (esp * esp)));
      for (var q = 0; q < n; q++) {
        var x = g.x0 + (i + rnd()) * g.cs, z = g.z0 + (j + rnd()) * g.cs, d = edgeDist(x, z);
        if (d < 1.4 || d > banda) continue;
        var bio = biomaAt(x, z); if (!bio || bio === BIO.AGUA) continue;
        var rg = REGRA[bio], banda2 = bio === BIO.DESERTO ? banda : bio === BIO.CAMPO ? banda * 0.8 : banda;
        if (d > banda2) continue;
        var cerca = bio === BIO.CAMPO && Math.abs(d - 8) < 0.55;
        if (!cerca && rnd() > Math.min(1, rg.dens * 1.2 * Math.pow(1 - d / banda2, 0.8))) continue;
        pts.push(x, z, d, bio, cerca ? 1 : 0);
        if (pts.length > 5 * 160000) break;
      }
    }
    var total = pts.length / 5, cap = 42000, keep = Math.min(1, cap / Math.max(1, total));
    for (i = 0; i < pts.length; i += 5) {
      var px = pts[i], pz = pts[i + 1], bio2 = pts[i + 3], eCerca = pts[i + 4];
      if (!eCerca && rnd() > keep) continue;
      var t = terrainAt(px, pz); if (!t) continue;
      if (waterState(px, pz, t).wm > 0.25) continue;                          /* nada nasce dentro d'água */
      var pertoAgua = false, offs = [[12, 0], [-12, 0], [0, 12], [0, -12]];
      for (var oo = 0; oo < 4 && !pertoAgua; oo++) { var tq = terrainAt(px + offs[oo][0], pz + offs[oo][1]); if (tq && waterState(px + offs[oo][0], pz + offs[oo][1], tq).wm > 0.25) pertoAgua = true; }
      if (pertoAgua) continue;                                                /* nem na beira: praia limpa, sem árvores */
      if (eCerca) {
        var gx = edgeDist(px + 3, pz) - edgeDist(px - 3, pz), gz = edgeDist(px, pz + 3) - edgeDist(px, pz - 3), gl = Math.hypot(gx, gz) || 1, tx = -gz / gl, tz = gx / gl, ang = Math.atan2(-tz, tx);
        add('poste', px, t.h, pz, 1, 0, 1);
        [0.45, 0.85, 1.25].forEach(function (hy) { add('arame', px, t.h + hy, pz, 1, ang, 1); });
        [-0.9, 0, 0.9].forEach(function (o) { hash(px + tx * o, pz + tz * o, 0.45); });
        continue;
      }
      var rg2 = REGRA[bio2], r = rnd(), acc = 0, it = rg2.itens[rg2.itens.length - 1];
      for (var m = 0; m < rg2.itens.length; m++) { acc += rg2.itens[m][1]; if (r < acc) { it = rg2.itens[m]; break; } }
      var esc = it[2] + rnd() * (it[3] - it[2]), p = pc[it[0]];
      add(it[0], px, t.h + p.y * esc * 0.3, pz, esc, rnd() * 6.28, 0.9 + rnd() * 0.3);
      hash(px, pz, p.r * esc);
    }
    var grupo = new THREE.Group(), cor = new THREE.Color(), M = new THREE.Matrix4(), q4 = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), esc3 = new THREE.Vector3();
    Object.keys(lista).forEach(function (nome) {
      var arr = lista[nome], p = pc[nome]; if (!arr.length) return;
      var tipoM = { arvore: 'arv', pinheiroNevado: 'arv', eucalipto: 'arv', arbusto: 'arb', arbustoSeco: 'arb', sebe: 'arb' }[nome] || 'casa';
      if (!p.geo.attributes.flex) edFlex(p.geo, tipoM === 'casa' ? 'casa' : 'veg');
      var im = new THREE.InstancedMesh(p.geo, matEd(tipoM), arr.length); im.frustumCulled = false;
      arr.forEach(function (a, k) {
        e.set(0, a[4], 0); q4.setFromEuler(e); pos.set(a[0], a[1], a[2]);
        if (nome === 'arame' || nome === 'poste') esc3.set(1, 1, 1); else esc3.set(a[3], a[3] * p.vy * a[5], a[3]);
        M.compose(pos, q4, esc3); im.setMatrixAt(k, M);
        var v = 0.85 + 0.3 * (((k * 91) % 17) / 17); cor.setRGB(v, v * (0.96 + 0.08 * (((k * 53) % 11) / 11)), v * 0.96); im.setColorAt(k, cor);
      });
      grupo.add(im);
      if (tipoM === 'arv') { var smv = new THREE.InstancedMesh(p.geo, matSombraEd(), arr.length); smv.instanceMatrix = im.instanceMatrix; smv.frustumCulled = false; smv.renderOrder = 2; grupo.add(smv); }
    });
    VEG.grupo = grupo; world.add(grupo);
  }
  /* o personagem não atravessa tronco, pedra, duna nem cerca: é empurrado para fora, deslizando ao lado */
  function vegColisao(x, z) {
    var ec = edColisaoCasas(x, z); x = ec[0]; z = ec[1];
    if (ED.hash.size) { var cx0 = Math.floor(x / 4), cz0 = Math.floor(z / 4); for (var a0 = -1; a0 <= 1; a0++) for (var b0 = -1; b0 <= 1; b0++) { var ar = ED.hash.get((cx0 + a0) * 100003 + (cz0 + b0)); if (!ar) continue; for (var k0 = 0; k0 < ar.length; k0 += 3) { var dx0 = x - ar[k0], dz0 = z - ar[k0 + 1], m0 = ar[k0 + 2] + 0.35, q0 = dx0 * dx0 + dz0 * dz0; if (q0 < m0 * m0) { var d0 = Math.sqrt(q0) || 1e-4; x = ar[k0] + dx0 / d0 * m0; z = ar[k0 + 1] + dz0 / d0 * m0; } } } }
    if (!VEG.hash.size) return [x, z];
    var cx = Math.floor(x / 4), cz = Math.floor(z / 4);
    for (var it = 0; it < 2; it++) for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) {
      var arr = VEG.hash.get((cx + a) * 100003 + (cz + b)); if (!arr) continue;
      for (var k = 0; k < arr.length; k += 3) {
        var dx = x - arr[k], dz = z - arr[k + 1], m = arr[k + 2] + 0.35, d2 = dx * dx + dz * dz;
        if (d2 < m * m) { var d = Math.sqrt(d2) || 1e-4; x = arr[k] + dx / d * m; z = arr[k + 1] + dz / d * m; }
      }
    }
    return [x, z];
  }

  /* --- perigo: onde não há barreira física (mar, neve, deserto) o corpo cansa; ao esgotar, o personagem desmaia/se afoga e volta à terra --- */
  var PER = { risco: 0, morto: 0, seguro: null, tSeguro: 0, tipo: null, msg: '', msgT: 0, vigBio: -1 };
  function perigoTick(dt, bio, s1, inWater, dentroBorda) {
    var amb = AMB[bio], el = $('perigo'), de = $('desmaio');
    if (!PER.seguro) PER.seguro = { x: walk.pos.x, z: walk.pos.z };
    PER.tSeguro -= dt;
    if (PER.tSeguro <= 0 && !walk.swim && !walk.fly && walk.grounded && !inWater && edgeDist(walk.pos.x, walk.pos.z) > VEG.banda + 8) { PER.seguro = { x: walk.pos.x, z: walk.pos.z }; PER.tSeguro = 0.5; }
    var ativo = amb && amb.risco && s1 > 0.3 && !walk.fly && (amb.risco !== 'agua' || walk.swim);
    if (ativo) PER.risco = Math.min(1, PER.risco + dt * (0.018 + 0.06 * s1));
    else PER.risco = Math.max(0, PER.risco - dt * 0.12);
    PER.tipo = ativo ? amb.risco : PER.tipo;
    if (PER.risco > 0.3 && ativo) { el.textContent = amb.tx; el.hidden = false; el.style.opacity = String(Math.min(1, (PER.risco - 0.3) * 3)); }
    else if (PER.msgT > 0) { PER.msgT -= dt; el.textContent = PER.msg; el.hidden = false; el.style.opacity = '1'; }
    else el.hidden = true;
    de.style.opacity = String(Math.max(0, (PER.risco - 0.65) / 0.35) * 0.7);
    if (PER.risco >= 1) {
      PER.morto = 3; PER.risco = 0;
      PER.msg = PER.tipo === 'agua' ? 'Você se afogou e acordou na margem' : PER.tipo === 'frio' ? 'Você desmaiou de frio e acordou no acampamento mais próximo' : 'Você desmaiou de calor e sede e acordou em um lugar seguro';
      PER.msgT = 4;
    }
  }
  function perigoMorte(dt) {
    var de = $('desmaio'); PER.morto -= dt;
    if (PER.morto > 1.8) de.style.opacity = String(Math.min(1, (3 - PER.morto) / 0.9));
    else {
      if (PER.seguro && !PER.moveu) { var t = terrainAt(PER.seguro.x, PER.seguro.z); if (t) { walk.pos.set(PER.seguro.x, t.h + 0.3, PER.seguro.z); walk.swim = false; walk.vy = 0; } PER.moveu = true; }
      de.style.opacity = String(Math.max(0, PER.morto / 1.8));
    }
    if (PER.morto <= 0) { PER.morto = 0; PER.moveu = false; de.style.opacity = '0'; }
  }

  /* ---------- Terreno "fantasma" além da borda: só existe na névoa, para o mapa parecer continuar ---------- */
  var RING = { mesh: null, for_: null, tex: null };
  var VIS = { value: 4000 };
  function buildRing() {
    if (RING.mesh) { world.remove(RING.mesh); RING.mesh.geometry.dispose(); RING.mesh = null; }
    var g = EDGE.grid, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    walk.grids.forEach(function (q) { x0 = Math.min(x0, q.x0); z0 = Math.min(z0, q.z0); x1 = Math.max(x1, q.x1); z1 = Math.max(z1, q.z1); });
    /* mosaico da imagem gerada: o terreno além da borda copia a textura da área (espelhada, então sem emenda na borda) */
    var mw = x1 - x0, mh = z1 - z0, MS = 2048, cw = mw >= mh ? MS : Math.max(64, Math.round(MS * mw / mh)), ch = mw >= mh ? Math.max(64, Math.round(MS * mh / mw)) : MS;
    if (RING.mosFor !== walk.grids) {
    var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; var cx2 = cv.getContext('2d'); 
    walk.grids.forEach(function (q) { var im = q.block.baseTex && q.block.baseTex.image; if (!im) return;
      try { cx2.drawImage(im, (q.x0 - x0) / mw * cw, (q.z0 - z0) / mh * ch, (q.x1 - q.x0) / mw * cw + 1, (q.z1 - q.z0) / mh * ch + 1); } catch (e) {} });
    /* onde a área não tem imagem (formato não retangular), preenche com as cores vizinhas em vez de cor lisa (push-pull) */
    var niv = [cv], w2 = cw, h2 = ch;
    while (w2 > 4 && h2 > 4) { w2 = Math.max(2, w2 >> 1); h2 = Math.max(2, h2 >> 1); var c2 = document.createElement('canvas'); c2.width = w2; c2.height = h2; var x2 = c2.getContext('2d'); x2.imageSmoothingQuality = 'high'; x2.drawImage(niv[niv.length - 1], 0, 0, w2, h2); niv.push(c2); }
    var fim = document.createElement('canvas'); fim.width = cw; fim.height = ch; var fx = fim.getContext('2d'); fx.imageSmoothingEnabled = true; fx.fillStyle = 'rgb(77,92,56)'; fx.fillRect(0, 0, cw, ch);
    for (var li = niv.length - 1; li >= 0; li--) fx.drawImage(niv[li], 0, 0, cw, ch);
    cv = fim;
    if (RING.tex) RING.tex.dispose();
    RING.tex = new THREE.CanvasTexture(cv); RING.tex.colorSpace = THREE.NoColorSpace; RING.tex.wrapS = RING.tex.wrapT = THREE.MirroredRepeatWrapping;
    RING.tex.minFilter = THREE.LinearMipmapLinearFilter; RING.tex.anisotropy = maxAniso; RING.tex.needsUpdate = true;
    RING.pix = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height).data; RING.cw = cv.width; RING.ch = cv.height; RING.box = [x0, z0, mw, mh];
    niv.length = 0; RING.mosFor = walk.grids;
    calcularBiomas();
    }
    var cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, ext = Math.max(x1 - x0, z1 - z0) / 2 + 3500, N = 160, cs = 2 * ext / N, W = N + 1;
    var Bi = new Uint8Array(W * W), H = new Float32Array(W * W), K = new Uint8Array(W * W), i, j, k, rel = 0, n = 0, mean = 0;
    for (j = 0; j < W; j++) for (i = 0; i < W; i++) { var t = terrainAt(cx - ext + i * cs, cz - ext + j * cs); k = j * W + i; if (t) { H[k] = t.h; K[k] = 1; mean += t.h; n++; Bi[k] = biomaAt(cx - ext + i * cs, cz - ext + j * cs); } }
    if (!n) return;
    mean /= n; for (k = 0; k < H.length; k++) if (K[k]) rel = Math.max(rel, Math.abs(H[k] - mean));
    var dist = new Float32Array(W * W);
    /* expande a altura da borda para fora (varredura repetida pelos vizinhos) */
    for (var it = 0; it < W; it++) {
      var changed = false, K2 = K.slice(), H2 = H.slice(), B2 = Bi.slice();
      for (j = 1; j < W - 1; j++) for (i = 1; i < W - 1; i++) { k = j * W + i; if (K[k]) continue;
        var sum = 0, c = 0, bb = 0; [-1, 1, -W, W].forEach(function (o) { if (K[k + o]) { sum += H[k + o]; c++; if (!bb && Bi[k + o]) bb = Bi[k + o]; } });
        if (c) { H2[k] = sum / c; K2[k] = 1; B2[k] = bb; dist[k] = it + 1; changed = true; } }
      K = K2; H = H2; Bi = B2; if (!changed) break;
    }
    function hash(a, b) { var v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); }
    function vn(x, y) { var xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
      return (hash(xi, yi) * (1 - u) + hash(xi + 1, yi) * u) * (1 - v) + (hash(xi, yi + 1) * (1 - u) + hash(xi + 1, yi + 1) * u) * v; }
    var amp = Math.max(25, rel * 0.8);
    var pos = new Float32Array(W * W * 3), col = new Float32Array(W * W * 3), idx = [];
    for (j = 0; j < W; j++) for (i = 0; i < W; i++) {
      k = j * W + i; var d = dist[k] * cs, x = cx - ext + i * cs, z = cz - ext + j * cs;
      var f = (vn(x / 500, z / 500) - 0.5) * 2 + (vn(x / 190, z / 190) - 0.5) * 0.8;
      var up = Math.min(1, 0.15 + d / 600);
      pos[k * 3] = x; var bio = Bi[k], rampa = Math.min(1, Math.max(0, d / 200)), alto = 0, rugo = 1;
      if (bio === BIO.AGUA) rugo = 0; else if (bio === BIO.MONTANHA) { alto = Math.max(120, amp * 3) * rampa; rugo = 1.6; } else if (bio === BIO.NEVE) { alto = Math.max(40, amp) * rampa; rugo = 1.2; }
      else if (bio === BIO.DESERTO) { alto = 25 * rampa * (0.5 + 0.5 * Math.sin(x / 90 + Math.sin(z / 140) * 2)); rugo = 0.6; } else if (bio === BIO.FLORESTA) alto = 30 * rampa; else alto = 12 * rampa;
      pos[k * 3 + 1] = H[k] + f * amp * up * rugo + alto - (d === 0 ? 1.5 : 0.5); pos[k * 3 + 2] = z;
    }
    for (j = 0; j < W - 1; j++) for (i = 0; i < W - 1; i++) { var a = j * W + i; idx.push(a, a + W, a + 1, a + 1, a + W, a + W + 1); }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals();
    var nr = geo.attributes.normal.array;
    for (k = 0; k < W * W; k++) { var l = Math.max(0, nr[k * 3] * 0.4 + nr[k * 3 + 1] * 0.8 - nr[k * 3 + 2] * 0.3), v = 0.55 + 0.45 * l, m = vn(pos[k * 3] / 60, pos[k * 3 + 2] / 60) * 0.25 + 0.85;
      var sh = Math.min(1.15, v * (0.9 + (m - 0.85))); col[k * 3] = sh; col[k * 3 + 1] = sh; col[k * 3 + 2] = sh; }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    var ag = new Float32Array(W * W); for (k = 0; k < W * W; k++) ag[k] = Bi[k] === BIO.AGUA ? 1 : 0;
    for (var ps = 0; ps < 2; ps++) { var ag2 = ag.slice(); for (j = 1; j < W - 1; j++) for (i = 1; i < W - 1; i++) { k = j * W + i; ag2[k] = (ag[k] * 2 + ag[k - 1] + ag[k + 1] + ag[k - W] + ag[k + W]) / 6; } ag = ag2; }
    geo.setAttribute('ag', new THREE.BufferAttribute(ag, 1));
    /* cor média da água da área (a mesma imagem de satélite) */
    var wr = 0, wg = 0, wb = 0, wn = 0, gp = walk.grids[0];
    walk.grids.forEach(function (q) { for (var a = 0; a < 700; a++) { var px = q.x0 + Math.random() * (q.x1 - q.x0), pz = q.z0 + Math.random() * (q.z1 - q.z0), tt = terrainAt(px, pz); if (!tt || waterState(px, pz, tt).wm < 0.7) continue; var ix = Math.max(0, Math.min(RING.cw - 1, Math.floor((px - RING.box[0]) / RING.box[2] * RING.cw))), iy = Math.max(0, Math.min(RING.ch - 1, Math.floor((pz - RING.box[1]) / RING.box[3] * RING.ch))), o = (iy * RING.cw + ix) * 4; wr += RING.pix[o]; wg += RING.pix[o + 1]; wb += RING.pix[o + 2]; wn++; } });
    void gp;
    var corMar = wn ? [wr / wn / 255, wg / wn / 255, wb / wn / 255] : [0.12, 0.3, 0.42];
    var dd = new Float32Array(W * W); for (k = 0; k < W * W; k++) dd[k] = dist[k] * cs;
    geo.setAttribute('dd', new THREE.BufferAttribute(dd, 1));
    var mat = new THREE.ShaderMaterial({
      uniforms: { uTint: shared.uTint, uFogCol: shared.uFogCol, uFogDen: shared.uFogDen, uMar: { value: new THREE.Vector3(corMar[0], corMar[1], corMar[2]) }, uMos: { value: RING.tex }, uBox: { value: new THREE.Vector4(x0, z0, mw, mh) }, uVis: VIS, uUnder: shared.uUnder, uSnowG: shared.uSnowG },
      vertexShader: 'attribute vec3 color; attribute float dd; attribute float ag; varying float vAg; varying vec3 vC; varying vec3 vW; varying float vD; void main(){ vAg=ag; vC=color; vD=dd; vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: 'precision highp float; uniform vec3 uTint,uFogCol; uniform float uFogDen,uVis,uUnder,uSnowG; uniform sampler2D uMos; uniform vec4 uBox; uniform vec3 uMar; varying float vAg; varying vec3 vC; varying vec3 vW; varying float vD; float h2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);} float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y);} void main(){ float fd0=length(cameraPosition-vW); float nz=vn(vW.xz*0.35)*0.5+vn(vW.xz*0.11)*0.3+vn(vW.xz*0.03)*0.2; vec3 c=texture2D(uMos,(vW.xz-uBox.xy)/uBox.zw).rgb*vC.r*uTint; c*=1.0+(nz-0.5)*0.9*(1.0-smoothstep(300.0,2000.0,fd0)); float wa=smoothstep(0.3,0.7,vAg); if(uUnder>0.5&&wa>0.5) discard; vec3 wc=uMar*(0.9+0.2*vn(vW.xz*0.02+vec2(0.0,0.0)))*uTint; c=mix(c,wc,wa); c=mix(c,vec3(0.94,0.96,0.99),uSnowG*0.85*(1.0-wa)); float fd=length(cameraPosition-vW); float f=1.0-exp(-pow(uFogDen*fd,2.0)); f=max(f, 0.7+0.15*smoothstep(0.0,800.0,vD)); f=max(f, smoothstep(uVis*0.18,uVis*0.9,fd)*0.9); gl_FragColor=vec4(mix(c,uFogCol,f),1.0); }'
    });
    RING.mesh = new THREE.Mesh(geo, mat); RING.mesh.frustumCulled = false; RING.mesh.renderOrder = -1;
    world.add(RING.mesh); RING.for_ = walk.grids;
  }

  /* ---------- Mar infinito (toda área é uma ilha) ---------- */
  var OCEANO = { mesh: null };
  function oceanoLimpar() { if (OCEANO.mesh) { world.remove(OCEANO.mesh); OCEANO.mesh.geometry.dispose(); OCEANO.mesh.material.dispose(); OCEANO.mesh = null; } }
  function oceanoBuild() {
    oceanoLimpar();
    var il = state.meta && state.meta.ilha; if (!il || !state.blocks.length) return;
    var cor = il.corMar || [0.17, 0.36, 0.47], b = state.bounds, cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2, S = 60000;
    var g = new THREE.PlaneGeometry(S * 2, S * 2); g.rotateX(-Math.PI / 2);
    var m = new THREE.ShaderMaterial({
      polygonOffset: true, polygonOffsetFactor: 3, polygonOffsetUnits: 3,
      uniforms: { uTint: shared.uTint, uFogCol: shared.uFogCol, uFogDen: shared.uFogDen, uSunW: shared.uSunW, uTime: shared.uTime, uMar: { value: new THREE.Vector3(cor[0], cor[1], cor[2]) } },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: 'precision highp float; uniform vec3 uTint,uFogCol,uSunW,uMar; uniform float uFogDen,uTime; varying vec3 vW; void main(){ vec3 V=normalize(cameraPosition-vW); vec3 L=normalize(uSunW); vec3 n=normalize(vec3(sin(vW.x*0.07+uTime*0.8)*0.05+sin(vW.z*0.19-uTime*1.3)*0.03, 1.0, sin(vW.z*0.06+uTime*0.7)*0.05+sin(vW.x*0.17+uTime*1.1)*0.03)); float fr=pow(1.0-max(V.y,0.0),3.0); vec3 c=uMar*(0.55+0.45*max(L.y,0.15)); c=mix(c,uFogCol,fr*0.55); float sp=pow(max(dot(reflect(-L,n),V),0.0),90.0)*step(0.0,L.y); c+=vec3(1.0,0.95,0.8)*sp*0.7; c*=uTint; float fd=length(cameraPosition-vW); float f=1.0-exp(-pow(uFogDen*fd,2.0)); gl_FragColor=vec4(mix(c,uFogCol,f),1.0); }'
    });
    var mesh = new THREE.Mesh(g, m); mesh.frustumCulled = false; mesh.renderOrder = -2; mesh.position.set(cx, il.nivelMarY - 0.08, cz);
    world.add(mesh); OCEANO.mesh = mesh; dirty = true;
  }

  /* ---------- Loop de desenho ---------- */
  var lastT = performance.now(), lastNear = 0, lastFar = 0;
  /* =====================================================================
     EDITOR DE TERRENO (aba "Editar"): relevo, rios e lagos, vegetação e casas.
     As edições vivem na sessão; dá para salvar no navegador ou exportar em .json.
     ===================================================================== */
  var ED = { on: false, tool: 'elevar', down: false, hit: null, ult: null, alvoY: 0, objs: [], undo: [], snap: null, mudou: false, grupo: null, rebuild: false,
             sujo: false, fin: 0, tPick: 0, timer: 0, hash: new Map(), casas: [], geoCache: {}, ring: null, nrmT: 0, tUlt: 0 };
  var EDT = {
    elevar: ['pincel'], rebaixar: ['pincel'], suavizar: ['pincel'], nivelar: ['pincel'],
    rio: ['pincel'], lago: ['pincel'], semagua: ['pincel'],
    arvore: ['pincel', 'arv', 'tam'], arbusto: ['pincel', 'arb', 'tam'], grama: ['pincel', 'gra', 'tam'], casa: ['casa'], apagar: ['pincel'],
    areia: ['pincel'], neve: ['pincel'], limpasup: ['pincel'], area: ['area', 'tam']
  };
  var edHn = function (x, y, z) { var n = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return n - Math.floor(n); };
  var edRnd = Math.random;
  var CENA = criarCena3D({ sombraK: function () { return shared.uShK.value; }, camera: camera, THREE: THREE, world: world, state: state, terrainAt: terrainAt, waterState: waterState, pecas: pecas, geoEspecie: geoEspecie, edFlex: edFlex, matEd: matEd, matSombraEd: matSombraEd, dirty: function () { dirty = true; } });
  var FAUNA = criarFauna({ THREE: THREE, world: world, state: state, terrainAt: terrainAt, waterState: waterState, edFlex: edFlex, matEd: matEd, cena: CENA, dirty: function () { dirty = true; } });
  var CorH = function (h) { return hexRgb(h); };

  /* ---------- geometrias realistas (baixa contagem de triângulos) ---------- */
  function edBlob(cx, cy, cz, rx, ry, rz, cor, seed, amp) {
    var g = new THREE.IcosahedronGeometry(1, 1).toNonIndexed(), p = g.attributes.position;
    for (var i = 0; i < p.count; i++) {
      var x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 1 + (amp == null ? 0.2 : amp) * (edHn(x * 3 + seed, y * 3 + seed * 1.7, z * 3 - seed) - 0.5) * 2;
      p.setXYZ(i, x * k, y * k, z * k);
    }
    g.computeVertexNormals();
    var kk = new Float32Array(p.count);
    for (var q = 0; q < p.count; q++) { var ny = p.getY(q) / Math.max(0.3, Math.hypot(p.getX(q), p.getY(q), p.getZ(q))); kk[q] = 0.74 + 0.3 * (ny * 0.5 + 0.5) + (edHn(p.getX(q) * 5 + seed, p.getY(q) * 5, p.getZ(q) * 5) - 0.5) * 0.2; }
    g.userData.k = kk;
    return { geo: g, m: new THREE.Matrix4().makeScale(rx, ry, rz).setPosition(cx, cy, cz), cor: cor };
  }
  function edTronco(r0, r1, h, y0, cor, x, z, seg) {
    return { geo: new THREE.CylinderGeometry(r1, r0, h, seg || 6, 1, true), m: new THREE.Matrix4().makeTranslation(x || 0, y0 + h / 2, z || 0), cor: cor };
  }
  function edCone(r, h, y0, cor, seg) { return { geo: new THREE.ConeGeometry(r, h, seg || 7, 1, true), m: new THREE.Matrix4().makeTranslation(0, y0 + h / 2, 0), cor: cor }; }
  function mesclarEd(partes, modo) {
    var P = [], N = [], C = [];
    partes.forEach(function (pt) {
      var g = pt.geo.index ? pt.geo.toNonIndexed() : pt.geo; if (pt.m) g.applyMatrix4(pt.m);
      var p = g.attributes.position.array, n = g.attributes.normal.array, kk = pt.geo.userData && pt.geo.userData.k, i;
      for (i = 0; i < p.length; i++) { P.push(p[i]); N.push(n[i]); }
      for (var j = 0; j < p.length / 3; j++) { var f = kk ? kk[j] : 1; C.push(pt.cor[0] * f, pt.cor[1] * f, pt.cor[2] * f); }
    });
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    return edFlex(geo, modo);
  }
  function edFlex(geo, modo) {
    var p = geo.attributes.position, fl = new Float32Array(p.count), ym = 0.001, i;
    if (modo !== 'casa') { for (i = 0; i < p.count; i++) ym = Math.max(ym, p.getY(i)); for (i = 0; i < p.count; i++) fl[i] = Math.min(1, Math.max(0, p.getY(i) / ym)); }
    geo.setAttribute('flex', new THREE.BufferAttribute(fl, 1)); return geo;
  }
  function jit(c, k, s) { var q = 1 + (edHn(k, s, 3.3) - 0.5) * 0.18; return [c[0] * q, c[1] * q, c[2] * q]; }
  var ESP_ARV = {
    carvalho: 'Carvalho', pinheiro: 'Pinheiro', araucaria: 'Araucária', palmeira: 'Palmeira', eucalipto: 'Eucalipto', betula: 'Bétula', cipreste: 'Cipreste', ipeamarelo: 'Ipê amarelo', iperosa: 'Ipê rosa'
  };
  var ESP_ARB = { arbusto: 'Arbusto verde', florido: 'Arbusto florido (rosa)', hortensia: 'Hortênsia (azul)', seca: 'Moita seca', samambaia: 'Samambaia' };
  var ESP_GRA = { curta: 'Grama curta', alta: 'Grama alta', capim: 'Capim dourado', flores: 'Campo de flores' };
  function geoEspecie(tp, e) {
    var parts = [], marrom = [0.30, 0.21, 0.13], v = jit;
    if (tp === 'arv') {
      if (e === 'carvalho') {
        parts.push(edTronco(0.28, 0.45, 3.4, 0, marrom, 0, 0));
        [[0, 5.3, 0, 3.0, 2.4, 3.0], [1.9, 4.5, 0.6, 2.0, 1.7, 2.0], [-1.8, 4.7, -0.5, 2.1, 1.8, 2.1], [0.4, 6.6, -0.8, 2.0, 1.7, 2.0], [-0.5, 4.4, 1.9, 1.9, 1.5, 1.9]].forEach(function (b, i) { parts.push(edBlob(b[0], b[1], b[2], b[3], b[4], b[5], v([0.17, 0.35, 0.14], i, 1), i + 1)); });
      } else if (e === 'pinheiro') {
        parts.push(edTronco(0.18, 0.3, 9, 0, [0.28, 0.2, 0.14], 0, 0, 5));
        [[2.3, 3.6, 3.3], [1.9, 3.3, 5.0], [1.5, 3.0, 6.7], [1.1, 2.7, 8.3], [0.6, 2.2, 9.8]].forEach(function (c, i) { parts.push(edCone(c[0], c[1], c[2], v([0.09, 0.26, 0.14], i, 2))); });
      } else if (e === 'araucaria') {
        parts.push(edTronco(0.25, 0.42, 10.5, 0, [0.34, 0.27, 0.2], 0, 0, 6));
        [[6.2, 1.8], [7.4, 2.3], [8.6, 2.8]].forEach(function (c, i) { parts.push(edBlob(0, c[0], 0, c[1], 0.3, c[1], v([0.14, 0.28, 0.13], i, 3), i + 9, 0.12)); });
        parts.push(edBlob(0, 10.6, 0, 4.0, 0.95, 4.0, [0.16, 0.31, 0.14], 15, 0.14)); parts.push(edBlob(0, 11.4, 0, 2.6, 0.6, 2.6, [0.19, 0.34, 0.15], 16, 0.14));
      } else if (e === 'palmeira') {
        var tx = 0, i2;
        for (i2 = 0; i2 < 6; i2++) { var xo = 0.0045 * i2 * i2 * 10; parts.push({ geo: new THREE.CylinderGeometry(0.17 + 0.0, 0.22, 1.6, 6, 1, true), m: new THREE.Matrix4().makeTranslation(xo, 0.8 + i2 * 1.55, 0), cor: i2 % 2 ? [0.52, 0.45, 0.35] : [0.46, 0.4, 0.31] }); tx = xo; }
        var top = 9.4;
        for (i2 = 0; i2 < 11; i2++) {
          var a = i2 / 11 * Math.PI * 2, tilt = i2 % 2 ? -1.15 : -1.65, m = new THREE.Matrix4().makeTranslation(tx, top, 0).multiply(new THREE.Matrix4().makeRotationY(a)).multiply(new THREE.Matrix4().makeRotationZ(tilt)).multiply(new THREE.Matrix4().makeTranslation(0, 1.8, 0)).multiply(new THREE.Matrix4().makeScale(1, 1, 0.45));
          parts.push({ geo: new THREE.ConeGeometry(0.55, 3.8, 4, 1, true), m: m, cor: v([0.15, 0.4, 0.17], i2, 4) });
        }
        parts.push(edBlob(tx, top, 0, 0.35, 0.3, 0.35, [0.3, 0.22, 0.12], 5, 0.1));
      } else if (e === 'eucalipto') {
        parts.push(edTronco(0.2, 0.36, 11.5, 0, [0.66, 0.6, 0.5], 0, 0, 5));
        [[0, 11.6, 0, 1.9, 3.0, 1.9], [0.8, 9.6, 0.4, 1.4, 2.2, 1.4], [-0.8, 10.2, -0.5, 1.5, 2.4, 1.5]].forEach(function (b, i) { parts.push(edBlob(b[0], b[1], b[2], b[3], b[4], b[5], v([0.25, 0.40, 0.26], i, 5), i + 21)); });
      } else if (e === 'betula') {
        parts.push(edTronco(0.1, 0.2, 5.5, 0, [0.88, 0.86, 0.8], 0, 0, 5));
        [[0, 6.0, 0, 1.9, 2.3, 1.9], [1.0, 5.0, 0.5, 1.3, 1.5, 1.3], [-1.0, 5.3, -0.4, 1.4, 1.6, 1.4]].forEach(function (b, i) { parts.push(edBlob(b[0], b[1], b[2], b[3], b[4], b[5], v([0.38, 0.55, 0.2], i, 6), i + 31)); });
      } else if (e === 'cipreste') {
        parts.push(edTronco(0.15, 0.25, 1.2, 0, marrom, 0, 0, 5)); parts.push(edBlob(0, 4.4, 0, 1.05, 4.0, 1.05, [0.08, 0.22, 0.12], 41, 0.1));
      } else {   /* ipês */
        var fl = e === 'ipeamarelo' ? [0.92, 0.76, 0.10] : [0.86, 0.36, 0.58];
        parts.push(edTronco(0.2, 0.34, 3.0, 0, [0.38, 0.3, 0.22], 0, 0, 5));
        [[0, 4.7, 0, 2.6, 1.9, 2.6], [1.6, 4.0, 0.5, 1.7, 1.4, 1.7], [-1.5, 4.2, -0.4, 1.8, 1.5, 1.8], [0.3, 5.9, -0.6, 1.6, 1.3, 1.6]].forEach(function (b, i) { parts.push(edBlob(b[0], b[1], b[2], b[3], b[4], b[5], v(fl, i, 7), i + 51)); });
      }
    } else if (tp === 'arb') {
      var verde = [0.17, 0.33, 0.14];
      if (e === 'seca') { [[0, 0.5, 0, 0.9, 0.5, 0.9], [0.6, 0.4, 0.3, 0.6, 0.4, 0.6], [-0.5, 0.4, -0.3, 0.6, 0.4, 0.6]].forEach(function (b, i) { parts.push(edBlob(b[0], b[1], b[2], b[3], b[4], b[5], v([0.5, 0.42, 0.22], i, 8), i + 61)); }); }
      else if (e === 'samambaia') {
        for (var s2 = 0; s2 < 9; s2++) { var ag = s2 / 9 * Math.PI * 2, mm = new THREE.Matrix4().makeRotationY(ag).multiply(new THREE.Matrix4().makeRotationZ(-1.0)).multiply(new THREE.Matrix4().makeTranslation(0, 0.7, 0)).multiply(new THREE.Matrix4().makeScale(1, 1, 0.5)); parts.push({ geo: new THREE.ConeGeometry(0.28, 1.5, 4, 1, true), m: mm, cor: v([0.20, 0.45, 0.18], s2, 9) }); }
      } else {
        [[0, 0.8, 0, 1.15, 0.85, 1.15], [0.8, 0.6, 0.4, 0.8, 0.6, 0.8], [-0.8, 0.65, -0.3, 0.85, 0.65, 0.85]].forEach(function (b, i) { parts.push(edBlob(b[0], b[1], b[2], b[3], b[4], b[5], v(verde, i, 10), i + 71)); });
        if (e === 'florido' || e === 'hortensia') {
          var fc = e === 'florido' ? [0.9, 0.4, 0.6] : [0.35, 0.45, 0.88];
          for (var q = 0; q < 9; q++) { var ang = edHn(q, 1, 2) * 6.28, rr = 0.5 + edHn(q, 2, 3) * 0.7; parts.push(edBlob(Math.cos(ang) * rr, 0.9 + edHn(q, 3, 4) * 0.7, Math.sin(ang) * rr, 0.26, 0.22, 0.26, v(fc, q, 11), q + 81, 0.1)); }
        }
      }
    } else if (tp === 'gra') {
      var h = e === 'alta' ? 0.95 : e === 'capim' ? 0.85 : e === 'flores' ? 0.5 : 0.28;
      var cb = e === 'capim' ? [0.72, 0.62, 0.30] : e === 'alta' ? [0.30, 0.48, 0.16] : [0.26, 0.5, 0.18];
      for (var b2 = 0; b2 < 6; b2++) {
        var a2 = b2 / 6 * 6.283 + edHn(b2, 5, 5), rr2 = 0.05 + 0.12 * edHn(b2, 6, 6), hh = h * (0.7 + 0.5 * edHn(b2, 7, 7));
        var mb = new THREE.Matrix4().makeTranslation(Math.cos(a2) * rr2, 0, Math.sin(a2) * rr2).multiply(new THREE.Matrix4().makeRotationY(a2)).multiply(new THREE.Matrix4().makeRotationZ(0.18 + 0.2 * edHn(b2, 8, 8))).multiply(new THREE.Matrix4().makeTranslation(0, hh / 2, 0));
        parts.push({ geo: new THREE.ConeGeometry(0.045, hh, 3, 1, true), m: mb, cor: v(cb, b2, 12) });
      }
      if (e === 'flores') { var cf = [[0.95, 0.85, 0.2], [0.95, 0.95, 0.95], [0.85, 0.3, 0.5], [0.6, 0.4, 0.85]][0]; for (var f = 0; f < 3; f++) parts.push(edBlob(0.12 * Math.cos(f * 2.1), h * 0.9, 0.12 * Math.sin(f * 2.1), 0.07, 0.07, 0.07, [[0.95, 0.85, 0.2], [0.95, 0.95, 0.95], [0.85, 0.3, 0.5]][f], f + 91, 0.1)); }
    }
    return mesclarEd(parts, tp);
  }
  /* prisma/telhado: triângulos com orientação corrigida para fora */
  function edPoli(tris, centro, cor) {
    var P = [], N = [], C = [];
    tris.forEach(function (t) {
      var a = new THREE.Vector3().fromArray(t[0]), b = new THREE.Vector3().fromArray(t[1]), c = new THREE.Vector3().fromArray(t[2]);
      var n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize(), cen = a.clone().add(b).add(c).divideScalar(3).sub(centro);
      if (n.dot(cen) < 0) { var tmp = b; b = c; c = tmp; n.negate(); }
      [a, b, c].forEach(function (q) { P.push(q.x, q.y, q.z); N.push(n.x, n.y, n.z); C.push(cor[0], cor[1], cor[2]); });
    });
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    return g;
  }
  function geoCasa(o) {
    var w = o.w, d = o.d, nF = o.n, H = nF * 2.8, wall = CorH(o.cp), roof = CorH(o.ct), parts = [];
    var Bx = function (sx, sy, sz, x, y, z, cor) { return { geo: new THREE.BoxGeometry(sx, sy, sz), m: new THREE.Matrix4().makeTranslation(x, y, z), cor: cor }; };
    parts.push(Bx(w + 0.3, 1.3, d + 0.3, 0, -0.4, 0, [0.56, 0.55, 0.52]));
    parts.push(Bx(w, H, d, 0, H / 2, 0, wall));
    for (var f = 1; f < nF; f++) parts.push(Bx(w + 0.08, 0.14, d + 0.08, 0, f * 2.8, 0, [wall[0] * 0.8, wall[1] * 0.8, wall[2] * 0.8]));
    var ov = 0.45;
    if (o.tel === 'plana') {
      parts.push(Bx(w + 0.3, 0.3, d + 0.3, 0, H + 0.15, 0, roof));
      parts.push(Bx(w + 0.3, 0.5, 0.15, 0, H + 0.5, d / 2 + 0.07, [roof[0] * 0.9, roof[1] * 0.9, roof[2] * 0.9])); parts.push(Bx(w + 0.3, 0.5, 0.15, 0, H + 0.5, -d / 2 - 0.07, [roof[0] * 0.9, roof[1] * 0.9, roof[2] * 0.9]));
      parts.push(Bx(0.15, 0.5, d + 0.3, w / 2 + 0.07, H + 0.5, 0, [roof[0] * 0.9, roof[1] * 0.9, roof[2] * 0.9])); parts.push(Bx(0.15, 0.5, d + 0.3, -w / 2 - 0.07, H + 0.5, 0, [roof[0] * 0.9, roof[1] * 0.9, roof[2] * 0.9]));
    } else if (o.tel === 'quatro') {
      var hh = Math.min(4.2, Math.max(1.6, Math.min(w, d) * 0.32)), W = w + ov * 2, D = d + ov * 2;
      parts.push({ geo: new THREE.ConeGeometry(0.70711, 1, 4, 1, true).rotateY(Math.PI / 4), m: new THREE.Matrix4().makeScale(W, hh, D).setPosition(0, H + hh / 2, 0), cor: roof });
      parts.push(Bx(W, 0.15, D, 0, H + 0.07, 0, [roof[0] * 0.8, roof[1] * 0.8, roof[2] * 0.8]));
    } else {     /* duas águas: cumeeira ao longo da largura */
      var hg = Math.min(4.6, Math.max(1.5, d * 0.36)), W2 = w + ov * 2, D2 = d + ov * 2, y0 = H, x0 = -W2 / 2, x1 = W2 / 2, zz = D2 / 2;
      var T = [
        [[x0, y0, -zz], [x1, y0, -zz], [x1, y0 + hg, 0]], [[x0, y0, -zz], [x1, y0 + hg, 0], [x0, y0 + hg, 0]],
        [[x0, y0, zz], [x1, y0 + hg, 0], [x1, y0, zz]], [[x0, y0, zz], [x0, y0 + hg, 0], [x1, y0 + hg, 0]],
        [[x0, y0, -zz], [x0, y0 + hg, 0], [x0, y0, zz]], [[x1, y0, -zz], [x1, y0, zz], [x1, y0 + hg, 0]]];
      parts.push({ geo: edPoli(T, new THREE.Vector3(0, y0 + hg * 0.3, 0), roof), m: null, cor: roof, pre: true });
      parts.push(Bx(0.6, 1.5, 0.6, w * 0.28, H + hg * 0.55, d * 0.12, [0.55, 0.3, 0.25]));
      /* empena da parede sob o telhado */
      var Tg = [[[-w / 2, H, d / 2 + 0.01], [w / 2, H, d / 2 + 0.01], [0, H + hg * (d / D2), d / 2 + 0.01]], [[-w / 2, H, -d / 2 - 0.01], [0, H + hg * (d / D2), -d / 2 - 0.01], [w / 2, H, -d / 2 - 0.01]]];
      void Tg;
    }
    var glass = [0.22, 0.32, 0.42], frame = [0.92, 0.92, 0.9];
    var cols = Math.max(1, Math.floor((w - 1.4) / 3)), rowsD = Math.max(1, Math.floor((d - 1.4) / 3));
    for (var fl = 0; fl < nF; fl++) {
      var wy = fl * 2.8 + 1.7;
      for (var c = 0; c < cols; c++) {
        var xs = (c + 0.5) * w / cols - w / 2;
        if (!(fl === 0 && Math.abs(xs) < 1.5)) { parts.push(Bx(1.3, 1.5, 0.08, xs, wy, d / 2 + 0.01, frame)); parts.push(Bx(1.0, 1.2, 0.12, xs, wy, d / 2 + 0.03, glass)); }
        parts.push(Bx(1.3, 1.5, 0.08, xs, wy, -d / 2 - 0.01, frame)); parts.push(Bx(1.0, 1.2, 0.12, xs, wy, -d / 2 - 0.03, glass));
      }
      for (var r = 0; r < rowsD; r++) {
        var zs = (r + 0.5) * d / rowsD - d / 2;
        [1, -1].forEach(function (sg) { parts.push(Bx(0.08, 1.5, 1.3, sg * (w / 2 + 0.01), wy, zs, frame)); parts.push(Bx(0.12, 1.2, 1.0, sg * (w / 2 + 0.03), wy, zs, glass)); });
      }
    }
    parts.push(Bx(1.15, 2.2, 0.14, 0, 1.1, d / 2 + 0.04, [0.36, 0.22, 0.12]));
    parts.push(Bx(2.0, 0.22, 0.9, 0, 0.11, d / 2 + 0.45, [0.6, 0.59, 0.57]));
    /* mescla: partes "pre" já estão no lugar */
    var norm = parts.filter(function (q) { return !q.pre; }), pre = parts.filter(function (q) { return q.pre; });
    var g = mesclarEd(norm, 'casa');
    if (pre.length) { var gp = pre[0].geo, P = [].concat(Array.from(g.attributes.position.array), Array.from(gp.attributes.position.array)), N = [].concat(Array.from(g.attributes.normal.array), Array.from(gp.attributes.normal.array)), Cc = [].concat(Array.from(g.attributes.color.array), Array.from(gp.attributes.color.array)); g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(Cc, 3)); edFlex(g, 'casa'); }
    return g;
  }
  function edKey(o) { return o.t === 'casa' ? ['c', o.w, o.d, o.n, o.tel, o.cp, o.ct].join('|') : o.t + '|' + o.e; }
  function edGeo(o) { var k = edKey(o); return ED.geoCache[k] || (ED.geoCache[k] = o.t === 'casa' ? geoCasa(o) : geoEspecie(o.t, o.e)); }
  var COL_R = { carvalho: 0.5, pinheiro: 0.4, araucaria: 0.45, palmeira: 0.3, eucalipto: 0.4, betula: 0.3, cipreste: 0.3, ipeamarelo: 0.4, iperosa: 0.4 };

  ED.vento = { value: new THREE.Vector3(0, 0.5, 0) };
  function matEd(tipo) {
    var casa = tipo === 'casa', base = tipo === 'gra' ? 0.16 : tipo === 'arb' ? 0.07 : 0.02;
    return new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { uTint: shared.uTint, uFogCol: shared.uFogCol, uFogDen: shared.uFogDen, uSunW: shared.uSunW, uSnowG: shared.uSnowG, uWind: ED.vento, uBase: { value: casa ? 0 : base }, uVeg: { value: casa ? 0 : 1 }, uLite: shared.uLite },
      vertexShader: 'attribute vec3 color; attribute float flex; uniform vec3 uWind; uniform float uBase; varying vec3 vC; varying vec3 vW; varying vec3 vN; varying float vF; void main(){ mat4 M=modelMatrix*instanceMatrix; vec4 w=M*vec4(position,1.0); float ph=uWind.x*1.6+M[3].x*0.9+M[3].z*0.7; float f2=flex*flex; float h=position.y*length(M[0].xyz); float g=sin(ph+w.x*0.25)+0.45*sin(ph*2.7+w.z*0.3+1.3); float a=uWind.y*f2; w.x+=a*(0.045*h+uBase)*(g+0.8); w.z+=a*(0.03*h+uBase*0.7)*cos(ph*0.9+w.x*0.2); vW=w.xyz; vN=normalize(mat3(M)*normal); vF=flex; vC=color*instanceColor; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: 'precision highp float; uniform vec3 uTint,uFogCol,uSunW; uniform float uFogDen,uVeg,uSnowG,uLite; varying vec3 vC; varying vec3 vW; varying vec3 vN; varying float vF; float h3(vec3 p){ p=fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); } float vn(vec3 x){ vec3 i=floor(x),f=fract(x); f=f*f*(3.0-2.0*f); return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); } void main(){ vec3 n=normalize(vN); if(!gl_FrontFacing) n=-n; vec3 L=normalize(uSunW); float d=dot(n,L); float l=0.34+0.66*max(d,0.0)+uVeg*0.16*max(-d,0.0)*vF; float ao=mix(1.0,mix(0.6,1.0,smoothstep(0.0,0.45,vF)),uVeg); vec3 vc=vC; if(uLite<0.5){ float dd=1.0-smoothstep(25.0,85.0,length(cameraPosition-vW)); if(dd>0.01){ float n1=vn(vW*2.1), n2=vn(vW*7.3); float tr=1.0-smoothstep(0.0,0.35,vF); float folha=uVeg*smoothstep(0.2,0.6,vF); float cas=tr*uVeg; float ped=1.0-uVeg; float rid=0.5+0.5*sin((vW.x*17.0+vW.z*13.0)+n1*5.0); float est=0.5+0.5*sin(vW.y*9.0+n1*4.0); float m=1.0; m*=mix(1.0,0.72+0.5*n2,folha*0.9); m*=mix(1.0,0.66+0.6*rid,cas*0.8); m*=mix(1.0,0.75+0.3*est+0.2*n2,ped*0.9); vc=vC*mix(1.0,m*(0.9+0.2*n1),dd); } } vec3 c=vc*l*ao*uTint; c=mix(c,vec3(0.93,0.95,0.98)*(0.55+0.45*l)*uTint,uSnowG*smoothstep(0.35,0.8,n.y)*0.9); float fd=length(cameraPosition-vW); float f=1.0-exp(-pow(uFogDen*fd,2.0)); gl_FragColor=vec4(mix(c,uFogCol,f),1.0); }'
    });
  }
  function matSombraEd() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ReplaceStencilOp,
      uniforms: { uSunW: shared.uSunW, uShK: shared.uShK },
      vertexShader: 'uniform vec3 uSunW; void main(){ mat4 M=modelMatrix*instanceMatrix; vec4 w=M*vec4(position,1.0); float base=M[3].y; vec3 L=normalize(uSunW); float ly=max(L.y,0.14); float hh=max(w.y-base,0.0); w.x-=L.x/ly*hh; w.z-=L.z/ly*hh; w.y=base+0.08; gl_Position=projectionMatrix*viewMatrix*w; }',
      fragmentShader: 'precision highp float; uniform float uShK; void main(){ gl_FragColor=vec4(0.02,0.03,0.04,clamp(uShK*0.95,0.0,0.6)); }'
    });
  }
  /* vento: balanço da vegetação (mais forte com chuva e temporal) */
  function edVento(now) {
    var amp = Math.max(0.15, 0.45 + 0.3 * Math.sin(now / 5200) * Math.sin(now / 2300) + 1.6 * WX.rain + 0.25 * WX.cover);
    ED.vento.value.set(now / 1000, amp, 0);
    shared.uWave.value.set(0.1 + 0.22 * amp, Math.min(1, Math.max(0, (amp - 0.9) / 1.2)), 0);
    if ((ED.grupo && ED.objs.length) || (VEG.grupo && walk.on)) dirty = true;
  }
  /* instancia tudo que foi colocado */
  function edBuild() {
    ED.rebuild = false;
    if (ED.grupo) { world.remove(ED.grupo); ED.grupo.children.forEach(function (m) { m.material.dispose(); m.dispose && m.dispose(); }); ED.grupo = null; }
    ED.hash = new Map(); ED.casas = [];
    var grupos = {};
    ED.objs.forEach(function (o) { (grupos[edKey(o)] = grupos[edKey(o)] || []).push(o); });
    var grupo = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), cor = new THREE.Color();
    Object.keys(grupos).forEach(function (k) {
      var arr = grupos[k], o0 = arr[0], im = new THREE.InstancedMesh(edGeo(o0), matEd(o0.t), arr.length); im.frustumCulled = false;
      arr.forEach(function (o, i) {
        e.set(0, o.r, 0); q.setFromEuler(e); pos.set(o.x, o.y, o.z); sc.setScalar(o.t === 'casa' ? 1 : o.s); M.compose(pos, q, sc); im.setMatrixAt(i, M);
        var tt = o.t === 'casa' ? 1 : o.c; cor.setRGB(tt, tt * (0.97 + 0.06 * edHn(i, o.x, 1)), tt * 0.98); im.setColorAt(i, cor);
        if (o.t === 'casa') ED.casas.push(o);
        else if (o.t === 'arv') { var key = Math.floor(o.x / 4) * 100003 + Math.floor(o.z / 4), a = ED.hash.get(key); if (!a) ED.hash.set(key, a = []); a.push(o.x, o.z, (COL_R[o.e] || 0.4) * o.s); }
      });
      grupo.add(im);
      if (o0.t !== 'gra') { var sm = new THREE.InstancedMesh(im.geometry, matSombraEd(), arr.length); sm.instanceMatrix = im.instanceMatrix; sm.frustumCulled = false; sm.renderOrder = 2; grupo.add(sm); }
    });
    ED.grupo = grupo; world.add(grupo); dirty = true;
  }
  function edColisaoCasas(x, z) {
    for (var i = 0; i < ED.casas.length; i++) {
      var o = ED.casas[i], dx = x - o.x, dz = z - o.z, rr = Math.hypot(o.w, o.d) / 2 + 2; if (dx * dx + dz * dz > rr * rr) continue;
      var c = Math.cos(o.r), s = Math.sin(o.r), lx = dx * c - dz * s, lz = dx * s + dz * c, hx = o.w / 2 + 0.4, hz = o.d / 2 + 0.4;
      if (Math.abs(lx) < hx && Math.abs(lz) < hz) {
        var px = hx - Math.abs(lx), pz = hz - Math.abs(lz);
        if (px < pz) lx = Math.sign(lx || 1) * hx; else lz = Math.sign(lz || 1) * hz;
        x = o.x + lx * c + lz * s; z = o.z - lx * s + lz * c;
      }
    }
    return [x, z];
  }

  /* ---------- relevo ---------- */
  function normaisDe(g) {
    g.computeVertexNormals();
    var n = g.attributes.normal, step = Math.max(1, Math.floor(n.count / 2000)), s = 0, i;
    for (i = 0; i < n.count; i += step) s += n.getY(i);
    if (s < 0) { for (i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i)); }
    n.needsUpdate = true;
  }

  /* ---------- água (máscara por bloco: R presença, G profundidade) ---------- */
  function edUvMap(bl) {
    if (bl.edUV) return bl.edUV;
    var geo = bl.mesh.geometry, p = geo.attributes.position, uv = geo.attributes.uv, umin = 9, umax = -9, vmin = 9, vmax = -9, xu0, xu1, zv0, zv1;
    for (var i = 0; i < p.count; i++) {
      var u = uv.getX(i), v = uv.getY(i);
      if (u < umin) { umin = u; xu0 = p.getX(i); } if (u > umax) { umax = u; xu1 = p.getX(i); }
      if (v < vmin) { vmin = v; zv0 = p.getZ(i); } if (v > vmax) { vmax = v; zv1 = p.getZ(i); }
    }
    if (umax - umin < 1e-5 || vmax - vmin < 1e-5) return null;
    return (bl.edUV = { umin: umin, vmin: vmin, xu0: xu0, zv0: zv0, tam: (xu1 - xu0) / (umax - umin), sz: (zv1 - zv0) / (vmax - vmin) });
  }
  /* ---------- colocar objetos ---------- */
  /* ---------- superfícies: areia (fofa) e neve (muito fofa) ---------- */
  function edSurfCanvas(bl) {
    if (bl.edS) return bl.edS;
    var cv = document.createElement('canvas'); cv.width = cv.height = 1024;
    var ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 1024, 1024);
    var tex = texFrom(cv, false); bl.edStex = tex; var u = bl.mesh.material.uniforms; u.uSurf.value = tex; u.uHasSurf.value = 1;
    return (bl.edS = cv);
  }
  function edSurfSnap(bl) { if (ED.snap && ED.snap.s && !ED.snap.s.has(bl)) { var cv = edSurfCanvas(bl); ED.snap.s.set(bl, cv.getContext('2d').getImageData(0, 0, 1024, 1024)); } }
  var SURF_COR = { areia: '255,0,0', neve: '0,255,0', limpasup: '0,0,0' };
  /* pincel redondo */
  function edSurfRect(x0, z0, x1, z1, tipo) {
    state.blocks.forEach(function (bl) {
      var bb = bl.mesh.geometry.boundingBox; if (x1 < bb.min.x || x0 > bb.max.x || z1 < bb.min.z || z0 > bb.max.z) return;
      var m = edUvMap(bl); if (!m) return; if (tipo === 'limpasup' && !bl.edS) return;
      edSurfSnap(bl); var cv = edSurfCanvas(bl), ctx = cv.getContext('2d');
      var ua = m.umin + (x0 - m.xu0) / m.tam, ub = m.umin + (x1 - m.xu0) / m.tam, va = m.vmin + (z0 - m.zv0) / m.sz, vb = m.vmin + (z1 - m.zv0) / m.sz;
      ctx.fillStyle = 'rgb(' + SURF_COR[tipo] + ')'; ctx.fillRect(Math.min(ua, ub) * cv.width, Math.min(va, vb) * cv.height, Math.abs(ub - ua) * cv.width, Math.abs(vb - va) * cv.height);
      bl.edSdata = null; bl.edStex.needsUpdate = true;
    });
    ED.mudou = true; dirty = true;
  }
  /* quanto de areia e de neve há no ponto onde o jogador pisa (0 a 1) */
  function surfAt(t) {
    var bl = t && t.block; if (!bl || !bl.edS) return null;
    if (!bl.edSdata) bl.edSdata = bl.edS.getContext('2d').getImageData(0, 0, 1024, 1024).data;
    var i = (Math.min(1023, Math.max(0, Math.floor(t.v * 1024))) * 1024 + Math.min(1023, Math.max(0, Math.floor(t.u * 1024)))) * 4;
    return { a: bl.edSdata[i] / 255, n: bl.edSdata[i + 1] / 255 };
  }

  /* ---------- preencher uma área (retângulo de qualquer tamanho) ---------- */
  /* ---------- ciclo de pincelada ---------- */
  /* ---------- salvar / exportar / carregar ---------- */
  /* ---------- interface ---------- */
  var POS = criarPos(THREE, renderer, scene, camera);
  var FPS = { el: null, n: 0, t0: performance.now(), ver: true, fps: 0, ms: 0, acc: 0 };
  (function () {
    var el = document.createElement('div'); el.id = 'fpsBox'; el.style.cssText = 'position:fixed;left:352px;top:64px;z-index:20;background:rgba(10,16,22,.72);color:#bfe3ff;font:12px/1.4 ui-monospace,monospace;padding:5px 8px;border-radius:6px;pointer-events:none;white-space:pre';
    document.body.appendChild(el); FPS.el = el;
    window.addEventListener('keydown', function (e) { if ((e.key === 'f' || e.key === 'F') && e.shiftKey) { FPS.ver = !FPS.ver; el.style.display = FPS.ver ? '' : 'none'; } });
  })();
  var GOV = { on: true, nivel: 0, baixo: 0, alto: 0, dpr: 0 };
  function govAplica() {
    CENA.economia(GOV.nivel);
    if (!GOV.dpr) GOV.dpr = renderer.getPixelRatio();
    renderer.setPixelRatio(GOV.nivel >= 4 ? Math.min(GOV.dpr, 0.75) : GOV.nivel >= 3 ? Math.min(GOV.dpr, 1) : GOV.dpr); resize();
    if (GOV.nivel >= 1) { POS.cfg.bloom = false; POS.cfg.luz = false; if ($('chkBloom')) $('chkBloom').checked = false; if ($('chkLuz')) $('chkLuz').checked = false; }
    dirty = true;
  }
  if ($('chkEco')) $('chkEco').addEventListener('change', function (e) { GOV.on = e.target.checked; if (!GOV.on && GOV.nivel) { GOV.nivel = 0; govAplica(); } });
  function govTick(fps) {
    if (!GOV.on || !walk.on) { GOV.baixo = GOV.alto = 0; return; }
    if (fps < 24) { GOV.alto = 0; if (++GOV.baixo >= 6 && GOV.nivel < 4) { GOV.nivel++; GOV.baixo = 0; govAplica(); } }
    else if (fps > 58) { GOV.baixo = 0; if (++GOV.alto >= 30 && GOV.nivel > 0) { GOV.nivel--; GOV.alto = 0; govAplica(); } }
    else GOV.baixo = GOV.alto = 0;
  }
  function fpsTick(now, dtMs) {
    FPS.n++; FPS.acc += dtMs;
    if (now - FPS.t0 >= 500) {
      FPS.fps = FPS.n * 1000 / (now - FPS.t0); govTick(FPS.fps); FPS.ms = FPS.acc / FPS.n; FPS.n = 0; FPS.acc = 0; FPS.t0 = now;
      var i = POS.stats;
      FPS.el.textContent = Math.round(FPS.fps) + ' FPS · ' + FPS.ms.toFixed(1) + ' ms\n' + i.calls + ' chamadas · ' + (i.triangles / 1000).toFixed(0) + ' mil tri\nrelevo oculta: ' + (CENA.cul.ocultos + CENA.cul.blocosOcultos) + ' · LOD baixo: ' + CENA.cul.baixo + '\nEconomia automática: nível ' + GOV.nivel + (GOV.on ? '' : ' (desligada)') + '\nShift+F oculta';
    }
  }
  function tick(now) {
    requestAnimationFrame(tick);
    var dt = Math.min(0.1, (now - lastT) / 1000);
    lastT = now;
    var moving = !walk.on && (keys.w || keys.a || keys.s || keys.d || keys.q || keys.e);
    if (moving) { applyKeys(dt); dirty = true; }
    if (walk.on) updateWalk(dt);
    var cpx = walk.on ? walk.pos.x : controls.target.x, cpz = walk.on ? walk.pos.z : controls.target.z; if (walk.grids) { var dcam = walk.on ? 0 : camera.position.distanceTo(controls.target); CENA.tick(dt, cpx, cpz, walk.on); FAUNA.tick(dt, cpx, cpz, walk.on, walk.on ? 170 : Math.min(1200, Math.max(200, dcam * 0.8)), walk.on ? 1 : Math.min(6, Math.max(1, dcam / 250))); } sunTick(dt); ceuTick(); climaTick(dt); edVento(now); streamTick(now); miniTick(now);
    if (state.hasWater && shared.uWaterOn.value && shared.uWQ.value > 0.5) { shared.uTime.value = now / 1000; dirty = true; }
    if (!walk.on && controls.update()) dirty = true;
    if (!dirty) return;
    dirty = false;
    var d = walk.on ? 1e9 : camera.position.distanceTo(controls.target);
    if (!walk.on) {
    var near = Math.max(0.2, d / 300), far = Math.max(d * 60, state.span * 8);
    if (Math.abs(near - lastNear) > lastNear * 0.05 || Math.abs(far - lastFar) > lastFar * 0.05) {
      camera.near = near; camera.far = far; camera.updateProjectionMatrix();
      lastNear = near; lastFar = far;
    }
    }
    camera.updateMatrixWorld();
    shared.uLight.value.copy(lightWorld).transformDirection(camera.matrixWorldInverse);
    [hoverMk, mk[0], mk[1]].forEach(function (m) {
      if (m.visible) m.scale.setScalar(camera.position.distanceTo(m.position) * 0.006);
    });
    $('needle').style.transform = 'rotate(' + (walk.on ? -walk.yaw : controls.getAzimuthalAngle()) + 'rad)';
    POS.render(lightWorld);
    fpsTick(now, now - (FPS.last || now)); FPS.last = now;
  }
  requestAnimationFrame(tick);

  /* ---------- Mapas grandes: blocos perto/longe (streaming), mapa, minimapa, viagem rápida e caminho ---------- */
  var STR = { on: true, raio: 700, t: 0, perto: 0, longe: 0, tris: 0 };
  /* malha simplificada de um bloco, feita da grade de alturas (a malha completa continua na memória, mas sai da placa de vídeo quando o bloco está longe) */
  function lodDe(bl) {
    var g = walk.grids && walk.grids.filter(function (q) { return q.block === bl; })[0]; if (!g) return null;
    var st = Math.max(1, Math.ceil(Math.max(g.w, g.h) / 96)), nx = Math.ceil((g.w - 1) / st) + 1, nz = Math.ceil((g.h - 1) / st) + 1;
    var pos = [], uv = [], ok = new Uint8Array(nx * nz), i, j;
    for (j = 0; j < nz; j++) for (i = 0; i < nx; i++) {
      var gx = Math.min(g.w - 1, i * st), gz = Math.min(g.h - 1, j * st), k = gz * g.w + gx, h = g.H[k], kk = k;
      if (Number.isNaN(h)) { for (var dz = -st; dz <= st && Number.isNaN(h); dz++) for (var dx = -st; dx <= st; dx++) { var ax = gx + dx, az = gz + dz; if (ax < 0 || az < 0 || ax >= g.w || az >= g.h) continue; var k2 = az * g.w + ax; if (!Number.isNaN(g.H[k2])) { h = g.H[k2]; kk = k2; break; } } }
      if (!Number.isNaN(h)) ok[j * nx + i] = 1; else h = 0;
      pos.push(g.x0 + gx * g.cell, h, g.z0 + gz * g.cell); uv.push(g.U[kk], g.V[kk]);
    }
    var idx = [], q = function (a, b, c) { idx.push(a, b, c); };
    for (j = 0; j < nz - 1; j++) for (i = 0; i < nx - 1; i++) {
      var a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      if (ok[a] && ok[b] && ok[c] && ok[d]) { q(a, c, b); q(b, c, d); }
    }
    /* saia nas bordas externas: esconde a fresta entre malha longe e malha perto */
    var base = pos.length / 3, sk = function (a, b) { if (!ok[a] || !ok[b]) return; var n = pos.length / 3; pos.push(pos[a * 3], pos[a * 3 + 1] - 7, pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1] - 7, pos[b * 3 + 2]); uv.push(uv[a * 2], uv[a * 2 + 1], uv[b * 2], uv[b * 2 + 1]); q(a, n, b); q(b, n, n + 1); q(a, b, n); q(b, n + 1, n); };
    for (i = 0; i < nx - 1; i++) { sk(i, i + 1); sk((nz - 1) * nx + i, (nz - 1) * nx + i + 1); }
    for (j = 0; j < nz - 1; j++) { sk(j * nx, (j + 1) * nx); sk(j * nx + nx - 1, (j + 1) * nx + nx - 1); }
    if (!idx.length) return null;
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx);
    geo.computeVertexNormals(); var nn = geo.attributes.normal; for (var v = 0; v < nn.count; v++) if (nn.getY(v) < 0) nn.setXYZ(v, -nn.getX(v), -nn.getY(v), -nn.getZ(v));
    geo.computeBoundingBox(); geo.computeBoundingSphere();
    var m = new THREE.Mesh(geo, bl.mesh.material); m.renderOrder = bl.mesh.renderOrder; m.visible = false; world.add(m); m.userData.tris = idx.length / 3;
    return m;
  }
  function lodLimpar() { state.blocks.forEach(function (bl) { if (bl.lod) { world.remove(bl.lod); bl.lod.geometry.dispose(); bl.lod = null; } bl.far = false; }); }
  function streamTick(now, forcar) {
    if (!forcar && now - STR.t < 250) return; STR.t = now;
    var ativo = STR.on && walk.on && walk.grids && state.blocks.length > 1 && !ED.on, px = walk.pos.x, pz = walk.pos.z, mud = false, np = 0, nl = 0, tr = 0;
    state.blocks.forEach(function (bl) {
      var bb = bl.mesh.geometry.boundingBox, d = Math.hypot(Math.max(bb.min.x - px, 0, px - bb.max.x), Math.max(bb.min.z - pz, 0, pz - bb.max.z));
      var longe = ativo && (bl.far ? d > STR.raio : d > STR.raio * 1.3);
      if (longe && !bl.lod) { bl.lod = lodDe(bl); if (!bl.lod) longe = false; }
      if (longe !== !!bl.far) {
        mud = true; bl.far = longe;
        if (longe) { if (bl.bed) { world.remove(bl.bed); bl.bed.geometry.dispose(); bl.bed = null; } bl.mesh.visible = false; bl.lod.visible = !bl.oculto; bl.mesh.geometry.dispose(); }
        else { bl.mesh.visible = !bl.oculto; if (bl.lod) bl.lod.visible = false; if (walk.on) { bedDe(bl); if (bl.bed) bl.bed.visible = true; } }
      }
      if (bl.far) { nl++; tr += bl.lod.userData.tris; } else { np++; tr += bl.tris; }
    });
    STR.perto = np; STR.longe = nl; STR.tris = tr; if (mud) dirty = true;
  }

  /* ----- mapa ----- */
  var MAPA = { cv: null, box: null, for_: null, rota: null, aberto: false };
  function mapaBuild() {
    if (!walk.grids) buildWalkGrids();
    if (MAPA.for_ === walk.grids && MAPA.cv) return;
    var x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    walk.grids.forEach(function (q) { x0 = Math.min(x0, q.x0); z0 = Math.min(z0, q.z0); x1 = Math.max(x1, q.x1); z1 = Math.max(z1, q.z1); });
    var mw = x1 - x0, mh = z1 - z0, S = 1024, cw = mw >= mh ? S : Math.max(64, Math.round(S * mw / mh)), ch = mw >= mh ? Math.max(64, Math.round(S * mh / mw)) : S;
    var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch; var cx = cv.getContext('2d', { willReadFrequently: true });
    cx.fillStyle = '#10181c'; cx.fillRect(0, 0, cw, ch);
    walk.grids.forEach(function (q) { var im = q.block.baseTex && q.block.baseTex.image; if (!im) return; try { cx.drawImage(im, (q.x0 - x0) / mw * cw, (q.z0 - z0) / mh * ch, (q.x1 - q.x0) / mw * cw + 1, (q.z1 - q.z0) / mh * ch + 1); } catch (e) {} });
    var id = cx.getImageData(0, 0, cw, ch), D = id.data, px = mw / cw, i, j;
    for (j = 0; j < ch; j++) for (i = 0; i < cw; i++) {
      var x = x0 + (i + 0.5) * px, z = z0 + (j + 0.5) * px * (mh / ch) / (mw / cw) * (cw / ch) * (ch / cw) , o = (j * cw + i) * 4;
      z = z0 + (j + 0.5) * (mh / ch);
      var t = terrainAt(x, z);
      if (!t) { D[o] = 16; D[o + 1] = 24; D[o + 2] = 28; D[o + 3] = 255; continue; }
      var ws = waterState(x, z, t);
      if (ws.wm > 0.5) { var pr = Math.min(1, Math.max(0, (ws.surface - ws.bottom) / 8)); D[o] = 30 - 14 * pr; D[o + 1] = 110 - 40 * pr; D[o + 2] = 160 - 30 * pr; continue; }
      var ta = terrainAt(x + px * 2, z - px * 2), tb = terrainAt(x - px * 2, z + px * 2), sh = ta && tb ? Math.max(-0.35, Math.min(0.35, (ta.h - tb.h) / (px * 4) * 1.4)) : 0, f = 1 + sh;
      D[o] = Math.min(255, D[o] * f); D[o + 1] = Math.min(255, D[o + 1] * f); D[o + 2] = Math.min(255, D[o + 2] * f);
    }
    cx.putImageData(id, 0, 0);
    MAPA.cv = cv; MAPA.box = [x0, z0, mw, mh]; MAPA.for_ = walk.grids;
  }
  function mapaXY(x, z) { var b = MAPA.box; return [(x - b[0]) / b[2] * MAPA.cv.width, (z - b[1]) / b[3] * MAPA.cv.height]; }
  function mapaDesenha() {
    var cv = $('mapaCv'); if (!MAPA.cv) return; cv.width = MAPA.cv.width; cv.height = MAPA.cv.height;
    var c = cv.getContext('2d'); c.drawImage(MAPA.cv, 0, 0);
    var s = cv.width / 1024;
    c.lineWidth = 2 * s; c.strokeStyle = 'rgba(255,255,255,.35)';
    walk.grids.forEach(function (q) { var a = mapaXY(q.x0, q.z0), b = mapaXY(q.x1, q.z1); c.strokeRect(a[0], a[1], b[0] - a[0], b[1] - a[1]); });
    if (MAPA.rota) { c.strokeStyle = '#ffd35a'; c.lineWidth = 3 * s; c.beginPath(); MAPA.rota.forEach(function (p, k) { var m = mapaXY(p[0], p[1]); k ? c.lineTo(m[0], m[1]) : c.moveTo(m[0], m[1]); }); c.stroke(); var u = MAPA.rota[MAPA.rota.length - 1], mu = mapaXY(u[0], u[1]); c.fillStyle = '#ffd35a'; c.beginPath(); c.arc(mu[0], mu[1], 6 * s, 0, 7); c.fill(); }
    var pp = mapaXY(walk.pos.x, walk.pos.z); c.save(); c.translate(pp[0], pp[1]); c.rotate(-walk.yaw); c.fillStyle = '#ff5a4a'; c.strokeStyle = '#fff'; c.lineWidth = 2 * s;
    c.beginPath(); c.moveTo(0, -11 * s); c.lineTo(7 * s, 9 * s); c.lineTo(0, 5 * s); c.lineTo(-7 * s, 9 * s); c.closePath(); c.fill(); c.stroke(); c.restore();
  }
  function mapaAbrir(v) {
    if (!walk.on && v) return; MAPA.aberto = v; $('mapa').hidden = !v;
    if (!v && walk.on) { try { var pl = canvas.requestPointerLock(); if (pl && pl.catch) pl.catch(function () {}); } catch (e3) {} }
    if (v) { walk.locked = false; if (document.pointerLockElement === canvas) document.exitPointerLock(); mapaBuild(); mapaDesenha(); $('mapaInfo').textContent = STR.perto + ' bloco(s) perto · ' + STR.longe + ' longe · clique para viajar · botão direito traça a rota'; }
  }
  function mapaPonto(e) {
    var cv = $('mapaCv'), r = cv.getBoundingClientRect(), b = MAPA.box;
    return [b[0] + (e.clientX - r.left) / r.width * b[2], b[1] + (e.clientY - r.top) / r.height * b[3]];
  }
  function viajarPara(x, z) {
    var t = terrainAt(x, z); if (!t) { var pr = achaTerrenoPerto(x, z); if (!pr) return false; x = pr[0]; z = pr[1]; t = terrainAt(x, z); }
    walk.pos.set(x, t.h + 0.3, z); walk.vy = 0; walk.swim = false; PER.seguro = null; STR.t = 0; streamTick(performance.now(), true);
    var ws = waterState(x, z, t); if (ws.wm > 0.5) walk.pos.y = Math.max(ws.bottom, ws.surface - 1.6);
    dirty = true; return true;
  }
  $('mapa').addEventListener('click', function (e) { if (e.target === $('mapaFechar')) return; if (e.target !== $('mapaCv')) return; var p = mapaPonto(e); if (viajarPara(p[0], p[1])) { mapaAbrir(false); setStatus('Viagem rápida concluída.', 'ok'); } });
  $('mapa').addEventListener('contextmenu', function (e) { e.preventDefault(); if (e.target !== $('mapaCv')) return; var p = mapaPonto(e), c = caminho(walk.pos.x, walk.pos.z, p[0], p[1]); MAPA.rota = c; mapaDesenha(); var d = 0; if (c) for (var i = 1; i < c.length; i++) d += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]); $('mapaInfo').textContent = c ? 'Rota: ' + c.length + ' pontos · ' + Math.round(d) + ' m' : 'Sem caminho até lá (água funda ou fora da área).'; });
  $('mapaFechar').addEventListener('click', function () { mapaAbrir(false); });
  window.addEventListener('keydown', function (e) { if (!walk.on) return; var k = e.key.toLowerCase(); if (k === 'm' || (MAPA.aberto && k === 'escape')) { mapaAbrir(!MAPA.aberto); e.preventDefault(); } });
  var miniT = 0;
  function miniTick(now) {
    var cv = $('mini'); if (!walk.on || MAPA.aberto) { if (!cv.hidden) cv.hidden = true; return; }
    if (cv.hidden) cv.hidden = false; if (now - miniT < 120) return; miniT = now;
    if (MAPA.for_ !== walk.grids) { if (!MAPA.pend) { MAPA.pend = true; setTimeout(function () { try { mapaBuild(); } catch (e) { console.warn(e); } MAPA.pend = false; }, 30); } return; }
    var c = cv.getContext('2d'), S = cv.width, R = 220, b = MAPA.box, k = MAPA.cv.width / b[2], p = mapaXY(walk.pos.x, walk.pos.z);
    c.save(); c.fillStyle = '#10181c'; c.fillRect(0, 0, S, S); c.translate(S / 2, S / 2); c.rotate(walk.yaw); var z = S / (2 * R * k);
    c.scale(z, z); c.drawImage(MAPA.cv, -p[0], -p[1]); c.restore();
    c.fillStyle = '#ff5a4a'; c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(S / 2, S / 2 - 8); c.lineTo(S / 2 + 6, S / 2 + 7); c.lineTo(S / 2, S / 2 + 3); c.lineTo(S / 2 - 6, S / 2 + 7); c.closePath(); c.fill(); c.stroke();
  }

  /* ----- caminho para NPCs (A* numa grade grossa de todo o mapa) ----- */
  var NAV = { for_: null };
  function navBuild() {
    if (!walk.grids) buildWalkGrids();
    if (NAV.for_ === walk.grids) return;
    var x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    walk.grids.forEach(function (q) { x0 = Math.min(x0, q.x0); z0 = Math.min(z0, q.z0); x1 = Math.max(x1, q.x1); z1 = Math.max(z1, q.z1); });
    var cs = Math.max(4, Math.max(x1 - x0, z1 - z0) / 600), w = Math.ceil((x1 - x0) / cs) + 1, h = Math.ceil((z1 - z0) / cs) + 1;
    var H = new Float32Array(w * h).fill(NaN), W = new Uint8Array(w * h), i, j;
    for (j = 0; j < h; j++) for (i = 0; i < w; i++) { var x = x0 + i * cs, z = z0 + j * cs, t = terrainAt(x, z); if (!t) continue; H[j * w + i] = t.h; var ws = waterState(x, z, t); W[j * w + i] = ws.wm > 0.5 ? (ws.surface - ws.bottom > 1.3 ? 2 : 1) : 0; }
    NAV.x0 = x0; NAV.z0 = z0; NAV.cs = cs; NAV.w = w; NAV.h = h; NAV.H = H; NAV.W = W; NAV.for_ = walk.grids;
  }
  function navCusto(a, b, diag) {
    var H = NAV.H; if (Number.isNaN(H[b]) || NAV.W[b] === 2) return -1;
    var dh = Math.abs(H[b] - H[a]), run = NAV.cs * (diag ? 1.4142 : 1), incl = dh / run;
    if (incl > 0.9) return -1;                                     /* íngreme demais */
    return run * (1 + incl * 4 + (NAV.W[b] === 1 ? 1.5 : 0));      /* subida e água rasa custam mais */
  }
  function caminho(xa, za, xb, zb) {
    navBuild(); var w = NAV.w, h = NAV.h, cs = NAV.cs;
    var near = function (x, z) { var ci = Math.round((x - NAV.x0) / cs), cj = Math.round((z - NAV.z0) / cs), best = -1, bd = 1e9; for (var r = 0; r <= 12; r++) { for (var dj = -r; dj <= r; dj++) for (var di = -r; di <= r; di++) { if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue; var i = ci + di, j = cj + dj; if (i < 0 || j < 0 || i >= w || j >= h) continue; var k = j * w + i; if (Number.isNaN(NAV.H[k]) || NAV.W[k] === 2) continue; var d = di * di + dj * dj; if (d < bd) { bd = d; best = k; } } if (best >= 0) return best; } return -1; };
    var s = near(xa, za), g = near(xb, zb); if (s < 0 || g < 0) return null;
    var N = w * h, gS = new Float32Array(N).fill(1e30), par = new Int32Array(N).fill(-1), fechado = new Uint8Array(N), heap = [];
    var gx = g % w, gz = (g / w) | 0, hf = function (k) { return Math.hypot((k % w) - gx, ((k / w) | 0) - gz) * cs; };
    var push = function (k, f) { heap.push([f, k]); var i = heap.length - 1; while (i > 0) { var p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; var t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p; } };
    var pop = function () { var top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; var i = 0; for (;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[m]; heap[m] = heap[i]; heap[i] = t; i = m; } } return top; };
    gS[s] = 0; push(s, hf(s)); var achou = false, it = 0;
    while (heap.length && it++ < 3e6) {
      var k = pop()[1]; if (fechado[k]) continue; fechado[k] = 1; if (k === g) { achou = true; break; }
      var ci = k % w, cj = (k / w) | 0;
      for (var dj = -1; dj <= 1; dj++) for (var di = -1; di <= 1; di++) {
        if (!di && !dj) continue; var ni = ci + di, nj = cj + dj; if (ni < 0 || nj < 0 || ni >= w || nj >= h) continue; var nk = nj * w + ni; if (fechado[nk]) continue;
        if (di && dj && (Number.isNaN(NAV.H[cj * w + ni]) || Number.isNaN(NAV.H[nj * w + ci]))) continue;   /* não corta quina */
        var c = navCusto(k, nk, di && dj); if (c < 0) continue; var ng = gS[k] + c;
        if (ng < gS[nk]) { gS[nk] = ng; par[nk] = k; push(nk, ng + hf(nk)); }
      }
    }
    if (!achou) return null;
    var pts = []; for (var q = g; q >= 0; q = par[q]) pts.push([NAV.x0 + (q % w) * cs, NAV.z0 + ((q / w) | 0) * cs]); pts.reverse();
    /* suaviza: tira pontos quando a linha reta entre dois pontos é livre */
    var livre = function (a, b) { var n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (cs * 0.5)), lh = null; for (var u = 1; u < n; u++) { var x = a[0] + (b[0] - a[0]) * u / n, z = a[1] + (b[1] - a[1]) * u / n, i = Math.round((x - NAV.x0) / cs), j = Math.round((z - NAV.z0) / cs), kk = j * w + i; if (Number.isNaN(NAV.H[kk]) || NAV.W[kk] === 2) return false; if (lh !== null && Math.abs(NAV.H[kk] - lh) / (cs * 0.5) > 0.9) return false; lh = NAV.H[kk]; } return true; };
    var out = [pts[0]], a0 = 0; while (a0 < pts.length - 1) { var b0 = pts.length - 1; while (b0 > a0 + 1 && !livre(pts[a0], pts[b0])) b0--; out.push(pts[b0]); a0 = b0; }
    out[0] = [xa, za]; out[out.length - 1] = [xb, zb]; return out;
  }


  /* ---------- pacotes e edições salvos neste navegador ---------- */
  function pkIdb() { return new Promise(function (res, rej) { var q = indexedDB.open('vertice-pacotes', 1); q.onupgradeneeded = function () { q.result.createObjectStore('p'); }; q.onsuccess = function () { res(q.result); }; q.onerror = function () { rej(q.error); }; }); }
  function idbTudo(db, loja) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(loja), st = tx.objectStore(loja), out = [], c = st.openCursor();
      c.onsuccess = function () { var cur = c.result; if (cur) { out.push({ k: cur.key, v: cur.value }); cur.continue(); } else res(out); }; c.onerror = function () { rej(c.error); };
    });
  }
  function mb(n) { return (n / 1048576).toFixed(n > 1048576 * 10 ? 0 : 1) + ' MB'; }
  async function pkRender() {
    var box = $('pkLista'); if (!box) return;
    try {
      var db = await pkIdb(), itens = await idbTudo(db, 'p'); box.textContent = '';
      if (!itens.length) box.textContent = 'Nenhum pacote salvo ainda.';
      itens.sort(function (a, b) { return b.v.data - a.v.data; }).forEach(function (it) {
        var row = document.createElement('div'); row.className = 'pkRow';
        var nm = document.createElement('span'); nm.textContent = it.v.nome + ' · ' + mb(it.v.tam) + ' · ' + new Date(it.v.data).toLocaleDateString('pt-BR'); row.appendChild(nm);
        [['Abrir', 'abrir'], ['Adicionar', 'add'], ['Excluir', 'del']].forEach(function (b) {
          var bt = document.createElement('button'); bt.className = 'btn small'; bt.type = 'button'; bt.textContent = b[0];
          bt.addEventListener('click', async function () {
            if (b[1] === 'del') { if (!confirm('Excluir "' + it.v.nome + '" deste navegador?')) return; var d2 = await pkIdb(); await new Promise(function (rs) { var t = d2.transaction('p', 'readwrite'); t.objectStore('p').delete(it.k); t.oncomplete = rs; }); pkRender(); return; }
            if (b[1] === 'add' && !state.blocks.length) { setStatus('Abra um pacote primeiro.', 'warn'); return; }
            for (var i = 0; i < it.v.packs.length; i++) { var pa = it.v.packs[i]; while (busy) await new Promise(function (rs) { setTimeout(rs, 200); }); await loadFromList(pa.lista, pa.label, b[1] === 'add' || i > 0); }
          });
          row.appendChild(bt);
        }); box.appendChild(row);
      });
    } catch (e) { box.textContent = 'Não consegui ler o armazenamento do navegador: ' + e.message; }
  }
  $('pkSalvar').addEventListener('click', async function () {
    if (!state.blocks.length || !state.packsRaw || !state.packsRaw.length) { setStatus('Abra um pacote primeiro.', 'warn'); return; }
    var nome = prompt('Nome para este mapa salvo no navegador:', state.packsRaw[0].label); if (!nome) return;
    try {
      var tam = 0; state.packsRaw.forEach(function (pa) { pa.lista.forEach(function (f) { tam += f.size || 0; }); });
      var db = await pkIdb(); await new Promise(function (res, rej) { var t = db.transaction('p', 'readwrite'); t.objectStore('p').put({ nome: nome, data: Date.now(), tam: tam, packs: state.packsRaw.map(function (pa) { return { label: pa.label, lista: pa.lista }; }) }, nome); t.oncomplete = res; t.onerror = function () { rej(t.error); }; });
      setStatus('Salvo neste navegador: ' + nome + ' (' + mb(tam) + ').', 'ok'); pkRender();
    } catch (e) { setStatus('Não consegui salvar (' + e.message + '). O navegador pode ter pouco espaço.', 'err'); }
  });
  pkRender();

  $('selCor').addEventListener('change', function () { POS.cfg.grade = this.value; dirty = true; });
  $('chkBloom').addEventListener('change', function () { POS.cfg.bloom = this.checked; dirty = true; });
  $('chkLuz').addEventListener('change', function () { POS.cfg.luz = this.checked; dirty = true; });
  $('chkDet').addEventListener('change', function () { CENA.detalheLigar(this.checked); });
  aplicaQual($('selQual').value);
  $('selCor').value = POS.cfg.grade; $('chkBloom').checked = POS.cfg.bloom; $('chkLuz').checked = POS.cfg.luz;
  $('chkCena').addEventListener('change', function () { CENA.ligar(this.checked); });
  $('chkFlor').addEventListener('change', function () { CENA.arvoresLigar(this.checked); });
  $('selFauna').addEventListener('change', function () { FAUNA.nivel(parseInt(this.value, 10)); });
  /* ---------- Abrir arquivos ---------- */
  $('btnFolder').addEventListener('click', function () { $('inFolder').click(); });
  $('btnFiles').addEventListener('click', function () { $('inFiles').click(); });
  async function loadLast() {
    try {
      var p = await lerPacote();
      if (!p) { setStatus('Nenhum pacote exportado por este navegador ainda. Exporte pelo mapa e volte aqui.', 'warn'); return false; }
      await loadFromList([new File([p.blob], 'area3d.zip')], 'último pacote exportado');
      return true;
    } catch (err) { setStatus('Não foi possível abrir o último pacote: ' + (err && err.message || err), 'err'); return false; }
  }
  function fromInput(input) {
    return function () {
      var fl = Array.prototype.slice.call(input.files);
      if (!fl.length) return;
      var label = fl[0].webkitRelativePath ? fl[0].webkitRelativePath.split('/')[0] : (fl.length === 1 ? fl[0].name : fl.length + ' arquivos');
      loadFromList(fl, label);
      input.value = '';
    };
  }
  $('btnAdd').addEventListener('click', function () { if (!state.blocks.length) { setStatus('Abra um pacote primeiro; depois dá para adicionar outros ao lado.', 'warn'); return; } $('inAdd').click(); });
  $('inAdd').addEventListener('change', function () {
    var fl = Array.prototype.slice.call($('inAdd').files); if (!fl.length) return;
    var nome = fl.length === 1 ? fl[0].name.replace(/\.zip$/i, '') : (fl[0].webkitRelativePath ? fl[0].webkitRelativePath.split('/')[0] : fl.length + ' arquivos');
    loadFromList(fl, nome, true); $('inAdd').value = '';
  });
  $('inFolder').addEventListener('change', fromInput($('inFolder')));
  $('inFiles').addEventListener('change', fromInput($('inFiles')));

  var dragDepth = 0;
  window.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth++; $('dropzone').classList.add('show'); });
  window.addEventListener('dragleave', function (e) { e.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropzone').classList.remove('show'); });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    e.preventDefault();
    dragDepth = 0; $('dropzone').classList.remove('show');
    var dt = e.dataTransfer;
    if (!dt) return;
    filesFromDrop(dt).then(function (files) {
      if (!files.length) return;
      var label = files.length === 1 ? files[0].name : files.length + ' arquivos';
      loadFromList(files, label);
    }).catch(function (err) { setStatus(String(err && err.message || err), 'err'); });
  });

  /* ---------- Exemplo sintético (mesmo caminho de render do pacote real) ---------- */
  function hash(i, j) { var n = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return n - Math.floor(n); }
  function vnoise(x, y) {
    var i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    var u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    var a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbm(x, y, o) {
    var s = 0, a = 0.5, f = 1, t = 0;
    for (var k = 0; k < o; k++) { s += a * vnoise(x * f, y * f); t += a; f *= 2; a *= 0.5; }
    return s / t;
  }
  function vnoiseP(x, y, P) {
    var i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    var u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    var md = function (q) { return ((q % P) + P) % P; };
    var a = hash(md(i), md(j)), b = hash(md(i + 1), md(j)), c = hash(md(i), md(j + 1)), d = hash(md(i + 1), md(j + 1));
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  function fbmP(x, y, P, o) {
    var s = 0, a = 0.5, f = 1, t = 0;
    for (var k = 0; k < o; k++) { s += a * vnoiseP(x * f, y * f, P * f); t += a; f *= 2; a *= 0.5; }
    return s / t;
  }
  function smooth(a, b, x) { var t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }


  resize();
  /* abre sozinho o último pacote exportado pelo Terraforja; sem ele, fica vazio esperando uma pasta ou ZIP */
  lerPacote().then(function (p) {
    if (p) return loadLast();
    setStatus('Abra a pasta ou o ZIP exportado pelo Terraforja.');
  }).catch(function () { setStatus('Abra a pasta ou o ZIP exportado pelo Terraforja.'); });
})();
