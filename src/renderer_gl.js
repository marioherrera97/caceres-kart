// Renderer WebGL2 de respaldo (misma interfaz que Renderer de renderer.js).
// Se usa cuando el navegador no tiene WebGPU: iPhone/iPad con iOS < 26, navegadores antiguos…
import { sceneVS, sceneFS, skyVS, skyFS, shadowVS, shadowFS } from './shaders_gl.js';
import { MOBILE, SHADOW_SIZE } from './renderer.js';

export class RendererGL {
  constructor() { this.backend = 'WebGL2'; }

  async init(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('Este navegador no soporta WebGPU ni WebGL2.');
    this.gl = gl; this.canvas = canvas;
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    this.scene = this._program(sceneVS, sceneFS, ['uModel', 'uTint', 'uParams', 'shadowMap', 'tBase', 'tNrm', 'tOrm', 'tBase2', 'tOrm2']);
    this.sky = this._program(skyVS, skyFS, []);
    this.shadow = this._program(shadowVS, shadowFS, ['uModel', 'uParams']);
    gl.useProgram(this.scene.p);
    ['shadowMap', 'tBase', 'tNrm', 'tOrm', 'tBase2', 'tOrm2'].forEach((n, i) => gl.uniform1i(this.scene.u[n], i));

    // uniforms por fotograma (UBO std140, 80 floats)
    this.frameUBO = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUBO);
    gl.bufferData(gl.UNIFORM_BUFFER, 80 * 4, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.frameUBO);
    for (const pr of [this.scene, this.sky, this.shadow]) {
      const bi = gl.getUniformBlockIndex(pr.p, 'Frame');
      if (bi !== gl.INVALID_INDEX) gl.uniformBlockBinding(pr.p, bi, 0);
    }
    this.frameData = new Float32Array(80);
    this.skyVAO = gl.createVertexArray();

    // mapa de sombras: DEPTH_COMPONENT24 con comparación (PCF por hardware)
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LESS);
    this.shadowFBO = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const solid = (rgba, srgb) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      return t;
    };
    this.defTex = { base: solid([255, 255, 255, 255], true), normal: solid([128, 128, 255, 255], false), orm: solid([255, 178, 0, 255], false) };
    this.whiteTex = this.material({});
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); console.error('Contexto WebGL perdido'); });
    this.resize();
  }

  _program(vs, fs, names) {
    const gl = this.gl;
    const sh = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('GLSL: ' + gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('GLSL link: ' + gl.getProgramInfoLog(p));
    const u = {}; for (const n of names) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  }

  material(m) {
    const T = this.defTex;
    return { tex: [m.base || T.base, m.normal || T.normal, m.orm || T.orm, m.base2 || m.base || T.base, m.orm2 || m.orm || T.orm] };
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, MOBILE ? 1.25 : 1.5);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  get aspect() { return this.canvas.width / this.canvas.height; }

  createMesh(vertices, indices) {
    const gl = this.gl;
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const attr = [[0, 3, 0], [1, 3, 12], [2, 2, 24], [3, 3, 32]];
    for (const [loc, n, off] of attr) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl.FLOAT, false, 44, off); }
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: indices.length, type: indices instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT };
  }

  createTexture(source, { mipmaps = true, srgb = true } = {}) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (mipmaps) {
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    } else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return t;
  }

  updateTexture(texture, source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  async loadTexture(url, opts = {}) {
    const r = await fetch(url);
    if (!r.ok) return null;
    const blob = await r.blob();
    let img;
    try { img = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); }
    catch {
      img = new Image(); img.src = URL.createObjectURL(blob);
      await img.decode();
    }
    return this.createTexture(img, opts);
  }

  render(frame, objects) {
    const gl = this.gl, f = this.frameData;
    f.set(frame.viewProj, 0); f.set(frame.lightVP, 16); f.set(frame.invViewProj, 32);
    f.set(frame.camPos, 48); f.set(frame.sunDir, 52); f.set(frame.sunCol, 56);
    f.set(frame.skyTop, 60); f.set(frame.skyHor, 64); f.set(frame.groundCol, 68); f.set(frame.fog, 72);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.frameUBO);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, f);

    const params = (u, o) => {
      gl.uniformMatrix4fv(u.uModel, false, o.model);
      gl.uniform4f(u.uParams, o.mode || 0, o.rough ?? 0.7, o.metal ?? 0, o.alpha ?? 1);
    };

    // --- sombras ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 2);
    gl.useProgram(this.shadow.p);
    for (const o of objects) {
      if (o.shadow === false || (o.alpha ?? 1) < 0.999) continue;
      params(this.shadow.u, o);
      gl.bindVertexArray(o.mesh.vao);
      gl.drawElements(gl.TRIANGLES, o.mesh.count, o.mesh.type, 0);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // --- escena ---
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.5, 0.6, 0.7, 1); gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // cielo
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.sky.p);
    gl.bindVertexArray(this.skyVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);

    gl.useProgram(this.scene.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    const u = this.scene.u;
    let last = null;
    for (const o of objects) {
      if (o.visible === false) continue;
      const m = o.tex || this.whiteTex;
      if (m !== last) {
        for (let k = 0; k < 5; k++) { gl.activeTexture(gl.TEXTURE1 + k); gl.bindTexture(gl.TEXTURE_2D, m.tex[k]); }
        last = m;
      }
      const t = o.tint || [1, 1, 1];
      gl.uniform4f(u.uTint, t[0], t[1], t[2], o.pbr ? 1 : 0);
      params(u, o);
      gl.bindVertexArray(o.mesh.vao);
      gl.drawElements(gl.TRIANGLES, o.mesh.count, o.mesh.type, 0);
    }
    gl.bindVertexArray(null);
  }
}
