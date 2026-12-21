import { drape } from './elevation.js';
// Construcción procedural del entorno a partir del trazado real
import { Builder } from './geometry.js';
import { rng, srgb, smoothstep } from './math.js';

const MODE = { COLOR: 0, TEX: 1, ASPHALT: 2, GRASS: 3, DIRT: 4, ROAD: 5, FLAG: 6, CURB: 7 };

export function buildWorld(track, makeBannerCanvas) {
  const D = track.data, N = track.N;
  const rand = rng(1234);
  const batches = [];            // {builder, mode, rough, metal, tex?}
  const colliders = [];          // círculos {x, z, r}
  const boxes = [];              // cajas {x, z, hx, hz, rot}
  const add = (mode, opts = {}) => { const b = new Builder(); batches.push({ b, mode, ...opts }); return b; };

  const gGround = add(MODE.GRASS, { rough: 0.95, shadow: false });
  const gAsphalt = add(MODE.ASPHALT, { rough: 0.85, shadow: false });
  const gCurb = add(MODE.CURB, { rough: 0.6, shadow: false });
  const gDirt = add(MODE.DIRT, { rough: 1, shadow: false });
  const gRoad = add(MODE.ROAD, { rough: 0.8, shadow: false });
  const gTires = add(MODE.COLOR, { rough: 0.75 });
  const gProps = add(MODE.COLOR, { rough: 0.7 });
  const gMetal = add(MODE.COLOR, { rough: 0.35, metal: 0.8 });
  const gTrees = add(MODE.COLOR, { rough: 0.9 });
  const gFlags = add(MODE.FLAG, { rough: 0.8 });
  const gHills = add(MODE.GRASS, { rough: 1, shadow: false });

  // ---------- suelo ----------
  const grassC = srgb(84, 122, 52), fieldC = srgb(150, 146, 84), dryC = srgb(168, 150, 98);
  const half = 360, n = 321;
  const axis = i => Math.abs(i - 160) <= 120 ? i - 160 : Math.sign(i - 160) * (120 + (Math.abs(i - 160) - 120) * 6);
  const base0 = gGround.count;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = axis(i), z = axis(j);
    const d = track.minDistance(x, z);
    const t = smoothstep(12, 26, d);
    const f = 0.5 + 0.5 * Math.sin(x * 0.013 + Math.cos(z * 0.011) * 2.0);
    const far = [fieldC[0] * (1 - f) + dryC[0] * f, fieldC[1] * (1 - f) + dryC[1] * f, fieldC[2] * (1 - f) + dryC[2] * f];
    const c = [grassC[0] * (1 - t) + far[0] * t, grassC[1] * (1 - t) + far[1] * t, grassC[2] * (1 - t) + far[2] * t];
    gGround.vert(x, 0, z, 0, 1, 0, x / 4, z / 4, c);
  }
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = base0 + j * n + i;
    gGround.quad(a, a + n, a + n + 1, a + 1);
  }
  // falda exterior hasta el horizonte
  const ringIn = [], ringOut = [];
  const segs = 64;
  for (let k = 0; k <= segs; k++) {
    const a = (k / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    const m = half / Math.max(Math.abs(ca), Math.abs(sa));
    ringIn.push([ca * m, sa * m]); ringOut.push([ca * 4000, sa * 4000]);
  }
  for (let k = 0; k < segs; k++) {
    const c = fieldC;
    const a = gGround.vert(ringIn[k][0], 0, ringIn[k][1], 0, 1, 0, 0, 0, c);
    gGround.vert(ringOut[k][0], 0, ringOut[k][1], 0, 1, 0, 0, 0, c);
    gGround.vert(ringOut[k + 1][0], 0, ringOut[k + 1][1], 0, 1, 0, 0, 0, c);
    gGround.vert(ringIn[k + 1][0], 0, ringIn[k + 1][1], 0, 1, 0, 0, 0, c);
    gGround.quad(a, a + 1, a + 2, a + 3);
  }

  // ---------- asfalto del circuito ----------
  const L = [], R = [];
  for (let k = 0; k <= N; k++) { const i = k % N; L.push(track.edge(i, +1)); R.push(track.edge(i, -1)); }
  // v = metros desde la meta; u=0 izquierda, 1 derecha
  // trazada de carrera aproximada: interior en el vértice, exterior a la entrada/salida (DoG de la curvatura)
  const gauss = (arr, sigma) => {
    const out = new Float32Array(N), r = Math.ceil(sigma * 3);
    for (let i = 0; i < N; i++) { let s = 0, w = 0; for (let k = -r; k <= r; k++) { const g = Math.exp(-k * k / (2 * sigma * sigma)); s += arr[(i + k + N) % N] * g; w += g; } out[i] = s / w; }
    return out;
  };
  const Kn = new Float32Array(N); for (let i = 0; i < N; i++) Kn[i] = Math.max(-1, Math.min(1, track.K[i] / 0.06));
  const k1 = gauss(Kn, 4), k2 = gauss(Kn, 16);
  const lineU = new Float32Array(N), rubber = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const off = Math.max(-1, Math.min(1, k1[i] * 1.25 - k2[i] * 0.55));
    lineU[i] = 0.5 - off * 0.3;               // u=0 es el borde izquierdo (interior de curvas a izquierdas)
    rubber[i] = Math.min(1, 0.35 + Math.abs(k1[i]) * 0.9);
  }
  const lineS = gauss(lineU, 3), rubS = gauss(rubber, 6);
  // Sample across the road too, keeping the original rubber UVs.
  const strips = 8;
  let distance = 0;
  for (let k = 0; k <= N; k++) {
    const i = k % N, a = gAsphalt.count;
    if (k) distance += Math.hypot(track.P[i][0] - track.P[k-1][0], track.P[i][1] - track.P[k-1][1]);
    const color = [track.W[i] / 10, lineS[i], rubS[i]];
    for (let j = 0; j <= strips; j++) {
      const u = j / strips;
      gAsphalt.vert(L[k][0] * (1-u) + R[k][0] * u, 0.03, L[k][1] * (1-u) + R[k][1] * u, 0, 1, 0, u, distance, color);
      if (k && j) {
        const b = a + j;
        gAsphalt.quad(b - strips - 2, b - 1, b, b - strips - 1);
      }
    }
  }
  // arcén de tierra compactada a ambos lados (fino)
  for (const side of [+1, -1]) {
    const A = [], B = [];
    for (let k = 0; k <= N; k++) { const i = k % N; A.push(track.edge(i, side, 0)); B.push(track.edge(i, side, 0.45)); }
    gDirt.ribbon(side > 0 ? B : A, side > 0 ? A : B, 0.018, 0.018, srgb(92, 92, 72));
  }

  // ---------- pianos en el vértice interior de las curvas cerradas ----------
  const curbOn = new Uint8Array(N);
  for (let i = 0; i < N; i++) if (Math.abs(track.K[i]) > 1 / 17) for (let k = -5; k <= 5; k++) curbOn[(i + k + N) % N] = 1;
  let i0 = 0; while (curbOn[i0] && i0 < N) i0++;
  for (let s = 0; s < N; s++) {
    const i = (i0 + s) % N;
    if (curbOn[i] && !curbOn[(i - 1 + N) % N]) {
      let j = i; const idx = [];
      while (curbOn[j % N] && idx.length < N) { idx.push(j % N); j++; }
      let ks = 0; for (const q of idx) ks += track.K[q];
      const side = ks > 0 ? +1 : -1; // interior
      const A = idx.map((q) => track.edge(q, side, -0.05)), B = idx.map((q) => track.edge(q, side, 0.85));
      if (side > 0) gCurb.ribbon(B, A, 0.06, 0.04, [1, 1, 1]); else gCurb.ribbon(A, B, 0.04, 0.06, [1, 1, 1]);
    }
  }

  // ---------- barreras de neumáticos en el exterior de las curvas ----------
  const tireCol = srgb(22, 22, 24), tireAlt = srgb(200, 200, 200), tireRed = srgb(170, 25, 20);
  const placed = [];
  const tooClose = (x, z) => placed.some((p) => (p[0] - x) ** 2 + (p[1] - z) ** 2 < 0.56 * 0.56);
  const tireGrid = new Map();
  const tg = (x, z) => `${Math.floor(x / 4)},${Math.floor(z / 4)}`;
  const nearTire = (x, z) => {
    const cx = Math.floor(x / 4), cz = Math.floor(z / 4);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const l = tireGrid.get(`${cx + dx},${cz + dz}`); if (!l) continue;
      for (const p of l) if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < 0.55 * 0.55) return true;
    }
    return false;
  };
  for (let i = 0; i < N; i++) {
    const k = track.K[i];
    if (Math.abs(k) < 1 / 30) continue;
    const side = k > 0 ? -1 : +1; // exterior
    for (let sub = 0; sub < 2; sub++) {
      const a = track.edge(i, side, 2.4), b = track.edge((i + 1) % N, side, 2.4);
      const x = a[0] + (b[0] - a[0]) * sub * 0.5, z = a[1] + (b[1] - a[1]) * sub * 0.5;
      if (track.minDistance(x, z) < 2.0) continue;
      if (nearTire(x, z)) continue;
      const p = [x, z]; const key = tg(x, z);
      if (!tireGrid.has(key)) tireGrid.set(key, []);
      tireGrid.get(key).push(p); placed.push(p);
    }
  }
  placed.forEach(([x, z], idx) => {
    const band = Math.floor(idx / 6) % 7;
    for (let h = 0; h < 2; h++) {
      const c = band === 3 ? (h ? tireRed : tireAlt) : tireCol;
      gTires.cylinder(x, h * 0.24, z, 0.3, 0.23, 10, c, true);
    }
    colliders.push({ x, z, r: 0.3, tire: true });
  });

  // ---------- arco de salida/meta ----------
  const sIdx = 0, sp = track.P[sIdx], sn = track.Nrm[sIdx], st = track.T[sIdx];
  const legOff = track.W[sIdx] / 2 + 1.6;
  const legL = [sp[0] + sn[0] * legOff, sp[1] + sn[1] * legOff];
  const legR = [sp[0] - sn[0] * legOff, sp[1] - sn[1] * legOff];
  const rotArch = Math.atan2(st[0], st[1]);
  const archCol = srgb(235, 235, 232), rust = srgb(60, 45, 40);
  for (const lg of [legL, legR]) {
    gProps.box(lg[0], 0, lg[1], 0.7, 3.6, 0.5, archCol, rotArch);
    gProps.box(lg[0], 3.6, lg[1], 0.75, 0.9, 0.55, rust, rotArch);
    // neumáticos de protección en la base
    for (let h = 0; h < 3; h++) gTires.cylinder(lg[0] + st[0] * 0.6, h * 0.24, lg[1] + st[1] * 0.6, 0.32, 0.23, 10, tireCol);
    colliders.push({ x: lg[0], z: lg[1], r: 0.6 });
  }
  const bannerCanvas = makeBannerCanvas();
  const gBanner = add(MODE.TEX, { rough: 0.6, texCanvas: bannerCanvas });
  {
    const seg = 24, y0 = 3.55, rise = 1.0, hgt = 1.15;
    for (const face of [+1, -1]) {
      const base = gBanner.count;
      for (let k = 0; k <= seg; k++) {
        const t = k / seg;
        const x = legL[0] + (legR[0] - legL[0]) * t - st[0] * 0.28 * face;
        const z = legL[1] + (legR[1] - legL[1]) * t - st[1] * 0.28 * face;
        const y = y0 + rise * Math.sin(Math.PI * t);
        const u = face > 0 ? t : 1 - t;
        // caras: la frontal mira hacia los karts que llegan (-T)
        gBanner.vert(x, y, z, -st[0] * face, 0, -st[1] * face, u, 1, [1, 1, 1]);
        gBanner.vert(x, y + hgt, z, -st[0] * face, 0, -st[1] * face, u, 0, [1, 1, 1]);
      }
      for (let k = 0; k < seg; k++) { const a = base + k * 2; gBanner.quad(a, a + 2, a + 3, a + 1); }
    }
    // canto superior/inferior
    for (let k = 0; k < seg; k++) {
      const t0 = k / seg, t1 = (k + 1) / seg;
      const p0 = [legL[0] + (legR[0] - legL[0]) * t0, legL[1] + (legR[1] - legL[1]) * t0];
      const p1 = [legL[0] + (legR[0] - legL[0]) * t1, legL[1] + (legR[1] - legL[1]) * t1];
      const y0a = y0 + rise * Math.sin(Math.PI * t0), y1a = y0 + rise * Math.sin(Math.PI * t1);
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      gProps.box((p0[0] + p1[0]) / 2, (y0a + y1a) / 2 + hgt, (p0[1] + p1[1]) / 2, len + 0.05, 0.08, 0.6, archCol, rotArch + Math.PI / 2);
      gProps.box((p0[0] + p1[0]) / 2, (y0a + y1a) / 2 - 0.08, (p0[1] + p1[1]) / 2, len + 0.05, 0.08, 0.6, archCol, rotArch + Math.PI / 2);
    }
  }

  // ---------- carretera EX-206 ----------
  // tira recta; con avoid=true se corta donde invadiría el circuito
  const lineRibbon = (b, p0, p1, width, y, color, extend = 0, stepLen = 5, avoid = false) => {
    let dx = p1[0] - p0[0], dz = p1[1] - p0[1]; const l = Math.hypot(dx, dz); dx /= l; dz /= l;
    const nx = dz, nz = -dx;
    const a = [p0[0] - dx * extend, p0[1] - dz * extend], total = l + extend * 2;
    const cnt = Math.max(1, Math.ceil(total / Math.min(1.5, stepLen)));
    let Ls = [], Rs = [];
    const flush = () => { if (Ls.length > 1) b.ribbon(Ls, Rs, y, y, color); Ls = []; Rs = []; };
    for (let k = 0; k <= cnt; k++) {
      const t = (k / cnt) * total;
      const cx = a[0] + dx * t, cz = a[1] + dz * t;
      const lp = [cx + nx * width / 2, cz + nz * width / 2], rp = [cx - nx * width / 2, cz - nz * width / 2];
      if (avoid && Math.min(track.minDistance(cx, cz), track.minDistance(...lp), track.minDistance(...rp)) < 1.5) { flush(); continue; }
      Ls.push(lp); Rs.push(rp);
    }
    flush();
    return { dx, dz, nx, nz };
  };
  const road = lineRibbon(gRoad, D.road[0], D.road[1], D.roadWidth, 0.06, [1, 1, 1], 2500, 6);
  // cuneta / arcén de tierra a ambos lados
  for (const s of [-1, 1]) {
    const o = D.roadWidth / 2 + 1.6;
    lineRibbon(gDirt, [D.road[0][0] + road.nx * o * s, D.road[0][1] + road.nz * o * s],
      [D.road[1][0] + road.nx * o * s, D.road[1][1] + road.nz * o * s], 3.2, 0.03, srgb(150, 136, 104), 2500, 10, true);
  }
  // caminos de tierra
  lineRibbon(gDirt, D.dirtSE[0], D.dirtSE[1], 4.5, 0.03, srgb(178, 158, 118), 700, 3, true);
  lineRibbon(gDirt, D.dirtSW[0], D.dirtSW[1], 5, 0.03, srgb(178, 158, 118), 700, 3, true);
  for (let k = 0; k < D.dirtW.length - 1; k++) lineRibbon(gDirt, D.dirtW[k], D.dirtW[k + 1], 4, 0.032, srgb(178, 158, 118), 2, 3, true);
  // aparcamiento junto a la carretera
  const pk = D.parking;
  const pkr = lineRibbon(gDirt, pk[0], pk[1], 9, 0.035, srgb(186, 166, 126), 20, 2, true);
  // coches aparcados
  const carCols = [[200, 200, 205], [30, 30, 35], [120, 125, 135], [160, 20, 25], [40, 70, 140], [230, 230, 230], [90, 90, 95]];
  const pkLen = Math.hypot(pk[1][0] - pk[0][0], pk[1][1] - pk[0][1]);
  for (let k = 0; k < 12; k++) {
    if (rand() < 0.2) continue;
    const t = (k + 0.5) / 12 * (pkLen + 30) - 15;
    const cx = pk[0][0] + pkr.dx * t + pkr.nx * 1.5, cz = pk[0][1] + pkr.dz * t + pkr.nz * 1.5;
    if (track.minDistance(cx, cz) < 3.5) continue;
    const rot = Math.atan2(pkr.nx, pkr.nz) + (rand() - 0.5) * 0.1;
    const col = srgb(...carCols[Math.floor(rand() * carCols.length)]);
    gProps.box(cx, 0.18, cz, 1.78, 0.75, 4.3, col, rot);
    gProps.box(cx + Math.sin(rot) * -0.2, 0.93, cz + Math.cos(rot) * -0.2, 1.6, 0.55, 2.3, srgb(40, 50, 60), rot);
    for (const [wx, wz] of [[-0.8, 1.35], [0.8, 1.35], [-0.8, -1.35], [0.8, -1.35]]) {
      const c = Math.cos(rot), s = Math.sin(rot);
      gTires.cylinder(cx + wx * c + wz * s, 0, cz - wx * s + wz * c, 0.32, 0.25, 8, tireCol);
    }
    boxes.push({ x: cx, z: cz, hx: 0.95, hz: 2.2, rot });
  }

  // ---------- edificios (tapería / boxes) ----------
  const bRot = Math.atan2(D.dirtSW[1][0] - D.dirtSW[0][0], D.dirtSW[1][1] - D.dirtSW[0][1]);
  const white = srgb(236, 232, 222), roofRed = srgb(150, 70, 50), roofGreen = srgb(70, 120, 90), wood = srgb(120, 85, 55);
  // aparta una huella rectangular de la pista (los centros vienen del satélite, aproximados)
  const cen = track.P.reduce((a, q) => [a[0] + q[0] / N, a[1] + q[1] / N], [0, 0]);
  const clearOfTrack = (p0, w, d, rot, margin = 4) => {
    const p = { x: p0.x, z: p0.z }, c = Math.cos(rot), s = Math.sin(rot);
    for (let it = 0; it < 120; it++) {
      let worst = null, wd = Infinity;
      for (const fx of [-0.5, 0, 0.5]) for (const fz of [-0.5, 0, 0.5]) {
        const ox = fx * w, oz = fz * d, x = p.x + ox * c + oz * s, z = p.z - ox * s + oz * c;
        const dd = track.minDistance(x, z); if (dd < wd) { wd = dd; worst = [x, z]; }
      }
      if (wd >= margin) break;
      // empuje estable: hacia fuera del circuito (desde su centroide), sin oscilar entre tramos
      const vx = p0.x - cen[0], vz = p0.z - cen[1], l = Math.hypot(vx, vz) || 1;
      p.x += vx / l * 0.5; p.z += vz / l * 0.5;
    }
    return p;
  };
  const bld = (p, w, d, h, wallC, roofC, rot) => {
    p = clearOfTrack(p, w + 0.8, d + 0.8, rot);
    gProps.box(p.x, 0, p.z, w, h, d, wallC, rot);
    // tejado a dos aguas aproximado con dos cajas inclinadas -> usamos caja plana con alero
    gProps.box(p.x, h, p.z, w + 0.8, 0.25, d + 0.8, roofC, rot);
    gProps.box(p.x, h + 0.25, p.z, w * 0.6, 0.5, d + 0.6, roofC, rot);
    boxes.push({ x: p.x, z: p.z, hx: w / 2 + 0.4, hz: d / 2 + 0.4, rot });
  };
  bld(D.buildings[0], 10, 22, 4.2, white, roofRed, bRot);
  bld(D.buildings[1], 9, 18, 3.6, white, roofGreen, bRot);
  bld(D.buildings[2], 12, 16, 3.2, srgb(210, 200, 185), roofRed, bRot);
  // carpa/terraza
  {
    const p = clearOfTrack(D.buildings[3], 9, 13, bRot);
    for (const [ox, oz] of [[-4, -6], [4, -6], [-4, 6], [4, 6]]) {
      const c = Math.cos(bRot), s = Math.sin(bRot);
      gMetal.cylinder(p.x + ox * c + oz * s, 0, p.z - ox * s + oz * c, 0.08, 3, 6, srgb(180, 180, 180), false);
    }
    gProps.box(p.x, 3, p.z, 9, 0.15, 13, roofGreen, bRot);
    for (let k = 0; k < 4; k++) gProps.box(p.x + Math.cos(bRot) * (k - 1.5) * 2, 0, p.z - Math.sin(bRot) * (k - 1.5) * 2, 0.8, 0.75, 1.8, wood, bRot);
  }

  // ---------- árboles ----------
  const trunkC = srgb(70, 55, 40);
  const oak = (x, z, s) => {
    const c = srgb(52 + rand() * 20, 70 + rand() * 20, 35 + rand() * 10);
    gTrees.cylinder(x, 0, z, 0.22 * s, 2.0 * s, 6, trunkC, false, 0.16 * s);
    gTrees.blob(x, 3.0 * s, z, 3.0 * s, 1.5 * s, 3.0 * s, c, 9, 5, rand);
    gTrees.blob(x + 1.2 * s, 3.6 * s, z - 0.6 * s, 1.9 * s, 1.1 * s, 1.9 * s, c.map((v) => v * 1.1), 7, 4, rand);
    colliders.push({ x, z, r: 0.35 * s });
  };
  const pine = (x, z, s) => {
    gTrees.cylinder(x, 0, z, 0.25 * s, 2.0 * s, 6, trunkC, false, 0.2 * s);
    const c = srgb(30, 62, 38);
    for (let k = 0; k < 4; k++) gTrees.cylinder(x, (1.4 + k * 1.6) * s, z, (2.2 - k * 0.45) * s, 2.6 * s, 10, c.map((v) => v * (0.9 + k * 0.08)), true, 0.0);
    colliders.push({ x, z, r: 0.4 * s });
  };
  // pino central con anillo de neumáticos
  pine(D.pine[0], D.pine[1], 1.25);
  for (let k = 0; k < 22; k++) {
    const a = (k / 22) * Math.PI * 2;
    gTires.cylinder(D.pine[0] + Math.cos(a) * 3.4, 0, D.pine[1] + Math.sin(a) * 3.4, 0.3, 0.23, 8, tireCol);
  }
  for (const t of D.trees) if (track.minDistance(t[0], t[1]) > 3) oak(t[0], t[1], 0.8 + rand() * 0.3);
  // hilera junto a la carretera
  for (let t = -300; t < 600; t += 14 + rand() * 6) {
    const x = D.road[0][0] + road.dx * t - road.nx * (D.roadWidth / 2 + 7), z = D.road[0][1] + road.dz * t - road.nz * (D.roadWidth / 2 + 7);
    if (track.minDistance(x, z) < 6) continue;
    if (Math.hypot(x - pk[0][0], z - pk[0][1]) < 10) continue;
    oak(x, z, 0.55 + rand() * 0.2);
  }
  // dehesa: encinas dispersas fuera de la instalación
  const roadDist = (x, z) => Math.abs((x - D.road[0][0]) * road.nx + (z - D.road[0][1]) * road.nz);
  let tries = 0, planted = 0;
  while (planted < 420 && tries < 8000) {
    tries++;
    const a = rand() * Math.PI * 2, r = 110 + Math.pow(rand(), 0.7) * 700;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (track.minDistance(x, z) < 30 || roadDist(x, z) < 12) continue;
    oak(x, z, 0.8 + rand() * 0.6); planted++;
  }

  // ---------- farolas ----------
  let poles = 0; tries = 0;
  while (poles < 9 && tries < 2000) {
    tries++;
    const i = Math.floor(rand() * N), side = rand() < 0.5 ? 1 : -1;
    const p = track.edge(i, side, 4 + rand() * 4);
    if (track.minDistance(p[0], p[1]) < 3.5) continue;
    if (colliders.some((c) => Math.hypot(c.x - p[0], c.z - p[1]) < 25 && !c.tire)) continue;
    gMetal.cylinder(p[0], 0, p[1], 0.14, 10, 8, srgb(150, 150, 150), false, 0.08);
    gProps.box(p[0], 10, p[1], 0.7, 0.25, 0.4, srgb(60, 60, 60), rand() * 3);
    colliders.push({ x: p[0], z: p[1], r: 0.2 });
    poles++;
  }

  // ---------- banderas junto a la entrada ----------
  const flagSets = [
    [[170, 21, 27], [241, 191, 0], [170, 21, 27]],         // España (rojo-amarillo-rojo)
    [[0, 122, 51], [240, 240, 240], [20, 20, 20]],          // Extremadura (verde-blanco-negro)
    [[0, 150, 70]], [[200, 30, 30]], [[20, 60, 160]], [[230, 180, 30]], [[0, 150, 70]], [[200, 30, 30]],
    [[20, 60, 160]], [[0, 150, 70]], [[230, 120, 30]], [[20, 60, 160]],
  ];
  {
    const back = -1; // hacia la carretera desde la recta junto al aparcamiento
    const fp = [-17.14, -66.85]; // referencia junto a la entrada (antes coincidía con la meta)
    const dirN = [road.nx, road.nz];
    // línea de mástiles paralela a la carretera, entre la pista y el aparcamiento
    for (let k = 0; k < flagSets.length; k++) {
      const t = -30 + k * 7;
      const x = fp[0] + road.dx * t + dirN[0] * 9 * (back < 0 ? 1 : -1);
      const z = fp[1] + road.dz * t + dirN[1] * 9 * (back < 0 ? 1 : -1);
      if (track.minDistance(x, z) < 2.5) continue;
      gMetal.cylinder(x, 0, z, 0.04, 6.5, 6, srgb(200, 200, 200), false, 0.03);
      const stripes = flagSets[k];
      const fw = 1.5, fh = 1.0, segs2 = 8;
      const rot = Math.atan2(road.dx, road.dz) + Math.PI / 2;
      const c = Math.cos(rot), s = Math.sin(rot);
      const phase = rand();
      const base = gFlags.count;
      for (let a = 0; a <= segs2; a++) for (let b = 0; b <= 3; b++) {
        const lx = (a / segs2) * fw, ly = 5.4 + (b / 3) * fh;
        const yy = b / 3;
        const col = srgb(...(stripes.length === 3 ? stripes[yy > 0.66 ? 0 : yy > 0.33 ? 1 : 2] : stripes[0]));
        // vértice en espacio local del mástil: modo 6 usa uv.x (distancia) y desplaza z local -> usamos mundo directamente
        gFlags.vert(x + lx * c, ly, z - lx * s, s, 0, c, lx, b / 3, col);
      }
      for (let a = 0; a < segs2; a++) for (let b = 0; b < 3; b++) {
        const i0f = base + a * 4 + b;
        gFlags.quad(i0f, i0f + 4, i0f + 5, i0f + 1);
      }
    }
  }

  // ---------- colinas lejanas ----------
  {
    const seg = 128, rings = [1500, 1900, 2400, 3200];
    const hAt = (a, r) => {
      const h = 20 + 35 * (0.5 + 0.5 * Math.sin(a * 3.0 + 1.3)) * (0.5 + 0.5 * Math.sin(a * 7.0 + 0.4)) + 18 * Math.sin(a * 13 + r * 0.001);
      return r === rings[0] || r === rings[3] ? 0 : Math.max(0, h * (r === rings[1] ? 0.7 : 1.0));
    };
    const base = gHills.count;
    for (let j = 0; j < rings.length; j++) for (let k = 0; k <= seg; k++) {
      const a = (k / seg) * Math.PI * 2, r = rings[j];
      const c = srgb(105 + 10 * Math.sin(a * 5), 112, 70);
      gHills.vert(Math.cos(a) * r, hAt(a, r), Math.sin(a) * r, 0, 1, 0, 0, 0, c);
    }
    for (let j = 0; j < rings.length - 1; j++) for (let k = 0; k < seg; k++) {
      const a = base + j * (seg + 1) + k, b = a + seg + 1;
      gHills.quad(a, b, b + 1, a + 1);
    }
  }

  for (const { b } of batches) drape(b);
  return { batches, colliders, boxes, MODE };
}

export function makeBannerCanvas() {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#1d3f9a';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const x of [470, 1578]) {
    g.font = 'italic 900 118px "Arial Black", Arial, sans-serif';
    g.fillText('Cáceres Kart', x, 112);
    g.font = '700 40px Arial, sans-serif';
    g.fillStyle = '#222'; g.fillText('CIRCUITO DE KARTING', x, 205); g.fillStyle = '#1d3f9a';
  }
  // bandera a cuadros en el centro
  const s = 22, x0 = 1024 - 4 * s, y0 = 128 - 3 * s;
  for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) {
    g.fillStyle = (x + y) & 1 ? '#111' : '#fff'; g.fillRect(x0 + x * s, y0 + y * s, s, s);
  }
  g.strokeStyle = '#1d3f9a'; g.lineWidth = 10; g.strokeRect(5, 5, c.width - 10, c.height - 10);
  return c;
}
