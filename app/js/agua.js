/* Rios e lagos: reconhece a água pelo OpenStreetMap e pela própria imagem de satélite
   (cor de água, superfície lisa, terreno plano), e recria a água com aparência realista.
   Entra só no pacote "estilo jogo" e no visualizador; a tela do mapa continua mostrando a imagem real. */

const SERVIDORES = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://z.overpass-api.de/api/interpreter'
];
const LARGURA = { river: 14, canal: 8, stream: 3 };
/* largura (m) das ruas, só para marcar onde asfalto e calçada NÃO são água */
const RUAS = { motorway: 16, trunk: 14, primary: 12, secondary: 10, tertiary: 9, unclassified: 7, residential: 7, living_street: 6, service: 5, pedestrian: 5, track: 4, road: 7, motorway_link: 8, trunk_link: 8, primary_link: 8, secondary_link: 7, tertiary_link: 7 };
const LIMITE_OSM_M = 60000;

/* ---------- OpenStreetMap ---------- */
export function juntar(segmentos) {
  const aneis = [], restantes = segmentos.map(s => s.slice());
  const igual = (a, b) => Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3;
  while (restantes.length) {
    let anel = restantes.shift(), mudou = true;
    while (mudou && !igual(anel[0], anel[anel.length - 1])) {
      mudou = false;
      for (let i = 0; i < restantes.length; i++) {
        const s = restantes[i], ini = anel[0], fim = anel[anel.length - 1];
        if (igual(fim, s[0])) anel = anel.concat(s.slice(1));
        else if (igual(fim, s[s.length - 1])) anel = anel.concat(s.slice(0, -1).reverse());
        else if (igual(ini, s[s.length - 1])) anel = s.slice(0, -1).concat(anel);
        else if (igual(ini, s[0])) anel = s.slice(1).reverse().concat(anel);
        else continue;
        restantes.splice(i, 1); mudou = true; break;
      }
    }
    if (anel.length > 3 && igual(anel[0], anel[anel.length - 1])) aneis.push(anel);
  }
  return aneis;
}

export function interpretarAgua(elementos, proj) {
  const paraXZ = g => g.map(p => proj.paraLocal(p.lat, p.lon));
  const feicoes = [];
  for (const e of elementos) {
    const t = e.tags || {};
    if (t.highway && RUAS[t.highway]) {
      if (e.type === 'way' && e.geometry?.length > 1 && !t.bridge && !t.tunnel) feicoes.push({ tipo: 'rua', pts: paraXZ(e.geometry), largura: parseFloat(t.width) > 0 ? parseFloat(t.width) : RUAS[t.highway] });
      continue;
    }
    /* canal coberto, bueiro ou galeria subterrânea não é rio na superfície */
    if (t.tunnel || t.covered === 'yes' || t.culvert || parseInt(t.layer, 10) < 0) continue;
    const lago = t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir';
    if (e.type === 'way' && e.geometry?.length > 1 && t.natural === 'coastline') { feicoes.push({ tipo: 'costa', pts: paraXZ(e.geometry) }); continue; }
    if (e.type === 'way' && e.geometry?.length > 1) {
      const pts = paraXZ(e.geometry), fechado = pts.length > 3 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 1e-3;
      if (lago && fechado) feicoes.push({ tipo: 'poligono', aneis: [pts] });
      else if (LARGURA[t.waterway]) feicoes.push({ tipo: 'linha', pts, largura: parseFloat(t.width) > 0 ? parseFloat(t.width) : LARGURA[t.waterway] });
    } else if (e.type === 'relation' && lago && e.members) {
      const fora = e.members.filter(m => m.role !== 'inner' && m.geometry).map(m => paraXZ(m.geometry));
      const dentro = e.members.filter(m => m.role === 'inner' && m.geometry).map(m => paraXZ(m.geometry));
      const aneis = [...juntar(fora), ...juntar(dentro)];
      if (aneis.length) feicoes.push({ tipo: 'poligono', aneis });
    }
  }
  return feicoes;
}

