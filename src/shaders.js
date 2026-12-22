// GLSL ES 3.00 del simulador. Un programa por familia de material, para que en el móvil cada píxel
// ejecute solo lo suyo. Matrices con Z invertida [0,1], remapeadas a [-1,1] en el vértice.

const frame = /* glsl */`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2DShadow;
precision highp sampler2D;
layout(std140) uniform Frame {
  mat4 viewProj;
  mat4 lightVP;
  mat4 invViewProj;
  vec4 camPos;    // w = velocidad del jugador (m/s)
  vec4 sunDir;    // w = tiempo
  vec4 sunCol;    // w = media anchura del mapa de sombras (m)
  vec4 skyAmb;
  vec4 groundAmb;
  vec4 fog;       // x densidad, y semilado de la ortofoto cercana, z texel de sombra, w exposición
  vec4 misc;      // x lado del césped 3D, y su mitad, zw centro de las sombras (el centro del césped va en skyAmb.w y groundAmb.w)
} F;
uniform mat4 uModel;
uniform vec4 uTint;    // rgb tinte, w alfa
uniform vec4 uParams;  // x modo, y rugosidad, z metal, w acento (rivales)
uniform vec4 uAccent;
uniform sampler2DShadow shadowMap;
uniform sampler2D tBase, tNrm, tOrm, tBase2, tOrm2;
uniform sampler2D tSky, tNoise, tOrtho, tWide, tSdf, tHeight;
const float PI = 3.14159265;
`;

const light = /* glsl */`
vec3 skyTex(vec3 d, float lod) {
  float el = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(atan(d.z, d.x) / (2.0 * PI), clamp((PI * 0.5 - el) / radians(93.0), 0.001, 0.985));
  return textureLod(tSky, uv, lod).rgb * 2.9;
}
vec3 tonemap(vec3 c) {
  vec3 x = c * F.fog.w;
  x = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  return pow(x, vec3(1.0 / 2.2));
}
float shadowAt(vec3 wp, vec3 n) {
  vec2 q = abs(wp.xz - F.misc.zw) / F.sunCol.w;
  float edge = smoothstep(1.0, 0.8, max(q.x, q.y));
  if (edge <= 0.0) return 1.0;
  vec4 lp = F.lightVP * vec4(wp + n * 0.05, 1.0);
  vec3 p = vec3(lp.xy * 0.5 + 0.5, lp.z - 0.0009);
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0) return 1.0;
  float t = F.fog.z, s = texture(shadowMap, p) * 0.28;
  s += texture(shadowMap, p + vec3(1.1 * t, 0.45 * t, 0.0)) * 0.18; s += texture(shadowMap, p + vec3(-0.45 * t, 1.1 * t, 0.0)) * 0.18;
  s += texture(shadowMap, p + vec3(-1.1 * t, -0.45 * t, 0.0)) * 0.18; s += texture(shadowMap, p + vec3(0.45 * t, -1.1 * t, 0.0)) * 0.18;
  return mix(1.0, s, edge);
}
vec3 fogged(vec3 c, vec3 wp) {
  vec3 d = wp - F.camPos.xyz; float l = length(d); d /= l;
  float f = 1.0 - exp(-l * F.fog.x);
  return mix(c, skyTex(vec3(d.x, max(d.y, 0.035), d.z), 5.0) * vec3(0.92, 0.98, 1.06), f);
}
vec3 shade(vec3 alb, float rough, float metal, float ao, vec3 N, vec3 V, float sh, float envK) {
  vec3 L = F.sunDir.xyz, H = normalize(L + V);
  float nl = max(dot(N, L), 0.0), nv = max(dot(N, V), 1e-3), nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0);
  float a = max(rough * rough, 0.003), a2 = a * a, dd = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd), k = (rough + 1.0) * (rough + 1.0) / 8.0;
  float G = nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
  vec3 F0 = mix(vec3(0.04), alb, metal), Fr = F0 + (1.0 - F0) * pow(1.0 - vh, 5.0);
  vec3 spec = min(D * G * Fr / (4.0 * nl * nv + 1e-4) * PI, vec3(12.0)), dif = alb * (1.0 - metal);
  vec3 amb = mix(F.groundAmb.rgb, F.skyAmb.rgb, N.y * 0.5 + 0.5);
  vec3 c = (dif * (1.0 - Fr) + spec) * F.sunCol.rgb * nl * sh + dif * amb * ao;
  if (envK > 0.0) {
    vec3 R = reflect(-V, N), Fa = F0 + (max(vec3(1.0 - rough), F0) - F0) * pow(1.0 - nv, 5.0);
    vec3 e = R.y > 0.0 ? skyTex(R, rough * 7.0) : F.groundAmb.rgb;
    c += e * Fa * envK * ao * (0.45 + 0.55 * sh);
  }
  return c;
}
`;

