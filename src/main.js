import { loadCockpit } from './cockpit.js';
// Cáceres Kart — simulador WebGPU
import { Renderer, MOBILE, SHADOW_SIZE } from './renderer.js';
import { mat4, clamp, lerp } from './math.js';
import { Track } from './track.js';
import { buildWorld, makeBannerCanvas } from './world.js';
import { loadGLB } from './gltf.js';
import { Kart, KART } from './physics.js';
import { heightAt, slopeAt } from './terrain.js';
import { EngineAudio } from './audio.js';

const $ = (id) => document.getElementById(id);
const fmt = (t) => {
  if (t == null || !isFinite(t)) return '–';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
};

let canvas = $('gfx');
let renderer = new Renderer();
const track = new Track();
const audio = new EngineAudio();

const state = {
  running: false, paused: false, cam: 0, ghostOn: true,
  lap: 0, lapStart: null, lastLap: null, best: null, lapValid: true, prevS: null,
  checkpoints: 0, rec: [], ghost: null, ghostBestTime: null,
  time: 0, msgUntil: 0,
};
const CAMS = ['Persecución', 'Casco', 'TV', 'Dron', 'Volante'];

function showMsg(text, secs = 2.2, color = '#fff') {
  const m = $('msg'); m.textContent = text; m.style.color = color; m.style.opacity = 1;
  state.msgUntil = performance.now() / 1000 + secs;
}

// ---------- entrada ----------
const keys = new Set();
addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  if (state.fly) { if (['Escape', 'KeyV', 'Enter'].includes(e.code)) flyExit(); return; }
  if (!state.running) {
    if (e.code === 'Enter' && !$('go').disabled) start();
    if (e.code === 'KeyV' && !$('go').disabled) flyEnter();
    return;
  }
  switch (e.code) {
    case 'KeyC': actions.cam(); break;
    case 'KeyR': actions.reset(); break;
    case 'KeyG': state.ghostOn = !state.ghostOn; showMsg(state.ghostOn ? 'Fantasma activado' : 'Fantasma desactivado', 1.2); break;
    case 'KeyM': audio.setMuted(!audio.muted); showMsg(audio.muted ? 'Sonido apagado' : 'Sonido encendido', 1.2); break;
    case 'KeyP': case 'Escape': actions.pause(); break;
    case 'KeyT': state.assistOff = !state.assistOff; showMsg(state.assistOff ? 'Ayudas desactivadas' : 'Ayudas activadas (teclado)', 1.4); break;
    case 'KeyO': state.autopilot = !state.autopilot; showMsg(state.autopilot ? 'Piloto automático' : 'Control manual', 1.4); break;
    case 'KeyF': actions.fs(); break;
    case 'KeyV': actions.fly(); break;
  }
});
const actions = {
  cam() { state.cam = (state.cam + 1) % CAMS.length; $('camName').textContent = CAMS[state.cam]; showMsg('Cámara: ' + CAMS[state.cam], 1); },
  reset() { resetToTrack(); },
  fly() { flyEnter(); },
  pause() { state.paused = !state.paused; showMsg(state.paused ? 'PAUSA' : '', state.paused ? 1e9 : 0.01); },
  async fs() {
    try {
      if (!document.fullscreenElement) { await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }); await screen.orientation?.lock?.('landscape').catch(() => {}); }
      else await document.exitFullscreen?.();
    } catch { /* no permitido */ }
  },
};

// ---------- táctil: mitad izquierda = volante (arrastre horizontal), botones de gas y freno ----------
const IS_TOUCH = MOBILE || 'ontouchstart' in window;
const touch = { active: false, steer: 0, steering: false, gas: false, brake: false };
if (IS_TOUCH) {
  document.body.classList.add('touch');
  const zone = $('steerZone'), base = $('steerBase'), knob = $('steerKnob');
  const R = 70; // px de arrastre para giro completo
  let sid = null, x0 = 0;
  zone.addEventListener('pointerdown', (e) => {
    if (sid !== null) return;
    sid = e.pointerId; x0 = e.clientX; zone.setPointerCapture(e.pointerId); touch.steering = true;
    const b = base.getBoundingClientRect(); x0 = b.left + b.width / 2; // el volante está fijo: el giro se mide desde su centro
    move(e); e.preventDefault();
  });
  const move = (e) => {
    if (e.pointerId !== sid) return;
    const dx = clamp(e.clientX - x0, -R, R);
    knob.style.transform = `translateX(${dx}px)`;
    const u = dx / R;
    touch.steer = -Math.sign(u) * Math.pow(Math.abs(u), 1.25);
  };
  const end = (e) => { if (e.pointerId !== sid) return; sid = null; touch.steer = 0; touch.steering = false; knob.style.transform = ''; };
  zone.addEventListener('pointermove', move);
  zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);
  const hold = (id, key) => {
    const el = $(id);
    const on = (e) => { touch[key] = true; el.classList.add('on'); el.setPointerCapture?.(e.pointerId); e.preventDefault(); };
    const off = () => { touch[key] = false; el.classList.remove('on'); };
    el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off); el.addEventListener('pointercancel', off);
    el.addEventListener('lostpointercapture', off); el.addEventListener('contextmenu', (e) => e.preventDefault());
  };
  hold('tGas', 'gas'); hold('tBrake', 'brake');
  for (const b of document.querySelectorAll('#tTools button')) b.addEventListener('click', (e) => { e.preventDefault(); actions[b.dataset.a](); });
  addEventListener('contextmenu', (e) => e.preventDefault());
}

addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

