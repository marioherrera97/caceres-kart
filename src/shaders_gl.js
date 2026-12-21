// GLSL ES 3.0 (WebGL2) — traducción de shaders.js para navegadores sin WebGPU (iPhone < iOS 26, etc.)
// Convenciones: las matrices llegan igual que en WebGPU (Z invertida, z∈[0,1]); se remapean a z∈[-1,1] aquí.

const header = /* glsl */`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
layout(std140) uniform Frame {
  mat4 viewProj;
  mat4 lightVP;
  mat4 invViewProj;
  vec4 camPos;
  vec4 sunDir;   // xyz hacia el sol, w = tiempo
  vec4 sunCol;
  vec4 skyTop;
  vec4 skyHor;
  vec4 groundCol;
  vec4 fog;      // x densidad, y -, z texel sombra, w exposición
} F;
`;

const common = /* glsl */`
float hash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1, 0)), u.x),
             mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p0) {
  vec2 p = p0; float a = 0.5; float s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(17.1, 9.7); a *= 0.5; }
  return s;
}
vec3 skyColor(vec3 dir) {
  float h = clamp(dir.y, -1.0, 1.0);
  vec3 c = mix(F.skyHor.rgb, F.skyTop.rgb, pow(max(h, 0.0), 0.55));
  if (h < 0.0) { c = mix(F.skyHor.rgb, F.groundCol.rgb, clamp(-h * 4.0, 0.0, 1.0)); }
  return c;
}
vec3 tonemap(vec3 c) {
  vec3 x = c * F.fog.w;
  vec3 t = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3(0.0), vec3(1.0));
  return pow(t, vec3(1.0 / 2.2));
}
`;

export const sceneVS = header + /* glsl */`
uniform mat4 uModel;
uniform vec4 uTint;
uniform vec4 uParams;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
layout(location = 2) in vec2 aUV;
layout(location = 3) in vec3 aCol;
out vec3 vWpos; out vec3 vNrm; out vec2 vUV; out vec3 vCol;
void main() {
  vec3 lp = aPos;
  int mode = int(uParams.x + 0.5);
  if (mode == 6) { lp.z += sin(aUV.x * 5.0 - F.sunDir.w * 6.0 + aCol.x * 10.0) * 0.12 * aUV.x; }
  vec4 w = uModel * vec4(lp, 1.0);
  vec4 c = F.viewProj * w;
  c.z = c.w - 2.0 * c.z;            // Z invertida [0,1] (1 = cerca) -> [-1,1] (-1 = cerca)
  gl_Position = c;
  vWpos = w.xyz;
  vNrm = normalize((uModel * vec4(aNrm, 0.0)).xyz);
  vUV = aUV; vCol = aCol;
}
`;

