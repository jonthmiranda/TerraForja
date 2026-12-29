/* Textura de detalhe, como nos jogos: de perto, soma um grão artificial (grama, terra,
   piso) sobre a cor do satélite. A cor média continua a da imagem. Não é exportada. */
import * as THREE from 'three';

export const uniformes = {
  forcaDetalhe: { value: .6 }, mapaDetalhe: { value: null },
  /* paredões: recorte real de área iluminada, projetado de lado */
  mapaParede: { value: new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1) },
  forcaParede: { value: 0 }, ladoParede: { value: 128 }
};
uniformes.mapaParede.value.needsUpdate = true;

/* A foto é tirada de cima e estica nas encostas íngremes. Com um recorte (razão em torno
   de 1, gravada como metade) o visualizador redesenha o grão no plano da própria parede. */
export function definirParede(sintese, recorte, anisotropia) {
  const L = Math.round(Math.sqrt(recorte.razao.length / 3)), dados = new Uint8Array(L * L * 4);
  for (let i = 0; i < L * L; i++) {
    for (let c = 0; c < 3; c++) dados[i * 4 + c] = Math.min(255, recorte.razao[i * 3 + c] * 128);
    dados[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(dados, L, L, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = anisotropia; t.needsUpdate = true;
  uniformes.mapaParede.value.dispose();
  uniformes.mapaParede.value = t;
  uniformes.ladoParede.value = L * sintese.mpp;
}

/* Ruído que se repete sem emendas. */
function ruido(lado, celulasX, celulasY, semente) {
  let a = semente;
  const sorte = () => (a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296;
  const g = Float32Array.from({ length: celulasX * celulasY }, sorte), s = new Float32Array(lado * lado);
  const suave = t => t * t * (3 - 2 * t);
  for (let y = 0; y < lado; y++)
    for (let x = 0; x < lado; x++) {
      const u = x / lado * celulasX, v = y / lado * celulasY, i = u | 0, j = v | 0, fu = suave(u - i), fv = suave(v - j);
      const p = (di, dj) => g[((j + dj) % celulasY) * celulasX + (i + di) % celulasX];
      s[y * lado + x] = (p(0, 0) * (1 - fu) + p(1, 0) * fu) * (1 - fv) + (p(0, 1) * (1 - fu) + p(1, 1) * fu) * fv - .5;
    }
  return s;
}

export function criarMapa() {
  const L = 256, dados = new Uint8Array(L * L * 4);
  const mistura = camadas => {
    const s = new Float32Array(L * L);
    for (const [cx, cy, peso, semente] of camadas) ruido(L, cx, cy, semente).forEach((v, i) => { s[i] += v * peso; });
    return s;
  };
  const canais = [
    mistura([[96, 24, .8, 1], [24, 96, .5, 2], [128, 128, .45, 3], [8, 8, .4, 4]]), /* grama: fibras */
    mistura([[32, 32, .7, 5], [80, 80, .6, 6], [8, 8, .5, 7], [128, 128, .3, 8]]), /* terra: grãos */
    mistura([[128, 128, .6, 9], [64, 64, .25, 10], [6, 6, .2, 11]]) /* piso: pontilhado fino */
  ];
  for (let i = 0; i < L * L; i++) {
    canais.forEach((c, k) => { dados[i * 4 + k] = Math.max(0, Math.min(255, 128 + c[i] * 200)); });
    dados[i * 4 + 3] = 255;
  }
  const t = new THREE.DataTexture(dados, L, L, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

export function aplicarDetalhe(material, anisotropia) {
  if (!uniformes.mapaDetalhe.value) {
    uniformes.mapaDetalhe.value = criarMapa();
    uniformes.mapaDetalhe.value.anisotropy = anisotropia;
  }
  material.onBeforeCompile = s => {
    Object.assign(s.uniforms, uniformes);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float ladoParede;\nvarying vec3 vParede;\nvarying vec2 vChao;\nvarying float vDist;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        /* mod evita perda de precisão longe da origem (64 é múltiplo dos padrões) */
        vChao = transformed.xz + mod(modelMatrix[3].xz, 64.0);
        vDist = length(mvPosition.xyz);
        vec2 resto = mod(modelMatrix[3].xz, 2.0 * ladoParede);
        vParede = vec3(transformed.x + resto.x, transformed.y, transformed.z + resto.y);`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D mapaParede;\nuniform float forcaParede;\nuniform float ladoParede;\nvarying vec3 vParede;\nuniform sampler2D mapaDetalhe;\nuniform float forcaDetalhe;\nvarying vec2 vChao;\nvarying float vDist;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (forcaParede > 0.0) {
          vec3 face = normalize(cross(dFdx(vParede), dFdy(vParede)));
          float ingreme = (1.0 - smoothstep(0.45, 0.72, abs(face.y))) * forcaParede;
          vec3 p = vParede / ladoParede;
          vec2 lado = abs(face.xz) + 0.001;
          lado *= lado; lado /= lado.x + lado.y;
          vec3 razao = (texture2D(mapaParede, p.zy).rgb * lado.x + texture2D(mapaParede, p.xy).rgb * lado.y) * (255.0 / 128.0);
          /* cor média do lugar (versão reduzida da própria imagem) com o grão copiado */
          vec3 media = texture2D(map, vMapUv, 3.5).rgb;
          diffuseColor.rgb = mix(diffuseColor.rgb, media * razao, ingreme);
        }
        float perto = (1.0 - smoothstep(6.0, 70.0, vDist)) * forcaDetalhe;
        if (perto > 0.0) {
          vec3 c = diffuseColor.rgb;
          float maximo = max(c.r, max(c.g, c.b)), minimo = min(c.r, min(c.g, c.b));
          float grama = smoothstep(0.0, 0.18, (c.g - max(c.r * 0.92, c.b)) / (maximo + 0.001));
          float piso = (1.0 - grama) * (1.0 - smoothstep(0.15, 0.45, (maximo - minimo) / (maximo + 0.001)));
          float terra = max(0.0, 1.0 - grama - piso);
          float agua = smoothstep(0.05, 0.25, (c.b - max(c.r, c.g * 0.95)) / (maximo + 0.001));
          vec3 fino = texture2D(mapaDetalhe, vChao / 2.0).rgb - 0.5;
          vec3 largo = texture2D(mapaDetalhe, vChao.yx / 16.0).rgb - 0.5;
          float grao = dot(fino + largo * 0.6, vec3(grama, terra, piso));
          diffuseColor.rgb *= max(0.0, 1.0 + grao * 1.5 * perto * (1.0 - agua));
        }`);
  };
  material.customProgramCacheKey = () => 'detalhe';
}

/* Grava a mesma granulação numa imagem exportada (versão do cálculo acima para canvas).
   O grão nunca fica menor que um pixel da imagem, senão desapareceria ou viraria chuvisco. */
export function gravarDetalhe(tela, x0, z0, tam, forca) {
  if (!uniformes.mapaDetalhe.value) uniformes.mapaDetalhe.value = criarMapa();
  const { data, width: N } = uniformes.mapaDetalhe.value.image;
  const L = tela.width, g = tela.getContext('2d'), img = g.getImageData(0, 0, L, L), p = img.data;
  const pixel = tam / L, fino = Math.max(2, N * pixel), largo = Math.max(16, N * pixel * 4);
  const linear = Float32Array.from({ length: 256 }, (_, i) => {
    const v = i / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  const srgb = v => 255 * (v <= .0031308 ? v * 12.92 : 1.055 * Math.min(1, v) ** (1 / 2.4) - .055);
  const suave = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  const ler = (u, v, canal) => {
    const x = ((u % 1) + 1) % 1 * N, y = ((v % 1) + 1) % 1 * N, i = x | 0, j = y | 0, a = x - i, b = y - j;
    const i1 = (i + 1) % N, j1 = (j + 1) % N, q = (c, l) => data[(l * N + c) * 4 + canal] / 255;
    return (q(i, j) * (1 - a) + q(i1, j) * a) * (1 - b) + (q(i, j1) * (1 - a) + q(i1, j1) * a) * b - .5;
  };
  for (let j = 0; j < L; j++) {
    const z = z0 + (j + .5) * pixel;
    for (let i = 0; i < L; i++) {
      const k = (j * L + i) * 4, x = x0 + (i + .5) * pixel;
      const r = linear[p[k]], gr = linear[p[k + 1]], b = linear[p[k + 2]];
      const maximo = Math.max(r, gr, b), minimo = Math.min(r, gr, b);
      const grama = suave(0, .18, (gr - Math.max(r * .92, b)) / (maximo + .001));
      const piso = (1 - grama) * (1 - suave(.15, .45, (maximo - minimo) / (maximo + .001)));
      const pesos = [grama, Math.max(0, 1 - grama - piso), piso];
      const agua = suave(.05, .25, (b - Math.max(r, gr * .95)) / (maximo + .001));
      let grao = 0;
      for (let c = 0; c < 3; c++)
        if (pesos[c] > .001) grao += pesos[c] * (ler(x / fino, z / fino, c) + .6 * ler(z / largo, x / largo, c));
      const f = Math.max(0, 1 + grao * 1.5 * forca * (1 - agua));
      p[k] = srgb(r * f); p[k + 1] = srgb(gr * f); p[k + 2] = srgb(b * f);
    }
  }
  g.putImageData(img, 0, 0);
}
