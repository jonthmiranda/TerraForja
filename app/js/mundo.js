/* Terreno sob demanda em árvore quaternária: perto = detalhado, longe = leve.
   Só o que está carregado ocupa memória, por isso a área pode ter qualquer tamanho. */
import * as THREE from 'three';
import { relevo } from './fontes.js';
import { aplicarDetalhe } from './detalhe.js';

const CELULAS = 32;

export class Mundo {
  constructor(area, imagens, ajuste, base, aoErrar, anisotropia = 4) {
    Object.assign(this, { area, imagens, ajuste, base, aoErrar, anisotropia });
    /* fontes muito detalhadas (ortofotos de drone) permitem blocos menores, logo mais nítidos */
    const MENOR = this.menor = imagens.f.zoom >= 22 ? 32 : imagens.f.zoom >= 21 ? 64 : 128;
    const [x0, z0, x1, z1] = area.caixa;
    const tam = MENOR * 2 ** Math.max(0, Math.ceil(Math.log2(Math.max(x1 - x0, z1 - z0) / MENOR)));
    this.grupo = new THREE.Group();
    this.raiz = this.no((x0 + x1 - tam) / 2, (z0 + z1 - tam) / 2, tam);
    this.pendentes = 0; this.carregados = new Set(); this.quadro = 0; this.vivo = true;
    this.k = 1.6; this.maximo = 180;
    /* melhoria por IA: só nos blocos próximos, um de cada vez */
    this.ia = { ligada: true, forca: 1, ocupada: false, erro: '', fila: [], prontos: 0, faltam: 0, total: 0 };
  }
  no(x, z, tam) { return { x, z, tam, estado: 0, malha: null, filhos: null, uso: 0, falhou: 0 }; }

