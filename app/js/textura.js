/* Síntese de textura a partir de exemplos: recortes REAIS de áreas iluminadas são
   combinados numa grade triangular irregular, preservando o contraste (a técnica de
   "ladrilhamento estocástico" usada em jogos). Não borra, não deixa emendas e não repete
   de forma óbvia. Depende só da posição no terreno, então blocos vizinhos combinam. */

const L = 256; /* lado de cada recorte em pixels */
const limitar = (v, a, b) => Math.max(a, Math.min(b, v));
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
const luz = (r, g, b) => .2126 * r + .7152 * g + .0722 * b;

/* Média numa janela quadrada (somas acumuladas): estima a iluminação em larga escala. */
function mediaLocal(v, raio) {
  const S = L + 1, soma = new Float64Array(S * S), saida = new Float32Array(L * L);
  for (let y = 0; y < L; y++) {
    let linha = 0;
    for (let x = 0; x < L; x++) { linha += v[y * L + x]; soma[(y + 1) * S + x + 1] = soma[y * S + x + 1] + linha; }
  }
  for (let y = 0; y < L; y++)
    for (let x = 0; x < L; x++) {
      const a = Math.max(0, x - raio), b = Math.min(L, x + raio + 1), c = Math.max(0, y - raio), d = Math.min(L, y + raio + 1);
      saida[y * L + x] = (soma[d * S + b] - soma[c * S + b] - soma[d * S + a] + soma[c * S + a]) / ((b - a) * (d - c));
    }
  return saida;
}

/* Converte um recorte em "quanto cada ponto difere da média ao redor", por cor. */
export function analisarRecorte(rgba, limiteEscuro) {
  const canais = [0, 1, 2].map(c => Float32Array.from({ length: L * L }, (_, i) => LINEAR[rgba[i * 4 + c]]));
  const y = Float32Array.from({ length: L * L }, (_, i) => luz(canais[0][i], canais[1][i], canais[2][i]));
  let escuros = 0, total = 0;
  const media = [0, 0, 0];
  for (let i = 0; i < L * L; i++) {
    if (y[i] < limiteEscuro) { escuros++; continue; }
    total++;
    for (let c = 0; c < 3; c++) media[c] += canais[c][i];
  }
  for (let c = 0; c < 3; c++) media[c] /= total || 1;
  const base = mediaLocal(y, 40), geral = luz(...media) || 1;
  const razao = new Float32Array(L * L * 3);
  for (let i = 0; i < L * L; i++) {
    const claro = y[i] >= limiteEscuro;
    for (let c = 0; c < 3; c++) {
      /* divide pela iluminação local, mantendo o grão e as variações de cor */
      const r = claro ? canais[c][i] / (media[c] || 1) * geral / Math.max(base[i], geral * .5) : 1;
      razao[i * 3 + c] = limitar(r, .25, 2.5);
    }
  }
  return { razao, escuros: escuros / (L * L), media };
}

export class Sintese {
  constructor(recortes, metrosPorPixel) {
    this.mpp = metrosPorPixel;
    this.celula = L * metrosPorPixel * .4;
    /* pirâmide de resoluções: visto de longe usa a versão reduzida, sem cintilar */
    this.recortes = recortes.map(r => {
      const niveis = [{ n: L, v: r.razao }];
      while (niveis[niveis.length - 1].n > 4) {
        const a = niveis[niveis.length - 1], n = a.n / 2, v = new Float32Array(n * n * 3);
        for (let y = 0; y < a.n; y++)
          for (let x = 0; x < a.n; x++)
            for (let c = 0; c < 3; c++) v[((y >> 1) * n + (x >> 1)) * 3 + c] += a.v[(y * a.n + x) * 3 + c] / 4;
        niveis.push({ n, v });
      }
      return niveis;
    });
  }

  /* Escreve em "saida" a variação (razão em torno de 1) na posição x, z em metros.
     pixel = tamanho, em metros, do pixel que está sendo pintado. */
  amostrar(x, z, pixel, saida) {
    const nivel = limitar(Math.round(Math.log2(Math.max(1, pixel / this.mpp))), 0, this.recortes[0].length - 1);
    /* grade triangular inclinada: cada ponto mistura os recortes dos três vértices */
    const gx = x / this.celula, gz = z / this.celula;
    const u = gx - .57735027 * gz, v = 1.15470054 * gz, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
    const cima = a + b > 1;
    const vertices = cima ? [[i + 1, j + 1], [i, j + 1], [i + 1, j]] : [[i, j], [i + 1, j], [i, j + 1]];
    const pesos = cima ? [a + b - 1, 1 - a, 1 - b] : [1 - a - b, a, b];
    /* potência alta: quase sempre um recorte domina, o que mantém a imagem nítida */
    let soma = 0, quadrados = 0;
    for (let k = 0; k < 3; k++) { pesos[k] = pesos[k] ** 6; soma += pesos[k]; }
    saida[0] = saida[1] = saida[2] = 0;
    for (let k = 0; k < 3; k++) {
      const peso = pesos[k] / soma;
      quadrados += peso * peso;
      if (peso < .002) continue;
      const [vi, vj] = vertices[k];
      let h = (Math.imul(vi, 374761393) + Math.imul(vj, 668265263)) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
      const { n, v: dados } = this.recortes[(h >>> 3) % this.recortes.length][nivel];
      const escala = this.mpp * L / n;
      let px = x / escala + ((h >>> 8) & 255) / 256 * n, pz = z / escala + ((h >>> 16) & 255) / 256 * n;
      if (h & 1) px = -px;
      if (h & 2) pz = -pz;
      /* repetição em espelho dentro do recorte */
      const espelho = t => { const m = ((t % (2 * n)) + 2 * n) % (2 * n); return Math.min(n - 1.001, m < n ? m : 2 * n - m); };
      const sx = espelho(px), sz = espelho(pz), x0 = sx | 0, z0 = sz | 0, fx = sx - x0, fz = sz - z0;
      const p = (z0 * n + x0) * 3, q = p + n * 3;
      for (let c = 0; c < 3; c++) {
        const val = (dados[p + c] * (1 - fx) + dados[p + 3 + c] * fx) * (1 - fz) +
          (dados[q + c] * (1 - fx) + dados[q + 3 + c] * fx) * fz;
        saida[c] += peso * (val - 1);
      }
    }
    /* compensa a perda de contraste que uma mistura simples causaria */
    const ajuste = 1 / Math.sqrt(quadrados);
    for (let c = 0; c < 3; c++) saida[c] = Math.max(.15, 1 + saida[c] * ajuste);
  }
}

export const LADO_RECORTE = L;
