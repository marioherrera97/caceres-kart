#!/usr/bin/env python3
"""Reconstruye el entorno real de Cáceres Kart a partir de datos abiertos del IGN (CC BY 4.0 scne.es):

  · ortofoto PNOA máxima actualidad  -> trazado y anchura del asfalto, color del suelo, árboles, coches
  · MDT05 / MDT25 / MDT200           -> relieve exterior y perfil real del horizonte
  · MDSnE / MDSnV 2,5 m (LiDAR)      -> altura de edificios y vegetación
  · src/elevationData.js             -> rejilla LiDAR de 1 m del circuito (ya existente)

Salida: src/trackData.js, src/sceneData.js, assets/scene/{ortho,wide,mask}.*, assets/scene/terrain.bin
Uso: python3 tools/build_scene.py [carpeta_de_descargas]   (numpy, scipy, opencv, pillow)
"""
import json, pathlib, sys, urllib.request
import numpy as np, cv2
from PIL import Image
from scipy.ndimage import map_coordinates, gaussian_filter, gaussian_filter1d as gf, distance_transform_edt, maximum_filter
from scipy.spatial import cKDTree

ROOT = pathlib.Path(__file__).resolve().parent.parent
CACHE = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / '.cache'); CACHE.mkdir(exist_ok=True)
E0, N0 = 224489, 4360983
G = json.loads((lambda s: s[s.index('{'):s.rindex('}') + 1])((ROOT / 'src/terrainData.js').read_text()))['georef'] if (ROOT / 'src/terrainData.js').exists() else \
    {'R': [[0.994485, 0.104876], [-0.104876, 0.994485]], 'scale': 0.968267, 't': [224488.78, 4360982.77]}
R, SC, T0 = np.array(G['R']), G['scale'], np.array(G['t'])

def en(x, z):  # local (x este, z sur) -> ETRS89 UTM30
    x, z = np.asarray(x, float), np.asarray(z, float)
    return SC * (R[0, 0] * x - R[0, 1] * z) + T0[0], SC * (R[1, 0] * x - R[1, 1] * z) + T0[1]
def local(e, n):
    q = np.linalg.solve(R, np.stack([np.ravel(e) - T0[0], np.ravel(n) - T0[1]])) / SC
    return q[0], -q[1]

# ---------- descargas ----------
def fetch(name, url):
    p = CACHE / name
    if not p.exists():
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'caceres-kart'}), timeout=300) as r: p.write_bytes(r.read())
    return p
def ortho(name, half, px=4000):
    p = fetch(name, 'https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=OI.OrthoimageCoverage&STYLES=&CRS=EPSG:25830'
              f'&BBOX={E0-half},{N0-half},{E0+half},{N0+half}&WIDTH={px}&HEIGHT={px}&FORMAT=image/jpeg')
    return cv2.imread(str(p)), half, px / (2 * half)
def grid(name, host, cov, half):
    t = fetch(name, f'https://{host}?service=WCS&request=GetCoverage&version=2.0.1&CoverageId={cov}&subset=x({E0-half},{E0+half})&subset=y({N0-half},{N0+half})&format=application/asc').read_text('latin-1')
    b = t[t.index('ncols'):].split('--wcs')[0].split(); h, i = {}, 0
    while b[i][0].isalpha(): h[b[i].lower()] = float(b[i + 1]); i += 2
    nc, nr = int(h['ncols']), int(h['nrows'])
    return h, np.array(b[i:i + nc * nr], float).reshape(nr, nc)
def gsample(gr, e, n, order=1):
    h, Z = gr
    return map_coordinates(Z, [(Z.shape[0] - 1) - ((n - h['yllcorner']) / h['cellsize'] - .5), (e - h['xllcorner']) / h['cellsize'] - .5], order=order, mode='nearest')
def osample(o, x, z, order=1):  # color de la ortofoto en coordenadas locales
    im, half, k = o; e, n = en(x, z)
    return np.stack([cv2.remap(im[..., c], ((e - E0 + half) * k - .5).astype(np.float32), ((N0 + half - n) * k - .5).astype(np.float32), cv2.INTER_AREA if order == 0 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE) for c in range(3)], -1)