export async function carregarAguaOSM(area, sinal, aviso = () => {}) {
  const [x0, z0, x1, z1] = area.caixa;
  if (Math.max(x1 - x0, z1 - z0) > LIMITE_OSM_M) return { feicoes: [], aviso: 'Área grande demais para consultar o OpenStreetMap; a água foi reconhecida só pela imagem.' };
  const f = 200, [s, o] = area.proj.paraGeo(x0 - f, z1 + f), [n, l] = area.proj.paraGeo(x1 + f, z0 - f);
  const bb = `(${s.toFixed(5)},${o.toFixed(5)},${n.toFixed(5)},${l.toFixed(5)})`;
  const q = `[out:json][timeout:60];(way["natural"="water"]${bb};relation["natural"="water"]${bb};way["waterway"="riverbank"]${bb};` +
    `relation["waterway"="riverbank"]${bb};way["landuse"="reservoir"]${bb};way["waterway"~"^(river|stream|canal)$"]${bb};way["natural"="coastline"]${bb};way["highway"~"^(${Object.keys(RUAS).join('|')})$"]${bb};);out geom;`;
  let erro;
  for (let rodada = 0; rodada < 2; rodada++) for (const [i, url] of SERVIDORES.entries()) {
    if (sinal?.aborted) throw new Error('Exportação cancelada.');
    aviso(`Procurando rios e lagos no OpenStreetMap (servidor ${i + 1} de ${SERVIDORES.length}${rodada ? ', 2ª tentativa' : ''})...`);
    const c = new AbortController(), t = setTimeout(() => c.abort(), 45000);
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: c.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const todas = interpretarAgua((await r.json()).elements || [], area.proj), feicoes = todas.filter(f => f.tipo !== 'rua'), ruas = todas.filter(f => f.tipo === 'rua');
      return { feicoes, ruas, ok: true, aviso: feicoes.length ? null : 'O OpenStreetMap não tem rios ou lagos mapeados nesta área; a água foi reconhecida só pela imagem.' };
    } catch (e) { erro = e; } finally { clearTimeout(t); }
    if (rodada === 0 && i === SERVIDORES.length - 1) await new Promise(r => setTimeout(r, 2500));
  }
  return { feicoes: [], ruas: [], ok: false, aviso: `Não consegui consultar o OpenStreetMap (${erro?.name === 'AbortError' ? 'tempo esgotado' : erro?.message}). Verifique a internet e tente exportar de novo; sem ele só a imagem de satélite é usada e rios estreitos ou sob mata não são reconhecidos.` };
}

/* Ruas numa grade n x n: onde há rua, a imagem de satélite não pode virar água. */
export function rasterizarRuas(ruas, x0, z0, tam, n) {
  const mask = new Uint8Array(n * n);
  if (!ruas?.length) return mask;
  const c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true }), k = n / tam;
  g.strokeStyle = '#fff'; g.lineJoin = g.lineCap = 'round';
  for (const f of ruas) {
    g.beginPath(); f.pts.forEach((p, i) => i ? g.lineTo((p[0] - x0) * k, (p[1] - z0) * k) : g.moveTo((p[0] - x0) * k, (p[1] - z0) * k));
    g.lineWidth = Math.max(2.2, (f.largura + 3) * k); g.stroke();
  }
  const d = g.getImageData(0, 0, n, n).data;
  for (let i = 0; i < n * n; i++) mask[i] = d[i * 4] > 127 ? 1 : 0;
  return mask;
}

/* Desenha as feições do OSM numa grade n x n que cobre o bloco. */
export function rasterizarOSM(feicoes, x0, z0, tam, n) {
  const mask = new Uint8Array(n * n);
  if (!feicoes.length) return mask;
  const c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true }), k = n / tam;
  g.fillStyle = g.strokeStyle = '#fff'; g.lineJoin = g.lineCap = 'round';
  const caminho = pts => { pts.forEach((p, i) => i ? g.lineTo((p[0] - x0) * k, (p[1] - z0) * k) : g.moveTo((p[0] - x0) * k, (p[1] - z0) * k)); };
  for (const f of feicoes) {
    if (f.tipo === 'costa') continue;
    if (f.tipo === 'poligono') { g.beginPath(); f.aneis.forEach(a => { caminho(a); g.closePath(); }); g.fill('evenodd'); }
    else { g.beginPath(); caminho(f.pts); g.lineWidth = Math.max(2.6, f.largura * k); g.stroke(); }
  }
  const d = g.getImageData(0, 0, n, n).data;
  for (let i = 0; i < n * n; i++) mask[i] = d[i * 4] > 127 ? 1 : 0;
  return mask;
}


