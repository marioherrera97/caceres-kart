// Motor gráfico WebGL2: sombras del sol, suelo con ortofoto, césped 3D, follaje y transparencias.
// Resolución dinámica: mide el tiempo entre fotogramas y ajusta los píxeles para ir fluido en cada móvil.
import * as S from './shaders.js';

export const MOBILE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
// calidad: [escala mín, inicial, máx], sombras, matas de césped, alcance (m), anisotropía
export const QUALITY = {
  baja: { scale: [0.7, 1.0, 1.15], shadow: 1024, tufts: 3500, reach: 10, aniso: 2 },
  media: { scale: [0.9, 1.35, 1.75], shadow: 1536, tufts: 8500, reach: 13, aniso: 4 },
  alta: { scale: [1.0, 1.75, 2.5], shadow: 2048, tufts: 20000, reach: 18, aniso: 8 },
};
const TEX = ['shadowMap', 'tBase', 'tNrm', 'tOrm', 'tBase2', 'tOrm2', 'tSky', 'tNoise', 'tOrtho', 'tWide', 'tSdf', 'tHeight'];
const UNI = ['uModel', 'uTint', 'uParams', 'uAccent'];
const IDENT = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

export class Renderer {
  constructor() { this.backend = 'WebGL2'; this.stats = { draws: 0, tris: 0 }; }

