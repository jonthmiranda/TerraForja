/* Fauna local leve: poucos animais de caixas coloridas (um InstancedMesh por espécie), escolhidos pelo tipo de ambiente
   onde nascem (floresta, campo, água, cidade). Só existem num raio ao redor de quem olha; longe disso nada é simulado.
   Comportamentos: vagar, bandos que seguem um líder, fugir de quem anda por perto, predador que persegue presa, voo. */
export function criarFauna(C) {
  var THREE = C.THREE, world = C.world, R = { on: true, alvo: 70, raio: 170, longe: 230, escala: 1 };
  var rnd = Math.random, ESP = {}, ani = [], grupos = 0, acc = 0, tempo = 0, malhas = null, nome2 = [];

  /* ---------- modelos (caixas coloridas) ---------- */
  function Modelo() { this.p = []; this.c = []; this.i = []; }
  Modelo.prototype.caixa = function (sx, sy, sz, px, py, pz, cor) {
    var g = new THREE.SphereGeometry(0.5 * 1.18, 9, 6), a;
    g.scale(sx, sy, sz); a = g.attributes.position;
    var k = this.p.length / 3, n = a.count, i;
    for (i = 0; i < n; i++) { this.p.push(a.getX(i) + px, a.getY(i) + py, a.getZ(i) + pz); var sh = 0.78 + 0.22 * Math.min(1, Math.max(0, a.getY(i) / (0.5 * sy) * 0.5 + 0.5)); this.c.push(cor[0] * sh, cor[1] * sh, cor[2] * sh); }
    for (i = 0; i < g.index.count; i++) this.i.push(g.index.getX(i) + k); g.dispose(); return this;
  };
  Modelo.prototype.geo = function () {
    var g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i); g.computeVertexNormals(); C.edFlex(g, 'casa'); return g;
  };
  function quad(L, H, W, pernaH, corpo, cabeca, cauda, extra) {
    var m = new Modelo(), y = pernaH + H / 2, pw = Math.max(0.06, W * 0.22);
    m.caixa(L, H, W, 0, y, 0, corpo).caixa(L * 0.34, H * 0.62, W * 0.62, L * 0.55, y + H * 0.42, 0, cabeca).caixa(L * 0.16, H * 0.3, W * 0.4, L * 0.74, y + H * 0.38, 0, cabeca.map(function (v) { return v * 0.8; }));
    [[0.36, 0.34], [0.36, -0.34], [-0.36, 0.34], [-0.36, -0.34]].forEach(function (o) { m.caixa(pw, pernaH, pw, L * o[0], pernaH / 2, W * o[1], corpo.map(function (v) { return v * 0.7; })); });
    m.caixa(L * 0.18, H * 0.2, W * 0.2, -L * 0.55, y + H * 0.25, 0, cauda); if (extra) extra(m, y);
    return m.geo();
  }
  function passaro(tam, corpo, asa) {
    var m = new Modelo(); m.caixa(0.5 * tam, 0.22 * tam, 0.22 * tam, 0, 0.15 * tam, 0, corpo).caixa(0.18 * tam, 0.16 * tam, 0.16 * tam, 0.3 * tam, 0.22 * tam, 0, corpo);
    m.caixa(0.3 * tam, 0.03 * tam, 1.1 * tam, 0, 0.2 * tam, 0, asa); m.caixa(0.22 * tam, 0.03 * tam, 0.3 * tam, -0.34 * tam, 0.17 * tam, 0, asa); return m.geo();
  }
  function pato() {
    var m = new Modelo(); m.caixa(0.5, 0.2, 0.28, 0, 0.1, 0, [0.42, 0.34, 0.22]).caixa(0.16, 0.22, 0.14, 0.26, 0.28, 0, [0.12, 0.38, 0.22]).caixa(0.12, 0.05, 0.08, 0.38, 0.27, 0, [0.95, 0.75, 0.2]).caixa(0.14, 0.12, 0.22, -0.28, 0.17, 0, [0.30, 0.25, 0.16]); return m.geo();
  }

  /* bio: ambiente onde nasce; foge: distância em que foge do jogador; v: [vagar, correr] m/s; n: tamanho do bando */
  function definir() {
    ESP = {
      cervo: { bio: 'floresta', geo: quad(1.4, 0.6, 0.5, 0.8, [0.55, 0.38, 0.24], [0.5, 0.34, 0.22], [0.9, 0.85, 0.8], function (m, y) { m.caixa(0.04, 0.4, 0.04, 1.0, y + 0.9, 0.1, [0.35, 0.25, 0.15]).caixa(0.04, 0.4, 0.04, 1.0, y + 0.9, -0.1, [0.35, 0.25, 0.15]); }), v: [1.0, 8], foge: 28, n: [2, 4], peso: 3, cap: 40 },
      raposa: { bio: 'floresta', geo: quad(0.7, 0.28, 0.22, 0.22, [0.82, 0.42, 0.14], [0.8, 0.4, 0.14], [0.96, 0.92, 0.88]), v: [0.9, 6], foge: 14, n: [1, 1], peso: 1, cap: 8, predador: 'coelho' },
      coelho: { bio: 'campo', geo: quad(0.38, 0.22, 0.18, 0.08, [0.6, 0.52, 0.42], [0.58, 0.5, 0.4], [0.96, 0.95, 0.94]), v: [0.6, 6.5], foge: 12, n: [1, 3], peso: 3, cap: 30, presa: true },
      ovelha: { bio: 'campo', geo: quad(1.0, 0.6, 0.5, 0.4, [0.93, 0.92, 0.88], [0.22, 0.2, 0.2], [0.93, 0.92, 0.88]), v: [0.5, 3.8], foge: 14, n: [4, 8], peso: 3, cap: 50, bando: true },
      pato: { bio: 'agua', geo: pato(), v: [0.4, 2.6], foge: 16, n: [3, 5], peso: 3, cap: 30, bando: true, nada: true },
      pombo: { bio: 'cidade', geo: passaro(0.45, [0.55, 0.57, 0.62], [0.5, 0.52, 0.58]), v: [0.5, 0], foge: 8, n: [4, 7], peso: 3, cap: 40, bando: true, voa: true },
      passaro: { bio: 'floresta', geo: passaro(0.7, [0.18, 0.18, 0.2], [0.14, 0.14, 0.16]), v: [8, 8], foge: 0, n: [3, 5], peso: 1, cap: 24, bando: true, ceu: true }
    };
    malhas = {};
    Object.keys(ESP).forEach(function (k) {
      var e = ESP[k], im = new THREE.InstancedMesh(e.geo, C.matEd('casa'), e.cap); im.frustumCulled = false; im.count = 0; im.setColorAt(0, new THREE.Color(1, 1, 1));
      for (var i = 0; i < e.cap; i++) im.setColorAt(i, new THREE.Color(0.94 + rnd() * 0.12, 0.94 + rnd() * 0.12, 0.94 + rnd() * 0.12));
      world.add(im); malhas[k] = im;
    });
    nome2 = Object.keys(ESP);
  }

  /* ---------- ambiente do ponto ---------- */
  function bioma(x, z) {
    var t = C.terrainAt(x, z); if (!t) return null;
    if (C.waterState(x, z, t).wm > 0.5) return 'agua';
    var u = C.cena.usoAt(x, z); if (!u || (u.o & 1)) return null;
    if (u.o & 2) return 'cidade';
    if (u.f || u.s) return 'floresta';
    if (C.cena.urbano(x, z) > 0.18) return 'cidade';
    return 'campo';
  }
  function terra(x, z) { var t = C.terrainAt(x, z); return t && C.waterState(x, z, t).wm < 0.4 ? t : null; }
  function agua(x, z) { var t = C.terrainAt(x, z); if (!t) return null; var w = C.waterState(x, z, t); return w.wm > 0.6 ? w : null; }

  /* ---------- nascer ---------- */
  function nascer(px, pz) {
    var tot = 0, k; nome2.forEach(function (n) { tot += ESP[n].peso; });
    var r = rnd() * tot, esp = nome2[0]; for (k = 0; k < nome2.length; k++) { r -= ESP[nome2[k]].peso; if (r <= 0) { esp = nome2[k]; break; } }
    var E = ESP[esp], a = rnd() * 6.283, d = Math.min(28, R.raio * .1) + rnd() * (R.raio - 30), x = px + Math.cos(a) * d, z = pz + Math.sin(a) * d;
    if (bioma(x, z) !== E.bio) return false;
    var cont = 0; ani.forEach(function (o) { if (o.esp === esp) cont++; }); var n = E.n[0] + Math.floor(rnd() * (E.n[1] - E.n[0] + 1)); if (cont + n > E.cap) return false;
    var g = ++grupos, lider = null;
    for (var i = 0; i < n; i++) {
      var ox = x + (rnd() - 0.5) * 6, oz = z + (rnd() - 0.5) * 6, t = E.nada ? agua(ox, oz) : terra(ox, oz); if (!t) { ox = x; oz = z; t = E.nada ? agua(ox, oz) : terra(ox, oz); if (!t) continue; }
      var o = { esp: esp, g: g, x: ox, z: oz, y: 0, ang: rnd() * 6.283, tx: ox, tz: oz, t: rnd() * 4, modo: 'vaga', alt: 0, orb: rnd() * 6.283, cx: x, cz: z, s: 0.9 + rnd() * 0.25, lider: i === 0, ref: null, tf: 0, fase: rnd() * 6 };
      if (i === 0) lider = o; else o.ref = lider; if (E.ceu) { o.alt = 14 + rnd() * 14; o.cx = x; o.cz = z; }
      ani.push(o);
    }
    return true;
  }

  /* ---------- comportamento ---------- */
  function escolheAlvo(o, E) {
    for (var k = 0; k < 6; k++) {
      var a = rnd() * 6.283, d = 6 + rnd() * 18, x = o.x + Math.cos(a) * d, z = o.z + Math.sin(a) * d, ok = E.nada ? agua(x, z) : terra(x, z);
      if (ok && (E.nada || bioma(x, z) === E.bio || E.bio === 'cidade' || E.bio === 'campo')) { o.tx = x; o.tz = z; return; }
    }
    o.tx = o.x; o.tz = o.z;
  }
  function mover(o, E, dx, dz, vel, dt) {
    var d = Math.hypot(dx, dz); if (d < 0.05) return;
    var nx = o.x + dx / d * vel * dt, nz = o.z + dz / d * vel * dt, ok = E.nada ? agua(nx, nz) : (E.ceu ? true : terra(nx, nz));
    if (!ok) { o.t = 0; o.modo = 'vaga'; o.tx = o.x; o.tz = o.z; return false; }
    var da = Math.atan2(dz, dx) - o.ang; da = Math.atan2(Math.sin(da), Math.cos(da)); o.ang += da * Math.min(1, dt * 6);
    o.x = nx; o.z = nz; return true;
  }
  function passo(dt, px, pz, andando) {
    var i, o, E, d;
    for (i = 0; i < ani.length; i++) {
      o = ani[i]; E = ESP[o.esp]; d = Math.hypot(o.x - px, o.z - pz);
      if (E.ceu) { o.orb += dt * 0.35; var rr = 22 + o.fase * 4; var nx = o.cx + Math.cos(o.orb) * rr, nz = o.cz + Math.sin(o.orb) * rr; o.ang = Math.atan2(nz - o.z, nx - o.x); o.x = nx; o.z = nz; continue; }
      var amea = null, am = 0;
      if (andando && E.foge && d < E.foge) { amea = [px, pz]; am = E.foge; }
      if (E.presa && !amea) for (var j = 0; j < ani.length; j++) { var p = ani[j]; if (ESP[p.esp].predador === o.esp && Math.hypot(p.x - o.x, p.z - o.z) < 16) { amea = [p.x, p.z]; break; } }
      if (o.modo === 'voo') {
        o.tf += dt; var T = 3.5; o.alt = 9 * Math.sin(Math.min(1, o.tf / T) * Math.PI); o.x += Math.cos(o.ang) * 9 * dt; o.z += Math.sin(o.ang) * 9 * dt;
        if (o.tf >= T) { o.modo = 'vaga'; o.alt = 0; if (!terra(o.x, o.z)) { o.x -= Math.cos(o.ang) * 20; o.z -= Math.sin(o.ang) * 20; } o.tx = o.x; o.tz = o.z; }
        continue;
      }
      if (amea) {
        var fx = o.x - amea[0], fz = o.z - amea[1];
        if (E.voa) { o.modo = 'voo'; o.tf = 0; o.ang = Math.atan2(fz, fx) + (rnd() - 0.5); continue; }
        o.modo = 'foge'; mover(o, E, fx, fz, E.v[1], dt); o.t = 0;
        if (o.ref) { /* o bando inteiro acompanha */ }
        continue;
      }
      if (E.predador && !o.alvo) { var best = null, bd = 30; for (j = 0; j < ani.length; j++) { p = ani[j]; if (p.esp === E.predador) { var dd = Math.hypot(p.x - o.x, p.z - o.z); if (dd < bd) { bd = dd; best = p; } } } o.alvo = best; }
      if (o.alvo) {
        if (ani.indexOf(o.alvo) < 0 || Math.hypot(o.alvo.x - o.x, o.alvo.z - o.z) > 40) o.alvo = null;
        else { mover(o, E, o.alvo.x - o.x, o.alvo.z - o.z, 5.5, dt); if (Math.hypot(o.alvo.x - o.x, o.alvo.z - o.z) < 0.8) { var idx = ani.indexOf(o.alvo); if (idx >= 0) ani.splice(idx, 1); o.alvo = null; o.t = 3; } continue; }
      }
      o.modo = 'vaga'; o.t -= dt;
      if (o.ref && ani.indexOf(o.ref) >= 0) {                         /* bando: segue o líder, mantendo distância */
        var lx = o.ref.x - o.x, lz = o.ref.z - o.z, dl = Math.hypot(lx, lz);
        if (dl > 3.5 + (o.fase % 2)) mover(o, E, lx, lz, E.v[0] * (dl > 9 ? 3 : 1.3), dt);
        continue;
      }
      if (o.t <= 0) { if (rnd() < 0.45) { o.t = 2 + rnd() * 5; o.tx = o.x; o.tz = o.z; } else { escolheAlvo(o, E); o.t = 6 + rnd() * 10; } }
      var ax = o.tx - o.x, az = o.tz - o.z; if (Math.hypot(ax, az) > 0.6) mover(o, E, ax, az, E.v[0], dt);
    }
  }

  /* ---------- desenho ---------- */
  function desenhar() {
    var M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), cont = {};
    ani.forEach(function (o) {
      var E = ESP[o.esp], im = malhas[o.esp], n = cont[o.esp] || 0; if (n >= E.cap) return;
      var t = C.terrainAt(o.x, o.z), y = t ? t.h : o.y; if (E.nada) { var w = C.waterState(o.x, o.z, t); y = w.surface - 0.05; }
      var voo = o.modo === 'voo' || E.ceu; y += o.alt; o.y = y;
      var roll = voo ? Math.sin(tempo * 14 + o.fase * 3) * 0.5 : 0, bob = !voo && o.modo === 'foge' ? Math.abs(Math.sin(tempo * 12 + o.fase)) * 0.12 : (!voo && E.v[0] && !E.nada && Math.hypot(o.tx - o.x, o.tz - o.z) > 0.8 ? Math.abs(Math.sin(tempo * 5 + o.fase)) * 0.04 : 0);
      e.set(roll, -o.ang, 0, 'YXZ'); q.setFromEuler(e); pos.set(o.x, y + bob, o.z); sc.setScalar(o.s * R.escala); M.compose(pos, q, sc); im.setMatrixAt(n, M); cont[o.esp] = n + 1;
    });
    nome2.forEach(function (k) { var im = malhas[k]; im.count = cont[k] || 0; im.instanceMatrix.needsUpdate = true; });
    C.dirty();
  }

  function limpar() { ani = []; if (malhas) { Object.keys(malhas).forEach(function (k) { world.remove(malhas[k]); malhas[k].dispose(); }); malhas = null; ESP = {}; nome2 = []; } }
  return {
    get cfg() { return R; }, get total() { return ani.length; },
    contagem: function () { var c = {}; ani.forEach(function (o) { c[o.esp] = (c[o.esp] || 0) + 1; }); return c; },
    animais: function () { return ani; },
    reset: function () { limpar(); },
    ligar: function (on) { R.on = !!on; if (!on) limpar(); },
    nivel: function (n) { R.alvo = n; if (!n) limpar(); },
    tick: function (dt, px, pz, andando, raio, escala) {
      if (raio) { R.raio = raio; R.longe = raio * 1.35; R.escala = escala || 1; }
      if (!R.on || !R.alvo || !C.state.blocks.length) return;
      if (!malhas) definir();
      tempo += dt; acc += dt;
      for (var i = ani.length - 1; i >= 0; i--) if (Math.hypot(ani[i].x - px, ani[i].z - pz) > R.longe) { if (ani[i].alvo) ani[i].alvo = null; ani.splice(i, 1); }
      if (acc > 0.4) { acc = 0; for (var k = 0; k < 4 && ani.length < R.alvo; k++) nascer(px, pz); }
      passo(Math.min(dt, 0.1), px, pz, andando); desenhar();
    }
  };
}
