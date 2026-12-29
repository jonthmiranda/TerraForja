/* Laudo de análise do terreno: junta os resultados da simulação num documento para imprimir ou salvar em PDF.
   Serve a quem compra ou vende terrenos, a quem planta ou cria e à Defesa Civil. */
import { NIVEIS_ALERTA, SOLOS, COBERTURA } from './hidro.js';

const f = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v)) ? '—' : Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const hhmm = s => { if (s === null || s === undefined || s < 0) return '—'; const m = Math.floor(s / 60); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const PADRAO = { constante: 'constante', pico: 'com pico (tempestade)', crescente: 'crescente' };

/* classificações simples, sempre referidas ao cenário simulado */
const classeDesl = e => e.fsMin < 1 && e.pctInst >= 1 ? 3 : (e.fsMin < 1.2 || e.pctInst >= 1) ? 2 : (e.fsMin < 1.5 || e.pctInst > 0) ? 1 : 0;
const classeAlag = e => (e.pctAlag >= 20 || e.profMax >= 1.5 || e.perigoMax >= 2.5) ? 3 : (e.pctAlag >= 5 || e.profMax >= .5 || e.perigoMax >= 1.25) ? 2 : (e.pctAlag >= 1 || e.profMax >= .25) ? 1 : 0;
const ROT_DESL = ['Baixa', 'Moderada', 'Alta', 'Muito alta'];
const ROT_ALAG = ['Baixo', 'Moderado', 'Alto', 'Muito alto'];
const COR = ['#2e9e5f', '#c9a227', '#e0822c', '#d63b40'];

export function montarLaudo(S, e, imagem, logo) {
  const { gr, pre, sim } = S, p = sim.p, T = pre.terreno, N = NIVEIS_ALERTA[Math.max(e.nivel, ...(sim.serie || []).map(r => r.nivel || 0))], nV = Math.max(1, pre.nValidos);
  const cel = gr.cell * gr.cell, ha = n => n * cel / 1e4;
  const solo = SOLOS[p.solo ?? 'residual'] ?? SOLOS.residual;
  /* zonas do terreno cruzando relevo, alagamento e estabilidade */
  let edif = 0, restr = 0, mecan = 0, media = 0, ingreme = 0, erosao = 0, alagCampo = 0, apt = 0;
  for (let i = 0; i < sim.N; i++) {
    if (!pre.valido[i]) continue;
    const d = pre.decl[i], h = sim.hmax[i], fs = sim.fsMin[i], cobr = gr.cobertura ? gr.cobertura[i] : 1;
    const risco = h >= .5 || fs < 1.2 || d > 30;
    if (d < 15 && h < .1 && fs >= 1.5) edif++;
    if (risco) restr++;
    if (d < 8) mecan++; else if (d < 20) media++; else ingreme++;
    if (d > 12 && cobr === 0) erosao++;
    if (h > .25) alagCampo++;
    if (d < 8 && h < .1 && fs >= 1.5) apt++;
  }
  const pc = n => 100 * n / nV;
  const cd = classeDesl(e), ca = classeAlag(e), pior = Math.max(cd, ca);
  const o = S.meta && S.meta.origem;
  const geo = (x, z) => o ? `${f(o.latitude - z / 111320, 5)}, ${f(o.longitude + x / (111320 * Math.cos(o.latitude * Math.PI / 180)), 5)}` : `${f(x, 0)} m, ${f(z, 0)} m`;

  const veredito = [
    'O terreno aguenta o cenário simulado, com folga.', 'O terreno aguenta o cenário com pontos de atenção localizados.', 'O terreno não aguenta o cenário sem intervenções: há áreas de risco relevante.', 'O terreno não aguenta o cenário: risco alto de desastre em parte da área.'][pior];
  const criticos = S.crit || { alagamento: [], deslizamento: [] };
  const recom = [];
  if (cd >= 2) recom.push('Encostas: evitar construir ou plantar nas áreas instáveis (mapa de risco); drenar a água de chuva para longe dos taludes; manter ou recuperar a vegetação; avaliar contenções e ouvir um geotécnico antes de qualquer corte ou aterro.');
  else if (cd === 1) recom.push('Encostas: a estabilidade é adequada, mas com pontos de atenção. Evite cortes e aterros nessas faixas sem projeto.');
  if (ca >= 2) recom.push('Alagamento: manter livres os caminhos naturais da água; evitar construir nas manchas de alagamento; prever bueiros, valas e bacias de detenção; elevar o piso de edificações acima da profundidade máxima simulada.');
  else if (ca === 1) recom.push('Alagamento: há poças e acúmulos pontuais. Uma drenagem simples (valas, bueiros) deve resolver.');
  if (pc(erosao) > 5) recom.push(`Solo exposto em declive: ${f(pc(erosao))} % da área tem solo descoberto em encostas acima de 12°. Cobrir com vegetação ou terraços reduz erosão e risco de deslizamento.`);
  if (T.pctPlanicie > 30) recom.push('Boa parte da área fica perto da altura do rio (planície inundável): confira a cota de cheia local antes de construir.');
  if (!recom.length) recom.push('Nenhuma intervenção especial é indicada para este cenário. Teste também cenários mais fortes (chuva muito forte e evento extremo) e a cheia do rio.');

  const tab = linhas => `<table>${linhas.map(l => `<tr><th>${l[0]}</th><td>${l[1]}</td></tr>`).join('')}</table>`;
  const tabCrit = (arr, tipo) => arr.length ? `<table><tr><th>#</th><th>Local (lat, lon)</th><th>${tipo === 'a' ? 'Profundidade máx.' : 'Fator de segurança'}</th></tr>${arr.map((c, k) => `<tr><td>${k + 1}</td><td>${geo(c.x, c.z)}</td><td>${tipo === 'a' ? f(c.valor, 2) + ' m' : f(c.valor, 2)}</td></tr>`).join('')}</table>` : '<p class="s">Nenhum ponto crítico neste cenário.</p>';
  const data = new Date().toLocaleString('pt-BR');

  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Laudo · ${esc(S.nome)}</title><style>
  *{box-sizing:border-box} body{font:13px/1.5 "Segoe UI",system-ui,sans-serif;color:#1c262c;margin:0;background:#eef2f4}
  .pag{max-width:900px;margin:0 auto;background:#fff;padding:28px 36px 40px}
  header{display:flex;align-items:center;gap:14px;border-bottom:3px solid #3aa0d8;padding-bottom:12px;margin-bottom:16px}
  header svg{width:52px;height:52px;background:#16222b;border-radius:12px;padding:5px} header h1{margin:0;font-size:22px} header p{margin:0;color:#5a6b74}
  h2{font-size:14px;text-transform:uppercase;letter-spacing:.07em;color:#3a5262;border-bottom:1px solid #d5dde2;padding-bottom:4px;margin:22px 0 8px}
  .ver{border-left:6px solid ${COR[pior]};background:#f5f8fa;padding:10px 14px;border-radius:0 8px 8px 0;font-size:15px;font-weight:600}
  .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:12px 0} .k{border:1px solid #d5dde2;border-radius:8px;padding:8px 10px} .k span{display:block;color:#5a6b74;font-size:11.5px} .k b{font-size:18px}
  table{border-collapse:collapse;width:100%;margin:6px 0} th,td{border-bottom:1px solid #e3e9ec;padding:4px 6px;text-align:left;vertical-align:top} th{width:44%;color:#4a5b64;font-weight:600}
  .s{color:#5a6b74;font-size:12px} img.mapa{width:100%;border:1px solid #d5dde2;border-radius:8px} ul{margin:6px 0;padding-left:20px}
  .barra{display:flex;gap:10px;margin-bottom:14px} .barra button{padding:8px 16px;font:inherit;border-radius:7px;border:1px solid #3aa0d8;background:#3aa0d8;color:#fff;cursor:pointer}
  @media print{body{background:#fff}.pag{padding:0;max-width:none}.barra{display:none} h2{break-after:avoid} table,.k,.ver{break-inside:avoid}}
  </style></head><body><div class="pag">
  <div class="barra"><button onclick="window.print()">Imprimir / salvar em PDF</button></div>
  <header>${logo}<div><h1>Laudo de análise do terreno</h1><p>Terraforja · ${esc(S.nome)} · gerado em ${data}</p></div></header>

  <h2>Conclusão</h2>
  <div class="ver">${veredito}</div>
  <div class="grid">
    <div class="k"><span>Chance de deslizamento</span><b style="color:${COR[cd]}">${ROT_DESL[cd]}</b></div>
    <div class="k"><span>Risco de alagamento</span><b style="color:${COR[ca]}">${ROT_ALAG[ca]}</b></div>
    <div class="k"><span>Nível de alerta no pior momento</span><b style="color:${N.cor}">${N.nome}</b></div>
    <div class="k"><span>Fator de segurança mínimo</span><b>${e.fsMin >= 9 ? '—' : f(e.fsMin, 2)}</b></div>
    <div class="k"><span>Área alagada (máx.)</span><b>${f(e.areaAlagMaxHa)} ha (${f(e.pctAlag)} %)</b></div>
    <div class="k"><span>Área instável</span><b>${f(e.areaInstHa, 2)} ha (${f(e.pctInst, 2)} %)</b></div>
  </div>
  <p class="s">As classes valem para o cenário simulado abaixo. Fator de segurança abaixo de 1 indica ruptura; entre 1 e 1,5, margem pequena. A "chance" é qualitativa: não é uma probabilidade estatística.</p>

  <h2>Cenário simulado</h2>
  ${tab([
    ['Chuva', `${f(p.serie ? e.pico : p.intens)} mm/h ${p.serie ? '(pico, pela previsão do tempo)' : ''} por ${f(p.dur)} h, padrão ${PADRAO[p.padrao] || p.padrao || 'constante'}`],
    ['Acumulado do evento', `${f(e.acum, 0)} mm (24 h: ${f(e.a24, 0)} mm)`],
    ['Umidade do solo antes da chuva', { seco: 'solo seco', normal: 'normal', saturado: 'solo saturado' }[p.umidade] || p.umidade || 'normal'],
    ['Solo das encostas / espessura', `${solo.nome || p.solo} · ${f(p.espessura ?? 1.5)} m`],
    ['Cheia do rio acima da calha', `${f(p.cheia || 0)} m`],
    ['Grade de cálculo', `${gr.nx} × ${gr.nz} células de ${f(gr.cell)} m`]
  ])}
  ${imagem ? `<img class="mapa" src="${imagem}" alt="Mapa da simulação"><p class="s">Mapa da camada exibida na tela no momento do laudo.</p>` : ''}

  <h2>Terreno</h2>
  ${tab([
    ['Área', `${f(T.areaHa)} ha`], ['Altitude', `${f(T.minH, 0)} a ${f(T.maxH, 0)} m (amplitude ${f(T.amplitude, 0)} m)`],
    ['Declividade média', `${f(T.declMedia)}°`], ['Declive acima de 30° / 45°', `${f(T.pct30)} % / ${f(T.pct45)} %`],
    ['Planície inundável (HAND < 5 m)', `${f(T.pctPlanicie)} %`], ['Rede de drenagem', `${f(T.drenagemKm)} km (${f(T.densidadeDren)} km/km²)`],
    ['Cobertura estimada (exposto · grama · arbusto · mata)', [0, 1, 2, 3].map(c => f(pre.cobPct ? pre.cobPct[c] : 0, 0)).join(' · ') + ' %']
  ])}

  <h2>Deslizamento de encostas</h2>
  ${tab([
    ['Chance', `<b style="color:${COR[cd]}">${ROT_DESL[cd]}</b>`], ['Fator de segurança mínimo', e.fsMin >= 9 ? '—' : f(e.fsMin, 2)],
    ['Área instável', `${f(e.areaInstHa, 2)} ha (${f(e.pctInst, 2)} %)`], ['Volume mobilizável', `${f(e.volDeslM3 / 1000, 1)} mil m³`],
    ['Alcance máximo estimado da massa', `${f(e.alcance, 0)} m`], ['Primeira ruptura', hhmm(e.tPrimeiraRuptura)]
  ])}
  ${tabCrit(criticos.deslizamento, 'd')}

  <h2>Alagamento</h2>
  ${tab([
    ['Risco', `<b style="color:${COR[ca]}">${ROT_ALAG[ca]}</b>`], ['Área alagada (máx.)', `${f(e.areaAlagMaxHa)} ha (${f(e.pctAlag)} % da área)`],
    ['Profundidade máxima / média', `${f(e.profMax, 2)} m / ${f(e.profMedia, 2)} m`], ['Velocidade máxima da água', `${f(e.velMax)} m/s`],
    ['Perigo máximo h·(v+0,5)', `${f(e.perigoMax, 2)} (${e.classePerigo})`], ['Primeiro alagamento', hhmm(e.tPrimeiroAlag)]
  ])}
  ${tabCrit(criticos.alagamento, 'a')}

  <h2>Para quem vai usar o terreno</h2>
  <p><b>Imobiliário e construção.</b> ${f(pc(edif))} % da área é plana o bastante (declive abaixo de 15°), não alaga e é estável no cenário: é a parte mais indicada para edificar. ${f(pc(restr))} % tem restrição (alaga com 0,5 m ou mais, fator de segurança abaixo de 1,2 ou declive acima de 30°). Cota mínima sugerida para pisos térreos nas áreas alagáveis: profundidade máxima simulada (${f(e.profMax, 2)} m) mais folga.</p>
  <p><b>Agricultura e pecuária.</b> ${f(pc(mecan))} % da área tem declive abaixo de 8° (mecanização fácil), ${f(pc(media))} % entre 8° e 20° (exige curvas de nível e terraços) e ${f(pc(ingreme))} % acima de 20° (indicada para mata ou pastagem permanente). ${f(pc(alagCampo))} % encharca (mais de 0,25 m) no cenário. ${f(pc(erosao))} % tem solo exposto em declive: risco de erosão.</p>
  <p><b>Defesa Civil.</b> Nível de alerta no pior momento: <b style="color:${N.cor}">${N.nome}</b>. ${N.acao}${e.dens ? ` Estimativa de ${f(e.expostos, 0)} pessoa(s) exposta(s) (${f(e.domicilios, 0)} domicílio(s)) com a densidade informada de ${f(e.dens, 0)} hab/ha.` : ' Informe a densidade populacional na tela para estimar pessoas expostas.'}</p>

  <h2>Recomendações</h2>
  <ul>${recom.map(r => `<li>${r}</li>`).join('')}</ul>

  <h2>Método e limites</h2>
  <p class="s">Chuva efetiva por célula: SCS-CN, com vegetação estimada da imagem e umidade do solo. Água na superfície: ondas de águas rasas (formulação inercial, Bates et al., 2010), com drenagem, bueiros e obras importados ou marcados. Perigo: h·(v+0,5) (Defra FD2320). Estabilidade de encostas: talude infinito com poropressão, considerando solo, espessura, raízes e umidade. Este laudo é uma triagem com base em modelo simplificado e no relevo do pacote (${f(gr.cell)} m por célula). Não substitui estudo hidrológico, laudo geotécnico, sondagem de campo, licenciamento nem os alertas oficiais (CEMADEN, INMET, Defesa Civil 199).</p>
  </div></body></html>`;
}
