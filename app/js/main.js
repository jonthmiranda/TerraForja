import * as THREE from 'three';
import { MapControls } from '../vendor/addons/controls/MapControls.js';
import { Rotulos } from './rotulos.js';
import { Sombras } from './sombras.js';
import { uniformes, definirParede } from './detalhe.js';
import { lerCoordenadas } from './geo.js';
import { Area, autoIntersecta, importarArea } from './area.js';
import { FONTES, Imagens, relevo, CREDITO_RELEVO } from './fontes.js';
import { Mundo } from './mundo.js';
import { Jogador } from './jogador.js';
import { geojson } from './exportar.js';
import { Zip } from './zip.js';
import { exportarJogo, planoJogo, NIVEIS } from './jogo.js';
import { Banco } from './banco.js';
import { guardarPacote } from './pacote.js';

const $ = id => document.getElementById(id);
const aviso = t => { $('status').textContent = t; };
const L = window.L;

/* ---------- fonte de imagem ---------- */
function fonteAtual() {
  return FONTES[$('fonte').value] || FONTES.esri;
}

/* ---------- mapa e desenho da área ---------- */
const mapa = L.map('mapa', { zoomControl: false, doubleClickZoom: false }).setView([-26.7753, -51.015], 14);
L.control.zoom({ position: 'bottomright' }).addTo(mapa);
let camada = null;
function trocarFonte() {
  let f;
  f = fonteAtual();
  camada?.remove();
  camada = L.tileLayer(f.url, { maxNativeZoom: f.zoom, maxZoom: 21, attribution: f.credito }).addTo(mapa);
  /* se nenhuma imagem do mapa carregar, mostra o motivo provável em vez de um mapa vazio */
  let ok = 0, falhas = 0;
  camada.on('tileload', () => { ok++; });
  camada.on('tileerror', () => {
    if (++falhas === 6 && !ok) aviso(`Não consegui baixar o mapa de ${new URL(f.url.replace(/\{.\}/g, '0')).host}. Verifique a internet, o firewall, o antivírus ou o bloqueador de anúncios, ou troque a fonte da imagem.`);
  });
}
$('fonte').onchange = () => { trocarFonte(); if (mundo) voltar(); };
trocarFonte();

