/* Cena procedural: prédios, ruas, rodovias, pontes, árvores e uso do solo (floresta, plantação, grama).
   Os dados vêm do OpenStreetMap; onde o OSM não tem nada, o uso do solo é completado pela cor da imagem de satélite.
   Por bloco, o pacote ganha:
     cena_<bloco>.json   prédios (contorno + altura), ruas/pontes (linha + largura), árvores soltas
     uso_<bloco>.png     R = floresta (128 = mato), G = plantação, B = grama/campo/parque (mesmo UV do bloco)
   Tudo é leve: coordenadas em decímetros inteiros, relativas ao centro do bloco. */
import { juntar } from './agua.js';

const SERVIDORES = [
  'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter'
];
export const LIMITE_CENA_M = 8000;

const VIA = { motorway: [16, 'r'], trunk: [14, 'r'], primary: [12, 'r'], secondary: [10, 'r'], tertiary: [9, 'r'], unclassified: [7, 'r'], residential: [7, 'r'],
  living_street: [6, 'r'], service: [5, 'r'], road: [7, 'r'], motorway_link: [8, 'r'], trunk_link: [8, 'r'], primary_link: [7, 'r'], secondary_link: [7, 'r'], tertiary_link: [6, 'r'],
  pedestrian: [4, 'p'], footway: [2, 'p'], path: [2, 'p'], cycleway: [2.5, 'p'], steps: [2, 'p'], track: [4, 't'] };
const USO = (t) => {
  if (t.landuse === 'forest' || t.natural === 'wood') return 'f';
  if (t.natural === 'scrub' || t.natural === 'heath') return 's';
  if (['farmland', 'orchard', 'vineyard', 'plant_nursery', 'greenhouse_horticulture'].includes(t.landuse)) return 'c';
  if (['grass', 'meadow', 'village_green', 'recreation_ground', 'cemetery', 'allotments'].includes(t.landuse) || t.natural === 'grassland' || ['park', 'garden', 'pitch', 'golf_course', 'playground'].includes(t.leisure)) return 'g';
  if (t.natural === 'sand' || t.natural === 'beach' || t.leisure === 'beach_resort') return 'a';
  if (t.natural === 'glacier') return 'n';
  if (['bare_rock', 'scree', 'shingle'].includes(t.natural) || ['quarry', 'construction', 'brownfield', 'landfill'].includes(t.landuse)) return 't';
  return null;
};
const ALTURA_PADRAO = { house: 6, detached: 6, residential: 8, apartments: 16, commercial: 12, retail: 8, office: 18, industrial: 9, warehouse: 8, church: 12, school: 10, hospital: 20, garage: 3, shed: 3, roof: 4, hut: 3 };

