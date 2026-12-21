// Relieve real (MDT05 del IGN, PNOA-LiDAR): alturas relativas a la meta en una malla local de 4 m.
// Interpolación bicúbica (Catmull-Rom) para que pendientes y normales varíen sin saltos.
import data from './terrainData.js';

const n = data.n, step = data.step, o = data.origin;
const H = (() => {
  const bin = atob(data.cm), b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  const cm = new Int16Array(b.buffer), out = new Float32Array(cm.length);
  for (let i = 0; i < cm.length; i++) out[i] = cm[i] / 100;
  return out;
})();
const at = (i, j) => H[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));

export function heightAt(x, z) {
  const fx = (x - o) / step, fz = (z - o) / step;
  const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
  const row = (jj) => cr(at(i - 1, jj), at(i, jj), at(i + 1, jj), at(i + 2, jj), tx);
  return cr(row(j - 1), row(j), row(j + 1), row(j + 2), tz);
}
// pendiente (dH/dx, dH/dz)
export function slopeAt(x, z, e = 0.75) {
  return [(heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e)];
}
export const terrainInfo = { source: data.source, baseHeight: data.baseHeight };
