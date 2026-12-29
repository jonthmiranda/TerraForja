import * as THREE from 'three';
import { MapControls } from './../vendor/addons/controls/MapControls.js';
import { montarLaudo } from './laudo.js';
import { GLTFLoader } from './../vendor/addons/loaders/GLTFLoader.js';
import { lerZip } from './zipleitor.js';
import { lerPacote } from './pacote.js';
import { preparar, Simulacao, pontosCriticos, SOLOS, PREDEFINIDOS, CLASSES, NIVEIS_ALERTA, COBERTURA, classe } from './hidro.js';

const $ = id => document.getElementById(id);
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v)) ? '—' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const hhmm = s => { if (s === null || s === undefined || s < 0) return '—'; const m = Math.floor(s / 60); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

/* ---------- cena ---------- */
const canvas = $('cv');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x0e1519);
const camera = new THREE.PerspectiveCamera(50, 1, 1, 50000);
/* mesmos controles do mapa principal: esquerdo move, direito gira e inclina, roda dá zoom */
const controls = new MapControls(camera, canvas);
scene.add(new THREE.AmbientLight(0xffffff, 1.0));
const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(-1, 2, -.6); scene.add(sun);
const world = new THREE.Group(); scene.add(world);
let dirty = true;
function resize() {
  const r = $('stage').getBoundingClientRect();
  renderer.setSize(r.width, r.height, false); camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix(); dirty = true;
}
addEventListener('resize', resize); new ResizeObserver(resize).observe($('stage'));
controls.addEventListener('change', () => { dirty = true; });

function aviso(t, tipo) { const s = $('status'); s.hidden = !t; s.textContent = t || ''; s.style.borderColor = tipo === 'err' ? 'var(--bad)' : 'var(--line)'; }

/* ---------- estado ---------- */
const S = {
  meshes: [], overlays: [], gr: null, pre: null, sim: null, meta: null, camada: 'risco', rodando: false, velocidade: 1, nome: '',
  prev: null, osm: null, edits: [], ferr: 'nav', pend: null, marc: null, agua: null, chuva: null, ovTex: null, ovData: null, alvoRes: 400, quadros: [], crit: null
};

/* ---------- carregar pacote ---------- */
const gltfLoader = new GLTFLoader();
const parseGLB = buf => new Promise((ok, erro) => gltfLoader.parse(buf, '', ok, erro));
const lixo = p => { const b = p.split('/').pop(); return b.startsWith('.') || p.includes('__MACOSX'); };
async function coletar(lista) {
  const out = [];
  for (const f of lista) {
    if (/\.zip$/i.test(f.name)) { for (const e of await lerZip(f)) if (!lixo(e.path)) out.push({ name: e.name, blob: e.blob }); }
    else if (!lixo(f.webkitRelativePath || f.name)) out.push({ name: f.name, blob: f });
  }
  return out;
}
async function carregarLista(lista, rotulo) {
  try {
    aviso('Lendo arquivos…');
    const arq = await coletar(lista), glbs = arq.filter(a => /\.glb$/i.test(a.name)).sort((a, b) => a.name < b.name ? -1 : 1);
    if (!glbs.length) { aviso('Nenhum arquivo bloco_*.glb nessa seleção. Exporte pela aba Exportar do mapa.', 'err'); return; }
    const metaF = arq.find(a => a.name === 'metadados.json'); let meta = null;
    if (metaF) { try { meta = JSON.parse(await metaF.blob.text()); } catch { /* sem metadados */ } }
    const itens = [];
    for (const [k, g] of glbs.entries()) {
      aviso(`Carregando bloco ${k + 1} de ${glbs.length}…`);
      const gltf = await parseGLB(await g.blob.arrayBuffer()); gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse(o => {
        if (!o.isMesh) return;
        const geo = o.geometry.clone(); geo.applyMatrix4(o.matrixWorld);
        const mat = Array.isArray(o.material) ? o.material[0] : o.material;
        itens.push({ geo, map: mat && mat.map ? mat.map : null, cor: mat && mat.color ? mat.color : null });
      });
    }
    await montar(itens, meta, rotulo || glbs[0].name);
  } catch (e) { aviso('Falha ao abrir: ' + (e.message || e), 'err'); }
}

/* rasteriza os triângulos numa grade regular de alturas e lê a cor da imagem para estimar a vegetação */
function gradeDeMalhas(itens, alvo) {
  const box = new THREE.Box3();
  for (const it of itens) { it.geo.computeBoundingBox(); box.union(it.geo.boundingBox); }
  const sx = box.max.x - box.min.x, sz = box.max.z - box.min.z, cell = Math.max(1, Math.max(sx, sz) / alvo);
  const nx = Math.ceil(sx / cell) + 1, nz = Math.ceil(sz / cell) + 1, H = new Float32Array(nx * nz).fill(NaN), verde = new Float32Array(nx * nz).fill(.5), lum = new Float32Array(nx * nz).fill(110), agua = new Uint8Array(nx * nz);
  for (const it of itens) {
    let px = null, W = 0, Hh = 0;
    if (it.map && it.map.image) {
      const im = it.map.image, c = document.createElement('canvas'); W = c.width = Math.min(1024, im.width || 1024); Hh = c.height = Math.min(1024, im.height || 1024);
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0, W, Hh); px = g.getImageData(0, 0, W, Hh).data;
    }
    const p = it.geo.attributes.position, uv = it.geo.attributes.uv, idx = it.geo.index, n = idx ? idx.count / 3 : p.count / 3;
    for (let t = 0; t < n; t++) {
      const a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c3 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      const ax = (p.getX(a) - box.min.x) / cell, az = (p.getZ(a) - box.min.z) / cell, bx = (p.getX(b) - box.min.x) / cell, bz = (p.getZ(b) - box.min.z) / cell, cx = (p.getX(c3) - box.min.x) / cell, cz = (p.getZ(c3) - box.min.z) / cell;
      const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); if (Math.abs(den) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(nx - 1, Math.ceil(Math.max(ax, bx, cx))), z0 = Math.max(0, Math.floor(Math.min(az, bz, cz))), z1 = Math.min(nz - 1, Math.ceil(Math.max(az, bz, cz)));
      for (let iz = z0; iz <= z1; iz++) for (let ix = x0; ix <= x1; ix++) {
        const l1 = ((bz - cz) * (ix - cx) + (cx - bx) * (iz - cz)) / den, l2 = ((cz - az) * (ix - cx) + (ax - cx) * (iz - cz)) / den, l3 = 1 - l1 - l2;
        if (l1 < -.02 || l2 < -.02 || l3 < -.02) continue;
        const k = iz * nx + ix; H[k] = l1 * p.getY(a) + l2 * p.getY(b) + l3 * p.getY(c3);
        if (px && uv) {
          const u = l1 * uv.getX(a) + l2 * uv.getX(b) + l3 * uv.getX(c3), v = l1 * uv.getY(a) + l2 * uv.getY(b) + l3 * uv.getY(c3);
          const X = Math.min(W - 1, Math.max(0, Math.floor(u * W))), Y = Math.min(Hh - 1, Math.max(0, Math.floor(v * Hh))), o = (Y * W + X) * 4, r = px[o], gg = px[o + 1], bb = px[o + 2];
          verde[k] = Math.max(0, Math.min(1, (gg - (r + bb) / 2) / 45)); lum[k] = .3 * r + .59 * gg + .11 * bb; agua[k] = bb > r + 10 && bb >= gg - 5 ? 1 : 0;
        }
      }
    }
  }
  /* buracos pequenos (células sem triângulo dentro da área) recebem a média dos vizinhos */
  for (let rep = 0; rep < 2; rep++) for (let z = 1; z < nz - 1; z++) for (let x = 1; x < nx - 1; x++) {
    const k = z * nx + x; if (!Number.isNaN(H[k])) continue;
    let s = 0, c = 0; for (const d of [-1, 1, -nx, nx]) if (!Number.isNaN(H[k + d])) { s += H[k + d]; c++; }
    if (c >= 3) H[k] = s / c;
  }
  /* cobertura do solo estimada pela cor: 0 exposto/urbano, 1 grama, 2 arbusto, 3 mata */
  const cobertura = new Uint8Array(nx * nz);
  for (let k = 0; k < nx * nz; k++) { if (Number.isNaN(H[k])) continue; cobertura[k] = agua[k] || verde[k] < .2 ? 0 : lum[k] < 85 ? 3 : lum[k] < 110 ? 2 : 1; }
  return { nx, nz, cell, x0: box.min.x, z0: box.min.z, H, verde, lum, cobertura, cobAuto: Uint8Array.from(cobertura) };
}

function limparCena() {
  while (world.children.length) { const o = world.children.pop(); o.traverse?.(x => { x.geometry?.dispose?.(); }); }
  S.meshes = []; S.overlays = []; S.agua = null; S.chuva = null; S.marc = null;
}

async function montar(itens, meta, nome) {
  S.rodando = false; atualizarBotoes();
  limparCena();
  S.prev = null; $('prevBox').hidden = true; $('cbUsarPrev').disabled = true; $('cbUsarPrev').checked = false; ['rInt', 'rDur', 'sPad'].forEach(id => { $(id).disabled = false; }); if ($('sUmi').value === 'auto') $('sUmi').value = 'normal'; $('sUmi').querySelector('[value=auto]').hidden = true;
  { const c0 = meta && meta.origem; if (c0) { $('nLat').value = c0.latitude.toFixed(4); $('nLon').value = c0.longitude.toFixed(4); } }
  S.meta = meta; S.nome = nome; S.itens = itens; S.osm = null; S.pend = null; S.edits = lerEdits(nome); atualizarOsmInfo();
  $('packName').textContent = nome;
  /* terreno visível */
  for (const it of itens) {
    const mat = it.map ? new THREE.MeshLambertMaterial({ map: it.map }) : new THREE.MeshLambertMaterial({ color: it.cor || 0x8a9a70 });
    if (it.geo && !it.geo.attributes.normal) it.geo.computeVertexNormals();
    const m = new THREE.Mesh(it.geo, mat); world.add(m); S.meshes.push(m);
  }
  await reconstruirGrade();
  enquadrar();
}

