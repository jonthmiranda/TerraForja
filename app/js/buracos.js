/* Conserta buracos e espinhos do relevo (pontos sem dado na fonte de altitude, comuns no litoral) direto na malha,
   ainda no gerador: assim o modelo já sai certo, no mapa, no visualizador, na simulação e em qualquer exportação.
   Um ponto é suspeito se foge muito da mediana da vizinhança (em duas escalas). Os suspeitos e os vizinhos já fora do normal
   são refeitos pela média dos vizinhos bons, de fora para dentro. `ehAgua(u, v)` (opcional) poupa a água, que é plana de propósito. */
export function repararBuracosGeo(geo, ehAgua = null) {
  const p = geo.attributes.position, idx = geo.index, uv = geo.attributes.uv; if (!idx || p.count < 64) return 0;
  const nv = p.count; let mnx = 1e18, mxx = -1e18, mnz = 1e18, mxz = -1e18, fin = 0, somaY = 0;
  for (let i = 0; i < nv; i++) { const x = p.getX(i), z = p.getZ(i), y = p.getY(i); if (x < mnx) mnx = x; if (x > mxx) mxx = x; if (z < mnz) mnz = z; if (z > mxz) mxz = z; if (Number.isFinite(y)) { fin++; somaY += y; } }
  if (!fin) return 0;
  const bb = { min: { x: mnx, z: mnz } }, sx = mxx - mnx, sz = mxz - mnz;
  const esp = Math.sqrt(sx * sz / nv), flag = new Uint8Array(nv), medV = new Float32Array(nv).fill(NaN);
  let nf = 0;
  for (let i = 0; i < nv; i++) if (!Number.isFinite(p.getY(i))) { flag[i] = 1; nf++; }       /* sem dado de altitude: vira buraco a preencher */
  for (const esc of [6, 18]) {
    const cc = Math.max(esp * esc, 4 * esc / 6), W = Math.ceil(sx / cc) + 1, H = Math.ceil(sz / cc) + 1, cel = new Array(W * H), cid = new Int32Array(nv);
    for (let i = 0; i < nv; i++) { const k = Math.min(W * H - 1, Math.max(0, Math.floor((p.getZ(i) - bb.min.z) / cc))) * W + Math.min(W - 1, Math.max(0, Math.floor((p.getX(i) - bb.min.x) / cc))); cid[i] = k; if (Number.isFinite(p.getY(i))) (cel[k] ||= []).push(p.getY(i)); }
    const med = new Float32Array(W * H).fill(NaN), spr = new Float32Array(W * H);
    cel.forEach((a, k) => { if (!a || a.length < 6) return; a.sort((u, v) => u - v); med[k] = a[a.length >> 1]; spr[k] = a[Math.floor(a.length * .65)] - a[Math.floor(a.length * .35)]; });
    for (let i = 0; i < nv; i++) {
      const k = cid[i]; if (Number.isNaN(med[k]) || flag[i]) continue;
      if (ehAgua && uv && ehAgua(uv.getX(i), uv.getY(i))) continue;
      const dv = p.getY(i) - med[k];
      if (Math.abs(dv) > Math.max(3.5, 2.5 * spr[k])) { flag[i] = 1; nf++; medV[i] = med[k]; }
    }
  }
  if (!nf) return 0;
  if (nf > nv * .6) return 0;
  const adj = Array.from({ length: nv }, () => []);
  for (let t = 0; t < idx.count; t += 3) { const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2); adj[a].push(b, c); adj[b].push(a, c); adj[c].push(a, b); }
  const extra = [];
  for (let i = 0; i < nv; i++) if (flag[i] && !Number.isNaN(medV[i])) for (const q of adj[i]) if (!flag[q] && Math.abs(p.getY(q) - medV[i]) > 1.5) extra.push(q);
  for (const q of extra) if (!flag[q]) { flag[q] = 1; nf++; }
  const pend = flag.slice();
  for (let it = 0; it < 80; it++) {
    const res = [];
    for (let i = 0; i < nv; i++) { if (!pend[i]) continue; let s = 0, c = 0; for (const q of adj[i]) if (!pend[q]) { s += p.getY(q); c++; } if (c) res.push([i, s / c]); }
    if (!res.length) break;
    for (const [i, y] of res) { p.setY(i, y); } for (const [i] of res) pend[i] = 0;
  }
  for (let i = 0; i < nv; i++) if (pend[i]) p.setY(i, Number.isNaN(medV[i]) ? somaY / fin : medV[i]);
  p.needsUpdate = true; geo.computeVertexNormals(); geo.computeBoundingBox(); geo.computeBoundingSphere();
  return nf;
}
