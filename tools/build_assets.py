#!/usr/bin/env python3
"""Recursos ligeros para el motor gráfico: cielo real, atlas de follaje, ruido y kart simplificado para rivales.
  · cielo: «Kloofendal 48d Partly Cloudy (Pure Sky)», Greg Zaal / Poly Haven, CC0
Uso: python3 tools/build_assets.py carpeta_de_descargas   (numpy, opencv, pillow, cairocffi, scipy, fast-simplification)"""
import sys, pathlib, json, struct, io
import numpy as np, cv2, cairocffi as cairo
from PIL import Image
from scipy.spatial import cKDTree
ROOT = pathlib.Path(__file__).resolve().parent.parent; OUT = ROOT / 'assets/scene'; REF = pathlib.Path(sys.argv[1]); rng = np.random.default_rng(7)

# ---------- cielo ----------
a = cv2.imread(str(REF / 'kloofendal_48d_partly_cloudy_puresky.hdr'), -1)[..., ::-1]; H, W = a.shape[:2]
SUN_AZ = np.degrees(np.arctan2(.55, -.42)); u0 = 214.19; a = np.roll(a, int(round((SUN_AZ - u0) / 360 * W)), 1)
row = lambda el: (90 - el) / 180 * H
up = a[:int(row(-3))]
lin = np.clip(up * .62, 0, 2.0) / 2.0
for w, h, n in ((4096, 1024, 'sky_2k.webp'), (2048, 512, 'sky_1k.webp')):
    im = cv2.resize(lin.astype(np.float32), (w, h), interpolation=cv2.INTER_AREA) ** (1 / 2.2) * 255; im = im + rng.uniform(-.5, .5, im.shape)
    Image.fromarray(np.clip(im, 0, 255).round().astype(np.uint8)).save(OUT / n, quality=93, method=6)
