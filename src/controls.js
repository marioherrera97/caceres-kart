// Mandos: volante táctil, giroscopio, botones, teclado y mando de consola.
import { clamp } from './math.js';

export const IS_TOUCH = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
const $ = (id) => document.getElementById(id);
// Con el giro del móvil bloqueado la página se dibuja girada 90° (clase «rot»): convierte a coordenadas del juego
const rot = () => document.documentElement.classList.contains('rot');
const at = (e) => rot() ? { x: e.clientY, y: innerWidth - e.clientX } : { x: e.clientX, y: e.clientY };
const box = (el) => { const r = el.getBoundingClientRect(); return rot() ? { left: r.top, width: r.height, top: innerWidth - r.right, height: r.width } : r; };

export class Controls {
  constructor(cfg, actions) {
    this.cfg = cfg; this.actions = actions; this.keys = new Set(); this.steerTouch = 0; this.gas = 0; this.brk = 0; this.tilt = 0; this.tilt0 = 0; this.tiltOn = false; this.tiltSeen = false; this.btn = 0; this.padPrev = {};
    addEventListener('keydown', (e) => { if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault(); if (e.repeat) return; this.keys.add(e.code); actions.key?.(e); });
    addEventListener('keyup', (e) => this.keys.delete(e.code)); addEventListener('blur', () => this.release());
    this._wheel(); this._pedals();
    for (const [id, v] of [['bL', 1], ['bR', -1]]) { const el = $(id), on = (e) => { this.btn = v; el.classList.add('on'); e.preventDefault(); }, off = () => { if (this.btn === v) this.btn = 0; el.classList.remove('on'); }; el.addEventListener('pointerdown', on); for (const n of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(n, off); }
  }
  release() { this.keys.clear(); this.steerTouch = 0; this.gas = 0; this.brk = 0; this.btn = 0; }

  // volante: gira con el pulgar; el centro es el punto donde se apoya (o el propio volante si se toca encima)
  _wheel() {
    const z = $('steerZone'), rim = $('rim'); let id = null, x0 = 0;
    const move = (e) => { if (e.pointerId !== id) return; const X = at(e).x, R = 96 / this.cfg.sens, u = clamp((X - x0) / R, -1, 1); if (Math.abs(X - x0) > R) x0 = X - Math.sign(X - x0) * R; this.steerTouch = -Math.sign(u) * Math.pow(Math.abs(u), 1.45); };
    z.addEventListener('pointerdown', (e) => { if (id !== null) return; id = e.pointerId; z.setPointerCapture(id); const b = box(rim), c = b.left + b.width / 2, X = at(e).x; x0 = Math.abs(X - c) < 26 ? c : X; e.preventDefault(); });
    z.addEventListener('pointermove', move); const end = (e) => { if (e.pointerId === id) { id = null; this.steerTouch = 0; } }; z.addEventListener('pointerup', end); z.addEventListener('pointercancel', end);
  }
  // pedales progresivos: a fondo al pisar; bajando el dedo se suelta, y se puede pasar de uno a otro sin levantarlo
  _pedals() {
    const z = $('pedals'), P = new Map(), g = $('pGas'), b = $('pBrk');
    const upd = () => { let gas = 0, brk = 0; for (const p of P.values()) { const v = clamp(1 - Math.max(0, p.y - p.y0 - 14) / 80, 0, 1); if (p.gas) gas = Math.max(gas, v); else brk = Math.max(brk, v); } this.gas = gas; this.brk = brk; g.style.setProperty('--v', gas); b.style.setProperty('--v', brk); };
    // cada toque va al pedal que se ve debajo del dedo (o al más cercano, con un margen para el pulgar)
    const dist = (el, q) => { const r = box(el); return r.width ? Math.hypot(Math.max(r.left - q.x, 0, q.x - r.left - r.width), Math.max(r.top - q.y, 0, q.y - r.top - r.height)) : Infinity; };
    const pick = (e) => { const q = at(e), dg = dist(g, q), db = dist(b, q); return { gas: dg < db, d: Math.min(dg, db) }; };
    z.addEventListener('pointerdown', (e) => { e.preventDefault(); const h = pick(e); if (h.d > 30) return; P.set(e.pointerId, { gas: h.gas, y0: at(e).y, y: at(e).y }); try { z.setPointerCapture(e.pointerId); } catch { /* */ } upd(); e.preventDefault(); });
    z.addEventListener('pointermove', (e) => { const p = P.get(e.pointerId); if (!p) return; const s = pick(e).gas; if (s !== p.gas) { p.gas = s; p.y0 = at(e).y; } p.y = at(e).y; p.y0 = Math.min(p.y0, p.y); upd(); });
    const end = (e) => { P.delete(e.pointerId); upd(); }; z.addEventListener('pointerup', end); z.addEventListener('pointercancel', end);
  }

  // giroscopio: ángulo de giro del móvil como si fuera el volante, se incline hacia donde se incline
  async enableTilt() {
    if (this.tiltOn) return true;
    try { if (typeof DeviceOrientationEvent === 'undefined') return false; if (DeviceOrientationEvent.requestPermission && await DeviceOrientationEvent.requestPermission() !== 'granted') return false; } catch { return false; }
    addEventListener('deviceorientation', (e) => {
      if (e.beta == null || e.gamma == null) return; this.tiltSeen = true;
      const b = e.beta * Math.PI / 180, g = e.gamma * Math.PI / 180, gx = Math.cos(b) * Math.sin(g), gy = -Math.sin(b), a = rot() ? 90 : ((screen.orientation?.angle ?? window.orientation ?? 0) + 360) % 360;
      const [sx, sy] = a === 90 ? [-gy, gx] : a === 270 ? [gy, -gx] : a === 180 ? [-gx, -gy] : [gx, gy]; // «abajo» visto en la pantalla
      const t = Math.atan2(sx, Math.max(-sy, 0.35)); this.tilt += (t - this.tilt) * 0.55;
    });
    this.tiltOn = true; return true;
  }
  calibrate() { this.tilt0 = clamp(this.tilt, -0.35, 0.35); }

  read() {
    const k = (...c) => c.some((x) => this.keys.has(x)), C = this.cfg; let throttle = k('KeyW', 'ArrowUp') ? 1 : 0, brake = k('KeyS', 'ArrowDown') ? 1 : 0, steer = (k('KeyA', 'ArrowLeft') ? 1 : 0) - (k('KeyD', 'ArrowRight') ? 1 : 0), handbrake = k('Space'), steerRate = 2.7;
    for (const p of navigator.getGamepads ? navigator.getGamepads() : []) {
      if (!p) continue; const ax = p.axes[0] || 0; if (Math.abs(ax) > 0.07) { steer = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.07) / 0.93, 1.35); steerRate = 7; }
      throttle = Math.max(throttle, p.buttons[7]?.value || 0, p.buttons[0]?.pressed ? 1 : 0); brake = Math.max(brake, p.buttons[6]?.value || 0); if (p.buttons[1]?.pressed) handbrake = true;
      for (const [b, a] of [[3, 'cam'], [9, 'pause'], [2, 'reset']]) { const on = !!p.buttons[b]?.pressed; if (on && !this.padPrev[b]) this.actions[a]?.(); this.padPrev[b] = on; } break;
    }
    if (IS_TOUCH) {
      throttle = Math.max(throttle, this.gas); brake = Math.max(brake, this.brk);
      if (C.control === 'tilt' && this.tiltSeen) { const d = this.tilt - this.tilt0, u = clamp((Math.abs(d) - 0.015) / (0.62 / C.sens), 0, 1); if (u > 0) { steer = -Math.sign(d) * Math.pow(u, 1.3); steerRate = 5.5; } }
      else if (C.control === 'buttons') { if (this.btn) { steer = this.btn; steerRate = 2.6 * C.sens; } } else if (this.steerTouch) { steer = this.steerTouch; steerRate = 5; }
      if (C.autoGas && brake < 0.05) throttle = 1;
    }
    return { throttle, brake, steer, handbrake, steerRate, assist: C.assist };
  }
}
