/* Download de relevo e imagens, com fila, cache e reprojeção para a grade em metros. */
import { mercX, mercY } from './geo.js';
import { ampliar } from './ia.js';

export const FONTES = {
  esri: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?blankTile=false',
    zoom: 19, credito: 'Imagem: Esri, Maxar, Earthstar Geographics e comunidade GIS',
    licenca: 'Atenção: os termos da Esri restringem baixar e redistribuir as imagens. Para entregar a clientes, confirme a licença ou use outra fonte.'
  },
  eox: {
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg',
    zoom: 14, credito: 'Sentinel-2 cloudless (https://s2maps.eu) by EOX IT Services GmbH (contém dados Copernicus Sentinel modificados 2016)',
    licenca: 'CC BY 4.0: uso comercial permitido com crédito. Resolução de 10 m.'
  }
};
const RELEVO = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
export const CREDITO_RELEVO = 'Relevo: Terrain Tiles (Mapzen / AWS Open Data)';

let ativos = 0;
const fila = [];
async function naFila(fn) {
  if (ativos >= 12) await new Promise(r => fila.push(r)); else ativos++;
  try { return await fn(); }
  finally { const prox = fila.shift(); if (prox) prox(); else ativos--; }
}

/* Devolve null quando o bloco não existe (404); lança erro em falha de rede. */
const baixar = url => naFila(async () => {
  let erro;
  for (let i = 0; i < 3; i++) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 30000);
    try {
      const r = await fetch(url, { signal: c.signal });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await createImageBitmap(await r.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch (e) { erro = e; await new Promise(r => setTimeout(r, 500 * (i + 1))); }
    finally { clearTimeout(t); }
  }
  throw new Error(`Falha ao baixar (${new URL(url).host}): ${erro.message}`);
});

class Cache {
  constructor(max) { this.max = max; this.m = new Map(); }
  obter(k, criar) {
    let v = this.m.get(k);
    if (v) { this.m.delete(k); this.m.set(k, v); return v; }
    v = criar(); this.m.set(k, v);
    v.catch(() => this.m.delete(k));
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value);
    return v;
  }
}
const preencher = (url, z, x, y) => url.replace('{z}', z).replace('{x}', x).replace('{y}', y);

const relevos = new Cache(220);
function blocoRelevo(z, x, y) {
  return relevos.obter(`${z}/${x}/${y}`, async () => {
    const img = await baixar(preencher(RELEVO, z, x, y));
    if (!img) throw new Error('Sem dados de relevo para esta região.');
    const c = new OffscreenCanvas(256, 256), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const p = g.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
    for (let i = 0; i < 65536; i++) h[i] = p[i * 4] * 256 + p[i * 4 + 1] + p[i * 4 + 2] / 256 - 32768;
    return h;
  });
}

/* Prepara uma função altura(x,z) válida dentro do retângulo, com ~"espaco" metros de detalhe.
   Zoom 15 é o máximo desta fonte. */
export async function relevo(proj, x0, z0, x1, z1, espaco) {
  const cantos = [[x0, z0], [x1, z0], [x0, z1], [x1, z1], [(x0 + x1) / 2, z0], [(x0 + x1) / 2, z1]].map(p => proj.paraGeo(...p));
  const lat = cantos[0][0];
  const z = Math.max(0, Math.min(15, Math.ceil(Math.log2(156543 * Math.cos(lat * Math.PI / 180) / Math.max(espaco, 1)))));
  const N = 2 ** z;
  const px = cantos.map(c => mercX(c[1]) * N * 256), py = cantos.map(c => mercY(c[0]) * N * 256);
  const tx0 = Math.floor((Math.min(...px) - 2) / 256), tx1 = Math.floor((Math.max(...px) + 2) / 256);
  const ty0 = Math.floor((Math.min(...py) - 2) / 256), ty1 = Math.floor((Math.max(...py) + 2) / 256);
  const blocos = new Map(), tarefas = [];
  for (let x = tx0; x <= tx1; x++)
    for (let y = ty0; y <= ty1; y++) {
      const yy = Math.max(0, Math.min(N - 1, y));
      tarefas.push(blocoRelevo(z, ((x % N) + N) % N, yy).then(h => blocos.set(x + ',' + y, h)));
    }
  await Promise.all(tarefas);
  const amostra = (i, j) => {
    const tx = Math.floor(i / 256), ty = Math.floor(j / 256);
    return blocos.get(tx + ',' + ty)[(j - ty * 256) * 256 + (i - tx * 256)];
  };
  return (x, zz) => {
    const [la, lo] = proj.paraGeo(x, zz);
    const u = mercX(lo) * N * 256 - .5, v = mercY(la) * N * 256 - .5;
    const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
    return (amostra(i, j) * (1 - a) + amostra(i + 1, j) * a) * (1 - b) +
      (amostra(i, j + 1) * (1 - a) + amostra(i + 1, j + 1) * a) * b;
  };
}

