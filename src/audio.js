// Sonido sintetizado sin muestras externas. El motor se construye explosión a explosión: un monocilíndrico
// de 4 tiempos da un pulso de escape cada dos vueltas, con resonancias del tubo, silbido de admisión y
// ruido mecánico. Se generan bucles a varios regímenes (con y sin gas) y se funden según las revoluciones.
const RPM = [1700, 2500, 3400, 4500, 5700];

function engineLoop(ctx, rpm, load) {
  const sr = ctx.sampleRate, cyc = 120 / rpm, n = 14, len = Math.round(cyc * n * sr), x = new Float32Array(len + Math.round(sr * 0.25));
  let seed = rpm * 7 + (load ? 1 : 0); const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 2 - 1; };
  const res = load ? [[92, 26, 1], [188, 30, 0.75], [410, 42, 0.42], [890, 70, 0.22], [1750, 130, 0.10]] : [[84, 30, 1], [170, 38, 0.5], [390, 60, 0.18], [980, 120, 0.05]];
  for (let c = 0; c < n; c++) {
    const t0 = Math.round((c * cyc + rnd() * cyc * 0.006) * sr), amp = 1 + rnd() * (load ? 0.10 : 0.22), burst = Math.round(sr * (load ? 0.0045 : 0.003));
    for (const [f, d, g] of res) { const w = 2 * Math.PI * f * (1 + rnd() * 0.01) / sr, k = Math.exp(-d / sr * (load ? 1 : 1.35)); let e = g * amp; const m = Math.min(Math.round(sr * 0.2), x.length - Math.max(0, t0)); for (let i = 0; i < m; i++) { const q = t0 + i; if (q >= 0) x[q] += Math.sin(w * i) * e; e *= k; } }
    for (let i = 0; i < burst * 5; i++) { const q = t0 + i; if (q >= 0 && q < x.length) x[q] += rnd() * (load ? 0.55 : 0.18) * Math.exp(-i / burst); }           // chasquido de escape
    const t1 = t0 + Math.round(cyc * 0.5 * sr); for (let i = 0; i < burst * 3; i++) { const q = t1 + i; if (q >= 0 && q < x.length) x[q] += rnd() * 0.12 * Math.exp(-i / burst); } // válvulas
  }
  const b = ctx.createBuffer(1, len, sr), o = b.getChannelData(0); let mx = 0;
  for (let i = 0; i < len; i++) { o[i] = x[i] + (i < x.length - len ? x[len + i] : 0); mx = Math.max(mx, Math.abs(o[i])); }
  for (let i = 0; i < len; i++) o[i] = Math.tanh(o[i] / mx * (load ? 2.1 : 1.5)) * 0.8;
  return b;
}

class Voice {
  constructor(a, out) {
    const ctx = a.ctx; this.a = a; this.g = ctx.createGain(); this.g.gain.value = 0; this.f = ctx.createBiquadFilter(); this.f.type = 'lowpass'; this.f.frequency.value = 2500;
    this.pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null; this.f.connect(this.g); if (this.pan) { this.g.connect(this.pan); this.pan.connect(out); } else this.g.connect(out);
    this.s = []; for (const load of [0, 1]) RPM.forEach((r, i) => { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = a.loops[load][i]; s.loop = true; g.gain.value = 0; s.connect(g); g.connect(this.f); s.start(0, Math.random() * s.buffer.duration); this.s.push({ s, g, r, load, i }); });
  }
  set(rpm, load, gain, pan = 0, bright = 1, dop = 1) {
    const t = this.a.ctx.currentTime, k = 0.035; let p = 0; while (p < RPM.length - 2 && rpm > RPM[p + 1]) p++;
    const u = Math.min(1, Math.max(0, (rpm - RPM[p]) / (RPM[p + 1] - RPM[p])));
    for (const v of this.s) { const w = v.i === p ? Math.cos(u * Math.PI / 2) : v.i === p + 1 ? Math.sin(u * Math.PI / 2) : 0, l = v.load ? Math.sqrt(load) : Math.sqrt(1 - load) * 0.75; v.g.gain.setTargetAtTime(w * l, t, k); if (w > 0) v.s.playbackRate.setTargetAtTime(rpm / v.r * dop, t, k); }
    this.g.gain.setTargetAtTime(gain, t, 0.04); this.f.frequency.setTargetAtTime((900 + load * 3200 + rpm * 0.35) * bright, t, 0.05); if (this.pan) this.pan.pan.setTargetAtTime(pan, t, 0.05);
  }
}