const vsOut = /* glsl */`
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNrm;
layout(location = 2) in vec2 aUV;
layout(location = 3) in vec3 aCol;
out vec3 vW; out vec3 vN; out vec2 vUV; out vec3 vC;
void emit(vec3 w) { vec4 c = F.viewProj * vec4(w, 1.0); c.z = c.w - 2.0 * c.z; gl_Position = c; vW = w; }
`;

export const staticVS = frame + vsOut + /* glsl */`
void main() { emit(aPos); vN = aNrm; vUV = aUV; vC = aCol; }
`;

// objetos con matriz (karts, coches) y banderas (modo 6)
export const objectVS = frame + vsOut + /* glsl */`
void main() {
  vec3 p = aPos;
  if (uParams.x > 5.5 && uParams.x < 6.5) {
    float a = aUV.x, t = F.sunDir.w;
    p += aNrm * (sin(a * 4.2 - t * 7.0 + aPos.x) * 0.16 + sin(a * 7.7 - t * 10.0) * 0.05) * a; p.y -= a * a * 0.10;
  }
  vec4 w = uModel * vec4(p, 1.0);
  emit(w.xyz); vN = (uModel * vec4(aNrm, 0.0)).xyz; vUV = aUV; vC = aCol;
}
`;

const inputs = /* glsl */`
in vec3 vW; in vec3 vN; in vec2 vUV; in vec3 vC;
out vec4 outColor;
`;