near, mid, wide = ortho('orto.jpg', 200), ortho('orto_1200.jpg', 600), ortho('orto_wide.jpg', 1000)
MDT = 'servicios.idee.es/wcs-inspire/mdt'; MDS = 'wcs-mds.idee.es/mds'
m5 = grid('mdt5.asc', MDT, 'Elevacion25830_5', 1700); m25 = grid('mdt25.asc', MDT, 'Elevacion25830_25', 9000); m200 = grid('mdt200.asc', MDT, 'Elevacion25830_200', 60000)
veg = grid('mdsn_v025.asc', MDS, 'mdsn_v025', 600); bld = grid('mdsn_e025.asc', MDS, 'mdsn_e025', 600)

# ---------- trazado: bordes del asfalto sobre la ortofoto ----------
src = json.loads((lambda s: s[s.index('{'):s.rindex('}') + 1])((ROOT / 'src/trackData.js').read_text()))
def npx(x, z): e, n = en(x, z); return (e - E0 + near[1]) * near[2], (N0 + near[1] - n) * near[2]
def frame(P): T = np.roll(P, -1, 0) - np.roll(P, 1, 0); T /= np.linalg.norm(T, axis=1)[:, None]; return T, np.stack([T[:, 1], -T[:, 0]], 1)
def resample(X, n=None):
    X = np.vstack([X, X[:1]]); s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(X[:, :2], axis=0), axis=1))]; n = n or int(round(s[-1]))
    return np.stack([np.interp(np.arange(n) * s[-1] / n, s, X[:, k]) for k in range(X.shape[1])], 1), s[-1]
if not src.get('traced'):
    lab = cv2.cvtColor(near[0], cv2.COLOR_BGR2LAB).astype(np.float32); lab = [gaussian_filter(lab[..., k], 2) for k in range(3)]
    P, W = np.array(src['center']), np.array(src['width'])
    cx, cy = npx(*P.T); med = [np.median(map_coordinates(q, [cy, cx], order=1)) for q in lab]
    F = np.exp(-(((lab[1] - med[1]) / 3) ** 2 + ((lab[2] - med[2]) / 5) ** 2 + ((lab[0] - med[0]) / 28) ** 2) / 2)
    off = np.arange(1.6, 6.2, .05)
    def edges(P, W0):
        _, N = frame(P); n = len(P); out = []
        for sg in (1, -1):
            def m(o): u, v = npx(*(P + N * sg * o).T); return map_coordinates(F, [v, u], order=1)
            C = gf(np.array([np.mean([m(o - d) for d in (.15, .4, .7, 1.)], 0) - np.mean([m(o + d) for d in (.15, .4, .7)], 0) - .05 * np.abs(o - W0 / 2) for o in off]).T, 1.2, axis=0, mode='wrap')
            C = np.vstack([C] * 3); D = C.copy(); B = np.zeros(C.shape, int); K = 2; I = np.arange(len(off))
            for i in range(1, len(C)):   # camino óptimo suave (programación dinámica)
                S = np.stack([np.pad(D[i - 1], K, constant_values=-1e9)[K + k:K + k + len(off)] - .12 * abs(k) for k in range(-K, K + 1)]); j = S.argmax(0)
                D[i] += S[j, I]; B[i] = np.clip(I + j - K, 0, len(off) - 1)
            j, path = D[-1].argmax(), []
            for i in range(len(C) - 1, -1, -1): path.append(j); j = B[i][j]
            out.append(off[np.array(path[::-1])[n:2 * n]])
        return N, out
    for _ in range(4):
        N, (l, r) = edges(P, W); l, r = gf(l, 2.4, mode='wrap'), gf(r, 2.4, mode='wrap')
        X = np.c_[P + N * ((l - r) / 2)[:, None], l + r]
        for k in (0, 1): X[:, k] = gf(X[:, k], 1.5, mode='wrap')
        X, L = resample(X, len(P)); P, W = X[:, :2], X[:, 2]
    # suavizado adicional en rectas (el borde irregular del césped no es una curva)
    A, L = resample(np.c_[P, W]); a = np.unwrap(np.arctan2(*frame(A[:, :2])[0].T)); kap = np.abs(gf(np.gradient(a), 4, mode='nearest')); w = np.clip((1 / 28 - kap) * 60, 0, 1)
    w = gf(w, 4, mode='wrap')
    for k in (0, 1): A[:, k] = A[:, k] * (1 - w) + gf(A[:, k], 6, mode='wrap') * w
    A[:, 2] = gf(A[:, 2], 3, mode='wrap'); A, L = resample(A)
    # la salida (índice 0) se coloca en el pórtico real, visible en la ortofoto
    gx, gz = local(E0 - 200 + 137.4, N0 + 200 - 225.2); i0 = int(np.argmin(np.hypot(A[:, 0] - gx, A[:, 1] - gz)))
    i0 -= 8   # la línea de meta pintada está unos 8 m antes del pórtico
    A = np.roll(A, -i0, 0); P, W = A[:, :2], A[:, 2]
    src = {'traced': 'PNOA', 'length': round(float(L), 2), 'center': np.round(P, 3).tolist(), 'width': np.round(W, 3).tolist()}
    (ROOT / 'src/trackData.js').write_text('// Generado por tools/build_scene.py — trazado y anchura medidos sobre la ortofoto PNOA (IGN, CC BY 4.0)\nexport default ' + json.dumps(src, separators=(',', ':')) + ';\n')
