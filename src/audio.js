// Sonido sintetizado de motor 2T + chirrido de neumáticos + golpes (WebAudio)
export class EngineAudio {
  constructor() { this.ctx = null; this.muted = false; }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain(); this.master.gain.value = 0.35; this.master.connect(ctx.destination);

    // motor: diente de sierra + cuadrada a media frecuencia -> distorsión -> filtro
    this.osc1 = ctx.createOscillator(); this.osc1.type = 'sawtooth';
    this.osc2 = ctx.createOscillator(); this.osc2.type = 'square';
    this.osc3 = ctx.createOscillator(); this.osc3.type = 'sawtooth';
    const g1 = ctx.createGain(); g1.gain.value = 0.5;
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    const g3 = ctx.createGain(); g3.gain.value = 0.18;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 3.2); }
    shaper.curve = curve;
    this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.Q.value = 3;
    this.engineGain = ctx.createGain(); this.engineGain.gain.value = 0.0;
    this.osc1.connect(g1); this.osc2.connect(g2); this.osc3.connect(g3);
    g1.connect(shaper); g2.connect(shaper); g3.connect(shaper);
    shaper.connect(this.filter); this.filter.connect(this.engineGain); this.engineGain.connect(this.master);
    // modulación de "petardeo"
    this.lfo = ctx.createOscillator(); this.lfo.frequency.value = 9;
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.08;
    this.lfo.connect(lfoG); lfoG.connect(this.engineGain.gain);
    for (const o of [this.osc1, this.osc2, this.osc3, this.lfo]) o.start();

    // ruido para chirrido / césped
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.noise = ctx.createBufferSource(); this.noise.buffer = buf; this.noise.loop = true;
    this.squealF = ctx.createBiquadFilter(); this.squealF.type = 'bandpass'; this.squealF.frequency.value = 1800; this.squealF.Q.value = 6;
    this.squealG = ctx.createGain(); this.squealG.gain.value = 0;
    this.grassF = ctx.createBiquadFilter(); this.grassF.type = 'lowpass'; this.grassF.frequency.value = 400;
    this.grassG = ctx.createGain(); this.grassG.gain.value = 0;
    this.noise.connect(this.squealF); this.squealF.connect(this.squealG); this.squealG.connect(this.master);
    this.noise.connect(this.grassF); this.grassF.connect(this.grassG); this.grassG.connect(this.master);
    this.noise.start();
  }

  setMuted(m) { this.muted = m; if (this.master) this.master.gain.value = m ? 0 : 0.35; }

  update(rpm, throttle, slip, speed, surface) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, f = rpm / 60;
    this.osc1.frequency.setTargetAtTime(f, t, 0.03);
    this.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
    this.osc3.frequency.setTargetAtTime(f * 2.01, t, 0.03);
    this.lfo.frequency.setTargetAtTime(6 + f * 0.05, t, 0.1);
    this.filter.frequency.setTargetAtTime(500 + f * 6 + throttle * 1800, t, 0.05);
    this.engineGain.gain.setTargetAtTime(0.16 + throttle * 0.22, t, 0.05);
    const sq = surface === 'track' ? Math.max(0, Math.min(1, (slip - 0.09) * 5)) * Math.min(1, speed / 8) : 0;
    this.squealG.gain.setTargetAtTime(sq * 0.12, t, 0.05);
    this.squealF.frequency.setTargetAtTime(1500 + speed * 25, t, 0.1);
    this.grassG.gain.setTargetAtTime(surface === 'grass' ? Math.min(1, speed / 10) * 0.25 : 0, t, 0.08);
  }

  thump(strength) {
    if (!this.ctx || strength < 0.05) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.25);
    const g = ctx.createGain(); g.gain.setValueAtTime(Math.min(0.8, strength), t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.32);
  }
}
