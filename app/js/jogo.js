/* Exportação "estilo jogo": em vez de gravar cada pixel da área, recria a aparência dela
   como os jogos fazem. O pacote leva
     - relevo em malha leve (a forma real da área, em grade larga);
     - uma imagem-base de baixa resolução, com as cores reais já sem sombras;
     - poucos materiais de detalhe que se repetem (grama, terra, pedra...), tirados de
       trechos reais iluminados da própria área;
     - uma máscara por bloco dizendo qual material vai em cada lugar.
   O resultado parece a área, mas o detalhe fino é recriado, não é o terreno real.
   Na tela, o programa continua mostrando a área real. */
import { repararBuracosGeo } from './buracos.js';
import { relevo, CREDITO_RELEVO } from './fontes.js';
import { criarGLB } from './arquivos.js';
import { carregarAguaOSM, rasterizarOSM, rasterizarRuas, rasterizarMar, reconhecerPelaImagem, corMediana, declives, processarAgua, criarNormalAgua } from './agua.js';
import { parametrosIlha, gradeDistancia, lerGrade, alturaIlha, marDaIlha, nivelDaIlha, estenderRios, consertarVias } from './ilha.js';
import { detectarPredios, juntarPegadas, carregarCenaOSM, cenaDoBloco, usoDoSolo, moldarEstradas, gradeEstradas } from './cena.js';
import { analisarRecorte, LADO_RECORTE } from './textura.js';
import { grade, estimarPlano, listarBlocos, geojson, resolucaoDaFonte } from './exportar.js';

export const NIVEIS = {
  leve: { nome: 'Leve', res: 8, espaco: 40 },
  medio: { nome: 'Médio', res: 4, espaco: 20 },
  alto: { nome: 'Alto', res: 2, espaco: 10 }
};
const LADO_TILE = 2 * (LADO_RECORTE - 8), MAX_MATERIAIS = 4, AMOSTRAS = 16;
const POR_CELULA = 34, POR_PIXEL_BASE = .1, POR_PIXEL_MASCARA = 1.3, POR_MATERIAL = 95000;

const lado = p => Math.min(768, Math.max(128, Math.round(p.px / 2)));

/* Os níveis acompanham o melhor que a fonte permite (Alto): Médio = 4x mais grosso, Leve = 16x na imagem; relevo a cada 4, 10 e 20 m.
   O Alto usa o menor metro por pixel (até 0,3 m; 2 m em fontes de 10 m). */
export function planoJogo(area, nivel, fonte) {
  const melhor = Math.max(.3, Math.min(2, fonte ? resolucaoDaFonte(area, fonte) : 2));
  const n = { alto: { res: melhor, espaco: 4 }, medio: { res: melhor * 4, espaco: 10 }, leve: { res: melhor * 16, espaco: 20 } }[nivel],
    [x0, z0, x1, z1] = area.caixa, ext = Math.max(x1 - x0, z1 - z0);
  const tam = ext / Math.max(1, Math.ceil(ext / Math.min(2048 * n.res, 256 * n.espaco) - 1e-6));
  const p = estimarPlano(area, grade(area, tam, Math.max(1, Math.round(tam / n.espaco)), Math.max(16, Math.round(tam / n.res))), 'glb');
  const malha = area.m2 / (p.tam / p.celulas) ** 2 * POR_CELULA;
  const imagem = p.quantos * (p.px ** 2 * POR_PIXEL_BASE + 900);
  return { ...p, bytes: malha + imagem, bytesImagem: imagem };
}

