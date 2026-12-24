/**
 * Luminosity density (Lsun/pc^3) on the CPU: used for normalisation and for
 * upper bounds in the star octree. shaders/common.wgsl holds the same formulas.
 *
 * Every smooth profile falls monotonically with |x|, |y| and |z| in the galaxy
 * frame, so its maximum over a box is its value at the point nearest the centre.
 */
import type { Galaxy } from "./catalog.ts";

export const MAP_SIZE = 2048;
export const MAX_SIZE = 512; // resolution of the CPU copy (maximum of 4x4 texels)
export const YOUNG_MAX = 8;
export const OLD_MAX = 2;

/** Max-pyramid of one map layer: [young, old] multipliers. */
export interface MaxMap { levels: { size: number; young: Float32Array; old: Float32Array }[]; mean: Float32Array }

export function buildMaxMap(young: Float32Array, old: Float32Array, mean: Float32Array): MaxMap {
  const levels = [{ size: MAX_SIZE, young, old }];
  for (let size = MAX_SIZE / 2; size >= 1; size /= 2) {
    const p = levels[levels.length - 1];
    const down = (s: Float32Array) => {
      const r = new Float32Array(size * size);
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const i = 2 * y * p.size + 2 * x;
          r[y * size + x] = Math.max(s[i], s[i + 1], s[i + p.size], s[i + p.size + 1]);
        }
      return r;
    };
    levels.push({ size, young: down(p.young), old: down(p.old) });
  }
  return { levels, mean };
}

/** Peak densities; same order as the GPU struct. */
export interface Peaks { thin: number; thick: number; young: number; bulge: number; bar: number; halo: number }

export function peaks(g: Galaxy, map: MaxMap): Peaks {
  const d = g.disc!;
  const vol = (share: number, v: number) => (share * g.L) / (v * 1e9); // kpc^3 -> pc^3
  const flat = (c: number[]) => vol(c[0], 2 * Math.PI * c[1] ** 2 * 2 * c[2]);
  // Mean of the young-star map weighted by the disc profile, so that the
  // spiral pattern redistributes the light without changing its total.
  let wSum = 0, mSum = 0;
  const s = MAX_SIZE, px = (2 * d.extent) / s;
  for (let j = 0; j < s; j += 2)
    for (let i = 0; i < s; i += 2) {
      const R = Math.hypot((i + 0.5) * px - d.extent, (j + 0.5) * px - d.extent);
      const w = Math.exp(-R / d.young[1]);
      wSum += w;
      mSum += w * map.mean[j * s + i];
    }
  const [hs, hc] = d.halo;
  let halo = 0;
  for (let i = 0; i < 2000; i++) {
    const r = ((i + 0.5) * d.rMax) / 2000;
    halo += ((4 * Math.PI * r * r * d.rMax) / 2000) * (1 + (r / hc) ** 2) ** -1.6;
  }
  const [bs, ba, bb, bc] = d.bulge, [rs, ra, rb, rc] = d.bar;
  return {
    thin: flat(d.thin), thick: flat(d.thick), young: flat(d.young) * (wSum / Math.max(mSum, 1e-9)),
    bulge: vol(bs, 8 * Math.PI * ba * bb * bc * 1.13), bar: vol(rs, (2 * Math.PI) ** 1.5 * ra * rb * rc * 1.13),
    halo: vol(hs, halo),
  };
}

const boxy = (x: number, y: number, z: number, s: number[]) =>
  Math.cbrt(Math.hypot(x / s[1], y / s[2]) ** 3 + (z / s[3]) ** 3);

/** [old, young] with map multipliers mOld and mYoung applied. */
export function density(g: Galaxy, p: Peaks, x: number, y: number, z: number, mOld: number, mYoung: number): [number, number] {
  const d = g.disc!;
  x = Math.abs(x); y = Math.abs(y); z = Math.abs(z);
  const R = Math.hypot(x, y), r2 = R * R + z * z;
  const sech = 1 / Math.cosh(Math.min(z / d.thin[2], 40));
  const old =
    mOld * (p.thin * Math.exp(-R / d.thin[1]) * sech * sech + p.thick * Math.exp(-R / d.thick[1] - z / d.thick[2])) +
    (p.bulge && p.bulge * Math.exp(-boxy(x, y, z, d.bulge))) +
    (p.bar && p.bar * Math.exp(-0.5 * boxy(x, y, z, d.bar) ** 2)) +
    p.halo * (1 + r2 / d.halo[1] ** 2) ** -1.6;
  return [old, mYoung * p.young * Math.exp(-R / d.young[1] - z / d.young[2])];
}

export const plummerPeak = (g: Galaxy) => (3 * g.L) / (4 * Math.PI * (g.a * 1000) ** 3);

/** Largest map multipliers within a square footprint, including bilinear neighbours. */
function mapMax(map: MaxMap, extent: number, x: number, y: number, half: number): [number, number] {
  const s = MAX_SIZE / (2 * extent);
  const x0 = (x - half + extent) * s - 1, x1 = (x + half + extent) * s + 1;
  const y0 = (y - half + extent) * s - 1, y1 = (y + half + extent) * s + 1;
  const lv = Math.min(map.levels.length - 1, Math.max(0, Math.ceil(Math.log2(x1 - x0))));
  const { size, young, old } = map.levels[lv];
  const f = 1 / 2 ** lv;
  const c = (v: number) => Math.min(size - 1, Math.max(0, Math.floor(v * f)));
  let my = 0, mo = 0;
  for (let j = c(y0); j <= c(y1); j++)
    for (let i = c(x0); i <= c(x1); i++) {
      my = Math.max(my, young[j * size + i]);
      mo = Math.max(mo, old[j * size + i]);
    }
  return [mo, my];
}

/** Upper bound of [old, young] density over a cube in the galaxy frame. */
export function bound(g: Galaxy, p: Peaks | null, map: MaxMap | null, x: number, y: number, z: number, half: number): [number, number] {
  const nx = Math.max(0, Math.abs(x) - half), ny = Math.max(0, Math.abs(y) - half), nz = Math.max(0, Math.abs(z) - half);
  if (nx * nx + ny * ny + nz * nz > (g.disc ? g.disc.rMax : g.a * 10) ** 2) return [0, 0];
  if (!g.disc) {
    const v = plummerPeak(g) * (1 + (nx * nx + ny * ny + nz * nz) / g.a ** 2) ** -2.5;
    return [v * (1 - g.youngShare), v * g.youngShare];
  }
  const [mo, my] = mapMax(map!, g.disc.extent, x, y, half);
  return density(g, p!, nx, ny, nz, mo, my);
}
