// Consultas sobre el trazado: punto más cercano, distancia lateral, progreso de vuelta.
import data from './trackData.js';

// Índice de trackData en el que está la línea de salida/meta real: la recta junto al
// Camino de Cáceres-Medellín, justo antes de la horquilla del oeste (pórtico visible en el
// satélite). Se rota el trazado para que el índice 0 (y s = 0) caiga ahí; el sentido de
// marcha ya era el correcto (por esa recta hacia el noroeste).
const START_INDEX = 330;
const rot = (a) => a.slice(START_INDEX).concat(a.slice(0, START_INDEX));

export class Track {
  constructor() {
    this.data = data;
    this.P = rot(data.center);
    this.W = rot(data.width);
    this.N = this.P.length;
    const N = this.N;
    this.T = []; this.Nrm = []; this.S = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) {
      const a = this.P[(i - 1 + N) % N], b = this.P[(i + 1) % N];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
      this.T.push([tx, tz]);
      // normal hacia la izquierda en sentido de marcha (X este, Z sur; izquierda = (tz, -tx))
      this.Nrm.push([tz, -tx]);
      const c = this.P[(i + 1) % N];
      this.S[i + 1] = this.S[i] + Math.hypot(c[0] - this.P[i][0], c[1] - this.P[i][1]);
    }
    this.length = this.S[N];
    // curvatura con signo (positiva = giro a la izquierda)
    this.K = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t0 = this.T[(i - 2 + N) % N], t1 = this.T[(i + 2) % N];
      const ds = 4 * this.length / N;
      // izquierda: cross(t0, t1) con izq=(tz,-tx) -> signo
      const cr = t0[1] * t1[0] - t0[0] * t1[1];
      this.K[i] = Math.asin(Math.max(-1, Math.min(1, cr))) / ds;
    }
    // rejilla espacial
    this.cell = 8;
    this.grid = new Map();
    for (let i = 0; i < N; i++) {
      const k = this._key(this.P[i][0], this.P[i][1]);
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(i);
    }
  }
  _key(x, z) { return `${Math.floor(x / this.cell)},${Math.floor(z / this.cell)}`; }

  edge(i, side, extra = 0) { // side +1 izquierda, -1 derecha
    const p = this.P[i], n = this.Nrm[i], w = this.W[i] / 2 + extra;
    return [p[0] + n[0] * w * side, p[1] + n[1] * w * side];
  }

  // índice más cercano (global, con la rejilla)
  nearestGlobal(x, z, radiusCells = 3) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let best = -1, bd = Infinity;
    for (let r = 0; r <= radiusCells * 4 && best < 0; r += radiusCells) {
      for (let dx = -r - radiusCells; dx <= r + radiusCells; dx++) for (let dz = -r - radiusCells; dz <= r + radiusCells; dz++) {
        const l = this.grid.get(`${cx + dx},${cz + dz}`); if (!l) continue;
        for (const i of l) { const d = (this.P[i][0] - x) ** 2 + (this.P[i][1] - z) ** 2; if (d < bd) { bd = d; best = i; } }
      }
    }
    if (best < 0) for (let i = 0; i < this.N; i++) { const d = (this.P[i][0] - x) ** 2 + (this.P[i][1] - z) ** 2; if (d < bd) { bd = d; best = i; } }
    return best;
  }

  // proyección local a partir de una pista (hint) — evita saltar a la recta vecina
  project(x, z, hint = -1) {
    let i0;
    if (hint < 0) i0 = this.nearestGlobal(x, z);
    else {
      let bd = Infinity; i0 = hint;
      for (let k = -25; k <= 25; k++) {
        const i = (hint + k + this.N) % this.N;
        const d = (this.P[i][0] - x) ** 2 + (this.P[i][1] - z) ** 2;
        if (d < bd) { bd = d; i0 = i; }
      }
      if (bd > 15 * 15) i0 = this.nearestGlobal(x, z);
    }
    const p = this.P[i0], t = this.T[i0], n = this.Nrm[i0];
    const dx = x - p[0], dz = z - p[1];
    const along = dx * t[0] + dz * t[1];
    const lat = dx * n[0] + dz * n[1];
    let s = this.S[i0] + along; if (s < 0) s += this.length; if (s >= this.length) s -= this.length;
    return { i: i0, lat, s, halfW: this.W[i0] / 2 };
  }

  // distancia al eje de cualquier tramo (para colocar objetos sin invadir la pista)
  minDistance(x, z, skipNear = -1, skipRange = 0) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let bd = Infinity;
    for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
      const l = this.grid.get(`${cx + dx},${cz + dz}`); if (!l) continue;
      for (const i of l) {
        if (skipNear >= 0) { let di = Math.abs(i - skipNear); di = Math.min(di, this.N - di); if (di < skipRange) continue; }
        const d = Math.hypot(this.P[i][0] - x, this.P[i][1] - z) - this.W[i] / 2;
        if (d < bd) bd = d;
      }
    }
    return bd;
  }

  poseAt(i) { // posición y rumbo en el índice i
    const p = this.P[(i + this.N) % this.N], t = this.T[(i + this.N) % this.N];
    return { x: p[0], z: p[1], heading: Math.atan2(t[0], t[1]) };
  }
}
