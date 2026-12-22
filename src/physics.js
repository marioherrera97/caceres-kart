// Dinámica del kart: chasis rígido sobre cuatro ruedas (sin suspensión, los neumáticos son el muelle),
// eje trasero macizo sin diferencial, motor y freno solo detrás, como un kart de alquiler de verdad.
//
//  · Cada rueda tiene su carga (muelle vertical), su superficie y su deslizamiento combinado.
//  · El eje macizo obliga a las dos ruedas traseras a girar igual: en curva una arrastra y el kart
//    subvira hasta que el avance de la dirección levanta la trasera interior. No está «programado»:
//    sale del reparto de cargas y de las fuerzas de cada rueda.
//  · Fuerzas de neumático en función del deslizamiento total (bloquear o patinar quita agarre lateral).
import { clamp } from './math.js';
import { heightAt, sampleTerrain } from './terrain.js';

export const KART = {
  mass: 155,             // kg (kart + piloto)
  Iz: 39, Ip: 19, Ir: 13, // inercias de guiñada, cabeceo y balanceo (kg·m²)
  a: 0.60, b: 0.44,      // centro de gravedad -> eje delantero / trasero (m)
  twF: 1.03, twR: 1.15,  // vías
  h: 0.25,               // altura del centro de gravedad
  kt: 62000, ct: 620,    // rigidez y amortiguación vertical de cada neumático
  jack: 0.021,           // m que baja la rueda delantera interior por radián de volante (avance)
  maxSteer: 0.56,        // rad en las ruedas
  CdA: 0.62, rho: 1.2,
  wheelR: 0.14, axleI: 0.42,
  reverseMax: 3.3,
  F: { C: 1.42, sp: 0.150, grip: 1.00 }, // goma delantera: pico de deslizamiento y caída
  R: { C: 1.26, sp: 0.150, grip: 1.16 }, // trasera más ancha, más progresiva
  loadSens: 0.075,       // pierde algo de coeficiente al cargarla
  surf: {
    track: { mu: 1.76, roll: 0.016, amp: 0.0015, name: 'track' },
    curb: { mu: 1.70, roll: 0.020, amp: 0.003, name: 'curb' },
    dirt: { mu: 1.25, roll: 0.035, amp: 0.0035, name: 'dirt' },
    grass: { mu: 0.95, roll: 0.085, amp: 0.005, name: 'grass' },
  },
};
// empuje ya escalado a la masa del modelo: un kart de alquiler con piloto ronda los 200-240 kg, no 155
export const MODELS = {
  k400: { name: '400 cc · 13 CV', power: 7600, maxDrive: 760, vRef: 24.5 },
  k270: { name: '270 cc · 9 CV', power: 5500, maxDrive: 590, vRef: 21 },
};
export const RPM_MAX = 6200;

// ayudas a la conducción: 0 casi ninguna (trompea si te pasas), 1 media, 2 completa
export const ASSIST = [
  { name: 'Realista', counter: 0.22, tc: 0.2, abs: 0.25, yaw: 0.2 },
  { name: 'Media', counter: 0.55, tc: 0.6, abs: 0.7, yaw: 0.5 },
  { name: 'Completa', counter: 0.95, tc: 1, abs: 1, yaw: 1 },
];

// rugosidad del suelo: suma de ondas inconmensurables, barata y continua
const bumps = (x, z) => 0.5 * Math.sin(x * 1.9 + 1.3 * Math.sin(z * 0.83)) + 0.35 * Math.sin(z * 3.7 + x * 2.3) + 0.25 * Math.sin(x * 7.1 - z * 6.3) + 0.12 * Math.sin(x * 13.7 + z * 11.9);

const ter = [0, 0, 0];