async function reconstruirGrade() {
  aviso('Preparando o relevo (drenagem, declividade, HAND)…');
  await new Promise(r => setTimeout(r, 20));
  S.alvoRes = +($('selPrec') ? $('selPrec').value : 220) || 220;   /* células no lado maior: menos células = muito mais rápido */
  S.gr = gradeDeMalhas(S.itens, S.alvoRes);
  construirExtras();
  S.pre = preparar(S.gr); contarCob();
  criarOverlay(); criarAgua(); criarChuva();
  novaSimulacao();
  desenharMarcas();
  if ($('resHint')) $('resHint').textContent = `Grade máxima: ${S.gr.nx}×${S.gr.nz}, células de ${fmt(S.gr.cell, 1)} m, ${fmt(S.pre.terreno.areaHa, 1)} ha.`;
  aviso(''); atualizarTudo(true); dirty = true;
}

/* ---------- camadas de cor ---------- */
const CAMADAS = [
  ['risco', 'Risco combinado'], ['prof', 'Profundidade da água'], ['perigo', 'Perigo da água h·(v+0,5)'], ['fs', 'Fator de segurança (encosta)'],
  ['alcance', 'Alcance dos deslizamentos'], ['declive', 'Declividade'], ['hand', 'Suscetibilidade a inundação (HAND)'], ['dren', 'Drenagem natural'], ['cob', 'Cobertura do solo'], ['obras', 'Valas, muros e edificações'], ['sat', 'Só imagem']
];
const LEGENDAS = {
  risco: [['#f4d03f', 'Alagamento 0,1–0,5 m'], ['#f08a3c', 'Alagamento 0,5–1 m'], ['#e5484d', 'Alagamento > 1 m'], ['#a259ff', 'Encosta instável (FS < 1)'], ['#d9a0ff', 'Alcance do deslizamento']],
  prof: [['#bfe3f5', '< 0,25 m'], ['#6fb6e8', '0,25–0,5 m'], ['#2f7fd0', '0,5–1 m'], ['#1b3f9a', '> 1 m']],
  perigo: [['#6fd08c', 'Baixo'], ['#f4d03f', 'Moderado'], ['#f08a3c', 'Significativo'], ['#e5484d', 'Extremo']],
  fs: [['#a259ff', 'FS < 1 · ruptura'], ['#e5484d', '1,0–1,2 · crítico'], ['#f08a3c', '1,2–1,5 · atenção'], ['#f4d03f', '1,5–2 · moderado']],
  alcance: [['#d9a0ff', 'Trajeto provável da massa'], ['#a259ff', 'Origem da ruptura']],
  declive: [['#6fd08c', '< 5°'], ['#cfe36a', '5–15°'], ['#f4d03f', '15–30°'], ['#f08a3c', '30–45°'], ['#e5484d', '> 45°']],
  hand: [['#e5484d', '< 2 m acima da calha'], ['#f08a3c', '2–5 m'], ['#f4d03f', '5–10 m']],
  dren: [['#4aa3e8', 'Canais com bacia > 2,5 ha'], ['#9ad0f5', 'Bacias maiores (log)']],
  cob: COBERTURA.map(c => [c.cor, c.nome]),
  obras: [['#2f7fd0', 'Vala / canal'], ['#9aa5ad', 'Edificação'], ['#f5f5f5', 'Muro / barreira'], ['#ff5ea8', 'Bueiro / galeria']],
  sat: []
};
function hex(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }
function corCamada(i, sim, pre, gr, usarMax) {
  const prof = usarMax ? Math.max(sim.hmax[i], sim.cheiaProf(i)) : sim.profundidade(i);
  const haz = usarMax ? sim.hazmax[i] : 0;
  switch (S.camada) {
    case 'risco': {
      if (sim.tFalha[i] >= 0) return [...hex('#a259ff'), 200];
      const pm = Math.max(sim.hmax[i], sim.cheiaProf(i));
      if (pm >= 1) return [...hex('#e5484d'), 210]; if (pm >= .5) return [...hex('#f08a3c'), 200]; if (pm >= .1) return [...hex('#f4d03f'), 190];
      if (sim.alcance[i]) return [...hex('#d9a0ff'), 150];
      return [0, 0, 0, 0];
    }
    case 'prof': return prof < .1 ? [0, 0, 0, 0] : prof < .25 ? [...hex('#bfe3f5'), 190] : prof < .5 ? [...hex('#6fb6e8'), 200] : prof < 1 ? [...hex('#2f7fd0'), 210] : [...hex('#1b3f9a'), 225];
    case 'perigo': { const h = usarMax ? haz : sim.hazmax[i]; return h <= 0 ? [0, 0, 0, 0] : h < .75 ? [...hex('#6fd08c'), 190] : h < 1.25 ? [...hex('#f4d03f'), 200] : h < 2.5 ? [...hex('#f08a3c'), 210] : [...hex('#e5484d'), 225]; }
    case 'fs': { const f = usarMax ? sim.fsMin[i] : sim.fs[i]; return f >= 2 || !pre.valido[i] ? [0, 0, 0, 0] : f < 1 ? [...hex('#a259ff'), 220] : f < 1.2 ? [...hex('#e5484d'), 210] : f < 1.5 ? [...hex('#f08a3c'), 200] : [...hex('#f4d03f'), 170]; }
    case 'alcance': return sim.tFalha[i] >= 0 ? [...hex('#a259ff'), 230] : sim.alcance[i] ? [...hex('#d9a0ff'), 190] : [0, 0, 0, 0];
    case 'declive': { const d = pre.decl[i]; return !pre.valido[i] ? [0, 0, 0, 0] : d < 5 ? [...hex('#6fd08c'), 170] : d < 15 ? [...hex('#cfe36a'), 170] : d < 30 ? [...hex('#f4d03f'), 180] : d < 45 ? [...hex('#f08a3c'), 190] : [...hex('#e5484d'), 200]; }
    case 'hand': { const h = pre.hand[i]; return !pre.valido[i] ? [0, 0, 0, 0] : h < 2 ? [...hex('#e5484d'), 200] : h < 5 ? [...hex('#f08a3c'), 190] : h < 10 ? [...hex('#f4d03f'), 160] : [0, 0, 0, 0]; }
    case 'dren': { if (!pre.valido[i] || !pre.dren[i]) return [0, 0, 0, 0]; const a = Math.min(1, Math.log10(pre.acum[i]) / 4.5); return [Math.round(150 - 90 * a), Math.round(208 - 50 * a), 245, 220]; }
    case 'cob': { if (!pre.valido[i]) return [0, 0, 0, 0]; return [...hex(COBERTURA[gr.cobertura[i]].cor), 175]; }
    case 'obras': {
      if (gr.sumidouroMapa && gr.sumidouroMapa[i]) return [...hex('#ff5ea8'), 240];
      if (gr.bloq && gr.bloq[i]) return [...hex('#9aa5ad'), 230]; if (gr.muro && gr.muro[i] > 0) return [...hex('#f5f5f5'), 240]; if (gr.canal && gr.canal[i] > 0) return [...hex('#2f7fd0'), 230];
      return [0, 0, 0, 0];
    }
    default: return [0, 0, 0, 0];
  }
}

/* sombreamento em coordenadas do mundo: o overlay é um segundo mesh com a mesma geometria */
const OV_VS = 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }';
const OV_FS = 'precision highp float; uniform sampler2D uOv; uniform vec4 uBox; uniform float uA; varying vec3 vW; void main(){ vec2 uv = (vW.xz - uBox.xy) / uBox.zw; if(uv.x<0.||uv.y<0.||uv.x>1.||uv.y>1.) discard; vec4 c = texture2D(uOv, uv); if(c.a < 0.02) discard; gl_FragColor = vec4(c.rgb, c.a * uA); }';
function criarOverlay() {
  const { nx, nz, cell, x0, z0 } = S.gr;
  S.ovData = new Uint8Array(nx * nz * 4);
  const t = new THREE.DataTexture(S.ovData, nx, nz, THREE.RGBAFormat); t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; S.ovTex = t;
  const mat = new THREE.ShaderMaterial({ uniforms: { uOv: { value: t }, uBox: { value: new THREE.Vector4(x0, z0, nx * cell, nz * cell) }, uA: { value: +$('rOp').value } }, vertexShader: OV_VS, fragmentShader: OV_FS, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  S.ovMat = mat;
  for (const m of S.meshes) { const o = new THREE.Mesh(m.geometry, mat); o.renderOrder = 2; world.add(o); S.overlays.push(o); }
}
function pintarOverlay() {
  const { sim, pre, gr } = S, N = gr.nx * gr.nz, d = S.ovData, usarMax = $('cbMax').checked;
  for (let i = 0; i < N; i++) { const c = corCamada(i, sim, pre, gr, usarMax); d[i * 4] = c[0]; d[i * 4 + 1] = c[1]; d[i * 4 + 2] = c[2]; d[i * 4 + 3] = c[3] ?? 0; }
  S.ovTex.needsUpdate = true; dirty = true;
}

/* ---------- água em 3D ---------- */
const AG_VS = 'attribute float dep; varying float vD; void main(){ vD = dep; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }';
const AG_FS = 'precision highp float; varying float vD; void main(){ if(vD < 0.03) discard; float k = clamp(vD/3.0,0.0,1.0); vec3 c = mix(vec3(0.45,0.78,0.95), vec3(0.04,0.18,0.5), sqrt(k)); gl_FragColor = vec4(c, 0.82); }';
function criarAgua() {
  const { nx, nz } = S.gr, g = new THREE.PlaneGeometry(1, 1, nx - 1, nz - 1); g.rotateX(-Math.PI / 2);
  const dep = new Float32Array(nx * nz); g.setAttribute('dep', new THREE.BufferAttribute(dep, 1));
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: AG_VS, fragmentShader: AG_FS, transparent: true, side: THREE.DoubleSide, depthWrite: false }));
  m.frustumCulled = false; m.renderOrder = 3; world.add(m); S.agua = m; atualizarAgua();
}
function atualizarAgua() {
  if (!S.agua || !S.sim) return;
  const { nx, nz, cell, x0, z0, H } = S.gr, p = S.agua.geometry.attributes.position, dep = S.agua.geometry.attributes.dep, sim = S.sim, on = $('cbWater').checked;
  S.agua.visible = on; if (!on) return;
  for (let k = 0; k < nx * nz; k++) {
    const h0 = H[k], d = Number.isNaN(h0) ? 0 : sim.profundidade(k), x = k % nx, z = (k / nx) | 0;
    p.setXYZ(k, x0 + (x + .5) * cell, Number.isNaN(h0) ? -1000 : (d >= .03 ? h0 + d + .15 : h0 - .6), z0 + (z + .5) * cell);
    dep.array[k] = d;
  }
  p.needsUpdate = true; dep.needsUpdate = true; dirty = true;
}