P, W = np.array(src['center']), np.array(src['width']); T, N = frame(P)
print('trazado', len(P), 'm; anchura', W.min(), np.median(W), W.max(), 'extensión', P.min(0), P.max(0))

# ---------- suelo ----------
HN, HW = 144.0, 1000.0     # semilados (m) de las texturas cercana y lejana
def tex(o, half, px, name, q, pre=0):
    a = (np.arange(px) + .5) / px * 2 * half - half; X, Z = np.meshgrid(a, a)
    if pre: o = (cv2.GaussianBlur(o[0], (0, 0), pre), o[1], o[2])
    im = np.clip(osample(o, X, Z), 0, 255).astype(np.uint8); Image.fromarray(im[..., ::-1]).save(ROOT / 'assets/scene' / name, quality=q, method=6); return im
near_im = tex(near, HN, 2048, 'ortho.webp', 84); tex(wide, HW, 2048, 'wide.webp', 80, .7)

n = 1024; a = (np.arange(n) + .5) / n * 2 * HN - HN; X, Z = np.meshgrid(a, a)
poly = np.zeros((n * 2, n * 2), np.uint8); S = lambda p: np.round((p + HN) / (2 * HN) * n * 2 * 16 - 8).astype(np.int32)
for i in range(len(P)):
    j = (i + 1) % len(P); q = np.array([P[i] + N[i] * W[i] / 2, P[j] + N[j] * W[j] / 2, P[j] - N[j] * W[j] / 2, P[i] - N[i] * W[i] / 2]); cv2.fillConvexPoly(poly, S(q), 1, shift=4)
d = (distance_transform_edt(poly == 0) - distance_transform_edt(poly == 1)) * (HN / n); d = cv2.resize(d.astype(np.float32), (n, n), interpolation=cv2.INTER_AREA)
Image.fromarray(np.clip(128 + d * 12, 0, 255).astype(np.uint8)).save(ROOT / 'assets/scene/sdf.webp', quality=92, method=6)

# ---------- relieve: LiDAR 1 m dentro del recinto + MDT05 fuera ----------
s = (ROOT / 'src/elevationData.js').read_text() if (ROOT / 'src/elevationData.js').exists() else None
if s: 
    datum = float(s.split('datum = ')[1].split(',')[0]); mm = np.array(s[s.index('[') + 1:s.rindex(']')].replace('\n', '').strip(', ').split(','), np.int32).reshape(361, 361) / 1000
    np.savez_compressed(ROOT / 'tools/lidar_1m.npz', mm=(mm * 1000).round().astype(np.int16), datum=datum)
