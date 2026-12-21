// Dinámica del kart: modelo bicicleta con neumáticos saturables, tracción y freno en eje trasero
// (como un kart real: eje rígido, sin diferencial ni freno delantero), transferencia de carga.
import { clamp } from './math.js';
import { slopeAt } from './terrain.js';

export const KART = {
  mass: 155,          // kg (kart + piloto)
  Iz: 41,             // kg·m²
  a: 0.60,            // CdG -> eje delantero (m)
  b: 0.44,            // CdG -> eje trasero (m)
  h: 0.26,            // altura del CdG
  Cf: 15600, Cr: 21000,// rigidez a deriva (N/rad); eje trasero rígido = subviraje estable
  peakCf: 1.3, peakCr: 1.08, // forma de la curva de neumático (delante cae algo tras el pico, detrás casi plana)
  frontGrip: 0.98,    // ruedas delanteras más estrechas (4,5" vs 7,1"): un punto de subviraje al límite
  power: 9600,        // W (≈13 CV)
  maxDrive: 980,      // N fuerza máx a baja velocidad (embrague centrífugo)
  CdA: 0.62, rho: 1.2,
  wheelR: 0.14,
  gear: 5.4,          // relación piñón/corona
  maxSteer: 0.53,     // rad (ruedas)
  reverseMax: 3.3,    // m/s marcha atrás (≈12 km/h)
  track: { mu: 1.60, roll: 0.018 },   // slicks de alquiler en asfalto seco
  curb: { mu: 1.38, roll: 0.03 },
  grass: { mu: 0.60, roll: 0.16 },
  dirt: { mu: 0.80, roll: 0.08 },
};

// curva tipo Pacejka simplificada: pendiente inicial = C, pico = Fmax, caída suave después
function tire(alpha, C, Fmax, Cs) {
  const F = Math.max(Fmax, 1);
  const B = C / (Cs * F);
  const x = Math.min(Math.abs(B * alpha), 12);
  return Math.sign(alpha) * F * Math.sin(Cs * Math.atan(x));
}

export class Kart {
  constructor(track, colliders, boxes) {
    this.track = track;
    this.colliders = colliders;
    this.boxes = boxes;
    this.grid = new Map();
    for (const c of colliders) {
      const k = `${Math.floor(c.x / 4)},${Math.floor(c.z / 4)}`;
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(c);
    }
    this.reset(track.N - 14);
  }

  reset(idx) {
    const p = this.track.poseAt(idx);
    this.x = p.x; this.z = p.z; this.heading = p.heading;
    this.vx = 0; this.vy = 0; this.r = 0;
    this.steer = 0; this.ax = 0; this.ay = 0;
    this.wheelSpinF = 0; this.wheelSpinR = 0;
    this.rpm = 2200; this.surface = 'track';
    this.hint = (idx + this.track.N) % this.track.N;
    this.proj = this.track.project(this.x, this.z, this.hint);
    this.impact = 0; this.slip = 0; this.onCurb = false;
  }

  get steeringLimit() { return .42 + (KART.maxSteer - .42) * clamp((14 - this.speed) / 8, 0, 1); }

  get speed() { return Math.hypot(this.vx, this.vy); }

  surfaceAt(x, z) {
    const pr = this.track.project(x, z, this.hint);
    const off = Math.abs(pr.lat) - pr.halfW;
    if (off < 0) return { s: KART.track, name: 'track', pr };
    if (off < 0.6) return { s: KART.dirt, name: 'edge', pr };
    return { s: KART.grass, name: 'grass', pr };
  }

