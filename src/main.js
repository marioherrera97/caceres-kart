// Cáceres Kart — simulador del circuito real de Torreorgaz
import { Renderer, MOBILE } from './renderer.js';
import { mat4, clamp, lerp, srgb } from './math.js';
import { Track } from './track.js';
import { buildWorld, buildLine, buildWheel, makeBannerCanvas, scene as SC } from './world.js';
import { loadGLB } from './gltf.js';
import { loadCockpit } from './cockpit.js';
import { Kart, KART, MODELS, ASSIST, collideKarts } from './physics.js';
import { Driver } from './driver.js';
import { loadTerrain, heightAt, slopeAt, nearGrid, terrainInfo } from './terrain.js';
import { EngineAudio } from './audio.js';
import { Effects } from './fx.js';
import { Controls, IS_TOUCH } from './controls.js';

const $ = (id) => document.getElementById(id), qs = new URLSearchParams(location.search);
const fmt = (t) => { if (t == null || !isFinite(t)) return '–:––.–––'; const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(3).padStart(6, '0')}`; };
const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } } };

// ---------- ajustes ----------
const cfg = Object.assign({ control: 'wheel', sens: 1, assist: 1, autoGas: false, line: 'brake', ghost: true, model: 'k400', quality: MOBILE ? 'media' : 'alta', level: 1, laps: 4, vibrate: true, volume: 0.8, lefty: false, cam: 1 }, store.get('ck_cfg', {}));
if (qs.has('q')) cfg.quality = qs.get('q');
const saveCfg = () => { if (!qs.has('demo')) store.set('ck_cfg', cfg); };

const renderer = new Renderer(), audio = new EngineAudio(); audio.volume = cfg.volume;
const track = new Track(), N = track.N, L = track.length;
const state = { screen: 'load', mode: 'time', paused: false, cam: cfg.cam, time: 0, lap: 0, lapStart: null, lastLap: null, best: null, valid: true, prevS: null, cp: 0, rec: [], splits: null, ghost: null, bestSplits: null, autopilot: false, fly: null, lights: 0, race: null, sectors: [], msgUntil: 0 };
const CAMS = ['Persecución', 'Casco', 'TV', 'Dron', 'Volante'];

function showMsg(text, secs = 2, cls = '') { const m = $('msg'); m.textContent = text; m.className = cls; m.style.opacity = text ? 1 : 0; state.msgUntil = performance.now() / 1000 + secs; }

const actions = {
  cam() { state.cam = (state.cam + 1) % CAMS.length; cfg.cam = state.cam; saveCfg(); cam.yaw = null; showMsg(CAMS[state.cam], 0.9); },
  reset() { if (state.screen === 'drive') resetToTrack(); },
  pause() { if (state.screen === 'drive') setPaused(!state.paused); },
  async fs() { try { if (!document.fullscreenElement) { await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }); await screen.orientation?.lock?.('landscape').catch(() => {}); } else await document.exitFullscreen?.(); } catch { /* no permitido */ } },
  key(e) {
    if (state.fly) { if (['Escape', 'KeyV', 'Enter'].includes(e.code)) flyExit(); return; }
    if (state.screen === 'menu' && $('settings').hidden) { if (e.code === 'Enter') start('time'); if (e.code === 'KeyV') flyEnter(); return; }
    if (state.screen !== 'drive') return;
    switch (e.code) {
      case 'KeyC': actions.cam(); break; case 'KeyR': resetToTrack(); break; case 'KeyP': case 'Escape': actions.pause(); break; case 'KeyF': actions.fs(); break;
      case 'KeyG': cfg.ghost = !cfg.ghost; saveCfg(); showMsg(cfg.ghost ? 'Fantasma activado' : 'Fantasma desactivado', 1.2); break;
      case 'KeyM': audio.setMuted(!audio.muted); break; case 'KeyT': cfg.assist = (cfg.assist + 1) % 3; saveCfg(); showMsg('Ayudas: ' + ASSIST[cfg.assist].name, 1.4); break;
      case 'KeyL': cfg.line = { off: 'brake', brake: 'full', full: 'off' }[cfg.line]; saveCfg(); break;
      case 'KeyO': state.autopilot = !state.autopilot; showMsg(state.autopilot ? 'Piloto automático' : 'Control manual', 1.4); break; case 'KeyV': flyEnter(); break;
    }
  },
};
if (IS_TOUCH) { document.body.classList.add('touch'); addEventListener('contextmenu', (e) => e.preventDefault()); document.addEventListener('gesturestart', (e) => e.preventDefault()); }
const controls = new Controls(cfg, actions);

// ---------- pendientes del trazado y perfiles de velocidad ----------
let grade, bank; const profiles = {};
function prepareTrack() {
  const h = track.P.map(([x, z]) => heightAt(x, z)); grade = new Float32Array(N); bank = new Float32Array(N);
  for (let i = 0; i < N; i++) { grade[i] = (h[(i + 2) % N] - h[(i - 2 + N) % N]) / 4; const [hx, hz] = slopeAt(...track.P[i]), T = track.T[i]; bank[i] = -(hx * T[1] - hz * T[0]) * Math.sign(track.line.k[i]); }
  for (const [m, M] of Object.entries(MODELS)) profiles[m] = track.speedProfile({ ay: 11.6, grade, bank, power: M.power / KART.mass, amax: M.maxDrive / KART.mass * 0.92, vmax: M.vRef });
}

// ---------- carga ----------
let world, kart, me, fx, cockpit, kartModel, kartTex, armRig, rivalParts, wheelMesh, lineMesh, bannerTex, discMesh, quadMesh, lampMesh, trafficObjs = [], scene3 = { ground: [], asphalt: [], objects: [], foliage: [], blade: [], blend: [] };
const progress = (() => { let done = 0; const total = 13; return (p) => p.then((v) => { done++; $('bar').style.transform = `scaleX(${done / total})`; return v; }); })();
async function boot() {
  const canvas = $('gfx');
  try { renderer.init(canvas, cfg.quality); } catch (e) { console.error(e); $('err').textContent = `No se pudo iniciar el motor gráfico: ${e.message}`; return; }
  renderer.onLost = () => { $('err').textContent = 'El móvil ha liberado la memoria gráfica. Recarga la página.'; $('menu').hidden = false; };
  addEventListener('resize', layout); layout();
  const hi = cfg.quality === 'alta', T = (u, o) => progress(renderer.loadTexture(u, o)), k = hi && !MOBILE ? '2k' : '1k', S = './assets/scene/';
  try {
    const [, sky, noise, ortho, wide, sdf, foliage, asA, asN, asO, grA, grN, glb] = await Promise.all([
      progress(loadTerrain()), T(S + (hi ? 'sky_2k.webp' : 'sky_1k.webp'), { clamp: true, repeatX: true, aniso: false }), T(S + 'noise.png', { srgb: false }), T(S + 'ortho.webp', { clamp: true }), T(S + 'wide.webp', { clamp: true }), T(S + 'sdf.webp', { srgb: false, clamp: true, mipmaps: false }), T(S + 'foliage.webp', { clamp: true }),
      T(`./assets/asphalt/asphalt_albedo_${k}.webp`), T(`./assets/asphalt/asphalt_normal_${k}.webp`, { srgb: false }), T(`./assets/asphalt/asphalt_orm_${k}.webp`, { srgb: false }), T(`./assets/grass/grass_albedo_${k}.webp`), T(`./assets/grass/grass_normal_${k}.webp`, { srgb: false }),
      progress(loadGLB('./assets/kart.glb'))]);
    renderer.global = { sky, noise, ortho, wide, sdf, height: null };
    prepareTrack(); renderer.global.height = renderer.heightTexture(nearGrid(), terrainInfo.n1);
    const mats = { ground: renderer.material({ base: grA, normal: grN }), asphalt: renderer.material({ base: asA, normal: asN, orm: asO }), foliage: renderer.material({ base: foliage }), banner: renderer.material({ base: renderer.createTexture(makeBannerCanvas()) }) };
    bannerTex = mats.banner; world = buildWorld(track);
    for (const { b, pass, size, tex, ...o } of world.batches) for (const c of b.chunks(size)) scene3[pass].push({ mesh: renderer.createMesh(c.vertices, c.indices), c: c.c, r: c.r, tex: mats[tex || pass], ...o });
    for (const o of scene3.asphalt) o.tex = Object.assign([...mats.asphalt], { 0: asA });
    buildBlades(mats.ground); kartFromGLB(glb); await loadRivalMesh(S + 'rival.bin');
  } catch (e) { console.error(e); $('err').textContent = 'No se pudo cargar el juego: ' + e.message; return; }
  loadCockpit(renderer).then((c) => { cockpit = c; }).catch((e) => console.warn('Volante', e));

  kart = new Kart(track, world.walls, { model: cfg.model }); me = { k: kart, v: {}, p: {} }; fx = new Effects(renderer); scene3.fx = fx.objects;
  { const M = MODELS.k400, b = buildLine(track, track.speedProfile({ ay: 11, brake: 3.6, grade, bank, power: M.power / KART.mass, amax: 4.5, vmax: M.vRef })); /* amarillo: basta con soltar el gas */ lineMesh = renderer.createMesh(b.vertices, b.indices); }
  const quad = (hw, hl) => new Float32Array([[-hw, -hl, 0, 0], [hw, -hl, 1, 0], [hw, hl, 1, 1], [-hw, hl, 0, 1]].flatMap(([x, z, u, v]) => [x, 0, z, 0, 1, 0, u, v, 1, 1, 1])); quadMesh = renderer.createMesh(quad(0.95, 1.25), new Uint16Array([0, 1, 2, 0, 2, 3]));
  { const v = [], n = 14; v.push(0, 0, 0, 0, 0, -1, 0.5, 0.5, 1, 1, 1); for (let i = 0; i <= n; i++) { const a = i / n * 6.2832; v.push(Math.cos(a) * 0.115, Math.sin(a) * 0.115, 0, 0, 0, -1, 0.5, 0.5, 1, 1, 1); } const idx = []; for (let i = 1; i <= n; i++) idx.push(0, i, i + 1); lampMesh = renderer.createMesh(new Float32Array(v), new Uint16Array(idx)); }
  { const [a, b] = SC.road, l = Math.hypot(b[0] - a[0], b[1] - a[1]), d = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; trafficObjs = world.traffic.map((m, i) => ({ mesh: renderer.createMesh(m.vertices, m.indices), o: a, d, dir: i % 2 ? 1 : -1, s: -700 + i * 410, v: 21 + i * 1.7 })); }
  loadBest(); drawMapBase(); initUI(); state.screen = 'menu'; $('loading').hidden = true; $('menuMain').hidden = false; $('menu').classList.add('ready');
  window.sim = { kart, track, state, renderer, cam, cfg, audio, start, fx, get rivals() { return state.race?.karts; }, skip(t) { for (let q = 0; q < t; q += DT) fixedStep(); snap(); }, ready: true };
  requestAnimationFrame(loop);
  if (qs.has('shot')) document.body.classList.add('shot');
  if (qs.has('demo')) { state.autopilot = true; start(qs.get('demo') === 'race' ? 'race' : 'time'); if (qs.get('cam')) state.cam = +qs.get('cam'); }
}

function buildBlades(tex) {
  const Q = renderer.quality, S = Q.reach * 2, n = Q.tufts, per = 5, v = new Float32Array(n * per * 33), idx = new Uint32Array(n * per * 3); let o = 0, s = 12345; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let t = 0; t < n; t++) { const bx = rnd() * S, bz = rnd() * S, a = rnd(), b = rnd(), c = rnd(); for (let q = 0; q < per; q++) { const an = rnd() * 6.283, r = rnd() * 0.13, cx = Math.cos(an) * r, cz = Math.sin(an) * r, w = 0.008 + rnd() * 0.006, wa = rnd() * 6.283, wx = Math.cos(wa) * w, wz = Math.sin(wa) * w, k = o / 11; for (const [ox, oy, oz] of [[cx - wx, 0, cz - wz], [cx + wx, 0, cz + wz], [cx * 1.5, 0.75 + rnd() * 0.25, cz * 1.5]]) { v[o] = bx; v[o + 1] = oy; v[o + 2] = bz; v[o + 3] = ox; v[o + 4] = 0; v[o + 5] = oz; v[o + 8] = a; v[o + 9] = b; v[o + 10] = c; o += 11; } idx.set([k, k + 1, k + 2], (t * per + q) * 3); } }
  scene3.blade = [{ mesh: renderer.createMesh(v, idx), tex }];
}

function kartFromGLB(glb) {
  kartModel = {}; for (const [name, node] of Object.entries(glb.nodes)) { if (!node.mesh) continue; const p = node.mesh[0]; kartModel[name] = { mesh: renderer.createMesh(p.vertices, p.indices), t: node.translation }; const img = glb.textureImage(p.material); if (img && !kartTex) kartTex = renderer.material({ base: renderer.createTexture(img) }); }
  armRig = buildArmRig(glb.nodes);
}
async function loadRivalMesh(url) {
  const r = await fetch(url), buf = await r.arrayBuffer(), dv = new DataView(buf), n = dv.getUint32(0, true); let o = 4 + n * 8; rivalParts = [];
  for (let q = 0; q < n; q++) { const nv = dv.getUint32(4 + q * 8, true), ni = dv.getUint32(8 + q * 8, true), v = new Float32Array(nv * 11); for (let i = 0; i < nv; i++) { const p = o + i * 16, k = i * 11; for (let c = 0; c < 3; c++) { v[k + c] = dv.getInt16(p + c * 2, true) / 20000; v[k + 3 + c] = dv.getInt8(p + 8 + c) / 127; v[k + 8 + c] = Math.pow(dv.getUint8(p + 12 + c) / 255, 2.2); } } o += nv * 16; const idx = new Uint16Array(buf.slice(o, o + ni * 2)); o += ni * 2 + (ni % 2) * 2; rivalParts.push(renderer.createMesh(v, idx)); }
  wheelMesh = [[0.135, 0.13], [0.14, 0.205]].map(([r, w]) => { const m = buildWheel(r, w); return renderer.createMesh(m.vertices, m.indices); });
}

// ---------- carrera ----------
const DRIVERS = [['Nico', [0.55, 0.02, 0.02], [0.9, 0.75, 0.1]], ['Lucía', [0.02, 0.32, 0.10], [0.85, 0.85, 0.85]], ['Paco', [0.75, 0.30, 0.01], [0.03, 0.03, 0.04]], ['Inés', [0.42, 0.05, 0.42], [0.95, 0.5, 0.7]], ['Rubén', [0.02, 0.35, 0.50], [0.9, 0.9, 0.2]]];
const LEVELS = [{ name: 'Fácil', skill: [0.71, 0.77] }, { name: 'Media', skill: [0.78, 0.86] }, { name: 'Difícil', skill: [0.89, 0.99] }];
const slot = (i) => { const row = Math.floor(i / 3), col = i % 3; return { idx: N - Math.round(2 + row * 4 + 0.5 + (col % 2) * 1.6 + 1.15), lat: col * 2 - 2 }; };

function start(mode) {
  state.mode = mode; Object.assign(state, { screen: 'drive', paused: false, time: 0, lap: 0, lapStart: null, lastLap: null, prevS: null, cp: 0, valid: true, rec: [], splits: null, sectors: [], race: null, lights: 0 });
  kart.setModel(cfg.model); fx.clear(); loadBest(); $('results').hidden = true; $('menu').hidden = true; $('pause').hidden = true;
  if (mode === 'race') {
    const [a, b] = LEVELS[cfg.level].skill, ks = [{ name: 'Tú', me: true, k: kart, v: me.v, p: me.p, laps: 0, prev: null, best: null, t: 0, tint: null }];
    DRIVERS.forEach(([name, tint, accent], i) => { const k = new Kart(track, world.walls, { model: cfg.model }); ks.push({ name, k, v: {}, p: {}, d: new Driver(track, profiles[cfg.model], { skill: lerp(b, a, i / 4), lane: 0, seed: i + 1 }), laps: 0, prev: null, best: null, t: 0, tint, accent }); });
    ks.forEach((q, i) => { const s = slot(q.me ? 5 : i - 1); q.k.reset(s.idx, s.lat); q.start = s.idx; q.laps = -1; q.prev = q.k.proj.s; });
    state.race = { karts: ks, phase: 'lights', t: 0, order: ks, done: [] };
  } else { kart.reset(N - 38); state.race = null; showMsg('Cruza la meta para empezar a cronometrar', 2.6); }
  snap(); document.body.classList.add('running'); layout(); document.body.classList.toggle('race', mode === 'race'); if (IS_TOUCH && !qs.has('demo')) actions.fs();
  audio.start(); audio.suspend(false); applyControlUI(); cam.yaw = null; keepAwake();
  if (cfg.control === 'tilt' && IS_TOUCH) controls.enableTilt().then((ok) => { setTimeout(() => { if (!ok || !controls.tiltSeen) { document.body.dataset.control = 'wheel'; showMsg('Aquí no hay acceso al giroscopio: usa el volante', 3); } else controls.calibrate(); }, 700); });
}
// si el móvil sigue en vertical al conducir (giro bloqueado), se gira el juego en vez de pedirlo
function layout() { document.documentElement.classList.toggle('rot', IS_TOUCH && document.body.classList.contains('running') && !state.fly && innerHeight > innerWidth); renderer.resize(); }
function toMenu() { state.screen = 'menu'; state.race = null; state.paused = false; state.autopilot = false; document.body.classList.remove('running', 'race'); layout(); audio.quiet(); $('pause').hidden = true; $('results').hidden = true; $('menu').hidden = false; refreshMenu(); }
function setPaused(p) { state.paused = p; $('pause').hidden = !p; if (p) audio.quiet(); controls.release(); }
let wake = null; async function keepAwake() { try { wake = await navigator.wakeLock?.request('screen'); } catch { /* */ } }
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (state.screen === 'drive' && !state.paused && !state.race?.over) setPaused(true); audio.suspend(true); } else { audio.suspend(false); if (state.screen === 'drive') keepAwake(); } });

function resetToTrack() { const i = kart.proj.i; kart.reset(i, clamp(track.line.lat[i], -2, 2)); state.valid = false; snap(); cam.yaw = null; if (state.mode === 'time') showMsg('Vuelta anulada', 1.4, 'bad'); }

// ---------- vueltas y sectores ----------
const bestKey = () => `ck_best_v4_${cfg.model}`;
function loadBest() { const b = store.get(bestKey(), null); state.best = b?.time ?? null; state.ghost = b?.ghost ?? null; state.bestSplits = b?.splits ?? null; }
function updateLaps(now) {
  const s = kart.proj.s; if (state.prevS == null) { state.prevS = s; return; }
  let ds = s - state.prevS; if (ds > L / 2) ds -= L; if (ds < -L / 2) ds += L; if (Math.abs(ds) > 30) state.valid = false;
  if (state.prevS > L - 40 && s < 40 && ds > 0) {
    if (state.lapStart != null) {
      const t = now - state.lapStart;
      if (state.cp === 3) {
        state.lastLap = t; const isBest = state.valid && !state.apLap && (state.best == null || t < state.best);
        if (isBest) { const d = state.best == null ? null : t - state.best; state.splits[N] = t; state.best = t; state.ghost = state.rec; state.bestSplits = Array.from(state.splits, (v) => +v.toFixed(3)); store.set(bestKey(), { time: t, ghost: state.ghost, splits: state.bestSplits }); showMsg(fmt(t) + (d ? `  ${d.toFixed(3)}` : ''), 3, 'good'); }
        else showMsg(state.valid ? fmt(t) : `${fmt(t)} · anulada`, 2.4, state.valid ? '' : 'bad');
      }
      state.lap++;
    } else state.lap = 1;
    state.lapStart = now; state.rec = []; state.splits = new Float32Array(N + 1); state.cp = 0; state.valid = true; state.sectors = []; state.apLap = false;
  }
  if (state.autopilot) state.apLap = true; // las vueltas del piloto automático no cuentan como récord
  if (ds < 0 && state.prevS < 40 && s > L - 40) state.valid = false;
  if (state.cp < 3 && state.prevS < L * (state.cp + 1) / 4 && s >= L * (state.cp + 1) / 4 && ds > 0) state.cp++;
  if (state.lapStart != null) {
    const t = now - state.lapStart, i1 = Math.floor(s / L * N); for (let i = i1; i > 0 && i > i1 - 4; i--) if (!state.splits[i]) state.splits[i] = t;
    const q = Math.min(2, Math.floor(s / L * 3)); if (q > state.sectors.length && ds > 0) { const i = Math.round(N * q / 3), i0 = Math.round(N * (q - 1) / 3), b = state.bestSplits; state.sectors.push(b ? (state.splits[i] - (i0 ? state.splits[i0] : 0)) - (b[i] - (i0 ? b[i0] : 0)) : 0); }
    if (kart.offAll && Math.abs(kart.proj.lat) > kart.proj.halfW + 1.1 && state.valid) { state.valid = false; if (state.mode === 'time') showMsg('Fuera de pista: vuelta anulada', 1.8, 'bad'); }
    if (!state.rec.length || t - state.rec[state.rec.length - 1][0] >= 0.05) state.rec.push([+t.toFixed(3), +kart.x.toFixed(2), +kart.z.toFixed(2), +kart.heading.toFixed(3), +kart.steer.toFixed(2)]);
  }
  state.prevS = s;
}
function ghostPose(t) {
  const g = state.ghost; if (!g || g.length < 2 || t > g[g.length - 1][0]) return null; let lo = 0, hi = g.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g[m][0] < t) lo = m; else hi = m; }
  const a = g[lo], b = g[hi], u = clamp((t - a[0]) / Math.max(1e-3, b[0] - a[0]), 0, 1); return { x: lerp(a[1], b[1], u), z: lerp(a[2], b[2], u), heading: a[3] + angDiff(b[3], a[3]) * u, steer: lerp(a[4], b[4], u) };
}

function updateRace(dt) {
  const R = state.race; R.t += dt;
  if (R.phase === 'lights') { const n = Math.min(5, Math.floor((R.t - 0.8) / 0.75)); if (n > state.lights && n > 0) audio.tone(440, 0.22, 0.12); state.lights = Math.max(0, n); if (R.t > 0.8 + 5 * 0.75 + (R.go ??= 0.5 + Math.random() * 1.1)) { R.phase = 'run'; state.lights = 0; state.time = 0; audio.tone(880, 0.6, 0.16); showMsg('¡Vamos!', 1.1, 'good'); buzz(60); } return; }
  for (const q of R.karts) {
    const s = q.k.proj.s; let ds = s - q.prev; if (ds > L / 2) ds -= L; if (ds < -L / 2) ds += L; if (ds > 0 && q.prev > L - 40 && s < 40) { q.laps++; if (q.laps > 0) { const t = state.time - q.t; if (!q.best || t < q.best) q.best = t; } q.t = state.time; if (q.laps === cfg.laps && q.end == null) { q.end = state.time; R.done.push(q); if (q.me) finishRace(); } } else if (ds < 0 && q.prev < 40 && s > L - 40) q.laps--; q.prev = s; q.dist = q.laps * L + s;
  }
  R.order = [...R.karts].sort((a, b) => (a.end != null || b.end != null) ? (a.end ?? 1e9) - (b.end ?? 1e9) || b.dist - a.dist : b.dist - a.dist);
}
function finishRace() {
  const R = state.race; R.over = true; const p = R.done.length; showMsg(p === 1 ? '¡Victoria!' : `Has acabado ${p}.º`, 3, p === 1 ? 'good' : ''); buzz(200);
  setTimeout(() => { if (state.race !== R) return; const rows = R.order.map((q, i) => { const gap = q.end != null ? (i ? '+' + (q.end - R.order[0].end).toFixed(2) : fmt(q.end)) : q.dist > 0 ? '+' + ((R.order[0].dist - q.dist) / 15).toFixed(1) : '–'; return `<tr class="${q.me ? 'me' : ''}"><td>${i + 1}</td><td>${q.name}</td><td>${gap}</td><td>${fmt(q.best)}</td></tr>`; }).join(''); $('resBody').innerHTML = rows; $('resTitle').textContent = p === 1 ? 'Primero' : `${p}.º de ${R.karts.length}`; $('results').hidden = false; }, 2600);
}
function rivalInput(q, dt) {
  const k = q.k, R = state.race; let avoid = null, lift = false; const s = k.proj.s;
  for (const o of R.karts) { if (o === q) continue; let d = o.k.proj.s - s; if (d > L / 2) d -= L; if (d < -L / 2) d += L; const lat = o.k.proj.lat - k.proj.lat; if (d > -0.6 && d < 4 + (k.speed - o.k.speed) * 1.2 && Math.abs(lat) < 1.45) { const j = k.proj.i, room = track.W[j] / 2 - 0.8, side = o.k.proj.lat > 0 ? -1 : 1, want = clamp(o.k.proj.lat + side * 1.65, -room, room); avoid = want - track.line.lat[(j + 5) % N]; if (d < 2.3 && Math.abs(lat) < 0.8 && k.speed > o.k.speed - 0.3) lift = true; } }
  const mine = R.karts[0].dist ?? 0, gap = (q.dist ?? 0) - mine, base = q.d.skill; q.d.skill = base * (1 + clamp(-gap / 1200, -0.02, 0.02)); const u = q.d.input(k, dt, avoid); q.d.skill = base; if (lift) { u.throttle = 0; u.brake = Math.max(u.brake, 0.15); }
  if (k.speed < 1.2 && R.t > 6) { q.stuck = (q.stuck || 0) + dt; if (q.stuck > 2.5) { k.reset(k.proj.i, track.line.lat[k.proj.i]); q.stuck = 0; } } else q.stuck = 0; return u;
}

// ---------- vibración del móvil ----------
let buzzT = 0; function buzz(ms) { if (cfg.vibrate && IS_TOUCH && navigator.vibrate) try { navigator.vibrate(ms); } catch { /* */ } }
function haptics(now) { if (now < buzzT) return; const v = kart.speed; if (kart.impact > 0.25) { buzz(60 + kart.impact * 90); buzzT = now + 0.25; } else if (kart.onCurb && v > 3) { buzz(18); buzzT = now + 0.07; } else if (kart.surface === 'grass' && v > 3) { buzz(12); buzzT = now + 0.11; } else if (kart.slipR > 0.28 && v > 5) { buzz(8); buzzT = now + 0.09; } }

// ---------- sobrevuelo ----------
let flyPath = null;
function buildFlyPath() { const W = 22, out = []; let cx = 0, cz = 0, r = 0; for (let i = 0; i < N; i++) { let x = 0, z = 0; for (let k = -W; k <= W; k++) { const p = track.P[(i + k + N) % N]; x += p[0]; z += p[1]; } out.push([x / (2 * W + 1), z / (2 * W + 1)]); cx += track.P[i][0] / N; cz += track.P[i][1] / N; } for (const [x, z] of track.P) r = Math.max(r, Math.hypot(x - cx, z - cz)); flyPath = { P: out, cx, cz, r }; }
const flyAt = (s) => { const f = ((s / L * N) % N + N) % N, i = Math.floor(f), u = f - i, a = flyPath.P[i], b = flyPath.P[(i + 1) % N]; return [lerp(a[0], b[0], u), lerp(a[1], b[1], u)]; };
function flyEnter() { if (state.fly || !kart) return; if (!flyPath) buildFlyPath(); state.fly = { mode: 'route', s: (state.screen === 'drive' ? kart.proj.s : 0) - 10, a: Math.atan2(cam.pos[2] - flyPath.cz, cam.pos[0] - flyPath.cx), speed: 1 }; audio.quiet(); document.body.classList.add('flying'); $('fly').hidden = false; layout(); flyMode('route'); $('flySpeed').textContent = '1×'; }
function flyExit() { state.fly = null; cam.yaw = null; cam.up = null; document.body.classList.remove('flying'); $('fly').hidden = true; layout(); acc = 0; }
function flyMode(m) { state.fly.mode = m; $('flyRoute').classList.toggle('on', m === 'route'); $('flyOrbit').classList.toggle('on', m === 'orbit'); }
function flyUpdate(dt) {
  const F = state.fly, k = 1 - Math.exp(-dt * 2.2); let want, look;
  if (F.mode === 'route') { F.s += dt * 15 * F.speed; const h = 17 + 7 * Math.sin(F.s / L * Math.PI * 6), p = flyAt(F.s - 14), q = flyAt(F.s + 30); want = [p[0], h + heightAt(...p), p[1]]; look = [q[0], heightAt(...q), q[1]]; }
  else { F.a += dt * 0.09 * F.speed; const R = flyPath.r * 1.2; want = [flyPath.cx + Math.cos(F.a) * R, 55 + 12 * Math.sin(F.a * 0.7), flyPath.cz + Math.sin(F.a) * R]; look = [flyPath.cx, heightAt(flyPath.cx, flyPath.cz), flyPath.cz]; }
  for (let i = 0; i < 3; i++) { cam.pos[i] = lerp(cam.pos[i], want[i], k); cam.look[i] = lerp(cam.look[i], look[i], k); } cam.fov = lerp(cam.fov, 58, k); cam.up = null;
}

// ---------- minimapa ----------
let mapBase, mapTf;
function drawMapBase() {
  const c = $('map'), P = track.P; let a = 1e9, b = -1e9, d = 1e9, e = -1e9; for (const [x, z] of P) { a = Math.min(a, x); b = Math.max(b, x); d = Math.min(d, z); e = Math.max(e, z); }
  const sc = Math.min((c.width - 26) / (b - a), (c.height - 26) / (e - d)), ox = (c.width - (b - a) * sc) / 2 - a * sc, oz = (c.height - (e - d) * sc) / 2 - d * sc; mapTf = (x, z) => [x * sc + ox, z * sc + oz];
  mapBase = document.createElement('canvas'); mapBase.width = c.width; mapBase.height = c.height; const g = mapBase.getContext('2d'); g.lineJoin = 'round';
  for (const [w, col] of [[13, 'rgba(0,0,0,.45)'], [8, '#f3f1ea']]) { g.strokeStyle = col; g.lineWidth = w; g.beginPath(); P.forEach(([x, z], i) => { const [u, v] = mapTf(x, z); i ? g.lineTo(u, v) : g.moveTo(u, v); }); g.closePath(); g.stroke(); }
  const [u0, v0] = mapTf(...track.edge(0, 1, 2)), [u1, v1] = mapTf(...track.edge(0, -1, 2)); g.strokeStyle = '#d9481f'; g.lineWidth = 5; g.beginPath(); g.moveTo(u0, v0); g.lineTo(u1, v1); g.stroke();
}
function drawMap(ghost) {
  const c = $('map'), g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height); g.drawImage(mapBase, 0, 0); const dot = (x, z, col, r) => { const [u, v] = mapTf(x, z); g.fillStyle = col; g.beginPath(); g.arc(u, v, r, 0, 7); g.fill(); };
  if (ghost) dot(ghost.x, ghost.z, '#6cc3ff', 7); if (state.race) for (const q of state.race.karts) if (!q.me) dot(q.k.x, q.k.z, `rgb(${q.tint.map((v) => Math.round(Math.pow(v, 1 / 2.2) * 255)).join()})`, 7); dot(kart.x, kart.z, '#fff', 10); dot(kart.x, kart.z, '#d9481f', 7);
}

// ---------- cámara ----------
const cam = { pos: [0, 40, -90], look: [0, 0, 0], fov: 65, tvIdx: -1, yaw: null, head: 0, sway: 0, surge: 0, bob: 0, p: 0, r: 0 };
const tvSpots = [];
function tvInit() { for (let i = 0; i < N; i += 52) { const p = track.edge(i, track.K[i] > 0 ? -1 : 1, 7); if (track.minDistance(p[0], p[1]) > 3.5 && !SC.trees.some((t) => Math.hypot(t[0] - p[0], t[1] - p[1]) < t[3] + 3.5) && !SC.buildings.some((b) => b.q.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 9))) tvSpots.push([p[0], 3.4 + heightAt(p[0], p[1]), p[1]]); } }
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };
const inCockpit = () => !!cockpit && state.screen === 'drive' && (state.cam === 1 || state.cam === 4) && !state.fly && !state.race?.over;
function updateCamera(dt) {
  const v = me.v, sh = Math.sin(v.heading), ch = Math.cos(v.heading), ky = heightAt(v.x, v.z), sp = kart.speed, over = state.race?.over, mode = over ? 2 : state.cam; cam.up = null; document.body.classList.toggle('cockpit', inCockpit());
  if (mode === 0 || (mode === 1 || mode === 4) && !inCockpit()) {
    const vd = sp > 3 && kart.vx > 0 ? Math.atan2(kart.vy, kart.vx) : 0, want = v.heading + vd * 0.45; cam.yaw = cam.yaw == null ? v.heading : cam.yaw + angDiff(want, cam.yaw) * (1 - Math.exp(-dt * 6));
    const dist = 3.35 + sp * 0.035, wx = v.x - Math.sin(cam.yaw) * dist, wz = v.z - Math.cos(cam.yaw) * dist, y = Math.max(ky, heightAt(wx, wz)) + 1.42 + sp * 0.01, k = 1 - Math.exp(-dt * 9);
    cam.cy = cam.cy == null || Math.abs(cam.cy - y) > 3 ? y : lerp(cam.cy, y, k); cam.pos = [wx, cam.cy, wz]; cam.look = [v.x + sh * 2.4, ky + 0.62, v.z + ch * 2.4]; cam.fov = 58 + sp * 0.55;
  } else if (inCockpit()) {
    // cabeza del piloto: el cuello amortigua, el cuerpo se va hacia fuera y la vista busca la salida de la curva
    const q = 1 - Math.exp(-dt * 7), j = (kart.proj.i + 5 + Math.round(sp * 0.65)) % N, p = track.at(j, track.line.lat[j] * 0.6), dx = p[0] - v.x, dz = p[1] - v.z, al = sp > 1.5 ? Math.atan2(dx * ch - dz * sh, Math.max(2, dx * sh + dz * ch)) : 0;
    cam.head = lerp(cam.head, clamp(al * 0.42 + kart.steer * 0.22, -0.42, 0.42), 1 - Math.exp(-dt * 5)); cam.sway = lerp(cam.sway, clamp(-kart.ayS * 0.0022, -0.034, 0.034), q); cam.surge = lerp(cam.surge, clamp(-kart.axS * 0.0032, -0.022, 0.036), q);
    cam.p = lerp(cam.p, v.pitch, 1 - Math.exp(-dt * 16)); cam.r = lerp(cam.r, v.roll, 1 - Math.exp(-dt * 12)); cam.hy = cam.hy == null || Math.abs(cam.hy - v.y) > 0.3 ? v.y : lerp(cam.hy, v.y, 1 - Math.exp(-dt * 22));
    const M = kartMatrix({ x: v.x, z: v.z, y: cam.hy, heading: v.heading, pitch: cam.p, roll: cam.r }), t = performance.now() / 1000, vb = clamp(kart.vib * 0.35, 0, 0.007) * Math.min(1, sp / 6) + kart.impact * 0.03 + 0.00035 * clamp(kart.rpm / 6000, 0, 1), nz = (f, o) => Math.sin(t * f + o) * 0.6 + Math.sin(t * f * 1.73 + o * 2.1) * 0.4;
    const y0 = state.cam === 1 ? 0.83 : 0.79, z0 = state.cam === 1 ? -0.125 : -0.10, yaw = cam.head, dist = 6, pitch = state.cam === 1 ? -0.135 : -0.20;
    cam.pos = mat4.transformPoint(M, cam.sway + nz(61, 1) * vb * 0.5, y0 + nz(83, 0) * vb - Math.abs(cam.sway) * 0.2, z0 + cam.surge); cam.look = mat4.transformPoint(M, cam.sway + Math.sin(yaw) * dist, y0 + pitch * dist - kart.axS * 0.010, z0 + Math.cos(yaw) * dist);
    const tilt = cam.r * 0.55 + clamp(kart.ayS * 0.0024, -0.035, 0.035); cam.up = [ -ch * Math.sin(tilt), Math.cos(tilt), sh * Math.sin(tilt)];
    cam.fov = clamp(2 * Math.atan(0.85 / renderer.aspect) * 180 / Math.PI, state.cam === 1 ? 60 : 54, 84) + sp * 0.22;
  } else if (mode === 2) {
    let best = 0, bd = 1e9; tvSpots.forEach((p, i) => { const d = (p[0] - v.x) ** 2 + (p[2] - v.z) ** 2; if (d < bd) { bd = d; best = i; } }); if (cam.tvIdx < 0 || (best !== cam.tvIdx && bd < 0.8 * ((tvSpots[cam.tvIdx][0] - v.x) ** 2 + (tvSpots[cam.tvIdx][2] - v.z) ** 2))) { cam.tvIdx = best; cam.look = [v.x, ky + 0.5, v.z]; }
    cam.pos = tvSpots[cam.tvIdx].slice(); const k = 1 - Math.exp(-dt * 12); [v.x, ky + 0.45, v.z].forEach((w, i) => { cam.look[i] = lerp(cam.look[i], w, k); }); cam.fov = clamp(2 * Math.atan(3.2 / Math.max(Math.hypot(cam.pos[0] - v.x, cam.pos[2] - v.z), 1)) * 180 / Math.PI, 10, 62);
  } else { const want = [v.x - sh * 13, ky + 17, v.z - ch * 13], k = 1 - Math.exp(-dt * 3.5); for (let i = 0; i < 3; i++) cam.pos[i] = lerp(cam.pos[i], want[i], k); cam.look = [v.x + sh * 6, ky, v.z + ch * 6]; cam.fov = 55; }
}

function kartMatrix(v, out = new Float32Array(16)) { mat4.translation(v.x, v.y, v.z, out); mat4.multiply(out, mat4.rotationY(v.heading), out); mat4.multiply(out, mat4.rotationX(-v.pitch), out); mat4.multiply(out, mat4.rotationZ(v.roll), out); return out; }
function groundPose(p) { const [hx, hz] = slopeAt(p.x, p.z), s = Math.sin(p.heading), c = Math.cos(p.heading); return { ...p, y: heightAt(p.x, p.z), pitch: Math.atan(hx * s + hz * c), roll: Math.atan(hx * c - hz * s), wheelSpinF: 0, wheelSpinR: 0 }; }
const WHEELS = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
function wheelLocal(i, v) { const t = kartModel[WHEELS[i]].t; let m = mat4.translation(t[0], t[1], t[2]); if (i < 2) m = mat4.multiply(m, mat4.rotationY(v.steer)); return mat4.multiply(m, mat4.rotationX(i < 2 ? v.wheelSpinF || 0 : v.wheelSpinR || 0)); }

// kart del jugador (modelo completo) o fantasma
function kartObjects(v, list, blend, alpha = 1, tint = null) {
  const inside = v === me.v && inCockpit(), M = kartMatrix(v), push = (n, local) => { const p = kartModel[n]; if (p) list.push({ mesh: p.mesh, model: mat4.multiply(M, local), mode: 1, tex: kartTex, rough: inside ? 0.6 : 0.36, metal: 0.04, alpha, tint, shadow: false }); };
  push('kart_body', mat4.identity()); for (let i = 0; i < 4; i++) push(WHEELS[i], wheelLocal(i, v)); if (alpha === 1) contact(v, blend);
  if (alpha === 1) { for (const m of rivalParts) list.push({ mesh: m, model: M, shadowOnly: true }); for (let i = 0; i < 4; i++) list.push({ mesh: wheelMesh[i >> 1], model: mat4.multiply(M, wheelLocal(i, v)), shadowOnly: true }); }
  if (inside) { cockpit(list, M, { steer: v.steer, speed: kart.speed, rpm: kart.rpm }, state.lap || 1, state.time); return; }
  const sw = kartModel.steering_wheel, W = mat4.multiply(mat4.translation(...sw.t), mat4.axisAngle(...WHEEL_AXIS, v.steer * 2.2)); push('steering_wheel', W); push('hands', W); push('driver_head', mat4.identity());
  if (armRig) for (const s of armRig) { const w = mat4.transformPoint(W, s.W0[0] - sw.t[0], s.W0[1] - sw.t[1], s.W0[2] - sw.t[2]), { E, Ru, Rf } = solveArm(s, w); push(s.upper, rigidMatrix(Ru, s.S)); push(s.fore, rigidMatrix(Rf, E)); }
}
const contact = (v, blend) => { const g = groundPose({ x: v.x, z: v.z, heading: v.heading }); g.y += 0.02; blend.push({ mesh: quadMesh, mode: 33, model: kartMatrix(g), alpha: 0.5 }); };
function rivalObjects(q, list, blend) { const v = q.v, M = kartMatrix(v); for (const m of rivalParts) list.push({ mesh: m, model: M, mode: 0, rough: 0.35, metal: 0.05, tint: q.tint, accent: q.accent, c: [v.x, v.y + 0.5, v.z], r: 1.6 }); for (let i = 0; i < 4; i++) { list.push({ mesh: wheelMesh[i >> 1], model: mat4.multiply(M, wheelLocal(i, v)), mode: 0, rough: 0.8, c: [v.x, v.y, v.z], r: 1.6 }); } contact(v, blend); }

// ---------- brazos del piloto: IK de dos huesos ----------
const WHEEL_AXIS = [0, 0.510077, -0.860129];
const v3 = { sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len: (a) => Math.hypot(a[0], a[1], a[2]), norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; } };
const perp = (p, a) => v3.norm(v3.sub(p, v3.mul(a, v3.dot(p, a)))), frame3 = (a, p) => { const b = perp(p, a); return [a, b, v3.cross(a, b)]; };
function rotBetween(F1, F0) { const R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R[r][c] = F1[0][r] * F0[0][c] + F1[1][r] * F0[1][c] + F1[2][r] * F0[2][c]; return R; }
function rigidMatrix(R, T) { const m = mat4.identity(); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = R[r][c]; m[12] = T[0]; m[13] = T[1]; m[14] = T[2]; return m; }
function buildArmRig(nodes) {
  const out = []; for (const X of ['L', 'R']) { const up = nodes['arm_upper_' + X], fo = nodes['arm_fore_' + X], wr = nodes['wrist_' + X]; if (!up || !fo || !wr) return null; const S = up.translation, E0 = fo.translation, W0 = wr.translation, pole = perp(v3.sub(E0, S), v3.norm(v3.sub(W0, S))); out.push({ upper: 'arm_upper_' + X, fore: 'arm_fore_' + X, S, W0, l1: v3.len(v3.sub(E0, S)), l2: v3.len(v3.sub(W0, E0)), pole, F0u: frame3(v3.norm(v3.sub(E0, S)), pole), F0f: frame3(v3.norm(v3.sub(W0, E0)), pole) }); } return out;
}
function solveArm(A, W) { const sw = v3.sub(W, A.S), u = v3.norm(sw), d = Math.min(v3.len(sw), (A.l1 + A.l2) * 0.999), pp = perp(A.pole, u), a = (A.l1 * A.l1 - A.l2 * A.l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, A.l1 * A.l1 - a * a)), E = v3.add(A.S, v3.add(v3.mul(u, a), v3.mul(pp, h))), Wr = v3.add(A.S, v3.mul(u, d)); return { E, Ru: rotBetween(frame3(v3.norm(v3.sub(E, A.S)), A.pole), A.F0u), Rf: rotBetween(frame3(v3.norm(v3.sub(Wr, E)), A.pole), A.F0f) }; }

// ---------- simulación a paso fijo (240 Hz) con interpolación al dibujar ----------
const DT = 1 / 240, KEYS = ['x', 'z', 'y', 'heading', 'pitch', 'roll', 'steer', 'wheelSpinF', 'wheelSpinR']; let acc = 0, tick = 0, apDriver = null;
const grab = (q) => { for (const k of KEYS) q.p[k] = q.k[k]; q.p.y += q.k.sag; };
const mix = (q, u) => { for (const k of KEYS) q.v[k] = lerp(q.p[k], q.k[k] + (k === 'y' ? q.k.sag : 0), u); };
const all = () => state.race ? state.race.karts : [me];
function snap() { for (const q of all()) { grab(q); mix(q, 1); } }
function fixedStep() {
  const R = state.race, hold = R && R.phase === 'lights'; let u = state.autopilot || R?.over ? (apDriver ??= new Driver(track, profiles.k400, { skill: 0.95 }), apDriver.profile = profiles[cfg.model], apDriver.input(kart, DT)) : controls.read();
  if (hold) { u = { ...u, brake: 0, throttle: 0 }; kart.rpm += (1700 + (controls.read().throttle || 0) * 2600 - kart.rpm) * DT * 9; }
  state.input = u; grab(me); if (!hold) kart.step(DT, u); else { const x = kart.x, z = kart.z; kart.step(DT, u); kart.x = x; kart.z = z; kart.vx = kart.vy = 0; }
  if (R) { if (tick % 2 === 0) { for (const q of R.karts) if (!q.me) { grab(q); if (!hold) q.k.step(DT * 2, rivalInput(q, DT * 2)); } if (!hold) for (let i = 0; i < R.karts.length; i++) for (let j = i + 1; j < R.karts.length; j++) { const h = collideKarts(R.karts[i].k, R.karts[j].k); if (h > 0.6 && (i === 0)) { kart.impact = Math.max(kart.impact, Math.min(0.8, h / 7)); audio.thump(Math.min(0.7, h / 7)); } } } updateRace(DT); }
  if (kart.impact > (state.pi || 0) + 0.05) audio.thump(kart.impact); state.pi = kart.impact;
  tick++; if (!hold) { state.time += DT; updateLaps(state.time); }
}

// ---------- bucle ----------
const SUN = (() => { const e = 47.9 * Math.PI / 180, a = Math.atan2(0.55, -0.42); return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]; })();
const lightView = mat4.lookAt(SUN.map((v) => v * 300), [0, 0, 0], [0, 1, 0]); let last = performance.now() / 1000, hudT = 0;
function loop() {
  requestAnimationFrame(loop); const now = performance.now() / 1000, raw = now - last, dt = Math.min(0.1, raw); last = now;
  if (state.msgUntil && now > state.msgUntil) { $('msg').style.opacity = 0; state.msgUntil = 0; }
  const live = state.screen === 'drive' && !state.paused && !state.fly;
  if (live) {
    acc += dt; let n = 0; while (acc >= DT && n++ < 30) { fixedStep(); acc -= DT; } if (n >= 30) acc = 0; const R = state.race;
    for (const q of all()) mix(q, q.me || !R ? acc / DT : (acc + (tick % 2 ? 0 : DT)) / (2 * DT)); // los rivales van a 120 Hz
    all().forEach((q, i) => { if (q.me || !R || Math.hypot(q.k.x - kart.x, q.k.z - kart.z) < 45) fx.kart(q.k, dt, i); });
    let near = []; if (R) { const s = Math.sin(kart.heading), c = Math.cos(kart.heading); near = R.karts.filter((q) => !q.me).map((q) => { const dx = q.k.x - cam.pos[0], dz = q.k.z - cam.pos[2], d = Math.hypot(dx, dz) || 1; return { d, pan: clamp(-(dx * c - dz * s) / d, -0.8, 0.8), rpm: q.k.rpm, load: q.k.throttle, dop: 1 + clamp((kart.speed - q.k.speed) * (dx * s + dz * c) / d / 343, -0.08, 0.08) }; }).sort((a, b) => a.d - b.d).slice(0, 2); }
    audio.update(kart, near, inCockpit()); haptics(now); if (Math.hypot(kart.x, kart.z) > 172) resetToTrack(); renderer.adapt(raw);
  }
  if (state.fly) flyUpdate(dt); else if (state.screen === 'drive') { if (live || cam.yaw == null) updateCamera(dt); } else if (state.screen === 'menu') { const a = now * 0.045 + 2.2; cam.pos = [Math.cos(a) * 95 + 5, 30 + 6 * Math.sin(now * 0.07), Math.sin(a) * 85]; cam.look = [5, -2, 0]; cam.fov = 50; cam.up = null; }
  if (state.topView) { cam.pos = [3, 1400, -1.5]; cam.look = [3, 0, -1.5]; cam.fov = 8.2; cam.up = [0, 0, -1]; }
  fx.update(live ? dt : 0, cam); if (state.screen === 'drive' && now - hudT > 0.05) { hudT = now; hud(); } draw(now, dt);
}

let gpose = null;
function draw(now, dt) {
  const objs = scene3.objects.slice(), blend = [], drive = state.screen === 'drive'; gpose = null;
  if (cfg.line !== 'off' && drive && !state.race?.over) blend.push({ mesh: lineMesh, mode: 32, rough: cfg.line === 'full' ? 1 : 0 }); blend.push(...scene3.fx);
  if (drive) {
    kartObjects(me.v, objs, blend); if (state.race) for (const q of state.race.karts) if (!q.me) rivalObjects(q, objs, blend);
    if (cfg.ghost && state.mode === 'time' && state.ghost && state.lapStart != null) { gpose = ghostPose(state.time - state.lapStart); if (gpose && Math.hypot(gpose.x - kart.x, gpose.z - kart.z) > (inCockpit() ? 2.2 : 0)) kartObjects(groundPose(gpose), objs, blend, 0.42, [0.6, 0.9, 1.5]); }
  }
  for (const c of trafficObjs) { c.s += c.v * dt; if (c.s > 1100) c.s = -900; const s = c.dir > 0 ? c.s : -c.s, off = c.dir * 1.8, x = c.o[0] + c.d[0] * s + c.d[1] * off, z = c.o[1] + c.d[1] * s - c.d[0] * off, m = mat4.multiply(mat4.translation(x, heightAt(x, z) + 0.05, z), mat4.rotationY(Math.atan2(c.d[0] * c.dir, c.d[1] * c.dir))); objs.push({ mesh: c.mesh, model: m, mode: 0, rough: 0.25, metal: 0.1, c: [x, 0, z], r: 4, shadow: false }); }
  const W = world.light; for (let i = 0; i < 5; i++) { const on = i < state.lights, M = mat4.multiply(mat4.multiply(mat4.translation(W.x, W.y + 0.16, W.z), mat4.rotationY(W.rot)), mat4.translation((2 - i) * 0.31, 0, -0.09)); objs.push({ mesh: lampMesh, model: M, mode: 8, tint: on ? [4, 0.10, 0.04] : [0.05, 0.012, 0.01], shadow: false }); }
  const proj = mat4.perspectiveRevZ(cam.fov * Math.PI / 180, renderer.aspect, 0.07, 9000), view = mat4.lookAt(cam.pos, cam.look, cam.up || [0, 1, 0]), viewProj = mat4.multiply(proj, view), n = renderer.quality.shadow;
  const inPlay = drive && !state.fly, sh = Math.sin(me.v.heading || 0), ch = Math.cos(me.v.heading || 0), ext = inPlay ? (state.cam === 3 ? 34 : 24) : state.fly?.mode === 'route' ? 50 : 110, F = inPlay ? [me.v.x + sh * ext * 0.55, 0, me.v.z + ch * ext * 0.55] : state.fly?.mode === 'route' ? [cam.look[0] * 0.5 + cam.pos[0] * 0.5, 0, cam.look[2] * 0.5 + cam.pos[2] * 0.5] : [5, 0, 0]; F[1] = heightAt(F[0], F[2]);
  const f = mat4.transformPoint(lightView, ...F), tx = ext * 2 / n, x = Math.round(f[0] / tx) * tx, y = Math.round(f[1] / tx) * tx, lightVP = mat4.multiply(mat4.ortho(x - ext, x + ext, y - ext, y + ext, -f[2] - 60, -f[2] + 60), lightView);
  const Q = renderer.quality, lx = cam.look[0] - cam.pos[0], lz = cam.look[2] - cam.pos[2], ll = Math.hypot(lx, lz) || 1, bx = cam.pos[0] + lx / ll * Q.reach * 0.8, bz = cam.pos[2] + lz / ll * Q.reach * 0.8;
  renderer.render({ viewProj, lightVP, invViewProj: mat4.invert(viewProj), camPos: [...cam.pos, kart ? kart.speed : 0], sunDir: [...SUN, now % 1000], sunCol: [2.65, 2.42, 2.08, ext], skyAmb: [0.50, 0.60, 0.80, bx], groundAmb: [0.30, 0.25, 0.18, bz], fog: [0.00042, SC.near, 1 / n, 0.60], misc: [Q.reach * 2, Q.reach, F[0], F[2]] },
    { ...scene3, objects: objs, blend, blade: state.fly || !drive || state.cam === 3 ? [] : scene3.blade });
}

// ---------- marcador ----------
const set = (id, t) => { const e = $(id); if (e.textContent !== t) e.textContent = t; };
function hud() {
  const cur = state.lapStart != null ? state.time - state.lapStart : 0, R = state.race; set('tCur', fmt(cur)); set('tLast', fmt(state.lastLap)); set('tBest', fmt(state.best)); $('tCur').classList.toggle('bad', !state.valid && state.mode === 'time');
  set('spd', String(Math.round(kart.speed * 3.6))); $('rpmBar').style.transform = `scaleX(${clamp(kart.rpm / 6200, 0, 1)})`; $('rim').style.transform = `rotate(${(-(state.input?.steer || 0) * 95).toFixed(0)}deg)`;
  const d = $('delta'); if (R) { const i = R.order.findIndex((q) => q.me); set('pos', `${i + 1}`); set('posN', `/${R.karts.length}`); set('lapN', `Vuelta ${clamp((R.karts[0].laps || 0) + 1, 1, cfg.laps)}/${cfg.laps}`); const a = R.order[i - 1], b = R.order[i + 1], g = (q) => (Math.abs((q.dist || 0) - (R.karts[0].dist || 0)) / Math.max(6, kart.speed)).toFixed(1); d.className = 'gap'; d.textContent = R.phase === 'run' ? (a ? `${a.name} −${g(a)}` : b ? `${b.name} +${g(b)}` : '') : ''; }
  else { set('lapN', state.lap ? `Vuelta ${state.lap}` : 'Vuelta de salida'); const b = state.bestSplits, i = Math.floor(kart.proj.s / L * N); if (b && state.lapStart != null && i > 4 && b[i]) { const v = cur - b[i]; d.textContent = (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2); d.className = v < 0 ? 'neg' : 'plus'; } else { d.textContent = ''; d.className = ''; } }
  const S = $('sec').children; for (let i = 0; i < 3; i++) S[i].className = state.sectors[i] == null ? (i === state.sectors.length && state.lapStart != null ? 'now' : '') : state.sectors[i] <= 0 ? 'neg' : 'plus';
  const li = $('lights'); li.hidden = !(R && R.phase === 'lights'); if (!li.hidden) [...li.children].forEach((e, i) => e.classList.toggle('on', i < state.lights)); drawMap(gpose);
}

// ---------- menús ----------
function refreshMenu() { set('mBest', state.best ? `Tu mejor vuelta: ${fmt(state.best)}` : 'Aún no has marcado tiempo'); set('raceInfo', `6 karts · ${cfg.laps} vueltas · ${LEVELS[cfg.level].name.toLowerCase()}`); for (const b of document.querySelectorAll('[data-model]')) b.classList.toggle('on', b.dataset.model === cfg.model); }
function applyControlUI() { document.body.dataset.control = cfg.control; document.body.classList.toggle('lefty', cfg.lefty); document.body.classList.toggle('autogas', cfg.autoGas); }
const OPTIONS = [
  ['control', 'Dirección', [['wheel', 'Volante'], ['tilt', 'Inclinar'], ['buttons', 'Botones']], true], ['sens', 'Sensibilidad', [[0.75, 'Suave'], [1, 'Normal'], [1.35, 'Rápida'], [1.7, 'Muy rápida']], true], ['assist', 'Ayudas', ASSIST.map((a, i) => [i, a.name])],
  ['autoGas', 'Gas automático', [[false, 'No'], [true, 'Sí']], true], ['line', 'Trazada', [['off', 'No'], ['brake', 'Al frenar'], ['full', 'Completa']]], ['ghost', 'Fantasma', [[false, 'No'], [true, 'Sí']]], ['level', 'Rivales', LEVELS.map((l, i) => [i, l.name])], ['laps', 'Vueltas de carrera', [[2, '2'], [4, '4'], [8, '8'], [12, '12']]],
  ['quality', 'Gráficos', [['baja', 'Ligeros'], ['media', 'Medios'], ['alta', 'Altos']]], ['volume', 'Sonido', [[0, 'No'], [0.45, 'Bajo'], [0.8, 'Normal'], [1.1, 'Alto']]], ['vibrate', 'Vibración', [[false, 'No'], [true, 'Sí']], true], ['lefty', 'Pedales a la izquierda', [[false, 'No'], [true, 'Sí']], true]];
function initUI() {
  const box = $('opts'); box.innerHTML = OPTIONS.filter((o) => !o[3] || IS_TOUCH).map(([k, label, vals]) => `<div class="opt" role="group" aria-label="${label}"><span>${label}</span><div>${vals.map(([v, t]) => `<button data-k="${k}" data-v='${JSON.stringify(v)}'>${t}</button>`).join('')}</div></div>`).join('');
  const paint = () => { for (const b of box.querySelectorAll('button')) b.classList.toggle('on', JSON.parse(b.dataset.v) === cfg[b.dataset.k]); refreshMenu(); applyControlUI(); };
  box.addEventListener('click', async (e) => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.k; cfg[k] = JSON.parse(b.dataset.v); saveCfg(); if (k === 'quality') { renderer.setQuality(cfg.quality); buildBlades(scene3.blade[0].tex); } if (k === 'volume') audio.setVolume(cfg.volume); if (k === 'vibrate') buzz(40); if (k === 'control' && cfg.control === 'tilt') { const ok = await controls.enableTilt(); set('optNote', ok ? 'Sujeta el móvil como un volante. El centro se ajusta solo al salir y al pulsar «Continuar».' : 'Este navegador no deja leer el giroscopio aquí.'); } paint(); });
  for (const b of document.querySelectorAll('[data-model]')) b.onclick = () => { cfg.model = b.dataset.model; saveCfg(); kart.setModel(cfg.model); loadBest(); paint(); };
  const on = (id, f) => { $(id).addEventListener('click', f); }; on('goTime', () => start('time')); on('goRace', () => start('race')); on('goFly', flyEnter); const setOpen = (v) => { $('settings').hidden = !v; }; on('goSet', () => setOpen(true)); on('pSet', () => setOpen(true)); on('setX', () => setOpen(false));
  on('pGo', () => { setPaused(false); controls.calibrate(); }); on('pRe', () => { setPaused(false); start(state.mode); }); on('pFly', () => { setPaused(false); flyEnter(); }); on('pMenu', toMenu); on('rRe', () => start('race')); on('rMenu', toMenu);
  on('tCam', actions.cam); on('tRes', actions.reset); on('tPau', actions.pause); on('flyExit', flyExit); on('flyRoute', () => flyMode('route')); on('flyOrbit', () => flyMode('orbit')); on('flySpeed', () => { const sp = [1, 2, 4], n = sp[(sp.indexOf(state.fly.speed) + 1) % 3]; state.fly.speed = n; set('flySpeed', n + '×'); }); $('mapBox').addEventListener('click', flyEnter);
  tvInit(); paint();
}
boot();