export class Kart {
  constructor(track, walls, { model = 'k400', rate = 1 } = {}) {
    this.track = track; this.walls = walls;
    this.model = MODELS[model]; this.rate = rate;
    this.w = [0, 1, 2, 3].map((i) => ({ // 0 DI, 1 DD, 2 TI, 3 TD (I = izquierda)
      x: 0, z: 0, fwd: i < 2 ? KART.a : -KART.b, left: (i % 2 ? -1 : 1) * (i < 2 ? KART.twF : KART.twR) / 2,
      Fz: 380, comp: 0, s: KART.surf.track, slip: 0, sx: 0, sy: 0, gy: 0, pr: { i: 0, lat: 0, s: 0, halfW: 4 },
    }));
    this.reset(track.N - 14);
  }
  setModel(m) { this.model = MODELS[m] || MODELS.k400; }

  reset(idx, lat = 0) {
    const p = this.track.poseAt(idx, lat), K = KART;
    this.x = p.x; this.z = p.z; this.heading = p.heading;
    this.vx = 0; this.vy = 0; this.r = 0; this.steer = 0; this.ax = 0; this.ay = 0; this.axS = 0; this.ayS = 0;
    this.omega = 0; this.rpm = 1700; this.wheelSpinF = 0; this.wheelSpinR = 0; this.throttle = 0; this.brake = 0;
    this.temp = 0.55; this.vib = 0;
    // cuerpo vertical: altura del chasis y sus giros respecto a la horizontal
    sampleTerrain(this.x, this.z, ter); const sh = Math.sin(p.heading), ch = Math.cos(p.heading);
    this.y = ter[0]; this.vyy = 0;
    this.pitch = Math.atan(ter[1] * sh + ter[2] * ch); this.pitchV = 0; // + = morro arriba
    this.roll = Math.atan(ter[1] * ch - ter[2] * sh); this.rollV = 0;   // + = lado izquierdo arriba
    this.sag = K.mass * 9.81 / (4 * K.kt); this.y -= this.sag;
    this.hint = ((idx % this.track.N) + this.track.N) % this.track.N;
    this.proj = this.track.project(this.x, this.z, this.hint);
    this.surface = 'track'; this.impact = 0; this.slip = 0; this.slipR = 0; this.slipF = 0; this.lift = 0; this.onCurb = false; this.offAll = false;
    for (const w of this.w) { w.pr.i = this.hint; w.Fz = 380; w.slip = 0; }
  }
  get speed() { return Math.hypot(this.vx, this.vy); }

  // ángulo máximo útil a cada velocidad: geometría del giro al límite de agarre + deriva de pico
  steerLimit(v) {
    const L = KART.a + KART.b, g = 1.36 * 9.81;
    return Math.min(KART.maxSteer, Math.atan(L * g / Math.max(v * v, 1)) + 0.15);
  }

  _surface(w) {
    const pr = this.track.project(w.x, w.z, this.hint, 6, w.pr), off = Math.abs(pr.lat) - pr.halfW, S = KART.surf;
    if (off < 0) return S.track;
    if (off < 0.5) return Math.abs(this.track.K[pr.i]) > 1 / 40 ? S.curb : S.dirt;
    return off < 0.9 ? S.dirt : S.grass;
  }