q = np.load(ROOT / 'tools/lidar_1m.npz'); mm, datum = q['mm'] / 1000, float(q['datum'])
m5s = (m5[0], gaussian_filter(m5[1], 1.6)); g1 = np.arange(-180, 181.); X, Z = np.meshgrid(g1, g1); mdt = gsample(m5s, *en(X, Z), 3) - datum
dt = cKDTree(P).query(np.c_[X.ravel(), Z.ravel()])[0].reshape(X.shape)
sel = dt < 12; bias = np.median((mm - mdt)[sel]); print('LiDAR - MDT05 cerca de la pista: mediana %.2f m, sd %.2f' % (bias, (mm - mdt)[sel].std()))
w = np.clip((34 - dt) / 18, 0, 1); w = w * w * (3 - 2 * w); H1 = mm * w + (mdt + bias) * (1 - w); H1 = gaussian_filter(H1, .8)
NW, SW = 301, 10.0; g2 = (np.arange(NW) - 150) * SW; X, Z = np.meshgrid(g2, g2); H2 = gsample(m5s, *en(X, Z), 3) - datum + bias
open(ROOT / 'assets/scene/terrain.bin', 'wb').write(np.clip(H1 * 1000, -32767, 32767).round().astype('<i2').tobytes() + np.clip(H2 * 100, -32767, 32767).round().astype('<i2').tobytes())
hc = map_coordinates(H1, [P[:, 1] + 180, P[:, 0] + 180], order=3); print('altura del eje: %.2f a %.2f m; pendiente máx %.1f%%' % (hc.min(), hc.max(), 100 * np.abs(np.diff(gf(hc, 2, mode='wrap'))).max()))

# ---------- perfil real del horizonte ----------
az = np.arange(720) / 720 * 2 * np.pi; eye = datum + 1.5; bands = []
for gr, r0, r1, dr in ((m25, 1500, 5000, 25), (m200, 5000, 14000, 100), (m200, 14000, 58000, 150)):
    r = np.arange(r0, r1, dr)[:, None]; lx, lz = r * np.cos(az), r * np.sin(az); e, nn = en(lx, lz)
    h = gsample(gr, e, nn) - eye - r * SC * r * SC / (2 * 6371000 / .87); bands.append(np.round(gf((h / (r * SC)).max(0), .8, mode='wrap'), 5).tolist())
print('horizonte (°):', [round(np.degrees(max(b)), 2) for b in bands])

# ---------- árboles: manchas oscuras de la ortofoto + altura LiDAR ----------
road_px = lambda x, y: local(E0 - 200 + x / 4, N0 + 200 - y / 4)  # coordenadas de una ortofoto de 1600 px
rx, rz = road_px(np.array([375, 1580]), np.array([215, 856])); rd = np.array([rx[1] - rx[0], rz[1] - rz[0]]); rd /= np.linalg.norm(rd)
kd = cKDTree(P); trees = []
in_fence = lambda x, z: x > -62 and not (x < -40 and z < -20)
def blobs(o, thr, rmin, rmax, inner, outer):
    im, half, k = o; lb = cv2.cvtColor(im, cv2.COLOR_BGR2LAB).astype(np.float32); sg = .55 * k
    L_ = gaussian_filter(lb[..., 0], sg); bg = cv2.GaussianBlur(cv2.resize(L_, None, fx=.1, fy=.1, interpolation=cv2.INTER_AREA), (0, 0), 12 * k * .1); bg = cv2.resize(bg, (L_.shape[1], L_.shape[0]))
    M = (L_ < thr) & (L_ < bg - 22); D = distance_transform_edt(M) / k
    pk = (D == maximum_filter(D, size=int(2.6 * k) | 1)) & (D > rmin * .55); v, u = np.nonzero(pk)
    x, z = local(E0 - half + (u + .5) / k, N0 + half - (v + .5) / k); rr = np.hypot(x, z); r = D[v, u]
    for x, z, rr, r in sorted(zip(x, z, rr, r), key=lambda t: -t[3]):
        if not inner <= rr < outer: continue
        dd, i = kd.query((x, z))
        if dd < W[i] / 2 + 1.5 or abs((x - rx[0]) * rd[1] - (z - rz[0]) * rd[0]) < 8: continue
        if dd < 40 and r * 1.35 < 1.5 and rr < 120 and in_fence(x, z): continue   # calvas del césped, no arbustos
        if any((x - q[0]) ** 2 + (z - q[1]) ** 2 < (1.1 * (r + q[3])) ** 2 for q in trees[-260:]): continue
        r = float(np.clip(r * 1.35, rmin, rmax)); h = float(np.clip(gsample(veg, *map(np.atleast_1d, en(x, z)))[0], 0, 12)) if rr < 550 else 0
        trees.append([round(float(x), 1), round(float(z), 1), round(max(h, 1.35 * r + .8), 1), round(r, 1)])