export class Imagens {
  constructor(fonte) { this.f = fonte; this.cache = new Cache(300); }
  bloco(z, x, y) {
    return this.cache.obter(`${z}/${x}/${y}`, () => baixar(preencher(this.f.url, z, x, y)));
  }
  /* Bloco inexistente em zoom alto: sobe um nível e recorta o pedaço correspondente. */
  async comReserva(z, x, y) {
    let ultimo = null;
    for (let d = 0; d <= Math.min(z, 8); d++) {
      let img = null;
      try { img = await this.bloco(z - d, x >> d, y >> d); }
      /* a Esri responde "sem imagem" sem cabeçalho CORS, e o navegador vê isso como falha de rede:
         tenta o nível de zoom abaixo, como já faz com o 404 */
      catch (e) { ultimo = e; }
      if (img) {
        const s = img.width / 2 ** d;
        return { img, sx: (x % 2 ** d) * s, sy: (y % 2 ** d) * s, s };
      }
    }
    if (ultimo) throw ultimo;
    return null;
  }

  /* Imagem final de um quadrado do terreno: reprojetada e, se pedido, sem sombras.
     A correção usa uma margem em volta para os blocos vizinhos combinarem. */
  async textura(proj, x0, z0, tam, px, ajuste) {
    if (!this.sombras) return this.reprojetar(proj, x0, z0, tam, px, ajuste);
    const margem = 8, m = margem * tam / px, L = px + 2 * margem;
    const maior = await this.reprojetar(proj, x0 - m, z0 - m, tam + 2 * m, L, ajuste);
    this.sombras.corrigir(maior, x0 - m, z0 - m, tam + 2 * m);
    const saida = document.createElement('canvas'); saida.width = saida.height = px;
    saida.getContext('2d').drawImage(maior, margem, margem, px, px, 0, 0, px, px);
    return saida;
  }