export class EngineAudio {
  constructor() { this.ctx = null; this.muted = false; this.volume = 0.8; }
  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)(); ctx.resume?.();
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : this.volume; const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 5; this.master.connect(comp); comp.connect(ctx.destination);
    this.loops = [0, 1].map((l) => RPM.map((r) => engineLoop(ctx, r, l)));
    this.me = new Voice(this, this.master); this.others = [new Voice(this, this.master), new Voice(this, this.master)];
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; src.start(); const chain = (type, f, q) => { const b = ctx.createBiquadFilter(), g = ctx.createGain(); b.type = type; b.frequency.value = f; b.Q.value = q; g.gain.value = 0; src.connect(b); b.connect(g); g.connect(this.master); return { b, g }; };
    this.sq1 = chain('bandpass', 820, 14); this.sq2 = chain('bandpass', 1320, 18); this.scrub = chain('bandpass', 420, 1.1); this.wind = chain('lowpass', 500, 0.4); this.roll = chain('lowpass', 170, 0.8); this.grass = chain('lowpass', 520, 0.5);
    this.lfo = ctx.createOscillator(); this.lfo.type = 'triangle'; this.lfo.frequency.value = 20; const lg = ctx.createGain(); lg.gain.value = 0; this.lfo.connect(lg); lg.connect(this.roll.g.gain); this.lfo.start(); this.lfoG = lg;
  }
  setMuted(m) { this.muted = m; if (this.master) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.03); }
  setVolume(v) { this.volume = v; if (!this.muted) this.setMuted(false); }
  suspend(on) { if (this.ctx) on ? this.ctx.suspend() : this.ctx.resume(); }

  // k: kart del jugador · others: [{ d distancia, pan, rpm, load, dop }] · inside: cámara dentro del casco
  update(k, others, inside) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, v = k.speed, set = (n, g, f) => { n.g.gain.setTargetAtTime(g, t, 0.05); if (f) n.b.frequency.setTargetAtTime(f, t, 0.08); };
    this.me.set(k.rpm, k.throttle, 0.34 + 0.20 * k.throttle, 0, inside ? 0.8 : 1);
    this.others.forEach((vo, i) => { const o = others[i]; if (o) vo.set(o.rpm, o.load, Math.min(0.34, 1.5 / (3 + o.d * o.d * 0.09)), o.pan, Math.max(0.25, 1 - o.d / 60), o.dop); else vo.g.gain.setTargetAtTime(0, t, 0.1); });
    const road = k.surface === 'track' || k.surface === 'curb', sl = Math.max(k.slipR, k.slipF * 0.85), sq = road ? Math.min(1, Math.max(0, sl - 0.125) * 6) * Math.min(1, v / 7) : 0;
    set(this.sq1, sq * 0.42, 700 + v * 10 + sl * 260); set(this.sq2, sq * sq * 0.26, 1130 + v * 16 + sl * 380); set(this.scrub, sq * 0.16 + (road ? Math.min(0.05, sl * v * 0.02) : 0));
    set(this.wind, Math.min(0.30, v * v * 0.00052), 300 + v * 34); const bump = Math.min(1, k.vib * 45);
    set(this.roll, (road ? 0.10 : 0.22) * Math.min(1, v / 14) + bump * 0.2); set(this.grass, k.surface === 'grass' || k.surface === 'dirt' ? Math.min(0.42, v * 0.035) : 0);
    this.lfo.frequency.setTargetAtTime(Math.max(4, v / 0.57), t, 0.05); this.lfoG.gain.setTargetAtTime(k.onCurb ? 0.55 * Math.min(1, v / 5) : 0, t, 0.03);
  }
  quiet() { if (!this.ctx) return; const t = this.ctx.currentTime; for (const n of [this.sq1, this.sq2, this.scrub, this.wind, this.roll, this.grass]) n.g.gain.setTargetAtTime(0, t, 0.05); for (const v of [this.me, ...this.others]) v.g.gain.setTargetAtTime(0, t, 0.05); this.lfoG.gain.setTargetAtTime(0, t, 0.05); }
  tone(f, dur, vol = 0.25, type = 'square') { if (!this.ctx) return; const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain(); o.type = type; o.frequency.value = f; g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur); o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.02); }
  thump(s) {
    if (!this.ctx || s < 0.05) return; const ctx = this.ctx, t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(38, t + 0.22);
    g.gain.setValueAtTime(Math.min(0.9, s * 1.2), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3); o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.32);
    this.scrub.g.gain.setValueAtTime(Math.min(0.6, s), t); this.scrub.g.gain.setTargetAtTime(0, t + 0.03, 0.06);
  }
}
