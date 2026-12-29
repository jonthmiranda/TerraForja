/* Toda área vira uma ilha: a borda desce até o mar (como nos GTA) e o mar continua "infinito" no visualizador.
   Daqui saem: a distância de cada ponto até a borda, o nível do mar, a rampa do terreno, o raster do mar e os
   consertos automáticos (rios que terminam no mar, ruas que terminam na praia e sem pontas soltas). */
const suave = t => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };

export function parametrosIlha(area) {
  const ext = Math.sqrt(area.m2);
  return { mar: Math.min(220, Math.max(60, ext * .05)), rampa: Math.min(400, Math.max(120, ext * .12)) };
}

/* distância (m) de um ponto de dentro até a borda do polígono; 0 fora */
export function distanciaBorda(area, x, z, limite = 1e9) {
  if (!area.contem(x, z)) return 0;
  const a = area.anel; let m = limite;
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) {
    const ax = a[j][0], az = a[j][1], bx = a[i][0], bz = a[i][1], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)), px = ax + dx * t - x, pz = az + dz * t - z, d = px * px + pz * pz;
    if (d < m * m) m = Math.sqrt(d);
  }
  return m;
}

/* grade de distâncias de um bloco (n x n amostras nos cantos das células); null se o bloco está longe da borda */
export function gradeDistancia(area, x0, z0, tam, n, alcance) {
  const cx = x0 + tam / 2, cz = z0 + tam / 2;
  if (area.contem(cx, cz) && distanciaBorda(area, cx, cz) > tam * .75 + alcance) return null;
  const a = area.anel, segs = [];
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) {
    const ax = a[j][0], az = a[j][1], bx = a[i][0], bz = a[i][1];
    if (Math.max(ax, bx) < x0 - alcance || Math.min(ax, bx) > x0 + tam + alcance || Math.max(az, bz) < z0 - alcance || Math.min(az, bz) > z0 + tam + alcance) continue;
    segs.push([ax, az, bx - ax, bz - az, (bx - ax) ** 2 + (bz - az) ** 2 || 1]);
  }
  const g = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = x0 + i / (n - 1) * tam, z = z0 + j / (n - 1) * tam;
    if (!area.contem(x, z)) { g[j * n + i] = 0; continue; }
    let m = alcance * 4;
    for (const s of segs) { const t = Math.min(1, Math.max(0, ((x - s[0]) * s[2] + (z - s[1]) * s[3]) / s[4])), px = s[0] + s[2] * t - x, pz = s[1] + s[3] * t - z, d = px * px + pz * pz; if (d < m * m) m = Math.sqrt(d); }
    g[j * n + i] = m;
  }
  return g;
}
export function lerGrade(g, n, x0, z0, tam, x, z) {
  const u = Math.min(n - 1.001, Math.max(0, (x - x0) / tam * (n - 1))), v = Math.min(n - 1.001, Math.max(0, (z - z0) / tam * (n - 1))), i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
  return (g[j * n + i] * (1 - a) + g[j * n + i + 1] * a) * (1 - b) + (g[(j + 1) * n + i] * (1 - a) + g[(j + 1) * n + i + 1] * a) * b;
}

/* a altura vira ilha: mar na faixa externa, rampa suave até o terreno real */
export function alturaIlha(h, d, P, nivel) {
  if (d >= P.mar + P.rampa) return h;
  if (d <= P.mar) return nivel - 2;
  const f = suave((d - P.mar) / P.rampa);
  return (nivel - 2) + (Math.max(h, nivel + .3) - (nivel - 2)) * f;
}
/* mar do bloco no raster (n x n): faixa externa da ilha */
export function marDaIlha(g, n, gn, P) {
  const m = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const gi = Math.min(gn - 1, Math.round(i / (n - 1) * (gn - 1))), gj = Math.min(gn - 1, Math.round(j / (n - 1) * (gn - 1)));
    m[j * n + i] = g[gj * gn + gi] <= P.mar + 1 ? 1 : 0;
  }
  return m;
}
/* nível do mar quando o OSM não tem costa: um pouco abaixo do ponto mais baixo da área */
export function nivelDaIlha(alt, area) {
  const [x0, z0, x1, z1] = area.caixa, v = []; const N = 40;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = x0 + (i + .5) / N * (x1 - x0), z = z0 + (j + .5) / N * (z1 - z0);
    if (area.contem(x, z)) { const h = alt(x, z); if (Number.isFinite(h)) v.push(h); }
  }
  v.sort((a, b) => a - b); return v.length ? v[Math.floor(v.length * .02)] - 1 : 0;
}

/* ---------- consertos automáticos ---------- */

