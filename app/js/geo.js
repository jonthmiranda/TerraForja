/* Projeção Transversa de Mercator local (elipsoide WGS84, série de Krüger),
   centrada na área. x = leste, z = sul, em metros. */
const A = 6378137, F = 1 / 298.257223563;
const n = F / (2 - F), E = Math.sqrt(F * (2 - F));
const R = A / (1 + n) * (1 + n * n / 4 + n ** 4 / 64);
const ALFA = [n / 2 - 2 * n * n / 3 + 5 * n ** 3 / 16, 13 * n * n / 48 - 3 * n ** 3 / 5, 61 * n ** 3 / 240];
const BETA = [n / 2 - 2 * n * n / 3 + 37 * n ** 3 / 96, n * n / 48 + n ** 3 / 15, 17 * n ** 3 / 480];
const RAD = Math.PI / 180;

function direta(lat, dlon) {
  const s = Math.sin(lat * RAD);
  const t = Math.sinh(Math.atanh(s) - E * Math.atanh(E * s));
  const xi = Math.atan2(t, Math.cos(dlon * RAD)), eta = Math.atanh(Math.sin(dlon * RAD) / Math.hypot(1, t));
  let norte = xi, leste = eta;
  for (let j = 1; j <= 3; j++) {
    norte += ALFA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    leste += ALFA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  return [R * leste, R * norte];
}

export function projecao(lat0, lon0) {
  const n0 = direta(lat0, 0)[1];
  return {
    lat0, lon0,
    paraLocal(lat, lon) {
      const [x, nn] = direta(lat, lon - lon0);
      return [x, n0 - nn];
    },
    paraGeo(x, z) {
      const xi = (n0 - z) / R, eta = x / R;
      let a = xi, b = eta;
      for (let j = 1; j <= 3; j++) {
        a -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
        b -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
      }
      const chi = Math.asin(Math.sin(a) / Math.cosh(b));
      let lat = chi;
      for (let i = 0; i < 6; i++)
        lat = 2 * Math.atan(Math.tan(Math.PI / 4 + chi / 2) *
          Math.pow((1 + E * Math.sin(lat)) / (1 - E * Math.sin(lat)), E / 2)) - Math.PI / 2;
      return [lat / RAD, lon0 + Math.atan2(Math.sinh(b), Math.cos(a)) / RAD];
    }
  };
}

/* Coordenadas Web Mercator normalizadas (0..1), usadas pelos blocos de mapa. */
export const mercX = lon => (lon + 180) / 360;
export const mercY = lat => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2;

export function lerCoordenadas(texto) {
  const m = texto.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m || Math.abs(+m[1]) > 84 || Math.abs(+m[2]) > 180) throw new Error('Use: latitude, longitude (ex.: -26.7753, -51.0150)');
  return [+m[1], +m[2]];
}
