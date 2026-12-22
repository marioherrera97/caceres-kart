// Consultas sobre el trazado: punto más cercano, distancia lateral, progreso de vuelta, trazada óptima
// y perfil de velocidad (los usan los rivales, la ayuda de trazada y las marcas de goma del asfalto).
// El índice 0 es la línea de meta pintada, unos 8 m antes del pórtico; se rueda hacia el noroeste.
import data from './trackData.js';

export class Track {
  constructor() {
    this.data = data;
    this.P = data.center;
    this.W = data.width;
    const N = this.N = this.P.length;
    this.px = Float64Array.from(this.P, (p) => p[0]); this.pz = Float64Array.from(this.P, (p) => p[1]);
    this.T = []; this.Nrm = []; this.S = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) {
      const a = this.P[(i - 1 + N) % N], b = this.P[(i + 1) % N];
      let tx = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(tx, tz); tx /= l; tz /= l;
      this.T.push([tx, tz]);
      this.Nrm.push([tz, -tx]); // normal hacia la izquierda en sentido de marcha (X este, Z sur)
      const c = this.P[(i + 1) % N];
      this.S[i + 1] = this.S[i] + Math.hypot(c[0] - this.P[i][0], c[1] - this.P[i][1]);
    }
    this.length = this.S[N];
    // curvatura con signo (positiva = giro a la izquierda)
    this.K = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t0 = this.T[(i - 2 + N) % N], t1 = this.T[(i + 2) % N];
      this.K[i] = Math.asin(Math.max(-1, Math.min(1, t0[1] * t1[0] - t0[0] * t1[1]))) / (4 * this.length / N);
    }
    this.cell = 8;
    this.grid = new Map();
    for (let i = 0; i < N; i++) {
      const k = this._key(this.P[i][0], this.P[i][1]);
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(i);
    }
    this.line = this._racingLine();
  }
  _key(x, z) { return (Math.floor(x / this.cell) + 512) * 1024 + Math.floor(z / this.cell) + 512; }

  edge(i, side, extra = 0) { // side +1 izquierda, -1 derecha
    i = ((i % this.N) + this.N) % this.N;
    const p = this.P[i], n = this.Nrm[i], w = this.W[i] / 2 + extra;
    return [p[0] + n[0] * w * side, p[1] + n[1] * w * side];
  }
  at(i, lat) { i = ((i % this.N) + this.N) % this.N; const p = this.P[i], n = this.Nrm[i]; return [p[0] + n[0] * lat, p[1] + n[1] * lat]; }

  nearestGlobal(x, z) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.N; i++) { const a = this.px[i] - x, b = this.pz[i] - z, d = a * a + b * b; if (d < bd) { bd = d; best = i; } }
    return best;
  }

  // proyección local a partir de una pista (hint): evita saltar a la recta vecina
  project(x, z, hint = -1, span = 25, o = {}) {
    const N = this.N; let i0;
    if (hint < 0) i0 = this.nearestGlobal(x, z);
    else {
      let bd = Infinity; i0 = hint;
      for (let k = -span; k <= span; k++) {
        const i = (hint + k + N) % N, a = this.px[i] - x, b = this.pz[i] - z, d = a * a + b * b;
        if (d < bd) { bd = d; i0 = i; }
      }
      if (bd > 225) i0 = this.nearestGlobal(x, z);
    }
    const t = this.T[i0], n = this.Nrm[i0], dx = x - this.px[i0], dz = z - this.pz[i0];
    const along = dx * t[0] + dz * t[1];
    let s = this.S[i0] + along; if (s < 0) s += this.length; if (s >= this.length) s -= this.length;
    o.i = i0; o.lat = dx * n[0] + dz * n[1]; o.s = s;
    const j = along > 0 ? (i0 + 1) % N : (i0 - 1 + N) % N, u = Math.min(1, Math.abs(along));
    o.halfW = (this.W[i0] * (1 - u) + this.W[j] * u) / 2;
    return o;
  }

  // distancia al borde de cualquier tramo (para colocar objetos sin invadir la pista)
  minDistance(x, z, cells = 3) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let bd = Infinity;
    for (let dx = -cells; dx <= cells; dx++) for (let dz = -cells; dz <= cells; dz++) {
      const l = this.grid.get((cx + dx + 512) * 1024 + cz + dz + 512); if (!l) continue;
      for (const i of l) { const d = Math.hypot(this.P[i][0] - x, this.P[i][1] - z) - this.W[i] / 2; if (d < bd) bd = d; }
    }
    return bd;
  }

  poseAt(i, lat = 0) {
    i = ((i % this.N) + this.N) % this.N;
    const p = this.at(i, lat), t = this.T[i];
    return { x: p[0], z: p[1], heading: Math.atan2(t[0], t[1]) };
  }

  // Trazada: minimiza la curvatura repartiéndola entre puntos vecinos (algoritmo K1999, de grueso a fino)
  _racingLine() {
    const N = this.N, lat = new Float64Array(N), X = new Float64Array(N), Z = new Float64Array(N);
    const lim = (i) => this.W[i] / 2 - 0.85;
    const upd = (i) => { X[i] = this.px[i] + this.Nrm[i][0] * lat[i]; Z[i] = this.pz[i] + this.Nrm[i][1] * lat[i]; };
    for (let i = 0; i < N; i++) upd(i);
    const curv = (a, b, c) => { // curvatura con signo (+ izquierda) de tres puntos
      const x1 = X[b] - X[a], z1 = Z[b] - Z[a], x2 = X[c] - X[b], z2 = Z[c] - Z[b], x3 = X[c] - X[a], z3 = Z[c] - Z[a];
      const q = Math.sqrt((x1 * x1 + z1 * z1) * (x2 * x2 + z2 * z2) * (x3 * x3 + z3 * z3)) || 1e-9;
      return 2 * (z1 * x2 - x1 * z2) / q;
    };
    for (let step = 32; step >= 1; step >>= 1) {
      const m = Math.floor(N / step) * step, idx = []; for (let i = 0; i < m; i += step) idx.push(i);
      const n = idx.length;
      for (let it = 0; it < 90 * Math.sqrt(step) + 40; it++) for (let q = 0; q < n; q++) {
        const i = idx[q], p = idx[(q + n - 1) % n], pp = idx[(q + n - 2) % n], s = idx[(q + 1) % n], ss = idx[(q + 2) % n];
        const lp = Math.hypot(X[i] - X[p], Z[i] - Z[p]), ls = Math.hypot(X[i] - X[s], Z[i] - Z[s]);
        const want = (ls * curv(pp, p, i) + lp * curv(i, s, ss)) / (lp + ls);
        const save = lat[i], c0 = curv(p, i, s); lat[i] = save + 0.02; upd(i); const dc = (curv(p, i, s) - c0) / 0.02;
        lat[i] = Math.abs(dc) > 1e-9 ? save + (want - c0) / dc * 0.8 : save;
        const L = lim(i); lat[i] = Math.max(-L, Math.min(L, lat[i])); upd(i);
      }
      if (step > 1) for (let q = 0; q < n; q++) { // interpola los puntos intermedios para el siguiente nivel
        const a = idx[q], b = idx[(q + 1) % n], len = q === n - 1 ? N - a : step;
        for (let k = 1; k < len; k++) { const u = k / len; lat[(a + k) % N] = lat[a] * (1 - u) + lat[b] * u; upd((a + k) % N); }
      }
    }
    // suavizado final y curvatura de la trazada
    const g = (arr, r) => Float64Array.from(arr, (_, i) => { let s = 0, w = 0; for (let k = -r; k <= r; k++) { const q = r + 1 - Math.abs(k); s += arr[(i + k + N) % N] * q; w += q; } return s / w; });
    const L2 = g(lat, 3); for (let i = 0; i < N; i++) { lat[i] = L2[i]; upd(i); }
    let k = new Float64Array(N), ds = new Float64Array(N);
    for (let i = 0; i < N; i++) { k[i] = curv((i - 3 + N) % N, i, (i + 3) % N); const j = (i + 1) % N; ds[i] = Math.hypot(X[j] - X[i], Z[j] - Z[i]); }
    return { lat, X, Z, k: g(k, 2), ds };
  }

  // velocidad máxima en cada punto de la trazada: agarre lateral, frenada (hacia atrás) y potencia (hacia delante)
  speedProfile({ ay = 11.5, brake = 6.5, power = 62, amax = 5.8, drag = 0.0024, grade = null, bank = null, vmax = 27.5 } = {}) {
    const N = this.N, L = this.line, v = new Float64Array(N);
    for (let i = 0; i < N; i++) v[i] = Math.min(vmax, Math.sqrt(Math.max(4, ay + 9.81 * (bank ? bank[i] : 0) * 0.8) / Math.max(1e-4, Math.abs(L.k[i]))));
    const G = (i) => 9.81 * (grade ? grade[i] : 0);
    for (let p = 0; p < 2; p++) for (let q = N - 1; q >= 0; q--) {
      const j = (q + 1) % N, lat = v[j] * v[j] * Math.abs(L.k[j]) / ay, b = brake * Math.sqrt(Math.max(0.12, 1 - lat * lat)) + G(q) + drag * v[j] * v[j];
      v[q] = Math.min(v[q], Math.sqrt(v[j] * v[j] + 2 * Math.max(1, b) * L.ds[q]));
    }
    for (let p = 0; p < 2; p++) for (let q = 0; q < N; q++) {
      const j = (q + 1) % N, a = Math.min(amax, power / Math.max(v[q], 1)) - 0.2 - drag * v[q] * v[q] - G(q);
      v[j] = Math.min(v[j], Math.sqrt(Math.max(9, v[q] * v[q] + 2 * a * L.ds[q])));
    }
    return v;
  }
}