/* ---------- chuva animada ---------- */
function criarChuva() {
  const { nx, nz, cell, x0, z0 } = S.gr, n = 2500, g = new THREE.BufferGeometry(), pos = new Float32Array(n * 6);
  const sx = nx * cell, sz = nz * cell, alto = Math.max(150, Math.max(sx, sz) * .25), base = S.pre.maxH;
  S.chuvaInfo = { n, sx, sz, alto, x0, z0, base, vx: new Float32Array(n), vy: new Float32Array(n) };
  for (let i = 0; i < n; i++) { const x = x0 + Math.random() * sx, z = z0 + Math.random() * sz, y = base + Math.random() * alto; pos.set([x, y, z, x, y - 6, z], i * 6); }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xaecbe6, transparent: true, opacity: .55, depthWrite: false })); m.frustumCulled = false; m.visible = false; world.add(m); S.chuva = m;
}
function animarChuva(dt) {
  const c = S.chuva, info = S.chuvaInfo; if (!c) return;
  const i0 = S.sim ? S.sim.intensidade() : 0, on = $('cbRain').checked && S.rodando && i0 > 0;
  c.visible = on; if (!on) return;
  const p = c.geometry.attributes.position, mostrar = Math.min(info.n, Math.round(300 + i0 * 25)), v = 70 * dt;
  c.geometry.setDrawRange(0, mostrar * 2);
  for (let i = 0; i < mostrar; i++) {
    let y = p.getY(i * 2) - v; if (y < info.base - 80) y = info.base + info.alto;
    p.setY(i * 2, y); p.setY(i * 2 + 1, y - 6);
  }
  p.needsUpdate = true; dirty = true;
}

/* ---------- simulação ---------- */
function params() {
  const prev = S.prev && S.prev.ativo ? serieDaPrevisao() : null;
  return {
    intens: +$('rInt').value, dur: prev ? prev.length : +$('rDur').value, serie: prev, padrao: $('sPad').value, umidade: $('sUmi').value === 'auto' ? (S.prev && S.prev.sugerida) || 'normal' : $('sUmi').value, solo: $('sSolo').value, espessura: +$('rEsp').value,
    cheia: +$('rCheia').value, manning: +$('rRugo').value, pos: +$('sPos').value, densidade: +$('nDens').value || 0, mediaMensal: +$('nMes').value || 0
  };
}
function novaSimulacao() {
  S.sim = new Simulacao(S.gr, S.pre, params());
  S.sim.cheiaProf = i => { const c = S.sim.p.cheia || 0; return c > 0 && S.pre.valido[i] ? Math.max(0, c - S.pre.hand[i]) : 0; };
  S.rodando = false; S.crit = null; atualizarBotoes(); atualizarTudo(true); atualizarAgua(); pintarOverlay();
}
function ajustarAoVivo() {
  /* parâmetros que podem mudar sem reiniciar */
  if (!S.sim) return;
  const p = params(); Object.assign(S.sim.p, { densidade: p.densidade, mediaMensal: p.mediaMensal, cheia: p.cheia });
  S.sim.atualizarEstat(); atualizarTudo(true); atualizarAgua(); pintarOverlay();
}
const velSim = () => Math.pow(10, +$('rVel').value) * 10;      /* segundos simulados por segundo real: 10 a 100 000 */
function atualizarBotoes() { $('btnPlay').disabled = S.rodando || !S.sim || S.sim.fim; $('btnPause').disabled = !S.rodando; }

let ultimo = performance.now(), ultPintura = 0, ultPainel = 0;
function laco(agora) {
  const dtReal = Math.min(.1, (agora - ultimo) / 1000); ultimo = agora;
  if (S.rodando && S.sim) {
    const meta = velSim() * dtReal, ini = S.sim.t, limite = performance.now() + Math.min(60, 14 + 8 * Math.max(0, Math.log10(velSim()) - 2));
    while (S.sim.t - ini < meta && !S.sim.fim && performance.now() < limite) S.sim.passo(30);
    if (S.sim.fim) { S.rodando = false; S.sim.atualizarEstat(); S.crit = pontosCriticos(S.sim); atualizarBotoes(); atualizarTudo(true); pintarOverlay(); atualizarAgua(); }
    if (agora - ultPintura > 160) { ultPintura = agora; pintarOverlay(); atualizarAgua(); }
    if (agora - ultPainel > 350) { ultPainel = agora; S.sim.atualizarEstat(); atualizarTudo(false); }
    dirty = true;
  }
  animarChuva(dtReal);
  if (dirty) { renderer.render(scene, camera); dirty = false; }
  requestAnimationFrame(laco);
}

/* ---------- painel ---------- */
const kp = (rot, val, extra = '', largo = false) => `<div class="kpi${largo ? ' wide' : ''}"><span>${rot}</span><b>${val}</b>${extra}</div>`;
const tag = (txt, cor) => `<span class="tag" style="background:${cor}">${txt}</span>`;
const CORES_CLASSE = ['#6fd08c', '#f4d03f', '#f08a3c', '#e5484d'];
function atualizarTudo(forcar) {
  const sim = S.sim; if (!sim) return;
  const e = sim.estat || sim.atualizarEstat(), N = NIVEIS_ALERTA[e.nivel], T = S.pre.terreno;
  $('badgeDot').style.background = N.cor; $('badgeTxt').textContent = 'Nível: ' + N.nome; $('badgeTxt').style.color = N.cor;
  $('clock').textContent = `t = ${hhmm(e.t)} · ${fmt(e.intens, 1)} mm/h (${e.classeChuva}) · acum. ${fmt(e.acum, 0)} mm`;
  $('alertaBox').innerHTML = `<div style="display:flex;align-items:center;gap:10px"><span class="tag" style="background:${N.cor};font-size:14px;padding:2px 12px">${N.nome}</span><span style="color:var(--mute)">t = ${hhmm(e.t)} de ${hhmm((sim.p.dur + (sim.p.pos || 0)) * 3600)}</span></div>`;
  $('acao').style.borderLeftColor = N.cor; $('acao').textContent = N.acao;
  const nv = e.niveis;
  $('kNiveis').innerHTML = [['Chuva', nv.chuva], ['Alagamento', nv.alag], ['Deslizamento', nv.desl]].map(([n, v]) => kp(n, tag(NIVEIS_ALERTA[v].nome, NIVEIS_ALERTA[v].cor))).join('');
  $('kChuva').innerHTML = [
    kp('Intensidade agora', fmt(e.intens, 1) + ' mm/h', `<span> ${e.classeChuva}</span>`), kp('Acumulado do evento', fmt(e.acum, 0) + ' mm'),
    kp('Acum. 1 h', fmt(e.a1, 0) + ' mm'), kp('Acum. 3 h', fmt(e.a3, 0) + ' mm'), kp('Acum. 6 h', fmt(e.a6, 0) + ' mm'), kp('Acum. 24 h', fmt(e.a24, 0) + ' mm'),
    kp('Pico de intensidade', fmt(e.pico, 1) + ' mm/h'), kp('% da média mensal', e.mensalPct === null ? '—' : fmt(e.mensalPct, 0) + ' %'),
    kp('Volume de chuva na área', fmt(e.volumeChuvaM3 / 1000, 0) + ' mil m³', '', true)].join('');
  $('kAlag').innerHTML = [
    kp('Área alagada agora', fmt(e.areaAlagHa, 1) + ' ha', `<span> ${fmt(e.pctAlag, 1)} % da área</span>`), kp('Máxima atingida', fmt(e.areaAlagMaxHa, 1) + ' ha'),
    kp('Profundidade máx.', fmt(e.profMax, 2) + ' m'), kp('Profundidade média', fmt(e.profMedia, 2) + ' m'),
    kp('Volume na superfície', fmt(e.volumeM3 / 1000, 1) + ' mil m³'), kp('Velocidade máx.', fmt(e.velMax, 1) + ' m/s'),
    kp('Perigo máx. h·(v+0,5)', fmt(e.perigoMax, 2), `<span> ${e.classePerigo}</span>`), kp('1º alagamento', e.tPrimeiroAlag >= 0 ? hhmm(e.tPrimeiroAlag) : '—'),
    kp('Por profundidade (ha)', `${fmt(e.c1, 1)} · ${fmt(e.c2, 1)} · ${fmt(e.c3, 1)} · ${fmt(e.c4, 1)}`, '<span>&lt;0,25 · 0,25–0,5 · 0,5–1 · &gt;1 m</span>', true)].join('');
  $('kDesl').innerHTML = [
    kp('Fator de segurança mín.', e.fsMin >= 9 ? '—' : fmt(e.fsMin, 2), `<span> ${e.fsMin < 1 ? 'ruptura' : e.fsMin < 1.2 ? 'crítico' : e.fsMin < 1.5 ? 'atenção' : 'estável'}</span>`),
    kp('Área instável', fmt(e.areaInstHa, 2) + ' ha', `<span> ${fmt(e.pctInst, 2)} % da área</span>`),
    kp('Volume mobilizável', fmt(e.volDeslM3 / 1000, 1) + ' mil m³'), kp('Alcance máx. estimado', fmt(e.alcance, 0) + ' m'),
    kp('Área de alcance', fmt(e.areaAlcanceHa, 2) + ' ha'), kp('1ª ruptura', e.tPrimeiraRuptura >= 0 ? hhmm(e.tPrimeiraRuptura) : '—')].join('');
  $('kExp').innerHTML = [
    kp('Pessoas expostas (estim.)', e.dens ? fmt(e.expostos, 0) : '—'), kp('Domicílios (estim.)', e.dens ? fmt(e.domicilios, 0) : '—'),
    kp('População da área (estim.)', e.dens ? fmt(e.populacaoTotal, 0) : '—', '', true)].join('');
  $('kTerr').innerHTML = [
    kp('Área total', fmt(T.areaHa, 1) + ' ha'), kp('Altitude', `${fmt(T.minH, 0)}–${fmt(T.maxH, 0)} m`, `<span> amplitude ${fmt(T.amplitude, 0)} m</span>`),
    kp('Declividade média', fmt(T.declMedia, 1) + '°'), kp('Declive > 30° / > 45°', `${fmt(T.pct30, 1)} / ${fmt(T.pct45, 1)} %`),
    kp('Cobertura estimada', [0, 1, 2, 3].map(c => fmt(S.pre.cobPct[c], 0)).join(' · ') + ' %', '<span>exposto · grama · arbusto · mata</span>', true),
    kp('Planície inundável (HAND < 5 m)', fmt(T.pctPlanicie, 1) + ' %'), kp('Rede de drenagem', fmt(T.drenagemKm, 1) + ' km', `<span> ${fmt(T.densidadeDren, 1)} km/km²</span>`)].join('');
  desenharGraficos(); mostrarCriticos(forcar);
  $('legend').innerHTML = (LEGENDAS[S.camada] || []).map(([c, t]) => `<div class="row"><i style="background:${c}"></i>${t}</div>`).join('') || 'Imagem de satélite';
  $('legend').style.display = (LEGENDAS[S.camada] || []).length ? 'block' : 'none';
}