/* rios sem foz: o final de cada rio que não chega ao mar nem em outra água continua ladeira abaixo até o mar */
export function estenderRios(feicoes, alt, area, P) {
  const linhas = feicoes.filter(f => f.tipo === 'linha'), outras = feicoes.filter(f => f.tipo === 'poligono');
  const pertoDeAgua = (x, z, exceto) => {
    for (const f of outras) for (const anel of f.aneis) { let dentro = false; for (let i = 0, j = anel.length - 1; i < anel.length; j = i++) if ((anel[i][1] > z) !== (anel[j][1] > z) && x < (anel[j][0] - anel[i][0]) * (z - anel[i][1]) / (anel[j][1] - anel[i][1]) + anel[i][0]) dentro = !dentro; if (dentro) return true; }
    for (const l of linhas) if (l !== exceto) for (const p of l.pts) if (Math.hypot(p[0] - x, p[1] - z) < 25) return true;
    return false;
  };
  let estendidos = 0;
  for (const l of linhas) {
    if (l.pts.length < 2) continue;
    const ini = l.pts[0], fim = l.pts[l.pts.length - 1], hi = alt(ini[0], ini[1]), hf = alt(fim[0], fim[1]);
    if (!Number.isFinite(hi) || !Number.isFinite(hf)) continue;
    const jusante = hf <= hi ? fim : ini, extra = [];
    let x = jusante[0], z = jusante[1], h = Math.min(hi, hf);
    if (!area.contem(x, z) || distanciaBorda(area, x, z) < P.mar + 30 || pertoDeAgua(x, z, l)) continue;
    const passo = 30;
    for (let k = 0; k < 140; k++) {
      let melhor = null, hm = h;
      for (let a = 0; a < 8; a++) { const nx = x + Math.cos(a * Math.PI / 4) * passo, nz = z + Math.sin(a * Math.PI / 4) * passo, nh = alt(nx, nz); if (Number.isFinite(nh) && nh < hm) { hm = nh; melhor = [nx, nz]; } }
      if (!melhor) break;
      x = melhor[0]; z = melhor[1]; h = hm; extra.push([x, z]);
      if (!area.contem(x, z) || distanciaBorda(area, x, z) < P.mar + 10 || pertoDeAgua(x, z, l)) break;
    }
    if (extra.length >= 2) { if (jusante === fim) l.pts.push(...extra); else l.pts.unshift(...extra.reverse()); estendidos++; }
  }
  return estendidos;
}

/* ruas: param na praia (nada dentro do mar), pontas soltas perto de outra rua são ligadas a ela, e trechos isolados pequenos somem */
export function consertarVias(cena, area, P) {
  const margem = P.mar + 18, antes = cena.vias.length; let ligadas = 0, cortadas = 0;
  const livre = (x, z) => area.contem(x, z) && distanciaBorda(area, x, z, margem + 1) > margem;
  const novas = [];
  /* ponto onde o segmento a→b cruza a praia (bisseção) */
  const cruza = (a, b) => { let u = a, w = b; for (let i = 0; i < 14; i++) { const m = [(u[0] + w[0]) / 2, (u[1] + w[1]) / 2]; livre(m[0], m[1]) ? (u = m) : (w = m); } return u; };
  for (const v of cena.vias) {
    let atual = [];
    for (let i = 0; i < v.pts.length; i++) {
      const p = v.pts[i], ok = livre(p[0], p[1]), ant = i ? v.pts[i - 1] : null;
      if (ok) { if (!atual.length && ant) { cortadas++; atual.push(cruza(p, ant)); } atual.push(p); }
      else { if (atual.length) { atual.push(cruza(ant, p)); cortadas++; } if (atual.length > 1) novas.push({ ...v, pts: atual }); atual = []; }
    }
    if (atual.length > 1) novas.push({ ...v, pts: atual });
  }
  const rodas = novas.filter(v => v.c === 'r');
  const noSeg = (x, z, ign) => {
    let m = 40, q = null;
    for (const v of rodas) { if (v === ign) continue; for (let i = 0; i < v.pts.length - 1; i++) {
      const a = v.pts[i], b = v.pts[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1, t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / l2)), px = a[0] + dx * t, pz = a[1] + dz * t, d = Math.hypot(px - x, pz - z);
      if (d < m) { m = d; q = [px, pz]; } } }
    return q;
  };
  const conectado = (x, z, ign) => { for (const v of rodas) { if (v === ign) continue; for (const p of v.pts) if (Math.hypot(p[0] - x, p[1] - z) < 3) return true; } return false; };
  for (const v of rodas) {
    const lig = (p, ini) => { if (conectado(p[0], p[1], v)) return; const q = noSeg(p[0], p[1], v); if (q && Math.hypot(q[0] - p[0], q[1] - p[1]) > 1) { ini ? v.pts.unshift(q) : v.pts.push(q); ligadas++; } };
    lig(v.pts[0], true); lig(v.pts[v.pts.length - 1], false);
  }
  const comp = v => { let s = 0; for (let i = 1; i < v.pts.length; i++) s += Math.hypot(v.pts[i][0] - v.pts[i - 1][0], v.pts[i][1] - v.pts[i - 1][1]); return s; };
  const vias = novas.filter(v => v.c !== 'r' || comp(v) > 100 || v.ponte || conectado(v.pts[0][0], v.pts[0][1], v) || conectado(v.pts.at(-1)[0], v.pts.at(-1)[1], v));
  cena.vias = vias;
  cena.predios = cena.predios.filter(b => { let sx = 0, sz = 0; for (const p of b.pts) { sx += p[0]; sz += p[1]; } return livre(sx / b.pts.length, sz / b.pts.length); });
  cena.arvores = cena.arvores.filter(p => livre(p[0], p[1]));
  return { ligadas, cortadas, removidas: antes - vias.length };
}
