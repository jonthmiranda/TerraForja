/* Interface da IA de melhoria: recebe um canvas e devolve outro com o dobro do tamanho. */
let trabalhador = null, proximo = 0;
const espera = new Map();

function iniciar() {
  trabalhador = new Worker(new URL('./ia-worker.js', import.meta.url), { type: 'module' });
  trabalhador.onmessage = ({ data }) => {
    const p = espera.get(data.id); espera.delete(data.id);
    if (data.erro) p.erro(new Error('IA: ' + data.erro)); else p.ok(data.rgba);
  };
  trabalhador.onerror = e => {
    for (const p of espera.values()) p.erro(new Error('A IA não pôde iniciar: ' + (e.message || 'erro no worker')));
    espera.clear(); trabalhador.terminate(); trabalhador = null;
  };
}

export async function ampliar(tela, forca = 1) {
  if (!trabalhador) iniciar();
  const l = tela.width, a = tela.height;
  const rgba = tela.getContext('2d').getImageData(0, 0, l, a).data;
  const id = ++proximo;
  const r = await new Promise((ok, erro) => {
    espera.set(id, { ok, erro });
    trabalhador.postMessage({ id, rgba, l, a, forca }, [rgba.buffer]);
  });
  const s = document.createElement('canvas'); s.width = l * 2; s.height = a * 2;
  s.getContext('2d').putImageData(new ImageData(r, l * 2, a * 2), 0, 0);
  return s;
}