// ---------- suelo y asfalto: comparten el color real de la ortofoto ----------
export const groundFS = (asphalt) => frame + light + inputs + /* glsl */`
vec3 planar(vec3 t, float k) { vec3 n = t * 2.0 - 1.0; return normalize(vec3(n.x * k, max(n.z, 0.1), -n.y * k)); }
const vec3 LUM = vec3(0.3, 0.59, 0.11);

vec3 orthoCol(vec2 xz, float bias, out float nearK) {
  float H = F.fog.y; vec2 a = abs(xz);
  nearK = smoothstep(H - 1.0, H - 12.0, max(a.x, a.y));
  vec3 n = texture(tOrtho, xz / (2.0 * H) + 0.5, bias).rgb, w = texture(tWide, xz / 2000.0 + 0.5, bias).rgb;
  vec3 c = mix(w, n, nearK);
  float out_ = smoothstep(930.0, 990.0, max(a.x, a.y));
  return 0.56 * mix(c, vec3(0.27, 0.19, 0.115) * (0.75 + 0.5 * texture(tNoise, xz / 1400.0).r), out_);
}
vec3 ground(vec2 xz, float dist, out vec3 N, out float rough) {
  float nk; vec3 o = orthoCol(xz, 0.0, nk);
  vec4 n1 = texture(tNoise, xz / 21.0), n2 = texture(tNoise, xz / 3.7);
  vec2 uv = xz / 2.0;
  vec3 g = mix(texture(tBase, uv).rgb, texture(tBase, vec2(uv.y, -uv.x) * 0.83 + 0.37).rgb, smoothstep(0.42, 0.58, n1.g));
  float lum = dot(o, LUM), mx = max(o.r, max(o.g, o.b)), sat = (mx - min(o.r, min(o.g, o.b))) / max(mx, 0.01);
  // caminos y zonas peladas: claros y con poca hierba
  float bare = smoothstep(0.155, 0.23, lum) * nk, green = smoothstep(-0.007, 0.014, o.g - o.r);
  float near = smoothstep(75.0, 6.0, dist);
  float d = dot(g, LUM) / 0.090;                       // detalle de briznas, media 1
  float grain = 0.72 + 0.56 * n2.b;
  vec3 c = o * mix(mix(1.0, d, 0.82), grain, bare);
  c *= 1.0 + (n2.g - 0.5) * 0.55 * near + (n1.r - 0.5) * 0.3;
  // el borde de la pista está regado y segado: más verde que el campo de alrededor
  float sd = (texture(tSdf, xz / (2.0 * F.fog.y) + 0.5).r * 255.0 - 128.0) / 12.0, lawn = nk * (1.0 - bare) * smoothstep(10.0, 5.0, sd + n1.g * 5.0 - 2.5);
  green = max(green, lawn * (0.35 + 0.65 * smoothstep(0.35, 0.6, n1.r * 0.5 + n1.b * 0.5)));
  c = mix(c, vec3(0.062, 0.092, 0.024) * (0.55 + 0.45 * d) * (0.8 + 0.4 * n2.g), lawn * 0.55);
  vec3 fresh = vec3(0.105, 0.165, 0.040), dry = vec3(0.40, 0.29, 0.13);
  c = mix(c, c * mix(dry, fresh, green) / dot(mix(dry, fresh, green), LUM) * 1.0, 0.42 * (1.0 - bare) * near);
  N = mix(vN, planar(texture(tNrm, uv).xyz, 0.9), 0.75 * near * (1.0 - bare * 0.6)); N = normalize(N + (normalize(vN) - vec3(0.0, 1.0, 0.0)));
  rough = 0.95;
  return c * 1.06;
}
void main() {
  vec2 xz = vW.xz; vec3 V = F.camPos.xyz - vW; float dist = length(V); V /= dist;
  vec3 N; float rough, ao = 1.0;
` + (asphalt ? /* glsl */`
  float lat = vUV.x, v = vUV.y, hw = vC.x * 10.0, line = (vC.y - 0.5) * 10.0, curb = fract(vC.z * 0.999) , edge = hw - abs(lat);
  vec4 n1 = texture(tNoise, xz / 17.0), n2 = texture(tNoise, xz / 2.3), n3 = texture(tNoise, xz / 7.0 + 0.3);
  vec2 uv = xz / 2.0, uv2 = mat2(0.673, 0.739, -0.739, 0.673) * uv + vec2(0.37, 0.71);
  float wB = smoothstep(0.42, 0.58, n1.g);
  float nk; vec3 o = orthoCol(xz, 1.6, nk);
  vec3 a = mix(texture(tBase, uv).rgb, texture(tBase, uv2).rgb, wB);
  float det = dot(a, LUM) / 0.174;
  float near = smoothstep(60.0, 4.0, dist), px = max(fwidth(lat), fwidth(v) * 0.3);
  // el árido que se ve en las fotos: gris cálido con piedrecita clara
  vec3 c = o * mix(1.0, det, 0.85);
  float grit = n2.b; c *= 0.93 + 0.14 * grit; c += vec3(0.035, 0.032, 0.026) * smoothstep(0.74, 0.92, texture(tNoise, xz / 0.9).b) * near;
  // goma en la trazada (además de la que ya trae la ortofoto)
  float dl = lat - line, tr = exp(-pow((abs(dl) - 0.55) / 0.30, 2.0)) + 0.45 * exp(-pow(dl / 1.0, 2.0));
  float rub = clamp(tr * (0.55 + 0.75 * texture(tNoise, vec2(v / 46.0, dl / 3.1)).g), 0.0, 1.0) * 0.42;
  c *= mix(vec3(1.0), vec3(0.62, 0.61, 0.62), rub);
  // grietas, junta central del extendido y parches
  float old = smoothstep(0.50, 0.66, n1.r);
  float cr = smoothstep(0.22, 0.02, texture(tNoise, xz / 31.0 + n3.rg * 0.012).a) * (0.35 + 0.65 * old);
  float j = abs(lat + (n3.r - 0.5) * 0.7 + (n2.g - 0.5) * 0.05 - 0.2);
  cr = max(cr, smoothstep(0.022 + px, 0.006, j) * smoothstep(0.35, 0.6, texture(tNoise, vec2(v / 90.0, 0.31)).g + 0.12));
  c *= 1.0 - 0.62 * cr * smoothstep(0.05, 0.012, px) - 0.10 * cr;
  rough = mix(texture(tOrm, uv).g, 0.62, rub * 0.8) ;
  N = normalize(planar(texture(tNrm, uv).xyz, 0.75 * near + 0.05) + (normalize(vN) - vec3(0.0, 1.0, 0.0)));
  // pintura: líneas de borde, meta a cuadros y cajones de salida
  float wear = smoothstep(0.18, 0.5, n2.g + n2.b * 0.35 + 0.10);
  float pw = px * 0.7;
  float paint = smoothstep(0.02 - pw, 0.02 + pw, edge) * (1.0 - smoothstep(0.125 - pw, 0.125 + pw, edge)) * (1.0 - curb);
  float m = 0.0;
  if (v > -0.05 && v < 1.4 && edge > 0.12) {
    float sq = 0.42; vec2 q = vec2(lat, v) / sq;
    if (v > 0.0 && v < 2.0 * sq) m = mod(floor(q.x) + floor(q.y), 2.0);
    m = max(m, step(1.08, v) * step(v, 1.2));
  }
  if (v < -2.0 && v > -34.0) { // parrilla de tres en tres, como en la recta de verdad
    float row = floor((-v - 2.0) / 4.0), vv = -v - 2.0 - row * 4.0, col = floor((lat + 3.0) / 2.0), x = lat + 3.0 - col * 2.0, off = mod(col, 2.0) * 1.6;
    float f = abs(vv - 0.5 - off);
    if (col >= 0.0 && col < 3.0 && x > 0.25 && x < 1.75) m = max(m, step(f, 0.045) + step(abs(abs(x - 1.0) - 0.72), 0.04) * step(vv - 0.5 - off, 0.4) * step(0.0, vv - 0.5 - off));
  }
  paint = max(paint, min(m, 1.0)) * (0.35 + 0.65 * wear);
  c = mix(c, vec3(0.50, 0.50, 0.48) * (0.8 + 0.25 * det), paint * 0.92); rough = mix(rough, 0.6, paint);
  // borde de hormigón gastado en las curvas y transición irregular al terreno
  float oe = -edge;
  float con = curb * smoothstep(-0.05, 0.02, oe);
  if (con > 0.0) { vec3 cc = vec3(0.30, 0.265, 0.22) * (0.72 + 0.5 * n2.g) * (0.85 + 0.3 * grit); cc *= 1.0 - 0.45 * smoothstep(0.46, 0.5, abs(fract(v / 0.57) - 0.5)); c = mix(c, cc, con); rough = 0.85; }
  float lim = mix(0.05, 0.50, curb) + (n2.g - 0.5) * 0.22 + (n3.g - 0.5) * 0.2;
  float gk = smoothstep(lim - 0.03 - px, lim + 0.05 + px, oe);
  if (gk > 0.0) { vec3 Ng; float rg; vec3 gc = ground(xz, dist, Ng, rg); gc *= 1.0 - 0.35 * smoothstep(0.35, 0.0, oe - lim); c = mix(c, gc, gk); N = normalize(mix(N, Ng, gk)); rough = mix(rough, rg, gk); }
  float env = 0.55 * (1.0 - gk);
` : /* glsl */`
  vec3 c = ground(xz, dist, N, rough); float env = 0.0;
`) + /* glsl */`
  float sh = shadowAt(vW, vec3(0.0, 1.0, 0.0));
  c = shade(c, clamp(rough, 0.3, 1.0), 0.0, ao, N, V, sh, env);
  outColor = vec4(tonemap(fogged(c, vW)), 1.0);
}
`;

