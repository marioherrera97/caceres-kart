// Piloto automático: persecución de la trazada + perfil de velocidad. Lo usan los rivales y la demostración.
import { clamp } from './math.js';
import { KART } from './physics.js';

export class Driver {
  constructor(track, profile, { skill = 1, lane = 0, seed = 0 } = {}) { Object.assign(this, { track, profile, skill, lane, laneT: lane, seed, t: seed * 7.3 }); }
  input(k, dt, avoid = null) {
    const T = this.track, N = T.N, L = T.line, v = k.speed; this.t += dt;
    const wob = Math.sin(this.t * 0.7 + this.seed) * 0.12 * (1.6 - this.skill);
    if (avoid != null) this.laneT = avoid; else this.laneT += (0 - this.laneT) * Math.min(1, dt * 0.5);
    this.lane += clamp(this.laneT - this.lane, -1.6 * dt, 1.6 * dt);
    const i0 = k.proj.i, Ld = 2.2 + v * 0.34, f = i0 + Ld, j = Math.floor(f) % N;
    const lim = T.W[j] / 2 - 0.85, lat = clamp(L.lat[j] + this.lane + wob, -lim, lim), p = T.at(j, lat);
    const sh = Math.sin(k.heading), ch = Math.cos(k.heading), dx = p[0] - k.x, dz = p[1] - k.z;
    const fwd = dx * sh + dz * ch, left = dx * ch - dz * sh, D2 = fwd * fwd + left * left;
    const kap = 2 * left / Math.max(D2, 1), Lw = KART.a + KART.b;
    // giro pedido por geometría + la deriva que exige el neumático para dar esa fuerza
    let delta = Math.atan(Lw * kap) + clamp(kap * v * v / (9.81 * 1.5), -1, 1) * 0.055 + (kap * v - k.r) * 0.035;
    const steer = clamp(delta / k.steerLimit(v), -1, 1);
    const a = this.profile[(i0 + 2) % N], b = this.profile[(i0 + 3 + Math.round(v * 0.12)) % N];
    const off = clamp(1 - Math.abs(this.lane) * 0.02, 0.9, 1), vt = Math.min(a, b) * this.skill * off, e = vt - v;
    return { throttle: clamp(0.35 + e * 0.9, 0, 1), brake: clamp(-e * 0.55 - 0.15, 0, 1), steer, handbrake: false, assist: 2, steerRate: 7 };
  }
}
