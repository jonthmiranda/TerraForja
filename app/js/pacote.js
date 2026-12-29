/* Passa o último pacote "estilo jogo" do sistema para o visualizador, sem baixar e abrir à mão.
   Fica no armazenamento do navegador (IndexedDB), só neste computador. */
const BANCO = 'area3d-pacotes', LOJA = 'pacotes', CHAVE = 'ultimo';
const abrir = () => new Promise((ok, erro) => {
  const r = indexedDB.open(BANCO, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(LOJA);
  r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error);
});
export async function guardarPacote(blob) {
  try {
    const db = await abrir();
    await new Promise((ok, erro) => { const t = db.transaction(LOJA, 'readwrite'); t.objectStore(LOJA).put({ blob, quando: Date.now() }, CHAVE); t.oncomplete = ok; t.onerror = () => erro(t.error); });
    db.close(); return true;
  } catch { return false; }
}
export async function lerPacote() {
  const db = await abrir();
  const v = await new Promise((ok, erro) => { const r = db.transaction(LOJA).objectStore(LOJA).get(CHAVE); r.onsuccess = () => ok(r.result); r.onerror = () => erro(r.error); });
  db.close(); return v || null;
}