let padCamPrev = false;
let gradeCache = null, camberCache = null; // pendiente longitudinal y lateral del trazado (1 muestra por metro)
function trackGrade() {
  if (gradeCache) return gradeCache;
  const N = track.N, h = track.P.map(([x, z]) => heightAt(x, z));
  gradeCache = new Float32Array(N); camberCache = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    gradeCache[i] = (h[(i + 2) % N] - h[(i - 2 + N) % N]) / 4;
    // subida hacia la izquierda (eje del kart): >0 si la izquierda está más alta
    const [hx, hz] = slopeAt(...track.P[i]), T = track.T[i];
    camberCache[i] = hx * T[1] - hz * T[0];
  }
  return gradeCache;
}
const AP_MARGIN = 0.72;
// piloto automático (persecución pura + perfil de velocidad por curvatura)
function autopilot() {
  const v = kart.speed, i0 = kart.proj.i, N = track.N;
  const Ld = 3.5 + v * 0.42;
  const tp = track.P[(i0 + Math.round(Ld)) % N];
  const sh = Math.sin(kart.heading), ch = Math.cos(kart.heading);
  const dx = tp[0] - kart.x, dz = tp[1] - kart.z;
  const fwd = dx * sh + dz * ch, left = dx * ch - dz * sh;
  const alpha = Math.atan2(left, Math.max(fwd, 0.1));
  const delta = Math.atan(2 * (KART.a + KART.b) * Math.sin(alpha) / Ld);
  let vt = 40;
  for (let k = 2; k < 40; k++) {
    const j = (i0 + k) % N, kk = Math.abs(track.K[j]) + 1e-4;
    // peralte: si el lado de dentro de la curva está más alto (contraperalte) hay menos agarre útil
    trackGrade();
    const bank = -camberCache[j] * Math.sign(track.K[j]);
    const vmax = Math.sqrt(Math.max(1, 9.81 * (KART.track.mu * KART.frontGrip * AP_MARGIN + bank)) / kk);
    const dist = Math.max(0, k - 2);
    // cuesta abajo frena peor (y cuesta arriba mejor): deceleración ± g·pendiente media del tramo
    const dec = Math.max(3, 7.5 + 9.81 * trackGrade()[(i0 + (k >> 1)) % N]);
    vt = Math.min(vt, Math.sqrt(vmax * vmax + 2 * dec * dist));
  }
  return { throttle: v < vt ? 1 : 0, brake: v > vt + 1.2 ? 1 : 0, steer: clamp(delta / kart.steeringLimit, -1, 1), handbrake: false, analog: true };
}
function readInput() {
  if (state.autopilot) return autopilot();
  const k = (...c) => c.some((x) => keys.has(x));
  let throttle = k('KeyW', 'ArrowUp') ? 1 : 0;
  let brake = k('KeyS', 'ArrowDown') ? 1 : 0;
  let steer = (k('KeyA', 'ArrowLeft') ? 1 : 0) - (k('KeyD', 'ArrowRight') ? 1 : 0);
  let handbrake = k('Space');
  let analog = false;
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) {
    if (!p) continue;
    const ax = p.axes[0] || 0;
    if (Math.abs(ax) > 0.08) { steer = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.08) / 0.92, 1.4); analog = true; }
    const rt = p.buttons[7]?.value || 0, lt = p.buttons[6]?.value || 0;
    if (rt > 0.02) throttle = Math.max(throttle, rt);
    if (p.buttons[0]?.pressed) throttle = 1;
    if (lt > 0.02) brake = Math.max(brake, lt);
    if (p.buttons[1]?.pressed) handbrake = true;
    const camBtn = !!p.buttons[3]?.pressed;
    if (camBtn && !padCamPrev) { state.cam = (state.cam + 1) % CAMS.length; $('camName').textContent = CAMS[state.cam]; }
    padCamPrev = camBtn;
    break;
  }
  if (touch.active) {
    if (touch.gas) throttle = 1;
    if (touch.brake) brake = 1;
    if (touch.steering) steer = touch.steer;
    // el volante táctil es analógico pero impreciso: dejamos las ayudas activas
    return { throttle, brake, steer, handbrake, analog: true, assist: !state.assistOff };
  }
  return { throttle, brake, steer, handbrake, analog, assist: state.assistOff ? false : undefined };
}

