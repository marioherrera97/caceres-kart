// One metre grid shared by rendering, cameras and tyre dynamics.
import { mm, radius } from './elevationData.js';

export function height(x, z) {
  if (Math.abs(x) >= radius || Math.abs(z) >= radius) return 0;
  x += radius; z += radius;
  const i = Math.floor(x), j = Math.floor(z), stride = 2 * radius + 1;
  const a = i + j * stride, b = a + stride, u = x - i, v = z - j;
  return ((mm[a] * (1 - u) + mm[a + 1] * u) * (1 - v)
        + (mm[b] * (1 - u) + mm[b + 1] * u) * v) / 1000;
}

export function slopes(x, z, sin, cos) {
  const dx = (height(x + 1, z) - height(x - 1, z)) / 2;
  const dz = (height(x, z + 1) - height(x, z - 1)) / 2;
  return { forward: dx * sin + dz * cos, left: dx * cos - dz * sin };
}

export function drape(builder) {
  const v = builder.v;
  for (let i = 0; i < v.length; i += 11) {
    const x = v[i], z = v[i + 2];
    // The original asphalt sits 3 cm above the grass. Align its top with the survey.
    v[i + 1] -= 0.03;
    if (Math.abs(x) >= radius || Math.abs(z) >= radius) continue;
    v[i + 1] += height(x, z);
    // Inverse transpose of the local vertical displacement.
    const { forward, left } = slopes(x, z, 0, 1);
    const nx = v[i + 3] - left * v[i + 4], ny = v[i + 4], nz = v[i + 5] - forward * ny;
    const length = Math.hypot(nx, ny, nz) || 1;
    v[i + 3] = nx / length; v[i + 4] = ny / length; v[i + 5] = nz / length;
  }
}
