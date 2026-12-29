/* Referências do mapa (cidades, bairros, picos, rios, ruas) vindas do OpenStreetMap.
   São apenas informação na tela: não entram nos arquivos exportados. */
import * as THREE from 'three';
import { relevo } from './fontes.js';

const SERVIDORES = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter'
];
/* prioridade (menor = mais importante) e distância máxima de exibição em metros */
const TIPOS = {
  city: [0, 1e9], town: [1, 150000], village: [2, 50000], suburb: [3, 15000], neighbourhood: [4, 8000],
  hamlet: [4, 10000], locality: [5, 6000], peak: [3, 20000], river: [5, 7000], road: [6, 1500]
};

function consulta(area) {
  const [x0, z0, x1, z1] = area.caixa;
  /* retângulo (sul, oeste, norte, leste) da área com uma folga em metros */
  const bb = folga => {
    const [s, o] = area.proj.paraGeo(x0 - folga, z1 + folga), [n, l] = area.proj.paraGeo(x1 + folga, z0 - folga);
    return `(${s.toFixed(5)},${o.toFixed(5)},${n.toFixed(5)},${l.toFixed(5)})`;
  };
  const maior = Math.max(x1 - x0, z1 - z0);
  let q = `[out:json][timeout:60];node["place"~"^(city|town)$"]["name"]${bb(40000)};out;`;
  if (maior < 80000) q += `node["place"="village"]["name"]${bb(12000)};out;`;
  if (maior < 30000)
    q += `(node["place"~"^(suburb|neighbourhood|hamlet|locality)$"]["name"]${bb(3000)};node["natural"="peak"]["name"]${bb(5000)};);out;` +
      `way["waterway"="river"]["name"]${bb(500)};out tags center 80;`;
  if (maior < 6000)
    q += `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)$"]["name"]${bb(0)};out tags center 250;`;
  return q;
}

export function interpretarRotulos(elementos, proj) {
  const vistos = new Map(), lista = [];
  for (const e of elementos) {
    const t = e.tags || {}, p = e.center || e;
    const tipo = t.place || (t.natural === 'peak' ? 'peak' : t.waterway ? 'river' : t.highway ? 'road' : null);
    if (!t.name || !TIPOS[tipo] || !Number.isFinite(p.lat)) continue;
    const [x, z] = proj.paraLocal(p.lat, p.lon);
    /* ruas e rios vêm em vários trechos: evita repetir o mesmo nome por perto */
    const repetidos = vistos.get(tipo + t.name) || [];
    if (repetidos.some(r => Math.hypot(r.x - x, r.z - z) < (tipo === 'river' ? 1500 : 350))) continue;
    const item = { nome: t.name, tipo, x, z, y: null, prioridade: TIPOS[tipo][0], alcance: TIPOS[tipo][1] };
    repetidos.push(item); vistos.set(tipo + t.name, repetidos); lista.push(item);
  }
  return lista.sort((a, b) => a.prioridade - b.prioridade);
}

export class Rotulos {
  constructor(caixa) { this.caixa = caixa; this.lista = []; this.visiveis = false; this.vetor = new THREE.Vector3(); this.versao = 0; }

  async carregar(area, base) {
    const versao = ++this.versao;
    this.limpar();
    let erro;
    for (const url of SERVIDORES) {
      const c = new AbortController(), t = setTimeout(() => c.abort(), 70000);
      try {
        const r = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: consulta(area) }), signal: c.signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j.remark && /error|timed out/i.test(j.remark)) throw new Error(j.remark);
        if (versao !== this.versao) return 0;
        const lista = interpretarRotulos(j.elements, area.proj);
        /* altura do terreno em cada nome, em pequenos grupos */
        for (let i = 0; i < lista.length; i += 8)
          await Promise.all(lista.slice(i, i + 8).map(async l => {
            try { l.y = (await relevo(area.proj, l.x - 1, l.z - 1, l.x + 1, l.z + 1, 60))(l.x, l.z) - base; }
            catch { l.y = 0; }
          }));
        if (versao !== this.versao) return 0;
        for (const l of lista) {
          l.el = document.createElement('span');
          l.el.className = 'rotulo ' + l.tipo;
          l.el.textContent = (l.tipo === 'peak' ? '▲ ' : '') + l.nome;
          l.el.style.display = 'none';
          this.caixa.appendChild(l.el);
        }
        this.lista = lista;
        return lista.length;
      } catch (e) { erro = e; }
      finally { clearTimeout(t); }
    }
    throw new Error('Não foi possível baixar os nomes do mapa: ' + erro.message);
  }
  limpar() { this.lista = []; this.caixa.replaceChildren(); }
  descartar() { this.versao++; this.limpar(); }

  /* Projeta os nomes na tela, escondendo os que se sobreporiam aos mais importantes. */
  desenhar(camera, mundo, largura, altura) {
    const ocupados = [];
    /* não cobre o painel do menu */
    const painel = document.getElementById('painel');
    if (painel && !painel.hidden) { const r = painel.getBoundingClientRect(); ocupados.push([r.left, r.top, r.right, r.bottom]); }
    let total = 0;
    for (const l of this.lista) {
      let mostrar = this.visiveis && total < 60;
      if (mostrar) {
        const chao = mundo.area.contem(l.x, l.z) ? mundo.altura(l.x, l.z) : null;
        const y = (chao ?? l.y) + (l.tipo === 'road' ? 3 : 15);
        const dist = Math.hypot(l.x - camera.position.x, y - camera.position.y, l.z - camera.position.z);
        const v = this.vetor.set(l.x, y, l.z).project(camera);
        mostrar = dist < l.alcance && v.z > -1 && v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
        if (mostrar) {
          const px = (v.x + 1) / 2 * largura, py = (1 - v.y) / 2 * altura;
          const w = l.el.textContent.length * (l.prioridade < 2 ? 9 : 7) + 12;
          const r = [px - w / 2, py - 20, px + w / 2, py];
          mostrar = !ocupados.some(o => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1]);
          if (mostrar) { ocupados.push(r); total++; l.el.style.transform = `translate(${px}px,${py}px) translate(-50%,-100%)`; }
        }
      }
      const d = mostrar ? '' : 'none';
      if (l.el.style.display !== d) l.el.style.display = d;
    }
  }
  /* Cidade ou vila mais próxima, com distância e direção. */
  referencia(x, z) {
    let melhor = null, d = Infinity;
    for (const l of this.lista) {
      if (l.prioridade > 2) continue;
      const v = Math.hypot(l.x - x, l.z - z);
      if (v < d) { d = v; melhor = l; }
    }
    if (!melhor) return '';
    const rumo = (Math.atan2(melhor.x - x, z - melhor.z) * 180 / Math.PI + 360) % 360;
    const nomes = ['N', 'NE', 'L', 'SE', 'S', 'SO', 'O', 'NO'];
    return `${melhor.nome}: ${(d / 1000).toFixed(1)} km a ${nomes[Math.round(rumo / 45) % 8]}`;
  }
}
