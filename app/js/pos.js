/* Pós-processamento leve, tudo numa estrutura só (desligado = a cena vai direto para a tela, sem custo):
   - correção de cor (color grading): presets de contraste, saturação e tom de sombras/luzes, mais um leve vinhete;
   - bloom: brilho suave em sol, céu, água e luzes (resolução 1/4, desfoque em duas passadas);
   - luz volumétrica "de tela": raios de luz que saem do sol, feitos sobre a imagem já pronta (vazam entre árvores e prédios). */
export function criarPos(THREE, renderer, scene, camera) {
  var cfg = { grade: 'natural', bloom: false, luz: false, bloomK: 0.55, luzK: 0.6 };
  var PRESETS = {
    nenhum: { c: 1, s: 1, e: 1, sh: [1, 1, 1], lu: [1, 1, 1], v: 0 },
    natural: { c: 1.07, s: 1.08, e: 1.0, sh: [0.97, 1.0, 1.03], lu: [1.03, 1.0, 0.97], v: 0.18 },
    cinema: { c: 1.18, s: 0.92, e: 0.98, sh: [0.88, 1.0, 1.1], lu: [1.1, 1.02, 0.88], v: 0.3 },
    vivido: { c: 1.12, s: 1.35, e: 1.02, sh: [0.97, 1.0, 1.02], lu: [1.04, 1.0, 0.96], v: 0.15 },
    frio: { c: 1.08, s: 0.98, e: 1.0, sh: [0.9, 0.98, 1.1], lu: [0.96, 1.0, 1.08], v: 0.2 },
    quente: { c: 1.08, s: 1.1, e: 1.0, sh: [1.04, 0.98, 0.92], lu: [1.1, 1.02, 0.9], v: 0.2 }
  };
  var tela = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false; tela.add(quad);
  var VS = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }';
  var rt = null, rtA = null, rtB = null, rtL = null, W = 1, H = 1;
  var mBright = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { t: { value: null } }, vertexShader: VS,
    fragmentShader: 'precision highp float; uniform sampler2D t; varying vec2 vUv; void main(){ vec3 c=texture2D(t,vUv).rgb; float l=dot(c,vec3(0.299,0.587,0.114)); float k=smoothstep(0.62,0.95,l); gl_FragColor=vec4(c*k,1.0); }' });
  var mBlur = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { t: { value: null }, d: { value: new THREE.Vector2() } }, vertexShader: VS,
    fragmentShader: 'precision highp float; uniform sampler2D t; uniform vec2 d; varying vec2 vUv; void main(){ vec3 c=texture2D(t,vUv).rgb*0.2270; c+=(texture2D(t,vUv+d*1.385).rgb+texture2D(t,vUv-d*1.385).rgb)*0.3162; c+=(texture2D(t,vUv+d*3.231).rgb+texture2D(t,vUv-d*3.231).rgb)*0.0703; gl_FragColor=vec4(c,1.0); }' });
  var mFim = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, vertexShader: VS,
    uniforms: { t: { value: null }, b: { value: null }, l: { value: null }, uC: { value: 1 }, uS: { value: 1 }, uE: { value: 1 }, uSh: { value: new THREE.Vector3(1, 1, 1) }, uLu: { value: new THREE.Vector3(1, 1, 1) }, uV: { value: 0 },
      uBk: { value: 0 }, uLk: { value: 0 }, uSun: { value: new THREE.Vector3(0.5, 0.5, 0) }, uAsp: { value: 1 } },
    fragmentShader: ['precision highp float; uniform sampler2D t, b, l; uniform float uC, uS, uE, uV, uBk, uLk, uAsp; uniform vec3 uSh, uLu, uSun; varying vec2 vUv;',
      'void main(){ vec4 s=texture2D(t,vUv); vec3 c=s.rgb;',
      '  if (uBk > 0.0) c += texture2D(b,vUv).rgb * uBk;',
      '  if (uLk > 0.0 && uSun.z > 0.0) { vec2 dir=(uSun.xy-vUv)*0.92/16.0; vec2 p=vUv; vec3 r=vec3(0.0); float w=1.0; for(int i=0;i<16;i++){ p+=dir; r+=texture2D(l,p).rgb*w; w*=0.93; } vec2 q=(vUv-uSun.xy)*vec2(uAsp,1.0); float fa=1.0-smoothstep(0.0,1.1,length(q)); c += r/16.0*uLk*uSun.z*(0.4+fa); }',
      '  c *= uE; float lm=dot(c,vec3(0.299,0.587,0.114)); c=mix(vec3(lm),c,uS); c=(c-0.5)*uC+0.5;',
      '  float k=smoothstep(0.15,0.85,lm); c*=mix(uSh,uLu,k);',
      '  vec2 v=vUv-0.5; c*=1.0-uV*dot(v,v)*1.6;',
      '  gl_FragColor=vec4(clamp(c,0.0,1.0),s.a); }'].join('\n') });
  function alvo(w, h, ms) { var r = new THREE.WebGLRenderTarget(w, h, { depthBuffer: !!ms, stencilBuffer: !!ms, samples: ms || 0 }); r.texture.minFilter = r.texture.magFilter = THREE.LinearFilter; return r; }
  function liberar() { [rt, rtA, rtB, rtL].forEach(function (r) { if (r) r.dispose(); }); rt = rtA = rtB = rtL = null; }
  function garantir() {
    var s = new THREE.Vector2(); renderer.getDrawingBufferSize(s); var w = Math.max(2, s.x), h = Math.max(2, s.y);
    if (rt && w === W && h === H) return; liberar(); W = w; H = h;
    rt = alvo(w, h, 4); var qw = Math.max(2, w >> 2), qh = Math.max(2, h >> 2); rtA = alvo(qw, qh); rtB = alvo(qw, qh); rtL = alvo(qw, qh);
  }
  function passe(mat, destino) { quad.material = mat; renderer.setRenderTarget(destino); renderer.render(tela, cam); }
  function ativo() { return cfg.grade !== 'nenhum' || cfg.bloom || cfg.luz; }
  renderer.info.autoReset = false; var stats = { calls: 0, triangles: 0 };
  var v3 = new THREE.Vector3(), dirCam = new THREE.Vector3();
  return {
    cfg: cfg, stats: stats, presets: Object.keys(PRESETS), ativo: ativo,
    render: function (sol) {
      renderer.info.reset();
      if (!ativo()) { renderer.setRenderTarget(null); renderer.render(scene, camera); stats.calls = renderer.info.render.calls; stats.triangles = renderer.info.render.triangles; return; }
      garantir();
      renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, camera); stats.calls = renderer.info.render.calls; stats.triangles = renderer.info.render.triangles;
      var P = PRESETS[cfg.grade] || PRESETS.nenhum, u = mFim.uniforms, temBr = cfg.bloom || cfg.luz;
      if (temBr) { mBright.uniforms.t.value = rt.texture; passe(mBright, rtL); }
      if (cfg.bloom) {
        mBlur.uniforms.t.value = rtL.texture; mBlur.uniforms.d.value.set(1.4 / rtL.width, 0); passe(mBlur, rtA);
        mBlur.uniforms.t.value = rtA.texture; mBlur.uniforms.d.value.set(0, 1.4 / rtL.height); passe(mBlur, rtB);
      }
      u.t.value = rt.texture; u.b.value = rtB.texture; u.l.value = rtL.texture; u.uBk.value = cfg.bloom ? cfg.bloomK : 0;
      u.uC.value = P.c; u.uS.value = P.s; u.uE.value = P.e; u.uSh.value.set(P.sh[0], P.sh[1], P.sh[2]); u.uLu.value.set(P.lu[0], P.lu[1], P.lu[2]); u.uV.value = P.v;
      var luz = 0;
      if (cfg.luz && sol) {
        camera.getWorldDirection(dirCam); var face = dirCam.dot(sol);
        v3.copy(camera.position).addScaledVector(sol, 1000).project(camera);
        luz = Math.max(0, Math.min(1, face * 1.6)) * Math.max(0, Math.min(1, sol.y * 4 + 0.35));
        u.uSun.value.set(v3.x * 0.5 + 0.5, v3.y * 0.5 + 0.5, luz);
      } else u.uSun.value.z = 0;
      u.uLk.value = cfg.luz ? cfg.luzK : 0; u.uAsp.value = W / H;
      passe(mFim, null);
    }
  };
}
