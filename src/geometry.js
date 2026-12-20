// Constructor de geometría (pos3, normal3, uv2, color3)
export class Builder {
  constructor() { this.v = []; this.i = []; }
  get count() { return this.v.length / 11; }
  vert(x, y, z, nx, ny, nz, u, v, c) {
    this.v.push(x, y, z, nx, ny, nz, u, v, c[0], c[1], c[2]);
    return this.count - 1;
  }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }

  // caja orientada (rotY) con base en y
  box(cx, cy, cz, sx, sy, sz, color, rotY = 0, uvScale = 1) {
    const c = Math.cos(rotY), s = Math.sin(rotY);
    const P = (x, y, z) => [cx + x * c + z * s, cy + y, cz - x * s + z * c];
    const N = (x, y, z) => [x * c + z * s, y, -x * s + z * c];
    const hx = sx / 2, hz = sz / 2;
    const faces = [
      [[1, 0, 0], [[hx, 0, -hz], [hx, sy, -hz], [hx, sy, hz], [hx, 0, hz]]],
      [[-1, 0, 0], [[-hx, 0, hz], [-hx, sy, hz], [-hx, sy, -hz], [-hx, 0, -hz]]],
      [[0, 0, 1], [[hx, 0, hz], [hx, sy, hz], [-hx, sy, hz], [-hx, 0, hz]]],
      [[0, 0, -1], [[-hx, 0, -hz], [-hx, sy, -hz], [hx, sy, -hz], [hx, 0, -hz]]],
      [[0, 1, 0], [[-hx, sy, -hz], [-hx, sy, hz], [hx, sy, hz], [hx, sy, -hz]]],
      [[0, -1, 0], [[-hx, 0, hz], [-hx, 0, -hz], [hx, 0, -hz], [hx, 0, hz]]],
    ];
    for (const [n, q] of faces) {
      const nn = N(...n);
      const uvs = [[0, 0], [0, 1], [1, 1], [1, 0]];
      const id = q.map((p, k) => { const w = P(...p); return this.vert(w[0], w[1], w[2], nn[0], nn[1], nn[2], uvs[k][0] * uvScale, uvs[k][1] * uvScale, color); });
      this.quad(id[0], id[1], id[2], id[3]);
    }
  }

  // cilindro vertical
  cylinder(cx, cy, cz, r, h, seg, color, caps = true, rTop = r) {
    const base = this.count;
    const slope = (r - rTop) / h;
    for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      const l = Math.hypot(1, slope);
      this.vert(cx + ca * r, cy, cz + sa * r, ca / l, slope / l, sa / l, k / seg, 0, color);
      this.vert(cx + ca * rTop, cy + h, cz + sa * rTop, ca / l, slope / l, sa / l, k / seg, 1, color);
    }
    for (let k = 0; k < seg; k++) { const a = base + k * 2; this.quad(a, a + 1, a + 3, a + 2); }
    if (caps) {
      for (const [y, ny, rr] of [[cy + h, 1, rTop], [cy, -1, r]]) {
        if (rr <= 0) continue;
        const c0 = this.vert(cx, y, cz, 0, ny, 0, 0.5, 0.5, color);
        const first = this.count;
        for (let k = 0; k < seg; k++) {
          const a = (k / seg) * Math.PI * 2;
          this.vert(cx + Math.cos(a) * rr, y, cz + Math.sin(a) * rr, 0, ny, 0, 0, 0, color);
        }
        for (let k = 0; k < seg; k++) this.tri(c0, first + k, first + ((k + 1) % seg));
      }
    }
  }

  // elipsoide de baja resolución (copas de árbol)
  blob(cx, cy, cz, rx, ry, rz, color, seg = 8, ring = 5, jitter = null) {
    const base = this.count;
    for (let j = 0; j <= ring; j++) {
      const t = (j / ring) * Math.PI, st = Math.sin(t), ct = Math.cos(t);
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        let nx = st * Math.cos(a), ny = ct, nz = st * Math.sin(a);
        const jj = jitter ? 1 + (jitter() - 0.5) * 0.25 * st : 1;
        this.vert(cx + nx * rx * jj, cy + ny * ry * jj, cz + nz * rz * jj, nx, ny, nz, k / seg, j / ring, color);
      }
    }
    for (let j = 0; j < ring; j++) for (let k = 0; k < seg; k++) {
      const a = base + j * (seg + 1) + k, b = a + seg + 1;
      this.quad(a, b, b + 1, a + 1);
    }
  }

  // tira entre dos polilíneas (L y R) con alturas; uvs: u 0..1, v = distancia
  ribbon(L, R, yL, yR, color, closed = false, vScale = 1) {
    const base = this.count, n = L.length;
    let dist = 0;
    for (let k = 0; k < n; k++) {
      if (k > 0) {
        const mx = (L[k][0] + R[k][0]) / 2 - (L[k - 1][0] + R[k - 1][0]) / 2;
        const mz = (L[k][1] + R[k][1]) / 2 - (L[k - 1][1] + R[k - 1][1]) / 2;
        dist += Math.hypot(mx, mz);
      }
      const c = typeof color === 'function' ? color(k) : color;
      this.vert(L[k][0], typeof yL === 'function' ? yL(k) : yL, L[k][1], 0, 1, 0, 0, dist * vScale, c);
      this.vert(R[k][0], typeof yR === 'function' ? yR(k) : yR, R[k][1], 0, 1, 0, 1, dist * vScale, c);
    }
    const m = closed ? n : n - 1;
    for (let k = 0; k < m; k++) {
      const a = base + k * 2, b = base + ((k + 1) % n) * 2;
      this.quad(a, b, b + 1, a + 1);
    }
  }

  build() {
    const vertices = new Float32Array(this.v);
    const indices = this.count > 65535 ? new Uint32Array(this.i) : new Uint16Array(this.i);
    return { vertices, indices };
  }
}