  init(canvas, quality = MOBILE ? 'media' : 'alta') {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('Este navegador no tiene WebGL2.');
    this.gl = gl; this.canvas = canvas; this.lost = false;
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; this.onLost?.(); });
    this.quality = QUALITY[quality] || QUALITY.media; this.scale = Math.min(window.devicePixelRatio || 1, this.quality.scale[1]);
    this.prog = {
      ground: this._program(S.staticVS, S.groundFS(false)), asphalt: this._program(S.staticVS, S.groundFS(true)),
      object: this._program(S.objectVS, S.objectFS), foliage: this._program(S.foliageVS, S.foliageFS), blade: this._program(S.bladeVS, S.bladeFS),
      blend: this._program(S.objectVS, S.blendFS), sky: this._program(S.skyVS, S.skyFS),
      shObject: this._program(S.shadowVS('object'), S.shadowFS(false)), shFoliage: this._program(S.shadowVS('static'), S.shadowFS(true)),
    };
    this.ubo = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo); gl.bufferData(gl.UNIFORM_BUFFER, 304, gl.DYNAMIC_DRAW); gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.ubo);
    this.frameData = new Float32Array(76); this.emptyVAO = gl.createVertexArray();
    this._shadowMap();
    this.def = { base: this._solid([255, 255, 255, 255], true), normal: this._solid([128, 128, 255, 255]), orm: this._solid([255, 178, 0, 255]) };
    this.white = this.material({}); this.global = {};
    this.resize();
  }
  _shadowMap() {
    const gl = this.gl, n = this.quality.shadow;
    if (this.shadowTex) { gl.deleteTexture(this.shadowTex); gl.deleteFramebuffer(this.shadowFBO); }
    this.shadowTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.shadowTex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, n, n);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.shadowFBO = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  setQuality(q) { if (!QUALITY[q] || QUALITY[q] === this.quality) return; this.quality = QUALITY[q]; this.scale = Math.min(window.devicePixelRatio || 1, this.quality.scale[1]); this._shadowMap(); this.resize(); }

  _program(vs, fs) {
    const gl = this.gl, sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram(), a = sh(gl.VERTEX_SHADER, vs), b = sh(gl.FRAGMENT_SHADER, fs); gl.attachShader(p, a); gl.attachShader(p, b); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('GLSL: ' + (gl.getShaderInfoLog(a) || '') + (gl.getShaderInfoLog(b) || '') + (gl.getProgramInfoLog(p) || ''));
    const u = {}; for (const n of UNI) u[n] = gl.getUniformLocation(p, n);
    gl.useProgram(p); TEX.forEach((n, i) => { const l = gl.getUniformLocation(p, n); if (l) gl.uniform1i(l, i); });
    const bi = gl.getUniformBlockIndex(p, 'Frame'); if (bi !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, bi, 0);
    return { p, u };
  }
  _solid(rgba, srgb) { const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba)); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); return t; }
  material(m) { const d = this.def; return [m.base || d.base, m.normal || d.normal, m.orm || d.orm, m.base2 || m.base || d.base, m.orm2 || m.orm || d.orm]; }

  // ---------- resolución ----------
  resize() {
    const k = Math.min(window.devicePixelRatio || 1, this.scale), w = Math.max(1, Math.round(this.canvas.clientWidth * k)), h = Math.max(1, Math.round(this.canvas.clientHeight * k));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }
  // dt entre fotogramas (s): baja la escala si no llega a ~55 fps y la sube si va sobrado
  adapt(dt) {
    if (dt > 0.2) return;
    this._t = (this._t || 0) + dt; this._n = (this._n || 0) + 1;
    if (this._t < 1.2) return;
    const ms = this._t / this._n * 1000; this._t = 0; this._n = 0; this.ms = ms;
    const [lo, , hi] = this.quality.scale, s = this.scale;
    if (ms > 19.5) { this.scale = Math.max(lo, s * (ms > 30 ? 0.82 : 0.91)); this._good = 0; this._cap = s; }
    else if (ms < 17.4 && ++this._good >= 4) { this.scale = Math.min(hi, window.devicePixelRatio || 1, s * 1.06, (this._cap || 9) * 0.97); this._good = 0; if (this._cap) this._cap *= 1.004; }
    if (Math.abs(this.scale - s) > 0.02) this.resize(); else this.scale = s;
  }
  get aspect() { return this.canvas.width / this.canvas.height; }

  // ---------- recursos ----------
  createMesh(vertices, indices, dynamic = false) {
    const gl = this.gl, vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, vertices, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    for (const [loc, n, off] of [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 3, 32]]) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 44, off); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW); gl.bindVertexArray(null);
    return { vao, vb, count: indices.length, type: indices instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT };
  }
  updateMesh(mesh, data, count, offset = 0) { const gl = this.gl; gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vb); gl.bufferSubData(gl.ARRAY_BUFFER, offset * 4, data); if (count != null) mesh.count = count; }
  createTexture(src, { mipmaps = true, srgb = true, clamp = false, repeatX = false, aniso = true } = {}) {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, clamp && !repeatX ? gl.CLAMP_TO_EDGE : gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (mipmaps) { gl.generateMipmap(gl.TEXTURE_2D); if (aniso && this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, this.quality.aniso); }
    return t;
  }
  heightTexture(data, n) { // alturas en media precisión (filtrable en vértices)
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, n, n, 0, gl.RED, gl.FLOAT, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  updateTexture(t, src) { const gl = this.gl; gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src); }
  async loadTexture(url, opts = {}) {
    const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`);
    const blob = await r.blob(); let img;
    try { img = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); }
    catch { img = new Image(); img.src = URL.createObjectURL(blob); await img.decode(); }
    return this.createTexture(img, opts);
  }

  // ---------- dibujo ----------
  // scene: { ground, asphalt, objects, foliage, blade, blend } · cada elemento: { mesh, model, mode, rough, metal, tint, alpha, accent, tex, shadow, c:[x,y,z], r }
  render(f, scene) {
    if (this.lost) return;
    const gl = this.gl, d = this.frameData;
    d.set(f.viewProj, 0); d.set(f.lightVP, 16); d.set(f.invViewProj, 32); d.set(f.camPos, 48); d.set(f.sunDir, 52); d.set(f.sunCol, 56); d.set(f.skyAmb, 60); d.set(f.groundAmb, 64); d.set(f.fog, 68); d.set(f.misc, 72);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo); gl.bufferSubData(gl.UNIFORM_BUFFER, 0, d);
    const st = this.stats; st.draws = 0; st.tris = 0;
    // planos del frustum para descartar trozos fuera de cámara
    const m = f.viewProj, pl = [];
    for (const [r, s] of [[0, 1], [0, -1], [1, 1], [1, -1]]) { const p = [m[3] + s * m[r], m[7] + s * m[4 + r], m[11] + s * m[8 + r], m[15] + s * m[12 + r]], l = Math.hypot(p[0], p[1], p[2]); pl.push(p.map((v) => v / l)); }
    // niveles de detalle: se decide por la distancia al centro del trozo
    const lod = (o) => { if (!o.c || !(o.far || o.min)) return true; const d = Math.hypot(o.c[0] - f.camPos[0], o.c[2] - f.camPos[2]); return (!o.far || d <= o.far + (o.lodC ? 0 : o.r)) && (!o.min || d > o.min); };
    const vis = (o) => { if (!o.c) return true; for (const p of pl) if (p[0] * o.c[0] + p[1] * o.c[1] + p[2] * o.c[2] + p[3] < -o.r) return false; return lod(o); };
    const inShadow = (o) => !o.c || (o.far || o.min ? lod(o) : true) && Math.max(Math.abs(o.c[0] - f.misc[2]), Math.abs(o.c[2] - f.misc[3])) < f.sunCol[3] * 1.1 + o.r;
    let bound = null;
    const bindTex = (t) => { if (t === bound) return; bound = t; for (let k = 0; k < 5; k++) { gl.activeTexture(gl.TEXTURE1 + k); gl.bindTexture(gl.TEXTURE_2D, t[k]); } };
    const draw = (P, o) => {
      const u = P.u;
      if (u.uModel) gl.uniformMatrix4fv(u.uModel, false, o.model || IDENT);
      if (u.uParams) gl.uniform4f(u.uParams, o.mode || 0, o.rough ?? 0.7, o.metal ?? 0, o.accent ? 1 : 0);
      if (u.uTint) { const t = o.tint; gl.uniform4f(u.uTint, t ? t[0] : 1, t ? t[1] : 1, t ? t[2] : 1, o.alpha ?? 1); }
      if (u.uAccent && o.accent) gl.uniform4f(u.uAccent, o.accent[0], o.accent[1], o.accent[2], 1);
      gl.bindVertexArray(o.mesh.vao); gl.drawElements(gl.TRIANGLES, o.mesh.count, o.mesh.type, 0); st.draws++; st.tris += o.mesh.count / 3;
    };
    const G = this.global, gt = (i, t) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t || this.def.base); };

    // sombras
    gt(0, null); gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO); gl.viewport(0, 0, this.quality.shadow, this.quality.shadow);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
    gl.useProgram(this.prog.shObject.p); for (const o of scene.objects) if (o.shadow !== false && (o.alpha ?? 1) > 0.99 && inShadow(o)) draw(this.prog.shObject, o);
    gl.useProgram(this.prog.shFoliage.p); for (const o of scene.foliage) if (o.shadow !== false && inShadow(o)) { bindTex(o.tex || this.white); draw(this.prog.shFoliage, o); }
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // escena
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    gt(0, this.shadowTex); gt(6, G.sky); gt(7, G.noise); gt(8, G.ortho); gt(9, G.wide); gt(10, G.sdf); gt(11, G.height);
    const pass = (name, list) => { if (!list?.length) return; const P = this.prog[name]; gl.useProgram(P.p); for (const o of list) if (!o.shadowOnly && vis(o)) { bindTex(o.tex || this.white); draw(P, o); } };
    pass('object', scene.objects); pass('asphalt', scene.asphalt);
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE); pass('foliage', scene.foliage); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    pass('blade', scene.blade); pass('ground', scene.ground);
    gl.useProgram(this.prog.sky.p); gl.depthMask(false); gl.bindVertexArray(this.emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-1, -2);
    pass('blend', scene.blend); gl.disable(gl.POLYGON_OFFSET_FILL); gl.disable(gl.BLEND); gl.depthMask(true); gl.bindVertexArray(null);
  }
}