export const sceneFS = header + common + /* glsl */`
uniform mat4 uModel;
uniform vec4 uTint;
uniform vec4 uParams;
uniform sampler2DShadow shadowMap;
uniform sampler2D tBase, tNrm, tOrm, tBase2, tOrm2;
in vec3 vWpos; in vec3 vNrm; in vec2 vUV; in vec3 vCol;
out vec4 outColor;

const float PI = 3.14159265;
const float TILE = 2.0;

float shadowAt(vec3 wp, vec3 nrm) {
  vec4 lp = F.lightVP * vec4(wp + nrm * 0.04, 1.0);
  vec2 uv = vec2(lp.x * 0.5 + 0.5, lp.y * 0.5 + 0.5);   // en GL la fila 0 del mapa es y = -1
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || lp.z > 1.0) { return 1.0; }
  float tx = F.fog.z;
  float s = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      s += texture(shadowMap, vec3(uv + vec2(float(x), float(y)) * tx, lp.z - 0.0012));
    }
  }
  return s / 9.0;
}

vec3 applyFog(vec3 c, vec3 wp) {
  float d = distance(wp, F.camPos.xyz);
  float f = 1.0 - exp(-d * F.fog.x);
  vec3 dir = normalize(wp - F.camPos.xyz);
  return mix(c, skyColor(vec3(dir.x, max(dir.y, 0.02), dir.z)), clamp(f, 0.0, 1.0));
}

mat2 rot2(float a) { float c = cos(a); float s = sin(a); return mat2(c, s, -s, c); }

vec3 planarNormal(vec3 t, float ang, float strength) {
  vec3 n = vec3(t.xy * 2.0 - 1.0, max(t.z * 2.0 - 1.0, 0.05));
  float c = cos(ang); float s = sin(ang);
  vec2 tx = vec2(c, -s); vec2 by = vec2(s, c);
  vec2 w = tx * n.x - by * n.y;
  return normalize(vec3(w.x * strength, n.z, w.y * strength));
}

vec4 sampleLayered(sampler2D tb, vec2 uv, vec2 dx, vec2 dy, float w, float ang) {
  mat2 r = rot2(ang);
  vec4 a = textureGrad(tb, uv, dx, dy);
  vec4 b = textureGrad(tb, r * uv + vec2(0.37, 0.71), r * dx, r * dy);
  return mix(a, b, w);
}

vec3 ggx(vec3 alb, float rough, float metal, float ao, vec3 N, vec3 V, vec3 L, float sh) {
  vec3 H = normalize(L + V);
  float nl = max(dot(N, L), 0.0); float nv = max(dot(N, V), 1e-3);
  float nh = max(dot(N, H), 0.0); float vh = max(dot(V, H), 0.0);
  float a = max(rough * rough, 0.002); float a2 = a * a;
  float dd = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
  vec3 F0 = mix(vec3(0.04), alb, metal);
  vec3 Fr = F0 + (1.0 - F0) * pow(1.0 - vh, 5.0);
  vec3 spec = D * G * Fr / (4.0 * nl * nv + 1e-4);
  vec3 diff = alb * (1.0 - metal) * (1.0 - Fr);
  vec3 direct = (diff + spec * PI) * F.sunCol.rgb * nl * sh;
  vec3 hemi = mix(F.groundCol.rgb * 0.9, F.skyTop.rgb * 1.1, N.y * 0.5 + 0.5);
  vec3 R = reflect(-V, N);
  vec3 Fa = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - nv, 5.0);
  vec3 env = skyColor(vec3(R.x, abs(R.y), R.z)) * Fa * (1.0 - rough * 0.85) * 0.6;
  return direct + (alb * (1.0 - metal) * hemi * 0.38 + env) * ao;
}

void main() {
  int mode = int(uParams.x + 0.5);
  bool pbr = uTint.w > 0.5;
  vec3 base = vCol * uTint.rgb;
  float rough = uParams.y;
  float metal = uParams.z;
  float ao = 1.0;
  vec3 nrm = normalize(vNrm);
  vec2 xz = vWpos.xz;
  vec2 fwXZ = fwidth(xz);
  vec2 uvW = xz / TILE;
  vec2 dWx = dFdx(uvW); vec2 dWy = dFdy(uvW);
  vec2 dUx = dFdx(vUV); vec2 dUy = dFdy(vUV);

  if (uParams.w < 0.999) { // dither (fantasma)
    ivec2 px = ivec2(gl_FragCoord.xy);
    float m = float((px.x & 1) + 2 * (px.y & 1)) / 4.0 + 0.125;
    if (m > uParams.w) { discard; }
  }

  if (mode == 1 || mode == 8 || mode == 9) {
    base = textureGrad(tBase, vUV, dUx, dUy).rgb * uTint.rgb;
  } else if (mode == 2) { // asfalto
    float W = vCol.x * 10.0; float uLine = vCol.y; float rubAmt = vCol.z;
    float u = vUV.x; float v = vUV.y;
    float lat = (u - 0.5) * W;
    float fw = max(length(fwXZ), 1e-4);
    float dMid = clamp(1.5 - fw * 8.0, 0.0, 1.0);
    float big = fbm(xz * 0.035);
    float dl = lat - (uLine - 0.5) * W;
    float tracksA = exp(-pow((abs(dl) - 0.55) / 0.34, 2.0)) + 0.5 * exp(-pow(dl / 0.95, 2.0));
    float streak = 0.7 + 0.6 * vnoise(vec2(v * 0.5, dl * 3.0));
    float rf = clamp(tracksA * rubAmt * streak, 0.0, 1.0);
    float macroM = 0.93 + 0.14 * big;
    float cr = abs(vnoise(xz * 1.3 + vec2(41.0, 7.0)) - 0.5);
    macroM *= 1.0 - smoothstep(0.006, 0.0, cr) * 0.12 * dMid * step(0.55, fbm(xz * 0.07 + 11.0));
    if (pbr) {
      float wB = smoothstep(0.47, 0.53, fbm(xz * 0.13 + 5.0));
      float ang = 0.83;
      vec3 alb = sampleLayered(tBase, uvW, dWx, dWy, wB, ang).rgb;
      vec3 albR = sampleLayered(tBase2, uvW, dWx, dWy, wB, ang).rgb;
      vec3 orm = sampleLayered(tOrm, uvW, dWx, dWy, wB, ang).rgb;
      vec3 ormR = sampleLayered(tOrm2, uvW, dWx, dWy, wB, ang).rgb;
      vec3 nA = textureGrad(tNrm, uvW, dWx, dWy).xyz;
      mat2 r = rot2(ang);
      vec3 nB = textureGrad(tNrm, r * uvW + vec2(0.37, 0.71), r * dWx, r * dWy).xyz;
      vec3 n0 = normalize(mix(planarNormal(nA, 0.0, 1.0), planarNormal(nB, ang, 1.0), wB));
      base = mix(alb, albR, rf) * macroM;
      vec3 o = mix(orm, ormR, rf);
      ao = o.r; rough = o.g; metal = 0.0;
      nrm = n0;
    } else {
      float g = 0.11 * macroM;
      g *= 1.0 - rf * 0.42;
      base = vec3(g);
      rough = mix(0.85, 0.65, rf);
    }
    float edgeD = min(u, 1.0 - u) * W;
    float paint = smoothstep(0.03, 0.045, edgeD) * (1.0 - smoothstep(0.15, 0.165, edgeD)) * (0.8 + 0.2 * vnoise(xz * 9.0));
    base = mix(base, vec3(0.62, 0.62, 0.58) * (0.85 + 0.15 * vnoise(xz * 4.0)), paint);
    rough = mix(rough, 0.55, paint);
    nrm = normalize(mix(nrm, vec3(0.0, 1.0, 0.0), paint * 0.6));
    if (v > 0.0 && v < 1.2) { // meta a cuadros
      int cq = (int(floor(u * W / 0.4)) + int(floor(v / 0.4))) & 1;
      base = mix(base, cq == 0 ? vec3(0.62) : vec3(0.012), 0.9);
      rough = 0.55;
    }
  } else if (mode == 3) { // césped
    float stripe = fract((xz.x * 0.36 + xz.y * 0.93) / 9.0) < 0.5 ? 1.07 : 0.93;
    float mowed = clamp((vCol.g / max(vCol.r, 0.001) - 1.25) * 2.0, 0.0, 1.0);
    float dry = smoothstep(0.55, 0.8, fbm(xz * 0.02 + 3.0));
    if (pbr) {
      float wB = smoothstep(0.47, 0.53, fbm(xz * 0.11 + 2.0));
      vec3 t = sampleLayered(tBase, uvW, dWx, dWy, wB, 1.1).rgb;
      vec3 o = sampleLayered(tOrm, uvW, dWx, dWy, wB, 1.1).rgb;
      float lum = dot(t, vec3(0.3, 0.59, 0.11));
      base = mix(vCol * (lum / 0.11), t, mowed * 0.85);
      base *= mix(1.0, stripe, mowed) * (0.85 + 0.3 * fbm(xz * 0.3));
      ao = o.r; rough = o.g;
      vec3 nA = textureGrad(tNrm, uvW, dWx, dWy).xyz;
      nrm = planarNormal(nA, 0.0, 0.8);
    } else {
      float n = fbm(xz * 0.35) * 0.35 + vnoise(xz * 5.0) * 0.18 + 0.65;
      base = vCol * n * mix(1.0, stripe, mowed);
      rough = 0.95;
    }
    base = mix(base, base * vec3(1.25, 1.05, 0.7), dry * 0.35);
  } else if (mode == 4) { // tierra
    base = vCol * (0.8 + 0.35 * fbm(xz * 1.3)) * (0.92 + 0.16 * vnoise(xz * 11.0));
    rough = 1.0;
  } else if (mode == 5) { // carretera EX-206
    float u = vUV.x; float v = vUV.y;
    float g = 0.075 * (0.85 + 0.25 * fbm(xz * 0.3)) * (0.9 + 0.2 * vnoise(xz * 15.0));
    base = vec3(g);
    float du = abs(u - 0.5);
    if (du < 0.009 && fract(v / 14.0) < 0.35) { base = vec3(0.7); }
    if (abs(du - 0.385) < 0.009) { base = vec3(0.7); }
    if (du > 0.4) { base = vec3(0.13, 0.12, 0.1) * (0.8 + 0.4 * vnoise(xz * 6.0)); }
    rough = 0.8;
  } else if (mode == 7) { // pianos
    vec2 cuv = vec2(vUV.x, vUV.y / TILE);
    if (pbr) {
      base = textureGrad(tBase, cuv, dUx, vec2(dUy.x, dUy.y / TILE)).rgb;
      vec3 o = textureGrad(tOrm, cuv, dUx, vec2(dUy.x, dUy.y / TILE)).rgb;
      ao = o.r; rough = o.g;
    } else {
      int cq = int(floor(vUV.y)) & 1;
      base = cq == 0 ? vec3(0.75, 0.75, 0.72) : vec3(0.75, 0.04, 0.03);
      rough = 0.6;
    }
  }

  vec3 L = normalize(F.sunDir.xyz);
  vec3 V = normalize(F.camPos.xyz - vWpos);
  if (any(isnan(nrm))) { nrm = vec3(0.0, 1.0, 0.0); }
  if (dot(nrm, V) < 0.0 && mode != 6 && mode != 2 && mode != 3) { nrm = -nrm; }
  if (mode == 6 && dot(nrm, L) < 0.0) { nrm = -nrm; }
  float sh = shadowAt(vWpos, normalize(vNrm));
  vec3 c = ggx(base, clamp(rough, 0.04, 1.0), metal, ao, nrm, V, L, sh);
  // Soft grazing reflection from the fibres of suede and woven gloves.
  if (mode == 9) {
    float edge = pow(clamp(1.0 - dot(nrm, V), 0.0, 1.0), 3.0);
    c += (vec3(0.048, 0.052, 0.062) + base * 0.14) * edge * (0.32 + 0.68 * sh);
  }
  if (mode == 8) { c = base * 0.87 + c * 0.13; }
  c = applyFog(c, vWpos);
  outColor = vec4(tonemap(c), 1.0);
}
`;