/* ---------- Mar: a linha de costa do OpenStreetMap tem a terra à esquerda e o mar à direita ---------- */
function ladoDoMar(costas, x, z) {
  let melhor = Infinity, lado = 0;
  for (const c of costas) for (let i = 0; i < c.length - 1; i++) {
    const ax = c[i][0], az = c[i][1], bx = c[i + 1][0], bz = c[i + 1][1], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)), px = ax + t * dx, pz = az + t * dz, d = (x - px) ** 2 + (z - pz) ** 2;
    if (d < melhor) { melhor = d; lado = (x - ax) * (-dz) + (z - az) * dx; }   /* direita do sentido do traçado, com x = leste e z = sul */
  }
  return lado > 0;
}

export function rasterizarMar(feicoes, x0, z0, tam, n) {
  const costas = feicoes.filter(f => f.tipo === 'costa').map(f => f.pts);
  const mar = new Uint8Array(n * n);
  if (!costas.length) return mar;
  const k = n / tam, mc = tam / n;
  const perto = costas.filter(c => {
    let a = Infinity, b = -Infinity, d = Infinity, e = -Infinity;
    for (const p of c) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); d = Math.min(d, p[1]); e = Math.max(e, p[1]); }
    return b > x0 - tam && a < x0 + 2 * tam && e > z0 - tam && d < z0 + 2 * tam;
  });
  const barreira = new Uint8Array(n * n);
  const sementes = [];
  if (perto.length) {
    const c = document.createElement('canvas'); c.width = c.height = n;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.strokeStyle = '#fff'; g.lineWidth = 1.8; g.lineCap = g.lineJoin = 'round';
    for (const pts of perto) { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo((p[0] - x0) * k, (p[1] - z0) * k) : g.moveTo((p[0] - x0) * k, (p[1] - z0) * k)); g.stroke(); }
    const d = g.getImageData(0, 0, n, n).data; for (let i = 0; i < n * n; i++) barreira[i] = d[i * 4] > 40 ? 1 : 0;
    for (const pts of perto) for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], az = pts[i][1], bx = pts[i + 1][0], bz = pts[i + 1][1], dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz) || 1;
      const passos = Math.max(1, Math.ceil(l / (6 * mc)));
      for (let q = 0; q <= passos; q++) {
        const mx = ax + dx * q / passos + (-dz / l) * 3 * mc, mz = az + dz * q / passos + (dx / l) * 3 * mc;
        const ci = Math.floor((mx - x0) * k), cj = Math.floor((mz - z0) * k);
        if (ci >= 0 && cj >= 0 && ci < n && cj < n && !barreira[cj * n + ci]) sementes.push(cj * n + ci);
      }
    }
  }
  /* pontos de teste ao longo do bloco, para blocos que a costa só atravessa de longe */
  for (const fx of [.02, .5, .98]) for (const fz of [.02, .5, .98]) {
    const ci = Math.floor(fx * (n - 1)), cj = Math.floor(fz * (n - 1)); if (barreira[cj * n + ci]) continue;
    if (ladoDoMar(costas, x0 + fx * tam, z0 + fz * tam)) sementes.push(cj * n + ci);
  }
  const fila = new Int32Array(n * n); let ini = 0, fim = 0;
  for (const sd of sementes) if (!mar[sd]) { mar[sd] = 1; fila[fim++] = sd; }
  while (ini < fim) {
    const p = fila[ini++], i = p % n, j = (p / n) | 0;
    for (const q of [i > 0 ? p - 1 : -1, i < n - 1 ? p + 1 : -1, j > 0 ? p - n : -1, j < n - 1 ? p + n : -1]) if (q >= 0 && !mar[q] && !barreira[q]) { mar[q] = 1; fila[fim++] = q; }
  }
  for (let i = 0; i < n * n; i++) if (barreira[i] && !mar[i]) { /* a própria linha da costa é a beira da água */
    const ci = i % n, cj = (i / n) | 0; let v = 0;
    for (const q of [ci > 0 ? i - 1 : -1, ci < n - 1 ? i + 1 : -1, cj > 0 ? i - n : -1, cj < n - 1 ? i + n : -1]) if (q >= 0 && mar[q]) v++;
    if (v) mar[i] = 1;
  }
  return mar;
}

