/* Motor de simulação da Defesa Civil: chuva, escoamento, alagamento e deslizamento.
   Roda numa grade regular de relevo (metros). Sem dependências.

   Modelos usados (todos simplificados, para triagem e planejamento, não para decisão final):
   - Chuva efetiva: método SCS-CN (número da curva) por célula, com umidade antecedente (AMC I/II/III).
   - Propagação do alagamento: ondas de águas rasas na forma inercial (Bates et al., 2010 / LISFLOOD-FP).
   - Perigo da água: h·(v+0,5) (Defra FD2320).
   - Deslizamento: talude infinito com poropressão (FS = resistência / tensão cisalhante). */

export const G = 9.81;

/* ---------- classes de referência (editáveis em CLASSES) ---------- */
export const CLASSES = {
  /* intensidade da chuva, mm/h (referência OMM/INMET) */
  chuva: [[0.1, 'Sem chuva'], [2.5, 'Fraca'], [10, 'Moderada'], [50, 'Forte'], [Infinity, 'Muito forte']],
  /* profundidade, m */
  prof: [[0.1, 'Seco'], [0.25, 'Transitável'], [0.5, 'Risco para veículos'], [1, 'Perigo para pessoas'], [Infinity, 'Grave']],
  /* perigo h(v+0,5) */
  perigo: [[0.75, 'Baixo'], [1.25, 'Moderado'], [2.5, 'Significativo'], [Infinity, 'Extremo']],
  /* declividade, graus */
  declive: [[5, 'Plana'], [15, 'Suave'], [30, 'Moderada/forte'], [45, 'Muito forte'], [Infinity, 'Escarpada']]
};
export const classe = (tabela, v) => { for (const [lim, nome] of tabela) if (v < lim) return nome; return tabela[tabela.length - 1][1]; };

export const NIVEIS_ALERTA = [
  { nome: 'Observação', cor: '#4caf7a', acao: 'Acompanhar a previsão e as estações. Manter equipes de prontidão.' },
  { nome: 'Atenção', cor: '#e8c547', acao: 'Reforçar o monitoramento dos pontos críticos. Avisar lideranças comunitárias e equipes de campo.' },
  { nome: 'Alerta', cor: '#f08a3c', acao: 'Emitir alerta à população (SMS 40199, sirenes, redes). Preparar abrigos e rotas de saída. Interditar vias alagáveis.' },
  { nome: 'Alerta máximo', cor: '#e5484d', acao: 'Evacuar as áreas de risco indicadas, acionar bombeiros e SAMU, abrir abrigos, interditar vias e encostas.' }
];

/* solos para o modelo de deslizamento: coesão (kPa), ângulo de atrito (graus) */
export const SOLOS = {
  residual: { nome: 'Solo residual (padrão)', c: 5, phi: 28 },
  argiloso: { nome: 'Argiloso', c: 8, phi: 24 },
  arenoso: { nome: 'Arenoso', c: 2, phi: 33 },
  alterada: { nome: 'Rocha alterada / saprolito', c: 12, phi: 35 },
  aterro: { nome: 'Aterro / solo solto', c: 1, phi: 26 }
};

/* cobertura do solo: CN (escoamento), coesão das raízes (kPa), profundidade das raízes (m), rugosidade de Manning */
export const COBERTURA = [
  { nome: 'Solo exposto / urbano', cn: 88, coesao: 0, raiz: 0, manning: .035, cor: '#c9a27a' },
  { nome: 'Grama / pasto', cn: 79, coesao: 1.5, raiz: .3, manning: .045, cor: '#a8d060' },
  { nome: 'Arbusto / capoeira', cn: 72, coesao: 4, raiz: 1, manning: .07, cor: '#5fae4e' },
  { nome: 'Mata', cn: 62, coesao: 7, raiz: 2, manning: .10, cor: '#2f7d3a' }
];

/* ---------- pré-processamento do relevo ---------- */
class Heap {
  constructor() { this.k = []; this.v = []; }
  get n() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v, rk = k[0], rv = v[0], lk = k.pop(), lv = v.pop(), n = k.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && k[c + 1] < k[c]) c++; if (k[c] >= lk) break; k[i] = k[c]; v[i] = v[c]; i = c; } k[i] = lk; v[i] = lv; }
    return rv;
  }
}
const VIZ = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