// ---------- sobrevuelo del circuito ----------
// cámara de dron que recorre el trazado (o lo rodea en panorámica) por encima del propio juego
let flyPath = null;
function buildFlyPath() {
  const N = track.N, W = 22, out = [];
  for (let i = 0; i < N; i++) { // media móvil del eje: curvas suaves para la cámara
    let x = 0, z = 0;
    for (let k = -W; k <= W; k++) { const p = track.P[(i + k + N) % N]; x += p[0]; z += p[1]; }
    out.push([x / (2 * W + 1), z / (2 * W + 1)]);
  }
  let cx = 0, cz = 0, r = 0;
  for (const [x, z] of track.P) { cx += x / N; cz += z / N; }
  for (const [x, z] of track.P) r = Math.max(r, Math.hypot(x - cx, z - cz));
  flyPath = { P: out, cx, cz, r };
}
function flyAt(s) { // punto suavizado a distancia s (m) a lo largo de la pista
  const N = track.N, f = ((s / track.length) * N % N + N) % N, i = Math.floor(f), u = f - i;
  const a = flyPath.P[i], b = flyPath.P[(i + 1) % N];
  return [lerp(a[0], b[0], u), lerp(a[1], b[1], u)];
}
function flyEnter() {
  if (state.fly || !kart) return;
  if (!flyPath) buildFlyPath();
  const s0 = state.running ? kart.proj.s : 0;
  state.fly = { mode: 'route', s: s0 - 10, a: Math.atan2(cam.pos[2] - flyPath.cz, cam.pos[0] - flyPath.cx), speed: 1, t: 0, wasMuted: audio.muted };
  if (audio.ctx) audio.setMuted(true);
  document.body.classList.add('flying');
  $('fly').classList.remove('hidden');
  flySetMode('route'); $('flySpeed').textContent = '1×';
}
function flyExit() {
  if (!state.fly) return;
  if (audio.ctx) audio.setMuted(state.fly.wasMuted);
  state.fly = null; cam.yaw = null;
  document.body.classList.remove('flying');
  $('fly').classList.add('hidden');
  last = performance.now() / 1000; acc = 0;
}
function flySetMode(m) {
  if (!state.fly) return;
  state.fly.mode = m;
  $('flyRoute').classList.toggle('on', m === 'route'); $('flyOrbit').classList.toggle('on', m === 'orbit');
}
function flyUpdate(dt) {
  const F = state.fly; F.t += dt;
  const k = 1 - Math.exp(-dt * 2.2);
  let want, look;
  if (F.mode === 'route') {
    F.s += dt * 15 * F.speed;
    const h = 24 + 9 * Math.sin(F.s / track.length * Math.PI * 6); // sube y baja a lo largo de la vuelta
    const p = flyAt(F.s - 16), q = flyAt(F.s + 34);
    want = [p[0], h + heightAt(p[0], p[1]), p[1]]; look = [q[0], heightAt(q[0], q[1]), q[1]];
  } else {
    F.a += dt * 0.09 * F.speed;
    const R = flyPath.r * 1.25;
    want = [flyPath.cx + Math.cos(F.a) * R, 62 + 12 * Math.sin(F.a * 0.7), flyPath.cz + Math.sin(F.a) * R];
    look = [flyPath.cx, heightAt(flyPath.cx, flyPath.cz), flyPath.cz];
  }
  for (let i = 0; i < 3; i++) { cam.pos[i] = lerp(cam.pos[i], want[i], k); cam.look[i] = lerp(cam.look[i], look[i], k); }
  cam.fov = lerp(cam.fov, F.mode === 'route' ? 62 : 55, k); cam.up = null;
}
$('mapwrap')?.addEventListener('click', () => flyEnter());
$('flyGo')?.addEventListener('click', () => flyEnter());
$('flyExit')?.addEventListener('click', () => flyExit());
$('flyRoute')?.addEventListener('click', () => flySetMode('route'));
$('flyOrbit')?.addEventListener('click', () => flySetMode('orbit'));
$('flySpeed')?.addEventListener('click', () => {
  if (!state.fly) return;
  const sp = [1, 2, 4], n = sp[(sp.indexOf(state.fly.speed) + 1) % sp.length];
  state.fly.speed = n; $('flySpeed').textContent = n + '×';
});