  step(dt, input) {
    const K = KART, M = this.model, g = 9.81, m = K.mass, L = K.a + K.b;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const v = this.speed, vx0 = this.vx;
    this.proj = this.track.project(this.x, this.z, this.hint, 25, this.proj); this.hint = this.proj.i;
    const A = ASSIST[input.assist ?? 1];

    // ---------- mandos ----------
    let thr = clamp(input.throttle, 0, 1), brk = clamp(input.brake, 0, 1);
    const kin = 1 - clamp((Math.abs(this.vx) - 0.8) / 2.4, 0, 1); // 1 casi parado: rueda sin deslizar
    const beta = v > 2 && this.vx > 0 ? Math.atan2(this.vy, this.vx) : 0;
    const aR = v > 2 && this.vx > 0 ? Math.atan2(this.vy - K.b * this.r, this.vx) : 0;
    let target = clamp(input.steer, -1, 1) * (input.raw ? K.maxSteer : this.steerLimit(v));
    if (v > 3 && this.vx > 0) {
      const ex = Math.max(0, Math.abs(aR) - 0.09);
      target += Math.sign(aR) * ex * A.counter * 1.1;                         // contravolante
      if (A.yaw > 0) { const fl = Math.atan2(this.vy + K.a * this.r, this.vx), lim = K.F.sp * (1.9 - 0.75 * A.yaw); target = clamp(target, fl - lim, fl + lim); }
      thr *= 1 - A.tc * clamp((this.slipR - 0.13) * 5, 0, 0.75);              // control de tracción
      brk *= 1 - A.abs * clamp((this.slipR - 0.12) * 6, 0, 0.8);              // antibloqueo
      brk *= 1 - A.yaw * 0.55 * clamp(Math.abs(this.ay) / 9 - 0.25, 0, 1);    // frenar girando no descoloca la trasera
    }
    target = clamp(target, -K.maxSteer, K.maxSteer);
    const rate = (input.steerRate ?? 5.5) * (0.55 + 0.45 * clamp((16 - v) / 10, 0, 1));
    this.steer += clamp(target - this.steer, -rate * dt, rate * dt);
    this.throttle += clamp(thr - this.throttle, -9 * dt, 7 * dt); this.brake += clamp(brk - this.brake, -12 * dt, 9 * dt);
    const d = this.steer, td = Math.tan(d);

    // ---------- ruedas: posición, superficie y carga vertical ----------
    const sp = Math.sin(this.pitch), sr = Math.sin(this.roll);
    let Fzs = 0, Mp = 0, Mr = 0, grassN = 0, curbN = 0, vib = 0;
    for (let i = 0; i < 4; i++) {
      const w = this.w[i];
      w.x = this.x + sh * w.fwd + ch * w.left; w.z = this.z + ch * w.fwd - sh * w.left;
      const s = w.s = this._surface(w);
      if (s.name === 'grass' || s.name === 'dirt') grassN++; else if (s.name === 'curb') curbN++;
      let gy = heightAt(w.x, w.z) + bumps(w.x, w.z) * s.amp;
      if (s.name === 'curb') { const o = Math.abs(w.pr.lat) - w.pr.halfW; gy += (0.013 + 0.004 * Math.sin(w.pr.s * 11)) * clamp(Math.min(o, 0.5 - o) / 0.14, 0, 1); }
      if (i < 2) gy += K.jack * d * (i === 0 ? 1 : -1);                       // avance: baja la rueda interior
      const gv = clamp((gy - w.gy) / dt, -2.5, 2.5); w.gy = gy;
      const by = this.y + sp * w.fwd + sr * w.left, bv = this.vyy + this.pitchV * w.fwd + this.rollV * w.left;
      w.comp = gy - by;
      let F = w.comp > 0 ? K.kt * w.comp + K.ct * (gv - bv) : 0;
      F = clamp(F, 0, 2600); w.Fz = F;
      Fzs += F; Mp += F * w.fwd; Mr += F * w.left;
      vib += Math.abs(gv - bv) * s.amp;
    }
    this.vib += (vib - this.vib) * Math.min(1, dt * 10);

    // ---------- motor, embrague y freno sobre el eje macizo ----------
    const wv = this.omega * K.wheelR;
    let T = 0;
    if (this.throttle > 0.01) {
      const over = clamp((Math.abs(wv) - M.vRef) / 0.8, 0, 1);                // limitador
      T = this.throttle * Math.min(M.maxDrive, M.power / Math.max(Math.abs(wv), 1)) * K.wheelR * (1 - over);
      if (this.vx < -0.4) T += this.throttle * 60;
    }
    let Tb = 0; // par que se opone al giro
    if (this.brake > 0.01) {
      if (this.vx > 0.35 || this.omega * K.wheelR > 0.5) Tb = this.brake * 205;
      else if (this.throttle <= 0.01) T = -this.brake * 78 * clamp((K.reverseMax + this.vx) / 1.2, 0, 1); // marcha atrás
    }
    // retención al soltar el gas: en un kart de alquiler (motor, eje macizo y goma dura) basta para casi todas
    // las curvas. Una parte frena el eje y el resto el kart entero, para que no descoloque la trasera.
    const hold = this.vx > 1.5 ? (1 - clamp(this.throttle / 0.25, 0, 1)) * clamp((this.vx - 1.5) / 4, 0, 1) : 0;
    Tb += hold * (16 + 0.7 * this.vx);
    if (input.handbrake) Tb += 420;

    // ---------- fuerzas de cada rueda ----------
    let FX = 0, FY = 0, MZ = 0, Fr = 0, dF = 0, slipF = 0, slipR = 0, heat = 0;
    const tk = 0.955 + 0.045 * clamp(this.temp, 0, 1);
    const damp = clamp(v / 6, 0.25, 1);
    for (let i = 0; i < 4; i++) {
      const w = this.w[i], front = i < 2, P = front ? K.F : K.R;
      const ux = this.vx - this.r * w.left, uy = this.vy + this.r * w.fwd;    // velocidad del punto de contacto
      let dw = 0;
      if (front) dw = Math.atan(td / (1 - (td * w.left * 0.8) / L));          // Ackermann al 80 %
      const c = Math.cos(dw), s = Math.sin(dw), lx = ux * c + uy * s, ly = uy * c - ux * s;
      const ref = Math.max(Math.abs(lx), 2.2);
      const sy = ly / ref, sx = front ? 0 : (lx - wv) / ref;                  // >0 = la rueda frena al kart
      const sl = Math.hypot(sx, sy);
      const mu = w.s.mu * P.grip * tk * (1 - K.loadSens * (w.Fz / 380 - 1));
      const Fm = Math.max(0, mu) * w.Fz, B = Math.tan(Math.PI / (2 * P.C)) / P.sp;
      const f = sl > 1e-6 ? Fm * Math.sin(P.C * Math.atan(B * sl)) / sl : Fm * P.C * B;
      let fx = -f * sx - w.s.roll * w.Fz * clamp(lx / 0.3, -1, 1), fy = -f * sy;
      if (!front) { Fr += -f * sx; dF += f / ref; }
      fy *= 1 - kin;
      const X = fx * c - fy * s, Y = fy * c + fx * s;
      FX += X; FY += Y; MZ += Y * w.fwd - X * w.left * (1 - kin);
      w.sx = sx; w.sy = sy; w.slip = sl * (1 - kin);
      if (front) slipF = Math.max(slipF, w.slip); else slipR = Math.max(slipR, w.Fz > 60 ? w.slip : 0);
      heat += sl * Fm * v;
    }
    // giro del eje: integración implícita (el neumático es muy rígido a baja velocidad)
    const R = K.wheelR, I = K.axleI, k = dF * R * R;
    let om = this.omega + (dt * (T - Fr * R) + dt * k * this.ax * dt / R) / (I + dt * k);
    if (Tb > 0) { const q = dt * Tb / (I + dt * k); om = Math.abs(om) <= q ? 0 : om - Math.sign(om) * q; }
    this.omega = om;
    this.slipF += (slipF - this.slipF) * Math.min(1, dt * 40); this.slipR += (slipR - this.slipR) * Math.min(1, dt * 40); this.slip = Math.max(this.slipF, this.slipR);
    this.temp += (clamp(0.35 + heat * 4.5e-5, 0, 1.15) - this.temp) * dt * 0.035;

    const drag = 0.5 * K.rho * K.CdA * v + hold * K.mass * 1.75 / Math.max(v, 1.5);
    sampleTerrain(this.x, this.z, ter);
    const gF = ter[1] * sh + ter[2] * ch, gL = ter[1] * ch - ter[2] * sh;
    this.gradF = gF; this.gradL = gL;
    FX += -drag * this.vx - m * g * gF * (Math.abs(this.vx) < 0.15 && thr < 0.01 ? 0 : 1); FY += -drag * this.vy - m * g * gL * (1 - kin);
    MZ -= this.r * (Math.abs(this.vx) < 1 ? 60 : 9) * damp;

    // ---------- integración ----------
    this.ax = FX / m; this.ay = FY / m;
    this.vx += (this.ax + this.r * this.vy) * dt; this.vy += (this.ay - this.r * vx0) * dt; this.r += MZ / K.Iz * dt;
    if (kin > 0) { // casi parado: geometría pura de la dirección, sin girar sobre sí mismo
      const rK = this.vx * td / L, q = kin * Math.min(1, dt * 60);
      this.r += (rK - this.r) * q; this.vy += (rK * K.b - this.vy) * q;
      if (Math.abs(this.vx) < 0.12 && thr < 0.01 && brk < 0.01) { this.vx *= 0.96; this.omega *= 0.9; }
    }
    this.axS += (this.ax - this.axS) * Math.min(1, dt * 14); this.ayS += (this.ay - this.ayS) * Math.min(1, dt * 14);
    this.x += (this.vx * sh + this.vy * ch) * dt; this.z += (this.vx * ch - this.vy * sh) * dt; this.heading += this.r * dt;

    // chasis en vertical: el peso, más el par de vuelco de las fuerzas del suelo
    this.vyy += (Fzs / m - g) * dt; this.y += this.vyy * dt;
    this.pitchV += (Mp + (FX + drag * this.vx) * K.h) / K.Ip * dt; this.rollV += (Mr + FY * K.h) / K.Ir * dt;
    this.pitchV *= 1 - 1.5 * dt; this.rollV *= 1 - 1.5 * dt;
    this.pitch += this.pitchV * dt; this.roll += this.rollV * dt;
    const pG = Math.atan(gF), rG = Math.atan(gL);
    this.pitch = clamp(this.pitch, pG - 0.16, pG + 0.16); this.roll = clamp(this.roll, rG - 0.14, rG + 0.14);
    if (this.y < ter[0] - 0.05) { this.y = ter[0] - 0.05; this.vyy = Math.max(0, this.vyy); }

    const inner = this.steer > 0 ? this.w[2] : this.w[3];
    this.lift = Math.abs(this.steer) > 0.05 && inner.Fz < 15 ? 1 : 0;
    this.surface = grassN >= 2 ? 'grass' : curbN ? 'curb' : grassN ? 'dirt' : 'track';
    this.onCurb = curbN > 0; this.offAll = grassN === 4;

    this.impact *= Math.exp(-dt * 6);
    this.walls?.collide(this);

    // ---------- ruedas visibles y régimen ----------
    this.wheelSpinF += this.vx / 0.135 * dt; this.wheelSpinR += this.omega * dt;
    const wr = Math.abs(this.omega) * K.wheelR / M.vRef * RPM_MAX, clutch = this.vx < -0.3 ? 2300 + 500 * this.brake : 1700 + 1500 * this.throttle;
    const goal = Math.min(RPM_MAX * 1.01, Math.max(wr, clutch));
    this.rpm += (goal - this.rpm) * Math.min(1, dt * 11);
  }

