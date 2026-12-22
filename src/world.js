// Construye el entorno real de Cáceres Kart: relieve LiDAR, asfalto medido sobre la ortofoto, y árboles,
// edificios, coches, vallas y horizonte en su sitio de verdad (sceneData.js, generado con datos del IGN).
import scene from './sceneData.js';
import { Builder } from './geometry.js';
import { rng, srgb, smoothstep, lerp } from './math.js';
import { heightAt, slopeAt } from './terrain.js';
import { Walls } from './physics.js';

const H = heightAt;
export { scene };

export function buildWorld(track) {
  const N = track.N, L = track.length, rand = rng(1234), walls = new Walls(), out = [];
  const add = (pass, mode, size, opts = {}) => { const b = new Builder(); out.push({ b, pass, mode, size, ...opts }); return b; };
  const gGround = add('ground', 0, 40), gGround2 = add('ground', 0, 400), gGround3 = add('ground', 0, 2000), gAsphalt = add('asphalt', 0, 40);
  const LOD = 38, gTires = add('objects', 10, 20, { rough: 0.8, far: LOD, lodC: 1 }), gTiresLow = add('objects', 10, 20, { rough: 0.8, min: LOD - 1.5 }), gProps = add('objects', 0, 48, { rough: 0.7 }), gMetal = add('objects', 0, 64, { rough: 0.4, metal: 0.6, far: 260 });
  const gWall = add('objects', 11, 200, { rough: 0.9 }), gRoof = add('objects', 12, 200, { rough: 0.75 }), gCars = add('objects', 0, 64, { rough: 0.25, metal: 0.1 });
  const gFlags = add('objects', 6, 400, { rough: 0.8 }), gHills = add('objects', 13, 1e5, { shadow: false });
  const gNear = add('foliage', 20, 40, { tex: 'foliage' }), gFar = add('foliage', 20, 220, { tex: 'foliage', shadow: false }), gTuft = add('foliage', 20, 30, { tex: 'foliage', shadow: false, far: 95 }), gFence = add('foliage', 21, 40, { shadow: false, far: 170 });

  // ---------- suelo: 1 m junto a la pista, más basto cuanto más lejos, con faldones entre losetas ----------
  const white = [1, 1, 1];
  const patch = (x0, z0, size, cell, gGround) => {
    const n = Math.round(size / cell), base = gGround.count, sink = cell <= 1;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const x = x0 + i * cell, z = z0 + j * cell, [hx, hz] = slopeAt(x, z), l = Math.hypot(hx, 1, hz);
      let y = H(x, z); if (sink) { const d = track.minDistance(x, z, 2); y -= 0.09 * smoothstep(0.75, -0.2, d); }
      gGround.vert(x, y, z, -hx / l, 1 / l, -hz / l, 0, 0, white);
    }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = base + j * (n + 1) + i; gGround.quad(a, a + n + 1, a + n + 2, a + 1); }
    const drop = cell * 0.12 + 0.05, ring = [];
    for (let i = 0; i < n; i++) ring.push(i); for (let j = 0; j < n; j++) ring.push(j * (n + 1) + n); for (let i = n; i > 0; i--) ring.push(n * (n + 1) + i); for (let j = n; j > 0; j--) ring.push(j * (n + 1));
    const s0 = gGround.count, v = gGround.v; for (const r of ring) { const o = (base + r) * 11; gGround.vert(v[o], gGround.v[o + 1] - drop, gGround.v[o + 2], gGround.v[o + 3], gGround.v[o + 4], gGround.v[o + 5], 0, 0, white); }
    for (let k = 0; k < ring.length; k++) { const q = (k + 1) % ring.length; gGround.quad(base + ring[k], base + ring[q], s0 + q, s0 + k); }
  };
  for (let i = -8; i < 8; i++) for (let j = -8; j < 8; j++) { // 320 m centrales en losetas de 20 m
    const x = i * 20, z = j * 20, d = track.minDistance(x + 10, z + 10, 4);
    patch(x, z, 20, d < 17 ? 1 : 4, gGround);
  }
  for (let i = -5; i < 5; i++) for (let j = -5; j < 5; j++) if (i < -1 || i > 0 || j < -1 || j > 0) patch(i * 160, j * 160, 160, 16, gGround2);
  for (let i = -3; i < 3; i++) for (let j = -3; j < 3; j++) if (i < -1 || i > 0 || j < -1 || j > 0) patch(i * 800, j * 800, 800, 80, gGround3);

  // ---------- asfalto ----------
  const curb = new Float32Array(N); for (let i = 0; i < N; i++) if (Math.abs(track.K[i]) > 1 / 40) for (let k = -6; k <= 6; k++) curb[(i + k + N) % N] = Math.max(curb[(i + k + N) % N], 1 - Math.abs(k) / 7);
  const ring = (i, v) => {
    const q = ((i % N) + N) % N, hw = track.W[q] / 2, lats = [hw + 0.75, hw + 0.45, hw, hw * 0.66, hw * 0.33, 0, -hw * 0.33, -hw * 0.66, -hw, -hw - 0.45, -hw - 0.75], a = gAsphalt.count;
    lats.forEach((lat, j) => {
      const [x, z] = track.at(q, lat), [hx, hz] = slopeAt(x, z), l = Math.hypot(hx, 1, hz), e = j === 0 || j === 10 ? -0.045 : j === 1 || j === 9 ? 0.012 * curb[q] + 0.002 : 0.006;
      gAsphalt.vert(x, H(x, z) + e, z, -hx / l, 1 / l, -hz / l, lat, v, [hw / 10, track.line.lat[q] / 10 + 0.5, curb[q]]);
    });
    return a;
  };
  const strip = (i0, i1, off) => { let p = -1; for (let i = i0; i <= i1; i++) { const a = ring(i, track.S[((i % N) + N) % N] + (i >= N ? L : 0) + off); if (p >= 0) for (let j = 0; j < 10; j++) gAsphalt.quad(p + j, p + j + 1, a + j + 1, a + j); p = a; } };
  strip(0, N - 60, 0); strip(N - 60, N, -L);   // los últimos 60 m llevan distancia negativa (parrilla)

  // ---------- neumáticos ----------
  const T = { red: srgb(186, 52, 28), green: srgb(108, 178, 32), black: srgb(26, 26, 28), white: srgb(214, 214, 210) };
  const stack = (x, z, n, col, r = 0.30) => {
    { const b = gTiresLow, y = H(x, z) - 0.02, base = b.count, seg = 6; for (const [pr, py, ny, t] of [[r, 0, 0, 0], [r, n * 0.19, 0, n - 0.01], [r * 0.55, n * 0.19 + 0.01, 3, n + 0.5]]) for (let k = 0; k <= seg; k++) { const a = k / seg * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), l = Math.hypot(1, ny); b.vert(x + c * pr, y + py, z + s * pr, c / l, ny / l, s / l, k / seg, t, col); } for (let q = 0; q < 2; q++) for (let k = 0; k < seg; k++) { const a = base + q * (seg + 1) + k; b.quad(a, a + seg + 1, a + seg + 2, a + 1); } }
    const y = H(x, z) - 0.02, h = 0.19, seg = 9, base = gTires.count, prof = [];
    for (let k = 0; k < n; k++) prof.push([r * 0.91, k * h, 0, k], [r, k * h + h * 0.3, 0, k + 0.3], [r, k * h + h * 0.7, 0, k + 0.7]);
    prof.push([r * 0.90, n * h, 0.6, n], [r * 0.56, n * h + 0.012, 3, n + 0.5]); const a0 = rand() * 6;
    for (const [pr, py, ny, t] of prof) for (let k = 0; k <= seg; k++) { const a = a0 + k / seg * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), l = Math.hypot(1, ny); gTires.vert(x + c * pr, y + py, z + s * pr, c / l, ny / l, s / l, k / seg, t, col); }
    for (let q = 0; q < prof.length - 1; q++) for (let k = 0; k < seg; k++) { const a = base + q * (seg + 1) + k; gTires.quad(a, a + seg + 1, a + seg + 2, a + 1); }
    const c0 = gTires.vert(x, y + n * h - 0.12, z, 0, 1, 0, 0, -1, T.black); for (let k = 0; k < seg; k++) { const a = base + (prof.length - 1) * (seg + 1) + k; gTires.tri(c0, a, a + 1); }
  };
  // muro a lo largo de una polilínea: columnas de neumáticos y un segmento sólido por tramo
  const wall = (pts, n, colorAt) => {
    let acc = 0, dist = 0; const step = 0.60;
    for (let k = 0; k < pts.length - 1; k++) {
      const [ax, az] = pts[k], [bx, bz] = pts[k + 1], l = Math.hypot(bx - ax, bz - az); if (l < 1e-3) continue;
      walls.segment(ax, az, bx, bz, 0.32, 0.28);
      while (acc < l) { const u = acc / l, j = 0.04; stack(ax + (bx - ax) * u + (rand() - 0.5) * j, az + (bz - az) * u + (rand() - 0.5) * j, n, colorAt(dist + acc), 0.30); acc += step; }
      acc -= l; dist += l;
    }
  };
  // exterior de las curvas cerradas; corta donde pisaría otro tramo de pista
  const outer = [], big = new Float32Array(N);
  for (let i = 0; i < N; i++) { let s = 0; for (let k = -5; k <= 5; k++) s += track.K[(i + k + N) % N]; big[i] = s / 11; }
  const TWO = (d) => Math.floor(d / 4.2) % 3 === 2 ? T.green : T.red;
  let run = null;
  for (let q = 0; q <= N + 40; q++) {
    const i = q % N; let on = false, side = 0;
    for (let k = -4; k <= 12; k++) { const c = big[(i + N - k) % N]; if (Math.abs(c) > 1 / 26) { on = true; side = c > 0 ? -1 : 1; break; } }
    const p = on ? track.edge(i, side, 2.1) : null, ok = on && track.minDistance(p[0], p[1]) > 1.35 && !(i > N - 85 && side > 0);
    if (ok && run && run.side === side) run.pts.push(p); else { if (run && run.pts.length > 6 && q > 1) outer.push(run); run = ok ? { side, pts: [p], i } : null; }
    if (q > N && !run) break;
  }
  const seen = new Set(); for (const r of outer) { if (seen.has(r.i % N) || r.i >= N) continue; seen.add(r.i); wall(r.pts.filter((_, k) => k % 2 === 0 || k === r.pts.length - 1), 3, TWO); }
  // muro continuo de cuatro alturas a la derecha de la recta de meta (como en las fotos)
  { const pts = []; for (let i = N - 84; i <= N + 14; i += 2) { const p = track.edge(i, 1, 3.1); if (track.minDistance(p[0], p[1]) > 2) pts.push(p); } wall(pts, 4, (d) => ['red', 'red', 'green', 'green', 'red', 'green'][Math.floor(d / 4.8) % 6] === 'red' ? T.red : T.green); }
  // pilas sueltas que marcan los vértices interiores
  for (let i = 0; i < N; i += 1) { const k = Math.abs(big[i]); if (k > 1 / 13 && k >= Math.abs(big[(i + 1) % N]) && k > Math.abs(big[(i + N - 1) % N])) { const s = big[i] > 0 ? 1 : -1; for (const o of [-1.4, 0, 1.4]) { const p = track.edge(i + Math.round(o * 2), s, 1.25); if (track.minDistance(p[0], p[1]) > 0.9) { stack(p[0], p[1], 2, o ? T.white : T.red); walls.circle(p[0], p[1], 0.3, 0.3); } } } }

  // ---------- barrera de plástico del exterior junto al camino ----------
  { const [a, b] = scene.waterBarrier, l = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.floor(l / 1.55), rot = Math.atan2(b[0] - a[0], b[1] - a[1]);
    for (let k = 0; k < n; k++) { const u = (k + 0.5) / n, x = lerp(a[0], b[0], u), z = lerp(a[1], b[1], u); if (track.minDistance(x, z) < 1.2) continue; const c = k % 2 ? srgb(226, 226, 222) : srgb(196, 48, 36); gProps.box(x, H(x, z), z, 0.46, 0.35, 1.46, c, rot); gProps.box(x, H(x, z) + 0.35, z, 0.22, 0.42, 1.46, c, rot); }
    walls.segment(a[0], a[1], b[0], b[1], 0.2, 0.2); }

  // ---------- pórtico de meta y segundo arco ----------
  const grey = srgb(150, 152, 155), dark = srgb(38, 40, 44), arch = (p, y0, th, col, lamps) => {
    const [a, b] = p; for (const q of p) { gMetal.box(q[0], H(...q) - 0.1, q[1], 0.16, y0 + th + 0.1, 0.16, col, 0.7); walls.circle(q[0], q[1], 0.22); }
    const ya = H(...a) + y0, yb = H(...b) + y0, y = Math.max(ya, yb), r = 0.035, dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz), nx = dz / l * 0.16, nz = -dx / l * 0.16, n = Math.round(l / 0.9);
    for (const s of [-1, 1]) for (const h of [0, th]) gMetal.rod([a[0] + nx * s, y + h, a[1] + nz * s], [b[0] + nx * s, y + h, b[1] + nz * s], r, col);
    for (let k = 0; k < n; k++) for (const s of [-1, 1]) { const u = k / n, v = (k + 1) / n, e = k % 2; gMetal.rod([a[0] + dx * u + nx * s, y + (e ? th : 0), a[1] + dz * u + nz * s], [a[0] + dx * v + nx * s, y + (e ? 0 : th), a[1] + dz * v + nz * s], 0.018, col, 4); }
    return { y, dx, dz, l, nx, nz, a };
  };
  const g = arch(scene.gantry, 3.9, 0.55, grey); arch(scene.arch, 3.7, 0.4, dark);
  const gBanner = add('objects', 1, 400, { rough: 0.55, tex: 'banner' });
  for (const s of [-1, 1]) { // lona por las dos caras
    const k = 1.35, u0 = 0.05, u1 = 0.95, P = (u, h) => [g.a[0] + g.dx * u + g.nx * k * s, g.y - 0.25 + h, g.a[1] + g.dz * u + g.nz * k * s], n = [g.nx * s / 0.16, 0, g.nz * s / 0.16];
    const lr = s > 0 ? [u0, u1] : [u1, u0]; gBanner.face([P(lr[0], 0), P(lr[1], 0), P(lr[1], 1.05), P(lr[0], 1.05)], white, [[1, 1], [0, 1], [0, 0], [1, 0]], n);
  }
  // semáforo colgado del pórtico, mirando a la parrilla
  const mid = [g.a[0] + g.dx * 0.5, g.a[1] + g.dz * 0.5], tS = track.T[0], light = { x: mid[0] - tS[0] * 0.35, y: g.y - 0.62, z: mid[1] - tS[1] * 0.35, rot: Math.atan2(tS[0], tS[1]) };
  gProps.box(light.x, light.y - 0.02, light.z, 1.7, 0.36, 0.16, srgb(20, 20, 22), light.rot);

  // ---------- valla perimetral con postes ----------
  for (const f of scene.fences) for (let k = 0; k < f.length - 1; k++) {
    const [a, b] = [f[k], f[k + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(l / 3)); let pd = 0;
    for (let q = 0; q < n; q++) {
      const u = q / n, w = (q + 1) / n, p = [lerp(a[0], b[0], u), lerp(a[1], b[1], u)], r = [lerp(a[0], b[0], w), lerp(a[1], b[1], w)]; if (Math.min(track.minDistance(...p), track.minDistance(...r)) < 0.8) continue;
      const h0 = H(...p), h1 = H(...r), hh = 1.9, d0 = u * l, d1 = w * l; gMetal.cylinder(p[0], h0 - 0.1, p[1], 0.03, hh + 0.15, 5, srgb(120, 124, 122), false);
      gFence.face([[p[0], h0, p[1]], [r[0], h1, r[1]], [r[0], h1 + hh, r[1]], [p[0], h0 + hh, p[1]]], white, [[d0, 0], [d1, 0], [d1, hh], [d0, hh]]); gMetal.rod([p[0], h0 + hh, p[1]], [r[0], h1 + hh, r[1]], 0.02, srgb(120, 124, 122), 4);
    }
    walls.segment(a[0], a[1], b[0], b[1], 0.08, 0.1);
  }

  // ---------- edificios ----------
  for (const { q, h, roof, kind } of scene.buildings) {
    const base = Math.min(...q.map((p) => H(...p))), top = base + h, rc = srgb(...roof), wc = srgb(...(kind === 'open' ? [150, 150, 150] : [232, 226, 212])), P = (i, y, k = 0) => { const p = q[(i + 4) % 4]; return [p[0], y, p[1]]; };
    const len = (i) => Math.hypot(q[(i + 1) % 4][0] - q[i][0], q[(i + 1) % 4][1] - q[i][1]), c = [0, 1].map((k) => q.reduce((s, p) => s + p[k], 0) / 4), eave = (p, m) => { const d = [p[0] - c[0], p[1] - c[1]], l = Math.hypot(...d); return [p[0] + d[0] / l * m, p[1] + d[1] / l * m]; };
    if (kind === 'open') for (const p of q) gMetal.box(p[0], base - 0.2, p[1], 0.12, h + 0.2, 0.12, wc, 0); else for (let i = 0; i < 4; i++) { let n = [q[(i + 1) % 4][1] - q[i][1], 0, -(q[(i + 1) % 4][0] - q[i][0])]; const l = Math.hypot(...n); n = n.map((v) => v / l); const m = [(q[i][0] + q[(i + 1) % 4][0]) / 2 - c[0], (q[i][1] + q[(i + 1) % 4][1]) / 2 - c[1]]; if (n[0] * m[0] + n[2] * m[1] < 0) n = n.map((v) => -v); gWall.face([P(i, base - 0.4), P(i + 1, base - 0.4), P(i + 1, top), P(i, top)], wc, [[0, -0.4], [len(i), -0.4], [len(i), h], [0, h]], n); }
    if (kind !== 'open' || track.minDistance(c[0], c[1]) < 30) walls.quad(q);
    const E = q.map((p) => eave(p, 0.45)), l0 = len(0), l1 = len(1), k = l0 > l1 ? 0 : 1, R = kind === 'flat' || kind === 'open' ? 0.35 : 1.15, long = Math.max(l0, l1), short = Math.min(l0, l1);
    const e = (i) => E[(i + 4) % 4], mids = [[(e(k + 1)[0] + e(k + 2)[0]) / 2, (e(k + 1)[1] + e(k + 2)[1]) / 2], [(e(k + 3)[0] + e(k)[0]) / 2, (e(k + 3)[1] + e(k)[1]) / 2]];
    if (kind === 'flat' || kind === 'open') gRoof.face([[e(k)[0], top + R, e(k)[1]], [e(k + 1)[0], top + R, e(k + 1)[1]], [e(k + 2)[0], top, e(k + 2)[1]], [e(k + 3)[0], top, e(k + 3)[1]]], rc, [[0, 0], [long, 0], [long, short], [0, short]], [0, 1, 0]);
    else { // dos o cuatro aguas con la cumbrera a lo largo
      const ins = kind === 'hip' ? 0.32 : 0, r0 = [lerp(mids[1][0], mids[0][0], ins), lerp(mids[1][1], mids[0][1], ins)], r1 = [lerp(mids[0][0], mids[1][0], ins), lerp(mids[0][1], mids[1][1], ins)], y1 = top + R, up = (pts) => { const a = pts[1].map((v, i) => v - pts[0][i]), b = pts[2].map((v, i) => v - pts[0][i]); let n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; const l = Math.hypot(...n) * (n[1] < 0 ? -1 : 1); return n.map((v) => v / l); };
      const S = (a, b, c2, d) => { const p = [[a[0], top, a[1]], [b[0], top, b[1]], [c2[0], y1, c2[1]], [d[0], y1, d[1]]]; gRoof.face(p, rc, [[0, 0], [long, 0], [long, short / 2], [0, short / 2]], up(p)); }; S(e(k), e(k + 1), r1, r0); S(e(k + 2), e(k + 3), r0, r1);
      for (const [a, b, m] of [[e(k + 1), e(k + 2), r1], [e(k + 3), e(k), r0]]) { const p = [[a[0], top, a[1]], [b[0], top, b[1]], [m[0], y1, m[1]]]; (ins ? gRoof : gWall).face(p, ins ? rc : wc, [[0, 3], [short, 3], [short / 2, 4]], ins ? up(p) : null); }
    }
  }

  // ---------- coches aparcados: carrocería por perfil extruido ----------
  const carMesh = (B, x, y, z, rot, col, van = 0) => {
    const c = Math.cos(rot), s = Math.sin(rot), W = 0.86, P = (l, h, w) => [x + w * c + l * s, y + h, z - w * s + l * c], glass = srgb(24, 30, 36), trim = srgb(30, 30, 32);
    const low = [[-2.05, 0.32], [-2.08, 0.72], [-1.98, 0.95], [-1.2, 1.0], [0.95, 0.98], [1.75, 0.82], [2.05, 0.62], [2.08, 0.32]], cab = van ? [[-1.98, 0.95], [-1.95, 1.78], [0.75, 1.80], [1.45, 0.95]] : [[-1.85, 0.97], [-1.35, 1.42], [0.05, 1.46], [1.0, 0.97]];
    for (const [pr, w0, w1, side] of [[low, W, W, col], [cab, W * 0.96, W * 0.80, glass]]) {
      const yM = Math.max(...pr.map((p) => p[1])), y0 = Math.min(...pr.map((p) => p[1])), ww = (h) => lerp(w0, w1, (h - y0) / (yM - y0));
      for (let k = 0; k < pr.length - 1; k++) { const [a, b] = [pr[k], pr[k + 1]], top = pr === cab ? (k === 1 || (van && k === 0) ? col : glass) : col; const f = [P(a[0], a[1], -ww(a[1])), P(b[0], b[1], -ww(b[1])), P(b[0], b[1], ww(b[1])), P(a[0], a[1], ww(a[1]))]; let n = [-(b[1] - a[1]), b[0] - a[0]]; const l = Math.hypot(...n); n = n.map((v) => v / l); B.face(f, top, undefined, [n[0] * s, n[1], n[0] * c]); }
      for (const q of [-1, 1]) B.face(pr.map((p) => P(p[0], p[1], ww(p[1]) * q)), van && pr === cab ? col : side, pr.map(() => [0, 0]), [c * q, 0.12, -s * q]);
    }
    for (const q of [-1, 1]) { B.box(...P(-2.05, 0.62, q * 0.68), 0.26, 0.16, 0.10, srgb(150, 14, 12), rot); B.box(...P(2.0, 0.60, q * 0.62), 0.34, 0.13, 0.12, srgb(235, 235, 225), rot); } B.box(...P(0, 0.20, 0), 1.66, 0.16, 4.0, trim, rot); if (van) B.box(...P(-2.02, 1.12, 0), 1.3, 0.42, 0.06, glass, rot);
    for (const l of [-1.28, 1.32]) for (const q of [-1, 1]) B.rod(P(l, 0.31, q * 0.70), P(l, 0.31, q * 0.90), 0.32, trim, 10);
  };
  const cols = [[228, 228, 230], [196, 198, 202], [60, 62, 68], [172, 26, 28], [30, 32, 38], [236, 236, 236], [120, 126, 134], [38, 62, 120]], rd = scene.road, rot = Math.atan2(rd[1][0] - rd[0][0], rd[1][1] - rd[0][1]);
  scene.cars.forEach(([x, z], k) => { if (track.minDistance(x, z) < 4) return; const r = rot + (k < 4 || k > 20 ? 0.1 : 0.55) + (rand() - 0.5) * 0.12; carMesh(gCars, x, H(x, z), z, r, srgb(...cols[Math.floor(rand() * cols.length)]), rand() < 0.2 ? 1 : 0); walls.segment(x - Math.sin(r) * 1.3, z - Math.cos(r) * 1.3, x + Math.sin(r) * 1.3, z + Math.cos(r) * 1.3, 0.85, 0.1); });
  // coche genérico que circula por la carretera
  const traffic = [0, 1, 2, 3].map((k) => { const b = new Builder(400); carMesh(b, 0, 0, 0, 0, srgb(...cols[[0, 3, 2, 7][k]]), k === 0 ? 1 : 0); return b.build(); });

  // ---------- banderas y farolas ----------
  const flags = [[[240, 190, 20]], [[190, 30, 34], [240, 196, 0], [190, 30, 34]], [[20, 130, 60]], [[200, 28, 32]], [[24, 60, 150]], [[0, 130, 60], [240, 240, 240], [24, 24, 24]], [[240, 190, 20]], [[230, 230, 230]], [[24, 60, 150]]];
  for (let k = 0; k < flags.length; k++) {
    const [x, z] = track.edge(N - 6 - k * 9, 1, 5.0); if (track.minDistance(x, z) < 3) continue; const y = H(x, z), st = flags[k];
    gMetal.cylinder(x, y - 0.1, z, 0.045, 7.4, 6, srgb(205, 206, 208), false, 0.03);
    const dir = [0.93, 0.36], n = [-dir[1], 0, dir[0]], sg = 9, base = gFlags.count;
    for (let a = 0; a <= sg; a++) for (let b = 0; b <= 3; b++) { const l = a / sg * 1.7, c = srgb(...(st.length === 3 ? st[b === 3 ? 0 : b === 0 ? 2 : 1] : st[0])); gFlags.vert(x + dir[0] * l, y + 6.1 + b / 3 * 1.1, z + dir[1] * l, n[0], 0, n[2], l, b / 3, c); }
    for (let a = 0; a < sg; a++) for (let b = 0; b < 3; b++) { const i = base + a * 4 + b; gFlags.quad(i, i + 4, i + 5, i + 1); }
  }
  const fence = scene.fences[0], post = (x, z, h) => { if (track.minDistance(x, z) < 1.2) return; const y = H(x, z); gMetal.cylinder(x, y - 0.1, z, 0.11, h, 7, srgb(150, 152, 150), false, 0.06); gProps.box(x, y + h - 0.15, z, 0.55, 0.18, 0.32, srgb(70, 72, 74), rand() * 3); walls.circle(x, z, 0.12); };
  for (const [i, u] of [[11, 0.05], [11, 0.55], [11, 0.95], [12, 0.45], [12, 0.8], [4, 0.6], [6, 0.5], [2, 0.35], [2, 0.8]]) { const a = fence[i], b = fence[i + 1]; if (b) post(lerp(a[0], b[0], u), lerp(a[1], b[1], u), 7.5); }

  // ---------- árboles y arbustos: racimos de hojas sobre una copa elipsoidal ----------
  const UV = (t) => { const x = (t % 2) * 0.5, y = Math.floor(t / 2) * 0.5, m = 0.004; return [x + m, y + m, x + 0.5 - m, y + 0.5 - m]; };
  const card = (B, p, u, v, n, t, c) => { const [a, b, d, e] = UV(t), q = [[-1, -1, a, e], [1, -1, d, e], [1, 1, d, b], [-1, 1, a, b]].map(([i, j, s, w]) => B.vert(p[0] + u[0] * i + v[0] * j, p[1] + u[1] * i + v[1] * j, p[2] + u[2] * i + v[2] * j, n[0], n[1], n[2], s, w, c)); B.quad(q[0], q[1], q[2], q[3]); };
  const tree = (B, x, z, h, r, cards, seed) => {
    const y = H(x, z), low = h < 2.6, ry = low ? h * 0.58 : Math.max(0.5, (h - 0.9) / 2) * (h > 3 ? 0.80 : 1), cy = low ? y + h * 0.42 : y + h - ry, hue = rand();
    if (!low && cards > 12) { const top = [x + (rand() - 0.5) * 0.3, cy - ry * 0.3, z + (rand() - 0.5) * 0.3], k = srgb(88, 74, 60); gProps.rod([x, y - 0.2, z], top, 0.07 + r * 0.055, k, 6); for (let q = 0; q < 3; q++) { const a = q * 2.1 + rand(); gProps.rod([lerp(x, top[0], 0.7), lerp(y, top[1], 0.7), lerp(z, top[2], 0.7)], [x + Math.cos(a) * r * 0.6, cy + ry * 0.1, z + Math.sin(a) * r * 0.6], 0.05 + r * 0.02, k, 5); } }
    for (let k = 0; k < cards; k++) {
      const f = (k + 0.5) / cards, th = Math.acos(1 - 1.75 * f), a = k * 2.39996 + seed, st = Math.sin(th), d = [st * Math.cos(a), Math.cos(th), st * Math.sin(a)], q = cards < 12 ? 0.6 + 0.25 * rand() : 0.62 + 0.38 * Math.sqrt(rand()), p = [x + d[0] * r * q, cy + d[1] * ry * q, z + d[2] * r * q];
      const s = (cards < 12 ? 0.9 : cards > 100 ? 0.36 : 0.46) * Math.min(r, ry * 1.5) * (0.85 + 0.35 * rand()); const m = [d[0] * 0.55 + rand() - 0.5, d[1] * 0.55 + (rand() - 0.5) * 0.8, d[2] * 0.55 + rand() - 0.5], ml = Math.hypot(...m) || 1, e = m.map((v) => v / ml), tl = Math.hypot(e[2], e[0]) || 1; let t = [e[2] / tl, 0, -e[0] / tl], w = [e[1] * t[2] - e[2] * t[1], e[2] * t[0] - e[0] * t[2], e[0] * t[1] - e[1] * t[0]];
      const tw = rand() * 1.2 - 0.6; t = t.map((v, i) => (v * Math.cos(tw) + w[i] * Math.sin(tw)) * s); w = w.map((v) => v * s * 0.8);
      const n = Math.hypot(d[0], d[1] + 0.25, d[2]); card(B, p, t, w, [d[0] / n, (d[1] + 0.25) / n, d[2] / n], rand() < 0.65 ? 0 : 1, [0.55 + 0.45 * smoothstep(-0.7, 0.5, d[1]) + (rand() - 0.5) * 0.12, 0.5 + 0.5 * rand(), hue]);
    }
  };
  const bush = (B, x, z, h, t, tilt = 0) => { const y = H(x, z), a0 = rand() * 3; for (let k = 0; k < 2; k++) { const a = a0 + k * 1.57, w = h * (0.55 + 0.2 * rand()), u = [Math.cos(a) * w, 0, Math.sin(a) * w]; card(B, [x, y + h / 2 - 0.04, z], u, [0, h / 2, 0], [0.1, 0.95, 0.1], t, [0.8 + 0.3 * rand(), 1, 0.35 + 0.5 * rand()]); } };
  for (const [x, z, h0, r] of scene.trees) {
    const D = track.minDistance(x, z, 6), far = Math.hypot(x, z), h = D < 14 && r < 2.4 && z > 0 ? Math.min(h0, 1.9) : h0; // setos bajos tras la valla de la recta
    if (D < 60 || far < 150) { tree(gNear, x, z, h, r, r > 2 ? 120 : r > 1.2 ? 64 : 34, x * 7 + z); if (D < 20 && h > 2) walls.circle(x, z, 0.12 + r * 0.06); } else tree(gFar, x, z, h, r * 1.05, far < 330 ? 11 : 6, x + z);
  }
  // hierba alta seca y retamas: a lo largo de la valla y en el campo
  let made = 0; for (let k = 0; k < 9000 && made < 2600; k++) {
    let x, z; if (k % 3) { const i = Math.floor(rand() * (fence.length - 1)), u = rand(), o = (rand() - 0.35) * 5; const a = fence[i], b = fence[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (rand() * 40 > l) continue; x = lerp(a[0], b[0], u) + (b[1] - a[1]) / l * o; z = lerp(a[1], b[1], u) - (b[0] - a[0]) / l * o; } else { x = (rand() - 0.5) * 260; z = (rand() - 0.5) * 240; }
    const D = track.minDistance(x, z, 2); if (D < 4.2 || (D < 12 && k % 3 === 0)) continue; const rx = (x - rd[0][0]) * (rd[1][1] - rd[0][1]) - (z - rd[0][1]) * (rd[1][0] - rd[0][0]), rl = Math.hypot(rd[1][0] - rd[0][0], rd[1][1] - rd[0][1]); if (Math.abs(rx / rl) < 17) continue;
    if (scene.buildings.some((b) => Math.hypot(b.q[0][0] - x, b.q[0][1] - z) < 14)) continue; made++; const r = rand(); r < 0.05 ? bush(gTuft, x, z, 0.6 + rand() * 0.6, 2) : bush(gTuft, x, z, 0.25 + rand() * 0.4, 3);
  }

  // ---------- horizonte: siluetas reales de las sierras (perfil calculado con el MDT del IGN) ----------
  const eye = 1.5; scene.horizon.forEach((band, b) => {
    const R = [1500, 1750, 2000][b], n = band.length, col = [srgb(136, 128, 104), srgb(118, 126, 128), srgb(110, 130, 158)][b], hz = [0.38, 0.55, 0.62][b], base = gHills.count;
    for (let k = 0; k <= n; k++) { const a = (k % n) / n * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), t = Math.max(band[k % n], -0.004) + 0.0005; gHills.vert(c * R, -70, s * R, -c, 0, -s, hz, 0, col); gHills.vert(c * R, eye + t * R, s * R, -c, 0, -s, hz, 0, col); }
    for (let k = 0; k < n; k++) { const a = base + k * 2; gHills.quad(a, a + 2, a + 3, a + 1); }
  });
  return { batches: out, walls, light, traffic };
}