const gama = v => 255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055);
const cinza = rgb => rgb.map(gama);
function mulberry(s) { return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

/* Agrupa as cores médias dos trechos em até 4 materiais (k-médias, início determinístico). */
function agrupar(amostras, k) {
  const cores = amostras.map(a => cinza(a.media));
  const centros = [cores[0]];
  while (centros.length < k) {
    let melhor = -1, d = -1;
    cores.forEach((c, i) => { const m = Math.min(...centros.map(x => dist2(c, x))); if (m > d) { d = m; melhor = i; } });
    if (d < 100) break; /* cores já muito parecidas: um material só */
    centros.push(cores[melhor]);
  }
  let grupo = new Array(cores.length).fill(0);
  for (let it = 0; it < 12; it++) {
    grupo = cores.map(c => { let b = 0; centros.forEach((x, i) => { if (dist2(c, x) < dist2(c, centros[b])) b = i; }); return b; });
    centros.forEach((_, i) => {
      const m = cores.filter((_, j) => grupo[j] === i);
      if (m.length) centros[i] = [0, 1, 2].map(c => m.reduce((s, v) => s + v[c], 0) / m.length);
    });
  }
  return centros.map((centro, i) => {
    const membros = amostras.map((a, j) => ({ a, j, d: dist2(cores[j], centro) })).filter(m => grupo[m.j] === i).sort((x, y) => x.d - y.d);
    return membros.length ? { centro, amostra: membros[0].a, quantos: membros.length } : null;
  }).filter(Boolean).sort((a, b) => b.quantos - a.quantos);
}

/* Material repetível: o detalhe de um trecho real, espelhado em 2x2 (sem emendas visíveis).
   Cinza médio = neutro, para multiplicar pela cor-base ("detail albedo" ×2). */
/* Tira a variação lenta (manchas de cor, emendas de imagem) e deixa só o grão fino,
   que é o que pode se repetir sem aparecer. Média em janela de (2r+1)², feita em duas passadas. */
function soGrao(razao, r = 6) {
  const L = LADO_RECORTE, saida = new Float32Array(razao.length), tmp = new Float32Array(L * L);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < L; y++) {
      let s = 0, n = 0;
      for (let x = 0; x < Math.min(L, r + 1); x++) { s += razao[(y * L + x) * 3 + c]; n++; }
      for (let x = 0; x < L; x++) {
        tmp[y * L + x] = s / n;
        const sai = x - r, entra = x + r + 1;
        if (sai >= 0) { s -= razao[(y * L + sai) * 3 + c]; n--; }
        if (entra < L) { s += razao[(y * L + entra) * 3 + c]; n++; }
      }
    }
    for (let x = 0; x < L; x++) {
      let s = 0, n = 0;
      for (let y = 0; y < Math.min(L, r + 1); y++) { s += tmp[y * L + x]; n++; }
      for (let y = 0; y < L; y++) {
        const i = (y * L + x) * 3 + c, media = s / n;
        saida[i] = Math.max(.5, Math.min(1.8, razao[i] / media));
        const sai = y - r, entra = y + r + 1;
        if (sai >= 0) { s -= tmp[sai * L + x]; n--; }
        if (entra < L) { s += tmp[entra * L + x]; n++; }
      }
    }
  }
  return saida;
}