// ---------- objetos: karts, neumáticos, edificios, vallas de color ----------
// modos: 0 color de vértice · 1 textura · 6 bandera · 8 pantalla · 9 tejido · 10 neumático pintado · 11 fachada · 12 tejado · 13 horizonte
export const objectFS = frame + light + inputs + /* glsl */`
void main() {
  int mode = int(uParams.x + 0.5);
  if (uTint.w < 0.999) { ivec2 q = ivec2(gl_FragCoord.xy); if (float((q.x & 1) + 2 * ((q.x + q.y) & 1)) / 4.0 + 0.125 > uTint.w) discard; }
  vec3 V = F.camPos.xyz - vW; float dist = length(V); V /= dist;
  vec3 N = normalize(vN); if (dot(N, V) < 0.0) N = -N;
  vec3 c = vC; float rough = uParams.y, metal = uParams.z, ao = 1.0, env = 1.0;
  if (mode == 1 || mode == 8 || mode == 9) c = texture(tBase, vUV).rgb;
  if (uParams.w > 0.5) { // decoración de cada rival: cambia el rojo y el azul del kart por los suyos
    float mx = max(c.r, max(c.g, c.b)), l = mx;
    float red = smoothstep(0.25, 0.6, (c.r - max(c.g, c.b)) / max(mx, 0.02)) * step(0.02, mx), blu = smoothstep(0.2, 0.55, (c.b - c.r) / max(mx, 0.01)) * step(0.004, mx);
    c = mix(c, uAccent.rgb * l * 1.25, red); c = mix(c, uTint.rgb * (0.12 + l * 1.4), blu * (1.0 - red));
  } else c *= uTint.rgb;
  if (mode == 10) {
    vec4 n = texture(tNoise, vec2(vUV.x * 0.7, vW.y * 0.9) + vW.xz * 0.11);
    float q = fract(vUV.y), side = step(vN.y, 0.45);                     // q recorre cada neumático de abajo arriba
    c *= 0.78 + 0.45 * n.g; c = mix(c, vec3(0.028), smoothstep(0.62, 0.76, n.r + n.b * 0.10) * 0.5); c = mix(c, vec3(0.16, 0.125, 0.085), smoothstep(0.5, 0.0, vUV.y) * 0.45);
    float gr = smoothstep(0.42, 0.5, abs(fract(vUV.x * 26.0 + step(0.5, q) * 0.5) - 0.5)) * smoothstep(0.30, 0.22, abs(q - 0.5)) * smoothstep(14.0, 4.0, dist); // dibujo gastado
    N = normalize(N + vec3(0.0, side * 1.5 * pow(abs(q - 0.5) * 2.0, 3.0) * sign(q - 0.5), 0.0));
    ao = vUV.y < -0.5 ? 0.12 : mix(1.0, smoothstep(0.0, 0.16, min(q, 1.0 - q)) * 0.88 + 0.12, side) * (1.0 - 0.45 * gr) * mix(0.6, 1.0, smoothstep(0.0, 0.6, vUV.y)); c *= mix(0.45, 1.0, ao); env = 0.3; rough = 0.62;
  } else if (mode == 11) { // fachada encalada: zócalo, ventanas y persianas
    vec4 n = texture(tNoise, vec2(vUV.x, vUV.y) * 0.13);
    c *= 0.86 + 0.24 * n.g; float y = vUV.y, x = vUV.x;
    c = mix(c, vec3(0.30, 0.26, 0.22), smoothstep(0.62, 0.58, y) * 0.8);
    float k = floor(x / 3.4), fx = fract(x / 3.4) * 3.4; float r = texture(tNoise, vec2((k + 0.5) * 0.137, 0.43)).r;
    if (r > 0.42 && fx > 0.9 && fx < 2.5 && y > 1.0 && y < 2.2) { bool fr = fx < 1.0 || fx > 2.4 || y < 1.08 || y > 2.12 || abs(fx - 1.7) < 0.04; c = fr ? vec3(0.75) : vec3(0.03, 0.04, 0.05); rough = fr ? 0.6 : 0.08; }
    if (r < 0.34 && fx > 0.6 && fx < 3.0 && y < 2.4) { c = vec3(0.16, 0.28, 0.27) * (0.8 + 0.3 * step(0.5, fract(y * 7.0))); rough = 0.5; }
    ao = 0.75 + 0.25 * smoothstep(0.0, 1.0, y); env = 0.4;
  } else if (mode == 12) {
    float w = fract(vUV.x * 3.6), n = texture(tNoise, vUV * 0.09).g; c *= (0.72 + 0.5 * n) * (0.80 + 0.28 * smoothstep(0.0, 0.35, abs(w - 0.5))); c *= 1.0 - 0.18 * smoothstep(0.90, 0.99, fract(vUV.y * 1.4)); env = 0.25;
  } else if (mode == 0) { c *= 0.9 + 0.2 * texture(tNoise, vW.xz * 0.4 + vW.y * 0.23).g; env = 0.5; }
  if (mode == 13) { outColor = vec4(tonemap(mix(vC, skyTex(normalize(vec3(-V.x, 0.05, -V.z)), 5.0), vUV.x)), 1.0); return; }
  if (mode == 6) { float w = abs(dot(N, F.sunDir.xyz)); N = normalize(mix(N, F.sunDir.xyz, 0.45)); c *= 0.85 + 0.3 * w; env = 0.0; }
  float sh = shadowAt(vW, N);
  vec3 r = shade(c, clamp(rough, 0.05, 1.0), metal, ao, N, V, sh, env);
  if (mode == 9) { float e = pow(clamp(1.0 - dot(N, V), 0.0, 1.0), 3.0); r += (vec3(0.05, 0.055, 0.065) + c * 0.14) * e * (0.32 + 0.68 * sh); }
  if (mode == 8) r = c * 0.95 + r * 0.12;
  outColor = vec4(tonemap(fogged(r, vW)), 1.0);
}
`;

