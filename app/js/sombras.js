/* Remoção de sombras.
   1) Estima de onde vinha o sol comparando o brilho da imagem com a inclinação do relevo.
   2) Compensa as encostas pouco iluminadas (correção topográfica "C", por canal de cor)
      e as sombras que um morro projeta sobre o terreno.
   3) Clareia as manchas escuras que sobrarem (árvores, paredões que o relevo não registra).
   4) Nas sombras pretas e nas partes muito clareadas (que ficariam borradas), copia a
      textura de recortes reais ao sol, na cor da vizinhança. Esse conteúdo é inventado. */
import { relevo } from './fontes.js';
import { Sintese, analisarRecorte, LADO_RECORTE } from './textura.js';

const RAD = Math.PI / 180;
const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255;
  return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
const SRGB = Uint8ClampedArray.from({ length: 4097 }, (_, i) => {
  const v = i / 4096;
  return Math.round(255 * (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055));
});
const limitar = (v, a, b) => Math.max(a, Math.min(b, v));
const suave = (a, b, v) => { const t = limitar((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const luz = (r, g, b) => .2126 * r + .7152 * g + .0722 * b;

/* x = leste, y = cima, z = sul; azimute em graus a partir do norte, sentido horário */
export const vetorSol = (azimute, elevacao) => [
  Math.sin(azimute * RAD) * Math.cos(elevacao * RAD), Math.sin(elevacao * RAD),
  -Math.cos(azimute * RAD) * Math.cos(elevacao * RAD)];

function normal(alt, x, z, d) {
  const nx = (alt(x - d, z) - alt(x + d, z)) / (2 * d), nz = (alt(x, z - d) - alt(x, z + d)) / (2 * d);
  const l = Math.hypot(nx, 1, nz);
  return [nx / l, 1 / l, nz / l];
}

export class Sombras {
  /* opcoes: { relevo: 0..1.5, restantes: 0..1, preencher: 0..1, copiar: 0..1, mostrar: bool,
                sol: null | {azimute, elevacao} } */
  static async calibrar(area, imagens, ajuste, opcoes) {
    const s = new Sombras();
    const [x0, z0, x1, z1] = area.caixa, ext = Math.max(x1 - x0, z1 - z0);
    const folga = Math.min(2500, Math.max(300, ext * .5));
    const passo = Math.max(25, (ext + 2 * folga) / 2500);
    const alt = await relevo(area.proj, x0 - folga, z0 - folga, x1 + folga, z1 + folga, passo);
    const d = Math.max(30, passo);
    /* fora do retângulo carregado, repete a altura da borda */
    s.alt = (x, z) => alt(limitar(x, x0 - folga + 1, x1 + folga - 1), limitar(z, z0 - folga + 1, z1 + folga - 1));
    s.d = d; s.alcance = folga; s.opcoes = opcoes;
    s.maximo = -Infinity;
    for (let j = 0; j <= 120; j++)
      for (let i = 0; i <= 120; i++)
        s.maximo = Math.max(s.maximo, s.alt(x0 - folga + (ext + 2 * folga) * i / 120, z0 - folga + (ext + 2 * folga) * j / 120));

    /* amostras da imagem dentro da área */
    const T = 384, cx = (x0 + x1 - ext) / 2, cz = (z0 + z1 - ext) / 2;
    const tela = await imagens.reprojetar(area.proj, cx, cz, ext, T, ajuste);
    const px = tela.getContext('2d').getImageData(0, 0, T, T).data;
    const amostras = [];
    for (let j = 1; j < T; j += 2)
      for (let i = 1; i < T; i += 2) {
        const x = cx + (i + .5) * ext / T, z = cz + (j + .5) * ext / T, k = (j * T + i) * 4;
        if (!area.contem(x, z) || px[k + 3] < 255) continue;
        const c = [LINEAR[px[k]], LINEAR[px[k + 1]], LINEAR[px[k + 2]]];
        amostras.push({ n: normal(s.alt, x, z, d), c, y: luz(...c) });
      }
    if (amostras.length < 50) throw new Error('Área pequena demais para analisar as sombras.');

    const correlacao = sol => {
      let a = 0, b = 0, aa = 0, bb = 0, ab = 0;
      for (const m of amostras) {
        const u = Math.max(0, m.n[0] * sol[0] + m.n[1] * sol[1] + m.n[2] * sol[2]);
        a += u; b += m.y; aa += u * u; bb += m.y * m.y; ab += u * m.y;
      }
      const N = amostras.length, den = Math.sqrt((aa - a * a / N) * (bb - b * b / N));
      return den > 1e-9 ? (ab - a * b / N) / den : 0;
    };
    let melhor = { r: -2, azimute: 0, elevacao: 45 };
    if (opcoes.sol) melhor = { ...opcoes.sol, r: correlacao(vetorSol(opcoes.sol.azimute, opcoes.sol.elevacao)) };
    else
      for (let elevacao = 20; elevacao <= 70; elevacao += 5)
        for (let azimute = 0; azimute < 360; azimute += 5) {
          const r = correlacao(vetorSol(azimute, elevacao));
          if (r > melhor.r) melhor = { r, azimute, elevacao };
        }
    Object.assign(s, { azimute: melhor.azimute, elevacao: melhor.elevacao, confianca: melhor.r });
    s.sol = vetorSol(melhor.azimute, melhor.elevacao);

    /* por canal: brilho = m * incidência + q, então c = q / m */
    s.c = [0, 1, 2].map(canal => {
      let a = 0, b = 0, aa = 0, ab = 0;
      for (const m of amostras) {
        const u = Math.max(0, m.n[0] * s.sol[0] + m.n[1] * s.sol[1] + m.n[2] * s.sol[2]);
        a += u; b += m.c[canal]; aa += u * u; ab += u * m.c[canal];
      }
      const N = amostras.length, m = (ab - a * b / N) / (aa - a * a / N || 1), q = (b - m * a) / N;
      return m > 1e-4 ? limitar(q / m, .08, 4) : 4;
    });

    /* referência de brilho e cor das partes bem iluminadas, para as sombras restantes */
    const ordenadas = amostras.map(m => m.y).sort((a, b) => a - b);
    s.referencia = Math.max(.01, ordenadas[Math.floor(ordenadas.length * .55)]);
    const cor = filtro => {
      const t = [0, 0, 0];
      for (const m of amostras) if (filtro(m.y)) for (let k = 0; k < 3; k++) t[k] += m.c[k];
      const y = luz(...t) || 1;
      return t.map(v => v / y);
    };
    const claras = cor(y => y > s.referencia * .8), escuras = cor(y => y < s.referencia * .45);
    s.matiz = claras.map((v, k) => escuras[k] > .01 ? limitar(v / escuras[k], .7, 1.4) : 1);
    if (opcoes.preencher > 0 || opcoes.copiar > 0) await s.prepararPreenchimento(area, imagens, ajuste, tela, cx, cz, ext);
    return s;
  }

  /* Brilho (relativo à referência) abaixo do qual um ponto é tratado como sombra preta. */
  get limite() { return .2 + .55 * this.opcoes.preencher; }

  /* Prepara, uma única vez para a área toda (assim não há emendas):
     um mapa de cores só com pontos iluminados e vários recortes de textura ao sol. */
  async prepararPreenchimento(area, imagens, ajuste, tela, cx, cz, ext) {
    const T = tela.width, N = 96;
    /* aplica antes a correção do relevo, para as cores combinarem com o resultado */
    const copia = document.createElement('canvas'); copia.width = copia.height = T;
    copia.getContext('2d', { willReadFrequently: true }).drawImage(tela, 0, 0);
    const opcoes = this.opcoes;
    this.opcoes = { ...opcoes, restantes: 0, preencher: 0, copiar: 0, mostrar: false };
    this.corrigir(copia, cx, cz, ext);
    this.opcoes = opcoes;
    const px = copia.getContext('2d').getImageData(0, 0, T, T).data;
    const nivel = new Float32Array(N * N * 4), pontos = new Float32Array(N * N);
    const corte = this.referencia * this.limite * 1.15;
    for (let j = 0; j < T; j++)
      for (let i = 0; i < T; i++) {
        const k = (j * T + i) * 4, c = [LINEAR[px[k]], LINEAR[px[k + 1]], LINEAR[px[k + 2]]], y = luz(...c);
        if (y < corte || y > this.referencia * 2.2 || !area.contem(cx + (i + .5) * ext / T, cz + (j + .5) * ext / T)) continue;
        const celula = (j * N / T | 0) * N + (i * N / T | 0);
        for (let n = 0; n < 3; n++) nivel[celula * 4 + n] += c[n];
        nivel[celula * 4 + 3]++; pontos[celula]++;
      }
    if (!pontos.some(v => v > 0)) return;
    /* pirâmide: onde não há ponto iluminado, usa a média de uma vizinhança maior */
    const niveis = [{ n: N, v: nivel }];
    while (niveis[niveis.length - 1].n > 1) {
      const a = niveis[niveis.length - 1], n = Math.ceil(a.n / 2), v = new Float32Array(n * n * 4);
      for (let j = 0; j < a.n; j++)
        for (let i = 0; i < a.n; i++)
          for (let c = 0; c < 4; c++) v[((j >> 1) * n + (i >> 1)) * 4 + c] += a.v[(j * a.n + i) * 4 + c];
      niveis.push({ n, v });
    }
    let acima = null;
    for (let l = niveis.length - 1; l >= 0; l--) {
      const { n, v } = niveis[l], cor = new Float32Array(n * n * 3);
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          const k = j * n + i, peso = v[k * 4 + 3], confianca = limitar(peso / 6, 0, 1);
          for (let c = 0; c < 3; c++) {
            const propria = peso ? v[k * 4 + c] / peso : 0;
            let maior = propria;
            if (acima) {
              const u = limitar(i / 2 - .25, 0, acima.n - 1), w = limitar(j / 2 - .25, 0, acima.n - 1);
              const a = u | 0, b = w | 0, a1 = Math.min(acima.n - 1, a + 1), b1 = Math.min(acima.n - 1, b + 1), fa = u - a, fb = w - b;
              const q = (x, y) => acima.cor[(y * acima.n + x) * 3 + c];
              maior = (q(a, b) * (1 - fa) + q(a1, b) * fa) * (1 - fb) + (q(a, b1) * (1 - fa) + q(a1, b1) * fa) * fb;
            }
            cor[k * 3 + c] = propria * confianca + maior * (1 - confianca);
          }
        }
      acima = { n, cor };
    }
    this.campo = { x: cx, z: cz, lado: ext, n: N, cor: acima.cor };

    await this.escolherRecortes(area, imagens, ajuste, pontos, N, cx, cz, ext);
  }

  /* Procura, entre os trechos mais iluminados, recortes parecidos com a cobertura
     predominante e sem sombra, na maior resolução que a fonte oferece. */
  async escolherRecortes(area, imagens, ajuste, pontos, N, cx, cz, ext) {
    const lat = area.proj.lat0;
    const nativa = 156543 * Math.cos(lat * Math.PI / 180) / 2 ** imagens.f.zoom;
    const mpp = Math.max(.5, nativa), lado = LADO_RECORTE * mpp;
    const candidatos = [];
    for (let j = 2; j < N - 2; j += 3)
      for (let i = 2; i < N - 2; i += 3) {
        let soma = 0;
        for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) soma += Math.min(4, pontos[(j + b) * N + i + a]);
        if (soma > 0) candidatos.push({ x: cx + (i + .5) * ext / N, z: cz + (j + .5) * ext / N, nota: soma + Math.random() });
      }
    candidatos.sort((a, b) => b.nota - a.nota);
    /* espalha os candidatos para ter variedade */
    const escolhidos = [];
    for (const folga of [lado, lado / 3, 0])
      for (const c of candidatos) {
        if (escolhidos.length >= 16) break;
        if (!escolhidos.includes(c) && escolhidos.every(e => Math.hypot(e.x - c.x, e.z - c.z) >= folga)) escolhidos.push(c);
      }
    const recortes = await Promise.all(escolhidos.map(async c => {
      const t = await imagens.reprojetar(area.proj, c.x - lado / 2, c.z - lado / 2, lado, LADO_RECORTE, ajuste);
      return analisarRecorte(t.getContext('2d').getImageData(0, 0, LADO_RECORTE, LADO_RECORTE).data, this.referencia * .45);
    }));
    if (!recortes.length) return;
    /* a cor mediana representa a cobertura predominante (descarta telhados, estradas, água) */
    const mediana = [0, 1, 2].map(k => recortes.map(r => r.media[k]).sort((a, b) => a - b)[recortes.length >> 1]);
    for (const r of recortes)
      r.nota = r.escuros * 3 + Math.hypot(...r.media.map((v, k) => v - mediana[k])) / (luz(...mediana) || 1);
    this.recortes = recortes.sort((a, b) => a.nota - b.nota).slice(0, 8);
    this.sintese = new Sintese(this.recortes, mpp);
  }

  corPreenchimento(x, z, saida) {
    const { x: x0, z: z0, lado, n, cor } = this.campo;
    const u = limitar((x - x0) / lado * n - .5, 0, n - 1.001), v = limitar((z - z0) / lado * n - .5, 0, n - 1.001);
    const i = u | 0, j = v | 0, a = u - i, b = v - j, k = (j * n + i) * 3, l = k + n * 3;
    for (let c = 0; c < 3; c++)
      saida[c] = (cor[k + c] * (1 - a) + cor[k + 3 + c] * a) * (1 - b) + (cor[l + c] * (1 - a) + cor[l + 3 + c] * a) * b;
  }

  /* 0 = ao sol, 1 = escondido do sol por um morro */
  projetada(x, z) {
    const [sx, sy, sz] = this.sol, h = Math.hypot(sx, sz), inclinacao = sy / h;
    const y = this.alt(x, z) + 3;
    let sombra = 0;
    for (let t = this.d; t < this.alcance; t += Math.max(this.d, t * .12)) {
      const raio = y + t * inclinacao;
      if (raio > this.maximo) break;
      sombra = Math.max(sombra, suave(0, 4 + t * .02, this.alt(x + sx / h * t, z + sz / h * t) - raio));
      if (sombra >= 1) break;
    }
    return sombra;
  }

  /* Corrige uma imagem que cobre o quadrado (x0, z0, tam) do terreno. */
  corrigir(tela, x0, z0, tam) {
    const L = tela.width, g = tela.getContext('2d'), img = g.getImageData(0, 0, L, L), p = img.data;
    const { relevo: fRelevo, restantes, preencher = 0, copiar = 0, mostrar } = this.opcoes;
    const preenche = (preencher > 0 || copiar > 0) && this.campo && this.sintese;
    const metrosPorPixel = tam / L, fundo = [0, 0, 0], grao = [1, 1, 1];
    /* a iluminação do relevo varia devagar: calculada numa grade e interpolada */
    const G = Math.round(limitar(tam / this.d * 2, 16, 128)), W = G + 1;
    const ganho = new Float32Array(W * W * 3), cz = this.sol[1];
    if (fRelevo > 0)
      for (let j = 0; j < W; j++)
        for (let i = 0; i < W; i++) {
          const x = x0 + tam * i / G, z = z0 + tam * j / G, n = normal(this.alt, x, z, this.d);
          const direta = Math.max(0, n[0] * this.sol[0] + n[1] * this.sol[1] + n[2] * this.sol[2]);
          const u = direta * (1 - this.projetada(x, z));
          for (let k = 0; k < 3; k++)
            ganho[(j * W + i) * 3 + k] = limitar(((cz + this.c[k]) / (u + this.c[k])) ** fRelevo, .6, 4);
        }
    else ganho.fill(1);

    /* brilho médio da vizinhança (imagem reduzida e ampliada = desfoque barato) */
    let media = null;
    if (restantes > 0 || preenche) {
      const B = Math.round(limitar(tam / 2, 8, L / 2));
      const m = new OffscreenCanvas(B, B), gm = m.getContext('2d', { willReadFrequently: true });
      gm.imageSmoothingQuality = 'high'; gm.drawImage(tela, 0, 0, B, B);
      const q = gm.getImageData(0, 0, B, B).data;
      media = { B, y: Float32Array.from({ length: B * B }, (_, i) => luz(LINEAR[q[i * 4]], LINEAR[q[i * 4 + 1]], LINEAR[q[i * 4 + 2]])) };
    }
    const bilinear = (v, larg, passo, canal, x, y) => {
      const i = Math.min(larg - 2, x | 0), j = Math.min(larg - 2, y | 0), a = x - i, b = y - j;
      const k = (j * larg + i) * passo + canal, l = k + larg * passo;
      return (v[k] * (1 - a) + v[k + passo] * a) * (1 - b) + (v[l] * (1 - a) + v[l + passo] * a) * b;
    };
    const cor = [0, 0, 0];
    for (let j = 0; j < L; j++) {
      const gy = (j + .5) / L * G;
      for (let i = 0; i < L; i++) {
        const k = (j * L + i) * 4, gx = (i + .5) / L * G;
        for (let c = 0; c < 3; c++) cor[c] = LINEAR[p[k + c]] * bilinear(ganho, W, 3, c, gx, gy);
        if (media) {
          const B = media.B;
          const vizinhanca = bilinear(media.y, B, 1, 0, limitar((i + .5) / L * B - .5, 0, B - 1), limitar((j + .5) / L * B - .5, 0, B - 1));
          /* usa o brilho já corrigido pelo relevo, para não clarear duas vezes */
          const doRelevo = bilinear(ganho, W, 3, 1, gx, gy), y = Math.max(.002, vizinhanca * doRelevo);
          const escuro = restantes > 0 ? (1 - suave(.25, .8, y / this.referencia)) * restantes : 0;
          let clareou = doRelevo;
          if (escuro > 0) {
            const f = 1 + (limitar(this.referencia * .75 / y, 1, 3.5) - 1) * escuro;
            clareou *= f;
            for (let c = 0; c < 3; c++) cor[c] *= f * (1 + (this.matiz[c] - 1) * escuro);
          }
          if (preenche) {
            /* ganho do relevo limitado aqui: clarear muito um ponto preto não recupera informação */
            const medido = Math.max(.002, vizinhanca * Math.min(1.5, doRelevo)) / this.referencia;
            const preto = preencher > 0 ? 1 - suave(this.limite * .8, this.limite * 1.2, medido) : 0;
            /* o que precisou ser muito clareado fica borrado: recebe textura copiada */
            const borrado = copiar > 0 ? suave(2.4 - 1.2 * copiar, 3.4 - 1.5 * copiar, clareou) *
              (1 - suave(.55, .95, medido)) : 0;
            const peso = Math.max(preto, borrado);
            if (peso > 0) {
              const x = x0 + (i + .5) * metrosPorPixel, z = z0 + (j + .5) * metrosPorPixel;
              this.corPreenchimento(x, z, fundo);
              this.sintese.amostrar(x, z, metrosPorPixel, grao);
              for (let c = 0; c < 3; c++) cor[c] += ((mostrar ? (c === 1 ? 0 : .8) : fundo[c] * grao[c]) - cor[c]) * peso;
            }
          }
        }
        /* compressão suave das altas luzes: evita áreas estouradas */
        for (let c = 0; c < 3; c++) {
          let v = cor[c];
          if (v > .8) v = .8 + .2 * (1 - Math.exp(-(v - .8) / .2));
          p[k + c] = SRGB[Math.min(4096, v * 4096 + .5 | 0)];
        }
      }
    }
    g.putImageData(img, 0, 0);
  }
}
