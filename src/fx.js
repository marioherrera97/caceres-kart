// Efectos: humo de neumático, polvo, briznas y marcas de goma. Todo en dos mallas dinámicas con memoria fija.
import { heightAt } from './terrain.js';

const MAXP = 140, MAXS = 1400;
export class Effects {
  constructor(renderer) {
    this.r = renderer;
    const ip = new Uint16Array(MAXP * 6), is = new Uint16Array(MAXS * 6);
    for (let k = 0; k < MAXP; k++) ip.set([0, 1, 2, 0, 2, 3].map((v) => v + k * 4), k * 6);
    for (let k = 0; k < MAXS; k++) is.set([0, 1, 2, 0, 2, 3].map((v) => v + k * 4), k * 6);
    this.pv = new Float32Array(MAXP * 44); this.sv = new Float32Array(MAXS * 44);
    this.pm = renderer.createMesh(this.pv, ip, true); this.sm = renderer.createMesh(this.sv, is, true);
    this.pm.count = 0; this.sm.count = 0; this.p = []; this.sn = 0; this.total = 0; this.trail = new Map(); this.acc = 0;
    this.objects = [{ mesh: this.sm, mode: 31 }, { mesh: this.pm, mode: 30 }];
  }
  clear() { this.p.length = 0; this.sn = 0; this.total = 0; this.trail.clear(); this.sm.count = 0; }
  puff(x, y, z, vx, vy, vz, size, life, a, col) { if (this.p.length >= MAXP) this.p.shift(); this.p.push({ x, y, z, vx, vy, vz, size, life, t: 0, a, col, s: Math.random() }); }

  // huellas y partículas de cada rueda de un kart
  kart(k, dt, id) {
    const v = k.speed;
    for (let i = 0; i < 4; i++) {
      const w = k.w[i], key = id * 4 + i, on = w.Fz > 40, soft = w.s.name === 'grass' || w.s.name === 'dirt', wear = soft ? 0 : Math.max(0, w.slip - 0.15) * Math.min(1, w.Fz / 500) * Math.min(1, v / 5);
      const a = Math.min(0.62, wear * 1.7); let tr = this.trail.get(key);
      if (a > 0.05 && on) {
        const nx = Math.cos(k.heading), nz = -Math.sin(k.heading), hw = i < 2 ? 0.055 : 0.085, y = heightAt(w.x, w.z) + 0.016, L = [w.x + nx * hw, y, w.z + nz * hw], R = [w.x - nx * hw, y, w.z - nz * hw];
        if (tr) { if (Math.hypot(w.x - tr.x, w.z - tr.z) > 0.22) { this._skid(tr.L, tr.R, L, R, tr.a, a); this.trail.set(key, { x: w.x, z: w.z, L, R, a }); } } else this.trail.set(key, { x: w.x, z: w.z, L, R, a: 0 });
      } else if (tr) this.trail.delete(key);
      if (!on) continue;
      const r = Math.random(), sh = Math.sin(k.heading), ch = Math.cos(k.heading), wy = heightAt(w.x, w.z);
      if (!soft && w.slip > 0.32 && v > 5 && r < dt * 26 * Math.min(1, w.slip)) this.puff(w.x, wy + 0.08, w.z, sh * v * 0.25, 0.5, ch * v * 0.25, 0.28, 0.9, 0.20, [0.62, 0.62, 0.64]);
      if (soft && v > 2.5 && r < dt * Math.min(34, v * 2.6)) { const d = w.s.name === 'dirt' || Math.random() < 0.6; this.puff(w.x, wy + 0.05, w.z, sh * v * 0.35 + (Math.random() - 0.5), 0.9 + Math.random() * 1.2, ch * v * 0.35 + (Math.random() - 0.5), d ? 0.32 : 0.10, d ? 1.1 : 0.5, d ? 0.30 : 0.75, d ? [0.46, 0.36, 0.24] : [0.20, 0.26, 0.09]); }
    }
  }
  _skid(a, b, c, d, a0, a1) {
    const k = this.sn, o = k * 44, v = this.sv, put = (j, p, u, al) => { const q = o + j * 11; v[q] = p[0]; v[q + 1] = p[1]; v[q + 2] = p[2]; v[q + 3] = 0; v[q + 4] = 1; v[q + 5] = 0; v[q + 6] = u; v[q + 7] = 0; v[q + 8] = al; v[q + 9] = 0; v[q + 10] = 0; };
    put(0, a, 0, a0); put(1, b, 1, a0); put(2, d, 1, a1); put(3, c, 0, a1);
    this.r.updateMesh(this.sm, v.subarray(o, o + 44), null, o); this.sn = (k + 1) % MAXS; this.total++; this.sm.count = Math.min(MAXS, this.total) * 6;
  }
  update(dt, cam) {
    const f = [cam.look[0] - cam.pos[0], 0, cam.look[2] - cam.pos[2]], l = Math.hypot(f[0], f[2]) || 1, rx = -f[2] / l, rz = f[0] / l, v = this.pv; let n = 0;
    for (let k = this.p.length - 1; k >= 0; k--) { const p = this.p[k]; p.t += dt; if (p.t >= p.life) { this.p.splice(k, 1); continue; } p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; const q = 1 - dt * 2.4; p.vx = p.vx * q + 0.5 * dt; p.vz *= q; p.vy = p.vy * q + (p.size < 0.15 ? -6 * dt : 0.15 * dt); }
    for (const p of this.p) {
      const u = p.t / p.life, s = p.size * (p.size < 0.15 ? 1 : 1 + 3.2 * u), a = p.a * (1 - u) * Math.min(1, u * 12), o = n * 44;
      [[-1, 0, 0, 0], [1, 0, 1, 0], [1, 2, 1, 1], [-1, 2, 0, 1]].forEach(([i, j, uu, vv], c) => { const q = o + c * 11; v[q] = p.x + rx * s * i; v[q + 1] = p.y + s * (j - 0.7); v[q + 2] = p.z + rz * s * i; v[q + 3] = p.s; v[q + 4] = u * 0.2; v[q + 5] = a; v[q + 6] = uu; v[q + 7] = vv; v[q + 8] = p.col[0]; v[q + 9] = p.col[1]; v[q + 10] = p.col[2]; }); n++;
    }
    if (n) this.r.updateMesh(this.pm, v.subarray(0, n * 44), n * 6); else this.pm.count = 0;
  }
}