/* Água rasa é clara (turquesa) e a detecção por cor a perde: cresce a partir da água reconhecida
   enquanto a cor continuar azulada/esverdeada e o terreno plano, até uma distância curta. */
export function expandirRasa(mask, dados, declive, n, mc, ruas = null) {
  const passos = Math.max(1, Math.min(14, Math.round(18 / mc)));
  let atual = mask;
  for (let it = 0; it < passos; it++) {
    const novo = atual.slice();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i; if (atual[k] || ruas?.[k]) continue;
      if (!((i > 0 && atual[k - 1]) || (i < n - 1 && atual[k + 1]) || (j > 0 && atual[k - n]) || (j < n - 1 && atual[k + n]))) continue;
      const R = dados[k * 4], G = dados[k * 4 + 1], B = dados[k * 4 + 2], lum = .299 * R + .587 * G + .114 * B;
      if (declive[k] < .1 && lum < 205 && lum > 30 && B - R >= 3 && G - R >= -6) novo[k] = 1;
    }
    atual = novo;
  }
  return atual;
}

/* ---------- Reconhecimento pela imagem ---------- */
export function declives(altura, x0, z0, tam, n) {
  const h = new Float32Array(n * n), c = tam / n;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = altura(x0 + (i + .5) * c, z0 + (j + .5) * c);
  const s = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = h[j * n + Math.max(0, i - 1)], b = h[j * n + Math.min(n - 1, i + 1)], u = h[Math.max(0, j - 1) * n + i], d = h[Math.min(n - 1, j + 1) * n + i];
    s[j * n + i] = Math.hypot((b - a) / (c * (Math.min(n - 1, i + 1) - Math.max(0, i - 1))), (d - u) / (c * (Math.min(n - 1, j + 1) - Math.max(0, j - 1))));
  }
  s.alturas = h;
  return s;
}

export function reconhecerPelaImagem(dados, declive, n, metrosPorCelula) {
  const lum = new Float32Array(n * n), cand = new Uint8Array(n * n);
  for (let i = 0; i < n * n; i++) lum[i] = .299 * dados[i * 4] + .587 * dados[i * 4 + 1] + .114 * dados[i * 4 + 2];
  /* desvio padrão local 5x5 por imagem integral */
  const W = n + 1, I = new Float64Array(W * W), I2 = new Float64Array(W * W);
  for (let j = 0; j < n; j++) { let s = 0, s2 = 0; for (let i = 0; i < n; i++) { const v = lum[j * n + i]; s += v; s2 += v * v; I[(j + 1) * W + i + 1] = I[j * W + i + 1] + s; I2[(j + 1) * W + i + 1] = I2[j * W + i + 1] + s2; } }
  const r = 2, fino = metrosPorCelula < 4;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, R = dados[k * 4], G = dados[k * 4 + 1], B = dados[k * 4 + 2];
    const forte = B - R >= 12 && lum[k] < 95;
    if (declive[k] > (forte ? .16 : .06)) continue;           /* água é plana (rio forte e escuro em vale íngreme passa) */
    /* azulada ou esverdeada (B acima de R) e não muito clara: tira rocha cinza, solo e mata escura */
    const corDeAgua = lum[k] < 128 && lum[k] > 8 && B - R >= 4 && B >= G - 22;
    if (!corDeAgua) continue;
    const a = Math.max(0, i - r), b = Math.min(n - 1, i + r), c = Math.max(0, j - r), d = Math.min(n - 1, j + r), q = (b - a + 1) * (d - c + 1);
    const soma = I[(d + 1) * W + b + 1] - I[c * W + b + 1] - I[(d + 1) * W + a] + I[c * W + a];
    const soma2 = I2[(d + 1) * W + b + 1] - I2[c * W + b + 1] - I2[(d + 1) * W + a] + I2[c * W + a];
    const dp = Math.sqrt(Math.max(0, soma2 / q - (soma / q) ** 2));
    if (!fino || dp < 6) cand[k] = 1;                         /* superfície lisa (em imagem fina) */
  }
  return cand;
}

