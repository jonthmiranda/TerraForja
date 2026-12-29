/* ZIP sem compressão (as imagens JPG já são comprimidas). */
const TABELA = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = b => {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = TABELA[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
};
function registro(tamanho, campos) {
  const v = new DataView(new ArrayBuffer(tamanho));
  for (const [pos, bytes, val] of campos) bytes === 2 ? v.setUint16(pos, val, true) : v.setUint32(pos, val, true);
  return new Uint8Array(v.buffer);
}

export class Zip {
  constructor() { this.partes = []; this.indice = []; this.tam = 0; }
  async adicionar(nome, dados) {
    const blob = new Blob([dados]), b = new Uint8Array(await blob.arrayBuffer()), n = new TextEncoder().encode(nome);
    if (this.tam + b.length > 1.5e9 || this.indice.length >= 65000)
      throw new Error('Exportação grande demais para ZIP em memória. Use Chrome ou Edge para gravar direto em uma pasta.');
    const crc = crc32(b);
    const local = registro(30, [[0, 4, 0x04034b50], [4, 2, 20], [6, 2, 0x800], [14, 4, crc], [18, 4, b.length], [22, 4, b.length], [26, 2, n.length]]);
    this.indice.push({ n, crc, t: b.length, pos: this.tam });
    this.partes.push(local, n, blob); this.tam += 30 + n.length + b.length;
  }
  gerar() {
    const central = [];
    let t = 0;
    for (const e of this.indice) {
      central.push(registro(46, [[0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], [8, 2, 0x800], [16, 4, e.crc], [20, 4, e.t], [24, 4, e.t], [28, 2, e.n.length], [42, 4, e.pos]]), e.n);
      t += 46 + e.n.length;
    }
    const q = this.indice.length;
    const fim = registro(22, [[0, 4, 0x06054b50], [8, 2, q], [10, 2, q], [12, 4, t], [16, 4, this.tam]]);
    return new Blob([...this.partes, ...central, fim], { type: 'application/zip' });
  }
}