el = np.radians(90 - (np.arange(H // 2) + .5) / H * 180); sky = np.clip(a[:H // 2] * .62, 0, 4); wt = np.sin(el) * np.cos(el)
print('irradiancia media del cielo', ((sky.mean(1) * wt[:, None]).sum(0) / wt.sum()).round(3), 'horizonte', sky[int(row(4)):int(row(1))].mean((0, 1)).round(3), 'cénit', sky[:200].mean((0, 1)).round(3))

# ---------- atlas de follaje (2x2): encina densa, encina rala, retama, hierba seca alta ----------
S = 512; atlas = np.zeros((2 * S, 2 * S, 4), np.uint8)
def tile(draw, bg):
    sf = cairo.ImageSurface(cairo.FORMAT_ARGB32, S, S); c = cairo.Context(sf); draw(c)
    p = np.frombuffer(sf.get_data(), np.uint8).reshape(S, S, 4).astype(np.float32); al = p[..., 3:] / 255; rgb = np.where(al > .02, p[..., 2::-1] / np.maximum(al, .02), 0)
    w = al.copy(); acc = rgb * al
    for s in (3, 9, 30, 90): # sangrado de color hacia lo transparente (evita halos en los mipmaps)
        b, bw = cv2.GaussianBlur(acc, (0, 0), s), cv2.GaussianBlur(w[..., 0], (0, 0), s)[..., None]; rgb = np.where(al > .5, rgb, np.where((bw > .01) & (rgb.sum(-1, keepdims=True) < 3), b / np.maximum(bw, 1e-3), rgb))
    rgb = np.where(rgb.sum(-1, keepdims=True) < 3, np.array(bg, float), rgb); return np.dstack([np.clip(rgb, 0, 255), p[..., 3]]).astype(np.uint8)
def leaf(c, x, y, l, w, ang, col):
    c.save(); c.translate(x, y); c.rotate(ang); c.move_to(0, 0); c.curve_to(l * .3, -w, l * .75, -w * .9, l, 0); c.curve_to(l * .75, w * .9, l * .3, w, 0, 0)
    c.set_source_rgb(*np.clip(col, 0, 1)); c.fill(); c.set_source_rgba(*np.clip(np.array(col) * 1.35 + .03, 0, 1), .7); c.set_line_width(1); c.move_to(0, 0); c.line_to(l * .95, 0); c.stroke(); c.restore()
def oak(n, spread):
    def f(c):
        for k in range(26):
            a = rng.uniform(0, 2 * np.pi); r = rng.uniform(.2, spread) * S * .46; c.set_source_rgb(.27, .22, .16); c.set_line_width(rng.uniform(2, 5)); c.move_to(S / 2, S / 2); c.curve_to(S / 2 + r * .4 * np.cos(a + .3), S / 2 + r * .4 * np.sin(a + .3), S / 2 + r * .7 * np.cos(a), S / 2 + r * .7 * np.sin(a), S / 2 + r * np.cos(a), S / 2 + r * np.sin(a)); c.stroke()
        cl = [(rng.uniform(0, 2 * np.pi), spread * S * .40 * np.sqrt(rng.uniform(0, 1)), rng.uniform(24, 52)) for _ in range(34)]
        for k in range(n):
            d = k / n; a, r, s = cl[rng.integers(len(cl))]; x, y = S / 2 + r * np.cos(a) + rng.normal(0, s * .6), S / 2 + r * np.sin(a) + rng.normal(0, s * .6)
            if (x - S / 2) ** 2 + (y - S / 2) ** 2 > (S * .465) ** 2: continue
            b = (.35 + .65 * d) * rng.uniform(.8, 1.2); g = rng.uniform(0, 1); col = np.array([.30 + .08 * g, .37 + .05 * g, .22 + .02 * g]) * b * 1.15; leaf(c, x, y, rng.uniform(13, 24), rng.uniform(4.5, 7), rng.uniform(0, 2 * np.pi), col)
    return f
def broom(c):
    for k in range(1500):
        a = -np.pi / 2 + rng.normal(0, .55); r = rng.uniform(.45, .96) * S; x0 = S / 2 + rng.normal(0, 28); d = k / 1500; col = np.array([.42, .47, .24]) * (.4 + .7 * d) * rng.uniform(.8, 1.2)
        c.set_source_rgb(*np.clip(col, 0, 1)); c.set_line_width(rng.uniform(1.6, 3.2)); c.move_to(x0, S); c.curve_to(x0 + .3 * r * np.cos(a), S + .4 * r * np.sin(a), S / 2 + .7 * r * np.cos(a) , S + .7 * r * np.sin(a), S / 2 + r * np.cos(a) * .9, S + r * np.sin(a)); c.stroke()
def dry(c):
    for k in range(420):
        x0 = rng.uniform(.06, .94) * S; h = rng.uniform(.35, .97) * S; b = rng.normal(0, .16) * h; d = k / 420; col = np.array([.80, .68, .42]) * (.55 + .5 * d) * rng.uniform(.85, 1.12)
        c.set_source_rgb(*np.clip(col, 0, 1)); c.set_line_width(rng.uniform(1.6, 3.4)); c.move_to(x0, S); c.curve_to(x0, S - h * .5, x0 + b * .5, S - h * .8, x0 + b, S - h); c.stroke()
        if rng.random() < .4: c.save(); c.translate(x0 + b, S - h); c.rotate(b / h); c.scale(3.2, 13); c.arc(0, 0, 1, 0, 7); c.restore(); c.fill()
atlas[:S, :S] = tile(oak(2600, .95), (70, 84, 48)); atlas[:S, S:] = tile(oak(1300, 1.0), (70, 84, 48)); atlas[S:, :S] = tile(broom, (90, 100, 54)); atlas[S:, S:] = tile(dry, (180, 150, 95))
Image.fromarray(atlas).save(OUT / 'foliage.webp', quality=88, method=6, exact=True)

# ---------- ruido repetible (R fbm suave, G fbm medio, B grano, A celdas/grietas) ----------
n = 256; f = np.fft.fftfreq(n) * n; fr = np.hypot(*np.meshgrid(f, f))
def spec(lo, hi, p):
    q = np.fft.fft2(rng.normal(size=(n, n))) * np.where((fr >= lo) & (fr <= hi), 1 / np.maximum(fr, 1) ** p, 0); r = np.fft.ifft2(q).real; r = (r - r.mean()) / r.std(); return np.clip(.5 + r * .19, 0, 1)
pts = rng.uniform(0, n, (46, 2)); t = np.concatenate([pts + [i * n, j * n] for i in (-1, 0, 1) for j in (-1, 0, 1)]); wp = np.dstack([spec(2, 24, 1.4), spec(2, 24, 1.4)]) * 34; g = np.dstack(np.meshgrid(np.arange(n), np.arange(n))) + wp
dd = cKDTree(t).query(g.reshape(-1, 2), k=2)[0]; crack = np.clip((dd[:, 1] - dd[:, 0]).reshape(n, n) / 6, 0, 1)
Image.fromarray((np.dstack([spec(1, 12, 1.6), spec(4, 60, 1.3), spec(24, 128, .4), crack]) * 255).astype(np.uint8)).save(OUT / 'noise.png')

# ---------- kart simplificado con color por vértice (rivales) ----------
import fast_simplification
b = (ROOT / 'assets/kart.glb').read_bytes(); l = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + l]); bn = b[28 + l:]
def acc(i):
    A = j['accessors'][i]; bv = j['bufferViews'][A['bufferView']]; dt = {5126: '<f4', 5123: '<u2', 5125: '<u4'}[A['componentType']]; c = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[A['type']]
    o = bv.get('byteOffset', 0) + A.get('byteOffset', 0); st = bv.get('byteStride', 0) or np.dtype(dt).itemsize * c
    return np.stack([np.frombuffer(bn, dt, A['count'], 0) if False else np.ndarray((A['count'],), dt, bn, o + k * np.dtype(dt).itemsize, (st,)) for k in range(c)], 1)
im = j['images'][0]; bv = j['bufferViews'][im['bufferView']]; tx = np.asarray(Image.open(io.BytesIO(bn[bv.get('byteOffset', 0):][:bv['byteLength']])).convert('RGB')).astype(np.float32)
def part(names, target):
    V, F, U, o = [], [], [], 0
    for nd in j['nodes']:
        if nd.get('name') not in names: continue
        p = j['meshes'][nd['mesh']]['primitives'][0]; v = acc(p['attributes']['POSITION']) + (np.array(nd.get('translation', [0, 0, 0])) if not nd['name'].startswith('wheel') else 0)
        V.append(v); U.append(acc(p['attributes']['TEXCOORD_0'])); F.append(acc(p['indices']).reshape(-1, 3).astype(int) + o); o += len(v)
    V, F, U = np.vstack(V), np.vstack(F), np.vstack(U)
    key = np.round(V, 5); uq, inv = np.unique(key, axis=0, return_inverse=True); inv = inv.ravel(); f2 = inv[F]; ok = (f2[:, 0] != f2[:, 1]) & (f2[:, 1] != f2[:, 2]) & (f2[:, 0] != f2[:, 2])
    pv, pf = fast_simplification.simplify(uq.astype(np.float32), f2[ok].astype(np.int32), target_reduction=max(0, 1 - target / ok.sum()), agg=5)
    A, B, C = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]; k = 14; r1, r2 = rng.random((2, len(F), k)); s = np.sqrt(r1); w = np.stack([1 - s, s * (1 - r2), s * r2], -1)
    sp = (w[..., 0:1] * A[:, None] + w[..., 1:2] * B[:, None] + w[..., 2:] * C[:, None]).reshape(-1, 3); su = (w[..., 0:1] * U[F[:, 0]][:, None] + w[..., 1:2] * U[F[:, 1]][:, None] + w[..., 2:] * U[F[:, 2]][:, None]).reshape(-1, 2)
    px = np.clip((su * tx.shape[1]).astype(int), 0, tx.shape[1] - 1); sc = tx[px[:, 1], px[:, 0]]; kd = cKDTree(sp)
    t = pv[pf]; cen = t.mean(1, keepdims=True); q = t * .72 + cen * .28; ids = kd.query(q.reshape(-1, 3), k=5)[1]; col = np.median(sc[ids], 1)
    nr = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]); ar = np.linalg.norm(nr, axis=1, keepdims=True); fn = nr / np.maximum(ar, 1e-9)
    vn = np.zeros_like(pv); [np.add.at(vn, pf[:, c], nr) for c in range(3)]; vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-9); sm = vn[pf]; dt = (sm * fn[:, None]).sum(-1, keepdims=True); nn = np.where(dt > .55, sm, fn[:, None])
    P, Nn = t.reshape(-1, 3), nn.reshape(-1, 3); rec = np.zeros(len(P), dtype=[('p', '<i2', 3), ('pad', '<i2'), ('n', 'i1', 4), ('c', 'u1', 4)]); rec['p'] = np.round(P * 20000); rec['n'][:, :3] = np.round(Nn * 127); rec['c'][:, :3] = col
    uq, inv = np.unique(rec, return_inverse=True); print(names[0], 'triángulos', len(F), '->', len(pf), 'vértices', len(uq)); return uq, inv.ravel().astype('<u2')
parts = [part(['kart_body', 'hands', 'steering_wheel', 'arm_upper_L', 'arm_upper_R', 'arm_fore_L', 'arm_fore_R'], 8200), part(['driver_head'], 1500)]   # las ruedas se generan en world.js
hd = struct.pack('<I', len(parts)) + b''.join(struct.pack('<II', len(v), len(i)) for v, i in parts)
(OUT / 'rival.bin').write_bytes(hd + b''.join(v.tobytes() + i.tobytes() + (b'\0\0' if len(i) % 2 else b'') for v, i in parts))
