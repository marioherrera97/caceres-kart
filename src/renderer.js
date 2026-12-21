// Renderer WebGPU: pase de sombras (sol), escena con MSAA 4x, cielo procedural.
import { sceneWGSL, shadowWGSL } from './shaders.js';

const OBJ_STRIDE = 256;
const MAX_OBJ = 512;
const FRAME_SIZE = 64 * 3 + 16 * 7;
// móvil / pantalla táctil: menos resolución, sombras más pequeñas y texturas de 1K
export const MOBILE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad/i.test(navigator.userAgent);
export const SHADOW_SIZE = MOBILE ? 1024 : 2048;
const VERTEX_LAYOUT = {
  arrayStride: 44,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x2' },
    { shaderLocation: 3, offset: 32, format: 'float32x3' },
  ],
};

export class Renderer {
  async init(canvas) {
    if (!navigator.gpu) throw new Error('Este navegador no soporta WebGPU.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No se encontró un adaptador WebGPU.');
    this.device = await adapter.requestDevice();
    this.device.lost.then((info) => console.error('Dispositivo WebGPU perdido:', info.message));
    this.canvas = canvas;
    this.ctx = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device: this.device, format: this.format, alphaMode: 'opaque' });
    this.sampleCount = 4;
    this._createResources();
    this._createPipelines();
    this.resize();
  }

  _createResources() {
    const d = this.device;
    this.frameBuf = d.createBuffer({ size: 320, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.objBuf = d.createBuffer({ size: OBJ_STRIDE * MAX_OBJ, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.objData = new Float32Array(OBJ_STRIDE / 4 * MAX_OBJ);
    this.shadowTex = d.createTexture({ size: [SHADOW_SIZE, SHADOW_SIZE], format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.shadowView = this.shadowTex.createView();
    this.cmpSampler = d.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    this.linSampler = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 8 });

    this.frameBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
    ] });
    this.shadowFrameBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    ] });
    this.objBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 96 } },
    ] });
    this.texBGL = d.createBindGroupLayout({ entries: [0, 1, 2, 3, 4].map((b) => (
      { binding: b, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } })) });

    this.frameBG = d.createBindGroup({ layout: this.frameBGL, entries: [
      { binding: 0, resource: { buffer: this.frameBuf } },
      { binding: 1, resource: this.shadowView },
      { binding: 2, resource: this.cmpSampler },
      { binding: 3, resource: this.linSampler },
    ] });
    this.shadowFrameBG = d.createBindGroup({ layout: this.shadowFrameBGL, entries: [
      { binding: 0, resource: { buffer: this.frameBuf } }] });
    this.objBG = d.createBindGroup({ layout: this.objBGL, entries: [
      { binding: 0, resource: { buffer: this.objBuf, size: 96 } }] });

    // texturas por defecto: blanco, normal plana, ORM (ao=1, rug=0.7, metal=0)
    const solid = (rgba, format) => {
      const t = d.createTexture({ size: [1, 1], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      d.queue.writeTexture({ texture: t }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
      return t;
    };
    this.defTex = {
      base: solid([255, 255, 255, 255], 'rgba8unorm-srgb'),
      normal: solid([128, 128, 255, 255], 'rgba8unorm'),
      orm: solid([255, 178, 0, 255], 'rgba8unorm'),
    };
    this.whiteTex = this.material({});
  }

  // material: {base, normal, orm, base2, orm2} (GPUTexture o null)
  material(m) {
    const T = this.defTex;
    const views = [m.base || T.base, m.normal || T.normal, m.orm || T.orm, m.base2 || m.base || T.base, m.orm2 || m.orm || T.orm];
    return this.device.createBindGroup({ layout: this.texBGL, entries: views.map((t, i) => ({ binding: i, resource: t.createView() })) });
  }

  _createPipelines() {
    const d = this.device;
    const sceneMod = d.createShaderModule({ code: sceneWGSL });
    const shadowMod = d.createShaderModule({ code: shadowWGSL });
    for (const m of [sceneMod, shadowMod]) m.getCompilationInfo().then((info) => {
      for (const msg of info.messages) console[msg.type === 'error' ? 'error' : 'warn'](`WGSL ${msg.type} ${msg.lineNum}:${msg.linePos} ${msg.message}`);
    });
    const layout = d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL, this.objBGL, this.texBGL] });
    this.scenePipe = d.createRenderPipeline({
      layout,
      vertex: { module: sceneMod, entryPoint: 'vs', buffers: [VERTEX_LAYOUT] },
      fragment: { module: sceneMod, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      multisample: { count: this.sampleCount },
    });
    this.skyPipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.frameBGL] }),
      vertex: { module: sceneMod, entryPoint: 'skyVS' },
      fragment: { module: sceneMod, entryPoint: 'skyFS', targets: [{ format: this.format }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
      multisample: { count: this.sampleCount },
    });
    this.shadowPipe = d.createRenderPipeline({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.shadowFrameBGL, this.objBGL] }),
      vertex: { module: shadowMod, entryPoint: 'vs', buffers: [VERTEX_LAYOUT] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less',
        depthBias: 2, depthBiasSlopeScale: 2.0 },
    });
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, MOBILE ? 1.25 : 1.5);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.msaaTex && this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w; this.canvas.height = h;
    this.msaaTex?.destroy(); this.depthTex?.destroy();
    this.msaaTex = this.device.createTexture({ size: [w, h], format: this.format, sampleCount: this.sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.depthTex = this.device.createTexture({ size: [w, h], format: 'depth32float', sampleCount: this.sampleCount,
      usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.msaaView = this.msaaTex.createView(); this.depthView = this.depthTex.createView();
  }

  get aspect() { return this.canvas.width / this.canvas.height; }

  createMesh(vertices, indices) {
    const d = this.device;
    const vb = d.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(vb, 0, vertices);
    let idx = indices;
    if (idx.byteLength % 4) { const p = new Uint16Array(idx.length + 1); p.set(idx); idx = p; }
    const ib = d.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(ib, 0, idx);
    return { vb, ib, count: indices.length, indexFormat: indices instanceof Uint16Array ? 'uint16' : 'uint32' };
  }

  createTexture(source, { mipmaps = true, srgb = true } = {}) {
    const d = this.device;
    const w = source.width, h = source.height;
    const levels = mipmaps ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1;
    const format = srgb ? 'rgba8unorm-srgb' : 'rgba8unorm';
    const tex = d.createTexture({ size: [w, h], format, mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    d.queue.copyExternalImageToTexture({ source }, { texture: tex }, [w, h]);
    if (levels > 1) this._genMips(tex, levels, format);
    return tex;
  }

  updateTexture(texture, source) {
    this.device.queue.copyExternalImageToTexture({ source }, { texture }, [source.width, source.height]);
  }

  async loadTexture(url, opts = {}) {
    const r = await fetch(url);
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    return this.createTexture(bmp, opts);
  }

  _genMips(tex, levels, format) {
    const d = this.device;
    this.mipPipes = this.mipPipes || {};
    if (!this.mipPipes[format]) {
      const mod = d.createShaderModule({ code: /* wgsl */`
        @group(0) @binding(0) var src: texture_2d<f32>;
        @group(0) @binding(1) var smp: sampler;
        struct O { @builtin(position) p: vec4f, @location(0) uv: vec2f };
        @vertex fn vs(@builtin(vertex_index) i: u32) -> O {
          let p = array<vec2f,3>(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
          var o: O; o.p = vec4f(p[i], 0, 1); o.uv = vec2f(p[i].x * 0.5 + 0.5, 0.5 - p[i].y * 0.5); return o; }
        @fragment fn fs(i: O) -> @location(0) vec4f { return textureSample(src, smp, i.uv); }` });
      this.mipPipes[format] = d.createRenderPipeline({ layout: 'auto',
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: { module: mod, entryPoint: 'fs', targets: [{ format }] } });
      this.mipSampler = d.createSampler({ minFilter: 'linear', magFilter: 'linear' });
    }
    const pipe = this.mipPipes[format];
    const enc = d.createCommandEncoder();
    for (let l = 1; l < levels; l++) {
      const bg = d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [
        { binding: 0, resource: tex.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) },
        { binding: 1, resource: this.mipSampler }] });
      const pass = enc.beginRenderPass({ colorAttachments: [{
        view: tex.createView({ baseMipLevel: l, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.draw(3); pass.end();
    }
    d.queue.submit([enc.finish()]);
  }

  // objects: [{mesh, model, tint:[r,g,b], mode, rough, metal, alpha, tex, shadow}]
  render(frame, objects) {
    const d = this.device;
    const f = new Float32Array(80);
    f.set(frame.viewProj, 0); f.set(frame.lightVP, 16); f.set(frame.invViewProj, 32);
    f.set(frame.camPos, 48); f.set(frame.sunDir, 52); f.set(frame.sunCol, 56);
    f.set(frame.skyTop, 60); f.set(frame.skyHor, 64); f.set(frame.groundCol, 68); f.set(frame.fog, 72);
    d.queue.writeBuffer(this.frameBuf, 0, f);

    const n = Math.min(objects.length, MAX_OBJ);
    const S = OBJ_STRIDE / 4;
    for (let i = 0; i < n; i++) {
      const o = objects[i], b = i * S;
      this.objData.set(o.model, b);
      const t = o.tint || [1, 1, 1];
      this.objData[b + 16] = t[0]; this.objData[b + 17] = t[1]; this.objData[b + 18] = t[2]; this.objData[b + 19] = o.pbr ? 1 : 0;
      this.objData[b + 20] = o.mode || 0; this.objData[b + 21] = o.rough ?? 0.7;
      this.objData[b + 22] = o.metal ?? 0; this.objData[b + 23] = o.alpha ?? 1;
    }
    d.queue.writeBuffer(this.objBuf, 0, this.objData, 0, n * S);

    const enc = d.createCommandEncoder();
    // sombras
    const sp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: {
      view: this.shadowView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
    sp.setPipeline(this.shadowPipe);
    sp.setBindGroup(0, this.shadowFrameBG);
    for (let i = 0; i < n; i++) {
      const o = objects[i];
      if (o.shadow === false || (o.alpha ?? 1) < 0.999) continue;
      sp.setBindGroup(1, this.objBG, [i * OBJ_STRIDE]);
      sp.setVertexBuffer(0, o.mesh.vb); sp.setIndexBuffer(o.mesh.ib, o.mesh.indexFormat);
      sp.drawIndexed(o.mesh.count);
    }
    sp.end();

    const view = this.ctx.getCurrentTexture().createView();
    const p = enc.beginRenderPass({
      colorAttachments: [{ view: this.msaaView, resolveTarget: view, clearValue: [0.5, 0.6, 0.7, 1],
        loadOp: 'clear', storeOp: 'discard' }],
      depthStencilAttachment: { view: this.depthView, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    p.setPipeline(this.skyPipe); p.setBindGroup(0, this.frameBG); p.draw(3);
    p.setPipeline(this.scenePipe);
    p.setBindGroup(0, this.frameBG);
    let lastTex = null;
    for (let i = 0; i < n; i++) {
      const o = objects[i];
      if (o.visible === false) continue;
      const tex = o.tex || this.whiteTex;
      if (tex !== lastTex) { p.setBindGroup(2, tex); lastTex = tex; }
      p.setBindGroup(1, this.objBG, [i * OBJ_STRIDE]);
      p.setVertexBuffer(0, o.mesh.vb); p.setIndexBuffer(o.mesh.ib, o.mesh.indexFormat);
      p.drawIndexed(o.mesh.count);
    }
    p.end();
    d.queue.submit([enc.finish()]);
  }
}