blobs(near, 105, .8, 4.5, 0, 185); a_ = len(trees); blobs(mid, 100, 1.5, 6, 185, 560); b_ = len(trees); blobs(wide, 95, 2.2, 7, 560, 960); n0 = len(trees); trees = trees[:a_] + trees[a_:b_][:900] + trees[b_:][:700]; print('árboles', a_, b_ - a_, n0 - b_, '->', len(trees))

# ---------- objetos identificados a mano en la ortofoto (px de una vista 1600x1600 = 400 m) ----------
def quad(pts, h, roof, kind, name=''):   # recorte ampliado de la zona de boxes: escala 16 px/m, origen (80 m, 120 m)
    x, z = local(*np.array([(E0 - 200 + 80 + u / 16, N0 + 200 - 120 - v / 16) for u, v in pts]).T); return {'q': np.round(np.c_[x, z], 2).tolist(), 'h': h, 'roof': roof, 'kind': kind}
buildings = [
    quad([(820, 460), (945, 530), (745, 825), (630, 745)], 3.3, [172, 84, 78], 'gable'),
    quad([(945, 530), (1000, 575), (818, 870), (745, 825)], 2.8, [140, 108, 108], 'flat'),
    quad([(505, 262), (742, 495), (660, 612), (392, 400)], 2.9, [196, 200, 198], 'open'),
    quad([(495, 515), (645, 635), (600, 705), (440, 590)], 3.1, [238, 240, 244], 'gable'),
    quad([(475, 680), (598, 758), (430, 945), (330, 862)], 3.2, [178, 88, 82], 'gable'),
    quad([(600, 758), (622, 790), (470, 965), (430, 945)], 2.6, [142, 184, 158], 'open'),
    quad([(670, 855), (822, 965), (735, 1085), (583, 975)], 3.0, [92, 146, 142], 'hip'),
    quad([(425, 1000), (652, 1195), (572, 1310), (310, 1105)], 3.4, [170, 84, 80], 'gable'),
    quad([(243, 1153), (503, 1383), (452, 1432), (195, 1205)], 2.8, [86, 142, 138], 'flat'),
    quad([(950, 685), (1005, 725), (950, 805), (905, 765)], 2.4, [236, 238, 242], 'open'),
    quad([(870, 785), (935, 825), (880, 900), (830, 860)], 2.4, [236, 238, 242], 'open'),
    quad([(135, 480), (205, 478), (210, 578), (140, 580)], 2.5, [225, 226, 230], 'flat')]
pk = lambda L_: np.round(np.stack(road_px(*np.array(L_, float).T), 1), 2).tolist()
cars = pk([(523,350),(535,371),(587,383),(616,415),(628,420),(641,428),(654,436),(690,421),(687,455),(715,470),(742,488),(767,479),(770,504),(795,516),(808,524),(835,539),(850,545),(863,556),(878,563),(897,571),(912,578),(300,667),(363,571),(344,748)])
C = lambda L_: pk([((u + 1150) / 2.5, (v + 1200) / 2.5) for u, v in L_])  # recorte 1:10 cm del circuito
scene = {'credit': 'Obra derivada de PNOA y LiDAR-PNOA, MDT y MDS, CC BY 4.0 scne.es', 'near': HN, 'wide': HW, 'terrain': {'n1': 361, 'r1': 180, 'n2': NW, 's2': SW, 'datum': datum},
  'horizon': bands, 'trees': trees, 'buildings': buildings, 'cars': cars, 'road': [[round(float(rx[0]), 2), round(float(rz[0]), 2)], [round(float(rx[1]), 2), round(float(rz[1]), 2)]],
  'gantry': C([(183, 1102), (268, 1000)]), 'arch': C([(870, 278), (928, 176)]), 'waterBarrier': C([(1772, 838), (1628, 950)]),
  'fences': [C([(-60, 890), (180, 1112), (420, 1345), (640, 1545), (780, 1575), (905, 1535), (1200, 1318), (1480, 1068), (1640, 948), (1815, 775), (1800, 640), (1510, 458), (1240, 312), (800, 118), (640, 48)])]}
(ROOT / 'src/sceneData.js').write_text('// Generado por tools/build_scene.py — no editar a mano\nexport default ' + json.dumps(scene, separators=(',', ':')) + ';\n')