export function interpretarCena(elementos, proj) {
  const xz = g => g.map(p => proj.paraLocal(p.lat, p.lon));
  const out = { predios: [], vias: [], areas: [], arvores: [] };
  for (const e of elementos) {
    const t = e.tags || {};
    if (e.type === 'node' && t.natural === 'tree') { out.arvores.push(proj.paraLocal(e.lat, e.lon)); continue; }
    if (e.type === 'way' && e.geometry?.length > 1 && (t.highway || t.railway === 'rail') && !t.tunnel && !t.covered && !(t.highway === 'proposed' || t.highway === 'construction')) {
      const v = t.railway ? [3, 'f'] : VIA[t.highway]; if (!v) continue;
      out.vias.push({ pts: xz(e.geometry), w: parseFloat(t.width) > 0 ? parseFloat(t.width) : v[0] * (parseInt(t.lanes, 10) > 2 ? 1.3 : 1), c: v[1], ponte: t.bridge && t.bridge !== 'no' ? 1 : 0, cam: parseInt(t.layer, 10) || 0 });
      continue;
    }
    if (t.building || t['building:part']) {
      const aneis = e.type === 'way' && e.geometry?.length > 3 ? [xz(e.geometry)] : (e.type === 'relation' && e.members ? juntar(e.members.filter(m => m.role !== 'inner' && m.geometry).map(m => xz(m.geometry))) : []);
      const lv = parseFloat(t['building:levels']), h0 = parseFloat(t.height);
      const h = h0 > 0 ? h0 : lv > 0 ? lv * 3.2 + (t['roof:levels'] ? 2 : 0.5) : (ALTURA_PADRAO[t.building] ?? 7);
      for (const a of aneis) if (a.length > 3) out.predios.push({ pts: a, h, base: parseFloat(t.min_height) || 0, tipo: t.building, tel: t['roof:shape'] || null, cor: t['building:colour'] || null, corT: t['roof:colour'] || null, tem: !(h0 > 0 || lv > 0) });
      continue;
    }
    const k = USO(t); if (!k) continue;
    if (e.type === 'way' && e.geometry?.length > 3) out.areas.push({ k, aneis: [xz(e.geometry)] });
    else if (e.type === 'relation' && e.members) {
      const fora = juntar(e.members.filter(m => m.role !== 'inner' && m.geometry).map(m => xz(m.geometry))), dentro = juntar(e.members.filter(m => m.role === 'inner' && m.geometry).map(m => xz(m.geometry)));
      if (fora.length) out.areas.push({ k, aneis: [...fora, ...dentro] });
    }
  }
  return out;
}

export async function carregarCenaOSM(area, sinal, aviso = () => {}) {
  const [x0, z0, x1, z1] = area.caixa, vazio = { predios: [], vias: [], areas: [], arvores: [] };
  if (Math.max(x1 - x0, z1 - z0) > LIMITE_CENA_M) return { ...vazio, ok: false, aviso: `Área maior que ${LIMITE_CENA_M / 1000} km: prédios e ruas do OpenStreetMap foram pulados para manter o pacote leve.` };
  const f = 60, [s, o] = area.proj.paraGeo(x0 - f, z1 + f), [n, l] = area.proj.paraGeo(x1 + f, z0 - f), bb = `(${s.toFixed(5)},${o.toFixed(5)},${n.toFixed(5)},${l.toFixed(5)})`;
  const hv = Object.keys(VIA).join('|');
  const q = `[out:json][timeout:90];(way["building"]${bb};relation["building"]${bb};way["highway"~"^(${hv})$"]${bb};way["railway"="rail"]${bb};` +
    `way["landuse"~"^(forest|farmland|orchard|vineyard|grass|meadow|village_green|recreation_ground|cemetery|allotments)$"]${bb};relation["landuse"~"^(forest|farmland|orchard|vineyard|grass|meadow)$"]${bb};` +
    `way["natural"~"^(wood|scrub|heath|grassland)$"]${bb};relation["natural"="wood"]${bb};way["leisure"~"^(park|garden|pitch|golf_course)$"]${bb};node["natural"="tree"]${bb};);out geom qt;`;
  let erro;
  for (let rodada = 0; rodada < 2; rodada++) for (const [i, url] of SERVIDORES.entries()) {
    if (sinal?.aborted) throw new Error('Exportação cancelada.');
    aviso(`Buscando prédios, ruas e vegetação no OpenStreetMap (servidor ${i + 1} de ${SERVIDORES.length}${rodada ? ', 2ª tentativa' : ''})...`);
    const c = new AbortController(), t = setTimeout(() => c.abort(), 80000);
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: c.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return { ...interpretarCena((await r.json()).elements || [], area.proj), ok: true, aviso: null };
    } catch (e) { erro = e; } finally { clearTimeout(t); }
    if (rodada === 0 && i === SERVIDORES.length - 1) await new Promise(r => setTimeout(r, 2500));
  }
  return { ...vazio, ok: false, aviso: `Não consegui consultar prédios e ruas no OpenStreetMap (${erro?.name === 'AbortError' ? 'tempo esgotado' : erro?.message}); o uso do solo ficou só pela imagem.` };
}

