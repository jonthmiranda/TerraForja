/* Leitor de ZIP sem bibliotecas: entende arquivos guardados (os do sistema) e compactados (deflate). */
const u16 = (d, o) => d.getUint16(o, true), u32 = (d, o) => d.getUint32(o, true);

export async function lerZip(arquivo) {
  const fim = Math.max(0, arquivo.size - 65557);
  const fimBuf = new DataView(await arquivo.slice(fim).arrayBuffer());
  let e = -1;
  for (let i = fimBuf.byteLength - 22; i >= 0; i--) if (u32(fimBuf, i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('Este não parece um arquivo ZIP válido.');
  const total = u16(fimBuf, e + 10), tamCentral = u32(fimBuf, e + 12), posCentral = u32(fimBuf, e + 16);
  if (posCentral === 0xffffffff || total === 0xffff) throw new Error('ZIP64 não é suportado. Extraia a pasta e abra a pasta.');
  const cd = new DataView(await arquivo.slice(posCentral, posCentral + tamCentral).arrayBuffer());
  const saida = [], texto = new TextDecoder();
  let o = 0;
  for (let k = 0; k < total; k++) {
    if (u32(cd, o) !== 0x02014b50) throw new Error('ZIP corrompido (diretório central).');
    const metodo = u16(cd, o + 10), comp = u32(cd, o + 20), nomeLen = u16(cd, o + 28), extraLen = u16(cd, o + 30), comLen = u16(cd, o + 32), pos = u32(cd, o + 42);
    const nome = texto.decode(new Uint8Array(cd.buffer, o + 46, nomeLen));
    o += 46 + nomeLen + extraLen + comLen;
    if (nome.endsWith('/')) continue;
    const local = new DataView(await arquivo.slice(pos, pos + 30).arrayBuffer());
    const ini = pos + 30 + u16(local, 26) + u16(local, 28);
    let blob = arquivo.slice(ini, ini + comp);
    if (metodo === 8) blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    else if (metodo !== 0) throw new Error(`Método de compressão ${metodo} não suportado em ${nome}.`);
    saida.push({ name: nome.split('/').pop(), path: nome, blob });
  }
  return saida;
}
