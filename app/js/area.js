/* Polígono da área, em metros locais: testes e recorte exato das bordas. */
import * as THREE from 'three';
import { projecao } from './geo.js';

export function dentro(x, z, a) {
  let d = false;
  for (let i = 0, j = a.length - 1; i < a.length; j = i++)
    if ((a[i][1] > z) !== (a[j][1] > z) &&
      x < (a[j][0] - a[i][0]) * (z - a[i][1]) / (a[j][1] - a[i][1]) + a[i][0]) d = !d;
  return d;
}
export function areaAnel(a) {
  let s = 0;
  for (let i = 0, j = a.length - 1; i < a.length; j = i++) s += a[j][0] * a[i][1] - a[i][0] * a[j][1];
  return s / 2;
}
function cruzam(a, b, c, d) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
export function autoIntersecta(a) {
  for (let i = 0; i < a.length; i++)
    for (let j = i + 2; j < a.length; j++)
      if (cruzam(a[i], a[(i + 1) % a.length], a[j], a[(j + 1) % a.length])) return true;
  return false;
}

/* Recorte de Sutherland-Hodgman contra um polígono convexo (orientação positiva). */
function recortar(sujeito, convexo) {
  let s = sujeito;
  for (let i = 0; i < convexo.length && s.length; i++) {
    const a = convexo[i], b = convexo[(i + 1) % convexo.length];
    const lado = p => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const r = [];
    for (let k = 0; k < s.length; k++) {
      const p = s[k], q = s[(k + 1) % s.length], dp = lado(p), dq = lado(q);
      if (dp >= 0) r.push(p);
      if ((dp >= 0) !== (dq >= 0)) {
        const t = dp / (dp - dq);
        r.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
    s = r;
  }
  return s;
}

export class Area {
  /* vertices: lista de [lat, lon] */
  constructor(vertices) {
    const lats = vertices.map(v => v[0]), lons = vertices.map(v => v[1]);
    this.vertices = vertices;
    this.proj = projecao((Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lons) + Math.max(...lons)) / 2);
    /* arestas longas são subdivididas para acompanhar as linhas desenhadas no mapa */
    const anel = [];
    vertices.forEach((a, i) => {
      const b = vertices[(i + 1) % vertices.length];
      const p = this.proj.paraLocal(...a), q = this.proj.paraLocal(...b);
      const k = Math.max(1, Math.min(64, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 5000)));
      for (let j = 0; j < k; j++) anel.push(this.proj.paraLocal(a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k));
    });
    this.anel = anel;
    const xs = anel.map(p => p[0]), zs = anel.map(p => p[1]);
    this.caixa = [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
    this.m2 = Math.abs(areaAnel(anel));
  }
  contem(x, z) { return dentro(x, z, this.anel); }
  /* 0 = retângulo fora da área, 1 = todo dentro, 2 = cortado pela borda */
  classificar(x0, z0, x1, z1) {
    const c = this.caixa;
    if (x1 <= c[0] || x0 >= c[2] || z1 <= c[1] || z0 >= c[3]) return 0;
    const q = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], a = this.anel;
    for (let i = 0; i < a.length; i++) {
      const p = a[i], r = a[(i + 1) % a.length];
      if (p[0] > x0 && p[0] < x1 && p[1] > z0 && p[1] < z1) return 2;
      for (let k = 0; k < 4; k++) if (cruzam(p, r, q[k], q[(k + 1) % 4])) return 2;
    }
    return this.contem((x0 + x1) / 2 + 1e-4, (z0 + z1) / 2 + 1.3e-4) ? 1 : 0;
  }

  /* Malha de um quadrado do terreno, recortada na área.
     altura(x,z) fornece o relevo. UV 0..1 cobre o quadrado inteiro. */
  malha(x0, z0, tam, celulas, altura, saia = 0) {
    if (!this.classificar(x0, z0, x0 + tam, z0 + tam)) return null;
    const p = tam / celulas, n = celulas + 1, h = new Float64Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) h[j * n + i] = altura(x0 + i * p, z0 + j * p);
    /* pontos sem dado de altitude (NaN) viram a média dos vizinhos, de fora para dentro; sem isso somem triângulos */
    for (let it = 0; it < n; it++) {
      let falta = 0, feitos = 0; const novo = Float64Array.from(h);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        if (Number.isFinite(h[j * n + i])) continue; falta++;
        let sm = 0, c = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const ii = i + di, jj = j + dj; if (ii >= 0 && jj >= 0 && ii < n && jj < n && Number.isFinite(h[jj * n + ii])) { sm += h[jj * n + ii]; c++; } }
        if (c) { novo[j * n + i] = sm / c; feitos++; }
      }
      h.set(novo); if (!falta || !feitos) break;
    }
    for (let i = 0; i < n * n; i++) if (!Number.isFinite(h[i])) h[i] = 0;
    /* tira "estalactites": pontos isolados muito fora do entorno voltam à altura dos vizinhos */
    for (const raio of [1, 2, 1]) {
      const novo = Float64Array.from(h), viz = [];
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        viz.length = 0;
        for (let dj = -raio; dj <= raio; dj++) for (let di = -raio; di <= raio; di++) {
          if ((!di && !dj) || Math.max(Math.abs(di), Math.abs(dj)) !== raio) continue;
          const ii = i + di, jj = j + dj;
          if (ii >= 0 && jj >= 0 && ii < n && jj < n) viz.push(h[jj * n + ii]);
        }
        if (viz.length < 3) continue;
        viz.sort((u, v) => u - v);
        const med = viz[viz.length >> 1], v = h[j * n + i];
        if (Math.abs(v - med) > Math.max(1.5, 1.2 * (viz[viz.length - 1] - viz[0]))) novo[j * n + i] = med;
      }
      h.set(novo);
    }
    const pos = [], uv = [], ind = [], mapa = new Map();
    const cx = x0 + tam / 2, cz = z0 + tam / 2;
    const vert = (x, y, z) => {
      const k = Math.round((x - x0) * 1000) + ',' + Math.round((z - z0) * 1000);
      let v = mapa.get(k);
      if (v === undefined) {
        v = pos.length / 3; mapa.set(k, v);
        pos.push(x - cx, y, z - cz); uv.push((x - x0) / tam, 1 - (z - z0) / tam);
      }
      return v;
    };
    for (let j = 0; j < celulas; j++)
      for (let i = 0; i < celulas; i++) {
        const xa = x0 + i * p, za = z0 + j * p, xb = xa + p, zb = za + p, k = j * n + i;
        const tipo = this.classificar(xa, za, xb, zb);
        if (!tipo) continue;
        const A = [xa, za, h[k]], B = [xb, za, h[k + 1]], C = [xa, zb, h[k + n]], D = [xb, zb, h[k + n + 1]];
        for (const t of [[A, C, B], [B, C, D]]) {
          if (tipo === 1) { ind.push(...t.map(v => vert(v[0], v[2], v[1]))); continue; }
          const tri = t.map(v => [v[0], v[1]]);
          if (areaAnel(tri) < 0) tri.reverse();
          const corte = recortar(this.anel, tri);
          if (corte.length < 3 || Math.abs(areaAnel(corte)) < 1e-6) continue;
          /* altura no plano do triângulo original */
          const [a, b, c] = t, den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
          const ids = corte.map(([x, z]) => {
            const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (z - c[1])) / den;
            const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (z - c[1])) / den;
            return vert(x, u * a[2] + v * b[2] + (1 - u - v) * c[2], z);
          });
          for (const [i1, i2, i3] of THREE.ShapeUtils.triangulateShape(corte.map(q => new THREE.Vector2(...q)), [])) {
            const [P, Q, S] = [corte[i1], corte[i2], corte[i3]];
            const cima = (Q[0] - P[0]) * (S[1] - P[1]) - (Q[1] - P[1]) * (S[0] - P[0]) < 0;
            ind.push(ids[i1], ids[cima ? i2 : i3], ids[cima ? i3 : i2]);
          }
        }
      }
    if (!ind.length) return null;
    if (saia) {
      /* abas verticais nas laterais escondem frestas entre níveis de detalhe */
      const lados = [i => [x0 + i * p, z0, h[i]], i => [x0 + i * p, z0 + tam, h[celulas * n + i]],
        i => [x0, z0 + i * p, h[i * n]], i => [x0 + tam, z0 + i * p, h[i * n + celulas]]];
      for (const f of lados)
        for (let i = 0; i < celulas; i++) {
          const a = f(i), b = f(i + 1);
          if (!this.contem((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) continue;
          const v = [a, b].map(q => vert(q[0], q[2], q[1]));
          const w = [a, b].map(q => {
            const id = pos.length / 3;
            pos.push(q[0] - cx, q[2] - saia, q[1] - cz); uv.push((q[0] - x0) / tam, 1 - (q[1] - z0) / tam);
            return id;
          });
          ind.push(v[0], v[1], w[1], v[0], w[1], w[0], v[1], v[0], w[0], v[1], w[0], w[1]);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(ind);
    return g;
  }
}

/* Lê o maior polígono de um GeoJSON ou KML. */
export function importarArea(texto) {
  let aneis = [];
  if (texto.trim().startsWith('<')) {
    const doc = new DOMParser().parseFromString(texto, 'text/xml');
    for (const pol of doc.getElementsByTagName('Polygon')) {
      const c = pol.getElementsByTagName('outerBoundaryIs')[0]?.getElementsByTagName('coordinates')[0];
      if (c) aneis.push(c.textContent.trim().split(/\s+/).map(s => s.split(',').map(Number)).map(([lon, lat]) => [lat, lon]));
    }
  } else {
    const andar = o => {
      if (!o) return;
      if (o.type === 'FeatureCollection') o.features.forEach(andar);
      else if (o.type === 'Feature') andar(o.geometry);
      else if (o.type === 'Polygon') aneis.push(o.coordinates[0].map(([lon, lat]) => [lat, lon]));
      else if (o.type === 'MultiPolygon') o.coordinates.forEach(p => aneis.push(p[0].map(([lon, lat]) => [lat, lon])));
    };
    andar(JSON.parse(texto));
  }
  aneis = aneis.map(a => {
    const f = a[0], l = a[a.length - 1];
    return a.length > 1 && f[0] === l[0] && f[1] === l[1] ? a.slice(0, -1) : a;
  }).filter(a => a.length >= 3 && a.every(p => p.every(Number.isFinite)));
  if (!aneis.length) throw new Error('Nenhum polígono encontrado no arquivo.');
  return aneis.sort((a, b) => Math.abs(areaAnel(b)) - Math.abs(areaAnel(a)))[0];
}