/* Mapa de normais do material (relevo fino do chão: pedrinhas, torrões, tufos), repetível sem emendas. */
async function criarNormalMaterial(amostra) {
  const grao = soGrao(amostra.razao), L = LADO_RECORTE, T = LADO_TILE, alt = new Float32Array(T * T);
  for (let y = 0; y < T; y++)
    for (let x = 0; x < T; x++) {
      const S = L - 8, sx = 4 + (x < S ? x : 2 * S - 1 - x), sy = 4 + (y < S ? y : 2 * S - 1 - y), k = (sy * L + sx) * 3;
      alt[y * T + x] = Math.log(Math.max(.05, (grao[k] * .3 + grao[k + 1] * .59 + grao[k + 2] * .11)));
    }
  const tela = document.createElement('canvas'); tela.width = tela.height = T;
  const g = tela.getContext('2d'), img = g.createImageData(T, T), F = 2.2, a = (x, y) => alt[((y + T) % T) * T + ((x + T) % T)];
  for (let y = 0; y < T; y++)
    for (let x = 0; x < T; x++) {
      const dx = (a(x + 1, y - 1) + 2 * a(x + 1, y) + a(x + 1, y + 1)) - (a(x - 1, y - 1) + 2 * a(x - 1, y) + a(x - 1, y + 1));
      const dz = (a(x - 1, y + 1) + 2 * a(x, y + 1) + a(x + 1, y + 1)) - (a(x - 1, y - 1) + 2 * a(x, y - 1) + a(x + 1, y - 1));
      let nx = -dx * F, nz = -dz * F, ny = 1; const m = Math.hypot(nx, ny, nz); nx /= m; ny /= m; nz /= m;
      const o = (y * T + x) * 4;
      img.data[o] = (nx * .5 + .5) * 255; img.data[o + 1] = (nz * .5 + .5) * 255; img.data[o + 2] = (ny * .5 + .5) * 255; img.data[o + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  return new Promise((ok, erro) => tela.toBlob(b => b ? ok(b) : erro(new Error('Falha ao criar mapa de normais.')), 'image/jpeg', .9));
}

async function criarMaterial(amostra) {
  const grao = soGrao(amostra.razao), L = LADO_RECORTE, tela = document.createElement('canvas'); tela.width = tela.height = LADO_TILE;
  const g = tela.getContext('2d'), img = g.createImageData(LADO_TILE, LADO_TILE);
  for (let y = 0; y < LADO_TILE; y++)
    for (let x = 0; x < LADO_TILE; x++) {
      /* usa só o miolo do recorte (4 pixels de cada borda ficam de fora: a reprojeção deixa falhas lá) */
      const S = L - 8, sx = 4 + (x < S ? x : 2 * S - 1 - x), sy = 4 + (y < S ? y : 2 * S - 1 - y);
      for (let c = 0; c < 3; c++) {
        const r = grao[(sy * L + sx) * 3 + c];
        img.data[(y * LADO_TILE + x) * 4 + c] = Math.max(0, Math.min(255, 128 * r ** (1 / 2.2)));
      }
      img.data[(y * LADO_TILE + x) * 4 + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  return new Promise((ok, erro) => tela.toBlob(b => b ? ok(b) : erro(new Error('Falha ao criar material.')), 'image/jpeg', .88));
}

/* Procura trechos reais iluminados espalhados pela área. */
async function colherAmostras(area, imagens, ajuste, sinal, forcaIA) {
  const nativa = Math.max(.15, resolucaoDaFonte(area, imagens.f));
  /* com IA, a janela cobre metade dos pixels da fonte e a rede devolve o dobro: o grão sai mais fino */
  let usaIA = forcaIA > 0, tam = LADO_RECORTE * nativa / (usaIA ? 2 : 1);
  const [x0, z0, x1, z1] = area.caixa, rnd = mulberry(7), pts = [];
  for (let t = 0; t < 600 && pts.length < AMOSTRAS; t++) {
    const x = x0 + rnd() * (x1 - x0), z = z0 + rnd() * (z1 - z0);
    if (area.contem(x, z)) pts.push([x - tam / 2, z - tam / 2]);
  }
  if (!pts.length) throw new Error('Não foi possível amostrar a área.');
  const validas = [], todas = [];
  let erro = null;
  for (const [x, z] of pts) {
    if (sinal.aborted) throw new Error('Exportação cancelada.');
    let t;
    try {
      t = usaIA ? await imagens.texturaIA(area.proj, x, z, tam, LADO_RECORTE, ajuste, forcaIA) : await imagens.textura(area.proj, x, z, tam, LADO_RECORTE, ajuste);
    } catch (e) {
      erro = e;
      if (usaIA) { usaIA = false; tam = LADO_RECORTE * nativa; pts.length = 0; todas.length = 0; validas.length = 0; return colherAmostras(area, imagens, ajuste, sinal, 0); }
      continue;
    } /* trecho sem imagem nesse zoom: tenta outro ponto */
    const a = analisarRecorte(t.getContext('2d').getImageData(0, 0, LADO_RECORTE, LADO_RECORTE).data, .006);
    const lum = .2126 * a.media[0] + .7152 * a.media[1] + .0722 * a.media[2];
    todas.push(a);
    if (a.escuros < .25 && lum > .004) validas.push(a);
  }
  if (!todas.length) throw erro || new Error('Não foi possível ler a imagem da área.');
  return { amostras: validas.length ? validas : todas, metrosTile: LADO_TILE * tam / LADO_RECORTE, nativa, usouIA: usaIA };
}

/* Máscara do bloco: peso de cada material em cada ponto (3 canais; o 4º é o que sobra). */
async function criarMascara(tela, centros, n) {
  const c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high';
  g.drawImage(tela, 0, 0, n, n);
  const img = g.getImageData(0, 0, n, n), d = img.data, w = new Array(centros.length), s2 = 2 * 24 * 24;
  for (let i = 0; i < n * n; i++) {
    const cor = [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
    let soma = 0;
    for (let k = 0; k < centros.length; k++) { w[k] = Math.exp(-dist2(cor, centros[k]) / s2) + 1e-6; soma += w[k]; }
    for (let k = 0; k < 3; k++) d[i * 4 + k] = k < centros.length ? Math.round(255 * w[k] / soma) : 0;
    d[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return new Promise((ok, erro) => c.toBlob(b => b ? ok(b) : erro(new Error('Falha ao criar máscara.')), 'image/png'));
}

const LEIAME = (info) => `PACOTE 3D - ${info.blocos} bloco(s)

O que é: uma recriação leve da área. A forma do relevo e as cores vêm da área real
(imagem melhorada por IA, sem sombras se ligado); o detalhe fino do chão é desenhado pelo visualizador.

Arquivos
  bloco_*.glb            Relevo do bloco com a imagem-base (${info.res} m por pixel).
                         Abre direto em Blender, Unity, Unreal, Godot, viewers 3D e web.
  metadados.json         Posição, projeção, escala e créditos.
  area.geojson           Contorno da área.

${info.agua ? `Água (rios e lagos reconhecidos)
  agua_bloco_*.png       R = onde é água (suave nas margens), G = profundidade (0 raso, 1 fundo). Mesmo UV do bloco.
  agua_normal.png        Ondulação repetível (normal map). Repita a cada ~10 a 25 m e deixe deslizar com o tempo.
  A cor da água já está pintada na imagem-base, com o tom real do rio ou lago. Para água animada,
  use a máscara como alfa de um material de água: reflexo do céu (Fresnel), brilho do sol e a ondulação.
  O visualizador.html do sistema já faz isso.
` : ''}
Unidades: metros, escala 1:1. ${info.eixos}.
Créditos: ${info.creditos}
`;

export async function exportarJogo({ mundo, nivel, zup, credito, gravar, progresso, sinal, forcaIA = 0, agua = true, cenaOn = true, pegadas = null, detPred = true }) {
  const { area, imagens, ajuste, base } = mundo, p = planoJogo(area, nivel, imagens.f);
  const blocos = listarBlocos(area, p), feitos = [];
  let bytes = 0;
  const salvar = async (nome, dados) => { bytes += typeof dados === 'string' ? dados.length : dados.size ?? dados.byteLength; await gravar(nome, dados); };

  const nativa = Math.max(.15, resolucaoDaFonte(area, imagens.f));

  let osm = { feicoes: [] };
  if (agua) { progresso('Procurando rios e lagos no OpenStreetMap...'); osm = await carregarAguaOSM(area, sinal, progresso); }
  /* toda área é uma ilha: o mar da borda, o nível do mar e os consertos de rios e ruas */
  const P = parametrosIlha(area), [ax0, az0, ax1, az1] = area.caixa;
  progresso('Preparando a ilha: nível do mar, rios e ruas...');
  const altBruta = await relevo(area.proj, ax0 - 300, az0 - 300, ax1 + 300, az1 + 300, Math.max(30, Math.max(ax1 - ax0, az1 - az0) / 200));
  /* fora da área carregada o relevo não existe: devolve NaN em vez de estourar */
  const altG = (x, z) => { try { const h = altBruta(x, z); return Number.isFinite(h) ? h : NaN; } catch { return NaN; } };
  const infoIlha = { riosEstendidos: 0, ruasLigadas: 0, ruasCortadas: 0, ruasRemovidas: 0 };
  if (agua && osm.feicoes.length) infoIlha.riosEstendidos = estenderRios(osm.feicoes, altG, area, P);
  let cenaOSM = { predios: [], vias: [], areas: [], arvores: [] };
  if (cenaOn) { progresso('Buscando prédios, ruas e vegetação no OpenStreetMap...'); cenaOSM = await carregarCenaOSM(area, sinal, progresso); const rv = consertarVias(cenaOSM, area, P); infoIlha.ruasLigadas = rv.ligadas; infoIlha.ruasCortadas = rv.cortadas; infoIlha.ruasRemovidas = rv.removidas; infoIlha.ruasMoldadas = moldarEstradas(cenaOSM, altG); }
  let pegadasN = 0;
  if (cenaOn && pegadas) { try { pegadasN = juntarPegadas(cenaOSM, pegadas, area.proj); if (!pegadasN) cenaOSM.aviso = ((cenaOSM.aviso || '') + ' O arquivo de pegadas de satélite não trouxe prédios novos nesta área.').trim(); } catch (e) { cenaOSM.aviso = ((cenaOSM.aviso || '') + ' Não consegui ler o arquivo de pegadas: ' + e.message).trim(); } }
  const infoCena = { blocos: 0, predios: 0, vias: 0, pontes: 0, arvores: 0, usoOSM: 0, usoSat: 0 };
  const infoAgua = { blocos: 0, m2: 0, m2DaImagem: 0, m2DoOSM: 0, feicoesOSM: osm.feicoes.length };
  /* cor única para toda a água (todos os blocos iguais, sem emendas de tom) */
  let corRef = null, nivelMar = null;
  const bordasMar = [];
  if (agua && blocos.length) {
    const soma = [0, 0, 0]; let peso = 0;
    for (const [ordem, b] of blocos.entries()) {
      if (sinal.aborted) throw new Error('Exportação cancelada.');
      progresso(`Medindo a cor da água... (${ordem + 1} de ${blocos.length})`);
      const nq = 160, det = await imagens.textura(area.proj, b.x, b.z, p.tam, nq, ajuste);
      const dados = det.getContext('2d').getImageData(0, 0, nq, nq).data;
      const o = rasterizarOSM(osm.feicoes, b.x, b.z, p.tam, nq), m = rasterizarMar(osm.feicoes, b.x, b.z, p.tam, nq), im = reconhecerPelaImagem(dados, new Float32Array(nq * nq), nq, p.tam / nq), ru = rasterizarRuas(osm.ruas, b.x, b.z, p.tam, nq);
      for (let i = 0; i < nq * nq; i++) if (ru[i] && !o[i]) im[i] = 0;
      /* altura da borda do mar neste bloco (para achar um nível único da costa) */
      if (m.some(v => v)) {
        const altP = await relevo(area.proj, b.x, b.z, b.x + p.tam, b.z + p.tam, p.tam / p.celulas);
        for (let j = 1; j < nq - 1; j++) for (let i = 1; i < nq - 1; i++) {
          const k = j * nq + i; if (!m[k] || (m[k - 1] && m[k + 1] && m[k - nq] && m[k + nq])) continue;
          const hh = altP(b.x + (i + .5) / nq * p.tam, b.z + (j + .5) / nq * p.tam); if (Number.isFinite(hh)) bordasMar.push(hh);
        }
      }
      const mk = new Uint8Array(nq * nq); let c = 0; for (let i = 0; i < nq * nq; i++) { mk[i] = (o[i] | m[i] | im[i]) ? 1 : 0; c += mk[i]; }
      det.width = det.height = 1;
      if (c < 30) continue;
      const cor = corMediana(dados, mk); for (let k = 0; k < 3; k++) soma[k] += cor[k] * c; peso += c;
    }
    if (peso) corRef = soma.map(v => v / peso);
    if (bordasMar.length >= 20) { bordasMar.sort((a, b2) => a - b2); nivelMar = bordasMar[Math.floor(bordasMar.length * .1)]; }
  }
  if (nivelMar === null) nivelMar = nivelDaIlha(altG, area);
  if (!corRef) corRef = [44, 92, 120];
  const GN = 129, alcanceIlha = P.mar + P.rampa;
  for (const [ordem, b] of blocos.entries()) {
    if (sinal.aborted) throw new Error('Exportação cancelada.');
    progresso(`Bloco ${ordem + 1} de ${blocos.length}... (${(bytes / 1e6).toFixed(1)} MB gravados)`);
    const alt = await relevo(area.proj, b.x, b.z, b.x + p.tam, b.z + p.tam, p.tam / p.celulas);
    const nome = `bloco_x${String(b.i).padStart(4, '0')}_y${String(b.j).padStart(4, '0')}`;
    const cx = b.x + p.tam / 2, cz = b.z + p.tam / 2;
    const gd = gradeDistancia(area, b.x, b.z, p.tam, GN, alcanceIlha);
    const ge = gradeEstradas(cenaOSM, b.x, b.z, p.tam, Math.min(1025, p.celulas * 2 + 1));
    const tela = forcaIA > 0
      ? await imagens.texturaIA(area.proj, b.x, b.z, p.tam, p.px, ajuste, forcaIA)
      : await imagens.textura(area.proj, b.x, b.z, p.tam, p.px, ajuste);
    let mascaraAgua = null;
    if (agua) {
      progresso(`Bloco ${ordem + 1} de ${blocos.length}: reconhecendo água...`);
      const na = Math.min(512, Math.max(64, Math.round(p.tam / Math.max(2 * nativa, p.tam / 512))));
      const det = await imagens.textura(area.proj, b.x, b.z, p.tam, na, ajuste);
      const dados = det.getContext('2d').getImageData(0, 0, na, na).data;
      const protegida = rasterizarOSM(osm.feicoes, b.x, b.z, p.tam, na), mar = rasterizarMar(osm.feicoes, b.x, b.z, p.tam, na);
      const ruas = rasterizarRuas(osm.ruas, b.x, b.z, p.tam, na);
      if (gd) { const im = marDaIlha(gd, na, GN, P); for (let i = 0; i < na * na; i++) if (im[i]) mar[i] = 1; }
      for (let i = 0; i < na * na; i++) protegida[i] |= mar[i];
      const r = processarAgua({ tela, deteccao: dados, n: na, tam: p.tam, corRef, osm: protegida, ruas, mar, nivelMar, declive: declives((x, z) => alt(x, z), b.x, b.z, p.tam, na), celulaRelevo: p.tam / p.celulas });
      if (r) { mascaraAgua = r; infoAgua.blocos++; infoAgua.m2 += r.metros2; infoAgua.m2DaImagem += r.daImagem; infoAgua.m2DoOSM += r.doOSM; }
      det.width = det.height = 1;
    }
    /* a água é plana: o relevo dentro dela é nivelado (sem buracos nem degraus) */
    const altura = (x, z) => {
      let h = alt(x, z); const r = mascaraAgua;
      if (gd) h = alturaIlha(h, lerGrade(gd, GN, b.x, b.z, p.tam, x, z), P, nivelMar);
      if (ge) { const ii = Math.min(ge.n - 1, Math.max(0, Math.round((x - b.x) / p.tam * (ge.n - 1)))), jj = Math.min(ge.n - 1, Math.max(0, Math.round((z - b.z) / p.tam * (ge.n - 1)))), q = jj * ge.n + ii; if (ge.peso[q] > 0) h += (ge.alvo[q] - h) * ge.peso[q]; }
      if (!r?.nivel) return h;
      const i = Math.min(r.n - 1, Math.max(0, Math.floor((x - b.x) / p.tam * r.n))), k = Math.min(r.n - 1, Math.max(0, Math.floor((z - b.z) / p.tam * r.n))) * r.n + i;
      /* costa: a faixa de até 45 m de terra junto ao mar desce suave até o nível do mar (praia de ~7%), sem degrau nem mar "pendurado" */
      if (r.distMar && r.distMar[k] < 45) {
        const d = r.distMar[k], alvo = r.nivelMar + 0.07 * d, f = 1 - d / 45;
        if (h < r.nivelMar) h = r.nivelMar; else if (h > alvo && h < r.nivelMar + 12) h -= (h - alvo) * f * f;
      }
      const w = Math.min(1, r.suave[k] * 1.6);
      /* margem acima do nível continua terreno (a água não sobe pelas paredes) */
      if (Number.isNaN(r.nivel[k])) return h;
      if (h < r.nivel[k]) return r.nivel[k];                 /* nunca fica abaixo da água perto dela: sem buracos na margem */
      return w <= .02 || h > r.nivel[k] + 1.2 ? h : h + (r.nivel[k] - h) * w;
    };
    const geo = area.malha(b.x, b.z, p.tam, p.celulas, (x, z) => altura(x, z) - base);
    if (!geo) { tela.width = tela.height = 1; continue; }
    repararBuracosGeo(geo, mascaraAgua ? (u, v) => mascaraAgua.suave[Math.min(mascaraAgua.n - 1, Math.max(0, Math.floor((1 - v) * mascaraAgua.n))) * mascaraAgua.n + Math.min(mascaraAgua.n - 1, Math.max(0, Math.floor(u * mascaraAgua.n)))] > .02 : null);
    const jpg = await new Promise((ok, erro) => tela.toBlob(x => x ? ok(x) : erro(new Error('Falha ao codificar a imagem.')), 'image/jpeg', .8));
    await salvar(nome + '.glb', await criarGLB(geo, nome, cx, cz, zup, jpg));
    if (mascaraAgua) await salvar(`agua_${nome}.png`, await new Promise((ok, erro) => mascaraAgua.mascara.toBlob(x => x ? ok(x) : erro(new Error('Falha ao criar a máscara de água.')), 'image/png')));
    if (cenaOn) {
      progresso(`Bloco ${ordem + 1} de ${blocos.length}: montando cidade, ruas e vegetação...`);
      const aguaFn = mascaraAgua ? (x, z) => { const mn = mascaraAgua.n, ii = Math.floor((x - b.x) / p.tam * mn), jj = Math.floor((z - b.z) / p.tam * mn); return ii >= 0 && jj >= 0 && ii < mn && jj < mn && mascaraAgua.suave[jj * mn + ii] > .3; } : null;
      const nu = Math.min(512, Math.max(64, Math.round(p.tam)));
      let sat = null;
      try { const dc = await imagens.textura(area.proj, b.x, b.z, p.tam, nu, ajuste); sat = dc.getContext('2d').getImageData(0, 0, nu, nu).data; dc.width = dc.height = 1; } catch { /* sem imagem: só OSM */ }
      if (detPred) { try { infoCena.detectados = (infoCena.detectados || 0) + detectarPredios(cenaOSM, sat, nu, b.x, b.z, p.tam, aguaFn); } catch (e) { cenaOSM.aviso = ((cenaOSM.aviso || '') + ' Detecção de prédios pela imagem falhou: ' + e.message).trim(); } }
      const cb = cenaDoBloco(cenaOSM, b.x, b.z, p.tam);
      if (cb.predios.length || cb.vias.length || cb.arvores.length) {
        await salvar(`cena_${nome}.json`, JSON.stringify(cb));
        infoCena.predios += cb.predios.length; infoCena.vias += cb.vias.length; infoCena.pontes += cb.vias.filter(v => v.br).length; infoCena.arvores += cb.arvores.length / 2;
      }
      const uso = usoDoSolo(cenaOSM, b.x, b.z, p.tam, nu, sat, aguaFn);
      if (uso.doOSM + uso.doSatelite > 0) {
        await salvar(`uso_${nome}.png`, await new Promise((ok, erro) => uso.canvas.toBlob(x => x ? ok(x) : erro(new Error('Falha ao criar o mapa de uso do solo.')), 'image/png')));
        infoCena.blocos++; infoCena.usoOSM += uso.doOSM; infoCena.usoSat += uso.doSatelite;
      }
      if (uso.doSolo > 0) await salvar(`solo_${nome}.png`, await new Promise((ok, erro) => uso.solo.toBlob(x => x ? ok(x) : erro(new Error('Falha ao criar o mapa de solo.')), 'image/png')));
      infoCena.solo = (infoCena.solo || 0) + uso.doSolo;
      uso.canvas.width = uso.canvas.height = uso.solo.width = uso.solo.height = 1;
    }
    tela.width = tela.height = 1;
    feitos.push({ nome, centro_x: cx, centro_z: cz });
    geo.dispose();
  }
  if (infoAgua.blocos) await salvar('agua_normal.png', await criarNormalAgua());
  const [lat, lon] = [area.proj.lat0, area.proj.lon0];
  const eixos = zup ? 'X=leste, Y=norte, Z=cima' : 'X=leste, Y=cima, Z=sul';
  const creditos = `${credito}. ${CREDITO_RELEVO}`;
  await salvar('metadados.json', JSON.stringify({
    tipo: 'estilo-jogo', nivel: NIVEIS[nivel].nome, unidade: 'metro', escala: '1:1', eixos,
    projecao: `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m`,
    origem: { latitude: lat, longitude: lon, altitude_do_zero_m: base },
    areaMetrosQuadrados: area.m2, blocoMetros: p.tam, malhaMetros: p.tam / p.celulas, imagemBaseMetrosPorPixel: p.tam / p.px,
    sombrasRemovidas: !!imagens.sombras,
    imagemMelhoradaPorIA: forcaIA > 0 ? { forca: forcaIA } : false,
    agua: agua ? {
      reconhecida: infoAgua.blocos > 0, blocosComAgua: infoAgua.blocos, areaMetrosQuadrados: Math.round(infoAgua.m2),
      pelaImagem: Math.round(infoAgua.m2DaImagem), peloOpenStreetMap: Math.round(infoAgua.m2DoOSM), feicoesOpenStreetMap: infoAgua.feicoesOSM,
      aviso: osm.aviso || null, arquivos: 'agua_bloco_*.png (R = água, G = profundidade) e agua_normal.png (ondulação repetível)'
    } : false,
    cena: cenaOn ? { blocos: infoCena.blocos, predios: infoCena.predios, vias: infoCena.vias, pontes: infoCena.pontes, arvoresOSM: Math.round(infoCena.arvores), usoPeloOSM_px: infoCena.usoOSM, usoPelaImagem_px: infoCena.usoSat, aviso: cenaOSM.aviso || null, soloPx: infoCena.solo || 0, prediosDePegadas: pegadasN, prediosDetectadosPelaImagem: infoCena.detectados || 0, arquivos: 'solo_bloco_*.png (R areia, G neve, B terra), cena_bloco_*.json (prédios, ruas, pontes, árvores) e uso_bloco_*.png (R floresta, G plantação, B grama)' } : false,
    ilha: { nivelMarY: nivelMar - base, margemMarM: Math.round(P.mar), rampaM: Math.round(P.rampa), corMar: corRef.map(v => +(v / 255).toFixed(3)), ...infoIlha },
    aviso: 'Recriação leve da área; o detalhe fino do chão é desenhado pelo visualizador, não é o terreno real.',
    creditos, blocos: feitos
  }, null, 2));
  await salvar('LEIA-ME.txt', LEIAME({ agua: infoAgua.blocos, blocos: feitos.length, res: (p.tam / p.px).toFixed(1), eixos, creditos }));
  await salvar('area.geojson', JSON.stringify(geojson(area.vertices)));
  const nCosta = osm.feicoes.filter(f => f.tipo === 'costa').length;
  return { cena: cenaOn ? { ...infoCena, aviso: cenaOSM.aviso || null, falhouOSM: cenaOSM.ok === false } : null, blocos: feitos.length, bytes, agua: agua ? { blocos: infoAgua.blocos, ha: infoAgua.m2 / 1e4, osm: osm.feicoes.length - nCosta, costa: nCosta, aviso: osm.aviso || null, falhouOSM: osm.ok === false } : null };
}