  // choque contra algo fijo: n apunta hacia el kart, off = posición del contacto a lo largo del chasis
  hit(nx, nz, pen, off, e, mu = 0.3) {
    this.x += nx * pen; this.z += nz * pen;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const ox = sh * off + -nx * 0.6, oz = ch * off + -nz * 0.6;               // brazo hasta el contacto
    let wx = this.vx * sh + this.vy * ch, wz = this.vx * ch - this.vy * sh;
    const vn = (wx + this.r * oz) * nx + (wz - this.r * ox) * nz;             // incluye el giro
    if (vn >= 0) return 0;
    const cr = oz * nx - ox * nz, j = -(1 + e) * vn / (1 / KART.mass + cr * cr / KART.Iz * 0.6);
    const tx = -nz, tz = nx, vt = wx * tx + wz * tz, jt = clamp(-vt * KART.mass * 0.4, -mu * j, mu * j);
    wx += (nx * j + tx * jt) / KART.mass; wz += (nz * j + tz * jt) / KART.mass;
    this.vx = wx * sh + wz * ch; this.vy = wx * ch - wz * sh;
    this.r = clamp(this.r + cr * j / KART.Iz * 0.6, -4.5, 4.5);
    this.omega = this.vx / KART.wheelR;
    this.impact = Math.max(this.impact, Math.min(1, -vn / 8));
    return -vn;
  }
}