  /* Textura quadrada de "px" pixels, alinhada à grade local: cada ponto da imagem
     é reposicionado conforme a projeção (correção geométrica). */
  async reprojetar(proj, x0, z0, tam, px, ajuste) {
    const D = 8, grade = [];
    for (let j = 0; j <= D; j++)
      for (let i = 0; i <= D; i++) {
        const [la, lo] = proj.paraGeo(x0 + tam * i / D - ajuste.dx, z0 + tam * j / D + ajuste.dz);
        grade.push([mercX(lo), mercY(la)]);
      }
    const lat = proj.paraGeo(x0 + tam / 2, z0 + tam / 2)[0];
    const z = Math.max(0, Math.min(this.f.zoom,
      Math.round(Math.log2(156543 * Math.cos(lat * Math.PI / 180) / (tam / px)))));
    const E = 2 ** z * 256, us = grade.map(g => g[0] * E), vs = grade.map(g => g[1] * E);
    const tx0 = Math.floor(Math.min(...us) / 256), tx1 = Math.floor(Math.max(...us) / 256);
    const ty0 = Math.floor(Math.min(...vs) / 256), ty1 = Math.floor(Math.max(...vs) / 256);
    const mosaico = new OffscreenCanvas((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256), gm = mosaico.getContext('2d');
    let faltas = 0;
    const tarefas = [];
    for (let x = tx0; x <= tx1; x++)
      for (let y = ty0; y <= ty1; y++)
        tarefas.push(this.comReserva(z, x, y).then(r => {
          if (!r) { faltas++; return; }
          gm.drawImage(r.img, r.sx, r.sy, r.s, r.s, (x - tx0) * 256, (y - ty0) * 256, 256, 256);
        }));
    await Promise.all(tarefas);
    if (faltas === tarefas.length) throw new Error('A fonte de satélite não tem imagem para esta área (verifique a URL).');
    const saida = document.createElement('canvas'); saida.width = saida.height = px;
    const g = saida.getContext('2d');
    g.filter = `brightness(${ajuste.brilho}%) contrast(${ajuste.contraste}%) saturate(${ajuste.saturacao}%)`;
    const origem = k => [us[k] - tx0 * 256, vs[k] - ty0 * 256];
    const destino = (i, j) => [i * px / D, j * px / D];
    for (let j = 0; j < D; j++)
      for (let i = 0; i < D; i++) {
        const k = j * (D + 1) + i;
        for (const t of [[[i, j, k], [i + 1, j, k + 1], [i, j + 1, k + D + 1]],
          [[i + 1, j + 1, k + D + 2], [i, j + 1, k + D + 1], [i + 1, j, k + 1]]]) {
          const s = t.map(v => origem(v[2])), d = t.map(v => destino(v[0], v[1]));
          /* matriz afim que leva o triângulo de origem ao de destino */
          const [ax, ay] = [s[1][0] - s[0][0], s[1][1] - s[0][1]], [bx, by] = [s[2][0] - s[0][0], s[2][1] - s[0][1]];
          const [cx, cy] = [d[1][0] - d[0][0], d[1][1] - d[0][1]], [ex, ey] = [d[2][0] - d[0][0], d[2][1] - d[0][1]];
          const det = ax * by - bx * ay;
          const m11 = (cx * by - ex * ay) / det, m21 = (ex * ax - cx * bx) / det;
          const m12 = (cy * by - ey * ay) / det, m22 = (ey * ax - cy * bx) / det;
          const mx = (d[0][0] + d[1][0] + d[2][0]) / 3, my = (d[0][1] + d[1][1] + d[2][1]) / 3;
          g.save(); g.beginPath();
          d.forEach((p, n) => {
            const l = Math.hypot(p[0] - mx, p[1] - my);
            g[n ? 'lineTo' : 'moveTo'](p[0] + (p[0] - mx) / l * 1.2, p[1] + (p[1] - my) / l * 1.2);
          });
          g.clip();
          g.setTransform(m11, m12, m21, m22, d[0][0] - m11 * s[0][0] - m21 * s[0][1], d[0][1] - m12 * s[0][0] - m22 * s[0][1]);
          g.drawImage(mosaico, 0, 0); g.restore();
        }
      }
    return saida;
  }

  /* Mesma textura, passada pela IA. A entrada respeita a resolução real da fonte e leva
     uma margem em volta, para não surgirem emendas entre blocos vizinhos. */
  async texturaIA(proj, x0, z0, tam, px, ajuste, forca) {
    const lat = proj.paraGeo(x0 + tam / 2, z0 + tam / 2)[0];
    const nativa = 156543 * Math.cos(lat * Math.PI / 180) / 2 ** this.f.zoom;
    const entrada = Math.round(Math.min(px / 2, Math.max(32, tam / nativa)));
    const passadas = Math.min(2, Math.max(1, Math.ceil(Math.log2(px / entrada) - .01)));
    const margem = 8, metros = margem * tam / entrada;
    let tela = await this.textura(proj, x0 - metros, z0 - metros, tam + 2 * metros, entrada + 2 * margem, ajuste);
    for (let i = 0; i < passadas; i++) tela = await ampliar(tela, forca);
    const fator = 2 ** passadas;
    const saida = document.createElement('canvas'); saida.width = saida.height = px;
    const g = saida.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.drawImage(tela, margem * fator, margem * fator, entrada * fator, entrada * fator, 0, 0, px, px);
    return saida;
  }
}