/* ---------- gráficos ---------- */
function grafico(id, series, tMax, opc = {}) {
  const cv = $(id), g = cv.getContext('2d'), W = cv.width, H = cv.height, ml = 54, mb = 24, mt = 10, mr = 12;
  g.clearRect(0, 0, W, H); g.font = '20px system-ui'; g.fillStyle = '#8b9ba3'; g.strokeStyle = '#26343b'; g.lineWidth = 1;
  const x = t => ml + (W - ml - mr) * Math.min(1, t / Math.max(1, tMax));
  for (let k = 0; k <= 4; k++) { const yy = mt + (H - mt - mb) * k / 4; g.beginPath(); g.moveTo(ml, yy); g.lineTo(W - mr, yy); g.stroke(); }
  for (let k = 0; k <= 4; k++) g.fillText(hhmm(tMax * k / 4), ml + (W - ml - mr) * k / 4 - 20, H - 4);
  series.forEach((s, si) => {
    const max = Math.max(s.min ?? 0.001, ...s.dados.map(d => d.v)); s.max = max;
    const y = v => H - mb - (H - mt - mb) * v / max;
    g.fillStyle = s.cor; g.strokeStyle = s.cor; g.lineWidth = 3;
    if (s.barras) { const w = Math.max(2, (W - ml - mr) / Math.max(10, s.dados.length) * .8); s.dados.forEach(d => g.fillRect(x(d.t), y(d.v), w, H - mb - y(d.v))); }
    else { g.beginPath(); s.dados.forEach((d, i) => i ? g.lineTo(x(d.t), y(d.v)) : g.moveTo(x(d.t), y(d.v))); g.stroke(); }
    g.fillStyle = s.cor; g.fillText(`${s.nome} (máx. ${fmt(max, s.dec ?? 1)} ${s.un})`, ml + 8 + si * 0, mt + 18 + si * 22);
  });
}
function desenharGraficos() {
  const sim = S.sim; if (!sim) return; const tMax = (sim.p.dur + (sim.p.pos || 0)) * 3600, ser = sim.serie;
  grafico('chChuva', [{ nome: 'Intensidade', dados: ser.map(s => ({ t: s.t, v: s.intens })), cor: '#6fb6e8', un: 'mm/h', barras: true, min: 5 }, { nome: 'Acumulado', dados: ser.map(s => ({ t: s.t, v: s.acum })), cor: '#e8c547', un: 'mm', dec: 0, min: 10 }], tMax);
  grafico('chAlag', [{ nome: 'Área alagada', dados: ser.map(s => ({ t: s.t, v: s.areaAlagHa })), cor: '#4aa3e8', un: 'ha', min: .1 }, { nome: 'Profundidade máx.', dados: ser.map(s => ({ t: s.t, v: s.profMax })), cor: '#f08a3c', un: 'm', dec: 2, min: .1 }], tMax);
  grafico('chDesl', [{ nome: 'Área instável', dados: ser.map(s => ({ t: s.t, v: s.areaInstHa })), cor: '#a259ff', un: 'ha', dec: 2, min: .05 }], tMax);
}

/* ---------- pontos críticos ---------- */
function latlon(x, z) {
  const o = S.meta && S.meta.origem; if (!o) return null;
  const lat = o.latitude - z / 111320, lon = o.longitude + x / (111320 * Math.cos(o.latitude * Math.PI / 180)); return [lat, lon];
}
function mostrarCriticos(forcar) {
  const sim = S.sim, box = $('crit');
  if (!S.crit && (forcar || S.rodando)) { if (!S.proxCrit || performance.now() > S.proxCrit) { S.proxCrit = performance.now() + 3000; S.crit = pontosCriticos(sim); } }
  const c = S.crit; if (!c) { box.innerHTML = '<span style="color:var(--mute)">Execute a simulação para listar os pontos mais críticos.</span>'; return; }
  const linha = (p, tipo, txt) => { const ll = latlon(p.x, p.z); return `<div class="crit" data-x="${p.x}" data-z="${p.z}"><span>${tipo} · ${txt}</span><small>${ll ? ll[0].toFixed(5) + ', ' + ll[1].toFixed(5) : `x ${p.x.toFixed(0)} z ${p.z.toFixed(0)}`}</small></div>`; };
  box.innerHTML = (c.alagamento.map((p, k) => linha(p, '🌊 Alagamento ' + (k + 1), fmt(p.valor, 2) + ' m')).join('') + c.deslizamento.map((p, k) => linha(p, '⛰ Encosta ' + (k + 1), 'FS ' + fmt(p.valor, 2))).join('')) || '<span style="color:var(--mute)">Nenhum ponto crítico neste cenário.</span>';
  box.querySelectorAll('.crit').forEach(el => el.onclick = () => irPara(+el.dataset.x, +el.dataset.z));
}
function alturaEm(x, z) {
  const { gr } = S, ix = Math.min(gr.nx - 1, Math.max(0, Math.floor((x - gr.x0) / gr.cell))), iz = Math.min(gr.nz - 1, Math.max(0, Math.floor((z - gr.z0) / gr.cell))); const h = gr.H[iz * gr.nx + ix]; return Number.isNaN(h) ? 0 : h;
}
function irPara(x, z) {
  const y = alturaEm(x, z) * +$('rEx').value; controls.target.set(x, y, z); camera.position.set(x + 120, y + 130, z + 160); controls.update(); dirty = true;
}

/* ---------- câmera ---------- */
function enquadrar() {
  const { nx, nz, cell, x0, z0 } = S.gr, cx = x0 + nx * cell / 2, cz = z0 + nz * cell / 2, ext = Math.max(nx, nz) * cell, ym = (S.pre.minH + S.pre.maxH) / 2;
  controls.target.set(cx, ym, cz); camera.position.set(cx - ext * .55, ym + ext * .6, cz + ext * .85); camera.near = Math.max(1, ext / 3000); camera.far = ext * 20; camera.updateProjectionMatrix(); controls.update(); dirty = true;
}
function vistaCima() {
  const { nx, nz, cell, x0, z0 } = S.gr, cx = x0 + nx * cell / 2, cz = z0 + nz * cell / 2, ext = Math.max(nx, nz) * cell, ym = (S.pre.minH + S.pre.maxH) / 2;
  controls.target.set(cx, ym, cz); camera.position.set(cx, ym + ext * 1.25, cz + 1); controls.update(); dirty = true;
}

/* ---------- sonda ---------- */
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2(); let downAt = null;
canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', e => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || !S.sim) return;
  const r = canvas.getBoundingClientRect(); ptr.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ptr, camera); const hit = ray.intersectObjects(S.meshes, false)[0]; if (!hit) return;
  if (S.ferr !== 'nav') { usarFerramenta(hit.point.x, hit.point.z); return; }
  const { gr, pre, sim } = S, x = hit.point.x, z = hit.point.z, ix = Math.floor((x - gr.x0) / gr.cell), iz = Math.floor((z - gr.z0) / gr.cell), i = iz * gr.nx + ix;
  if (i < 0 || i >= sim.N || !pre.valido[i]) return;
  const ll = latlon(x, z), prof = sim.profundidade(i), pm = Math.max(sim.hmax[i], sim.cheiaProf(i));
  const L = [
    ['Altitude', `${fmt(gr.H[i], 1)} m`], ['Declividade', `${fmt(pre.decl[i], 0)}° (${classe(CLASSES.declive, pre.decl[i])})`],
    ['Profundidade da água', `${fmt(prof, 2)} m (${classe(CLASSES.prof, prof)})`], ['Profundidade máxima', `${fmt(pm, 2)} m`],
    ['Velocidade máxima', `${fmt(sim.vmax[i], 1)} m/s`], ['Perigo', fmt(sim.hazmax[i], 2)],
    ['Fator de segurança', `${fmt(sim.fs[i] >= 9 ? NaN : sim.fs[i], 2)} (mín. ${fmt(sim.fsMin[i] >= 9 ? NaN : sim.fsMin[i], 2)})${sim.tFalha[i] >= 0 ? ' · rompe em ' + hhmm(sim.tFalha[i]) : ''}`],
    ['HAND (altura sobre a drenagem)', `${fmt(pre.hand[i], 1)} m`], ['Bacia a montante', `${fmt(pre.acum[i] * gr.cell * gr.cell / 1e4, 1)} ha`],
    ['Vegetação', `${fmt(gr.verde[i] * 100, 0)} %`]];
  if (ll) L.push(['Latitude / longitude', `${ll[0].toFixed(5)}, ${ll[1].toFixed(5)}`]);
  $('sonda').innerHTML = '<ul class="topicos">' + L.map(([r, v]) => `<li><b>${r}:</b> ${v}</li>`).join('') + '</ul>';
  $('probe').hidden = false; $('probe').textContent = L.slice(0, 3).map(([r, v]) => r + ': ' + v).join('\n');
});