/* Tira manchas pequenas, preenche furos pequenos e alisa a borda. */
export function limparMascara(mask, n, metrosPorCelula) {
  const minimo = Math.max(10, Math.round(600 / metrosPorCelula ** 2));
  const rotulo = new Int32Array(n * n), saida = new Uint8Array(n * n), pilha = [];
  let id = 0;
  for (let s = 0; s < n * n; s++) {
    if (!mask[s] || rotulo[s]) continue;
    const celulas = []; pilha.push(s); rotulo[s] = ++id;
    while (pilha.length) {
      const p = pilha.pop(); celulas.push(p);
      const i = p % n, j = (p / n) | 0;
      for (const q of [i > 0 ? p - 1 : -1, i < n - 1 ? p + 1 : -1, j > 0 ? p - n : -1, j < n - 1 ? p + n : -1])
        if (q >= 0 && mask[q] && !rotulo[q]) { rotulo[q] = id; pilha.push(q); }
    }
    if (celulas.length >= minimo) for (const p of celulas) saida[p] = 1;
  }
  const alisada = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let v = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < n && b < n) v += saida[b * n + a]; }
    alisada[j * n + i] = v >= 4 ? 1 : 0;
  }
  return alisada;
}

/* Nível da superfície da água em cada célula (NaN fora da água).
   Lagos grandes ficam todos na mesma altura (a das margens). Rios acompanham a descida do vale,
   mas ficam nivelados de uma margem à outra: a média das alturas ao redor, só dentro da água. */
export function niveisDeAgua(mask, h, n, mc, mar = null, nivelMar = null) {
  const nivel = new Float32Array(n * n).fill(NaN), rotulo = new Int32Array(n * n), rio = new Uint8Array(n * n), pilha = [];
  for (let s = 0; s < n * n; s++) {
    if (!mask[s] || rotulo[s]) continue;
    const cel = []; pilha.push(s); rotulo[s] = 1;
    while (pilha.length) {
      const p = pilha.pop(); cel.push(p);
      const i = p % n, j = (p / n) | 0;
      for (const q of [i > 0 ? p - 1 : -1, i < n - 1 ? p + 1 : -1, j > 0 ? p - n : -1, j < n - 1 ? p + n : -1])
        if (q >= 0 && mask[q] && !rotulo[q]) { rotulo[q] = 1; pilha.push(q); }
    }
    if (cel.length * mc * mc >= 50000) {
      const borda = cel.filter(p => { const i = p % n, j = (p / n) | 0; return (i > 0 && !mask[p - 1]) || (i < n - 1 && !mask[p + 1]) || (j > 0 && !mask[p - n]) || (j < n - 1 && !mask[p + n]); }).map(p => h[p]);
      const v = (borda.length > 5 ? borda : cel.map(p => h[p])).sort((x, y) => x - y);
      let nv = v[Math.floor(v.length * .3)];
      /* mar: nível único para toda a costa (o mesmo em todos os blocos), calculado pela borda mais baixa */
      if (mar && nivelMar !== null && cel.filter(p => mar[p]).length >= cel.length * .5) nv = nivelMar;
      for (const p of cel) nivel[p] = nv;
    } else for (const p of cel) rio[p] = 1;
  }
  /* rios: média normalizada (3 passadas de janela, só em células de rio) */
  const r = Math.max(2, Math.round(40 / mc));
  let num = new Float32Array(n * n), den = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) { num[i] = rio[i] ? h[i] : 0; den[i] = rio[i]; }
  const caixa = (src, horizontal) => {
    const out = new Float32Array(n * n);
    for (let a = 0; a < n; a++) {
      let s = 0;
      const at = b => horizontal ? a * n + b : b * n + a;
      for (let b = 0; b < Math.min(n, r + 1); b++) s += src[at(b)];
      for (let b = 0; b < n; b++) { out[at(b)] = s; if (b - r >= 0) s -= src[at(b - r)]; if (b + r + 1 < n) s += src[at(b + r + 1)]; }
    }
    return out;
  };
  /* nível do rio = fundo do vale: repete a média usando só as células que não estão acima do nível atual,
     assim as paredes laterais não puxam a água para cima */
  const suavizar = pesos => {
    let a = new Float32Array(n * n), b = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) { a[i] = pesos[i] ? h[i] : 0; b[i] = pesos[i]; }
    for (let k = 0; k < 3; k++) { a = caixa(caixa(a, true), false); b = caixa(caixa(b, true), false); }
    const out = new Float32Array(n * n).fill(NaN);
    for (let i = 0; i < n * n; i++) if (b[i] > 1e-3) out[i] = a[i] / b[i];
    return out;
  };
  let atual = suavizar(rio);
  for (let it = 0; it < 1; it++) {
    const pesos = new Uint8Array(n * n);
    for (let i = 0; i < n * n; i++) pesos[i] = rio[i] && (Number.isNaN(atual[i]) || h[i] <= atual[i] + .3) ? 1 : 0;
    const novo = suavizar(pesos);
    for (let i = 0; i < n * n; i++) if (!Number.isNaN(novo[i])) atual[i] = novo[i];
  }
  /* o rio nunca sobe contra a correnteza do vale: o nível só pode ser igual ou menor que o terreno baixo ao redor */
  for (let i = 0; i < n * n; i++) if (rio[i]) nivel[i] = Number.isNaN(atual[i]) ? h[i] : atual[i];
  /* estende 2 células para fora, para a margem suave não deixar degrau */
  for (let passo_ = 0; passo_ < 6; passo_++) {
    const copia = nivel.slice();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i; if (!Number.isNaN(copia[k])) continue;
      let s = 0, c = 0;
      for (const q of [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, j > 0 ? k - n : -1, j < n - 1 ? k + n : -1]) if (q >= 0 && !Number.isNaN(copia[q])) { s += copia[q]; c++; }
      if (c) nivel[k] = s / c;
    }
  }
  return nivel;
}