/* gr: { nx, nz, cell, x0, z0, H (NaN fora da área), verde (0..1) } */
export function preparar(gr) {
  const { nx, nz, cell } = gr, N = nx * nz, H = gr.H;
  const valido = new Uint8Array(N); let minH = Infinity, maxH = -Infinity, nValidos = 0;
  for (let i = 0; i < N; i++) if (!Number.isNaN(H[i])) { valido[i] = 1; nValidos++; if (H[i] < minH) minH = H[i]; if (H[i] > maxH) maxH = H[i]; }
  /* declividade (graus) */
  const decl = new Float32Array(N);
  const hv = (x, z, ref) => { if (x < 0 || z < 0 || x >= nx || z >= nz) return ref; const v = H[z * nx + x]; return Number.isNaN(v) ? ref : v; };
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const i = z * nx + x; if (!valido[i]) continue; const h = H[i];
    const dx = (hv(x + 1, z, h) - hv(x - 1, z, h)) / (2 * cell), dz = (hv(x, z + 1, h) - hv(x, z - 1, h)) / (2 * cell);
    decl[i] = Math.atan(Math.hypot(dx, dz)) * 180 / Math.PI;
  }
  /* enche depressões (priority-flood) para achar o caminho da água */
  const Hr = gr.Hsim || H;                       /* relevo com valas e barreiras, só para o caminho da água */
  const Hf = Float32Array.from(Hr), fechado = new Uint8Array(N), heap = new Heap();
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const i = z * nx + x;
    if (!valido[i]) { Hf[i] = -1e6; continue; }
    let borda = x === 0 || z === 0 || x === nx - 1 || z === nz - 1;
    if (!borda) for (const [a, b] of VIZ) if (!valido[(z + b) * nx + x + a]) { borda = true; break; }
    if (borda) { heap.push(Hf[i], i); fechado[i] = 1; }
  }
  while (heap.n) {
    const i = heap.pop(), x = i % nx, z = (i / nx) | 0;
    for (const [a, b] of VIZ) {
      const xx = x + a, zz = z + b; if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = zz * nx + xx; if (fechado[j] || !valido[j]) continue;
      fechado[j] = 1; if (Hf[j] <= Hf[i]) Hf[j] = Hf[i] + 1e-3; heap.push(Hf[j], j);
    }
  }
  /* direção D8 (receptor), acumulação de fluxo */
  const rec = new Int32Array(N).fill(-1);
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
    const i = z * nx + x; if (!valido[i]) continue;
    let melhor = -1, mg = 0;
    for (const [a, b, d] of VIZ) {
      const xx = x + a, zz = z + b; if (xx < 0 || zz < 0 || xx >= nx || zz >= nz) continue;
      const j = zz * nx + xx, g = (Hf[i] - Hf[j]) / d; if (g > mg) { mg = g; melhor = j; }
    }
    rec[i] = melhor;
  }
  const ordem = []; for (let i = 0; i < N; i++) if (valido[i]) ordem.push(i);
  ordem.sort((a, b) => Hf[b] - Hf[a]);
  const acum = new Float32Array(N).fill(1);
  for (const i of ordem) { if (rec[i] >= 0 && valido[rec[i]]) acum[rec[i]] += acum[i]; }
  /* drenagem: células com área a montante grande o bastante */
  const limiar = Math.max(25000 / (cell * cell), 30);
  const dren = new Uint8Array(N); for (let i = 0; i < N; i++) if (valido[i] && (acum[i] >= limiar || (gr.canal && gr.canal[i] > 0))) dren[i] = 1;
  /* HAND: altura acima da drenagem mais próxima, seguindo o caminho da água */
  const hand = new Float32Array(N), drenH = new Float32Array(N);
  for (let k = ordem.length - 1; k >= 0; k--) {
    const i = ordem[k];
    if (dren[i]) { drenH[i] = H[i]; hand[i] = 0; continue; }
    const r = rec[i];
    drenH[i] = r >= 0 && valido[r] ? drenH[r] : H[i];
    hand[i] = Math.max(0, H[i] - drenH[i]);
  }
  /* índice topográfico de umidade, normalizado 0..1 */
  const twi = new Float32Array(N), tmp = [];
  for (let i = 0; i < N; i++) if (valido[i]) {
    const tb = Math.tan(Math.max(.5, decl[i]) * Math.PI / 180);
    twi[i] = Math.log((acum[i] * cell) / tb); tmp.push(twi[i]);
  }
  tmp.sort((a, b) => a - b);
  const p5 = tmp[Math.floor(tmp.length * .05)] ?? 0, p95 = tmp[Math.floor(tmp.length * .95)] ?? 1;
  for (let i = 0; i < N; i++) twi[i] = valido[i] ? Math.max(0, Math.min(1, (twi[i] - p5) / Math.max(1e-6, p95 - p5))) : 0;
  /* estatísticas fixas do terreno */
  let somaDecl = 0, a30 = 0, a45 = 0, planicie = 0, nDren = 0;
  for (let i = 0; i < N; i++) if (valido[i]) { somaDecl += decl[i]; if (decl[i] > 30) a30++; if (decl[i] > 45) a45++; if (hand[i] < 5) planicie++; if (dren[i]) nDren++; }
  const area = nValidos * cell * cell;
  return {
    valido, decl, acum, dren, hand, twi, rec, Hf, nValidos, area, minH, maxH,
    terreno: {
      areaHa: area / 1e4, minH, maxH, amplitude: maxH - minH, declMedia: somaDecl / Math.max(1, nValidos),
      pct30: 100 * a30 / Math.max(1, nValidos), pct45: 100 * a45 / Math.max(1, nValidos), pctPlanicie: 100 * planicie / Math.max(1, nValidos),
      drenagemKm: nDren * cell / 1000, densidadeDren: (nDren * cell / 1000) / (area / 1e6)
    }
  };
}

