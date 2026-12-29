/* Áreas salvas: guarda só o desenho da área e os ajustes (nome, vértices, fonte, efeitos).
   Nenhuma imagem ou dado de relevo é gravado. Usa o banco SQLite do servidor local;
   se o servidor não tiver o banco, usa o armazenamento do navegador. */
const CHAVE = 'area3d.areas';
const local = {
  ler() { try { return JSON.parse(localStorage.getItem(CHAVE) || '[]'); } catch { return []; } },
  gravar(l) { localStorage.setItem(CHAVE, JSON.stringify(l)); }
};
async function api(caminho, opcoes) {
  const r = await fetch('api/areas' + caminho, opcoes);
  const tipo = r.headers.get('content-type') || '';
  if (!tipo.includes('json')) throw new Error('sem-api');
  const d = await r.json();
  if (!r.ok) throw new Error(d.erro || 'Erro ' + r.status);
  return d;
}
const json = (metodo, corpo) => ({ method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });

export const Banco = {
  origem: 'servidor',
  async listar() {
    try { this.origem = 'servidor'; return await api(''); }
    catch (e) {
      if (e.message !== 'sem-api' && !(e instanceof TypeError)) throw e;
      this.origem = 'navegador';
      return local.ler().map(({ id, nome, criada, m2 }) => ({ id, nome, criada, m2 })).sort((a, b) => b.criada - a.criada);
    }
  },
  async obter(id) {
    if (this.origem === 'servidor') return api('/' + id);
    const a = local.ler().find(x => x.id === id);
    if (!a) throw new Error('Área não encontrada.');
    return a;
  },
  async salvar(dados) {
    if (this.origem === 'servidor') return api('', json('POST', dados));
    const l = local.ler(), id = Math.max(0, ...l.map(x => x.id)) + 1;
    l.push({ ...dados, id, criada: Date.now() / 1000 }); local.gravar(l);
    return { id };
  },
  async renomear(id, nome) {
    if (this.origem === 'servidor') return api('/' + id, json('PUT', { nome }));
    local.gravar(local.ler().map(x => x.id === id ? { ...x, nome } : x));
  },
  async apagar(id) {
    if (this.origem === 'servidor') return api('/' + id, { method: 'DELETE' });
    local.gravar(local.ler().filter(x => x.id !== id));
  }
};