/* Distância de cada ponto de água até a margem, em metros (aproximação em duas passadas). */
export function distanciaDaMargem(mask, n, metrosPorCelula) {
  const d = new Float32Array(n * n), INF = 1e9;
  for (let i = 0; i < n * n; i++) d[i] = mask[i] ? INF : 0;
  const v = (i, j) => (i < 0 || j < 0 || i >= n || j >= n) ? INF : d[j * n + i];   /* fora do bloco não é margem: a água continua no bloco vizinho */
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = j * n + i; if (d[k]) d[k] = Math.min(d[k], v(i - 1, j) + 1, v(i, j - 1) + 1, v(i - 1, j - 1) + 1.414, v(i + 1, j - 1) + 1.414); }
  for (let j = n - 1; j >= 0; j--) for (let i = n - 1; i >= 0; i--) { const k = j * n + i; if (d[k]) d[k] = Math.min(d[k], v(i + 1, j) + 1, v(i, j + 1) + 1, v(i + 1, j + 1) + 1.414, v(i - 1, j + 1) + 1.414); }
  for (let i = 0; i < n * n; i++) d[i] = Math.min(d[i], 1e4) * metrosPorCelula;
  return d;
}

const mix = (a, b, t) => a + (b - a) * t;
const passo = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/* Cor média da água reconhecida (mantém o tom real: azul, verde ou barrenta). */
export function corMediana(dados, mask) {
  const canais = [[], [], []], passo_ = Math.max(1, Math.floor(mask.reduce((s, v) => s + v, 0) / 4000));
  for (let i = 0, c = 0; i < mask.length; i++) if (mask[i] && (c++ % passo_ === 0)) for (let k = 0; k < 3; k++) canais[k].push(dados[i * 4 + k]);
  return canais.map(a => { a.sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 60; });
}

export const TOLERANCIA_M = 2.0;

