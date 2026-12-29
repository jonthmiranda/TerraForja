/* Exportação em blocos: um arquivo por vez, para a memória não crescer com a área. */
import { repararBuracosGeo } from './buracos.js';
import * as THREE from 'three';
import { STLExporter } from '../vendor/addons/exporters/STLExporter.js';
import { relevo, CREDITO_RELEVO } from './fontes.js';
import { criarGLB, criarOBJ } from './arquivos.js';
import { gravarDetalhe } from './detalhe.js';

/* bytes aproximados por célula da malha (2 triângulos) e por pixel em JPG */
const POR_CELULA = { glb: 34, obj: 100, stl: 100 };
const POR_PIXEL = .24;

export const resolucaoDaFonte = (area, fonte) =>
  156543 * Math.cos(area.proj.lat0 * Math.PI / 180) / 2 ** fonte.zoom;

export function grade(area, tam, celulas, px) {
  const [x0, z0, x1, z1] = area.caixa;
  return {
    tam, celulas, px, x0, z0,
    nx: Math.max(1, Math.ceil((x1 - x0) / tam - 1e-6)), nz: Math.max(1, Math.ceil((z1 - z0) / tam - 1e-6))
  };
}
export function estimarPlano(area, p, formato) {
  const quantos = p.nx * p.nz <= 20000 ? listarBlocos(area, p).length : Math.ceil(area.m2 / p.tam ** 2);
  const malha = area.m2 / (p.tam / p.celulas) ** 2 * POR_CELULA[formato];
  const imagem = formato === 'stl' ? 0 : quantos * (p.px ** 2 * POR_PIXEL + 700);
  return { ...p, quantos, bytes: malha + imagem, bytesImagem: imagem };
}

/* Modo manual: textura de até 2048 px e malha de até 256 células por bloco. */
export function plano(area, res, espaco, formato) {
  const tam = Math.min(2048 * res, 256 * espaco);
  return estimarPlano(area, grade(area, tam, Math.max(1, Math.round(tam / espaco)), Math.max(64, Math.round(tam / res))), formato);
}

/* Modo por tamanho: escolhe a melhor resolução que cabe em "mb" megabytes. */
export function planoPorTamanho(area, mb, formato, resMinima) {
  const alvo = mb * 1e6, [x0, z0, x1, z1] = area.caixa, ext = Math.max(x1 - x0, z1 - z0);
  /* o relevo fica com até 30% do arquivo (tudo, no STL); abaixo de 10 m não há ganho */
  const parteMalha = formato === 'stl' ? .97 : .3;
  const espaco = Math.max(10, Math.sqrt(area.m2 * POR_CELULA[formato] / (alvo * parteMalha)));
  const montar = res => {
    /* blocos ajustados à extensão da área, para não gastar pixels fora dela */
    const lado = Math.min(2048 * res, 256 * espaco);
    const tam = ext / Math.max(1, Math.ceil(ext / lado - 1e-6));
    const celulas = Math.max(1, Math.min(256, Math.round(tam / espaco)));
    return estimarPlano(area, grade(area, tam, celulas, Math.max(16, Math.min(2048, Math.round(tam / res)))), formato);
  };
  if (formato === 'stl') return montar(Math.max(resMinima, ext / 256));
  let baixo = Math.max(.2, resMinima), alto = Math.max(baixo, ext / 16);
  if (montar(baixo).bytes <= alvo) return montar(baixo);
  for (let i = 0; i < 40; i++) {
    const meio = Math.sqrt(baixo * alto);
    if (montar(meio).bytes > alvo) baixo = meio; else alto = meio;
  }
  return montar(alto);
}

export function listarBlocos(area, p) {
  const l = [];
  for (let j = 0; j < p.nz; j++)
    for (let i = 0; i < p.nx; i++) {
      const x = p.x0 + i * p.tam, z = p.z0 + j * p.tam;
      if (area.classificar(x, z, x + p.tam, z + p.tam)) l.push({ i, j, x, z });
    }
  return l;
}

const codificar = (tela, qualidade) => new Promise((ok, erro) =>
  tela.toBlob(b => b ? ok(b) : erro(new Error('Falha ao codificar a imagem.')), 'image/jpeg', qualidade));
/* Reduz a qualidade do JPG, se preciso, até caber na cota do bloco. */
async function comprimir(tela, cota) {
  let blob;
  for (const q of cota ? [.85, .75, .65, .55, .45, .35] : [.92]) {
    blob = await codificar(tela, q);
    if (!cota || blob.size <= cota) break;
  }
  return blob;
}