/* ---------- cenário e simulação ---------- */
export const PADROES = {
  constante: t => 1,
  pico: t => { const x = t; return x < .4 ? x / .4 * 2 : Math.max(0, 2 * (1 - (x - .4) / .6)) + .0; },   /* triangular, pico em 40% */
  crescente: t => 2 * t
};
export const PREDEFINIDOS = {
  fraca: { nome: 'Chuva fraca', intens: 2, dur: 6 },
  moderada: { nome: 'Chuva moderada', intens: 8, dur: 6 },
  forte: { nome: 'Chuva forte', intens: 25, dur: 4 },
  muito: { nome: 'Chuva muito forte', intens: 60, dur: 3 },
  extrema: { nome: 'Tempestade extrema', intens: 110, dur: 2 },
  prolongada: { nome: 'Chuva prolongada (72 h)', intens: 6, dur: 72 },
  evento: { nome: 'Evento de desastre (ex.: 250 mm em 24 h)', intens: 10.4, dur: 24 }
};
const AMC = { seco: 0, normal: 1, saturado: 2 };
const cnAjustado = (cn, amc) => amc === 0 ? 4.2 * cn / (10 - .058 * cn) : amc === 2 ? 23 * cn / (10 + .13 * cn) : cn;

export class Simulacao {
  constructor(gr, pre, p) {
    this.gr = gr; this.pre = pre; this.p = { manning: .05, profMin: .1, ...p };
    const N = gr.nx * gr.nz; this.N = N;
    this.h = new Float32Array(N); this.hmax = new Float32Array(N); this.hazmax = new Float32Array(N); this.vmax = new Float32Array(N);
    this.qx = new Float32Array(N); this.qz = new Float32Array(N);
    this.Hs = gr.Hsim || gr.H; this.nm = new Float32Array(N); this.bloq = gr.bloq || new Uint8Array(N); this.sumidouros = gr.sumidouros || []; this.ligacoes = gr.ligacoes || [];
    this.roof = new Int32Array(N).fill(-1); this.escoado = 0;
    this.S = new Float32Array(N); this.Qc = new Float32Array(N); this.infil = new Float32Array(N);
    this.fs = new Float32Array(N).fill(9); this.fsMin = new Float32Array(N).fill(9); this.tFalha = new Float32Array(N).fill(-1); this.alcance = new Uint8Array(N);
    this.tPrimeiroAlag = -1; this.tPrimeiraRuptura = -1; this.alcanceMax = 0;
    this.reiniciar();
  }
  reiniciar() {
    const { gr, pre, p, N } = this, amc = AMC[p.umidade ?? 'normal'];
    for (const a of [this.h, this.hmax, this.hazmax, this.vmax, this.qx, this.qz, this.Qc, this.infil, this.alcance]) a.fill(0);
    this.fs.fill(9); this.fsMin.fill(9); this.tFalha.fill(-1);
    const nx = gr.nx, fatorN = (p.manning ?? .05) / .05;
    for (let i = 0; i < N; i++) {
      /* CN pela cobertura do solo; leito de rio, valas e telhados escoam tudo (98) */
      const cob = gr.cobertura ? gr.cobertura[i] : 1, C = COBERTURA[cob] || COBERTURA[1];
      let cn = C.cn; if ((pre.hand[i] === 0 && pre.dren[i]) || (gr.canal && gr.canal[i] > 0) || this.bloq[i]) cn = 98;
      this.S[i] = 25400 / cnAjustado(cn, amc) - 254;
      this.nm[i] = ((gr.canal && gr.canal[i] > 0) ? .03 : this.bloq[i] ? .03 : C.manning) * fatorN;
      if (this.bloq[i]) {            /* a chuva do telhado vai para o vizinho livre mais baixo */
        let melhor = -1, hm = Infinity, x = i % nx, z = (i / nx) | 0;
        for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + a, zz = z + b; if (xx < 0 || zz < 0 || xx >= nx || zz >= gr.nz) continue; const j = zz * nx + xx; if (pre.valido[j] && !this.bloq[j] && this.Hs[j] < hm) { hm = this.Hs[j]; melhor = j; } }
        this.roof[i] = melhor;
      }
    }
    this.t = 0; this.P = 0; this.dpAc = 0; this.tChuva = -99; this.dtUlt = 1; this.hm = 0.01; this.passos = 0;
    this.slots = [];           /* chuva por minuto simulado, para acumulados de 1/3/6/24 h */
    this.serie = []; this.proxSerie = 0; this.proxDesl = 0; this.estat = null;
    this.tPrimeiroAlag = -1; this.tPrimeiraRuptura = -1; this.alcanceMax = 0;
    this.picoIntens = 0; this.volumeChuvaM3 = 0;
    this.atualizarEstat();
  }
  get fim() { return this.t >= this.p.dur * 3600 + (this.p.pos ?? 0) * 3600; }
  intensidade(t = this.t) {
    const T = this.p.dur * 3600; if (t >= T) return 0;
    if (this.p.serie) return Math.max(0, this.p.serie[Math.min(this.p.serie.length - 1, Math.floor(t / 3600))] || 0);   /* previsão hora a hora */
    return Math.max(0, this.p.intens * PADROES[this.p.padrao ?? 'constante'](t / T));
  }
  /* um passo de tempo (segundos simulados) */
  passo(dtMax = 10) {
    const { gr, pre, p } = this, nx = gr.nx, nz = gr.nz, c = gr.cell, H = this.Hs, h = this.h, qx = this.qx, qz = this.qz, valido = pre.valido;
    let dt = Math.min(dtMax, Math.max(.05, (this.p.cfl || .85) * c / Math.sqrt(G * Math.max(this.hm, .02))));
    /* chuva efetiva por célula (SCS-CN) */
    const i0 = this.intensidade(this.t + dt / 2), dP0 = i0 * dt / 3600;
    /* o escoamento (SCS-CN) é calculado em blocos de ~20 s simulados: o resultado é o mesmo e o custo cai muito */
    this.dpAc = (this.dpAc || 0) + dP0;
    let dP = 0;
    if (this.dpAc > 0 && (this.t - (this.tChuva ?? -99) >= 20 || i0 <= 0)) { dP = this.dpAc; this.dpAc = 0; this.tChuva = this.t; }
    const Pn = this.P + dP;
    if (dP0 > 0 && i0 > this.picoIntens) this.picoIntens = i0;
    if (dP > 0) {
      for (let i = 0; i < this.N; i++) {
        if (!valido[i]) continue;
        const S = this.S[i], Ia = .2 * S; let Q = 0;
        if (Pn > Ia) Q = (Pn - Ia) * (Pn - Ia) / (Pn - Ia + S);
        const dQ = Q - this.Qc[i]; if (dQ > 0) { const alvo = this.bloq[i] ? this.roof[i] : i; if (alvo >= 0) h[alvo] += dQ / 1000; this.Qc[i] = Q; }
        this.infil[i] = Math.max(0, Pn - Q);
      }
      this.volumeChuvaM3 += dP / 1000 * pre.area;
      this.P = Pn;
    }
    const slot = Math.floor(this.t / 60); while (this.slots.length <= slot) this.slots.push(0); this.slots[slot] += dP0;
    /* cheia do rio: nível extra sobre a calha (HAND), só em células ligadas à drenagem */
    const cheia = p.cheia || 0;
    /* fluxos (formulação inercial) */
    const hmin = 1e-3; let hm = 0; const bloq = this.bloq;
    const eta = i => H[i] + h[i];
    for (let z = 0; z < nz; z++) {
      for (let x = 0; x < nx; x++) {
        const i = z * nx + x;
        if (!valido[i] || bloq[i]) { qx[i] = 0; qz[i] = 0; continue; }
        /* leste */
        if (h[i] <= hmin && h[i + 1] <= hmin) qx[i] = 0;
        else if (x + 1 < nx && valido[i + 1] && !bloq[i + 1]) qx[i] = this.fluxo(qx[i], i, i + 1, dt, c, hmin); else qx[i] = 0;
        /* sul */
        if (h[i] <= hmin && h[i + nx] <= hmin) qz[i] = 0;
        else if (z + 1 < nz && valido[i + nx] && !bloq[i + nx]) qz[i] = this.fluxo(qz[i], i, i + nx, dt, c, hmin); else qz[i] = 0;
      }
    }
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
      const i = z * nx + x; if (!valido[i] || bloq[i]) continue;
      let d = qx[i] - (x > 0 && valido[i - 1] ? qx[i - 1] : 0) + qz[i] - (z > 0 && valido[i - nx] ? qz[i - nx] : 0);
      /* saída livre nas bordas do terreno */
      let nv = h[i] - dt * d / c;
      if (nv > 0 && (x === 0 || z === 0 || x === nx - 1 || z === nz - 1 || !valido[i + 1] || !valido[i - 1] || !valido[i + nx] || !valido[i - nx])) nv -= Math.min(nv, Math.sqrt(G) * Math.pow(nv, 1.5) * dt / c * .5);
      h[i] = nv < 0 ? 0 : nv;
      if (h[i] > hm) hm = h[i];
    }
    /* bueiros (sumidouros) e galerias/bueiros de travessia (ligações) */
    for (const s of this.sumidouros) { const v = Math.min(h[s.i], s.cap * dt / (c * c)); if (v > 0) { h[s.i] -= v; this.escoado += v * c * c; } }
    for (const l of this.ligacoes) { const v = Math.min(h[l.a], l.cap * dt / (c * c)); if (v > 0) { h[l.a] -= v; h[l.b] += v; } }
    this.hm = Math.max(hm, .01);
    this.t += dt; this.dtUlt = dt; this.passos++;
    /* envelopes */
    for (let i = 0; i < this.N; i++) {
      const hh = h[i]; if (hh <= 0) continue; if (hh > this.hmax[i]) this.hmax[i] = hh;
      if (hh > p.profMin) {
        const x = i % nx, vxm = (qx[i] + (x > 0 ? qx[i - 1] : 0)) / 2, vzm = (qz[i] + (i >= nx ? qz[i - nx] : 0)) / 2;
        const v = Math.sqrt(vxm * vxm + vzm * vzm) / hh, haz = hh * (v + .5);
        if (v > this.vmax[i]) this.vmax[i] = v; if (haz > this.hazmax[i]) this.hazmax[i] = haz;
      }
    }
    if (this.t >= this.proxDesl) { this.proxDesl = this.t + 120; this.atualizarDeslizamento(); }
    if (this.t >= this.proxSerie) { this.proxSerie = this.t + 300; this.atualizarEstat(); this.serie.push({ t: this.t, ...this.estat.serie }); }
    return dt;
  }
  fluxo(q, a, b, dt, c, hmin) {
    const nn = (this.nm[a] + this.nm[b]) / 2, n2 = nn * nn;
    const H = this.Hs, h = this.h, ea = H[a] + h[a], eb = H[b] + h[b];
    const hf = Math.max(ea, eb) - Math.max(H[a], H[b]);
    if (hf <= hmin) return 0;
    let r = (q - G * hf * dt * (eb - ea) / c) / (1 + G * dt * n2 * Math.abs(q) / (hf * hf * Math.cbrt(hf)));
    /* limita para não esvaziar a célula de origem num passo */
    if (r > 0) r = Math.min(r, h[a] * c / (4 * dt)); else r = Math.max(r, -h[b] * c / (4 * dt));
    return r;
  }
  /* estabilidade de encostas (talude infinito com poropressão) */
  atualizarDeslizamento() {
    const { gr, pre, p } = this, nx = gr.nx, N = this.N, solo = SOLOS[p.solo ?? 'residual'] ?? SOLOS.residual;
    const zs = p.espessura ?? 1.5, gam = 18, gw = G, cap = 250 * (zs / 1.5);   /* mm de água que o solo comporta */
    const w0 = { seco: .15, normal: .35, saturado: .7 }[p.umidade ?? 'normal'];
    const tanPhi = Math.tan(solo.phi * Math.PI / 180);
    for (let i = 0; i < N; i++) {
      if (!pre.valido[i]) continue;
      const b = pre.decl[i] * Math.PI / 180;
      if (b < .05) { this.fs[i] = 9; continue; }
      if (this.bloq[i]) { this.fs[i] = 9; continue; }
      const C = COBERTURA[gr.cobertura ? gr.cobertura[i] : 1] || COBERTURA[1], cr = C.coesao * Math.min(1, C.raiz / zs);   /* raízes só ajudam até onde chegam */
      const m = Math.max(0, Math.min(1, (w0 + this.infil[i] / cap * (.7 + .6 * pre.twi[i])) * (1 + .15 * pre.twi[i])));
      const cos2 = Math.cos(b) ** 2, num = solo.c + cr + (gam * zs * cos2 - m * gw * zs * cos2) * tanPhi, den = gam * zs * Math.sin(b) * Math.cos(b);
      const fs = Math.min(9, num / den); this.fs[i] = fs;
      if (fs < this.fsMin[i]) this.fsMin[i] = fs;
      if (fs < 1 && this.tFalha[i] < 0) { this.tFalha[i] = this.t; if (this.tPrimeiraRuptura < 0) this.tPrimeiraRuptura = this.t; }
    }
    /* alcance: a massa desce pela linha de maior declive enquanto a encosta passa de ~8 graus */
    this.alcance.fill(0); let amax = 0, tracos = 0;
    for (let i = 0; i < N && tracos < 4000; i++) {
      if (this.tFalha[i] < 0) continue;
      tracos++; let j = i, d = 0;
      for (let k = 0; k < 60; k++) {
        const r = pre.rec[j]; if (r < 0 || !pre.valido[r]) break;
        d += gr.cell * (Math.abs((r % nx) - (j % nx)) + Math.abs(((r / nx) | 0) - ((j / nx) | 0)) === 2 ? Math.SQRT2 : 1);
        j = r; this.alcance[j] = 1;
        if (pre.decl[j] < 8 && d > 25) break; if (d > 400) break;
      }
      if (d > amax) amax = d;
    }
    this.alcanceMax = Math.max(this.alcanceMax, amax);
  }
  /* indicadores do instante atual */
  atualizarEstat() {
    const { gr, pre, p } = this, c2 = gr.cell * gr.cell, nx = gr.nx, h = this.h, N = this.N;
    let nAlag = 0, soma = 0, vol = 0, hm = 0, vm = 0, hz = 0, c1 = 0, c2n = 0, c3 = 0, c4 = 0, iMax = -1, nInst = 0, nAlcance = 0, fsMin = 9, iFs = -1, nMax = 0;
    for (let i = 0; i < N; i++) {
      if (!pre.valido[i]) continue;
      const hh = h[i];
      if (hh >= p.profMin) { nAlag++; soma += hh; if (hh < .25) c1++; else if (hh < .5) c2n++; else if (hh < 1) c3++; else c4++; }
      vol += hh * c2; if (hh > hm) { hm = hh; iMax = i; }
      if (this.hmax[i] >= p.profMin) nMax++;
      if (this.vmax[i] > vm) vm = this.vmax[i]; if (this.hazmax[i] > hz) hz = this.hazmax[i];
      if (this.tFalha[i] >= 0) nInst++;
      if (this.alcance[i]) nAlcance++;
      if (this.fsMin[i] < fsMin) { fsMin = this.fsMin[i]; iFs = i; }
    }
    if (nAlag > 0 && this.tPrimeiroAlag < 0) this.tPrimeiroAlag = this.t;
    /* acumulados em janelas */
    const soma_ = h => { let s = 0; const k = Math.floor(this.t / 60), ini = Math.max(0, k - h * 60 + 1); for (let i = ini; i <= k && i < this.slots.length; i++) s += this.slots[i]; return s; };
    const area = pre.area, dens = p.densidade ?? 0;
    const exposta = (nMax * c2 + nInst * c2 + nAlcance * c2) / 1e4;
    const e = {
      t: this.t, intens: this.intensidade(), classeChuva: classe(CLASSES.chuva, this.intensidade()), acum: this.P, a1: soma_(1), a3: soma_(3), a6: soma_(6), a24: soma_(24), pico: this.picoIntens,
      mensalPct: p.mediaMensal ? 100 * this.P / p.mediaMensal : null,
      areaAlagHa: nAlag * c2 / 1e4, pctAlag: 100 * nAlag * c2 / area, profMax: hm, profMedia: nAlag ? soma / nAlag : 0, volumeM3: vol, volumeChuvaM3: this.volumeChuvaM3,
      velMax: vm, perigoMax: hz, classePerigo: classe(CLASSES.perigo, hz), c1: c1 * c2 / 1e4, c2: c2n * c2 / 1e4, c3: c3 * c2 / 1e4, c4: c4 * c2 / 1e4,
      areaAlagMaxHa: nMax * c2 / 1e4, tPrimeiroAlag: this.tPrimeiroAlag,
      fsMin, areaInstHa: nInst * c2 / 1e4, pctInst: 100 * nInst * c2 / area, volDeslM3: nInst * c2 * (p.espessura ?? 1.5), alcance: this.alcanceMax, areaAlcanceHa: nAlcance * c2 / 1e4, tPrimeiraRuptura: this.tPrimeiraRuptura,
      escoadoM3: this.escoado, expostos: dens * (nMax + nInst + nAlcance) * c2 / 1e4, dens, domicilios: null,
      iMaxProf: iMax, iFsMin: iFs
    };
    e.domicilios = e.expostos / (p.pessoasPorDomicilio ?? 3.3);
    e.populacaoTotal = dens * area / 1e4;
    /* nível de alerta: o maior entre chuva, alagamento e deslizamento */
    const chuva = Math.max(e.a24 >= 100 || e.intens >= 50 ? 3 : e.a24 >= 70 || e.intens >= 25 ? 2 : e.a24 >= 40 || e.intens >= 10 ? 1 : 0, e.a3 >= 90 ? 3 : e.a3 >= 60 ? 2 : e.a3 >= 30 ? 1 : 0);
    const alag = e.profMax >= 1 || e.pctAlag >= 5 || e.perigoMax >= 2.5 ? 3 : e.profMax >= .5 || e.perigoMax >= 1.25 ? 2 : e.profMax >= .1 ? 1 : 0;
    const desl = e.pctInst >= 1 ? 3 : e.pctInst >= .2 ? 2 : e.areaInstHa > 0 ? 1 : 0;
    e.niveis = { chuva, alag, desl }; e.nivel = Math.max(chuva, alag, desl);
    e.serie = { intens: e.intens, acum: e.acum, areaAlagHa: e.areaAlagHa, profMax: e.profMax, areaInstHa: e.areaInstHa, volumeM3: e.volumeM3, nivel: e.nivel };
    this.estat = e; return e;
  }
  /* profundidade efetiva (simulada + cheia do rio pelo HAND) para exibição */
  profundidade(i) {
    const cheia = this.p.cheia || 0; let d = this.h[i];
    if (cheia > 0 && this.pre.valido[i]) { const r = cheia - this.pre.hand[i]; if (r > d) d = r; }
    return d;
  }
}

/* ---------- pontos críticos ---------- */
export function pontosCriticos(sim, n = 6) {
  const { gr, pre } = sim, nx = gr.nx, c = gr.cell, saida = { alagamento: [], deslizamento: [] };
  const cand = (arr, key, menor) => {
    const idx = []; for (let i = 0; i < sim.N; i++) if (pre.valido[i] && (menor ? arr[i] < 5 : arr[i] > .05)) idx.push(i);
    idx.sort((a, b) => menor ? arr[a] - arr[b] : arr[b] - arr[a]);
    const out = [], min = Math.max(5 * c, 60);
    for (const i of idx) {
      const x = gr.x0 + (i % nx + .5) * c, z = gr.z0 + (((i / nx) | 0) + .5) * c;
      if (out.every(o => Math.hypot(o.x - x, o.z - z) > min)) out.push({ i, x, z, valor: arr[i] });
      if (out.length >= n) break;
    }
    return out;
  };
  saida.alagamento = cand(sim.hmax, 'hmax', false);
  saida.deslizamento = cand(sim.fsMin, 'fs', true).filter(p => p.valor < 1.3);
  return saida;
}