/* Processa um bloco. Devolve null se não há água; senão repinta a imagem-base e devolve a máscara. */
export function processarAgua({ tela, deteccao, n, tam, osm, declive, celulaRelevo = 0, corRef = null, ruas = null, mar = null, nivelMar = null }) {
  const alturas = declive.alturas;
  const mc = tam / n, dados = deteccao;
  let mask = new Uint8Array(n * n), daImagem = 0, doOSM = 0;
  const imagem = reconhecerPelaImagem(dados, declive, n, mc);
  if (ruas) for (let i = 0; i < n * n; i++) if (ruas[i] && !osm[i]) imagem[i] = 0;   /* rua nunca é rio só pela cor */
  for (let i = 0; i < n * n; i++) { mask[i] = imagem[i] | osm[i]; daImagem += imagem[i]; doOSM += osm[i]; }
  mask = limparMascara(mask, n, mc);
  mask = expandirRasa(mask, dados, declive, n, mc, ruas);
  if (ruas) for (let i = 0; i < n * n; i++) if (ruas[i] && !osm[i]) mask[i] = 0;
  for (let i = 0; i < n * n; i++) if (osm[i]) mask[i] = 1;   /* o que está no OpenStreetMap nunca é apagado pela limpeza */
  const antesDoCorte = mask.reduce((a, v) => a + v, 0), copia = Uint8Array.from(mask);
  const tolerancia = Math.max(TOLERANCIA_M, .5 * celulaRelevo);   /* relevo grosso: margem de erro maior */
  /* água não sobe: onde o terreno está acima do nível da água é margem, não água */
  if (alturas) {
    const nv = niveisDeAgua(mask, alturas, n, mc, mar, nivelMar);
    /* por trecho de água: se o corte tirasse mais da metade, o relevo é grosso demais para decidir e o trecho fica como está */
    const visto = new Uint8Array(n * n), fila = new Int32Array(n * n);
    for (let s0 = 0; s0 < n * n; s0++) {
      if (!mask[s0] || visto[s0]) continue;
      let ini = 0, fim = 0, alto = 0; fila[fim++] = s0; visto[s0] = 1;
      while (ini < fim) {
        const c = fila[ini++], x = c % n, y = (c / n) | 0;
        if (!Number.isNaN(nv[c]) && alturas[c] > nv[c] + tolerancia) alto++;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const a = x + dx, b = y + dy;
          if (a < 0 || b < 0 || a >= n || b >= n) continue;
          const q = b * n + a;
          if (mask[q] && !visto[q]) { visto[q] = 1; fila[fim++] = q; }
        }
      }
      if (alto > 0 && alto <= fim * .5) for (let k = 0; k < fim; k++) { const c = fila[k]; if (!osm[c] && !Number.isNaN(nv[c]) && alturas[c] > nv[c] + tolerancia) mask[c] = 0; }
    }
    mask = limparMascara(mask, n, mc);
    for (let i = 0; i < n * n; i++) if (osm[i]) mask[i] = 1;
    /* trava de segurança: se o corte levou boa parte da água reconhecida, desfaz (melhor água a mais que rio nenhum) */
    if (mask.reduce((a, v) => a + v, 0) < antesDoCorte * .7) mask = copia;
  }
  let total = 0; for (let i = 0; i < n * n; i++) total += mask[i];
  if (total < Math.max(10, 600 / (mc * mc))) return null;

  const dist = distanciaDaMargem(mask, n, mc), med = corRef || corMediana(dados, mask);
  const m = document.createElement('canvas'); m.width = m.height = n;
  const mg = m.getContext('2d'), mi = mg.createImageData(n, n);
  /* suaviza a borda com média 3x3 */
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let v = 0, c = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const a = i + di, b = j + dj; if (a >= 0 && b >= 0 && a < n && b < n) { v += mask[b * n + a]; c++; } }
    const k = (j * n + i) * 4;
    mi.data[k] = Math.round(255 * v / c); mi.data[k + 1] = mask[j * n + i] ? Math.round(255 * Math.min(1, (dist[j * n + i] / 30) ** .6)) : 0; mi.data[k + 2] = 0; mi.data[k + 3] = 255;
  }
  mg.putImageData(mi, 0, 0);

  /* repinta a imagem-base: cor real da água, mais escura onde é mais fundo */
  const px = tela.width, g = tela.getContext('2d', { willReadFrequently: true }), img = g.getImageData(0, 0, px, px);
  const t = document.createElement('canvas'); t.width = t.height = px;
  const tg = t.getContext('2d', { willReadFrequently: true }); tg.imageSmoothingQuality = 'high'; tg.drawImage(m, 0, 0, px, px);
  const mk = tg.getImageData(0, 0, px, px).data, raso = med.map(v => Math.min(255, v * 1.08)), fundo = [med[0] * .72, med[1] * .8, med[2] * .88];
  for (let i = 0; i < px * px; i++) {
    const w = passo(.3, .7, mk[i * 4] / 255);
    if (!w) continue;
    const prof = mk[i * 4 + 1] / 255;
    for (let c = 0; c < 3; c++) img.data[i * 4 + c] = mix(img.data[i * 4 + c], mix(raso[c], fundo[c], prof), w);
  }
  g.putImageData(img, 0, 0);
  const suave = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) suave[i] = mi.data[i * 4] / 255;
  const nivel = alturas ? niveisDeAgua(mask, alturas, n, mc, mar, nivelMar) : null;
  /* distância (m, até 60) de cada célula até o mar: serve para nivelar a faixa de costa */
  let distMar = null;
  if (mar && nivelMar !== null && mar.some(v => v)) {
    distMar = new Float32Array(n * n); for (let i = 0; i < n * n; i++) distMar[i] = mar[i] ? 0 : 1e9;
    const A = 1, B = 1.4142;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = j * n + i; let v = distMar[k]; if (i > 0) v = Math.min(v, distMar[k - 1] + A); if (j > 0) { v = Math.min(v, distMar[k - n] + A); if (i > 0) v = Math.min(v, distMar[k - n - 1] + B); if (i < n - 1) v = Math.min(v, distMar[k - n + 1] + B); } distMar[k] = v; }
    for (let j = n - 1; j >= 0; j--) for (let i = n - 1; i >= 0; i--) { const k = j * n + i; let v = distMar[k]; if (i < n - 1) v = Math.min(v, distMar[k + 1] + A); if (j < n - 1) { v = Math.min(v, distMar[k + n] + A); if (i < n - 1) v = Math.min(v, distMar[k + n + 1] + B); if (i > 0) v = Math.min(v, distMar[k + n - 1] + B); } distMar[k] = v; }
    for (let i = 0; i < n * n; i++) distMar[i] = Math.min(60, distMar[i] * mc);
  }
  return { mascara: m, suave, nivel, distMar, nivelMar, n, metros2: total * mc * mc, daImagem: daImagem * mc * mc, doOSM: doOSM * mc * mc };
}