const dentro = (x, z, b, m = 0) => x >= b[0] - m && x <= b[2] + m && z >= b[1] - m && z <= b[3] + m;
const dm = (v) => Math.round(v * 10);
const area2 = (p) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };

/* recorte de um bloco: cada prédio vai para o bloco onde está o centro dele; ruas são cortadas na borda (+25 m de folga) */
export function cenaDoBloco(cena, x0, z0, tam) {
  const bx = [x0, z0, x0 + tam, z0 + tam], cx = x0 + tam / 2, cz = z0 + tam / 2, rel = p => [dm(p[0] - cx), dm(p[1] - cz)];
  const predios = [];
  for (const b of cena.predios) {
    let sx = 0, sz = 0; for (const p of b.pts) { sx += p[0]; sz += p[1]; } sx /= b.pts.length; sz /= b.pts.length;
    if (!dentro(sx, sz, bx) || sx >= bx[2] || sz >= bx[3]) continue;
    let pts = b.pts.slice(0, -1); if (area2(pts) < 0) pts.reverse();
    if (Math.abs(area2(pts)) < 6) continue;
    predios.push({ p: pts.flatMap(rel), h: +b.h.toFixed(1), ...(b.base ? { b: b.base } : {}), ...(b.tipo && b.tipo !== 'yes' ? { t: b.tipo } : {}), ...(b.tel ? { r: b.tel } : {}), ...(b.cor ? { c: b.cor } : {}), ...(b.corT ? { rc: b.corT } : {}), ...(b.tem ? { d: 1 } : {}) });
  }
  const vias = [];
  for (const v of cena.vias) {
    let atual = [];
    const fecha = () => { if (atual.length > 1) vias.push({ c: v.c, w: +v.w.toFixed(1), ...(v.ponte ? { br: 1 } : {}), ...(v.cam ? { l: v.cam } : {}), p: atual.flatMap(rel) }); atual = []; };
    for (const p of v.pts) { if (dentro(p[0], p[1], bx, 25)) atual.push(p); else fecha(); }
    fecha();
  }
  const arvores = cena.arvores.filter(p => dentro(p[0], p[1], bx) && p[0] < bx[2] && p[1] < bx[3]).flatMap(rel);
  return { v: 1, centro: [cx, cz], predios, vias, arvores };
}

