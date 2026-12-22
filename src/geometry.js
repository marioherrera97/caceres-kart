// Constructor de geometría (posición 3, normal 3, uv 2, color 3 = 11 floats por vértice)
export class Builder {
  constructor(verts = 4096) { this.v = new Float32Array(verts * 11); this.n = 0; this.i = []; }
  get count() { return this.n; }
  vert(x, y, z, nx, ny, nz, u, w, c) {
    let k = this.n * 11, v = this.v;
    if (k + 11 > v.length) { const g = new Float32Array(v.length * 2); g.set(v); this.v = v = g; }
    v[k] = x; v[k + 1] = y; v[k + 2] = z; v[k + 3] = nx; v[k + 4] = ny; v[k + 5] = nz; v[k + 6] = u; v[k + 7] = w; v[k + 8] = c[0]; v[k + 9] = c[1]; v[k + 10] = c[2];
    return this.n++;
  }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  // cuadrilátero a partir de cuatro puntos con normal de la cara
  face(p, c, uv = [[0, 0], [1, 0], [1, 1], [0, 1]], n = null) {
    if (!n) { const a = [p[1][0] - p[0][0], p[1][1] - p[0][1], p[1][2] - p[0][2]], b = [p[2][0] - p[0][0], p[2][1] - p[0][1], p[2][2] - p[0][2]]; n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; const l = Math.hypot(...n) || 1; n = n.map((q) => q / l); }
    const id = p.map((q, k) => this.vert(q[0], q[1], q[2], n[0], n[1], n[2], uv[k][0], uv[k][1], c));
    for (let k = 1; k < p.length - 1; k++) this.tri(id[0], id[k], id[k + 1]);
  }
  // caja orientada (giro en Y) con base en y
  box(cx, cy, cz, sx, sy, sz, color, rotY = 0) {
    const c = Math.cos(rotY), s = Math.sin(rotY), hx = sx / 2, hz = sz / 2, P = (x, y, z) => [cx + x * c + z * s, cy + y, cz - x * s + z * c], N = (x, y, z) => [x * c + z * s, y, -x * s + z * c];
    const F = [[[1, 0, 0], [[hx, 0, -hz], [hx, sy, -hz], [hx, sy, hz], [hx, 0, hz]]], [[-1, 0, 0], [[-hx, 0, hz], [-hx, sy, hz], [-hx, sy, -hz], [-hx, 0, -hz]]], [[0, 0, 1], [[hx, 0, hz], [hx, sy, hz], [-hx, sy, hz], [-hx, 0, hz]]], [[0, 0, -1], [[-hx, 0, -hz], [-hx, sy, -hz], [hx, sy, -hz], [hx, 0, -hz]]], [[0, 1, 0], [[-hx, sy, -hz], [-hx, sy, hz], [hx, sy, hz], [hx, sy, -hz]]], [[0, -1, 0], [[-hx, 0, hz], [-hx, 0, -hz], [hx, 0, -hz], [hx, 0, hz]]]];
    for (const [n, q] of F) this.face(q.map((p) => P(...p)), color, [[0, 0], [0, sy], [1, sy], [1, 0]], N(...n));
  }
  cylinder(cx, cy, cz, r, h, seg, color, caps = true, rTop = r) {
    const base = this.n, sl = (r - rTop) / h, l = Math.hypot(1, sl);
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      this.vert(cx + ca * r, cy, cz + sa * r, ca / l, sl / l, sa / l, k / seg, 0, color); this.vert(cx + ca * rTop, cy + h, cz + sa * rTop, ca / l, sl / l, sa / l, k / seg, 1, color);
    }
    for (let k = 0; k < seg; k++) { const a = base + k * 2; this.quad(a, a + 1, a + 3, a + 2); }
    if (caps && rTop > 0) { const c0 = this.vert(cx, cy + h, cz, 0, 1, 0, 0, 0, color), f = this.n; for (let k = 0; k < seg; k++) { const a = (k / seg) * Math.PI * 2; this.vert(cx + Math.cos(a) * rTop, cy + h, cz + Math.sin(a) * rTop, 0, 1, 0, 0, 0, color); } for (let k = 0; k < seg; k++) this.tri(c0, f + k, f + ((k + 1) % seg)); }
  }
  // barra entre dos puntos
  rod(a, b, r, color, seg = 5) {
    let d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const L = Math.hypot(...d) || 1; d = d.map((v) => v / L);
    const q = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]; let u = [d[1] * q[2] - d[2] * q[1], d[2] * q[0] - d[0] * q[2], d[0] * q[1] - d[1] * q[0]]; const l = Math.hypot(...u); u = u.map((v) => v / l);
    const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]], base = this.n;
    for (let k = 0; k <= seg; k++) { const t = k / seg * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), n = [u[0] * c + w[0] * s, u[1] * c + w[1] * s, u[2] * c + w[2] * s]; for (const p of [a, b]) this.vert(p[0] + n[0] * r, p[1] + n[1] * r, p[2] + n[2] * r, n[0], n[1], n[2], k / seg, 0, color); }
    for (let k = 0; k < seg; k++) { const e = base + k * 2; this.quad(e, e + 1, e + 3, e + 2); }
  }
  build() { return { vertices: this.v.subarray(0, this.n * 11), indices: this.n > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i) }; }

  // reparte los triángulos en celdas del plano para poder descartar las que no se ven
  chunks(size) {
    if (!this.n) return [];
    const v = this.v, cells = new Map();
    for (let t = 0; t < this.i.length; t += 3) {
      const a = this.i[t] * 11, b = this.i[t + 1] * 11, c = this.i[t + 2] * 11;
      const k = Math.floor((v[a] + v[b] + v[c]) / 3 / size) * 4096 + Math.floor((v[a + 2] + v[b + 2] + v[c + 2]) / 3 / size); let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(this.i[t], this.i[t + 1], this.i[t + 2]);
    }
    const map = new Int32Array(this.n), out = [];
    for (const l of cells.values()) {
      map.fill(-1); let n = 0; const idx = new Uint32Array(l.length), src = [], lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      for (let k = 0; k < l.length; k++) { const o = l[k]; if (map[o] < 0) { map[o] = n++; src.push(o); for (let q = 0; q < 3; q++) { const w = v[o * 11 + q]; if (w < lo[q]) lo[q] = w; if (w > hi[q]) hi[q] = w; } } idx[k] = map[o]; }
      const vt = new Float32Array(n * 11); for (let k = 0; k < n; k++) vt.set(v.subarray(src[k] * 11, src[k] * 11 + 11), k * 11);
      out.push({ vertices: vt, indices: n > 65535 ? idx : new Uint16Array(idx), c: lo.map((a, q) => (a + hi[q]) / 2), r: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 });
    }
    return out;
  }
}
