#!/usr/bin/env python3
"""Genera src/terrainData.js: relieve real del circuito a partir del MDT del IGN (PNOA-LiDAR).

1. Georreferencia el trazado local (x = este, z = sur, metros) ajustándolo (ICP con escala) al
   trazado del circuito en OpenStreetMap (way 178568125, «Cáceres Kart»).
2. Descarga el Modelo Digital del Terreno MDT05 (malla de 5 m obtenida de la clase suelo del
   PNOA-LiDAR) por WCS del IGN: https://servicios.idee.es/wcs-inspire/mdt (CC BY 4.0, © IGN).
3. Suaviza el escalonado de 1 m que trae el MDT (gaussiana σ = 5 m), lo remuestrea en una malla
   local de 4 m y guarda alturas relativas a la línea de meta (cm, Int16 en base64).

Uso: python3 tools/build_terrain.py        (requiere numpy, scipy, pyproj; red)
"""
import base64, json, pathlib, urllib.request
import numpy as np
from pyproj import Transformer
from scipy.ndimage import gaussian_filter, map_coordinates
from scipy.spatial import cKDTree

ROOT = pathlib.Path(__file__).resolve().parent.parent
UA = {'User-Agent': 'caceres-kart/1.0 (github.com/marioherrera97/caceres-kart)'}
START_INDEX = 330          # debe coincidir con src/track.js
STEP, HALF = 4.0, 364.0    # malla local (m)
SIGMA_M = 5.0

def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()

s = (ROOT / 'src/trackData.js').read_text()
track = json.loads(s[s.index('{'):s.rindex('}') + 1])
P = np.array(track['center'])

# --- 1. georreferencia con el trazado de OSM ---
osm = json.loads(get('https://nominatim.openstreetmap.org/lookup?osm_ids=W178568125&format=geojson&polygon_geojson=1'))
ring = osm['features'][0]['geometry']['coordinates'][0]
tr = Transformer.from_crs(4326, 25830, always_xy=True)
O = np.array([tr.transform(lon, lat) for lon, lat in ring])
D = np.concatenate([np.linspace(a, b, max(2, int(np.linalg.norm(b - a) / 0.5)), endpoint=False) for a, b in zip(O[:-1], O[1:])])
kd = cKDTree(D)
L = np.stack([P[:, 0], -P[:, 1]], 1)  # (este, norte) aproximado
best = None
for a0 in np.radians(np.arange(-30, 31, 5)):
    R = np.array([[np.cos(a0), -np.sin(a0)], [np.sin(a0), np.cos(a0)]]); sc = 1.0
    t = D.mean(0) - (R @ L.T).T.mean(0)
    for _ in range(60):
        dist, idx = kd.query(sc * (R @ L.T).T + t); Y = D[idx]
        A, B = L - L.mean(0), Y - Y.mean(0)
        U, S, Vt = np.linalg.svd(B.T @ A); Rn = U @ Vt
        if np.linalg.det(Rn) < 0: break
        R = Rn; sc = S.sum() / (A ** 2).sum(); t = Y.mean(0) - sc * (R @ L.mean(0))
    err = float(np.sqrt(np.mean(dist ** 2)))
    if best is None or err < best[0]: best = (err, R, sc, t)
err, R, sc, t = best
print(f'georreferencia: rms {err:.2f} m, escala {sc:.4f}, giro {np.degrees(np.arctan2(R[1, 0], R[0, 0])):.2f}°')
def to_utm(x, z):
    L = np.stack([np.ravel(x), -np.ravel(z)], 1)
    return sc * (R @ L.T).T + t

# --- 2. MDT05 por WCS ---
E0, N0 = t.round()
m = HALF * 1.6
url = ('https://servicios.idee.es/wcs-inspire/mdt?service=WCS&request=GetCoverage&version=2.0.1'
       f'&CoverageId=Elevacion25830_5&subset=x({E0 - m:.0f},{E0 + m:.0f})&subset=y({N0 - m:.0f},{N0 + m:.0f})&format=application/asc')
raw = get(url).decode('latin-1')
body = raw[raw.index('ncols'):].split('--wcs')[0].split()  # respuesta multipart: cabecera MIME + ASCII grid
hdr, i = {}, 0
while not body[i][0].isdigit() and body[i][0] != '-':
    hdr[body[i].lower()] = float(body[i + 1]); i += 2
nc, nr, cs = int(hdr['ncols']), int(hdr['nrows']), hdr['cellsize']
Z = np.array(body[i:i + nc * nr], float).reshape(nr, nc)
Z = gaussian_filter(Z, SIGMA_M / cs)
def sample(x, z):
    en = to_utm(x, z)
    col = (en[:, 0] - hdr['xllcorner']) / cs - 0.5
    row = (nr - 1) - ((en[:, 1] - hdr['yllcorner']) / cs - 0.5)
    return map_coordinates(Z, [row, col], order=3, mode='nearest')

# --- 3. malla local relativa a la meta ---
n = int(round(2 * HALF / STEP)) + 1
g = -HALF + np.arange(n) * STEP
X, Zz = np.meshgrid(g, g)                       # fila = z, columna = x
H = sample(X, Zz).reshape(n, n)
start = P[START_INDEX]
h0 = float(sample(np.array([start[0]]), np.array([start[1]]))[0])
rel = np.clip(np.round((H - h0) * 100), -32000, 32000).astype('<i2')
hc = sample(P[:, 0], P[:, 1]) - h0
print(f'altura meta {h0:.2f} m; en el trazado de {hc.min():+.2f} a {hc.max():+.2f} m (desnivel {hc.max() - hc.min():.2f} m)')
out = {
    'source': 'MDT05 IGN (PNOA-LiDAR, clase suelo), WCS servicios.idee.es, CC BY 4.0. Georreferencia por ajuste al trazado de OSM.',
    'origin': -HALF, 'step': STEP, 'n': n, 'baseHeight': round(h0, 2),
    'georef': {'epsg': 25830, 'R': np.round(R, 6).tolist(), 'scale': round(float(sc), 6), 't': np.round(t, 2).tolist(), 'rms': round(err, 2)},
    'cm': base64.b64encode(rel.tobytes()).decode(),
}
(ROOT / 'src/terrainData.js').write_text('// Generado por tools/build_terrain.py — no editar a mano\nexport default ' + json.dumps(out, separators=(',', ':')) + ';\n')
print('escrito src/terrainData.js', len(out['cm']) // 1024, 'KB')