/* máscara de uso do solo: OSM primeiro; onde o OSM não pintou nada, a cor do satélite completa (verde escuro = mata, verde claro = campo) */
export function usoDoSolo(cena, x0, z0, tam, n, sat = null, agua = null) {
  const cv = document.createElement('canvas'); cv.width = cv.height = n; const g = cv.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#000'; g.fillRect(0, 0, n, n); g.globalCompositeOperation = 'lighter';
  const COR = { f: '#ff0000', s: '#800000', c: '#00ff00', g: '#0000ff' }, k = n / tam;
  const ordem = ['g', 'c', 's', 'f'];
  for (const tipo of ordem) for (const a of cena.areas) {
    if (a.k !== tipo) continue;
    g.beginPath();
    for (const r of a.aneis) r.forEach((p, i) => { const X = (p[0] - x0) * k, Z = (p[1] - z0) * k; i ? g.lineTo(X, Z) : g.moveTo(X, Z); });
    g.closePath(); g.fillStyle = COR[tipo]; g.fill('evenodd');
  }
  g.globalCompositeOperation = 'source-over';
  const im = g.getImageData(0, 0, n, n), d = im.data; let osm = 0;
  for (let i = 0; i < n * n; i++) if (d[i * 4] | d[i * 4 + 1] | d[i * 4 + 2]) osm++;
  /* só completa pela imagem onde o OSM não disse nada; prédios e ruas ficam de fora */
  const ocupado = new Uint8Array(n * n);
  const ctx2 = document.createElement('canvas'); ctx2.width = ctx2.height = n; const h = ctx2.getContext('2d', { willReadFrequently: true });
  h.fillStyle = '#000'; h.fillRect(0, 0, n, n); h.fillStyle = h.strokeStyle = '#fff'; h.lineCap = 'round';
  for (const b of cena.predios) { h.beginPath(); b.pts.forEach((p, i) => { const X = (p[0] - x0) * k, Z = (p[1] - z0) * k; i ? h.lineTo(X, Z) : h.moveTo(X, Z); }); h.fill(); }
  for (const v of cena.vias) { h.lineWidth = Math.max(1, (v.w + 2) * k); h.beginPath(); v.pts.forEach((p, i) => { const X = (p[0] - x0) * k, Z = (p[1] - z0) * k; i ? h.lineTo(X, Z) : h.moveTo(X, Z); }); h.stroke(); }
  const oc = h.getImageData(0, 0, n, n).data; for (let i = 0; i < n * n; i++) ocupado[i] = oc[i * 4] > 40 ? 1 : 0;
  let dosat = 0;
  if (sat) for (let i = 0; i < n * n; i++) {
    if (d[i * 4] | d[i * 4 + 1] | d[i * 4 + 2] || ocupado[i]) { if (ocupado[i]) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 0; continue; }
    const r = sat[i * 4], gg = sat[i * 4 + 1], b = sat[i * 4 + 2], lum = (r + gg + b) / 765;
    if (gg > r * 1.06 && gg > b * 1.12 && gg > 40) { if (lum < .26) d[i * 4] = 255; else d[i * 4 + 2] = 255; dosat++; }
  }
  g.putImageData(im, 0, 0);
  /* máscara de solo: R areia, G neve, B terra (OSM manda; onde ele cala, a cor do satélite decide) */
  const cs = document.createElement('canvas'); cs.width = cs.height = n; const gs = cs.getContext('2d', { willReadFrequently: true });
  gs.fillStyle = '#000'; gs.fillRect(0, 0, n, n); gs.globalCompositeOperation = 'lighter';
  const CS = { a: '#ff0000', n: '#00ff00', t: '#0000ff' };
  for (const a of cena.areas) { if (!CS[a.k]) continue; gs.beginPath(); for (const r of a.aneis) r.forEach((p, i) => { const X = (p[0] - x0) * k, Z = (p[1] - z0) * k; i ? gs.lineTo(X, Z) : gs.moveTo(X, Z); }); gs.closePath(); gs.fillStyle = CS[a.k]; gs.fill('evenodd'); }
  gs.globalCompositeOperation = 'source-over';
  const sm = gs.getImageData(0, 0, n, n), sd = sm.data; let solo = 0;
  for (let i = 0; i < n * n; i++) {
    if (agua && agua(x0 + ((i % n) + .5) * tam / n, z0 + (((i / n) | 0) + .5) * tam / n)) { sd[i * 4] = sd[i * 4 + 1] = sd[i * 4 + 2] = 0; continue; }
    const veg = d[i * 4] | d[i * 4 + 1] | d[i * 4 + 2];
    if (sd[i * 4] | sd[i * 4 + 1] | sd[i * 4 + 2]) { solo++; continue; }
    if (ocupado[i] || !sat || veg) continue;
    const r = sat[i * 4], gg = sat[i * 4 + 1], b = sat[i * 4 + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), lum = (r + gg + b) / 765, sa = mx ? (mx - mn) / mx : 0;
    if (b > r + 25 && b > gg) continue;
    if (gg > r * 1.04 && gg > b * 1.08) continue;
    if (lum > .72 && sa < .14 && b >= r - 6) { sd[i * 4 + 1] = 255; solo++; }
    else if (lum > .58 && lum < .88 && r > gg && gg > b && r - b > 38 && sa < .45 && (gg - b) / (r - b) > .3) { sd[i * 4] = 255; solo++; }
    else if (lum > .12 && lum < .7 && r >= gg && r > b + 8 && sa > .1) { sd[i * 4 + 2] = 255; solo++; }
  }
  gs.putImageData(sm, 0, 0);
  return { canvas: cv, solo: cs, doOSM: osm, doSatelite: dosat, doSolo: solo };
}

