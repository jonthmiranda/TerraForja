/* Desenha a cena do pacote (cena_*.json + uso_*.png) por cima do terreno, tudo com pouquíssima geometria:
   - prédios: um único mesh por bloco, com telhado de duas águas nas casas pequenas;
   - ruas, rodovias, trilhas, ferrovias: faixas coladas no relevo (ponte = tabuleiro reto + muretas + pilares);
   - árvores/arbustos: instanciados só num raio ao redor de quem olha, seguindo a máscara de uso do solo;
   - plantação e grama: desenhadas no próprio chão (shader), sem geometria.
   Nada aqui é colocado à mão: tudo nasce dos dados do mapa. */
export function criarCena3D(C) {
  var THREE = C.THREE, world = C.world, state = C.state, R = { on: true, arv: true, raio: 300, dens: 1, sombra: true, relRaio: 44, relMax: 6000 };
  var cidade = [], flor = { grupo: null, cx: 1e9, cz: 1e9, n: 0 }, ocup = new Map(), ocupAlvo = 2;
  var hash = function (x, y, z) { var n = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719) * 43758.5453; return n - Math.floor(n); };
  var cor = function (hex, pad) {
    if (hex) { try { var c = new THREE.Color(hex); return [c.r, c.g, c.b]; } catch (e) { /* cor inválida: usa a padrão */ } }
    return pad;
  };
  var PAREDES = [[0.90, 0.86, 0.78], [0.93, 0.92, 0.88], [0.84, 0.80, 0.72], [0.78, 0.74, 0.68], [0.88, 0.80, 0.66], [0.72, 0.76, 0.80], [0.82, 0.62, 0.52]];
  var TELHADOS = [[0.62, 0.30, 0.22], [0.55, 0.26, 0.20], [0.40, 0.38, 0.38], [0.58, 0.34, 0.24], [0.33, 0.36, 0.40]];

  /* ---------- geometria ---------- */
  function Acum() { this.p = []; this.c = []; this.i = []; }
  Acum.prototype.v = function (x, y, z, c) { this.p.push(x, y, z); this.c.push(c[0], c[1], c[2]); return this.p.length / 3 - 1; };
  Acum.prototype.tri = function (a, b, c) { this.i.push(a, b, c); };
  Acum.prototype.quad = function (a, b, c, d) { this.i.push(a, b, c, a, c, d); };
  Acum.prototype.caixa = function (cx, y0, cz, sx, sy, sz, c) {
    var h = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(function (o) { return [cx + o[0] * sx / 2, cz + o[1] * sz / 2]; }), lo = h.map(function (o) { return this.v(o[0], y0, o[1], c); }, this), hi = h.map(function (o) { return this.v(o[0], y0 + sy, o[1], c.map(function (v) { return Math.min(1, v * 1.15); })); }, this);
    for (var m = 0; m < 4; m++) { var m2 = (m + 1) % 4; this.quad(lo[m], lo[m2], hi[m2], hi[m]); this.quad(lo[m2], lo[m], hi[m], hi[m2]); }
    var t = [hi[0], hi[1], hi[2], hi[3]]; this.quad(t[0], t[1], t[2], t[3]); this.quad(t[3], t[2], t[1], t[0]);
  };
  Acum.prototype.geo = function () {
    if (!this.i.length) return null;
    var g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i); g.computeVertexNormals(); C.edFlex(g, 'casa'); return g;
  };
  /* uma geometria única vira InstancedMesh de 1 instância (reaproveita o material do mapa: vento, neve, neblina) */
  function malha(g, sombra) {
    var im = new THREE.InstancedMesh(g, C.matEd('casa'), 1); im.setMatrixAt(0, new THREE.Matrix4()); im.setColorAt(0, new THREE.Color(1, 1, 1));
    im.computeBoundingSphere(); im.frustumCulled = true; im.userData.sombra = !!sombra; return im;
  }
  var area2 = function (p) { var s = 0; for (var i = 0; i < p.length; i++) { var a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };

  function altura(x, z) { var t = C.terrainAt(x, z); return t ? t.h : null; }

  /* ---------- prédios ---------- */
  function predios(ac, lista, cx, cz, simples, luzJ) {
    lista.forEach(function (b, bi) {
      var n = b.p.length / 2, pts = [], i, hmin = 1e9, hsum = 0, hn = 0;
      for (i = 0; i < n; i++) {
        var x = cx + b.p[i * 2] / 10, z = cz + b.p[i * 2 + 1] / 10, h = altura(x, z);
        pts.push([x, z]); if (h !== null) { hmin = Math.min(hmin, h); hsum += h; hn++; }
      }
      if (!hn) return;
      var piso = hsum / hn, base = hmin - 0.6, topo = piso + b.h, ar = Math.abs(area2(pts));
      var pareda = cor(b.c, PAREDES[Math.floor(hash(pts[0][0], pts[0][1], 1) * PAREDES.length)]);
      var telha = cor(b.rc, TELHADOS[Math.floor(hash(pts[0][0], pts[0][1], 2) * TELHADOS.length)]);
      var duas = (b.r === 'gabled' || b.r === 'hipped' || b.r === 'half-hipped' || (!b.r && ar < 420 && (!b.t || /^(house|detached|residential|semidetached_house|terrace|yes|hut|farm|cabin|bungalow)$/.test(b.t)))) && n === 4 && b.h < 14 && !simples;
      var quatro = n >= 5 && !duas && !simples && b.r !== 'flat' && ar < 380 && b.h < 12 && (!b.t || /^(house|detached|residential|yes|hut|farm)$/.test(b.t));
      var alt = duas ? Math.min(3.4, Math.sqrt(ar) * 0.22) : 0, topoParede = topo - alt;
      var sombra = [pareda[0] * 0.82, pareda[1] * 0.82, pareda[2] * 0.82];
      for (i = 0; i < n; i++) {                      /* paredes */
        var a = pts[i], c2 = pts[(i + 1) % n];
        var a0 = ac.v(a[0], base, a[1], sombra), a1 = ac.v(a[0], topoParede, a[1], pareda), b0 = ac.v(c2[0], base, c2[1], sombra), b1 = ac.v(c2[0], topoParede, c2[1], pareda);
        ac.quad(a0, b0, b1, a1);
      }
      if (!simples && b.h >= 2.5) {                  /* janelas e porta: quadradinhos escuros colados na parede */
        var andares = Math.max(1, Math.round(b.h / 3.1)), vidro = [0.10, 0.14, 0.2], porta = [0.28, 0.16, 0.09], portaFeita = false;
        for (i = 0; i < n; i++) {
          var A = pts[i], B2 = pts[(i + 1) % n], ex = B2[0] - A[0], ez = B2[1] - A[1], L = Math.hypot(ex, ez); if (L < 3) continue;
          var ux = ex / L, uz = ez / L, nx2 = uz * 0.04, nz2 = -ux * 0.04, nj = Math.max(1, Math.floor(L / 3.2)), yb = piso + 0.1;
          for (var jn = 0; jn < nj; jn++) {
            var s0 = (jn + 0.5) / nj * L, doorHere = !portaFeita && andares >= 1 && jn === 0 && L >= 4;
            for (var an = 0; an < andares; an++) {
              var w2 = 0.5, y0 = yb + (an === 0 && doorHere ? 0 : 1.0 + an * 3.1), y1 = an === 0 && doorHere ? yb + 2.0 : y0 + 1.15, col = an === 0 && doorHere ? porta : vidro;
              if (y1 > topoParede - 0.2) continue; if (an === 0 && doorHere) w2 = 0.5;
              var q0 = ac.v(A[0] + ux * (s0 - w2) + nx2, y0, A[1] + uz * (s0 - w2) + nz2, col), q1 = ac.v(A[0] + ux * (s0 + w2) + nx2, y0, A[1] + uz * (s0 + w2) + nz2, col), q2 = ac.v(A[0] + ux * (s0 + w2) + nx2, y1, A[1] + uz * (s0 + w2) + nz2, col), q3 = ac.v(A[0] + ux * (s0 - w2) + nx2, y1, A[1] + uz * (s0 - w2) + nz2, col);
              ac.quad(q0, q1, q2, q3); ac.quad(q3, q2, q1, q0);
              if (luzJ && col !== porta && luzJ.length < 9000 && hash(A[0] * 7 + an, A[1] * 3 + jn, 9) < 0.45) luzJ.push([A[0] + ux * s0 + nx2 * 1.5, (y0 + y1) / 2, A[1] + uz * s0 + nz2 * 1.5]);
            }
            if (doorHere) portaFeita = true;
          }
        }
      }
      if (duas) {                                    /* telhado de duas águas ao longo do lado maior */
        var l0 = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]), l1 = Math.hypot(pts[2][0] - pts[1][0], pts[2][1] - pts[1][1]);
        var m = l0 >= l1 ? [[(pts[1][0] + pts[2][0]) / 2, (pts[1][1] + pts[2][1]) / 2], [(pts[3][0] + pts[0][0]) / 2, (pts[3][1] + pts[0][1]) / 2], [0, 1, 2, 3]] :
          [[(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2], [(pts[2][0] + pts[3][0]) / 2, (pts[2][1] + pts[3][1]) / 2], [3, 0, 1, 2]];
        var o = m[2], beiral = 0.5, ex = (m[1][0] - m[0][0]), ez = (m[1][1] - m[0][1]), el = Math.hypot(ex, ez) || 1;
        var r0 = ac.v(m[0][0] - ex / el * beiral, topo, m[0][1] - ez / el * beiral, telha), r1 = ac.v(m[1][0] + ex / el * beiral, topo, m[1][1] + ez / el * beiral, telha);
        var q = o.map(function (k, j) { return ac.v(pts[k][0], topoParede, pts[k][1], j < 2 ? telha : telha.map(function (t) { return t * 0.88; })); });
        ac.quad(q[0], r0, r1, q[1]); ac.quad(q[3], q[2], r1, r0);
        var t0 = ac.v(pts[o[0]][0], topoParede, pts[o[0]][1], pareda), t1 = ac.v(pts[o[3]][0], topoParede, pts[o[3]][1], pareda), t2 = ac.v(m[0][0], topo, m[0][1], pareda);
        ac.tri(t0, t1, t2); var u0 = ac.v(pts[o[1]][0], topoParede, pts[o[1]][1], pareda), u1 = ac.v(pts[o[2]][0], topoParede, pts[o[2]][1], pareda), u2 = ac.v(m[1][0], topo, m[1][1], pareda);
        ac.tri(u1, u0, u2);
      } else if (quatro) {                           /* telhado de várias águas: cumeeira no centro */
        var gx = 0, gz = 0; pts.forEach(function (p) { gx += p[0]; gz += p[1]; }); gx /= n; gz /= n;
        var ap = Math.min(2.6, Math.sqrt(ar) * 0.18), tp = ac.v(gx, topo + ap * 0.0 + ap, gz, telha), rv = pts.map(function (p, j) { return ac.v(p[0] + (p[0] - gx) * 0.04, topo, p[1] + (p[1] - gz) * 0.04, j % 2 ? telha : telha.map(function (t) { return t * 0.9; })); });
        for (var j = 0; j < n; j++) { ac.tri(rv[j], rv[(j + 1) % n], tp); ac.tri(rv[(j + 1) % n], rv[j], tp); }
      } else {                                       /* laje plana, triangulada */
        var tri = THREE.ShapeUtils.triangulateShape(pts.map(function (p) { return new THREE.Vector2(p[0], p[1]); }), []);
        var rc = [telha[0] * 0.8 + 0.1, telha[1] * 0.8 + 0.1, telha[2] * 0.8 + 0.1], ids = pts.map(function (p) { return ac.v(p[0], topo, p[1], rc); });
        tri.forEach(function (t) { var A = pts[t[0]], B = pts[t[1]], D = pts[t[2]]; ((B[0] - A[0]) * (D[1] - A[1]) - (B[1] - A[1]) * (D[0] - A[0])) > 0 ? ac.tri(ids[t[0]], ids[t[1]], ids[t[2]]) : ac.tri(ids[t[0]], ids[t[2]], ids[t[1]]); });
      }
    });
  }

  /* ---------- ruas e pontes ---------- */
  var COR_VIA = { r: [0.42, 0.42, 0.44], p: [0.62, 0.56, 0.44], t: [0.50, 0.40, 0.28], f: [0.30, 0.28, 0.26] };
  function reamostra(pts, passo) {
    var out = [pts[0]];
    for (var i = 1; i < pts.length; i++) {
      var a = pts[i - 1], b = pts[i], d = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.max(1, Math.ceil(d / passo));
      for (var j = 1; j <= k; j++) out.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]);
    }
    return out;
  }
  function fita(ac, pts, ys, w, c, c2) {
    var n = pts.length, ant = null;
    for (var i = 0; i < n; i++) {
      var a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l * w / 2, nz = dx / l * w / 2;
      var cc = c2 && i % 2 ? c2 : c, e = ac.v(pts[i][0] + nx, ys[i], pts[i][1] + nz, cc), d = ac.v(pts[i][0] - nx, ys[i], pts[i][1] - nz, cc);
      if (ant) ac.quad(ant[0], ant[1], d, e), ac.quad(ant[1], ant[0], e, d);
      ant = [e, d];
    }
  }
  function fitaSolo(ac, pts, w, c) {
    var n = pts.length, ant = null;
    for (var i = 0; i < n; i++) {
      var a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l * w / 2, nz = dx / l * w / 2;
      var hc = altura(pts[i][0], pts[i][1]), h1 = altura(pts[i][0] + nx, pts[i][1] + nz), h2 = altura(pts[i][0] - nx, pts[i][1] - nz); if (hc === null) hc = 0;
      var e = ac.v(pts[i][0] + nx, Math.max(h1 === null ? hc : h1, hc - 0.05) + 0.14, pts[i][1] + nz, c), d = ac.v(pts[i][0] - nx, Math.max(h2 === null ? hc : h2, hc - 0.05) + 0.14, pts[i][1] - nz, c);
      if (ant) ac.quad(ant[0], ant[1], d, e), ac.quad(ant[1], ant[0], e, d);
      ant = [e, d];
    }
  }
  function vias(ac, lista, cx, cz, simples, col, luzes) {
    lista.forEach(function (v) {
      var P = []; for (var i = 0; i < v.p.length; i += 2) P.push([cx + v.p[i] / 10, cz + v.p[i + 1] / 10]);
      if (P.length < 2) return;
      var pts = reamostra(P, v.br ? 10 : simples ? 12 : 2), ys = [], ok = true, c = COR_VIA[v.c] || COR_VIA.r;
      pts.forEach(function (p) { var h = altura(p[0], p[1]); if (h === null) ok = false; ys.push(h); });
      if (!ok) { pts = pts.filter(function (p, k) { return ys[k] !== null; }); ys = ys.filter(function (h) { return h !== null; }); if (pts.length < 2) return; }
      if (v.br) {                                                          /* ponte: reta entre as cabeceiras, sempre acima do chão */
        var y0 = ys[0] + 0.3, y1 = ys[ys.length - 1] + 0.3, L = Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) || 1, acc = 0, dk = [];
        pts.forEach(function (p, k) { if (k) acc += Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]); var t = acc / Math.max(1e-3, ptsLen(pts)); dk.push(y0 + (y1 - y0) * t); });
        var yd = dk.map(function (y, k) { return Math.max(y, ys[k] + 0.3); }), esp = 0.7, W = Math.max(v.w, 4);
        if (col) for (var kb = 1; kb < pts.length; kb++) col.push([pts[kb - 1][0], pts[kb - 1][1], pts[kb][0], pts[kb][1], W / 2, yd[kb - 1], yd[kb]]);
        fita(ac, pts, yd, W, c); fita(ac, pts, yd.map(function (y) { return y - esp; }), W, [0.55, 0.55, 0.55]);
        [-1, 1].forEach(function (lado) {                                  /* mureta */
          var anter = null;
          pts.forEach(function (p, k) {
            var a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, X = p[0] - dz / l * (W / 2) * lado, Z = p[1] + dx / l * (W / 2) * lado;
            var lo = ac.v(X, yd[k], Z, [0.62, 0.62, 0.6]), hi = ac.v(X, yd[k] + 0.9, Z, [0.7, 0.7, 0.68]);
            if (anter) { ac.quad(anter[0], lo, hi, anter[1]); ac.quad(lo, anter[0], anter[1], hi); }
            anter = [lo, hi];
          });
        });
        var passo = 18, prox = passo / 2; acc = 0;                         /* pilares */
        pts.forEach(function (p, k) {
          if (k) acc += Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]);
          if (acc < prox || k === 0 || k === pts.length - 1) return; prox += passo;
          var gnd = ys[k], topo = yd[k] - esp; if (topo - gnd < 1.5) return;
          var s = 0.7, a = pts[Math.max(0, k - 1)], b = pts[Math.min(pts.length - 1, k + 1)], ang = Math.atan2(b[1] - a[1], b[0] - a[0]), ca = Math.cos(ang), sa = Math.sin(ang), hw = W * 0.32, cc2 = [0.6, 0.6, 0.58];
          var q = [[-s, -hw], [s, -hw], [s, hw], [-s, hw]].map(function (o) { return [p[0] + o[0] * ca - o[1] * sa, p[1] + o[0] * sa + o[1] * ca]; });
          var lo = q.map(function (o) { return ac.v(o[0], gnd - 0.5, o[1], cc2); }), hi = q.map(function (o) { return ac.v(o[0], topo, o[1], cc2); });
          for (var m = 0; m < 4; m++) { var m2 = (m + 1) % 4; ac.quad(lo[m], lo[m2], hi[m2], hi[m]); ac.quad(lo[m2], lo[m], hi[m], hi[m2]); }
        });
        return;
      }
      /* a rua cola no chão: cada ponto da borda usa a altura do terreno ali (o gerador já aplaina o leito da rua no relevo) */
      var y = ys.map(function (h) { return h + 0.1; });
      if (v.c === 'f') { fita(ac, pts, y, v.w * 0.9, c); return; }
      if (col) for (var kc = 1; kc < pts.length; kc++) col.push([pts[kc - 1][0], pts[kc - 1][1], pts[kc][0], pts[kc][1], v.w / 2 + 0.3, 0, 0]);
      fitaSolo(ac, pts, v.w, c);
      if (v.c === 'r' && v.w >= 7 && !simples) {                           /* postes de luz, um a cada ~45 m, alternando os lados */
        var ac2 = 0, prox2 = 22, lado = 1;
        for (var k = 1; k < pts.length - 1; k++) {
          ac2 += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); if (ac2 < prox2) continue; prox2 += 45; lado = -lado;
          var a = pts[k - 1], b = pts[k + 1], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1, ox = -dz / l * (v.w / 2 + 1.1) * lado, oz = dx / l * (v.w / 2 + 1.1) * lado;
          if (luzes) luzes.push([pts[k][0] + ox - ox / (v.w / 2 + 1.1) * 0.5, y[k] + 5.35, pts[k][1] + oz - oz / (v.w / 2 + 1.1) * 0.5]);
          ac.caixa(pts[k][0] + ox, y[k] - 0.1, pts[k][1] + oz, 0.14, 5.6, 0.14, [0.38, 0.4, 0.42]); ac.caixa(pts[k][0] + ox - ox / (v.w / 2 + 1.1) * 0.5, y[k] + 5.4, pts[k][1] + oz - oz / (v.w / 2 + 1.1) * 0.5, 0.9, 0.12, 0.3, [0.5, 0.5, 0.52]);
        }
      }
      if (v.c === 'r' && v.w >= 7 && !simples) {                           /* faixa central tracejada */
        var t2 = [], y2 = []; pts.forEach(function (p, k) { t2.push(p); y2.push(y[k] + 0.04); });
        fita(ac, t2, y2, 0.22, [0.92, 0.88, 0.62], [0.42, 0.42, 0.44]);
      }
    });
  }
  var VIAG = new Map(), VK = 16;
  function registrarVias(col) {
    col.forEach(function (s) {
      var x0 = Math.min(s[0], s[2]) - s[4], x1 = Math.max(s[0], s[2]) + s[4], z0 = Math.min(s[1], s[3]) - s[4], z1 = Math.max(s[1], s[3]) + s[4];
      for (var i = Math.floor(x0 / VK); i <= Math.floor(x1 / VK); i++) for (var j = Math.floor(z0 / VK); j <= Math.floor(z1 / VK); j++) { var k = i + ',' + j, a = VIAG.get(k); if (!a) VIAG.set(k, a = []); a.push(s); }
    });
  }
  /* sobre uma rua? devolve {dy} para rua comum (sobe um palmo, igual à faixa desenhada) ou {y} para tabuleiro de ponte */
  function viaAt(x, z, yAtual) {
    var a = VIAG.get(Math.floor(x / VK) + ',' + Math.floor(z / VK)); if (!a) return null;
    var r = null;
    for (var i = 0; i < a.length; i++) {
      var s = a[i], dx = s[2] - s[0], dz = s[3] - s[1], l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - s[0]) * dx + (z - s[1]) * dz) / l2)), d = Math.hypot(s[0] + dx * t - x, s[1] + dz * t - z);
      if (d > s[4]) continue;
      if (s[5] || s[6]) { var y = s[5] + (s[6] - s[5]) * t; if (yAtual === undefined || yAtual > y - 2.2) { if (!r || y > r.y) r = { y: y }; } }
      else if (!r) r = { dy: 0.15 };
    }
    return r;
  }
  function ptsLen(pts) { var s = 0; for (var i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); return s; }

  /* ---------- ocupação (onde NÃO nasce árvore: ruas e prédios) e densidade urbana ---------- */
  function ocupacao(bl, cj, cx, cz, tam) {
    var n = Math.min(256, Math.max(64, Math.round(tam / 3))), cv = document.createElement('canvas'); cv.width = cv.height = n;
    var g = cv.getContext('2d', { willReadFrequently: true }), k = n / tam, x0 = cx - tam / 2, z0 = cz - tam / 2;
    g.fillStyle = '#000'; g.fillRect(0, 0, n, n);
    g.strokeStyle = '#f00'; g.lineCap = 'round';
    (cj.vias || []).forEach(function (v) { g.lineWidth = Math.max(1.2, (v.w + 3) * k); g.beginPath(); for (var i = 0; i < v.p.length; i += 2) { var X = (cx + v.p[i] / 10 - x0) * k, Z = (cz + v.p[i + 1] / 10 - z0) * k; i ? g.lineTo(X, Z) : g.moveTo(X, Z); } g.stroke(); });
    g.fillStyle = '#0f0'; g.strokeStyle = '#0f0'; g.lineWidth = Math.max(1, 4 * k);
    (cj.predios || []).forEach(function (b) { g.beginPath(); for (var i = 0; i < b.p.length; i += 2) { var X = (cx + b.p[i] / 10 - x0) * k, Z = (cz + b.p[i + 1] / 10 - z0) * k; i ? g.lineTo(X, Z) : g.moveTo(X, Z); } g.closePath(); g.fill(); g.stroke(); });
    var d = g.getImageData(0, 0, n, n).data, o = new Uint8Array(n * n);
    for (var i = 0; i < n * n; i++) o[i] = (d[i * 4] > 60 ? 1 : 0) | (d[i * 4 + 1] > 60 ? 2 : 0);
    cv.width = cv.height = 1;
    bl.cenaOcc = { d: o, n: n, x0: x0, z0: z0, tam: tam };
  }
  function lerUso(bl, src) {
    var n = src.naturalWidth || src.width, cv = document.createElement('canvas'); cv.width = cv.height = n;
    var g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0);
    var d = g.getImageData(0, 0, n, n).data, o = new Uint8Array(n * n * 3);
    for (var i = 0; i < n * n; i++) { o[i * 3] = d[i * 4]; o[i * 3 + 1] = d[i * 4 + 1]; o[i * 3 + 2] = d[i * 4 + 2]; }
    cv.width = cv.height = 1; bl.cenaUso = { d: o, n: n };
  }
  function lerSolo(bl, src) {
    var n = src.naturalWidth || src.width, cv = document.createElement('canvas'); cv.width = cv.height = n;
    var g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0);
    var d = g.getImageData(0, 0, n, n).data, o = new Uint8Array(n * n * 3);
    for (var i = 0; i < n * n; i++) { o[i * 3] = d[i * 4]; o[i * 3 + 1] = d[i * 4 + 1]; o[i * 3 + 2] = d[i * 4 + 2]; }
    cv.width = cv.height = 1; bl.cenaSolo = { d: o, n: n };
  }
  /* consulta: {f floresta, s mato, c plantação, g grama, o ocupado (1 rua, 2 prédio)} no ponto (x, z) */
  function usoAt(x, z) {
    var t = C.terrainAt(x, z), bl = t && t.block; if (!bl) return null;
    var r = { f: 0, s: 0, c: 0, g: 0, o: 0, a: 0, n: 0, t: 0, bl: bl };
    var so = bl.cenaSolo; if (so) { var si = Math.min(so.n - 1, Math.max(0, Math.floor(t.u * so.n))), sj = Math.min(so.n - 1, Math.max(0, Math.floor(t.v * so.n))), sq = (sj * so.n + si) * 3; r.a = so.d[sq] > 128 ? 1 : 0; r.n = so.d[sq + 1] > 128 ? 1 : 0; r.t = so.d[sq + 2] > 128 ? 1 : 0; }
    var oc = bl.cenaOcc; if (oc) { var i = Math.min(oc.n - 1, Math.max(0, Math.floor((x - oc.x0) / oc.tam * oc.n))), j = Math.min(oc.n - 1, Math.max(0, Math.floor((z - oc.z0) / oc.tam * oc.n))); r.o = oc.d[j * oc.n + i]; }
    var us = bl.cenaUso; if (us) {
      var ii = Math.min(us.n - 1, Math.max(0, Math.floor(t.u * us.n))), jj = Math.min(us.n - 1, Math.max(0, Math.floor(t.v * us.n))), q = (jj * us.n + ii) * 3, R_ = us.d[q];
      r.f = R_ > 200 ? 1 : 0; r.s = R_ > 60 && R_ <= 200 ? 1 : 0; r.c = us.d[q + 1] > 128 ? 1 : 0; r.g = us.d[q + 2] > 128 ? 1 : 0;
    }
    return r;
  }
  /* quantos prédios há ao redor (0 a 1): é o que diferencia "cidade" de "campo" */
  function urbano(x, z) {
    var s = 0, n = 0;
    for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) { var u = usoAt(x + a * 35, z + b * 35); if (u) { n++; if (u.o & 2) s++; } }
    return n ? s / n : 0;
  }

  /* ---------- bloco: prédios + ruas ---------- */
  function construirBloco(bl) {
    var cj = bl.cenaJson; if (!cj) return;
    var off = bl.cenaOff || { x: 0, z: 0 }, cx = cj.centro[0] + off.x, cz = cj.centro[1] + off.z, tam = state.meta && state.meta.blocoMetros || 500;
    ocupacao(bl, cj, cx, cz, tam);
    var g = new THREE.Group(), a1 = new Acum(), a2 = new Acum();
    var luzj = []; try { predios(a1, cj.predios || [], cx, cz, false, luzj); } catch (e) { console.warn('prédios', e); }
    var colv = [], luzv = []; try { vias(a2, cj.vias || [], cx, cz, false, colv, luzv); registrarVias(colv); } catch (e) { console.warn('vias', e); }
    var gp = a1.geo(), gv = a2.geo();
    if (gp) g.add(malha(gp));
    if (gv) { var mv = malha(gv); mv.material.polygonOffset = true; mv.material.polygonOffsetFactor = -6; mv.material.polygonOffsetUnits = -6; g.add(mv); }
    bl.cenaHi = [gp, gv]; world.add(g); bl.cenaGrupo = g; bl.cenaTris = (a1.i.length + a2.i.length) / 3;
    bl.cenaLuzGrupo = luzes(luzv, luzj); if (bl.cenaLuzGrupo) world.add(bl.cenaLuzGrupo);
    cidade.push(bl);
  }
  /* ---------- luz dos postes: brilho (pontos aditivos) e poça de luz no chão, só à noite ---------- */
  var NOITE = { v: 0, tex: null, mats: [] };
  function texBrilho() {
    if (NOITE.tex) return NOITE.tex;
    var cv = document.createElement('canvas'); cv.width = cv.height = 64; var g = cv.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.25, 'rgba(255,255,255,0.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    return (NOITE.tex = new THREE.CanvasTexture(cv));
  }
  function luzes(lista, jan) {
    jan = jan || []; if (!lista.length && !jan.length) return null;
    var grp = new THREE.Group(), pos = [], pp = [], idx = [], uv = [], i;
    lista.forEach(function (l, k) {
      pos.push(l[0], l[1], l[2]);
      var h = altura(l[0], l[2]); if (h === null) h = l[1] - 5.4; var R2 = 7.5, y0 = h + 0.3, b = k * 4;
      pp.push(l[0] - R2, y0, l[2] - R2, l[0] + R2, y0, l[2] - R2, l[0] + R2, y0, l[2] + R2, l[0] - R2, y0, l[2] + R2); uv.push(0, 0, 1, 0, 1, 1, 0, 1); idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    });
    if (jan.length) {
      var jp = []; jan.forEach(function (l) { jp.push(l[0], l[1], l[2]); });
      var jg = new THREE.BufferGeometry(); jg.setAttribute('position', new THREE.Float32BufferAttribute(jp, 3));
      var jm = new THREE.PointsMaterial({ map: texBrilho(), size: 1.3, sizeAttenuation: true, color: 0xffcf80, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: NOITE.v * 0.95 });
      var jpts = new THREE.Points(jg, jm); jpts.frustumCulled = false; jpts.renderOrder = 5; grp.add(jpts); NOITE.mats.push([jm, 0.95]);
    }
    if (!lista.length) { grp.visible = NOITE.v > 0.02; return grp; }
    var gp = new THREE.BufferGeometry(); gp.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    var pm = new THREE.PointsMaterial({ map: texBrilho(), size: 3.2, sizeAttenuation: true, color: 0xffd9a0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0 });
    var pts = new THREE.Points(gp, pm); pts.frustumCulled = false; pts.renderOrder = 5; grp.add(pts);
    var gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3)); gg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); gg.setIndex(idx);
    var mm = new THREE.MeshBasicMaterial({ map: texBrilho(), color: 0xffc27a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, opacity: 0, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 });
    var pool = new THREE.Mesh(gg, mm); pool.frustumCulled = false; pool.renderOrder = 4; grp.add(pool);
    NOITE.mats.push([pm, 0.9], [mm, 0.55]); pm.opacity = NOITE.v * 0.9; mm.opacity = NOITE.v * 0.55; grp.visible = NOITE.v > 0.02; return grp;
  }
  function noite(v) {
    NOITE.v = Math.max(0, Math.min(1, v));
    NOITE.mats.forEach(function (m) { m[0].opacity = NOITE.v * m[1]; });
    cidade.forEach(function (bl) { if (bl.cenaLuzGrupo) bl.cenaLuzGrupo.visible = NOITE.v > 0.02; });
    C.dirty();
  }
  function construir() {
    limpar();
    if (!R.on) return;
    state.blocks.forEach(function (bl) {
      if (bl.cenaUso || bl.cenaJson) { if (!bl.cenaOcc && bl.cenaJson) { /* ocupação criada em construirBloco */ } }
      construirBloco(bl);
    });
    flor.cx = flor.cz = 1e9; C.dirty();
  }
  function limpar() {
    cidade.forEach(function (bl) { if (bl.cenaLuzGrupo) { world.remove(bl.cenaLuzGrupo); bl.cenaLuzGrupo.children.forEach(function (m) { m.geometry.dispose(); m.material.dispose(); }); bl.cenaLuzGrupo = null; }
      if (bl.cenaGrupo) { world.remove(bl.cenaGrupo); bl.cenaGrupo.children.forEach(function (m) { m.material.dispose(); }); (bl.cenaHi || []).concat(bl.cenaLo || []).forEach(function (g) { if (g) g.dispose(); }); bl.cenaGrupo = null; bl.cenaHi = bl.cenaLo = null; bl.cenaLongeOn = false; } });
    cidade = []; VIAG.clear(); NOITE.mats = []; limparFlor();
  }
  function limparFlor() {
    if (flor.grupo) { world.remove(flor.grupo); flor.grupo.children.forEach(function (m) { m.material.dispose(); }); flor.grupo = null; }
    flor.n = 0; flor.cx = flor.cz = 1e9; flor.modo = null; flor.chunks = [];
  }

  /* ---------- floresta e vegetação instanciadas ao redor de quem olha ---------- */
  var KIND = null;
  function especies() {
    if (KIND) return KIND;
    var pc = C.pecas();
    KIND = {
      conifera: { geo: pc.arvore.geo, tipo: 'arv', esc: [1.2, 2.0], y: 0 },
      carvalho: { geo: C.geoEspecie('arv', 'carvalho'), tipo: 'arv', esc: [1.1, 1.8], y: 0 },
      betula: { geo: C.geoEspecie('arv', 'betula'), tipo: 'arv', esc: [1.0, 1.6], y: 0 },
      arbusto: { geo: pc.arbusto.geo, tipo: 'arb', esc: [0.7, 1.3], y: 0 }
    };
    Object.keys(KIND).forEach(function (k) { var g = KIND[k].geo; if (!g.attributes.flex) C.edFlex(g, 'veg'); });
    /* LOD: de longe a árvore vira tronco + pirâmide de 4 lados (≈ 20 triângulos) */
    var CC = { conifera: [0.10, 0.28, 0.14], carvalho: [0.22, 0.42, 0.14], betula: [0.40, 0.55, 0.22], arbusto: [0.20, 0.38, 0.14] };
    Object.keys(KIND).forEach(function (k) {
      var g = KIND[k].geo; g.computeBoundingBox(); var bb = g.boundingBox, H = bb.max.y, Wd = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) / 2, a = new Acum(), c = CC[k], arb = KIND[k].tipo === 'arb';
      if (!arb) a.caixa(0, 0, 0, Math.max(0.2, Wd * 0.12), H * 0.4, Math.max(0.2, Wd * 0.12), [0.32, 0.22, 0.14]);
      var y0 = arb ? 0 : H * 0.3, r = Wd * 0.9, ap = a.v(0, H, 0, c), q = [[-r, -r], [r, -r], [r, r], [-r, r]].map(function (o) { return a.v(o[0], y0, o[1], c.map(function (v) { return v * 0.7; })); });
      for (var m = 0; m < 4; m++) { a.tri(q[m], q[(m + 1) % 4], ap); a.tri(q[(m + 1) % 4], q[m], ap); }
      KIND[k].low = a.geo(); C.edFlex(KIND[k].low, 'veg');
    });
    return KIND;
  }
  function plantar(px, pz, raio0, escala) {
    limparFlor(); escala = escala || 1;
    var K = especies(), L = { conifera: [], carvalho: [], betula: [], arbusto: [] }, raio = raio0 || R.raio, cel = 2.6 * escala, i0 = Math.floor((px - raio) / cel), i1 = Math.floor((px + raio) / cel), j0 = Math.floor((pz - raio) / cel), j1 = Math.floor((pz + raio) / cel), tot = 0, CAP = 45000 * R.dens;
    var coni = state.meta && Math.abs(+state.meta.origem && +state.meta.origem.latitude || 0) > 40 ? 0.6 : 0.25;
    for (var j = j0; j <= j1 && tot < CAP; j++) for (var i = i0; i <= i1 && tot < CAP; i++) {
      var x = (i + hash(i, j, 1)) * cel, z = (j + hash(i, j, 2)) * cel;
      if ((x - px) * (x - px) + (z - pz) * (z - pz) > raio * raio) continue;
      var u = usoAt(x, z); if (!u || u.o || u.a || u.n || u.t) continue;
      var tipo = null, p = hash(i, j, 3);
      if (u.f) tipo = p < 0.82 ? 'arv' : 'arb'; else if (u.s) tipo = p < 0.45 ? 'arb' : null; else if (u.g) tipo = p < 0.12 ? 'arv' : p < 0.22 ? 'arb' : null; else if (u.c) tipo = null;
      else if (urbano(x, z) > 0.1) tipo = p < 0.05 ? 'arv' : null;           /* árvores esparsas nas quadras */
      if (!tipo) continue;
      var t = C.terrainAt(x, z); if (!t) continue;
      if (C.waterState(x, z, t).wm > 0.25) continue;
      var esp = tipo === 'arb' ? 'arbusto' : (hash(i, j, 4) < coni ? 'conifera' : hash(i, j, 5) < 0.75 ? 'carvalho' : 'betula');
      L[esp].push([x, t.h, z, hash(i, j, 6), hash(i, j, 7)]); tot++;
    }
    /* árvores soltas do OpenStreetMap */
    state.blocks.forEach(function (bl) {
      var cj = bl.cenaJson; if (!cj || !cj.arvores || !cj.arvores.length) return;
      var off = bl.cenaOff || { x: 0, z: 0 };
      for (var k = 0; k < cj.arvores.length; k += 2) {
        var x = cj.centro[0] + off.x + cj.arvores[k] / 10, z = cj.centro[1] + off.z + cj.arvores[k + 1] / 10;
        if ((x - px) * (x - px) + (z - pz) * (z - pz) > raio * raio) continue;
        var t = C.terrainAt(x, z); if (t) L.carvalho.push([x, t.h, z, hash(x, z, 6), hash(x, z, 7)]);
      }
    });
    var grupo = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), cc = new THREE.Color();
    var CH = escala > 1 ? Math.max(200, raio / 5) : 120, chunks = [];
    Object.keys(L).forEach(function (nome) {
      var k = K[nome], B = {};
      L[nome].forEach(function (a) { var key = Math.floor(a[0] / CH) + ',' + Math.floor(a[2] / CH); (B[key] || (B[key] = [])).push(a); });
      Object.keys(B).forEach(function (key) {
        var arr = B[key], im = new THREE.InstancedMesh(escala > 1 ? k.low : k.geo, C.matEd(k.tipo), arr.length), sx = 0, sz = 0, ym = -1e9, ymin = 1e9;
        arr.forEach(function (a, n) {
          var s = (k.esc[0] + a[3] * (k.esc[1] - k.esc[0])) * Math.min(4, escala); e.set(0, a[4] * 6.283, 0); q.setFromEuler(e); pos.set(a[0], a[1], a[2]); sc.set(s, s * (0.9 + a[4] * 0.25), s); M.compose(pos, q, sc); im.setMatrixAt(n, M);
          var v = 0.85 + 0.3 * a[3]; cc.setRGB(v, v * (0.96 + 0.08 * a[4]), v * 0.96); im.setColorAt(n, cc); sx += a[0]; sz += a[2]; ym = Math.max(ym, a[1]); ymin = Math.min(ymin, a[1]);
        });
        im.computeBoundingSphere(); im.frustumCulled = true; grupo.add(im);
        var sm = null;
        if (k.tipo === 'arv') { sm = new THREE.InstancedMesh(k.geo, C.matSombraEd(), arr.length); sm.instanceMatrix = im.instanceMatrix; sm.computeBoundingSphere(); sm.frustumCulled = true; sm.renderOrder = 2; sm.visible = escala <= 1; grupo.add(sm); }
        chunks.push({ im: im, sm: sm, k: k, x: sx / arr.length, z: sz / arr.length, y: ym + 30, r: im.boundingSphere ? im.boundingSphere.radius : CH, alto: escala > 1 });
      });
    });
    flor.chunks = chunks;
    flor.grupo = grupo; flor.n = tot; flor.cx = px; flor.cz = pz; flor.modo = escala > 1 ? 'alto' : 'perto'; world.add(grupo); C.dirty();
  }
  /* ---------- detalhe procedural ao andar: capim, flores e pedras (instanciados, só num raio curto) ---------- */
  var REL = { grupo: null, cx: 1e9, cz: 1e9, geoT: null, geoF: null, on: true };
  function geoTufo(flor) {
    var a = new Acum(), n = flor ? 3 : 6, i;
    for (i = 0; i < n; i++) {
      var an = i / n * Math.PI * 2 + 0.4, h = (flor ? 0.35 : 0.42) + 0.12 * ((i * 37) % 5) / 5, w = 0.05, cx = Math.cos(an) * 0.09, cz = Math.sin(an) * 0.09, tx = cx + Math.cos(an) * 0.12, tz = cz + Math.sin(an) * 0.12;
      var b0 = a.v(cx - Math.sin(an) * w, 0, cz + Math.cos(an) * w, [0.16, 0.30, 0.10]), b1 = a.v(cx + Math.sin(an) * w, 0, cz - Math.cos(an) * w, [0.16, 0.30, 0.10]), t = a.v(tx, h, tz, [0.42, 0.62, 0.22]);
      a.tri(b0, b1, t); a.tri(b1, b0, t);
    }
    if (flor) { var k = a.v(0.05, 0.4, 0, [1, 1, 1]), k1 = a.v(-0.05, 0.4, 0.05, [1, 1, 1]), k2 = a.v(-0.02, 0.4, -0.06, [1, 1, 1]), k3 = a.v(0, 0.48, 0, [1, 1, 1]); a.tri(k, k1, k3); a.tri(k1, k2, k3); a.tri(k2, k, k3); a.tri(k1, k, k2); }
    var g = a.geo(); C.edFlex(g, 'veg'); return g;
  }
  function relva(px, pz) {
    if (REL.grupo) { world.remove(REL.grupo); REL.grupo.children.forEach(function (m) { m.material.dispose(); }); REL.grupo = null; }
    REL.cx = px; REL.cz = pz; if (!REL.on) return;
    if (!REL.geoT) { REL.geoT = geoTufo(false); REL.geoF = geoTufo(true); }
    var T = [], F = [], Pd = [], cel = 1.25, raio = R.relRaio, i0 = Math.floor((px - raio) / cel), i1 = Math.floor((px + raio) / cel), j0 = Math.floor((pz - raio) / cel), j1 = Math.floor((pz + raio) / cel);
    for (var j = j0; j <= j1 && T.length < R.relMax; j++) for (var i = i0; i <= i1 && T.length < R.relMax; i++) {
      var x = (i + hash(i, j, 11)) * cel, z = (j + hash(i, j, 12)) * cel, d2 = (x - px) * (x - px) + (z - pz) * (z - pz); if (d2 > raio * raio) continue;
      var p = hash(i, j, 13); if (p > 0.85 - Math.min(0.5, d2 / (raio * raio) * 0.6)) continue;
      var u = usoAt(x, z); if (!u || u.o || u.c || u.a || u.n || u.t) continue;
      var aberto = u.g || (!u.f && !u.s && urbano(x, z) < 0.1);
      if (!(aberto || (u.f && p < 0.25))) continue;
      var t = C.terrainAt(x, z); if (!t || C.waterState(x, z, t).wm > 0.2) continue;
      if (p < 0.012 + (u.f ? 0.008 : 0)) { var hm = t.h, sr = 0.25 + hash(i, j, 14) * 0.6; [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (o) { var q2 = C.terrainAt(x + o[0] * sr * 1.2, z + o[1] * sr * 1.2); if (q2 && q2.h < hm) hm = q2.h; }); Pd.push([x, hm, z, hash(i, j, 14)]); continue; }
      (p < 0.05 && aberto ? F : T).push([x, t.h, z, hash(i, j, 14), hash(i, j, 15)]);
    }
    var grupo = new THREE.Group(), M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), cc = new THREE.Color();
    var CORF = [[1, 0.92, 0.35], [1, 0.62, 0.82], [0.95, 0.95, 1], [0.7, 0.6, 1]];
    [[T, REL.geoT, 'gra'], [F, REL.geoF, 'gra'], [Pd, C.pecas().rocha.geo, 'casa']].forEach(function (par, gi) {
      var arr = par[0]; if (!arr.length) return;
      var im = new THREE.InstancedMesh(par[1], C.matEd(par[2]), arr.length);
      arr.forEach(function (a, n) {
        var sz = gi === 2 ? 0.25 + a[3] * 0.6 : 0.55 + a[3] * 0.6; e.set(0, a[3] * 6.28, 0); q.setFromEuler(e); pos.set(a[0], a[1] - (gi === 2 ? 0.22 * sz : 0), a[2]); sc.set(sz, sz * (0.8 + a[3] * 0.5), sz); M.compose(pos, q, sc); im.setMatrixAt(n, M);
        if (gi === 1) { var k = CORF[Math.floor(a[4] * CORF.length) % CORF.length]; cc.setRGB(k[0], k[1], k[2]); } else { var v = 0.85 + 0.3 * a[3]; cc.setRGB(v, v, v * 0.95); }
        im.setColorAt(n, cc);
      });
      im.computeBoundingSphere(); im.frustumCulled = true; grupo.add(im);
    });
    REL.grupo = grupo; world.add(grupo); C.dirty();
  }
  function relvaLimpar() { if (REL.grupo) { world.remove(REL.grupo); REL.grupo.children.forEach(function (m) { m.material.dispose(); }); REL.grupo = null; } REL.cx = REL.cz = 1e9; }
  /* ---------- LOD e oclusão pelo relevo ----------
     A oclusão aqui é geométrica: um trecho de floresta ou um bloco de cidade é pulado quando o relevo (morro) está na frente
     dele para quem olha rente ao chão. Não enxerga uma casa escondendo outra. */
  var CUL = { trechos: 0, ocultos: 0, baixo: 0, blocos: 0, blocosOcultos: 0 };
  function ocluso(cam, x, y, z, r) {
    var dx = x - cam.x, dz = z - cam.z, d = Math.hypot(dx, dz); if (d < r * 1.5 + 60) return false;
    var passos = Math.min(14, Math.max(4, Math.round(d / 60))), bloq = 0;
    for (var i = 1; i < passos; i++) {
      var t = i / passos; if (t < 0.12 || t > 0.88) continue;
      var px = cam.x + dx * t, pz = cam.z + dz * t, ry = cam.y + (y - cam.y) * t, h = altura(px, pz);
      if (h !== null && h > ry + 1.5) { if (++bloq >= 2) return true; } else bloq = 0;
    }
    return false;
  }
  function lodTick(cam, andando) {
    var baixoAlt = andando && (function () { var h = altura(cam.x, cam.z); return h !== null && cam.y - h < 90; })();
    CUL.trechos = CUL.ocultos = CUL.baixo = 0;
    (flor.chunks || []).forEach(function (c) {
      CUL.trechos++;
      var d = Math.hypot(c.x - cam.x, c.z - cam.z), far = c.alto || d > 140 + c.r * 0.3, oc = baixoAlt && ocluso(cam, c.x, c.y, c.z, c.r);
      c.im.visible = !oc; if (oc) CUL.ocultos++;
      var g = far ? c.k.low : c.k.geo; if (c.im.geometry !== g) { c.im.geometry = g; c.im.computeBoundingSphere(); }
      if (far) CUL.baixo++;
      if (c.sm) c.sm.visible = R.sombra && !oc && !far && d < 120 && (!C.sombraK || C.sombraK() > 0.06);
    });
    CUL.blocos = CUL.blocosOcultos = 0;
    cidade.forEach(function (bl) {
      var g = bl.cenaGrupo; if (!g) return; CUL.blocos++;
      var off = bl.cenaOff || { x: 0, z: 0 }, cx = bl.cenaJson.centro[0] + off.x, cz = bl.cenaJson.centro[1] + off.z, tam = state.meta && state.meta.blocoMetros || 500, d = Math.hypot(cx - cam.x, cz - cam.z);
      var longe = d > 1400, oc = d > 9000 || (baixoAlt && ocluso(cam, cx, (altura(cx, cz) || 0) + 60, cz, tam * 0.7));
      g.visible = !oc; if (oc) CUL.blocosOcultos++;
      if (!oc && longe !== !!bl.cenaLongeOn) {                          /* troca de nível de detalhe: telhados e postes só de perto */
        bl.cenaLongeOn = longe;
        if (longe && !bl.cenaLo) {
          var a1 = new Acum(), a2 = new Acum(); try { predios(a1, bl.cenaJson.predios || [], cx, cz, true); vias(a2, bl.cenaJson.vias || [], cx, cz, true); } catch (e) { /* mantém detalhe */ }
          bl.cenaLo = [a1.geo(), a2.geo()];
        }
        var alvo = longe && bl.cenaLo ? bl.cenaLo : bl.cenaHi;
        g.children.forEach(function (m, i) { var ng = alvo[i]; if (ng && m.geometry !== ng) m.geometry = ng; });
        C.dirty();
      }
    });
  }
  var tLod = 0;
  var tAcc = 0;
  /* de cima (sem andar) a floresta cobre o mapa inteiro, com árvores maiores e mais espaçadas; ao andar, vira detalhe ao redor */
  function tick(dt, px, pz, andando) {
    if (!R.on || !R.arv || !state.blocks.length) return;
    tLod += dt; if (tLod > 0.25 && C.camera) { tLod = 0; lodTick(C.camera.position, andando); }
    tAcc += dt; if (tAcc < 0.5) return; tAcc = 0;
    if (andando) { if (Math.hypot(px - REL.cx, pz - REL.cz) > 9) relva(px, pz); } else if (REL.grupo) relvaLimpar();
    if (!andando) {
      var b = state.bounds; if (!b) return;
      if (flor.modo === 'alto' && flor.grupo) return;
      var cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2, r = Math.hypot(b.max.x - b.min.x, b.max.z - b.min.z) / 2;
      plantar(cx, cz, r, Math.max(1.4, Math.sqrt(Math.PI * r * r / (30000 * R.dens)) / 4)); return;
    }
    if (flor.modo !== 'perto' || Math.hypot(px - flor.cx, pz - flor.cz) > R.raio * 0.22) plantar(px, pz);
  }

  return {
    construir: construir, limpar: limpar, tick: tick, usoAt: usoAt, urbano: urbano,
    get cul() { return CUL; }, get cfg() { return R; }, get arvores() { return flor.n; },
    ligar: function (on) { R.on = !!on; if (on) construir(); else limpar(); C.dirty(); },
    detalheLigar: function (on) { REL.on = !!on; relvaLimpar(); },
    arvoresLigar: function (on) { R.arv = !!on; if (!on) limparFlor(); else flor.cx = 1e9; C.dirty(); },
    densidade: function (d) { R.dens = d; limparFlor(); },
    carregarBloco: function (bl, json, off, usoSrc) {
      bl.cenaJson = json || null; bl.cenaOff = off || { x: 0, z: 0 };
      if (usoSrc) try { lerUso(bl, usoSrc); } catch (e) { console.warn('uso', e); }
    },
    viaAt: viaAt,
    noite: noite,
    economia: function (n) {                         /* 0 normal; 1 sem sombra de árvore; 2 menos capim e árvores; 3 e 4 ainda menos */
      R.sombra = n < 1; R.relRaio = [44, 44, 30, 22, 16][n]; R.relMax = [6000, 6000, 3000, 1500, 700][n]; var d = [1, 1, 0.65, 0.4, 0.25][n];
      if (d !== R.dens) { R.dens = d; limparFlor(); } REL.cx = REL.cz = 1e9; C.dirty();
    },
    carregarSolo: function (bl, src) { try { lerSolo(bl, src); } catch (e) { console.warn('solo', e); } },
    estatisticas: function () { var p = 0, v = 0, tr = 0; cidade.forEach(function (bl) { p += bl.cenaJson.predios.length; v += bl.cenaJson.vias.length; tr += bl.cenaTris || 0; }); return { predios: p, vias: v, triangulos: tr, arvores: flor.n }; }
  };
}