// ---------- follaje, hierba alta y malla de la valla (recorte por alfa + cobertura MSAA) ----------
export const foliageVS = frame + vsOut + /* glsl */`
void main() {
  float t = F.sunDir.w, k = fract(vec2(aCol.b * 91.7, 0.0)).x;
  vec3 p = aPos; float w = aCol.g;                      // g = cuánto lo mueve el viento
  p.xz += vec2(sin(t * 1.7 + aPos.x * 0.5 + aPos.y) + 0.5 * sin(t * 4.3 + aPos.z * 1.7), cos(t * 1.4 + aPos.z * 0.6)) * 0.035 * w;
  emit(p); vN = aNrm; vUV = aUV; vC = aCol;
}
`;
export const foliageFS = frame + light + inputs + /* glsl */`
void main() {
  vec3 V = F.camPos.xyz - vW; float dist = length(V); V /= dist;
  vec3 c; float a;
  if (uParams.x > 20.5) { // malla de simple torsión: hilos en rombos que se funden en gris a lo lejos
    vec2 q = vec2(vUV.x + vUV.y, vUV.x - vUV.y) / 0.085; vec2 f = abs(fract(q) - 0.5), w = fwidth(q);
    float px = max(w.x, w.y), th = max(0.045, px * 0.55); vec2 l = smoothstep(th + px, th, 0.5 - f);
    a = mix(max(l.x, l.y), 0.13, smoothstep(0.35, 1.1, px)); c = vec3(0.30, 0.31, 0.31);
    if (a < 0.10) discard;
    float sh = shadowAt(vW, vec3(0.0, 1.0, 0.0)); outColor = vec4(tonemap(fogged(c * (F.skyAmb.rgb + F.sunCol.rgb * 0.45 * sh), vW)), a); return;
  }
  vec4 s = texture(tBase, vUV); float lod = max(length(dFdx(vUV)), length(dFdy(vUV))) * 1024.0;
  a = clamp((s.a * (1.0 + 0.18 * max(0.0, log2(max(lod, 1.0)))) - 0.42) / max(fwidth(s.a), 0.08) + 0.5, 0.0, 1.0);
  if (a < 0.12) discard;
  c = s.rgb * vC.r * vec3(0.56, 0.58, 0.58); c = mix(c, c * vec3(1.18, 1.05, 0.72), (vC.b - 0.5) * 0.9);
  vec3 N = normalize(vN), L = F.sunDir.xyz;
  float sh = shadowAt(vW, N * 2.0), nl = clamp(dot(N, L) * 0.62 + 0.38, 0.0, 1.0), back = pow(clamp(dot(-V, L), 0.0, 1.0), 4.0);
  vec3 r = c * (F.sunCol.rgb * (nl * 0.92 + back * 0.5) * sh + mix(F.groundAmb.rgb, F.skyAmb.rgb, N.y * 0.5 + 0.5));
  outColor = vec4(tonemap(fogged(r, vW)), a);
}
`;