  async carregar(n) {
    n.estado = 1; this.pendentes++;
    try {
      const alt = await relevo(this.area.proj, n.x, n.z, n.x + n.tam, n.z + n.tam, n.tam / CELULAS);
      const geo = this.area.malha(n.x, n.z, n.tam, CELULAS, (x, z) => alt(x, z) - this.base, Math.max(8, n.tam / 20));
      if (geo) {
        const tela = await this.imagens.textura(this.area.proj, n.x, n.z, n.tam, n.tam <= 256 ? 512 : 256, this.ajuste);
        if (!this.vivo) return;
        n.original = this.criarTextura(tela);
        n.malha = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: n.original }));
        aplicarDetalhe(n.malha.material, this.anisotropia);
        n.malha.position.set(n.x + n.tam / 2, 0, n.z + n.tam / 2);
        n.malha.matrixAutoUpdate = false; n.malha.updateMatrix(); n.malha.visible = false;
        geo.computeBoundingSphere(); this.grupo.add(n.malha);
      }
      n.estado = 2; this.carregados.add(n);
    } catch (e) {
      n.estado = 0; n.falhou = performance.now(); this.aoErrar(e);
    } finally { this.pendentes--; }
  }

  pedir(n) {
    if (n.estado === 0 && this.pendentes < 6 && (!n.falhou || performance.now() - n.falhou > 5000)) this.carregar(n);
  }

  criarTextura(tela) {
    const t = new THREE.CanvasTexture(tela);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.anisotropia;
    /* libera a imagem da memória principal depois de enviada à placa de vídeo */
    t.onUpdate = () => { tela.width = tela.height = 1; t.onUpdate = null; };
    return t;
  }
  mostrar(n) {
    n.malha.material.map = this.ia.ligada && n.melhor ? n.melhor : n.original;
  }
  ligarIA(ligada) {
    this.ia.ligada = ligada;
    for (const n of this.carregados) if (n.malha) this.mostrar(n);
  }
  async melhorar(n) {
    const ia = this.ia;
    ia.ocupada = true;
    try {
      const tela = await this.imagens.texturaIA(this.area.proj, n.x, n.z, n.tam, 512, this.ajuste, ia.forca);
      if (this.vivo && n.malha) {
        n.melhor = this.criarTextura(tela); this.mostrar(n); ia.prontos++;
      }
    } catch (e) {
      ia.erro = e.message; this.aoErrar(e);
      if (e.message.startsWith('A IA') || e.message.startsWith('IA:')) ia.ligada = false;
      n.falhouIA = true;
    } finally { ia.ocupada = false; }
  }

  atualizar(pos) {
    this.quadro++;
    this.ia.fila.length = 0;
    for (const n of this.carregados) if (n.malha) n.malha.visible = false;
    this.visitar(this.raiz, pos);
    const prox = this.ia.ligada ? this.cobrir(pos) : null;
    if (this.ia.ligada && !this.ia.ocupada) {
      if (this.ia.fila.length) {
        /* o bloco visível mais próximo vem primeiro */
        const d = n => Math.hypot(n.x + n.tam / 2 - pos.x, n.z + n.tam / 2 - pos.z);
        this.melhorar(this.ia.fila.reduce((a, b) => d(a) <= d(b) ? a : b));
      } else if (prox) this.melhorar(prox);
    }
    if (this.carregados.size > this.maximo) this.limpar();
  }
  criarFilhos(n) {
    if (n.filhos) return;
    const m = n.tam / 2;
    n.filhos = [[0, 0], [m, 0], [0, m], [m, m]].map(([a, b]) => this.no(n.x + a, n.z + b, m))
      .filter(f => this.area.classificar(f.x, f.z, f.x + f.tam, f.z + f.tam));
  }
  /* Melhora a área inteira bloco por bloco (do mais perto para o mais longe), sem precisar de zoom. */
  cobrir(pos) {
    if (!this.cob) {
      const f = [], rec = n => { if (n.tam <= 256) { f.push(n); return; } this.criarFilhos(n); n.filhos.forEach(rec); };
      rec(this.raiz);
      const d = n => Math.hypot(n.x + n.tam / 2 - pos.x, n.z + n.tam / 2 - pos.z);
      this.cob = f.sort((a, b) => d(a) - d(b)).slice(0, 120);
    }
    let prox = null, faltam = 0, total = 0;
    for (const n of this.cob) {
      n.uso = this.quadro;
      if (n.falhouIA || (n.estado === 2 && !n.malha)) continue;
      total++;
      if (n.estado !== 2) { faltam++; this.pedir(n); continue; }
      if (!n.melhor) { faltam++; prox = prox || n; }
    }
    this.ia.total = total; this.ia.faltam = Math.max(faltam, this.ia.fila.length);
    return prox;
  }
  visitar(n, pos) {
    n.uso = this.quadro;
    if (n.estado !== 2) { this.pedir(n); return; }
    if (!n.malha) return;
    const dx = Math.max(n.x - pos.x, 0, pos.x - n.x - n.tam), dz = Math.max(n.z - pos.z, 0, pos.z - n.z - n.tam);
    const dy = Math.max(0, pos.y - n.malha.geometry.boundingSphere.center.y - n.tam / 4);
    if (n.tam > this.menor && Math.hypot(dx, dy, dz) < n.tam * this.k) {
      this.criarFilhos(n);
      /* só troca quando todos os filhos estão prontos: nunca aparecem buracos */
      let prontos = true;
      for (const f of n.filhos) { f.uso = this.quadro; if (f.estado !== 2) { prontos = false; this.pedir(f); } }
      if (prontos) { for (const f of n.filhos) this.visitar(f, pos); return; }
    }
    n.malha.visible = true;
    if (n.tam <= 256 && !n.melhor && !n.falhouIA) this.ia.fila.push(n);
  }
  limpar() {
    const velhos = [...this.carregados].filter(n => n !== this.raiz && n.uso < this.quadro - 30).sort((a, b) => a.uso - b.uso);
    for (const n of velhos.slice(0, this.carregados.size - this.maximo)) this.soltar(n);
  }
  soltar(n) {
    if (n.malha) {
      this.grupo.remove(n.malha); n.malha.geometry.dispose();
      n.original.dispose(); n.melhor?.dispose(); n.malha.material.dispose(); n.malha = null;
      n.original = n.melhor = null;
    }
    n.estado = 0; this.carregados.delete(n);
  }
  /* Altura do chão pela malha mais detalhada disponível sob o ponto. */
  altura(x, z) {
    const raio = this.raio || (this.raio = new THREE.Raycaster());
    let n = this.raiz, melhor = null;
    while (n && n.estado === 2 && n.malha) {
      melhor = n;
      n = n.filhos?.find(f => x >= f.x && x < f.x + f.tam && z >= f.z && z < f.z + f.tam);
    }
    if (!melhor) return null;
    const g = melhor.malha.geometry, p = g.attributes.position, ix = g.index;
    const lx = x - melhor.malha.position.x, lz = z - melhor.malha.position.z;
    for (let i = 0; i < ix.count; i += 3) {
      const a = ix.getX(i), b = ix.getX(i + 1), c = ix.getX(i + 2);
      const ax = p.getX(a), az = p.getZ(a), bx = p.getX(b), bz = p.getZ(b), cx = p.getX(c), cz = p.getZ(c);
      const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(d) < 1e-7) continue; /* ignora as abas verticais */
      const u = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / d, v = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / d;
      if (u >= -1e-4 && v >= -1e-4 && u + v <= 1.0001) return u * p.getY(a) + v * p.getY(b) + (1 - u - v) * p.getY(c);
    }
    return null;
  }
  descartar() { this.vivo = false; for (const n of [...this.carregados]) this.soltar(n); }
}