// ---------- obstáculos: postes (círculos), muros de neumáticos (segmentos) y edificios (cajas) ----------
export class Walls {
  constructor() { this.cell = 6; this.g = new Map(); this.id = 0; }
  _put(x0, z0, x1, z1, o) {
    o.id = this.id++; o.stamp = -1;
    for (let i = Math.floor(x0 / this.cell); i <= Math.floor(x1 / this.cell); i++) for (let j = Math.floor(z0 / this.cell); j <= Math.floor(z1 / this.cell); j++) {
      const k = (i + 512) * 1024 + j + 512; let l = this.g.get(k); if (!l) this.g.set(k, l = []); l.push(o);
    }
  }
  circle(x, z, r, e = 0.15) { this._put(x - r - 1.2, z - r - 1.2, x + r + 1.2, z + r + 1.2, { ax: x, az: z, bx: x, bz: z, r, e }); }
  segment(ax, az, bx, bz, r, e = 0.3) { this._put(Math.min(ax, bx) - r - 1.2, Math.min(az, bz) - r - 1.2, Math.max(ax, bx) + r + 1.2, Math.max(az, bz) + r + 1.2, { ax, az, bx, bz, r, e }); }
  quad(q) { for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; this.segment(a[0], a[1], b[0], b[1], 0.12, 0.1); } }
  collide(k) {
    const sh = Math.sin(k.heading), ch = Math.cos(k.heading), R = 0.62;
    for (const off of [0.42, -0.36]) {
      const cx = k.x + sh * off, cz = k.z + ch * off;
      const l = this.g.get((Math.floor(cx / this.cell) + 512) * 1024 + Math.floor(cz / this.cell) + 512); if (!l) continue;
      for (const o of l) {
        const ex = o.bx - o.ax, ez = o.bz - o.az, q = ex * ex + ez * ez, u = q > 0 ? clamp(((cx - o.ax) * ex + (cz - o.az) * ez) / q, 0, 1) : 0;
        const nx = cx - o.ax - ex * u, nz = cz - o.az - ez * u, D = Math.hypot(nx, nz), md = R + o.r;
        if (D < md && D > 1e-5) k.hit(nx / D, nz / D, md - D, off, o.e);
      }
    }
  }
}