/* ---------- exportar ---------- */
function baixar(nome, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nome; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); }
function relatorio() {
  const sim = S.sim, e = sim.estat || sim.atualizarEstat();
  const { serie, ...resto } = e;
  return { gerado: new Date().toISOString(), area: S.nome, origem: S.meta && S.meta.origem || null, cenario: sim.p, terreno: S.pre.terreno, grade: { nx: S.gr.nx, nz: S.gr.nz, celulaMetros: S.gr.cell }, indicadores: resto, nivelAlerta: NIVEIS_ALERTA[e.nivel].nome, acaoSugerida: NIVEIS_ALERTA[e.nivel].acao, pontosCriticos: S.crit || pontosCriticos(sim), aviso: 'Simulação simplificada para triagem e planejamento. Não substitui estudo hidrológico, laudo geotécnico nem os alertas oficiais.' };
}
/* cards recolhidos: clicar no nome abre */
document.querySelectorAll('#painel > .card').forEach(card => {
  const d = document.createElement('details'); d.className = card.className;
  const sm = document.createElement('summary'), h2 = card.querySelector(':scope > h2');
  if (h2) sm.appendChild(h2); d.appendChild(sm);
  while (card.firstChild) d.appendChild(card.firstChild);
  card.replaceWith(d);
});
addEventListener('beforeprint', () => document.querySelectorAll('#painel details.card').forEach(d => { d.dataset.era = d.open ? '1' : ''; d.open = true; }));
addEventListener('afterprint', () => document.querySelectorAll('#painel details.card').forEach(d => { d.open = !!d.dataset.era; }));
$('btnCsv').onclick = () => {
  const s = S.sim.serie; const cab = 'tempo_min;intensidade_mm_h;acumulado_mm;area_alagada_ha;prof_max_m;volume_m3;area_instavel_ha;nivel_alerta';
  const linhas = s.map(r => [Math.round(r.t / 60), r.intens.toFixed(1), r.acum.toFixed(1), r.areaAlagHa.toFixed(2), r.profMax.toFixed(2), Math.round(r.volumeM3), r.areaInstHa.toFixed(3), NIVEIS_ALERTA[r.nivel].nome].join(';'));
  baixar('simulacao-serie.csv', new Blob(['﻿' + [cab, ...linhas].join('\n')], { type: 'text/csv' }));
};
$('btnJson').onclick = () => baixar('simulacao-dados.json', new Blob([JSON.stringify(relatorio(), null, 2)], { type: 'application/json' }));
$('btnPng').onclick = () => { renderer.render(scene, camera); canvas.toBlob(b => baixar('simulacao-mapa.png', b)); };
$('btnLaudo').onclick = async () => {
  if (!S.sim) return;
  const w = window.open('', '_blank');
  if (!w) { aviso('O navegador bloqueou a janela do laudo. Permita pop-ups para esta página.', 'err'); return; }
  w.document.write('<p style="font:14px system-ui;padding:20px">Calculando a simulação até o fim…</p>');
  if (!S.sim.fim) await $('btnEnd').onclick();
  const e = S.sim.estat || S.sim.atualizarEstat();
  S.crit = S.crit || pontosCriticos(S.sim);
  renderer.render(scene, camera);
  const logo = document.querySelector('header .logo').outerHTML;
  w.document.open(); w.document.write(montarLaudo(S, e, canvas.toDataURL('image/jpeg', .85), logo)); w.document.close();
};

/* ---------- drenagem, obras e cobertura (OpenStreetMap + marcações manuais) ---------- */
const PROF_OSM = { river: [2, 3], canal: [1.5, 2], stream: [1, 1], ditch: [.7, 1], drain: [.9, 1] };
const CHAVE = n => 'defesa:' + n;
function lerEdits(n) { try { return JSON.parse(localStorage.getItem(CHAVE(n)) || '[]'); } catch { return []; } }
function guardarEdits() { try { localStorage.setItem(CHAVE(S.nome), JSON.stringify(S.edits)); } catch { /* sem armazenamento */ } }
const cel = (x, z) => { const gr = S.gr; return [Math.floor((x - gr.x0) / gr.cell), Math.floor((z - gr.z0) / gr.cell)]; };
const dentro = (ix, iz) => ix >= 0 && iz >= 0 && ix < S.gr.nx && iz < S.gr.nz;
function linha(pts, fn) {                       /* percorre as células de uma linha, passo de meia célula */
  const gr = S.gr;
  for (let k = 0; k + 1 < pts.length; k++) {
    const [ax, az] = pts[k], [bx, bz] = pts[k + 1], d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / (gr.cell * .5)));
    for (let t = 0; t <= n; t++) { const [ix, iz] = cel(ax + (bx - ax) * t / n, az + (bz - az) * t / n); if (dentro(ix, iz)) fn(ix, iz); }
  }
  if (pts.length === 1) { const [ix, iz] = cel(pts[0][0], pts[0][1]); if (dentro(ix, iz)) fn(ix, iz); }
}
function disco(x, z, raio, fn) {
  const gr = S.gr, [cx, cz] = cel(x, z), R = Math.ceil(raio / gr.cell);
  for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) if (Math.hypot(dx, dz) * gr.cell <= raio + gr.cell * .5) { const ix = cx + dx, iz = cz + dz; if (dentro(ix, iz)) fn(ix, iz); }
}
function poligono(aneis, fn) {                  /* preenchimento por linhas de varredura (par-ímpar) */
  const gr = S.gr; let zmin = Infinity, zmax = -Infinity;
  for (const a of aneis) for (const p of a) { zmin = Math.min(zmin, p[1]); zmax = Math.max(zmax, p[1]); }
  const i0 = Math.max(0, cel(0, zmin)[1]), i1 = Math.min(gr.nz - 1, cel(0, zmax)[1]);
  for (let iz = i0; iz <= i1; iz++) {
    const zc = gr.z0 + (iz + .5) * gr.cell, xs = [];
    for (const a of aneis) for (let k = 0; k < a.length; k++) { const p = a[k], q = a[(k + 1) % a.length]; if ((p[1] <= zc && q[1] > zc) || (q[1] <= zc && p[1] > zc)) xs.push(p[0] + (zc - p[1]) / (q[1] - p[1]) * (q[0] - p[0])); }
    xs.sort((u, v) => u - v);
    for (let k = 0; k + 1 < xs.length; k += 2) { const a = Math.max(0, cel(xs[k], 0)[0]), b = Math.min(gr.nx - 1, cel(xs[k + 1], 0)[0]); for (let ix = a; ix <= b; ix++) fn(ix, iz); }
    if (!xs.length) continue;
  }
}
function construirExtras() {
  const gr = S.gr, N = gr.nx * gr.nz, nx = gr.nx;
  gr.cobertura = Uint8Array.from(gr.cobAuto);
  gr.canal = new Float32Array(N); gr.muro = new Float32Array(N); gr.bloq = new Uint8Array(N); gr.sumidouros = []; gr.ligacoes = []; gr.sumidouroMapa = new Uint8Array(N);
  const cont = S.obras = { bueiros: 0, valasM: 0, muroM: 0, predios: 0, galerias: 0, pincel: 0 };
  const canal = (pts, prof, larg) => {
    for (let k = 0; k + 1 < pts.length; k++) cont.valasM += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]);
    linha(pts, (ix, iz) => { const R = Math.max(0, larg - 1); for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) if (dentro(ix + dx, iz + dz)) { const k = (iz + dz) * nx + ix + dx; if (prof > gr.canal[k]) gr.canal[k] = prof; } });
  };
  const muro = (pts, alt) => { for (let k = 0; k + 1 < pts.length; k++) cont.muroM += Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1]); linha(pts, (ix, iz) => { const k = iz * nx + ix; if (alt > gr.muro[k]) gr.muro[k] = alt; }); };
  const bueiro = (x, z, cap) => { const [ix, iz] = cel(x, z); if (!dentro(ix, iz)) return; const k = iz * nx + ix; if (Number.isNaN(gr.H[k])) return; gr.sumidouros.push({ i: k, cap }); gr.sumidouroMapa[k] = 1; cont.bueiros++; };
  const galeria = (pts, cap) => {
    const a = cel(pts[0][0], pts[0][1]), b = cel(pts[pts.length - 1][0], pts[pts.length - 1][1]); if (!dentro(a[0], a[1]) || !dentro(b[0], b[1])) return;
    let ka = a[1] * nx + a[0], kb = b[1] * nx + b[0]; if (Number.isNaN(gr.H[ka]) || Number.isNaN(gr.H[kb]) || ka === kb) return;
    if (gr.H[kb] > gr.H[ka]) [ka, kb] = [kb, ka];         /* a água vai do lado mais alto para o mais baixo */
    gr.ligacoes.push({ a: ka, b: kb, cap }); gr.sumidouroMapa[ka] = gr.sumidouroMapa[kb] = 1; cont.galerias++;
  };
  const predio = aneis => { poligono(aneis, (ix, iz) => { gr.bloq[iz * nx + ix] = 1; }); cont.predios++; };
  if (S.osm) {
    for (const f of S.osm) {
      if (f.t === 'canal') canal(f.pts, f.prof, f.larg); else if (f.t === 'galeria') galeria(f.pts, f.cap); else if (f.t === 'muro') muro(f.pts, f.alt);
      else if (f.t === 'predio') predio(f.aneis); else if (f.t === 'bueiro') bueiro(f.x, f.z, f.cap);
    }
  }
  for (const e of S.edits) {
    if (e.t === 'bueiro') bueiro(e.x, e.z, e.cap); else if (e.t === 'vala') canal(e.pts, e.prof, 1); else if (e.t === 'muro') muro(e.pts, e.alt);
    else if (e.t === 'predio') { const a = []; for (let k = 0; k < 16; k++) a.push([e.x + Math.cos(k / 16 * 2 * Math.PI) * e.r, e.z + Math.sin(k / 16 * 2 * Math.PI) * e.r]); poligono([a], (ix, iz) => { gr.bloq[iz * nx + ix] = 1; }); cont.predios++; }
    else if (e.t === 'cob') { disco(e.x, e.z, e.r, (ix, iz) => { gr.cobertura[iz * nx + ix] = e.c; }); cont.pincel++; }
  }
  /* edificações viram cobertura "exposto"; relevo da simulação = terreno - valas + muros */
  gr.Hsim = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    if (gr.bloq[k]) gr.cobertura[k] = 0;
    gr.Hsim[k] = Number.isNaN(gr.H[k]) ? NaN : gr.H[k] - gr.canal[k] + (gr.canal[k] > 0 ? 0 : gr.muro[k]);
  }
}
function contarCob() {
  const gr = S.gr, pre = S.pre, c = [0, 0, 0, 0]; let n = 0;
  for (let k = 0; k < gr.nx * gr.nz; k++) if (pre.valido[k]) { c[gr.cobertura[k]]++; n++; }
  pre.cobPct = c.map(v => 100 * v / Math.max(1, n));
  const o = S.obras || {};
  $('kObras').innerHTML = [
    kp('Bueiros', fmt(o.bueiros || 0, 0)), kp('Galerias / travessias', fmt(o.galerias || 0, 0)), kp('Valas e canais', fmt(o.valasM || 0, 0) + ' m'), kp('Muros', fmt(o.muroM || 0, 0) + ' m'),
    kp('Edificações', fmt(o.predios || 0, 0)), kp('Pinceladas de cobertura', fmt(o.pincel || 0, 0))].join('');
}
function atualizarOsmInfo() { $('osmInfo').textContent = S.osm ? `Importado: ${S.osm.length} feições do OpenStreetMap.` : 'Rios, valas, bueiros, galerias, muros e edificações.'; }