// rueda de kart para los rivales (y para las sombras): banda, flancos y llanta, con el eje en X
export function buildWheel(radius, width) {
  const b = new Builder(600), seg = 16, rub = srgb(24, 24, 26), rim = srgb(168, 170, 174), hw = width / 2, prof = [[hw * 0.55, 0.38, rim], [hw * 0.75, 0.52, rim], [hw * 0.80, 0.54, rub], [hw, 0.72, rub], [hw * 0.95, 0.93, rub], [hw * 0.72, 1, rub], [-hw * 0.72, 1, rub], [-hw * 0.95, 0.93, rub], [-hw, 0.72, rub], [-hw * 0.80, 0.54, rub], [-hw * 0.75, 0.52, rim], [-hw * 0.55, 0.38, rim]];
  prof.forEach(([x, r, c], i) => { const a = prof[Math.max(0, i - 1)], d = prof[Math.min(prof.length - 1, i + 1)], nx = -(d[1] - a[1]) * radius, nr = d[0] - a[0], l = -Math.hypot(nx, nr) || 1; for (let k = 0; k <= seg; k++) { const t = k / seg * Math.PI * 2, y = Math.cos(t), z = Math.sin(t); b.vert(x, y * r * radius, z * r * radius, nx / l, y * nr / l, z * nr / l, k / seg, 0, c); } });
  for (let i = 0; i < prof.length - 1; i++) for (let k = 0; k < seg; k++) { const a = i * (seg + 1) + k; b.quad(a, a + 1, a + seg + 2, a + seg + 1); }
  for (const s of [1, -1]) { const c0 = b.vert(s * hw * 0.35, 0, 0, s, 0, 0, 0, 0, rim), f = b.count; for (let k = 0; k <= seg; k++) { const t = k / seg * Math.PI * 2; b.vert(s * hw * 0.5, Math.cos(t) * radius * 0.40, Math.sin(t) * radius * 0.40, s, 0, 0, 0, 0, k % 4 < 2 ? rim : srgb(60, 62, 66)); } for (let k = 0; k < seg; k++) b.tri(c0, f + k, f + k + 1); }
  return b.build();
}