  step(dt, input) {
    const K = KART, g = 9.81, L = K.a + K.b;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    // ejes en mundo
    const fx = this.x + sh * K.a, fz = this.z + ch * K.a;
    const rx = this.x - sh * K.b, rz = this.z - ch * K.b;
    const sf = this.surfaceAt(fx, fz), sr = this.surfaceAt(rx, rz);
    this.proj = this.track.project(this.x, this.z, this.hint);
    this.hint = this.proj.i;
    this.surface = sr.name === 'track' && sf.name === 'track' ? 'track' : (sr.name === 'grass' || sf.name === 'grass') ? 'grass' : 'edge';
    // ¿sobre piano? (franja interior en curvas cerradas)
    const offC = Math.abs(this.proj.lat) - this.proj.halfW;
    this.onCurb = Math.abs(this.track.K[this.proj.i]) > 1 / 17 && offC > -0.9 && offC < 0.9 && Math.sign(this.proj.lat) === Math.sign(this.track.K[this.proj.i]);

    // dirección: más suave con velocidad (ayuda con teclado)
    const v = this.speed;
    const slow = clamp((14 - v) / 8, 0, 1);
    const lock = this.steeringLimit;
    // El piloto automático pide un ángulo de rueda. Para conducir a mano
    // se conserva la precisión en recta y se amplía el recorrido en horquillas.
    const steerLim = input.analog ? lock : lock * clamp(1.15 - v / 32, 0.42, 1);
    let target = input.steer * steerLim;
    // ayudas (por defecto con teclado): contravolante automático y límite de deriva delantera
    const assist = input.assist ?? !input.analog;
    let thr = input.throttle;
    if (assist && this.vx > 3) {
      const arNow = Math.atan2(this.vy - K.b * this.r, this.vx);
      const ex = Math.max(0, Math.abs(arNow) - 0.07);
      target += Math.sign(arNow) * ex * 0.8;                          // contravolante suave
      thr *= clamp(1 - Math.max(0, Math.abs(arNow) - 0.13) * 3, 0.45, 1); // control de tracción (suave: deja salir acelerando)
      const flow = Math.atan2(this.vy + K.a * this.r, this.vx);
      // Dosificar el gas cuando se pide más giro del que admite el eje delantero.
      const demand = Math.abs(target - flow);
      const corner = clamp((demand - .09) / .12, 0, 1) * clamp((v - 5) / 4, 0, 1);
      thr *= 1 - .5 * corner * Math.abs(input.steer);
      target = clamp(target, flow - .17, flow + .17);                  // no "arar" con el morro
    }
    target = clamp(target, -K.maxSteer, K.maxSteer);
    const rate = input.analog ? 12 : 2.6 + 1.15 * slow;
    this.steer += clamp(target - this.steer, -rate * dt, rate * dt);
    const d = this.steer;

    // cargas
    let Fzf = (K.mass * g * K.b - K.mass * this.ax * K.h) / L;
    let Fzr = (K.mass * g * K.a + K.mass * this.ax * K.h) / L;
    Fzf = Math.max(Fzf, 120); Fzr = Math.max(Fzr, 120);
    const muF = sf.s.mu * K.frontGrip * (this.onCurb ? 0.92 : 1), muR = sr.s.mu * (this.onCurb ? 0.92 : 1);

    // tracción / freno (eje trasero)
    const vx = this.vx, vy = this.vy, r = this.r;
    let Fx = 0;
    if (thr > 0) {
      const vxs = Math.max(Math.abs(vx), 1);
      Fx = thr * Math.min(K.maxDrive, K.power / vxs);
      if (vx < -0.5) Fx += thr * muR * Fzr * 0.8; // frenar marcha atrás
    }
    if (input.brake > 0) {
      if (vx > 0.4) Fx -= input.brake * muR * Fzr * 0.72;
      else if (input.throttle <= 0) {
        // marcha atrás: parado (o ya yendo hacia atrás) el freno empuja hacia atrás hasta ~12 km/h
        // (antes, al pasar de -0,4 m/s el freno volvía a frenar y el kart se quedaba casi clavado)
        Fx -= input.brake * 560 * clamp((K.reverseMax + vx) / 1.2, 0, 1);
      }
    }
    if (input.handbrake && Math.abs(vx) > 0.4) Fx -= Math.sign(vx) * muR * Fzr;
    const maxFxR = muR * Fzr;
    Fx = clamp(Fx, -maxFxR, maxFxR);

    // deriva
    const vxe = Math.max(Math.abs(vx), 1.2) * (vx < 0 ? -1 : 1);
    const af = Math.atan2(vy + K.a * r, Math.abs(vxe)) - d * Math.sign(vxe);
    const ar = Math.atan2(vy - K.b * r, Math.abs(vxe));
    // elipse de fricción blanda: la tracción/frenada resta agarre lateral, sin anularlo del todo
    const Ff = muF * Fzf, Fr = muR * Fzr * Math.sqrt(Math.max(0.35, 1 - 0.4 * (Fx / maxFxR) ** 2));
    let Fyf = -tire(af, K.Cf, Ff, K.peakCf), Fyr = -tire(ar, K.Cr, Fr, K.peakCr);
    if (vx < 0) { Fyf = -Fyf; }
    if (input.handbrake) Fyr *= 0.45;
    // a muy baja velocidad el ángulo de deriva no está definido (vx → 0): en vez de fuerzas de
    // neumático se usa la geometría pura de la dirección (modelo cinemático), así parado no gira
    const kin = 1 - clamp((Math.abs(vx) - 1) / 3, 0, 1); // 1 por debajo de 1 m/s, 0 desde 4 m/s
    Fyf *= 1 - kin; Fyr *= 1 - kin;
    this.slip = Math.max(Math.abs(af), Math.abs(ar)) * (1 - kin);

    const sp = Math.hypot(vx, vy);
    const drag = 0.5 * K.rho * K.CdA * sp;
    const rollF = (sf.s.roll * Fzf + sr.s.roll * Fzr);
    const rollX = Math.abs(vx) > 0.05 ? rollF * Math.sign(vx) : vx / 0.05 * rollF;

    // pendiente del terreno: la gravedad empuja cuesta abajo (eje longitudinal y lateral)
    const [hx, hz] = slopeAt(this.x, this.z);
    const gradF = hx * sh + hz * ch, gradL = hx * Math.cos(this.heading) - hz * Math.sin(this.heading);
    this.gradF = gradF; this.gradL = gradL;
    const FX = Fx - Fyf * Math.sin(d) - drag * vx - rollX - K.mass * g * gradF;
    const FY = Fyf * Math.cos(d) + Fyr - drag * vy - (Math.abs(vx) < 1 ? vy * 300 : 0) - K.mass * g * gradL;
    // eje trasero rígido: la rueda interior arrastra y amortigua la guiñada
    const MZ = K.a * Fyf * Math.cos(d) - K.b * Fyr - (Math.abs(vx) < 1 ? r * 80 : r * (3 + 1.3 * Math.abs(vx)));

    this.ax = FX / K.mass; this.ay = FY / K.mass;
    this.vx += (this.ax + r * vy) * dt;
    this.vy += (this.ay - r * vx) * dt;
    this.r += (MZ / K.Iz) * dt;
    if (kin > 0) {
      // rodadura sin deslizar: guiñada = v·tan(δ)/L y el eje trasero no se desplaza de lado
      const rK = this.vx * Math.tan(d) / L;
      this.r += (rK - this.r) * kin;
      this.vy += (rK * K.b - this.vy) * kin;
    }
    if (Math.abs(this.vx) < 0.02 && input.throttle <= 0 && input.brake <= 0) this.vx *= 0.9;

    // integrar posición
    const lx = Math.cos(this.heading), lz = -Math.sin(this.heading); // izquierda
    this.x += (this.vx * sh + this.vy * lx) * dt;
    this.z += (this.vx * ch + this.vy * lz) * dt;
    this.heading += this.r * dt;

    this._collide(dt);

    // ruedas y motor
    this.wheelSpinF += this.vx / 0.135 * dt;
    const rearSlip = input.throttle > 0 && Math.abs(Fx) >= maxFxR * 0.99 ? 6 : 0;
    this.wheelSpinR += (this.vx / K.wheelR + rearSlip * input.throttle) * dt;
    const wheelRpm = Math.abs(this.vx) / (2 * Math.PI * K.wheelR) * 60 * K.gear;
    const clutch = 2400 + input.throttle * 5200;
    const rpmTarget = Math.max(wheelRpm, input.throttle > 0 && wheelRpm < clutch ? clutch * Math.min(1, 0.5 + wheelRpm / clutch) : 2100);
    this.rpm += (Math.min(rpmTarget, 15500) - this.rpm) * Math.min(1, dt * 12);
    this.impact *= Math.exp(-dt * 6);
  }