// choque entre dos karts (dos círculos por kart)
export function collideKarts(a, b) {
  const dx = a.x - b.x, dz = a.z - b.z; if (dx * dx + dz * dz > 5) return 0;
  let hit = 0;
  for (const oa of [0.42, -0.36]) for (const ob of [0.42, -0.36]) {
    const ax = a.x + Math.sin(a.heading) * oa, az = a.z + Math.cos(a.heading) * oa, bx = b.x + Math.sin(b.heading) * ob, bz = b.z + Math.cos(b.heading) * ob;
    let nx = ax - bx, nz = az - bz; const D = Math.hypot(nx, nz); if (D > 1.2 || D < 1e-5) continue;
    nx /= D; nz /= D; const pen = (1.2 - D) / 2;
    a.x += nx * pen; a.z += nz * pen; b.x -= nx * pen; b.z -= nz * pen;
    const V = (k) => { const s = Math.sin(k.heading), c = Math.cos(k.heading); return [k.vx * s + k.vy * c, k.vx * c - k.vy * s]; };
    const va = V(a), vb = V(b), vn = (va[0] - vb[0]) * nx + (va[1] - vb[1]) * nz; if (vn >= 0) continue;
    const j = -1.25 * vn / 2, S = (k, v) => { const s = Math.sin(k.heading), c = Math.cos(k.heading); k.vx = v[0] * s + v[1] * c; k.vy = v[0] * c - v[1] * s; };
    S(a, [va[0] + nx * j, va[1] + nz * j]); S(b, [vb[0] - nx * j, vb[1] - nz * j]);
    const spin = (k, o, sg) => { const cr = (Math.cos(k.heading) * o * nx - Math.sin(k.heading) * o * nz) * sg; k.r = clamp(k.r + cr * j * KART.mass / KART.Iz * 0.35, -3, 3); };
    spin(a, oa, 1); spin(b, ob, -1);
    hit = Math.max(hit, -vn);
  }
  return hit;
}
