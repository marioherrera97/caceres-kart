// Cargador GLB mínimo: POSITION/NORMAL/TEXCOORD_0 + índices, nodos TRS, una textura baseColor.
// Devuelve vértices intercalados en el formato del renderer (pos3, normal3, uv2, color3 = 11 floats).

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const CTYPES = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };

export async function loadGLB(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo cargar ${url} (${res.status})`);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('No es un GLB válido');
  let off = 12, json = null, bin = null;
  while (off < buf.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const chunk = buf.slice(off + 8, off + 8 + len);
    if (type === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004E4942) bin = chunk;
    off += 8 + len;
  }
  const g = json;

  const accessor = (i) => {
    const a = g.accessors[i], bv = g.bufferViews[a.bufferView];
    const T = CTYPES[a.componentType], n = COMPONENTS[a.type];
    const start = (bv.byteOffset || 0) + (a.byteOffset || 0);
    const stride = bv.byteStride || 0;
    if (!stride || stride === n * T.BYTES_PER_ELEMENT) return { data: new T(bin, start, a.count * n), n };
    // datos con stride: copiar
    const out = new T(a.count * n), src = new DataView(bin);
    const getter = { 5126: 'getFloat32', 5123: 'getUint16', 5125: 'getUint32', 5121: 'getUint8' }[a.componentType];
    for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++)
      out[k * n + c] = src[getter](start + k * stride + c * T.BYTES_PER_ELEMENT, true);
    return { data: out, n };
  };

  const meshes = g.meshes.map((m) => m.primitives.map((p) => {
    const pos = accessor(p.attributes.POSITION).data;
    const nor = p.attributes.NORMAL !== undefined ? accessor(p.attributes.NORMAL).data : null;
    const uv = p.attributes.TEXCOORD_0 !== undefined ? accessor(p.attributes.TEXCOORD_0).data : null;
    const count = pos.length / 3;
    const v = new Float32Array(count * 11);
    for (let k = 0; k < count; k++) {
      const o = k * 11;
      v[o] = pos[k * 3]; v[o + 1] = pos[k * 3 + 1]; v[o + 2] = pos[k * 3 + 2];
      if (nor) { v[o + 3] = nor[k * 3]; v[o + 4] = nor[k * 3 + 1]; v[o + 5] = nor[k * 3 + 2]; } else v[o + 4] = 1;
      if (uv) { v[o + 6] = uv[k * 2]; v[o + 7] = uv[k * 2 + 1]; }
      v[o + 8] = v[o + 9] = v[o + 10] = 1;
    }
    let idx;
    if (p.indices !== undefined) {
      const ia = accessor(p.indices).data;
      idx = ia instanceof Uint32Array ? ia : (count > 65535 ? Uint32Array.from(ia) : new Uint16Array(ia));
    } else {
      idx = new Uint32Array(count); for (let k = 0; k < count; k++) idx[k] = k;
    }
    const mat = p.material !== undefined ? g.materials[p.material] : null;
    return { vertices: v, indices: idx, material: mat };
  }));

  // imágenes
  const images = [];
  for (const im of g.images || []) {
    const bv = g.bufferViews[im.bufferView];
    const blob = new Blob([new Uint8Array(bin, bv.byteOffset || 0, bv.byteLength)], { type: im.mimeType });
    images.push(await createImageBitmap(blob, { colorSpaceConversion: 'none' }));
  }
  const textureImage = (mat) => {
    const t = mat?.pbrMetallicRoughness?.baseColorTexture;
    if (!t) return null;
    return images[g.textures[t.index].source] || null;
  };

  const nodes = {};
  (g.nodes || []).forEach((n, i) => {
    nodes[n.name || `node${i}`] = {
      mesh: n.mesh !== undefined ? meshes[n.mesh] : null,
      translation: n.translation || [0, 0, 0],
      rotation: n.rotation || [0, 0, 0, 1],
      scale: n.scale || [1, 1, 1],
      children: n.children || [],
    };
  });
  return { json: g, nodes, meshes, images, textureImage };
}