export const skyVS = header + /* glsl */`
out vec2 vNdc;
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  vNdc = p;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

export const skyFS = header + common + /* glsl */`
in vec2 vNdc;
out vec4 outColor;
void main() {
  vec4 a = F.invViewProj * vec4(vNdc, 0.0, 1.0);
  vec4 b = F.invViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(a.xyz / a.w - b.xyz / b.w);
  vec3 c = skyColor(dir);
  vec3 L = normalize(F.sunDir.xyz);
  float sd = max(dot(dir, L), 0.0);
  c += F.sunCol.rgb * (pow(sd, 900.0) * 6.0 + pow(sd, 12.0) * 0.12);
  if (dir.y > 0.0) {
    vec2 uv = dir.xz / (dir.y + 0.08) * 1.6 + vec2(F.sunDir.w * 0.004, 0.0);
    float cl = smoothstep(0.52, 0.85, fbm(uv));
    c = mix(c, vec3(1.0, 0.99, 0.97) * (0.9 + 0.3 * sd), cl * 0.7 * smoothstep(0.0, 0.25, dir.y));
  }
  outColor = vec4(tonemap(c), 1.0);
}
`;

export const shadowVS = header + /* glsl */`
uniform mat4 uModel;
uniform vec4 uParams;
layout(location = 0) in vec3 aPos;
layout(location = 2) in vec2 aUV;
layout(location = 3) in vec3 aCol;
void main() {
  vec3 lp = aPos;
  if (int(uParams.x + 0.5) == 6) { lp.z += sin(aUV.x * 5.0 - F.sunDir.w * 6.0 + aCol.x * 10.0) * 0.12 * aUV.x; }
  vec4 c = F.lightVP * (uModel * vec4(lp, 1.0));
  c.z = 2.0 * c.z - c.w;            // z∈[0,1] -> [-1,1]; la profundidad guardada vuelve a ser z∈[0,1]
  gl_Position = c;
}
`;

export const shadowFS = /* glsl */`#version 300 es
precision mediump float;
void main() {}
`;