/* ---------- leito das ruas no relevo ----------
   O satélite/MDE faz a rua subir e descer em degraus e de lado. Aqui cada rua ganha um perfil suave (média ao longo de ~40 m,
   rampa máxima de 12%) e o terreno sob a faixa é nivelado para ele, com talude suave nas bordas (corte e aterro). */
export function moldarEstradas(cena, alt) {
  let n = 0;
  for (const v of cena.vias) {
    if (v.ponte || v.w < 2.5 || (v.c !== 'r' && v.c !== 't')) continue;
    const pts = [v.pts[0]];
    for (let i = 1; i < v.pts.length; i++) { const a = v.pts[i - 1], b = v.pts[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(d / 6)); for (let j = 1; j <= k; j++) pts.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]); }
    let h = pts.map(p => alt(p[0], p[1])); if (h.some(x => !Number.isFinite(x))) continue;
    for (let pass = 0; pass < 3; pass++) h = h.map((_, k) => { let s = 0, c = 0; for (let o = -3; o <= 3; o++) { const q = h[k + o]; if (q !== undefined) { s += q; c++; } } return s / c; });
    const mx = 0.12 * 6;
    for (let k = 1; k < h.length; k++) h[k] = Math.max(Math.min(h[k], h[k - 1] + mx), h[k - 1] - mx);
    for (let k = h.length - 2; k >= 0; k--) h[k] = Math.max(Math.min(h[k], h[k + 1] + mx), h[k + 1] - mx);
    v.perfil = pts.map((p, k) => [p[0], p[1], h[k]]); n++;
  }
  return n;
}
/* raster do bloco: altura alvo e peso (1 sob a faixa, cai a 0 em ~6 m de talude) */
export function gradeEstradas(cena, x0, z0, tam, n) {
  const alvo = new Float32Array(n * n), peso = new Float32Array(n * n), k = (n - 1) / tam; let usada = false;
  for (const v of cena.vias) {
    const pf = v.perfil; if (!pf) continue;
    for (let s = 0; s < pf.length - 1; s++) {
      const a = pf[s], b = pf[s + 1], meia = v.w / 2 + 14;
      if (Math.max(a[0], b[0]) + meia < x0 || Math.min(a[0], b[0]) - meia > x0 + tam || Math.max(a[1], b[1]) + meia < z0 || Math.min(a[1], b[1]) - meia > z0 + tam) continue;
      const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1;
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - meia - x0) * k)), i1 = Math.min(n - 1, Math.ceil((Math.max(a[0], b[0]) + meia - x0) * k));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - meia - z0) * k)), j1 = Math.min(n - 1, Math.ceil((Math.max(a[1], b[1]) + meia - z0) * k));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const x = x0 + i / k, z = z0 + j / k, t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)), d = Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z);
        if (d > meia) continue;
        const w = d <= v.w / 2 + 0.5 ? 1 : (u => u * u * (3 - 2 * u))(1 - (d - v.w / 2 - 0.5) / 13.5), id = j * n + i;
        if (w > peso[id]) { peso[id] = w; alvo[id] = a[2] + (b[2] - a[2]) * t; usada = true; }
      }
    }
  }
  return usada ? { alvo, peso, n } : null;
}

/* ---------- prédios de pegadas de satélite (Microsoft Building Footprints / Overture) ----------
   Recebe um GeoJSON (Polygon/MultiPolygon). Só entram prédios que não coincidem com os do OpenStreetMap. */