async function reaplicar() {
  if (!S.gr) return;
  construirExtras(); S.pre = preparar(S.gr); contarCob(); novaSimulacao(); desenharMarcas(); guardarEdits();
}

/* OpenStreetMap */
const SERVIDORES = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
async function importarOSM() {
  const o = S.meta && S.meta.origem;
  if (!o) { aviso('Este pacote não traz a origem geográfica (metadados.json), então não dá para consultar o OpenStreetMap.', 'err'); return; }
  const gr = S.gr, ext = Math.max(gr.nx, gr.nz) * gr.cell;
  if (ext > 8000) { aviso('Área grande demais para consultar o OpenStreetMap (máx. ~8 km de lado).', 'err'); return; }
  const kx = 111320 * Math.cos(o.latitude * Math.PI / 180), ky = 111320;
  const geo = (x, z) => [o.latitude - z / ky, o.longitude + x / kx], [s, w] = geo(gr.x0 - 50, gr.z0 + gr.nz * gr.cell + 50), [n, e] = geo(gr.x0 + gr.nx * gr.cell + 50, gr.z0 - 50);
  const B = `(${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)})`;
  const q = `[out:json][timeout:60];(way["waterway"~"^(river|stream|canal|ditch|drain|storm_drain)$"]${B};way["building"]${B};way["barrier"~"^(wall|retaining_wall|city_wall)$"]${B};node["manhole"="drain"]${B};node["man_made"="storm_drain"]${B};);out geom;`;
  aviso('Consultando o OpenStreetMap…'); let erro, dados = null;
  for (const url of SERVIDORES) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 70000);
    try { const rsp = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: c.signal }); if (!rsp.ok) throw new Error('HTTP ' + rsp.status); dados = await rsp.json(); break; }
    catch (er) { erro = er; } finally { clearTimeout(t); }
  }
  if (!dados) { aviso(`OpenStreetMap indisponível (${erro && erro.message}). Tente de novo ou marque as obras à mão.`, 'err'); return; }
  const loc = p => [(p.lon - o.longitude) * kx, -(p.lat - o.latitude) * ky], feic = [];
  for (const el of dados.elements || []) {
    const tg = el.tags || {};
    if (el.type === 'node') { feic.push({ t: 'bueiro', x: loc(el)[0], z: loc(el)[1], cap: .1 }); continue; }
    if (!el.geometry || el.geometry.length < 2) continue; const pts = el.geometry.map(loc);
    if (tg.building) feic.push({ t: 'predio', aneis: [pts] });
    else if (tg.barrier) feic.push({ t: 'muro', pts, alt: tg.barrier === 'city_wall' ? 4 : 2 });
    else if (tg.waterway === 'storm_drain' || tg.tunnel === 'culvert' || tg.covered === 'yes' || tg.tunnel === 'yes') feic.push({ t: 'galeria', pts, cap: 1.5 });
    else if (PROF_OSM[tg.waterway]) feic.push({ t: 'canal', pts, prof: PROF_OSM[tg.waterway][0], larg: PROF_OSM[tg.waterway][1] });
  }
  S.osm = feic; atualizarOsmInfo(); aviso(feic.length ? '' : 'O OpenStreetMap não tem esses itens nesta área.'); await reaplicar();
}
$('btnOSM').onclick = importarOSM;
$('btnLimparOSM').onclick = () => { S.osm = null; atualizarOsmInfo(); reaplicar(); };

/* ferramentas manuais */
const FERR = [['nav', 'Navegar'], ['bueiro', 'Bueiro'], ['vala', 'Vala / canal'], ['muro', 'Muro'], ['predio', 'Edificação'], ['cob', 'Pintar cobertura'], ['apagar', 'Apagar']];
for (const [k, nome] of FERR) { const b = document.createElement('button'); b.className = 'btn small' + (k === 'nav' ? ' on' : ''); b.textContent = nome; b.dataset.f = k; b.onclick = () => { S.ferr = k; S.pend = null; document.querySelectorAll('#ferr button').forEach(x => x.classList.toggle('on', x === b)); canvas.style.cursor = k === 'nav' ? '' : 'crosshair'; desenharMarcas(); }; $('ferr').appendChild(b); }
COBERTURA.forEach((c, k) => { const o = document.createElement('option'); o.value = k; o.textContent = c.nome; $('sCob').appendChild(o); });
$('sCob').value = '3';
function usarFerramenta(x, z) {
  const f = S.ferr;
  if (f === 'bueiro') S.edits.push({ t: 'bueiro', x, z, cap: (+$('nBueiro').value || 150) / 1000 });
  else if (f === 'predio') S.edits.push({ t: 'predio', x, z, r: +$('nRaio').value || 12 });
  else if (f === 'cob') S.edits.push({ t: 'cob', x, z, r: +$('nRaio').value || 12, c: +$('sCob').value });
  else if (f === 'vala' || f === 'muro') {
    if (!S.pend) { S.pend = [x, z]; desenharMarcas(); aviso('Clique no ponto final.'); return; }
    S.edits.push(f === 'vala' ? { t: 'vala', pts: [S.pend, [x, z]], prof: +$('nVala').value || .8 } : { t: 'muro', pts: [S.pend, [x, z]], alt: +$('nMuro').value || 2 }); S.pend = null; aviso('');
  } else if (f === 'apagar') {
    const r = Math.max(S.gr.cell * 2, +$('nRaio').value || 12); let k = -1, dm = Infinity;
    S.edits.forEach((e, i) => { const pts = e.pts || [[e.x, e.z]]; for (const p of pts) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < dm) { dm = d; k = i; } } });
    if (k >= 0 && dm <= r * 2) S.edits.splice(k, 1); else { aviso('Nada para apagar perto desse ponto (só as marcações manuais podem ser apagadas).'); setTimeout(() => aviso(''), 3000); return; }
  }
  reaplicar();
}
$('btnDesfazer').onclick = () => { S.pend = null; if (S.edits.length) { S.edits.pop(); reaplicar(); } };
$('btnLimparEdits').onclick = () => { S.pend = null; S.edits = []; reaplicar(); };
function desenharMarcas() {
  if (S.marc) { world.remove(S.marc); S.marc.traverse(o => { o.geometry?.dispose?.(); }); }
  const g = new THREE.Group(); S.marc = g; world.add(g); if (!S.gr) return;
  const y = (x, z) => alturaEm(x, z) + 1.5, ext = Math.max(S.gr.nx, S.gr.nz) * S.gr.cell, rs = Math.max(2, ext * .004);
  const pin = (x, z, cor) => { const m = new THREE.Mesh(new THREE.ConeGeometry(rs, rs * 3, 8), new THREE.MeshBasicMaterial({ color: cor })); m.position.set(x, y(x, z) + rs * 1.5, z); m.rotation.x = Math.PI; g.add(m); };
  const seg = (pts, cor) => { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(p => new THREE.Vector3(p[0], y(p[0], p[1]) + 1, p[1]))), new THREE.LineBasicMaterial({ color: cor })); g.add(l); };
  for (const e of S.edits) { if (e.t === 'bueiro') pin(e.x, e.z, 0xff5ea8); else if (e.t === 'vala') seg(e.pts, 0x2f7fd0); else if (e.t === 'muro') seg(e.pts, 0xf5f5f5); }
  if (S.pend) pin(S.pend[0], S.pend[1], 0xffff00);
  g.renderOrder = 5; g.traverse(o => { if (o.material) { o.material.depthTest = false; } }); dirty = true;
}