// ---------- carga ----------
let cockpit;
let kart, world, kartModel, staticObjs = [], kartTex, glbNodes = {}, armRig = null;
async function boot() {
  // WebGPU si existe; si no (iPhone con iOS < 26, navegadores antiguos), WebGL2. ?gl fuerza WebGL2.
  try {
    if (new URLSearchParams(location.search).has('gl')) throw new Error('WebGL2 forzado (?gl)');
    await renderer.init(canvas);
  } catch (e) {
    console.warn('WebGPU no disponible, usando WebGL2:', e.message);
    try {
      const fresh = canvas.cloneNode(false); canvas.replaceWith(fresh); canvas = fresh; // un canvas solo admite un tipo de contexto
      const { RendererGL } = await import('./renderer_gl.js');
      renderer = new RendererGL();
      await renderer.init(canvas);
    } catch (e2) {
      console.error(e2);
      $('err').textContent = `Este navegador no soporta WebGPU ni WebGL2 (${e2.message}).\nUsa Chrome, Edge, Firefox o Safari actualizados.`;
      $('go').textContent = 'Navegador no compatible';
      return;
    }
  }
  $('backend').textContent = renderer.backend === 'WebGL2' ? 'WebGL2 (modo compatible)' : 'WebGPU';
  addEventListener('resize', () => renderer.resize());

  // texturas PBR horneadas en Blender (si existen); si no, el shader usa la versión procedural
  const loadSet = async (dir, files) => {
    const out = {};
    await Promise.all(Object.entries(files).map(async ([slot, f]) => {
      try { out[slot] = await renderer.loadTexture(`./assets/${dir}/${f.replace('.png', MOBILE ? '_1k.webp' : '_2k.webp')}`, { srgb: slot === 'base' || slot === 'base2' }); } catch { out[slot] = null; }
    }));
    return out.base ? { bg: renderer.material(out), pbr: true } : { bg: null, pbr: false };
  };
  $('go').textContent = 'Cargando texturas…';
  const [mAsphalt, mGrass, mCurb] = await Promise.all([
    loadSet('asphalt', { base: 'asphalt_albedo.png', normal: 'asphalt_normal.png', orm: 'asphalt_orm.png', base2: 'asphalt_rubber_albedo.png', orm2: 'asphalt_rubber_orm.png' }),
    loadSet('grass', { base: 'grass_albedo.png', normal: 'grass_normal.png', orm: 'grass_orm.png' }),
    loadSet('curb', { base: 'curb_albedo.png', normal: 'curb_normal.png', orm: 'curb_orm.png' }),
  ]);
  world = buildWorld(track, makeBannerCanvas);
  for (const bt of world.batches) {
    if (!bt.b.count) continue;
    const { vertices, indices } = bt.b.build();
    const mesh = renderer.createMesh(vertices, indices);
    let tex = bt.texCanvas ? renderer.material({ base: renderer.createTexture(bt.texCanvas) }) : null, pbr = false;
    const m = bt.mode === 2 ? mAsphalt : bt.mode === 3 ? mGrass : bt.mode === 7 ? mCurb : null;
    if (m && m.pbr) { tex = m.bg; pbr = true; }
    staticObjs.push({ mesh, model: mat4.identity(), mode: bt.mode, rough: bt.rough, metal: bt.metal || 0, shadow: bt.shadow !== false, tex, pbr });
  }

  const qs = new URLSearchParams(location.search);
  try {
    const glb = await loadGLB('./assets/kart.glb');
    // Keep the original camera available while the close-up asset streams.
    const ready = loadCockpit(renderer).then(model => { cockpit = model; })
      .catch(e => console.warn('Cockpit', e));
    if (['1', '4'].includes(qs.get('cam'))) await ready;
    glbNodes = glb.nodes;
    kartModel = {};
    for (const [name, node] of Object.entries(glb.nodes)) {
      if (!node.mesh) continue;
      const prim = node.mesh[0];
      kartModel[name] = { mesh: renderer.createMesh(prim.vertices, prim.indices), t: node.translation };
      const img = glb.textureImage(prim.material);
      if (img && !kartTex) kartTex = renderer.material({ base: renderer.createTexture(img) });
    }
  } catch (e) {
    console.error(e);
    $('err').textContent = 'No se pudo cargar assets/kart.glb: ' + e.message;
  }

  armRig = buildArmRig(glbNodes);
  kart = new Kart(track, world.colliders, world.boxes);
  try {
    // v2: la meta se movió a la recta del camino de Medellín; los tiempos y fantasmas anteriores no valen
    const saved = JSON.parse(localStorage.getItem('ck_best_v2') || 'null');
    if (saved && saved.time && saved.ghost) { state.best = saved.time; state.ghost = saved.ghost; state.ghostBestTime = saved.time; }
  } catch { /* sin almacenamiento */ }
  drawMapBase();
  $('go').disabled = false; $('go').textContent = IS_TOUCH ? 'Toca para correr' : 'Pulsa para correr (Enter)';
  $('go').onclick = start;
  if ($('flyGo')) $('flyGo').disabled = false;
  requestAnimationFrame(loop);
  window.sim = { kart, track, state, renderer, cam };
  if (qs.has('top')) state.topView = true;
  if (qs.get('ortho')) state.ortho = qs.get('ortho').split(',').map(Number); // x0,x1,z0,z1 (m)
  if (qs.has('shot')) { const st = document.createElement('style'); st.textContent = '.panel,#msg{display:none!important}'; document.head.appendChild(st); }
  if (qs.has('demo')) { state.autopilot = true; start(); if (qs.get('cam')) { state.cam = +qs.get('cam'); $('camName').textContent = CAMS[state.cam] || ''; } }
}

function start() {
  state.running = true;
  $('overlay').classList.add('hidden');
  for (const id of ['laps', 'speed', 'mapwrap', 'cam']) $(id).classList.remove('hidden');
  document.body.classList.add('running');
  if (IS_TOUCH && !state.autopilot) { touch.active = true; $('touch').classList.remove('hidden'); actions.fs(); }
  audio.start();
  showMsg('Cruza la meta para iniciar el cronómetro', 3);
}

function resetToTrack() {
  const pr = track.project(kart.x, kart.z, kart.hint);
  kart.reset(pr.i);
  state.lapValid = false; state.prevS = null;
  showMsg('Vuelta anulada', 1.4, '#ff8a80');
}

// ---------- vueltas ----------
function updateLaps(now) {
  const s = kart.proj.s, L = track.length;
  if (state.prevS != null) {
    let ds = s - state.prevS;
    if (ds > L / 2) ds -= L; if (ds < -L / 2) ds += L;
    if (Math.abs(ds) > 30) { state.lapValid = false; } // atajo entre tramos
    // paso por meta hacia delante
    if (state.prevS > L - 40 && s < 40 && ds > 0) {
      if (state.lapStart != null) {
        const t = now - state.lapStart;
        const complete = state.checkpoints === 3;
        if (complete && state.lapValid) {
          state.lastLap = t;
          if (state.best == null || t < state.best) {
            const first = state.best == null;
            state.best = t; state.ghost = state.rec.slice(); state.ghostBestTime = t;
            try { localStorage.setItem('ck_best_v2', JSON.stringify({ time: t, ghost: state.ghost })); } catch { /* */ }
            showMsg((first ? 'Vuelta ' : '¡Vuelta rápida! ') + fmt(t), 3, '#4ee08a');
          } else showMsg(fmt(t), 2.2);
        } else if (state.lapStart != null) showMsg('Vuelta inválida', 2, '#ff8a80');
        state.lap++;
      } else state.lap = 1;
      state.lapStart = now; state.rec = []; state.checkpoints = 0; state.lapValid = true;
    }
    if (ds < 0 && state.prevS < 40 && s > L - 40) state.lapValid = false;
    const cps = [L * 0.25, L * 0.5, L * 0.75];
    if (state.checkpoints < 3 && state.prevS < cps[state.checkpoints] && s >= cps[state.checkpoints] && ds > 0) state.checkpoints++;
  }
  state.prevS = s;
  // salirse mucho de pista anula
  if (Math.abs(kart.proj.lat) > kart.proj.halfW + 3.5) state.lapValid = false;
  // grabación para el fantasma (20 Hz)
  if (state.lapStart != null) {
    const t = now - state.lapStart;
    if (!state.rec.length || t - state.rec[state.rec.length - 1][0] >= 0.05)
      state.rec.push([+t.toFixed(3), +kart.x.toFixed(2), +kart.z.toFixed(2), +kart.heading.toFixed(3), +kart.steer.toFixed(3)]);
  }
}