export function juntarPegadas(cena, json, proj) {
  const fs = json && (json.features || (json.type === 'Feature' ? [json] : [])); if (!fs) return 0;
  const grade = new Map(), K = 20, chave = (x, z) => Math.floor(x / K) + ',' + Math.floor(z / K);
  for (const b of cena.predios) { let sx = 0, sz = 0; for (const p of b.pts) { sx += p[0]; sz += p[1]; } sx /= b.pts.length; sz /= b.pts.length; b.cx = sx; b.cz = sz; const k = chave(sx, sz); (grade.get(k) || grade.set(k, []).get(k)).push(b); }
  const perto = (x, z) => { for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (const b of grade.get(chave(x + a * K, z + c * K)) || []) if (Math.hypot(b.cx - x, b.cz - z) < 9) return true; return false; };
  let n = 0;
  for (const f of fs) {
    const g = f.geometry; if (!g) continue;
    const polis = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    const pr = f.properties || {};
    for (const pol of polis) {
      const anel = pol[0]; if (!anel || anel.length < 4) continue;
      const pts = anel.map(c => proj.paraLocal(c[1], c[0])); if (pts.some(p => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) continue;
      let sx = 0, sz = 0; for (const p of pts) { sx += p[0]; sz += p[1]; } sx /= pts.length; sz /= pts.length;
      if (perto(sx, sz)) continue;
      const h = +pr.height > 1 ? +pr.height : (+pr.num_floors || +pr.levels || 0) > 0 ? (+pr.num_floors || +pr.levels) * 3.2 : 5 + (Math.abs(Math.sin(sx * 12.9 + sz * 7.7)) * 3);
      cena.predios.push({ pts, h: Math.min(120, h), tipo: 'yes', sat: 1 }); n++;
    }
  }
  return n;
}

/* ---------- detecção de prédios pela imagem de satélite (telhados) ----------
   Parecido com o que o Flight Simulator faz, mas bem mais simples: acha manchas de cor de telhado (cerâmica, zinco/concreto claro),
   separa as que têm forma de retângulo e cria o prédio. Só roda onde o OSM quase não tem prédios. É heurística: erra em solo exposto e pátios. */
export function detectarPredios(cena, sat, n, x0, z0, tam, agua = null) {
  if (!sat) return 0;
  const m = tam / n, dentroB = (x, z) => x >= x0 && x < x0 + tam && z >= z0 && z < z0 + tam;
  let osm = 0; for (const b of cena.predios) { const p = b.pts[0]; if (dentroB(p[0], p[1])) osm++; }
  if (osm >= 6) return 0;
  const oc = document.createElement('canvas'); oc.width = oc.height = n; const h = oc.getContext('2d', { willReadFrequently: true });
  h.fillStyle = '#000'; h.fillRect(0, 0, n, n); h.fillStyle = h.strokeStyle = '#fff'; h.lineCap = 'round';
  const k = 1 / m;
  for (const b of cena.predios) { h.beginPath(); b.pts.forEach((p, i) => { const X = (p[0] - x0) * k, Z = (p[1] - z0) * k; i ? h.lineTo(X, Z) : h.moveTo(X, Z); }); h.fill(); }
  for (const v of cena.vias) { h.lineWidth = Math.max(1, (v.w + 2) * k); h.beginPath(); v.pts.forEach((p, i) => { const X = (p[0] - x0) * k, Z = (p[1] - z0) * k; i ? h.lineTo(X, Z) : h.moveTo(X, Z); }); h.stroke(); }
  const od = h.getImageData(0, 0, n, n).data; oc.width = oc.height = 1;
  let a = new Uint8Array(n * n);
  for (let i = 0; i < n * n; i++) {
    if (od[i * 4] > 40) continue;
    const r = sat[i * 4], g = sat[i * 4 + 1], b = sat[i * 4 + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), lum = (r + g + b) / 765, sa = mx ? (mx - mn) / mx : 0;
    if (g > r * 1.02 || (b > r + 20 && b > g)) continue;                    /* verde ou água */
    const cer = r > g * 1.18 && r > b * 1.35 && lum > .22 && lum < .72 && sa > .3;
    const claro = sa < .16 && lum > .4 && lum < .85 && !(lum > .72 && b >= r - 6);   /* zinco/concreto; neve fica de fora */
    if (cer || claro) a[i] = 1;
  }
  const abre = (s) => { const o = new Uint8Array(n * n); for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) { let v = 1; for (let dj = -1; dj <= 1 && v; dj++) for (let di = -1; di <= 1; di++) if (!s[(j + dj) * n + i + di]) { v = 0; break; } o[j * n + i] = v; } return o; };
  const dil = (s) => { const o = new Uint8Array(n * n); for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) { if (s[j * n + i]) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) o[(j + dj) * n + i + di] = 1; } return o; };
  a = dil(abre(a));
  const grade = new Map(), K = 20, ch = (x, z) => Math.floor(x / K) + ',' + Math.floor(z / K);
  for (const b of cena.predios) { const p = b.pts[0]; (grade.get(ch(p[0], p[1])) || grade.set(ch(p[0], p[1]), []).get(ch(p[0], p[1]))).push(p); }
  const perto = (x, z) => { for (let u = -1; u <= 1; u++) for (let w = -1; w <= 1; w++) for (const p of grade.get(ch(x + u * K, z + w * K)) || []) if (Math.hypot(p[0] - x, p[1] - z) < 8) return true; return false; };
  const vis = new Uint8Array(n * n), pil = []; let novos = 0;
  for (let s0 = 0; s0 < n * n && novos < 4000; s0++) {
    if (!a[s0] || vis[s0]) continue;
    pil.length = 0; pil.push(s0); vis[s0] = 1; const comp = [];
    while (pil.length) { const q = pil.pop(); comp.push(q); const qi = q % n, qj = (q / n) | 0; for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const ni = qi + di, nj = qj + dj; if (ni < 0 || nj < 0 || ni >= n || nj >= n) continue; const t = nj * n + ni; if (a[t] && !vis[t]) { vis[t] = 1; pil.push(t); } } }
    const area = comp.length * m * m; if (area < 28 || area > 1800) continue;
    let mx = 0, mz = 0; for (const q of comp) { mx += q % n; mz += (q / n) | 0; } mx /= comp.length; mz /= comp.length;
    let sxx = 0, szz = 0, sxz = 0; for (const q of comp) { const dx = q % n - mx, dz = ((q / n) | 0) - mz; sxx += dx * dx; szz += dz * dz; sxz += dx * dz; }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz), ca = Math.cos(ang), sa2 = Math.sin(ang);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const q of comp) { const dx = q % n - mx, dz = ((q / n) | 0) - mz, u = dx * ca + dz * sa2, v = -dx * sa2 + dz * ca; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const L = (u1 - u0 + 1) * m, W = (v1 - v0 + 1) * m, fill = area / (L * W);
    if (fill < .62 || Math.max(L, W) / Math.min(L, W) > 4.5 || Math.min(L, W) < 3.5) continue;
    const cx = x0 + (mx + .5) * m, cz = z0 + (mz + .5) * m; if (perto(cx, cz) || (agua && (agua(cx, cz) || agua(cx + 12, cz) || agua(cx - 12, cz) || agua(cx, cz + 12) || agua(cx, cz - 12)))) continue;
    const cant = [[u0, v0], [u1 + 1, v0], [u1 + 1, v1 + 1], [u0, v1 + 1]].map(([u, v]) => [x0 + (mx + .5 + u * ca - v * sa2) * m, z0 + (mz + .5 + u * sa2 + v * ca) * m]);
    cant.push(cant[0]);
    cena.predios.push({ pts: cant, h: area > 600 ? 9 : 4.5 + (Math.abs(Math.sin(cx * 12.9 + cz * 7.7)) * 2.5), tipo: 'yes', sat: 1 }); novos++;
  }
  return novos;
}
