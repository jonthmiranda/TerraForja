const limitar = (v, a, b) => Math.max(a, Math.min(b, v));

export class Jogador {
  constructor(camera) {
    this.camera = camera; this.teclas = new Set(); this.mundo = null; this.olhos = 1.7;
    this.reiniciar();
    addEventListener('keydown', e => {
      if (!document.pointerLockElement) return;
      e.preventDefault(); this.teclas.add(e.code);
      if (e.code === 'KeyF' && !e.repeat) { this.voando = !this.voando; this.vy = 0; }
    });
    addEventListener('keyup', e => this.teclas.delete(e.code));
    addEventListener('blur', () => this.teclas.clear());
    addEventListener('mousemove', e => {
      if (!document.pointerLockElement) return;
      this.giro -= e.movementX * .0022;
      this.inclina = limitar(this.inclina - e.movementY * .0022, -1.55, 1.55);
    });
    addEventListener('wheel', e => {
      if (document.pointerLockElement) this.velVoo = limitar(this.velVoo * (e.deltaY < 0 ? 1.25 : .8), 5, 5000);
    });
  }
  reiniciar() {
    Object.assign(this, { x: 0, y: 0, z: 0, vy: 0, giro: 0, inclina: 0, velVoo: 30, voando: false, noChao: false, assentado: false });
  }
  /* Começa a andar a partir de um ponto escolhido no mapa. */
  ir(x, z, y) {
    Object.assign(this, { x, z, y, vy: 0, voando: false, noChao: false, assentado: false, inclina: -.15 });
    this.teclas.clear();
  }
  nascer(mundo) {
    this.mundo = mundo; this.teclas.clear(); this.reiniciar();
    const a = mundo.area, [x0, z0, x1, z1] = a.caixa;
    if (a.contem(0, 0)) return;
    /* área côncava: procura um ponto interno próximo do centro */
    let d = Infinity;
    for (let i = 1; i < 60; i++)
      for (let j = 1; j < 60; j++) {
        const x = x0 + (x1 - x0) * i / 60, z = z0 + (z1 - z0) * j / 60;
        if (a.contem(x, z) && Math.hypot(x, z) < d) { d = Math.hypot(x, z); this.x = x; this.z = z; }
      }
  }
  passo(dt) {
    const k = c => this.teclas.has(c) ? 1 : 0;
    const frente = k('KeyW') + k('ArrowUp') - k('KeyS') - k('ArrowDown');
    const lado = k('KeyD') + k('ArrowRight') - k('KeyA') - k('ArrowLeft');
    const corre = k('ShiftLeft') || k('ShiftRight');
    const vel = this.voando ? this.velVoo * (corre ? 4 : 1) : (corre ? 6 : 1.8) * Math.sqrt(this.olhos / 1.7);
    /* Q / E baixam e sobem a câmera sem sair da caminhada */
    const subir = k('KeyE') - k('KeyQ');
    if (subir) this.olhos = limitar(this.olhos * Math.exp(subir * dt * 1.5), 1.7, 150);
    const l = Math.hypot(frente, lado) || 1;
    const nx = this.x + (-Math.sin(this.giro) * frente + Math.cos(this.giro) * lado) / l * vel * dt;
    const nz = this.z + (-Math.cos(this.giro) * frente - Math.sin(this.giro) * lado) / l * vel * dt;
    const a = this.mundo.area;
    if (this.voando || a.contem(nx, nz)) { this.x = nx; this.z = nz; }
    else if (a.contem(nx, this.z)) this.x = nx;
    else if (a.contem(this.x, nz)) this.z = nz;
    const chao = this.mundo.altura(this.x, this.z);
    if (chao !== null && !this.assentado) { this.y = chao; this.assentado = true; }
    if (this.voando) {
      this.y += (k('Space') - k('KeyC')) * vel * dt;
      if (chao !== null) this.y = Math.max(this.y, chao);
      this.noChao = false;
    } else if (chao !== null) {
      if (this.noChao && k('Space')) { this.vy = 4.2; this.noChao = false; }
      this.vy -= 9.81 * dt; this.y += this.vy * dt;
      if (this.y <= chao || (this.noChao && this.y - chao < .6)) { this.y = chao; this.vy = 0; this.noChao = true; }
      else this.noChao = false;
    }
    this.aplicar();
  }
  aplicar() {
    this.camera.position.set(this.x, this.y + this.olhos, this.z);
    this.camera.rotation.set(this.inclina, this.giro, 0, 'YXZ');
  }
}