function ghostPose(t) {
  const g = state.ghost; if (!g || g.length < 2) return null;
  if (t > g[g.length - 1][0]) return null;
  let lo = 0, hi = g.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g[m][0] < t) lo = m; else hi = m; }
  const a = g[lo], b = g[hi], u = clamp((t - a[0]) / Math.max(1e-3, b[0] - a[0]), 0, 1);
  let dh = b[3] - a[3]; if (dh > Math.PI) dh -= 2 * Math.PI; if (dh < -Math.PI) dh += 2 * Math.PI;
  return { x: lerp(a[1], b[1], u), z: lerp(a[2], b[2], u), heading: a[3] + dh * u, steer: lerp(a[4], b[4], u) };
}

// ---------- minimapa ----------
let mapBase, mapTf;
function drawMapBase() {
  const c = $('map'), g = c.getContext('2d');
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of track.P) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const sc = Math.min((c.width - 30) / (maxX - minX), (c.height - 30) / (maxZ - minZ));
  const ox = (c.width - (maxX - minX) * sc) / 2 - minX * sc, oz = (c.height - (maxZ - minZ) * sc) / 2 - minZ * sc;
  mapTf = (x, z) => [x * sc + ox, z * sc + oz];
  mapBase = document.createElement('canvas'); mapBase.width = c.width; mapBase.height = c.height;
  const b = mapBase.getContext('2d');
  b.lineJoin = 'round'; b.lineCap = 'round';
  for (const [w, col] of [[track.W[0] * sc + 4, 'rgba(0,0,0,.5)'], [track.W[0] * sc, '#d9dce3']]) {
    b.strokeStyle = col; b.lineWidth = w; b.beginPath();
    track.P.forEach(([x, z], i) => { const [u, v] = mapTf(x, z); i ? b.lineTo(u, v) : b.moveTo(u, v); });
    b.closePath(); b.stroke();
  }
  // meta
  const [u0, v0] = mapTf(...track.edge(0, 1, 1)), [u1, v1] = mapTf(...track.edge(0, -1, 1));
  b.strokeStyle = '#ffcf2e'; b.lineWidth = 4; b.beginPath(); b.moveTo(u0, v0); b.lineTo(u1, v1); b.stroke();
}
function drawMap(ghost) {
  const c = $('map'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height); g.drawImage(mapBase, 0, 0);
  const dot = (x, z, col, r) => { const [u, v] = mapTf(x, z); g.fillStyle = col; g.beginPath(); g.arc(u, v, r, 0, 7); g.fill(); };
  if (ghost) dot(ghost.x, ghost.z, 'rgba(120,200,255,.85)', 6);
  dot(kart.x, kart.z, '#ff3b30', 8);
  g.strokeStyle = '#fff'; g.lineWidth = 2; g.beginPath(); const [u, v] = mapTf(kart.x, kart.z); g.arc(u, v, 8, 0, 7); g.stroke();
}