/* nomes sobre o mapa de seleção (somente visualização) */
mapa.createPane('nomes').style.cssText = 'z-index:350;pointer-events:none';
const camadasNomes = ['Reference/World_Boundaries_and_Places', 'Reference/World_Transportation'].map(c =>
  L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${c}/MapServer/tile/{z}/{y}/{x}`,
    { pane: 'nomes', maxNativeZoom: 19, maxZoom: 21, attribution: 'Referências: Esri' }));
function nomesNoMapa() { camadasNomes.forEach(c => $('nomesMapa').checked ? c.addTo(mapa) : c.remove()); }
$('nomesMapa').onchange = nomesNoMapa; nomesNoMapa();

let pontos = [], modo = null, forma = null, area = null;
const marcas = L.layerGroup().addTo(mapa);
function redesenhar() {
  forma?.remove(); marcas.clearLayers(); area = null;
  pontos.forEach((p, i) => {
    const m = L.marker(p, { draggable: true, icon: L.divIcon({ className: '', html: '<div style="width:12px;height:12px;border-radius:6px;background:#e8862e;border:2px solid #fff"></div>', iconSize: [12, 12] }) });
    m.on('dragend', () => { const q = m.getLatLng(); pontos[i] = [q.lat, q.lng]; redesenhar(); }).addTo(marcas);
  });
  forma = pontos.length > 1 ? L.polygon(pontos, { color: '#e8862e', weight: 2, fillOpacity: .15, interactive: false }).addTo(mapa) : null;
  let texto = pontos.length ? `${pontos.length} ponto(s)` : '';
  if (pontos.length >= 3) {
    const a = new Area(pontos.slice());
    if (autoIntersecta(a.anel)) texto = 'As bordas se cruzam. Ajuste os pontos.';
    else if (a.m2 < 100) texto = 'Área pequena demais (mínimo 100 m²).';
    else {
      area = a;
      const [x0, z0, x1, z1] = a.caixa;
      texto = `Área: ${a.m2 < 1e6 ? (a.m2 / 1e4).toFixed(2) + ' ha' : (a.m2 / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' km²'}\nExtensão: ${(x1 - x0).toFixed(0)} × ${(z1 - z0).toFixed(0)} m`;
      if (Math.max(x1 - x0, z1 - z0) > 400000) texto += '\nAcima de ~400 km a distorção de escala passa de 0,05%.';
    }
  }
  $('medidas').textContent = texto; $('gerar').disabled = !area;
}
function definirModo(m) {
  modo = m;
  $('poligono').classList.toggle('ativo', m === 'poligono');
  $('retangulo').classList.toggle('ativo', m === 'retangulo');
}
$('poligono').onclick = () => { pontos = []; redesenhar(); definirModo('poligono'); aviso('Clique no mapa para marcar os vértices. Os pontos podem ser arrastados.'); };
$('retangulo').onclick = () => { pontos = []; redesenhar(); definirModo('retangulo'); aviso('Clique em dois cantos opostos.'); };
mapa.on('click', e => {
  if (!modo) return;
  const p = [e.latlng.lat, e.latlng.lng];
  pontos.push(p);
  if (modo === 'retangulo' && pontos.length === 2) {
    const [a, b] = pontos;
    pontos = [a, [a[0], b[1]], b, [b[0], a[1]]]; definirModo(null);
  }
  redesenhar();
});
$('desfazer').onclick = () => { pontos.pop(); redesenhar(); };
$('limpar').onclick = () => { pontos = []; definirModo(null); redesenhar(); aviso(''); };
let buscando = false;
$('ir').onclick = async () => {
  const texto = $('coord').value.trim();
  if (!texto || buscando) return;
  try { mapa.setView(lerCoordenadas(texto), 16); aviso(''); return; } catch { /* não são coordenadas: busca pelo nome */ }
  buscando = true; $('ir').disabled = true; aviso('Buscando...');
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=pt-BR&q=' + encodeURIComponent(texto));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const [achado] = await r.json();
    if (!achado) { aviso('Lugar não encontrado. Tente incluir o estado ou o país.'); return; }
    const [s, n, o, l] = achado.boundingbox.map(Number);
    mapa.fitBounds([[s, o], [n, l]], { maxZoom: 16 }); aviso(achado.display_name);
  } catch (e) { aviso('Falha na busca: ' + e.message); }
  finally { buscando = false; $('ir').disabled = false; }
};
$('coord').onkeydown = e => { if (e.key === 'Enter') $('ir').click(); };
$('importar').onchange = async e => {
  const arq = e.target.files[0]; e.target.value = '';
  if (!arq) return;
  try {
    pontos = importarArea(await arq.text()); definirModo(null); redesenhar();
    mapa.fitBounds(pontos, { paddingTopLeft: [420, 20] }); aviso('Área importada.');
  } catch (err) { aviso(err.message); }
};
function baixar(nome, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$('salvar').onclick = () => area ? baixar('area.geojson', new Blob([JSON.stringify(geojson(area.vertices))])) : aviso('Desenhe uma área primeiro.');

/* ---------- abas do painel ---------- */
function aba(nome) {
  document.querySelectorAll('#abas button').forEach(b => b.classList.toggle('ativa', b.dataset.aba === nome));
  for (const n of ['area', 'imagem', 'exportar']) $('aba-' + n).hidden = n !== nome;
  $('conteudo').scrollTop = 0;
}
document.querySelectorAll('#abas button').forEach(b => { b.onclick = () => aba(b.dataset.aba); });
const liberarAbas = on => { for (const n of ['imagem', 'exportar']) document.querySelector(`#abas [data-aba=${n}]`).disabled = !on; };

/* ---------- áreas salvas (só contorno e ajustes) ---------- */
const textoArea = m2 => m2 == null ? '' : m2 < 1e6 ? (m2 / 1e4).toFixed(1).replace('.', ',') + ' ha' : (m2 / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' km²';
const SOMBRAS = ['sombraPreencher', 'sombraCopiar', 'sombraRelevo', 'sombraResto'];
let sombrasAoGerar = false;
const ajustesAtuais = () => ({
  fonte: $('fonte').value,
  imagem: ajuste(),
  semSombra: $('semSombra').checked, sombras: Object.fromEntries(SOMBRAS.map(i => [i, $(i).value])), solAuto: $('solAuto').checked,
  sol: [$('solAzimute').value, $('solElevacao').value], exportacao: { nivel: $('nivelJogo').value }
});
function restaurarAjustes(a = {}) {
  const pôr = (id, v) => { if (v !== undefined && v !== null && $(id)) $(id).value = v; };
  if (a.fonte) { pôr('fonte', FONTES[a.fonte] ? a.fonte : 'esri'); trocarFonte(); }
  const im = a.imagem || {};
  for (const k of ['dx', 'dz', 'brilho', 'contraste', 'saturacao']) pôr(k, im[k]);
  for (const i of SOMBRAS) { pôr(i, a.sombras?.[i]); $(i + 'Valor').textContent = $(i).value + '%'; }
  if (a.solAuto !== undefined) { $('solAuto').checked = !!a.solAuto; $('solAzimute').disabled = $('solElevacao').disabled = $('solAuto').checked; }
  if (a.sol) { pôr('solAzimute', a.sol[0]); pôr('solElevacao', a.sol[1]); }
  sombrasAoGerar = !!a.semSombra;
  const e = a.exportacao || {};
  if (NIVEIS[e.nivel]) $('nivelJogo').value = e.nivel;
  if (area) estimar();
}
async function listarAreas() {
  const ul = $('listaAreas');
  try {
    const lista = await Banco.listar();
    ul.replaceChildren();
    if (!lista.length) { const li = document.createElement('li'); li.className = 'vazio'; li.textContent = 'Nenhuma área salva ainda.'; ul.append(li); return; }
    for (const a of lista) {
      const li = document.createElement('li'), nome = document.createElement('div'), t = document.createElement('b'), d = document.createElement('span');
      nome.className = 'nome'; t.textContent = a.nome; t.title = a.nome;
      d.textContent = [textoArea(a.m2), new Date(a.criada * 1000).toLocaleDateString('pt-BR')].filter(Boolean).join(' · ');
      nome.append(t, d); li.append(nome);
      for (const [rotulo, acao] of [['Abrir', () => abrirArea(a.id)], ['Renomear', () => renomearArea(a)], ['Excluir', () => excluirArea(a)]]) {
        const b = document.createElement('button'); b.textContent = rotulo; b.onclick = acao; li.append(b);
      }
      ul.append(li);
    }
  } catch (e) { aviso('Áreas salvas: ' + e.message); }
}
async function abrirArea(id) {
  try {
    const a = await Banco.obter(id);
    pontos = a.vertices; definirModo(null); restaurarAjustes(a.ajustes); redesenhar();
    mapa.fitBounds(pontos, { paddingTopLeft: [420, 20] }); $('nomeArea').value = ''; aviso(`Área "${a.nome}" aberta. Nada foi baixado ainda.`);
  } catch (e) { aviso(e.message); }
}
async function renomearArea(a) {
  const nome = prompt('Novo nome da área:', a.nome);
  if (!nome?.trim()) return;
  try { await Banco.renomear(a.id, nome.trim()); await listarAreas(); } catch (e) { aviso(e.message); }
}
async function excluirArea(a) {
  if (!confirm(`Excluir "${a.nome}" das áreas salvas?`)) return;
  try { await Banco.apagar(a.id); await listarAreas(); } catch (e) { aviso(e.message); }
}
$('salvarArea').onclick = async () => {
  if (!area) { aviso('Marque uma área primeiro.'); return; }
  const nome = $('nomeArea').value.trim() || `Área de ${textoArea(area.m2)}`;
  try {
    await Banco.salvar({ nome, vertices: pontos, m2: area.m2, ajustes: ajustesAtuais() });
    $('nomeArea').value = ''; aviso(`"${nome}" salva.`); await listarAreas();
  } catch (e) { aviso(e.message); }
};
$('nomeArea').onkeydown = e => { if (e.key === 'Enter') $('salvarArea').click(); };
listarAreas();

/* ---------- 3D ---------- */
let render = null, cena, camera, jogador, controles, mundo = null, trena = [];
const rotulos = new Rotulos($('rotulos'));
function iniciar3d() {
  if (render) return;
  render = new THREE.WebGLRenderer({ canvas: $('tela'), antialias: false, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
  cena = new THREE.Scene(); cena.background = new THREE.Color(0x9fc4e0); cena.fog = new THREE.Fog(0x9fc4e0, 1000, 8000);
  camera = new THREE.PerspectiveCamera(72, 1, .2, 1e7);
  jogador = new Jogador(camera);
  controles = new MapControls(camera, $('tela'));
  Object.assign(controles, { enableDamping: true, dampingFactor: .12, zoomToCursor: true, screenSpacePanning: false, maxPolarAngle: Math.PI * .49, minDistance: 5, zoomSpeed: 1.4 });
  redimensionar();
  render.setAnimationLoop(quadro);
}
let escala = 1;
function redimensionar() {
  if (!render) return;
  render.setPixelRatio($('nitidez').value === 'maxima' ? Math.min(devicePixelRatio, 2) : Math.min(devicePixelRatio, 1) * escala); render.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
}
addEventListener('resize', redimensionar);

const ajuste = () => ({ dx: +$('dx').value || 0, dz: +$('dz').value || 0, brilho: +$('brilho').value || 100, contraste: +$('contraste').value || 100, saturacao: $('saturacao').value === '' ? 100 : +$('saturacao').value });
let base = 0, falhas = '';

let sombras = null;
function criarMundo() {
  if (mundo) { cena.remove(mundo.grupo); mundo.descartar(); }
  falhas = '';
  const imagens = new Imagens(fonteAtual());
  imagens.sombras = sombras;
  mundo = new Mundo(area, imagens, ajuste(), base, e => { falhas = e.message; aviso(e.message); },
    Math.min($('nitidez').value === 'maxima' ? 16 : 4, render.capabilities.getMaxAnisotropy()));
  mundo.ia.ligada = true; mundo.ia.forca = 1;
  cena.add(mundo.grupo);
}

$('gerar').onclick = async () => {
  if (!area) return;
  $('gerar').disabled = true;
  try {
    fonteAtual(); aviso('Carregando relevo e imagem...');
    const alt = await relevo(area.proj, -1, -1, 1, 1, 30);
    base = Math.round(alt(0, 0));
    iniciar3d(); criarMundo(); jogador.nascer(mundo); enquadrar(false); carregarNomes();
    $('mostrarPainel').hidden = false; limparTrena(); definirModo(null);
    $('mapa').hidden = true; $('tela').hidden = false; $('edicao').hidden = true; $('pronto').hidden = false;
    $('credito').textContent = `${fonteAtual().credito} · ${CREDITO_RELEVO}`;
    liberarAbas(true); estimar(); aviso('');
    if (sombrasAoGerar) { sombrasAoGerar = false; $('semSombra').checked = true; aplicarSombras(); }
  } catch (e) { console.error(e); aviso(e.message); }
  finally { $('gerar').disabled = !area; }
};
/* Posiciona a câmera livre para ver a área inteira. */
let ultimaVista = false;
function enquadrar(deCima = ultimaVista) {
  ultimaVista = deCima;
  const [x0, z0, x1, z1] = area.caixa, dx = Math.max(x1 - x0, 60), dz = Math.max(z1 - z0, 60);
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, y = mundo.altura(cx, cz) ?? 0;
  /* a área ocupa só a parte da tela que não está coberta pelo menu */
  const pw = $('painel').hidden ? 0 : $('painel').offsetWidth, W = innerWidth, H = innerHeight;
  const a = Math.max(.3, (W - pw) / H), t = Math.tan(camera.fov * Math.PI / 360);
  camera.setViewOffset(W, H, -pw / 2, 0, W, H);
  const d = Math.max(dx / a, dz * (deCima ? 1 : 1.1)) / (2 * t) * 1.12 + (deCima ? 0 : dz * .1);
  controles.target.set(cx, y, cz);
  if (deCima) camera.position.set(cx, y + d, cz + d * .001);
  else camera.position.set(cx, y + d * .62, cz + d * .78);
  controles.maxDistance = Math.max(controles.maxDistance || 0, d * 4 + 2000);
  controles.update();
}
$('vistaTopo').onclick = () => enquadrar(true);
$('vistaGeral').onclick = () => enquadrar(false);
addEventListener('resize', () => { if (area && mundo && !$('tela').hidden) enquadrar(); });

function carregarNomes() {
  $('nomesEstado').textContent = 'Baixando nomes...';
  rotulos.carregar(area, base).then(n => {
    $('nomesEstado').textContent = n ? `${n} nomes (© colaboradores do OpenStreetMap)` : 'Nenhum nome mapeado nesta região.';
  }).catch(e => { $('nomesEstado').textContent = e.message + ' Desmarque e marque para tentar de novo.'; });
}
$('nomes').onchange = () => {
  rotulos.visiveis = $('nomes').checked;
  if (rotulos.visiveis && mundo && !rotulos.lista.length) carregarNomes();
};
uniformes.forcaDetalhe.value = 1;
$('mostrarPainel').onclick = () => {
  $('painel').hidden = !$('painel').hidden;
  $('mostrarPainel').textContent = $('painel').hidden ? 'Mostrar menu' : 'Ocultar menu';
  if (area && mundo) enquadrar();
};

function voltar() {
  if (cancelador) return;
  sombras = null; ajustarParedes(); $('semSombra').checked = false; $('sombraMostrar').checked = false; $('sombraEstado').textContent = '';
  rotulos.descartar(); $('mostrarPainel').hidden = true; $('mostrarPainel').textContent = 'Ocultar menu'; $('painel').hidden = false;
  if (mundo) { cena.remove(mundo.grupo); mundo.descartar(); mundo = null; }
  limparTrena();
  $('mapa').hidden = false; $('tela').hidden = true; $('edicao').hidden = false; $('pronto').hidden = true;
  liberarAbas(false); aba('area'); mapa.invalidateSize(); aviso('');
}
$('voltar').onclick = voltar;
/* a correção de sombras é calibrada uma vez para a área inteira */
let calibrando = false, repetir = false;
const controlesSombra = ['sombraPreencher', 'sombraCopiar', 'sombraRelevo', 'sombraResto'];
function ajustarParedes() { uniformes.forcaParede.value = sombras?.sintese && $('paredes').checked && !$('sombraMostrar').checked ? 1 : 0; }
$('paredes').onchange = ajustarParedes;
async function aplicarSombras() {
  if (!mundo || cancelador) return;
  /* mudança feita durante a análise: aplica de novo ao terminar */
  if (calibrando) { repetir = true; return; }
  calibrando = true;
  const travados = ['aplicar', 'exportar', 'voltar', 'fonte'];
  travados.forEach(i => $(i).disabled = true);
  const estado = $('sombraEstado');
  try {
    let nova = null;
    if ($('semSombra').checked) {
      estado.textContent = 'Removendo sombras, aguarde...';
      const sol = $('solAuto').checked ? null
        : { azimute: +$('solAzimute').value || 0, elevacao: Math.max(10, Math.min(85, +$('solElevacao').value || 45)) };
      nova = await Sombras.calibrar(area, new Imagens(fonteAtual()), ajuste(), {
        relevo: $('sombraRelevo').value / 100, restantes: $('sombraResto').value / 100,
        preencher: $('sombraPreencher').value / 100, copiar: $('sombraCopiar').value / 100, mostrar: $('sombraMostrar').checked, sol
      });
      $('solAzimute').value = nova.azimute; $('solElevacao').value = nova.elevacao;
      estado.textContent = `Ligado. Sol: direção ${nova.azimute}°, altura ${nova.elevacao}°.` +
        (nova.confianca < .25 ? '\nPosição do sol incerta: veja os ajustes avançados.' : '') +
        '\nO resultado aparece bloco a bloco.';
    } else estado.textContent = 'Desligado: imagem original.';
    sombras = nova;
    queueMicrotask(estimar);
    if (sombras?.sintese) definirParede(sombras.sintese, sombras.recortes[0], Math.min(8, render.capabilities.getMaxAnisotropy()));
    ajustarParedes();
    if (mundo) criarMundo();
  } catch (e) { console.error(e); estado.textContent = e.message; }
  finally {
    calibrando = false; travados.forEach(i => $(i).disabled = false);
    if (repetir) { repetir = false; aplicarSombras(); }
  }
}
$('semSombra').onchange = aplicarSombras;
for (const id of controlesSombra) {
  $(id).oninput = () => { $(id + 'Valor').textContent = $(id).value + '%'; };
  $(id).onchange = () => { $('semSombra').checked = true; aplicarSombras(); };
}
$('sombraMostrar').onchange = () => { $('semSombra').checked = true; aplicarSombras(); };
for (const id of ['solAzimute', 'solElevacao']) $(id).onchange = () => { if ($('semSombra').checked) aplicarSombras(); };
$('solAuto').onchange = () => {
  $('solAzimute').disabled = $('solElevacao').disabled = $('solAuto').checked;
  if ($('semSombra').checked) aplicarSombras();
};
$('aplicar').onclick = async () => {
  if (cancelador) return;
  if (sombras) await aplicarSombras(); else criarMundo();
};
/* O modo andar saiu desta tela: agora fica no Criador de jogos. Aqui só se navega pelo mapa. */
const andando = () => false;

function limparTrena() {
  for (const t of trena) { cena.remove(t.o); t.o.geometry.dispose(); t.o.material.dispose(); }
  trena = [];
}
addEventListener('keydown', e => {
  if (!mundo || e.repeat || ['INPUT', 'SELECT'].includes(e.target.tagName) && !andando()) return;
  const caixa = { KeyN: 'nomes' }[e.code];
  if (caixa) { $(caixa).checked = !$(caixa).checked; $(caixa).onchange(); }
});
let antes = performance.now(), quadros = 0, soma = 0, fps = 60;
function quadro(agora) {
  const real = Math.max(0, (agora - antes) / 1000), dt = Math.min(.1, real); antes = agora;
  if (!mundo) return;
  const [x0, z0, x1, z1] = area.caixa, ext = Math.max(x1 - x0, z1 - z0);
  if (andando()) {
    jogador.passo(dt);
    const altura = Math.max(0, jogador.y - (mundo.altura(jogador.x, jogador.z) ?? jogador.y));
    cena.fog.near = 2000 + altura * 4; cena.fog.far = 12000 + altura * 20;
  } else {
    controles.update();
    /* a câmera livre nunca atravessa o chão */
    const sob = mundo.altura(camera.position.x, camera.position.z);
    if (sob !== null && camera.position.y < sob + 2) camera.position.y = sob + 2;
    /* o ponto de giro acompanha o relevo, para zoom e rotação ficarem naturais */
    const alvo = mundo.altura(controles.target.x, controles.target.z);
    if (alvo !== null) {
      const d = (alvo - controles.target.y) * Math.min(1, dt * 4);
      controles.target.y += d; camera.position.y += d;
    }
    const longe = camera.position.distanceTo(controles.target);
    cena.fog.near = longe * 4 + 3000; cena.fog.far = longe * 15 + 20000;
  }
  mundo.atualizar(camera.position);
  camera.updateMatrixWorld();
  rotulos.desenhar(camera, mundo, innerWidth, innerHeight);
  render.render(cena, camera);
  const ia = mundo.ia;
  const estadoIA = ia.erro || (!ia.ligada ? 'IA desligada: imagem original.' :
    (ia.ocupada || ia.faltam) ? `Melhorando... ${ia.prontos} bloco(s) melhorados, ${ia.faltam} na fila${ia.total ? ` (${Math.round(100 * (ia.total - ia.faltam) / ia.total)}%)` : ''}.` : `Completo: ${ia.prontos} bloco(s) melhorados, fila vazia.`);
  if ($('iaEstado').textContent !== estadoIA) $('iaEstado').textContent = estadoIA;

  quadros++; soma += real;
  if (soma >= 1) {
    fps = quadros / soma; quadros = 0; soma = 0;
    const nova = fps < 28 ? Math.max(.5, escala - .1) : fps > 52 ? Math.min(1, escala + .1) : escala;
    if (nova !== escala) { escala = nova; redimensionar(); }
  }
  if (!andando()) return;
  const [lat, lon] = area.proj.paraGeo(jogador.x, jogador.z);
  let t = `${fps.toFixed(0)} FPS  ${(render.info.render.triangles / 1000).toFixed(0)}k tri\n${lat.toFixed(6)}, ${lon.toFixed(6)}\n` +
    `Altitude ${(jogador.y + base).toFixed(1)} m${jogador.voando ? `\nVoando a ${jogador.velVoo.toFixed(0)} m/s` : ''}`;
  if (mundo.pendentes) t += '\nCarregando...';
  t += `\nIA ${ia.ligada ? 'ligada' : 'desligada'}${ia.ligada && ia.ocupada ? ' (melhorando)' : ''}`;
  if (falhas && mundo.pendentes) t += '\n' + falhas;
  const ref = rotulos.referencia(jogador.x, jogador.z);
  if (ref) t += '\n' + ref;
  t += `\nCâmera a ${jogador.olhos.toFixed(1)} m do chão`;
  if (trena.length) {
    const a = trena[0], b = trena[1] || jogador;
    t += `\nTrena: ${Math.hypot(b.x - a.x, b.z - a.z).toFixed(2)} m horizontal, desnível ${(b.y - a.y).toFixed(2)} m`;
  }
  $('info').textContent = t;
}

/* ---------- exportação ---------- */
let cancelador = null;
function estimar() {
  if (!area) return;
  const p = planoJogo(area, $('nivelJogo').value, fonteAtual()), mb = p.bytes / 1e6;
  const n = x => (x < 10 ? x.toFixed(1) : x.toFixed(0)).replace(/\.0$/, '');
  $('estimativa').textContent = `≈ ${mb < 10 ? mb.toFixed(1) : mb.toFixed(0)} MB em ${p.quantos} bloco(s)\n` +
    `Imagem-base: ${n(p.tam / p.px)} m por pixel;\nRelevo: um ponto a cada ${n(p.tam / p.celulas)} m.` +
    (!sombras && $('semSombra').checked ? '\nAguarde a remoção de sombras terminar.' : '');
}
for (const id of ['nivelJogo', 'zup']) $(id).addEventListener('change', estimar);

$('exportar').onclick = async () => {
  if (cancelador || !mundo) return;
  if (calibrando) { aviso('Aguarde a remoção de sombras terminar.'); return; }
  if (sombras && $('sombraMostrar').checked) { aviso('Desmarque "Mostrar em rosa" antes de exportar.'); return; }
  cancelador = new AbortController();
  const travados = ['exportar', 'voltar', 'aplicar', 'fonte', 'nivelJogo', 'semSombra', 'sombraMostrar', 'sombraPreencher', 'sombraCopiar', 'sombraRelevo', 'sombraResto'];
  travados.forEach(i => $(i).disabled = true); $('cancelar').disabled = false;
  try {
    let zip = null, gravar;
    /* até ~200 MB o ZIP é mais seguro: pastas sincronizadas (OneDrive, antivírus) costumam
       alterar os arquivos durante a gravação e o navegador recusa */
    const estimado = planoJogo(area, $('nivelJogo').value).bytes;
    if (window.showDirectoryPicker && estimado > 200e6) {
      const escolhida = await window.showDirectoryPicker({ mode: 'readwrite' });
      const pasta = await escolhida.getDirectoryHandle(`area3d_${new Date().toISOString().replace(/[:.]/g, '-')}`, { create: true });
      gravar = async (nome, dados) => {
        for (let tentativa = 0; ; tentativa++) {
          try {
            const w = await (await pasta.getFileHandle(nome, { create: true })).createWritable();
            await w.write(dados); await w.close(); return;
          } catch (e) {
            if (tentativa >= 4) throw new Error(`Não foi possível gravar "${nome}" nesta pasta (${e.message}). Escolha uma pasta fora do OneDrive/Dropbox, ou exporte um tamanho menor para sair em ZIP.`);
            await new Promise(r => setTimeout(r, 300 * (tentativa + 1)));
          }
        }
      };
    } else {
      zip = new Zip(); gravar = (nome, dados) => zip.adicionar(nome, dados);
    }
    const r = await exportarJogo({ mundo, nivel: $('nivelJogo').value, zup: $('zup').checked, credito: fonteAtual().credito, gravar, progresso: aviso, sinal: cancelador.signal, forcaIA: 1, pegadas: window.__pegadas || null, detPred: $('detPred') ? $('detPred').checked : true });
    if (zip) {
      const pacote = zip.gerar(); await guardarPacote(pacote); ultimoZip = pacote;
      $('pacoteInfo').textContent = `${r.blocos} bloco(s), ${(r.bytes / 1e6).toFixed(1)} MB. Pronto para abrir`;
      $('pacoteInfo').textContent += textoAgua(r.agua);
      if (r.cena) $('pacoteInfo').textContent += ` · ${r.cena.predios} prédio(s), ${r.cena.vias} via(s), ${r.cena.pontes} ponte(s)${r.cena.aviso ? ' — ' + r.cena.aviso : ''}`;
      $('baixarPacote').hidden = false; $('pacotePronto').hidden = false;
      aviso(`Modelo 3D pronto: ${r.blocos} bloco(s), ${(r.bytes / 1e6).toFixed(1)} MB. Abra no Visualizador de mapas ou na Simulação, ou baixe se precisar.`);
    } else {
      ultimoZip = null; $('pacoteInfo').textContent = `${r.blocos} bloco(s), ${(r.bytes / 1e6).toFixed(1)} MB, gravados na pasta escolhida (pacote grande demais para guardar no navegador).`;
      $('baixarPacote').hidden = true; $('pacotePronto').hidden = false;
      aviso(`Exportação concluída: ${r.blocos} bloco(s), ${(r.bytes / 1e6).toFixed(1)} MB.`);
    }
  } catch (e) {
    console.error(e); aviso(e.name === 'AbortError' ? 'Exportação cancelada.' : e.message);
  } finally {
    cancelador = null; travados.forEach(i => $(i).disabled = false); $('cancelar').disabled = true;
  }
};
$('cancelar').onclick = () => cancelador?.abort();
let ultimoZip = null;
function textoAgua(a) {
  if (!a) return '';
  if (a.falhouOSM) return `\nÁgua: não consegui consultar o OpenStreetMap, só a imagem foi usada (${a.ha.toFixed(1)} ha). Verifique a internet e exporte de novo.`;
  if (!a.blocos) return '\nÁgua: nenhum rio, lago ou mar encontrado nesta área.';
  return `\nÁgua: ${a.ha.toFixed(1)} ha reconhecidos (${a.osm} rio(s)/lago(s) e ${a.costa} trecho(s) de costa no OpenStreetMap).`;
}
$('baixarPacote').onclick = () => ultimoZip ? baixar('area3d.zip', ultimoZip) : aviso('Exporte primeiro.');

window.area3d = { get mundo() { return mundo; }, get jogador() { return jogador; }, get camera() { return camera; }, get controles() { return controles; }, mapa };

$('pegadas')?.addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { window.__pegadas = JSON.parse(await f.text()); $('pegadasInfo').textContent = `${f.name}: ${(window.__pegadas.features || []).length} pegadas carregadas.`; }
  catch { window.__pegadas = null; $('pegadasInfo').textContent = 'Não consegui ler esse arquivo como GeoJSON.'; }
});
