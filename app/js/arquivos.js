/* Gravadores compactos de GLB e OBJ: só posição, coordenada de textura e triângulos,
   com as casas decimais necessárias. */

/* Terraforjas no sistema final: soma o centro do bloco e, se pedido, deixa Z para cima. */
function posicoes(geo, cx, cz, zup) {
  const p = geo.attributes.position.array, s = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] + cx, y = p[i + 1], z = p[i + 2] + cz;
    s[i] = x; s[i + 1] = zup ? -z : y; s[i + 2] = zup ? y : z;
  }
  return s;
}

export function criarOBJ(geo, nome, cx, cz, zup) {
  const p = posicoes(geo, cx, cz, zup), uv = geo.attributes.uv.array, ind = geo.index.array;
  const linhas = [`mtllib ${nome}.mtl`, `o ${nome}`];
  const n = v => +v.toFixed(2);
  for (let i = 0; i < p.length; i += 3) linhas.push(`v ${n(p[i])} ${n(p[i + 1])} ${n(p[i + 2])}`);
  for (let i = 0; i < uv.length; i += 2) linhas.push(`vt ${+uv[i].toFixed(5)} ${+uv[i + 1].toFixed(5)}`);
  linhas.push(`usemtl ${nome}`);
  for (let i = 0; i < ind.length; i += 3) {
    const a = ind[i] + 1, b = ind[i + 1] + 1, c = ind[i + 2] + 1;
    linhas.push(`f ${a}/${a} ${b}/${b} ${c}/${c}`);
  }
  return linhas.join('\n') + '\n';
}

export async function criarGLB(geo, nome, cx, cz, zup, imagem) {
  const centro = zup ? [cx, -cz, 0] : [cx, 0, cz];
  /* posições relativas ao centro do bloco preservam a precisão; o nó leva o bloco ao lugar */
  const pos = posicoes(geo, 0, 0, zup), n = pos.length / 3;
  const uvOrigem = geo.attributes.uv.array, uv = new Float32Array(uvOrigem.length);
  for (let i = 0; i < uv.length; i += 2) { uv[i] = uvOrigem[i]; uv[i + 1] = 1 - uvOrigem[i + 1]; }
  const curtos = n <= 65535, ind = (curtos ? Uint16Array : Uint32Array).from(geo.index.array);
  const jpg = new Uint8Array(await imagem.arrayBuffer());
  const partes = [new Uint8Array(pos.buffer), new Uint8Array(uv.buffer), new Uint8Array(ind.buffer), jpg];
  const vistas = [];
  let total = 0;
  for (const [i, p] of partes.entries()) {
    vistas.push({ buffer: 0, byteOffset: total, byteLength: p.length, ...(i < 3 ? { target: i === 2 ? 34963 : 34962 } : {}) });
    total += Math.ceil(p.length / 4) * 4;
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i++) { min[i % 3] = Math.min(min[i % 3], pos[i]); max[i % 3] = Math.max(max[i % 3], pos[i]); }
  const json = new TextEncoder().encode(JSON.stringify({
    asset: { version: '2.0', generator: 'Área 3D' }, extensionsUsed: ['KHR_materials_unlit'],
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: nome, mesh: 0, translation: centro }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ name: nome, doubleSided: false, extensions: { KHR_materials_unlit: {} },
      pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
    textures: [{ source: 0, sampler: 0 }], samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: 3, mimeType: 'image/jpeg' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: n, type: 'VEC2' },
      { bufferView: 2, componentType: curtos ? 5123 : 5125, count: ind.length, type: 'SCALAR' }],
    bufferViews: vistas, buffers: [{ byteLength: total }]
  }));
  const tj = Math.ceil(json.length / 4) * 4, saida = new Uint8Array(28 + tj + total), v = new DataView(saida.buffer);
  [0x46546C67, 2, saida.length, tj, 0x4E4F534A].forEach((x, i) => v.setUint32(i * 4, x, true));
  saida.fill(32, 20, 20 + tj); saida.set(json, 20);
  v.setUint32(20 + tj, total, true); v.setUint32(24 + tj, 0x004E4942, true);
  partes.forEach((p, i) => saida.set(p, 28 + tj + vistas[i].byteOffset));
  return saida;
}