export async function exportar({ mundo, plano: p, formato, zup, credito, gravar, progresso, sinal, forcaIA, forcaDetalhe, alvoMB }) {
  const { area, imagens, ajuste, base } = mundo;
  const blocos = listarBlocos(area, p), feitos = [];
  /* a IA só acrescenta algo quando a imagem pedida é mais fina que a original */
  const usarIA = formato !== 'stl' && forcaIA > 0 && p.tam / p.px < resolucaoDaFonte(area, imagens.f) * 1.5;
  let bytes = 0;
  const salvar = async (nome, dados) => {
    bytes += typeof dados === 'string' ? dados.length : dados.size ?? dados.byteLength;
    await gravar(nome, dados);
  };
  let reservaImagem = alvoMB ? Math.max(0, alvoMB * 1e6 - (p.bytes - p.bytesImagem)) : 0;
  for (const [ordem, b] of blocos.entries()) {
    if (sinal.aborted) throw new Error('Exportação cancelada.');
    progresso(`Bloco ${ordem + 1} de ${blocos.length}... (${(bytes / 1e6).toFixed(1)} MB gravados)`);
    const alt = await relevo(area.proj, b.x, b.z, b.x + p.tam, b.z + p.tam, p.tam / p.celulas);
    const geo = area.malha(b.x, b.z, p.tam, p.celulas, (x, z) => alt(x, z) - base);
    if (geo) repararBuracosGeo(geo);
    if (!geo) continue;
    const nome = `bloco_x${String(b.i).padStart(4, '0')}_y${String(b.j).padStart(4, '0')}`;
    const cx = b.x + p.tam / 2, cz = b.z + p.tam / 2;
    if (formato === 'stl') {
      geo.computeVertexNormals();
      const malha = new THREE.Mesh(geo); malha.position.set(cx, 0, cz);
      const raiz = new THREE.Group(); raiz.add(malha);
      if (zup) raiz.rotation.x = Math.PI / 2;
      raiz.updateMatrixWorld(true);
      await salvar(nome + '.stl', new STLExporter().parse(raiz, { binary: true }));
    } else {
      /* mesma sequência da tela: correções e sombras, depois IA, depois granulação */
      const tela = usarIA
        ? await imagens.texturaIA(area.proj, b.x, b.z, p.tam, p.px, ajuste, forcaIA)
        : await imagens.textura(area.proj, b.x, b.z, p.tam, p.px, ajuste);
      if (forcaDetalhe > 0) gravarDetalhe(tela, b.x, b.z, p.tam, forcaDetalhe);
      const cota = reservaImagem / Math.max(1, blocos.length - ordem);
      const jpg = await comprimir(tela, alvoMB ? Math.max(1, cota) : 0);
      reservaImagem = Math.max(0, reservaImagem - jpg.size);
      if (formato === 'glb') await salvar(nome + '.glb', await criarGLB(geo, nome, cx, cz, zup, jpg));
      else {
        await salvar(nome + '.obj', criarOBJ(geo, nome, cx, cz, zup));
        await salvar(nome + '.mtl', `newmtl ${nome}\nKa 1 1 1\nKd 1 1 1\nillum 1\nmap_Kd ${nome}.jpg\n`);
        await salvar(nome + '.jpg', jpg);
      }
      tela.width = tela.height = 1;
    }
    feitos.push({ nome, centro_x: cx, centro_z: cz });
    geo.dispose();
  }
  const [lat, lon] = [area.proj.lat0, area.proj.lon0], comImagem = formato !== 'stl';
  await salvar('metadados.json', JSON.stringify({
    unidade: 'metro', escala: '1:1',
    eixos: zup ? 'X=leste, Y=norte, Z=cima' : 'X=leste, Y=cima, Z=sul',
    projecao: `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m`,
    origem: { latitude: lat, longitude: lon, altitude_do_zero_m: base },
    areaMetrosQuadrados: area.m2, blocoMetros: p.tam, malhaMetros: p.tam / p.celulas,
    imagemMetrosPorPixel: comImagem ? p.tam / p.px : null,
    ajusteDaImagem: ajuste,
    sombrasRemovidas: imagens.sombras && comImagem
      ? { ...imagens.sombras.opcoes, sol: undefined, solAzimute: imagens.sombras.azimute, solElevacao: imagens.sombras.elevacao, nota: 'Cores corrigidas e textura copiada por estimativa.' } : false,
    imagemMelhoradaPorIA: usarIA ? { forca: forcaIA, nota: 'Detalhes finos são estimados pela rede neural.' } : false,
    granulacaoArtificial: comImagem && forcaDetalhe > 0 ? { forca: forcaDetalhe } : false,
    creditos: comImagem ? `${credito}. ${CREDITO_RELEVO}` : CREDITO_RELEVO,
    aviso: 'As resoluções acima são de amostragem; o detalhe real é limitado pelas fontes.', blocos: feitos
  }, null, 2));
  await salvar('area.geojson', JSON.stringify(geojson(area.vertices)));
  return { blocos: feitos.length, bytes, usouIA: usarIA };
}

export const geojson = v => ({
  type: 'Feature', properties: {},
  geometry: { type: 'Polygon', coordinates: [[...v, v[0]].map(([lat, lon]) => [lon, lat])] }
});