// ---------- cámara ----------
const cam = { pos: [0, 5, -10], look: [0, 0, 0], fov: 65, tvIdx: -1 };
const tvSpots = [];
for (let i = 0; i < track.N; i += 60) {
  const side = track.K[i] > 0 ? -1 : 1;
  const p = track.edge(i, side, 14);
  if (track.minDistance(p[0], p[1]) > 6) tvSpots.push([p[0], 7 + heightAt(p[0], p[1]), p[1]]);
}
function inCockpit() {
  return !!cockpit && state.running && (state.cam === 1 || state.cam === 4) &&
    !state.fly && !state.topView && !state.ortho;
}
function updateCamera(dt) {
  document.body.classList.toggle('cockpit', inCockpit());
  const sh = Math.sin(kart.heading), ch = Math.cos(kart.heading);
  const ky = heightAt(kart.x, kart.z);
  const kp = [kart.x, ky, kart.z];
  const k = 1 - Math.exp(-dt * 6);
  if (state.cam === 0) {
    // persecución: sigue la dirección de la velocidad suavizada
    // rumbo de la velocidad (en derrapes la cámara mira hacia donde va el kart)
    const vdir = kart.speed > 3 && kart.vx > 0 ? kart.heading + Math.atan2(kart.vy, kart.vx) : kart.heading;
    const wantYaw = kart.heading + angDiff(vdir, kart.heading) * 0.4;
    cam.yaw = cam.yaw == null ? kart.heading : cam.yaw + angDiff(wantYaw, cam.yaw) * (1 - Math.exp(-dt * 5));
    const dist = 3.9 + kart.speed * 0.03;
    const wx = kp[0] - Math.sin(cam.yaw) * dist, wz = kp[2] - Math.cos(cam.yaw) * dist;
    const want = [wx, Math.max(ky, heightAt(wx, wz)) + 1.55 + kart.speed * 0.012, wz];
    for (let i = 0; i < 3; i++) cam.pos[i] = lerp(cam.pos[i], want[i], 1 - Math.exp(-dt * 14));
    cam.look = [kp[0] + sh * 2.0, heightAt(kp[0] + sh * 2.0, kp[2] + ch * 2.0) + 0.6, kp[2] + ch * 2.0];
    cam.fov = 64 + kart.speed * 0.25;
  } else if (inCockpit()) {
    const M = kartMatrix(kart, 0);
    // Small, damped head displacement from braking and lateral load.
    const damping = 1 - Math.exp(-dt * 7);
    cam.sway = lerp(cam.sway || 0, clamp(-kart.ay * .001, -.017, .017), damping);
    cam.surge = lerp(cam.surge || 0, clamp(-kart.ax * .0011, -.009, .014), damping);
    cam.pos = mat4.transformPoint(M, cam.sway, state.cam === 1 ? .808 : .785, -.103 + cam.surge);
    cam.look = mat4.transformPoint(M, 0, -.14, 5.9);
    cam.fov = Math.max(state.cam === 1 ? 72 : 66, 2 * Math.atan(.56 / renderer.aspect) * 180 / Math.PI);
  } else if (state.cam === 1) {
    const M = kartMatrix(kart, 0);
    cam.pos = mat4.transformPoint(M, 0, 0.86, 0.16);
    cam.look = mat4.transformPoint(M, 0, 0.6, 6);
    cam.fov = 78;
  } else if (state.cam === 2) {
    let best = 0, bd = Infinity;
    tvSpots.forEach((p, i) => { const d = (p[0] - kp[0]) ** 2 + (p[2] - kp[2]) ** 2; if (d < bd) { bd = d; best = i; } });
    if (cam.tvIdx < 0 || best !== cam.tvIdx) cam.tvIdx = best;
    cam.pos = tvSpots[cam.tvIdx].slice();
    for (let i = 0; i < 3; i++) cam.look[i] = lerp(cam.look[i], [kp[0], ky + 0.5, kp[2]][i], k * 2);
    const d = Math.sqrt(bd);
    cam.fov = clamp(2 * Math.atan(5 / Math.max(d, 1)) * 180 / Math.PI, 12, 70);
  } else if (state.cam === 9) { // foto de detalle del asfalto (sólo por URL: ?cam=9)
    cam.pos = [kp[0] + ch * 2.2, ky + 1.1, kp[2] - sh * 2.2];
    cam.look = [kp[0] + ch * 2.2 + sh * 2.5, ky, kp[2] - sh * 2.2 + ch * 2.5];
    cam.fov = 60;
  } else if (state.cam === 4) {
    // vista desde los ojos del piloto: se ven el volante y los guantes girando
    const M = kartMatrix(kart, 0);
    cam.pos = mat4.transformPoint(M, 0, 0.86, -0.06);
    cam.look = mat4.transformPoint(M, 0, 0.22, 3.0);
    cam.fov = 72;
  } else {
    const want = [kp[0] - sh * 18, ky + 26, kp[2] - ch * 18];
    for (let i = 0; i < 3; i++) cam.pos[i] = lerp(cam.pos[i], want[i], 1 - Math.exp(-dt * 3));
    cam.look = [kp[0] + sh * 6, ky, kp[2] + ch * 6];
    cam.fov = 55;
  }
  // vibración en césped / piano / golpes
  const shake = (kart.surface === 'grass' ? 0.035 : 0) * Math.min(1, kart.speed / 10) + (kart.onCurb ? 0.015 : 0) + kart.impact * 0.12;
  if (shake > 0 && state.cam !== 2) {
    const sk = inCockpit() || state.cam === 4 ? 0.35 : 1;
    cam.pos = cam.pos.map((v, i) => v + (Math.random() - 0.5) * shake * sk * (i === 1 ? 1 : 0.4));
  }
}
const angDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

function kartMatrix(k, visual = 1, out = new Float32Array(16)) {
  mat4.translation(k.x, heightAt(k.x, k.z), k.z, out);
  mat4.multiply(out, mat4.rotationY(k.heading), out);
  // apoyo en el terreno: cabeceo (cuesta arriba, morro arriba) y balanceo según la pendiente
  const [hx, hz] = slopeAt(k.x, k.z, 0.6);
  const sh = Math.sin(k.heading), ch = Math.cos(k.heading);
  mat4.multiply(out, mat4.rotationX(-Math.atan(hx * sh + hz * ch)), out);
  mat4.multiply(out, mat4.rotationZ(Math.atan(hx * ch - hz * sh)), out);
  if (visual) {
    const pitch = clamp(-(k.ax || 0) * 0.004, -0.04, 0.04) + (k.surface === 'grass' ? (Math.random() - 0.5) * 0.01 * Math.min(1, k.speed / 8) : 0);
    const roll = clamp((k.ay || 0) * 0.0035, -0.05, 0.05);
    mat4.multiply(out, mat4.rotationX(pitch), out);
    mat4.multiply(out, mat4.rotationZ(roll), out);
  }
  return out;
}

function kartObjects(k, list, alpha = 1, tint = [1, 1, 1], hideHead = false) {
  if (!kartModel) return;
  const inside = k === kart && inCockpit();
  const M = kartMatrix(k, alpha === 1 && !inside ? 1 : 0);
  const push = (name, local) => {
    const n = kartModel[name]; if (!n) return;
    const model = mat4.multiply(M, local);
    list.push({ mesh: n.mesh, model, mode: 1, tex: kartTex, rough: inside ? .69 : .45, metal: inside ? .025 : .1, alpha, tint, shadow: alpha === 1 });
  };
  push('kart_body', mat4.identity());
  const steerA = k.steer || 0;
  for (const name of ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR']) {
    const n = kartModel[name]; if (!n) continue;
    const front = name[6] === 'F';
    let L = mat4.translation(...n.t);
    if (front) L = mat4.multiply(L, mat4.rotationY(steerA));
    L = mat4.multiply(L, mat4.rotationX(front ? (k.wheelSpinF || 0) : (k.wheelSpinR || 0)));
    push(name, L);
  }
  if (inside) {
    cockpit(list, M, k, state.lap, state.time);
    return;
  }
  const sw = kartModel.steering_wheel;
  if (!sw) return;
  // volante y guantes giran juntos alrededor de la columna; los brazos los siguen con IK
  const Msw = mat4.multiply(mat4.translation(...sw.t), mat4.axisAngle(...WHEEL_AXIS, steerA * 2.2));
  push('steering_wheel', Msw);
  push('hands', Msw);
  if (!hideHead) push('driver_head', mat4.identity());
  if (armRig) for (const side of armRig) {
    const w = mat4.transformPoint(Msw, side.W0[0] - sw.t[0], side.W0[1] - sw.t[1], side.W0[2] - sw.t[2]);
    const { E, Ru, Rf } = solveArm(side, w);
    push(side.upper, rigidMatrix(Ru, side.S));
    push(side.fore, rigidMatrix(Rf, E));
  }
}

