// Shared 1 m LiDAR grid for the driving model, cameras and autopilot.
import { height } from './elevation.js';
import { datum } from './elevationData.js';
export { height as heightAt };
export function slopeAt(x, z, e = 1) {
  return [(height(x + e, z) - height(x - e, z)) / (2 * e), (height(x, z + e) - height(x, z - e)) / (2 * e)];
}
export const terrainInfo = { source: 'PNOA 2023 EXT 741-4360 H29 NPC02', baseHeight: datum };