/* ---------- previsão do tempo (Open-Meteo) ---------- */
const kmh = v => v === null || v === undefined ? null : v;
const CLASSE_VENTO = v => v >= 100 ? 'Ventania severa' : v >= 80 ? 'Ventania' : v >= 60 ? 'Vento forte' : v >= 40 ? 'Vento moderado' : 'Fraco';
const CLASSE_CAPE = v => v >= 2500 ? 'Tempestade forte possível' : v >= 1000 ? 'Instabilidade moderada' : v >= 300 ? 'Pouca instabilidade' : 'Estável';
function posicaoCentro() {
  const o = S.meta && S.meta.origem, gr = S.gr; if (!o || !gr) return null;
  const x = gr.x0 + gr.nx * gr.cell / 2, z = gr.z0 + gr.nz * gr.cell / 2;
  return [o.latitude - z / 111320, o.longitude + x / (111320 * Math.cos(o.latitude * Math.PI / 180))];
}
function serieDaPrevisao() {
  const P = S.prev; if (!P || !P.horas.length) return null;
  const ini = P.ini, n = +$('sDurPrev').value, mult = +$('rMult').value, out = [];
  for (let k = 0; k < n; k++) { const i = ini + k; if (i >= P.horas.length) break; const v = P.edit[i] !== undefined ? P.edit[i] : P.horas[i].pr; out.push(Math.max(0, (v || 0) * mult)); }
  return out.length ? out : null;
}
async function buscarPrevisao() {
  const lat = +$('nLat').value, lon = +$('nLon').value;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon)) { $('prevInfo').textContent = 'Informe a latitude e a longitude (a área do pacote não trouxe a origem).'; return; }
  $('prevInfo').textContent = 'Buscando previsão…';
  const camp = 'precipitation,precipitation_probability,relative_humidity_2m,temperature_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m,cloud_cover,pressure_msl,cape,soil_moisture_3_to_9cm';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&hourly=${camp}&past_days=3&forecast_days=7&timezone=auto&wind_speed_unit=kmh`;
  let j; try { const rsp = await fetch(url); if (!rsp.ok) throw new Error('HTTP ' + rsp.status); j = await rsp.json(); } catch (e) { $('prevInfo').textContent = `Não foi possível obter a previsão (${e.message}). Verifique a internet e tente de novo; você ainda pode simular à mão.`; return; }
  const H = j.hourly, off = (j.utc_offset_seconds || 0) * 1000, agora = Math.floor((Date.now() + off) / 3600000) * 3600000, horas = [];
  let idxAgora = 0;
  H.time.forEach((t, i) => {
    const ms = Date.parse(t + 'Z'); if (ms <= agora) idxAgora = i;
    horas.push({ ms, t, pr: H.precipitation[i] ?? 0, prob: H.precipitation_probability ? H.precipitation_probability[i] : null, rh: H.relative_humidity_2m[i], temp: H.temperature_2m[i], ws: H.wind_speed_10m[i], wg: H.wind_gusts_10m[i], wd: H.wind_direction_10m[i], nuv: H.cloud_cover[i], pres: H.pressure_msl[i], cape: H.cape ? H.cape[i] : null, solo: H.soil_moisture_3_to_9cm ? H.soil_moisture_3_to_9cm[i] : null });
  });
  const P = S.prev = { horas, idxAgora, ini: idxAgora, edit: {}, ativo: true, lat, lon, fonte: 'Open-Meteo (modelos globais, ~11 km)' };
  /* umidade antecedente: chuva dos 3 dias anteriores e umidade do solo */
  let p72 = 0; for (let i = Math.max(0, idxAgora - 71); i <= idxAgora; i++) p72 += horas[i].pr || 0;
  const solo = horas[idxAgora].solo; P.p72 = p72; P.soloAgora = solo;
  P.sugerida = (p72 >= 80 || (solo !== null && solo >= .4)) ? 'saturado' : (p72 >= 25 || (solo !== null && solo >= .3)) ? 'normal' : 'seco';
  const sel = $('sIni'); sel.innerHTML = '';
  for (let i = Math.max(0, idxAgora - 24); i < horas.length - 12; i += 3) { const d = new Date(horas[i].ms), o = document.createElement('option'); o.value = i; o.textContent = (i === idxAgora ? 'Agora · ' : i < idxAgora ? 'Passado · ' : '') + d.toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }); sel.appendChild(o); }
  /* se "agora" não caiu num passo de 3 h, inclui-o */
  if (![...sel.options].some(o => +o.value === idxAgora)) { const o = document.createElement('option'); o.value = idxAgora; o.textContent = 'Agora'; sel.insertBefore(o, sel.firstChild); }
  sel.value = idxAgora; P.ini = idxAgora;
  $('prevBox').hidden = false; $('cbUsarPrev').disabled = false; $('cbUsarPrev').checked = true;
  $('sUmi').querySelector('[value=auto]').hidden = false; $('sUmi').value = 'auto';
  $('prevInfo').textContent = `Previsão de ${P.fonte} para ${lat.toFixed(3)}, ${lon.toFixed(3)}. Não substitui os avisos oficiais (INMET, CEMADEN, Defesa Civil).`;
  aplicarModoPrevisao(); desenharPrevisao(); atualizarKpisPrevisao();
}
function aplicarModoPrevisao() {
  const on = !!(S.prev && S.prev.ativo);
  ['rInt', 'rDur', 'sPad'].forEach(id => { $(id).disabled = on; });
  if (S.prev) S.prev.ativo = on; if (S.sim) novaSimulacao(); desenharPrevisao();
}
function atualizarKpisPrevisao() {
  const P = S.prev; if (!P) return; const H = P.horas, a = P.ini, jan = (n, f) => H.slice(a, a + n).map(f).filter(v => v !== null && v !== undefined);
  const soma = (n) => jan(n, h => h.pr).reduce((s, v) => s + v, 0);
  let picoV = 0, picoI = a; H.slice(a, a + +$('sDurPrev').value).forEach((h, k) => { if (h.pr > picoV) { picoV = h.pr; picoI = a + k; } });
  let m24 = 0, m3 = 0; const serie = H.slice(a, a + +$('sDurPrev').value).map(h => h.pr || 0);
  for (let i = 0; i < serie.length; i++) { let s24 = 0, s3 = 0; for (let k = i; k < Math.min(serie.length, i + 24); k++) s24 += serie[k]; for (let k = i; k < Math.min(serie.length, i + 3); k++) s3 += serie[k]; m24 = Math.max(m24, s24); m3 = Math.max(m3, s3); }
  const nivelChuva = Math.max(m24 >= 100 || picoV >= 50 ? 3 : m24 >= 70 || picoV >= 25 ? 2 : m24 >= 40 || picoV >= 10 ? 1 : 0, m3 >= 90 ? 3 : m3 >= 60 ? 2 : m3 >= 30 ? 1 : 0);
  const rajada = Math.max(0, ...jan(+$('sDurPrev').value, h => h.wg)), prob = Math.max(0, ...jan(+$('sDurPrev').value, h => h.prob)), cape = Math.max(0, ...jan(+$('sDurPrev').value, h => h.cape));
  const rh = jan(+$('sDurPrev').value, h => h.rh), tm = jan(+$('sDurPrev').value, h => h.temp);
  const hh = i => new Date(H[i].ms).toLocaleString('pt-BR', { weekday: 'short', day: '2-digit', hour: '2-digit', timeZone: 'UTC' }) + 'h';
  $('kPrev').innerHTML = [
    kp('Chuva prevista 24 h', fmt(soma(24), 0) + ' mm'), kp('Chuva prevista 48 h', fmt(soma(48), 0) + ' mm'), kp('Chuva prevista 72 h', fmt(soma(72), 0) + ' mm'), kp('Pico horário', fmt(picoV, 1) + ' mm/h', `<span> ${hh(picoI)}</span>`),
    kp('Máx. em 3 h / 24 h', `${fmt(m3, 0)} / ${fmt(m24, 0)} mm`), kp('Nível pela chuva prevista', tag(NIVEIS_ALERTA[nivelChuva].nome, NIVEIS_ALERTA[nivelChuva].cor)),
    kp('Prob. máx. de chuva', fmt(prob, 0) + ' %'), kp('Umidade do ar', rh.length ? `${fmt(Math.min(...rh), 0)}–${fmt(Math.max(...rh), 0)} %` : '—'),
    kp('Rajada máxima', fmt(rajada, 0) + ' km/h', `<span> ${CLASSE_VENTO(rajada)}</span>`), kp('Temperatura', tm.length ? `${fmt(Math.min(...tm), 0)}–${fmt(Math.max(...tm), 0)} °C` : '—'),
    kp('Potencial de tempestade (CAPE)', fmt(cape, 0) + ' J/kg', `<span> ${CLASSE_CAPE(cape)}</span>`), kp('Chuva nos 3 dias anteriores', fmt(P.p72, 0) + ' mm'),
    kp('Umidade do solo (3–9 cm)', P.soloAgora === null || P.soloAgora === undefined ? '—' : fmt(P.soloAgora * 100, 0) + ' %'), kp('Umidade antecedente adotada', { seco: 'Seca', normal: 'Normal', saturado: 'Saturada' }[P.sugerida])
  ].join('');
}
function desenharPrevisao() {
  const P = S.prev; if (!P) return; const cv = $('chPrev'), g = cv.getContext('2d'), W = cv.width, Hh = cv.height, ml = 56, mb = 36, mt = 14, mr = 14;
  const i0 = Math.max(0, P.idxAgora - 24), i1 = Math.min(P.horas.length - 1, i0 + 143), n = i1 - i0 + 1, bw = (W - ml - mr) / n;
  P.graf = { i0, n, bw, ml, mr, mt, mb, W, H: Hh };
  g.clearRect(0, 0, W, Hh);
  const efetivo = i => (P.edit[i] !== undefined ? P.edit[i] : P.horas[i].pr) || 0;
  let ymax = 5; for (let i = i0; i <= i1; i++) ymax = Math.max(ymax, efetivo(i) * 1.2 * +$('rMult').value); P.ymax = ymax;
  const y = v => Hh - mb - (Hh - mt - mb) * Math.min(1, v / ymax), yp = f => Hh - mb - (Hh - mt - mb) * f;
  /* janela simulada */
  const ja = P.ini, jb = P.ini + +$('sDurPrev').value;
  g.fillStyle = 'rgba(134,182,230,.10)'; g.fillRect(ml + (Math.max(ja, i0) - i0) * bw, mt, (Math.min(jb, i1 + 1) - Math.max(ja, i0)) * bw, Hh - mt - mb);
  g.strokeStyle = '#26343b'; g.fillStyle = '#8b9ba3'; g.font = '22px system-ui'; g.lineWidth = 1;
  for (let k = 0; k <= 4; k++) { const yy = mt + (Hh - mt - mb) * k / 4; g.beginPath(); g.moveTo(ml, yy); g.lineTo(W - mr, yy); g.stroke(); g.fillText(fmt(ymax * (1 - k / 4), ymax < 10 ? 1 : 0), 4, yy + 7); }
  for (let i = i0; i <= i1; i++) {
    const d = new Date(P.horas[i].ms); if (d.getUTCHours() === 0 || i === i0) { const xx = ml + (i - i0) * bw; g.beginPath(); g.moveTo(xx, mt); g.lineTo(xx, Hh - mb); g.stroke(); g.fillText(d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', timeZone: 'UTC' }), xx + 3, Hh - 8); }
  }
  /* barras de chuva */
  for (let i = i0; i <= i1; i++) {
    const ed = P.edit[i] !== undefined, v = efetivo(i) * +$('rMult').value; if (v <= 0) continue;
    g.fillStyle = ed ? '#f08a3c' : '#4aa3e8'; g.fillRect(ml + (i - i0) * bw + 1, y(v), Math.max(1, bw - 2), Hh - mb - y(v));
  }
  const linha = (f, cor, esc) => { g.strokeStyle = cor; g.lineWidth = 3; g.beginPath(); let ini = true; for (let i = i0; i <= i1; i++) { const v = f(P.horas[i]); if (v === null || v === undefined) continue; const xx = ml + (i - i0 + .5) * bw, yy = yp(Math.min(1, v / esc)); ini ? g.moveTo(xx, yy) : g.lineTo(xx, yy); ini = false; } g.stroke(); };
  linha(h => h.prob, '#e8c547', 100); linha(h => h.rh, '#6fd08c', 100); linha(h => h.wg, '#aab4ba', Math.max(60, ...P.horas.slice(i0, i1 + 1).map(h => h.wg || 0)));
  /* agora */
  const xa = ml + (P.idxAgora - i0 + .5) * bw; g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); g.moveTo(xa, mt); g.lineTo(xa, Hh - mb); g.stroke();
}
(() => {
  const cv = $('chPrev'); let arrasta = false;
  const editar = e => {
    const P = S.prev; if (!P || !P.graf) return; const r = cv.getBoundingClientRect(), sx = cv.width / r.width, sy = cv.height / r.height, G = P.graf;
    const x = (e.clientX - r.left) * sx, y = (e.clientY - r.top) * sy, i = G.i0 + Math.floor((x - G.ml) / G.bw); if (i < G.i0 || i >= G.i0 + G.n) return;
    const v = Math.max(0, (1 - (y - G.mt) / (G.H - G.mt - G.mb)) * P.ymax) / +$('rMult').value; P.edit[i] = Math.round(v * 10) / 10; if (P.edit[i] < .05) P.edit[i] = 0;
    desenharPrevisao();
  };
  cv.addEventListener('pointerdown', e => { arrasta = true; cv.setPointerCapture(e.pointerId); editar(e); });
  cv.addEventListener('pointermove', e => { if (arrasta) editar(e); });
  cv.addEventListener('pointerup', () => { if (arrasta) { arrasta = false; atualizarKpisPrevisao(); novaSimulacao(); } });
})();
$('btnPrev').onclick = () => { if (!$('nLat').value) { const c = posicaoCentro(); if (c) { $('nLat').value = c[0].toFixed(4); $('nLon').value = c[1].toFixed(4); } } buscarPrevisao(); };
$('cbUsarPrev').onchange = () => { if (S.prev) { S.prev.ativo = $('cbUsarPrev').checked; aplicarModoPrevisao(); atualizarKpisPrevisao(); } };
$('sIni').onchange = () => { S.prev.ini = +$('sIni').value; desenharPrevisao(); atualizarKpisPrevisao(); novaSimulacao(); };
$('sDurPrev').onchange = () => { desenharPrevisao(); atualizarKpisPrevisao(); novaSimulacao(); };
$('rMult').oninput = () => { $('vMult').textContent = '×' + fmt(+$('rMult').value, 1); desenharPrevisao(); };
$('rMult').onchange = () => { atualizarKpisPrevisao(); novaSimulacao(); };
$('btnZerarPrev').onclick = () => { if (S.prev) { S.prev.edit = {}; $('rMult').value = 1; $('vMult').textContent = '×1,0'; desenharPrevisao(); atualizarKpisPrevisao(); novaSimulacao(); } };
$('vMult').textContent = '×1,0';

/* ---------- controles ---------- */
const presets = $('presets');
for (const [k, p] of Object.entries(PREDEFINIDOS)) {
  const b = document.createElement('button'); b.className = 'btn small'; b.textContent = p.nome.replace(/ \(.*\)/, ''); b.title = `${p.intens} mm/h por ${p.dur} h`;
  b.onclick = () => { if (S.prev && S.prev.ativo) { S.prev.ativo = false; $('cbUsarPrev').checked = false; ['rInt', 'rDur', 'sPad'].forEach(id => { $(id).disabled = false; }); desenharPrevisao(); } $('rInt').value = p.intens; $('rDur').value = p.dur; rotulos(); novaSimulacao(); }; presets.appendChild(b);
}
for (const [k, s] of Object.entries(SOLOS)) { const o = document.createElement('option'); o.value = k; o.textContent = `${s.nome} (c ${s.c} kPa, φ ${s.phi}°)`; $('sSolo').appendChild(o); }
const layers = $('layers');
for (const [k, nome] of CAMADAS) {
  const l = document.createElement('label'); l.innerHTML = `<input type="radio" name="camada" value="${k}" ${k === S.camada ? 'checked' : ''}> ${nome}`;
  l.querySelector('input').onchange = () => { S.camada = k; pintarOverlay(); atualizarTudo(false); }; layers.appendChild(l);
}
function rotulos() {
  $('vInt').textContent = fmt(+$('rInt').value, 1) + ' mm/h · ' + classe(CLASSES.chuva, +$('rInt').value); $('vDur').textContent = fmt(+$('rDur').value, 1) + ' h'; $('vEsp').textContent = fmt(+$('rEsp').value, 1) + ' m';
  $('vCheia').textContent = fmt(+$('rCheia').value, 1) + ' m'; $('vRugo').textContent = fmt(+$('rRugo').value, 3); $('vOp').textContent = Math.round(+$('rOp').value * 100) + ' %'; $('vEx').textContent = fmt(+$('rEx').value, 1) + '×';
  const v = velSim(); $('vVel').textContent = v >= 3600 ? fmt(v / 3600, 1) + ' h/s' : v >= 60 ? fmt(v / 60, 0) + ' min/s' : fmt(v, 0) + ' s/s';
}
['rInt', 'rDur', 'rEsp', 'sPad', 'sUmi', 'sSolo', 'sPos'].forEach(id => $(id).addEventListener('input', () => { rotulos(); }));
['rInt', 'rDur', 'rEsp', 'sPad', 'sUmi', 'sSolo', 'sPos'].forEach(id => $(id).addEventListener('change', () => { if (S.sim) novaSimulacao(); }));
['rCheia', 'nDens', 'nMes'].forEach(id => { $(id).addEventListener('input', () => { rotulos(); ajustarAoVivo(); }); });
$('rRugo').addEventListener('input', rotulos); $('rRugo').addEventListener('change', () => { if (S.sim) novaSimulacao(); });
$('rVel').addEventListener('input', rotulos);
if ($('selPrec')) { try { const v = localStorage.getItem('vertice-prec'); if (v) $('selPrec').value = v; } catch (e) {} $('selPrec').addEventListener('change', () => { try { localStorage.setItem('vertice-prec', $('selPrec').value); } catch (e) {} if (S.itens) reconstruirGrade(); }); }
$('rOp').addEventListener('input', () => { rotulos(); if (S.ovMat) { S.ovMat.uniforms.uA.value = +$('rOp').value; dirty = true; } });
$('rEx').addEventListener('input', () => { rotulos(); world.scale.y = +$('rEx').value; dirty = true; });
$('cbMax').onchange = () => pintarOverlay(); $('cbWater').onchange = atualizarAgua; $('cbRain').onchange = () => { dirty = true; };
$('btnPlay').onclick = () => { if (!S.sim) return; if (S.sim.fim) novaSimulacao(); S.rodando = true; atualizarBotoes(); };
$('btnPause').onclick = () => { S.rodando = false; atualizarBotoes(); };
$('btnReset').onclick = () => novaSimulacao();
$('btnEnd').onclick = async () => {
  if (!S.sim) return; if (S.sim.fim) novaSimulacao(); S.rodando = false;
  aviso('Calculando até o fim do cenário…');
  const sim = S.sim;
  const total = (sim.p.dur + (sim.p.pos || 0)) * 3600;
  const t0 = performance.now(), cede = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  let ultAviso = 0;
  while (!sim.fim) {
    const lim = performance.now() + 180; while (!sim.fim && performance.now() < lim) sim.passo(30);
    const ag = performance.now();
    if (ag - ultAviso > 400) {
      ultAviso = ag; const fr = Math.min(.99, sim.t / total), falta = fr > .02 ? (ag - t0) / fr * (1 - fr) / 1000 : 0;
      aviso(`Calculando… ${Math.floor(100 * fr)} %${falta ? ' · faltam ~' + (falta >= 90 ? Math.round(falta / 60) + ' min' : Math.round(falta) + ' s') : ''} (Reiniciar cancela)`);
    }
    await cede();
    if (S.sim !== sim) { aviso(''); return; }
  }
  sim.atualizarEstat(); S.crit = pontosCriticos(sim); aviso(''); atualizarBotoes(); atualizarTudo(true); pintarOverlay(); atualizarAgua();
};
$('btnTop').onclick = vistaCima; $('btnFrame').onclick = enquadrar;
$('btnFiles').onclick = () => $('inFiles').click(); $('btnFolder').onclick = () => $('inFolder').click();
$('inFiles').onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) carregarLista(l); };
$('inFolder').onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) carregarLista(l); };
async function ultimoPacote() {
  try {
    const p = await lerPacote(); if (!p) return false;
    await carregarLista([new File([p.blob], 'area3d.zip')], 'último pacote exportado'); return true;
  } catch (e) { aviso('Não foi possível abrir o último pacote: ' + (e.message || e), 'err'); return false; }
}

rotulos(); resize(); requestAnimationFrame(laco);
window.simulacao = { S, novaSimulacao, ultimoPacote };
/* abre sozinho o último pacote exportado pelo Terraforja; sem ele, espera uma pasta ou ZIP */
(async () => { if (!(await ultimoPacote())) aviso('Abra a pasta ou o ZIP exportado pelo Terraforja.'); })();