// ---------- brazos del piloto: IK de dos huesos (hombro fijo, muñeca pegada al volante) ----------
// Hombro, codo y muñeca salen del modelo de Blender: el origen de arm_upper_* es el hombro,
// el de arm_fore_* el codo y wrist_* la muñeca en reposo. El codo se resuelve en el plano que
// marca su posición de reposo, así el brazo se dobla igual que en el modelo.
const WHEEL_AXIS = [0, 0.510077, -0.860129];
const v3 = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};
const perp = (p, a) => v3.norm(v3.sub(p, v3.mul(a, v3.dot(p, a))));
const frame = (a, p) => { const b = perp(p, a); return [a, b, v3.cross(a, b)]; }; // columnas
// R = F1 · F0ᵀ (las dos bases ortonormales, por columnas)
function rotBetween(F1, F0) {
  const R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R[r][c] = F1[0][r] * F0[0][c] + F1[1][r] * F0[1][c] + F1[2][r] * F0[2][c];
  return R;
}
function rigidMatrix(R, T) {
  const m = mat4.identity();
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = R[r][c];
  m[12] = T[0]; m[13] = T[1]; m[14] = T[2];
  return m;
}
function buildArmRig(nodes) {
  const out = [];
  for (const X of ['L', 'R']) {
    const up = nodes['arm_upper_' + X], fo = nodes['arm_fore_' + X], wr = nodes['wrist_' + X];
    if (!up || !fo || !wr || !kartModel['arm_upper_' + X]) return null;
    const S = up.translation, E0 = fo.translation, W0 = wr.translation;
    const l1 = v3.len(v3.sub(E0, S)), l2 = v3.len(v3.sub(W0, E0));
    const pole = perp(v3.sub(E0, S), v3.norm(v3.sub(W0, S)));
    out.push({ upper: 'arm_upper_' + X, fore: 'arm_fore_' + X, S, E0, W0, l1, l2, pole,
      F0u: frame(v3.norm(v3.sub(E0, S)), pole), F0f: frame(v3.norm(v3.sub(W0, E0)), pole) });
  }
  return out;
}
function solveArm(A, W) {
  const sw = v3.sub(W, A.S), u = v3.norm(sw);
  const d = Math.min(v3.len(sw), (A.l1 + A.l2) * 0.999);
  const pp = perp(A.pole, u);
  const a = (A.l1 * A.l1 - A.l2 * A.l2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, A.l1 * A.l1 - a * a));
  const E = v3.add(A.S, v3.add(v3.mul(u, a), v3.mul(pp, h)));
  const Wr = v3.add(A.S, v3.mul(u, d)); // muñeca (alcanzable)
  return {
    E,
    Ru: rotBetween(frame(v3.norm(v3.sub(E, A.S)), A.pole), A.F0u),
    Rf: rotBetween(frame(v3.norm(v3.sub(Wr, E)), A.pole), A.F0f),
  };
}

// ---------- bucle ----------
const SUN = (() => { const v = [-0.42, 0.72, 0.55]; const l = Math.hypot(...v); return v.map((x) => x / l); })();
const lightView = mat4.lookAt([SUN[0] * 300, SUN[1] * 300, SUN[2] * 300], [0, 0, 0], [0, 1, 0]);
let last = performance.now() / 1000, acc = 0;
const DT = 1 / 240;
const ghostKart = { x: 0, z: 0, heading: 0, steer: 0, wheelSpinF: 0, wheelSpinR: 0, speed: 0 };

