// Relieve real: rejilla LiDAR de 1 m en el recinto (PNOA, IGN) y MDT05 a 10 m hasta 1,5 km.
// Dentro del recinto se interpola con B-splines cúbicos: altura, pendiente y curvatura varían sin
// saltos, así las ruedas, la malla del asfalto y las cámaras pisan exactamente la misma superficie.
import scene from './sceneData.js';

const { n1, r1, n2, s2 } = scene.terrain;
let near = null, far = null;
export const terrainInfo = { baseHeight: scene.terrain.datum, n1, r1 };

export function setTerrain(buffer) {
  const mm = new Int16Array(buffer, 0, n1 * n1), cm = new Int16Array(buffer, n1 * n1 * 2, n2 * n2);
  near = Float32Array.from(mm, (v) => v / 1000);
  far = Float32Array.from(cm, (v) => v / 100);
}
export async function loadTerrain(url = './assets/scene/terrain.bin') {
  const r = await fetch(url);
  if (!r.ok) throw new Error('No se pudo cargar el relieve');
  setTerrain(await r.arrayBuffer());
}
export const nearGrid = () => near;

function farHeight(x, z) {
  const m = (n2 - 1) / 2, u = Math.min(n2 - 1.001, Math.max(0, x / s2 + m)), v = Math.min(n2 - 1.001, Math.max(0, z / s2 + m));
  const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * n2 + i;
  return (far[k] * (1 - a) + far[k + 1] * a) * (1 - b) + (far[k + n2] * (1 - a) + far[k + n2 + 1] * a) * b;
}

const out = [0, 0, 0]; // altura, dH/dx, dH/dz
function spline(x, z) {
  const u = x + r1, v = z + r1, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
  const a2 = a * a, a3 = a2 * a, b2 = b * b, b3 = b2 * b;
  const wx0 = (1 - 3 * a + 3 * a2 - a3) / 6, wx1 = (4 - 6 * a2 + 3 * a3) / 6, wx2 = (1 + 3 * a + 3 * a2 - 3 * a3) / 6, wx3 = a3 / 6;
  const dx0 = -(1 - 2 * a + a2) / 2, dx1 = (3 * a2 - 4 * a) / 2, dx2 = (1 + 2 * a - 3 * a2) / 2, dx3 = a2 / 2;
  const wz = [(1 - 3 * b + 3 * b2 - b3) / 6, (4 - 6 * b2 + 3 * b3) / 6, (1 + 3 * b + 3 * b2 - 3 * b3) / 6, b3 / 6];
  const dz = [-(1 - 2 * b + b2) / 2, (3 * b2 - 4 * b) / 2, (1 + 2 * b - 3 * b2) / 2, b2 / 2];
  let h = 0, hx = 0, hz = 0;
  for (let q = 0; q < 4; q++) {
    const k = (j - 1 + q) * n1 + i - 1, p0 = near[k], p1 = near[k + 1], p2 = near[k + 2], p3 = near[k + 3];
    const r = p0 * wx0 + p1 * wx1 + p2 * wx2 + p3 * wx3;
    h += r * wz[q]; hz += r * dz[q];
    hx += (p0 * dx0 + p1 * dx1 + p2 * dx2 + p3 * dx3) * wz[q];
  }
  out[0] = h; out[1] = hx; out[2] = hz;
  return out;
}
const inside = (x, z) => Math.abs(x) < r1 - 3 && Math.abs(z) < r1 - 3;

export function heightAt(x, z) { return inside(x, z) ? spline(x, z)[0] : farHeight(x, z); }
export function slopeAt(x, z) {
  if (inside(x, z)) { const o = spline(x, z); return [o[1], o[2]]; }
  return [(farHeight(x + 5, z) - farHeight(x - 5, z)) / 10, (farHeight(x, z + 5) - farHeight(x, z - 5)) / 10];
}
// altura y pendiente a la vez, sin reservar memoria (bucle de físicas)
export function sampleTerrain(x, z, o) {
  if (inside(x, z)) { const s = spline(x, z); o[0] = s[0]; o[1] = s[1]; o[2] = s[2]; return o; }
  const s = slopeAt(x, z); o[0] = farHeight(x, z); o[1] = s[0]; o[2] = s[1]; return o;
}