// ---------- césped 3D: un parche de briznas que se recoloca alrededor de la cámara ----------
export const bladeVS = frame + vsOut + /* glsl */`
vec3 sat(vec3 c, float k) { return mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), c, k); }
void main() {
  float S = F.misc.x; vec2 cam = vec2(F.skyAmb.w, F.groundAmb.w); // centro del parche, algo por delante de la cámara
  vec2 b = mod(aPos.xz - cam + S * 0.5, S) - S * 0.5 + cam;   // base de la mata, siempre alrededor de la cámara
  float d = max(abs(b.x - cam.x), abs(b.y - cam.y)), H = F.fog.y;
  float sd = (textureLod(tSdf, b / (2.0 * H) + 0.5, 0.0).r * 255.0 - 128.0) / 12.0;
  vec3 o = textureLod(tOrtho, b / (2.0 * H) + 0.5, 1.0).rgb * 0.56;
  float lum = dot(o, vec3(0.3, 0.59, 0.11)), green = smoothstep(-0.007, 0.012, o.g - o.r);
  vec4 n = textureLod(tNoise, b / 9.0, 0.0), nb = textureLod(tNoise, b / 21.0, 0.0);
  float lawn = smoothstep(10.0, 5.0, sd + nb.g * 5.0 - 2.5) * smoothstep(0.19, 0.15, lum); green = max(green, lawn * (0.35 + 0.65 * smoothstep(0.35, 0.6, nb.r * 0.5 + nb.b * 0.5))); o = mix(o, vec3(0.062, 0.092, 0.024), lawn * 0.6);
  float k = step(0.22 + n.g * 0.3, sd) * (1.0 - smoothstep(0.135, 0.19, lum)) * smoothstep(F.misc.y, F.misc.y * 0.72, d + aCol.y * F.misc.y * 0.2);
  float wild = smoothstep(6.0, 9.0, sd);                      // lejos de la pista nadie siega
  float h = mix(mix(0.055, 0.115, n.r), mix(0.13, 0.36, n.r * aCol.y), wild) * (0.6 + 0.8 * aCol.x) * k;
  float y = textureLod(tHeight, (b + 180.5) / 361.0, 0.0).r;
  float t = F.sunDir.w, wv = sin(t * 2.1 + b.x * 0.7) + sin(t * 3.7 + b.y * 1.1);
  vec3 p = vec3(b.x, y, b.y);
  p.xz += aNrm.xz * mix(0.55, 1.0, h / 0.2) * (h > 0.0 ? 1.0 : 0.0) + aPos.y * aPos.y * h * (aNrm.xz * 7.0 + vec2(wv, wv * 0.6) * 0.10);
  p.y += aPos.y * h;
  emit(p); vN = vec3(0.0, 1.0, 0.0); vUV = vec2(aPos.y, d);
  vec3 tint = mix(vec3(1.35, 1.12, 0.72), vec3(0.86, 1.22, 0.62), green);
  vC = sat(o, 1.2) * tint * (0.8 + 0.5 * aCol.z) * mix(0.72, 1.45, aPos.y);
  if (k <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;
export const bladeFS = frame + light + inputs + /* glsl */`
void main() {
  vec3 V = normalize(F.camPos.xyz - vW); float sh = shadowAt(vW, vec3(0.0, 1.0, 0.0));
  float back = pow(clamp(dot(-V, F.sunDir.xyz), 0.0, 1.0), 3.0);
  vec3 c = vC * (F.sunCol.rgb * (0.70 + back * 0.5) * sh + F.skyAmb.rgb * mix(0.55, 1.0, vUV.x));
  outColor = vec4(tonemap(fogged(c, vW)), 1.0);
}
`;

// ---------- transparencias: humo y polvo (30), marcas de neumático (31), trazada (32), sombra de contacto (33) ----------
export const blendFS = frame + light + inputs + /* glsl */`
void main() {
  int mode = int(uParams.x + 0.5);
  if (mode == 30) {
    vec2 q = vUV * 2.0 - 1.0; float r = dot(q, q); if (r > 1.0) discard;
    float n = texture(tNoise, vUV * 0.35 + vN.xy).g; float a = (1.0 - r) * (1.0 - r) * smoothstep(0.15, 0.75, n + 0.2) * vN.z;
    vec3 c = vC * (F.sunCol.rgb * 0.55 + F.skyAmb.rgb); outColor = vec4(tonemap(fogged(c, vW)), a);
  } else if (mode == 31) {
    float e = smoothstep(0.0, 0.18, vUV.x) * smoothstep(1.0, 0.82, vUV.x), n = texture(tNoise, vW.xz * 0.9).g;
    outColor = vec4(vec3(0.045, 0.043, 0.045), vC.r * e * (0.55 + 0.7 * n));
  } else if (mode == 32) {
    float dv = F.camPos.w - vC.x * 40.0; // lo que sobra de velocidad para ese punto
    vec3 c = mix(vec3(0.10, 0.85, 0.35), vec3(1.0, 0.80, 0.08), smoothstep(-1.2, 1.2, dv)); c = mix(c, vec3(1.0, 0.12, 0.06), smoothstep(1.2, 4.5, dv));
    float d = distance(vW, F.camPos.xyz), e = smoothstep(0.0, 0.25, vUV.x) * smoothstep(1.0, 0.75, vUV.x), ch = smoothstep(0.42, 0.5, abs(fract(vUV.y / 2.2 + abs(vUV.x - 0.5) * 0.35) - 0.5) + 0.18);
    outColor = vec4(c, e * ch * 0.55 * smoothstep(2.5, 7.0, d) * smoothstep(95.0, 45.0, d) * mix(smoothstep(-0.6, 1.6, dv), 1.0, uParams.y));
  } else {
    vec2 q = vUV * 2.0 - 1.0; float r = max(abs(q.x), abs(q.y)); float a = smoothstep(1.0, 0.35, length(max(abs(q) - vec2(0.35, 0.45), 0.0)) * 1.9 );
    outColor = vec4(0.0, 0.0, 0.0, a * uTint.w);
  }
}
`;

export const skyVS = /* glsl */frame + `
out vec2 vNdc;
void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); vNdc = p; gl_Position = vec4(p, 1.0, 1.0); }
`;
export const skyFS = frame + light + /* glsl */`
in vec2 vNdc; out vec4 outColor;
void main() {
  vec4 a = F.invViewProj * vec4(vNdc, 0.02, 1.0), b = F.invViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 d = normalize(a.xyz / a.w - b.xyz / b.w); float s = max(dot(d, F.sunDir.xyz), 0.0);
  vec3 c = skyTex(d, 0.0); c += F.sunCol.rgb * (pow(s, 1600.0) * 5.0 + pow(s, 90.0) * 0.16 + pow(s, 9.0) * 0.05);
  outColor = vec4(tonemap(c), 1.0);
}
`;

export const shadowVS = (kind) => frame + /* glsl */`
layout(location = 0) in vec3 aPos; layout(location = 2) in vec2 aUV; out vec2 vUV;
void main() { vec4 c = F.lightVP * ${kind === 'object' ? '(uModel * vec4(aPos, 1.0))' : 'vec4(aPos, 1.0)'}; c.z = 2.0 * c.z - c.w; gl_Position = c; vUV = aUV; }
`;
export const shadowFS = (alpha) => frame + /* glsl */`
in vec2 vUV;
void main() { ${alpha ? 'if (uParams.x < 20.5 && texture(tBase, vUV).a < 0.45) discard; if (uParams.x > 20.5) discard;' : ''} }
`;