function loop() {
  requestAnimationFrame(loop);
  const now = performance.now() / 1000;
  let dt = Math.min(0.1, now - last); last = now;
  if (state.msgUntil && now > state.msgUntil) { $('msg').style.opacity = 0; state.msgUntil = 0; }

  if (state.fly) {
    flyUpdate(dt);
  } else if (state.running && !state.paused) {
    let input = readInput();
    acc += dt;
    let prevImpact = kart.impact;
    // la entrada se evalúa en cada subpaso (240 Hz) para que no dependa de los FPS
    while (acc >= DT) { input = readInput(); kart.step(DT, input); acc -= DT; state.time += DT; }
    if (kart.impact > prevImpact + 0.05) audio.thump(kart.impact);
    updateLaps(state.time);
    audio.update(kart.rpm, kart.vx < -0.3 ? input.brake : input.throttle, kart.slip, kart.speed, kart.surface);
    if (Math.hypot(kart.x, kart.z) > 330) resetToTrack();
  }
  if (!state.running && !state.fly) {
    // vista de presentación: órbita sobre el circuito
    const a = now * 0.05;
    cam.pos = [Math.cos(a) * 140, 72, Math.sin(a) * 140]; cam.look = [0, heightAt(0, 0), 0]; cam.fov = 55;
  }
  if (state.running && !state.fly) updateCamera(dt);
  if (state.topView) { cam.pos = [3, 1400, -1.5]; cam.look = [3, 0, -1.5]; cam.fov = 8.2; cam.up = [0, 0, -1]; }

  // HUD
  if (state.running) {
    $('spd').textContent = Math.round(kart.speed * 3.6);
    $('rpmTxt').textContent = Math.round(kart.rpm / 100) * 100;
    $('rpm').firstElementChild.style.width = `${clamp(kart.rpm / 15000, 0, 1) * 100}%`;
    $('lapN').textContent = state.lap ? `${state.lap}${state.lapValid ? '' : ' (inválida)'}` : '–';
    const cur = state.lapStart != null ? state.time - state.lapStart : 0;
    $('lapCur').textContent = fmt(cur);
    $('lapLast').textContent = fmt(state.lastLap);
    $('lapBest').textContent = fmt(state.best);
    const dEl = $('lapDelta');
    if (state.ghost && state.lapStart != null) {
      // delta frente al fantasma: tiempo del fantasma en la misma distancia
      const gp = ghostAtDistance(kart.proj.s);
      if (gp != null) { const d = cur - gp; dEl.textContent = (d > 0 ? '+' : '') + d.toFixed(2); dEl.className = 'delta ' + (d > 0 ? 'pos' : 'neg'); }
    } else { dEl.textContent = '–'; dEl.className = 'delta'; }
  }

  // render
  const objs = staticObjs.slice();
  let gpose = null;
  if (kart) {
    kartObjects(kart, objs, 1, [1, 1, 1], state.cam === 4 && state.running && !state.fly); // en «Volante» la cámara va dentro del casco
    if (state.ghostOn && state.ghost && state.lapStart != null) {
      gpose = ghostPose(state.time - state.lapStart);
      if (gpose) { Object.assign(ghostKart, gpose); kartObjects(ghostKart, objs, 0.45, [0.6, 0.85, 1.4]); }
    }
  }
  if (state.running) drawMap(gpose);

  const aspect = renderer.aspect;
  let proj = mat4.perspectiveRevZ(cam.fov * Math.PI / 180, aspect, 0.08, 6000);
  let view = mat4.lookAt(cam.pos, cam.look, cam.up || [0, 1, 0]);
  if (state.ortho) { // vista cenital ortográfica (para superponer con el satélite)
    const [x0, x1, z0, z1] = state.ortho, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    cam.pos = [cx, 500, cz];
    view = mat4.lookAt([cx, 500, cz], [cx, 0, cz], [0, 0, -1]);
    proj = mat4.ortho(x0 - cx, x1 - cx, -(z1 - cz), -(z0 - cz), 1000, 0.1); // Z invertida
  }
  const viewProj = mat4.multiply(proj, view);
  const invViewProj = mat4.invert(viewProj);
  // sombra ortográfica centrada en el kart, con ajuste a texel
  const flyRoute = state.fly && state.fly.mode === 'route';
  const focus = flyRoute ? [cam.look[0] * 0.6 + cam.pos[0] * 0.4, 0, cam.look[2] * 0.6 + cam.pos[2] * 0.4]
    : state.fly ? [flyPath.cx, 0, flyPath.cz] : state.running ? [kart.x, 0, kart.z] : [0, 0, 0];
  focus[1] = heightAt(focus[0], focus[2]);
  const ext = flyRoute ? 60 : state.fly ? 110 : state.running ? 40 : 110;
  const fc = mat4.transformPoint(lightView, ...focus);
  const texel = (ext * 2) / SHADOW_SIZE;
  const cx = Math.round(fc[0] / texel) * texel, cy = Math.round(fc[1] / texel) * texel;
  const lproj = mat4.ortho(cx - ext, cx + ext, cy - ext, cy + ext, -fc[2] - 200, -fc[2] + 200);
  const lightVP = mat4.multiply(lproj, lightView);

  renderer.render({
    viewProj, lightVP, invViewProj,
    camPos: [...cam.pos, 1],
    sunDir: [...SUN, now],
    sunCol: [2.75, 2.55, 2.25, 1],
    skyTop: [0.13, 0.29, 0.72, 1],
    skyHor: [0.55, 0.65, 0.8, 1],
    groundCol: [0.22, 0.22, 0.15, 1],
    fog: [state.ortho ? 0 : 0.00028, 0, 1 / SHADOW_SIZE, 0.85],
  }, objs);
}

// tiempo del fantasma al alcanzar la distancia s (para el delta)
let ghostS = null;
function ghostAtDistance(s) {
  const g = state.ghost; if (!g) return null;
  if (!ghostS || ghostS.src !== g) {
    let hint = -1; const arr = [];
    for (const p of g) { const pr = track.project(p[1], p[2], hint); hint = pr.i; arr.push(pr.s); }
    // desenrollar cerca de la meta
    for (let i = 0; i < arr.length; i++) if (i < arr.length * 0.1 && arr[i] > track.length * 0.8) arr[i] -= track.length;
    ghostS = { src: g, s: arr };
  }
  const arr = ghostS.s;
  let ss = s; if (ss > track.length * 0.8 && (state.time - state.lapStart) < 10) ss -= track.length;
  for (let i = 1; i < arr.length; i++) if (arr[i] >= ss && arr[i - 1] <= ss) {
    const u = (ss - arr[i - 1]) / Math.max(1e-3, arr[i] - arr[i - 1]);
    return lerp(g[i - 1][0], g[i][0], u);
  }
  return null;
}

boot();
