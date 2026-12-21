// WGSL del simulador

const common = /* wgsl */`
struct Frame {
  viewProj : mat4x4f,
  lightVP  : mat4x4f,
  invViewProj : mat4x4f,
  camPos   : vec4f,
  sunDir   : vec4f,   // xyz dirección HACIA el sol, w = tiempo
  sunCol   : vec4f,
  skyTop   : vec4f,
  skyHor   : vec4f,
  groundCol: vec4f,
  fog      : vec4f,   // x densidad, y altura, z texel sombra, w exposición
};
struct Obj {
  model : mat4x4f,
  tint  : vec4f,
  params: vec4f,      // x modo, y rugosidad, z metal, w alpha (dither)
};

fn hash2(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1, 0)), u.x),
             mix(hash2(i + vec2f(0, 1)), hash2(i + vec2f(1, 1)), u.x), u.y);
}
fn fbm(p0: vec2f) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2f(17.1, 9.7); a *= 0.5; }
  return s;
}
`;

export const sceneWGSL = common + /* wgsl */`
@group(0) @binding(0) var<uniform> F : Frame;
@group(0) @binding(1) var shadowMap : texture_depth_2d;
@group(0) @binding(2) var shadowSampler : sampler_comparison;
@group(0) @binding(3) var linSampler : sampler;
@group(1) @binding(0) var<uniform> O : Obj;
@group(2) @binding(0) var tBase : texture_2d<f32>;
@group(2) @binding(1) var tNrm : texture_2d<f32>;
@group(2) @binding(2) var tOrm : texture_2d<f32>;
@group(2) @binding(3) var tBase2 : texture_2d<f32>;
@group(2) @binding(4) var tOrm2 : texture_2d<f32>;

struct VSOut {
  @builtin(position) pos : vec4f,
  @location(0) wpos : vec3f,
  @location(1) nrm : vec3f,
  @location(2) uv : vec2f,
  @location(3) col : vec3f,
};

@vertex
fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) c: vec3f) -> VSOut {
  var lp = p;
  let mode = i32(O.params.x + 0.5);
  if (mode == 6) { // bandera ondeando: uv.x = distancia al mástil
    let t = F.sunDir.w;
    lp.z += sin(uv.x * 5.0 - t * 6.0 + c.x * 10.0) * 0.12 * uv.x;
  }
  let w = O.model * vec4f(lp, 1.0);
  var o : VSOut;
  o.pos = F.viewProj * w;
  o.wpos = w.xyz;
  o.nrm = normalize((O.model * vec4f(n, 0.0)).xyz);
  o.uv = uv;
  o.col = c;
  return o;
}

fn shadowAt(wp: vec3f, nrm: vec3f) -> f32 {
  let lp = F.lightVP * vec4f(wp + nrm * 0.04, 1.0);
  let uv = vec2f(lp.x * 0.5 + 0.5, 0.5 - lp.y * 0.5);
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || lp.z > 1.0) { return 1.0; }
  let tx = F.fog.z;
  var s = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      s += textureSampleCompareLevel(shadowMap, shadowSampler, uv + vec2f(f32(x), f32(y)) * tx, lp.z - 0.0012);
    }
  }
  return s / 9.0;
}

fn skyColor(dir: vec3f) -> vec3f {
  let h = clamp(dir.y, -1.0, 1.0);
  var c = mix(F.skyHor.rgb, F.skyTop.rgb, pow(max(h, 0.0), 0.55));
  if (h < 0.0) { c = mix(F.skyHor.rgb, F.groundCol.rgb, clamp(-h * 4.0, 0.0, 1.0)); }
  return c;
}

fn applyFog(c: vec3f, wp: vec3f) -> vec3f {
  let d = distance(wp, F.camPos.xyz);
  let f = 1.0 - exp(-d * F.fog.x);
  let dir = normalize(wp - F.camPos.xyz);
  return mix(c, skyColor(vec3f(dir.x, max(dir.y, 0.02), dir.z)), clamp(f, 0.0, 1.0));
}

fn tonemap(c: vec3f) -> vec3f {
  let x = c * F.fog.w;
  let a = 2.51; let b = 0.03; let cc = 2.43; let d = 0.59; let e = 0.14;
  let t = clamp((x * (a * x + b)) / (x * (cc * x + d) + e), vec3f(0.0), vec3f(1.0));
  return pow(t, vec3f(1.0 / 2.2));
}

// ---------- PBR ----------
const PI = 3.14159265;
const TILE = 2.0;          // metros por tile de las texturas horneadas

fn rot2(a: f32) -> mat2x2f { let c = cos(a); let s = sin(a); return mat2x2f(c, s, -s, c); }

// normal en espacio tangente (OpenGL) -> mundo para mapeo planar XZ rotado ang
fn planarNormal(t: vec3f, ang: f32, strength: f32) -> vec3f {
  let n = vec3f(t.xy * 2.0 - 1.0, max(t.z * 2.0 - 1.0, 0.05));
  let c = cos(ang); let s = sin(ang);
  let tx = vec2f(c, -s); let by = vec2f(s, c);
  let w = tx * n.x - by * n.y;
  return normalize(vec3f(w.x * strength, n.z, w.y * strength));
}

struct Surf { alb: vec3f, rough: f32, metal: f32, ao: f32, n: vec3f, nStr: f32 };

// muestreo con dos capas rotadas para romper la repetición
fn sampleLayered(tb: texture_2d<f32>, uv: vec2f, dx: vec2f, dy: vec2f, w: f32, ang: f32) -> vec4f {
  let r = rot2(ang);
  let a = textureSampleGrad(tb, linSampler, uv, dx, dy);
  let b = textureSampleGrad(tb, linSampler, r * uv + vec2f(0.37, 0.71), r * dx, r * dy);
  return mix(a, b, w);
}

fn ggx(alb: vec3f, rough: f32, metal: f32, ao: f32, N: vec3f, V: vec3f, L: vec3f, sh: f32) -> vec3f {
  let H = normalize(L + V);
  let nl = max(dot(N, L), 0.0); let nv = max(dot(N, V), 1e-3);
  let nh = max(dot(N, H), 0.0); let vh = max(dot(V, H), 0.0);
  let a = max(rough * rough, 0.002); let a2 = a * a;
  let dd = nh * nh * (a2 - 1.0) + 1.0;
  let D = a2 / (PI * dd * dd);
  let k = (rough + 1.0) * (rough + 1.0) / 8.0;
  let G = nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
  let F0 = mix(vec3f(0.04), alb, metal);
  let Fr = F0 + (1.0 - F0) * pow(1.0 - vh, 5.0);
  let spec = D * G * Fr / (4.0 * nl * nv + 1e-4);
  let diff = alb * (1.0 - metal) * (1.0 - Fr);
  let direct = (diff + spec * PI) * F.sunCol.rgb * nl * sh;
  // ambiente: hemisférico + reflejo del cielo
  let hemi = mix(F.groundCol.rgb * 0.9, F.skyTop.rgb * 1.1, N.y * 0.5 + 0.5);
  let R = reflect(-V, N);
  let Fa = F0 + (max(vec3f(1.0 - rough), F0) - F0) * pow(1.0 - nv, 5.0);
  let env = skyColor(vec3f(R.x, abs(R.y), R.z)) * Fa * (1.0 - rough * 0.85) * 0.6;
  return direct + (alb * (1.0 - metal) * hemi * 0.38 + env) * ao;
}

@fragment
fn fs(i: VSOut) -> @location(0) vec4f {
  let mode = i32(O.params.x + 0.5);
  let pbr = O.tint.w > 0.5;
  var base = i.col * O.tint.rgb;
  var rough = O.params.y;
  var metal = O.params.z;
  var ao = 1.0;
  var nrm = normalize(i.nrm);
  let xz = i.wpos.xz;
  // derivadas (en flujo uniforme) para muestrear con textureSampleGrad en cualquier rama
  let fwXZ = fwidth(xz);
  let uvW = xz / TILE;
  let dWx = dpdx(uvW); let dWy = dpdy(uvW);
  let dUx = dpdx(i.uv); let dUy = dpdy(i.uv);

  // dither (fantasma)
  if (O.params.w < 0.999) {
    let px = vec2i(i.pos.xy);
    let m = f32((px.x & 1) + 2 * (px.y & 1)) / 4.0 + 0.125;
    if (m > O.params.w) { discard; }
  }

  if (mode == 1 || mode == 8 || mode == 9) {
    base = textureSampleGrad(tBase, linSampler, i.uv, dUx, dUy).rgb * O.tint.rgb;
  } else if (mode == 2) { // ------------------- asfalto del circuito
    let W = i.col.x * 10.0; let uLine = i.col.y; let rubAmt = i.col.z;
    let u = i.uv.x; let v = i.uv.y;
    let lat = (u - 0.5) * W;
    let fw = max(length(fwXZ), 1e-4);
    let dMid = clamp(1.5 - fw * 8.0, 0.0, 1.0);
    let big = fbm(xz * 0.035);
    // goma: dos huellas + franja central difusa
    let dl = lat - (uLine - 0.5) * W;
    let tracks = exp(-pow((abs(dl) - 0.55) / 0.34, 2.0)) + 0.5 * exp(-pow(dl / 0.95, 2.0));
    let streak = 0.7 + 0.6 * vnoise(vec2f(v * 0.5, dl * 3.0));
    let rf = clamp(tracks * rubAmt * streak, 0.0, 1.0);
    // juntas / parches / grietas (macro)
    var macroM = 0.93 + 0.14 * big;
    let cr = abs(vnoise(xz * 1.3 + vec2f(41.0, 7.0)) - 0.5);
    macroM *= 1.0 - smoothstep(0.006, 0.0, cr) * 0.12 * dMid * step(0.55, fbm(xz * 0.07 + 11.0));
    if (pbr) {
      let wB = smoothstep(0.47, 0.53, fbm(xz * 0.13 + 5.0));
      let ang = 0.83;
      let alb = sampleLayered(tBase, uvW, dWx, dWy, wB, ang).rgb;
      let albR = sampleLayered(tBase2, uvW, dWx, dWy, wB, ang).rgb;
      let orm = sampleLayered(tOrm, uvW, dWx, dWy, wB, ang).rgb;
      let ormR = sampleLayered(tOrm2, uvW, dWx, dWy, wB, ang).rgb;
      let nA = textureSampleGrad(tNrm, linSampler, uvW, dWx, dWy).xyz;
      let r = rot2(ang);
      let nB = textureSampleGrad(tNrm, linSampler, r * uvW + vec2f(0.37, 0.71), r * dWx, r * dWy).xyz;
      let n0 = normalize(mix(planarNormal(nA, 0.0, 1.0), planarNormal(nB, ang, 1.0), wB));
      base = mix(alb, albR, rf) * macroM;
      let o = mix(orm, ormR, rf);
      ao = o.r; rough = o.g; metal = 0.0;
      nrm = n0;
    } else {
      var g = 0.11 * macroM;
      g *= 1.0 - rf * 0.42;
      base = vec3f(g);
      rough = mix(0.85, 0.65, rf);
    }
    // líneas blancas de borde (pintura gastada sobre el árido)
    let edge = min(u, 1.0 - u) * W;
    let paint = smoothstep(0.03, 0.045, edge) * (1.0 - smoothstep(0.15, 0.165, edge)) * (0.8 + 0.2 * vnoise(xz * 9.0));
    base = mix(base, vec3f(0.62, 0.62, 0.58) * (0.85 + 0.15 * vnoise(xz * 4.0)), paint);
    rough = mix(rough, 0.55, paint);
    nrm = normalize(mix(nrm, vec3f(0.0, 1.0, 0.0), paint * 0.6));
    // meta a cuadros
    if (v > 0.0 && v < 1.2) {
      let cq = (i32(floor(u * W / 0.4)) + i32(floor(v / 0.4))) & 1;
      base = mix(base, select(vec3f(0.012), vec3f(0.62), cq == 0), 0.9);
      rough = 0.55;
    }
  } else if (mode == 3) { // ------------------- césped
    let stripe = select(0.93, 1.07, fract((xz.x * 0.36 + xz.y * 0.93) / 9.0) < 0.5);
    let mowed = clamp((i.col.g / max(i.col.r, 0.001) - 1.25) * 2.0, 0.0, 1.0);
    let dry = smoothstep(0.55, 0.8, fbm(xz * 0.02 + 3.0));
    if (pbr) {
      let wB = smoothstep(0.47, 0.53, fbm(xz * 0.11 + 2.0));
      let t = sampleLayered(tBase, uvW, dWx, dWy, wB, 1.1).rgb;
      let o = sampleLayered(tOrm, uvW, dWx, dWy, wB, 1.1).rgb;
      let lum = dot(t, vec3f(0.3, 0.59, 0.11));
      // facility: textura tal cual; fuera: tono del campo modulado por la textura
      base = mix(i.col * (lum / 0.11), t, mowed * 0.85);
      base *= mix(1.0, stripe, mowed) * (0.85 + 0.3 * fbm(xz * 0.3));
      ao = o.r; rough = o.g;
      let nA = textureSampleGrad(tNrm, linSampler, uvW, dWx, dWy).xyz;
      nrm = planarNormal(nA, 0.0, 0.8);
    } else {
      let n = fbm(xz * 0.35) * 0.35 + vnoise(xz * 5.0) * 0.18 + 0.65;
      base = i.col * n * mix(1.0, stripe, mowed);
      rough = 0.95;
    }
    base = mix(base, base * vec3f(1.25, 1.05, 0.7), dry * 0.35);
  } else if (mode == 4) { // tierra
    base = i.col * (0.8 + 0.35 * fbm(xz * 1.3)) * (0.92 + 0.16 * vnoise(xz * 11.0));
    rough = 1.0;
  } else if (mode == 5) { // carretera EX-206
    let u = i.uv.x; let v = i.uv.y;
    var g = 0.075 * (0.85 + 0.25 * fbm(xz * 0.3)) * (0.9 + 0.2 * vnoise(xz * 15.0));
    base = vec3f(g);
    let du = abs(u - 0.5);
    if (du < 0.009 && fract(v / 14.0) < 0.35) { base = vec3f(0.7); }
    if (abs(du - 0.385) < 0.009) { base = vec3f(0.7); }
    if (du > 0.4) { base = vec3f(0.13, 0.12, 0.1) * (0.8 + 0.4 * vnoise(xz * 6.0)); }
    rough = 0.8;
  } else if (mode == 7) { // pianos
    let cuv = vec2f(i.uv.x, i.uv.y / TILE);
    if (pbr) {
      base = textureSampleGrad(tBase, linSampler, cuv, dUx, vec2f(dUy.x, dUy.y / TILE)).rgb;
      let o = textureSampleGrad(tOrm, linSampler, cuv, dUx, vec2f(dUy.x, dUy.y / TILE)).rgb;
      ao = o.r; rough = o.g;
    } else {
      let cq = i32(floor(i.uv.y / 1.0)) & 1;
      base = select(vec3f(0.75, 0.04, 0.03), vec3f(0.75, 0.75, 0.72), cq == 0);
      rough = 0.6;
    }
  }

  let L = normalize(F.sunDir.xyz);
  let V = normalize(F.camPos.xyz - i.wpos);
  if (!all(nrm == nrm)) { nrm = vec3f(0.0, 1.0, 0.0); }
  if (dot(nrm, V) < 0.0 && mode != 6 && mode != 2 && mode != 3) { nrm = -nrm; }
  if (mode == 6 && dot(nrm, L) < 0.0) { nrm = -nrm; }
  let sh = shadowAt(i.wpos, normalize(i.nrm));
  var c = ggx(base, clamp(rough, 0.04, 1.0), metal, ao, nrm, V, L, sh);
  // Soft grazing reflection from the fibres of suede and woven gloves.
  if (mode == 9) {
    let edge = pow(clamp(1.0 - dot(nrm, V), 0.0, 1.0), 3.0);
    c += (vec3f(0.048, 0.052, 0.062) + base * 0.14) * edge * (0.32 + 0.68 * sh);
  }
  if (mode == 8) { c = base * 0.87 + c * 0.13; }
  c = applyFog(c, i.wpos);
  return vec4f(tonemap(c), 1.0);
}

// ---------- cielo ----------
struct SkyOut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };
@vertex
fn skyVS(@builtin(vertex_index) vi: u32) -> SkyOut {
  let p = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  var o: SkyOut; o.pos = vec4f(p[vi], 0.0, 1.0); o.ndc = p[vi]; return o;
}
@fragment
fn skyFS(i: SkyOut) -> @location(0) vec4f {
  let a = F.invViewProj * vec4f(i.ndc, 0.0, 1.0);
  let b = F.invViewProj * vec4f(i.ndc, 1.0, 1.0);
  let dir = normalize(a.xyz / a.w - b.xyz / b.w);
  var c = skyColor(dir);
  let L = normalize(F.sunDir.xyz);
  let sd = max(dot(dir, L), 0.0);
  c += F.sunCol.rgb * (pow(sd, 900.0) * 6.0 + pow(sd, 12.0) * 0.12);
  // nubes altas
  if (dir.y > 0.0) {
    let uv = dir.xz / (dir.y + 0.08) * 1.6 + vec2f(F.sunDir.w * 0.004, 0.0);
    let cl = smoothstep(0.52, 0.85, fbm(uv));
    c = mix(c, vec3f(1.0, 0.99, 0.97) * (0.9 + 0.3 * sd), cl * 0.7 * smoothstep(0.0, 0.25, dir.y));
  }
  return vec4f(tonemap(c), 1.0);
}
`;

export const shadowWGSL = common + /* wgsl */`
@group(0) @binding(0) var<uniform> F : Frame;
@group(1) @binding(0) var<uniform> O : Obj;
@vertex
fn vs(@location(0) p: vec3f, @location(2) uv: vec2f, @location(3) c: vec3f) -> @builtin(position) vec4f {
  var lp = p;
  if (i32(O.params.x + 0.5) == 6) {
    lp.z += sin(uv.x * 5.0 - F.sunDir.w * 6.0 + c.x * 10.0) * 0.12 * uv.x;
  }
  return F.lightVP * (O.model * vec4f(lp, 1.0));
}
`;