  _collide() {
    const R = 0.66;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    for (const off of [0.5, -0.45]) {
      const cx = this.x + sh * off, cz = this.z + ch * off;
      const gx = Math.floor(cx / 4), gz = Math.floor(cz / 4);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const l = this.grid.get(`${gx + dx},${gz + dz}`); if (!l) continue;
        for (const c of l) this._resolve(cx, cz, c.x, c.z, R + c.r, off, c.tire ? 0.35 : 0.15);
      }
      for (const b of this.boxes) {
        const ddx = cx - b.x, ddz = cz - b.z;
        if (ddx * ddx + ddz * ddz > 400) continue;
        const c = Math.cos(b.rot), s = Math.sin(b.rot);
        // a espacio local de la caja (inversa de rotY)
        const lx = ddx * c - ddz * s, lz = ddx * s + ddz * c;
        const qx = clamp(lx, -b.hx, b.hx), qz = clamp(lz, -b.hz, b.hz);
        const wx = b.x + qx * c + qz * s, wz = b.z - qx * s + qz * c;
        this._resolve(cx, cz, wx, wz, R, off, 0.1);
      }
    }
  }

  _resolve(cx, cz, px, pz, minD, off, e) {
    let nx = cx - px, nz = cz - pz;
    const dist = Math.hypot(nx, nz);
    if (dist >= minD || dist < 1e-6) return;
    nx /= dist; nz /= dist;
    const pen = minD - dist;
    this.x += nx * pen; this.z += nz * pen;
    // velocidad en mundo
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    const lx = ch, lz = -sh;
    let wx = this.vx * sh + this.vy * lx, wz = this.vx * ch + this.vy * lz;
    // velocidad del punto de contacto (incluye giro)
    const vn = wx * nx + wz * nz;
    if (vn < 0) {
      const j = -(1 + e) * vn;
      wx += nx * j; wz += nz * j;
      // fricción tangencial
      const tx = -nz, tz = nx; const vt = wx * tx + wz * tz;
      wx -= tx * vt * 0.25; wz -= tz * vt * 0.25;
      this.vx = wx * sh + wz * ch; this.vy = wx * lx + wz * lz;
      // par: impacto fuera del CdG
      const ox = sh * off, oz = ch * off;
      this.r += KART.mass * (oz * nx - ox * nz) * j / KART.Iz * 0.35;
      this.r = clamp(this.r, -4, 4) * 0.85;
      this.impact = Math.max(this.impact, Math.min(1, -vn / 8));
    }
  }
}