// trazada ideal pintada sobre el asfalto, con la velocidad recomendada en cada punto
export function buildLine(track, profile) {
  const b = new Builder(4000), N = track.N; let d = 0;
  for (let i = 0; i <= N; i++) { const q = i % N, lat = track.line.lat[q], v = profile[(q + 4) % N]; for (const s of [0.28, -0.28]) { const [x, z] = track.at(q, lat + s); b.vert(x, H(x, z) + 0.02, z, 0, 1, 0, s > 0 ? 0 : 1, d, [v / 40, 0, 0]); } d += track.line.ds[q]; if (i) { const a = (i - 1) * 2; b.quad(a, a + 1, a + 3, a + 2); } }
  return b.build();
}

export function makeBannerCanvas() {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 192; const g = c.getContext('2d');
  g.fillStyle = '#f3f3f0'; g.fillRect(0, 0, 2048, 192); g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const x of [470, 1578]) { g.fillStyle = '#1d3f9a'; g.font = 'italic 900 104px "Arial Black", Arial, sans-serif'; g.fillText('Cáceres Kart', x, 82); g.fillStyle = '#222'; g.font = '700 32px Arial, sans-serif'; g.fillText('CIRCUITO DE KARTING', x, 158); }
  const s = 22; for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) { g.fillStyle = (x + y) & 1 ? '#111' : '#fff'; g.fillRect(1024 - 4 * s + x * s, 96 - 3 * s + y * s, s, s); }
  g.strokeStyle = '#1d3f9a'; g.lineWidth = 9; g.strokeRect(5, 5, 2038, 182); return c;
}
