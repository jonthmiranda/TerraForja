/* Executa a rede neural fora da thread principal, para a caminhada não travar. */
import * as ort from '../vendor/ort/ort.wasm.min.mjs';

ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
ort.env.wasm.numThreads = 1;
let sessao = null;

const carregar = () => sessao || (sessao = ort.InferenceSession.create(
  new URL('../modelos/melhorador.onnx', import.meta.url).href, { executionProviders: ['wasm'] }));

const PARTE = 192, MARGEM = 8; /* pedaços pequenos limitam o uso de memória */

/* Amplia 2x uma imagem RGBA. forca: 0 = ampliação comum, 1 = IA, acima de 1 = realce extra. */
async function ampliar(rgba, l, a, forca) {
  const s = await carregar(), saida = new Uint8ClampedArray(l * a * 16);
  for (let y = 0; y < a; y += PARTE)
    for (let x = 0; x < l; x += PARTE) {
      const x0 = Math.max(0, x - MARGEM), y0 = Math.max(0, y - MARGEM);
      const w = Math.min(l, x + PARTE + MARGEM) - x0, h = Math.min(a, y + PARTE + MARGEM) - y0;
      const dados = new Float32Array(3 * w * h);
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++)
          for (let c = 0; c < 3; c++) dados[c * w * h + j * w + i] = rgba[((y0 + j) * l + x0 + i) * 4 + c] / 255;
      const r = (await s.run({ entrada: new ort.Tensor('float32', dados, [1, 3, h, w]) })).saida.data;
      const W = w * 2, H = h * 2;
      const fimX = Math.min(l, x + PARTE) * 2, fimY = Math.min(a, y + PARTE) * 2;
      for (let j = y * 2; j < fimY; j++) {
        /* base bilinear (a mesma usada no treino), para dosar a força da IA */
        const v = Math.max(0, (j - y0 * 2 + .5) / 2 - .5), v0 = v | 0, v1 = Math.min(h - 1, v0 + 1), fv = v - v0;
        for (let i = x * 2; i < fimX; i++) {
          const u = Math.max(0, (i - x0 * 2 + .5) / 2 - .5), u0 = u | 0, u1 = Math.min(w - 1, u0 + 1), fu = u - u0;
          const destino = (j * l * 2 + i) * 4;
          for (let c = 0; c < 3; c++) {
            const p = c * w * h;
            const base = (dados[p + v0 * w + u0] * (1 - fu) + dados[p + v0 * w + u1] * fu) * (1 - fv) +
              (dados[p + v1 * w + u0] * (1 - fu) + dados[p + v1 * w + u1] * fu) * fv;
            const ia = r[c * W * H + (j - y0 * 2) * W + (i - x0 * 2)];
            saida[destino + c] = (base + (ia - base) * forca) * 255;
          }
          saida[destino + 3] = 255;
        }
      }
    }
  return saida;
}

onmessage = async ({ data: { id, rgba, l, a, forca } }) => {
  try {
    const s = await ampliar(rgba, l, a, forca);
    postMessage({ id, rgba: s }, [s.buffer]);
  } catch (e) { postMessage({ id, erro: String(e?.message || e) }); }
};