/* Mapa de ondulação repetível (normal map 256x256), gerado por soma de ondas inteiras. */
export function criarNormalAgua() {
  const N = 256, c = document.createElement('canvas'); c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N);
  let s = 12345; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const ondas = Array.from({ length: 26 }, (_, k) => {
    const f = 2 + Math.floor(rnd() * 22), a = Math.atan2(rnd() - .5, rnd() - .5);
    return { fx: Math.round(f * Math.cos(a)) || 1, fy: Math.round(f * Math.sin(a)) || 1, fase: rnd() * 6.283, amp: 1 / (1 + f * .35) };
  });
  const inten = 1.0 / N;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let dx = 0, dy = 0;
    for (const o of ondas) { const v = Math.cos(6.283 * (o.fx * x + o.fy * y) / N + o.fase) * o.amp * 6.283; dx += v * o.fx; dy += v * o.fy; }
    let nx = -dx * inten, ny = -dy * inten, nz = 1; const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    const k = (y * N + x) * 4;
    img.data[k] = 255 * (nx * .5 + .5); img.data[k + 1] = 255 * (ny * .5 + .5); img.data[k + 2] = 255 * (nz * .5 + .5); img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return new Promise((ok, erro) => c.toBlob(b => b ? ok(b) : erro(new Error('Falha ao criar a ondulação da água.')), 'image/png'));
}
