import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/camera.ts";
import { GALAXIES, SUN } from "../src/catalog.ts";
import { bound, buildMaxMap, density, MAX_SIZE, peaks, plummerPeak } from "../src/density.ts";
import { lum, M_FIRST, PHI, unresolved } from "../src/lf.ts";
import { CAPACITY, JOB_WORDS, StarTree } from "../src/octree.ts";
import { dot, len, sub, type V3 } from "../src/vec.ts";

const ones = () => new Float32Array(MAX_SIZE ** 2).fill(1);
const flat = buildMaxMap(ones(), ones(), ones());
const mw = GALAXIES[0], mwPeaks = peaks(mw, flat);
const near = (a: number, b: number, rel: number) => assert.ok(Math.abs(a / b - 1) < rel, `${a} vs ${b}`);

test("component densities integrate to the catalogued luminosity", () => {
  for (const g of GALAXIES.filter((g) => g.disc)) {
    const p = peaks(g, flat), n = 90, R = g.disc!.rMax;
    let L = 0;
    // cubic warp concentrates samples at the centre
    const xs = Array.from({ length: n }, (_, i) => { const u = (i + 0.5) / n; return [R * u ** 3, (3 * R * u * u) / n]; });
    for (const [x, wx] of xs) for (const [y, wy] of xs) for (const [z, wz] of xs)
      if (x * x + y * y + z * z < R * R) { const [a, b] = density(g, p, x, y, z, 1, 1); L += (a + b) * wx * wy * wz; }
    near(L * 8e9, g.L, 0.06);
  }
});

test("solar neighbourhood: luminosity and star density", () => {
  const R = len(SUN);
  // average over azimuth: the bar does not reach the Sun, so any angle will do
  const [old, young] = density(mw, mwPeaks, R, 0, 0, 1, 1);
  assert.ok(old + young > 0.035 && old + young < 0.075, `${old + young} Lsun/pc^3`);
  const stars = PHI[0].reduce((s, n) => s + n, 0) * old + PHI[1].reduce((s, n) => s + n, 0) * young;
  assert.ok(stars > 0.05 && stars < 0.15, `${stars} stars/pc^3`);
});

test("unresolved fraction falls from 1 to 0", () => {
  for (const pop of [0, 1]) {
    assert.equal(unresolved(pop, -12), 1);
    assert.ok(unresolved(pop, 20) < 1e-9);
    for (let M = -11; M < 18; M++) assert.ok(unresolved(pop, M) >= unresolved(pop, M + 1));
  }
});

test("catalogue geometry", () => {
  for (const g of GALAXIES) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    assert.ok(Math.abs(dot(g.axes[i], g.axes[j]) - +(i === j)) < 1e-6, g.name);
  const m31 = GALAXIES.find((g) => g.name.includes("M31"))!, r = sub(m31.pos, SUN);
  near((Math.atan2(r[1], r[0]) * 180) / Math.PI, 121.17, 0.001); // l
  near((Math.asin(r[2] / len(r)) * 180) / Math.PI, -21.57, 0.002); // b
  near(Math.abs(dot(m31.axes[2], r)) / len(r), Math.cos((77 * Math.PI) / 180), 1e-3);
});

test("octree bound is never exceeded", () => {
  let s = 1;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 20000; k++) {
    const h = 10 ** (-3 + 4 * rnd()), c = [0, 0, 0].map(() => (rnd() - 0.5) * 20 * rnd()) as V3;
    const [bo, by] = bound(mw, mwPeaks, flat, ...c, h);
    const p = c.map((v) => v + (rnd() * 2 - 1) * h) as V3;
    if (len(p) > 24) continue;
    const [o, y] = density(mw, mwPeaks, ...p, 1, 1);
    assert.ok(o <= bo * 1.000001 && y <= by * 1.000001);
  }
});

/** Accept candidates like the shader does and sum light and counts. */
function sample(tree: StarTree, mlim: number) {
  let s = 7, light = 0;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let j = 0; j < tree.jobs; j++) {
    const o = j * JOB_WORDS, f = tree.f, info = tree.u[o + 9], pop = (info >> 8) & 1, g = GALAXIES[info >> 16];
    assert.ok(tree.u[o + 10] <= CAPACITY);
    for (let i = 0; i < tree.u[o + 10]; i++) {
      const p = [0, 1, 2].map((k) => (rnd() * 2 - 1) * f[o + 3] + f[o + 4 + k]) as V3;
      const rel = [0, 1, 2].map((k) => p[k] - f[o + 4 + k] + f[o + k]) as V3;
      const share = pop ? g.youngShare : 1 - g.youngShare;
      const rho = plummerPeak(g) * share * (1 + dot(p, p) / g.a ** 2) ** -2.5;
      if (rnd() * f[o + 7] > rho || dot(p, p) > (10 * g.a) ** 2) continue;
      const M = M_FIRST + (info & 255) + rnd() - 0.5;
      const w = Math.min(1, Math.max(0, (mlim - (M + 5 * Math.log10(len(rel)) + 10)) / 0.75));
      light += w * lum(M);
    }
  }
  return light;
}

test("stars plus diffuse light conserve the luminosity of a cluster", () => {
  const i = GALAXIES.findIndex((g) => g.name === "ω Centauri"), g = GALAXIES[i];
  const only = GALAXIES.map((x, k) => (k === i ? x : { ...x, L: 0, disc: undefined, a: 1e-9 }));
  const tree = new StarTree(only, GALAXIES.map(() => null), GALAXIES.map(() => null));
  const cam = (mlim: number) => ({ pos: [g.pos[0] - 1, g.pos[1], g.pos[2]] as V3, right: [0, -1, 0] as V3, up: [0, 0, 1] as V3, fwd: [1, 0, 0] as V3, tanX: 0.5, tanY: 0.5, mlim });
  for (const mlim of [12, 14]) {
    tree.collect(cam(mlim));
    assert.equal(tree.overflow, false);
    near(sample(tree, mlim) + g.L * unresolved(0, mlim - 10), g.L, 0.08);
  }
  const once = tree.u.slice(0, tree.jobs * JOB_WORDS);
  tree.collect(cam(9));
  tree.collect(cam(14));
  assert.deepEqual(tree.u.slice(0, tree.jobs * JOB_WORDS), once); // same place, same stars
});

test("camera flights hit their goal without leaving the range", () => {
  const c = new Camera();
  for (const to of [{ target: SUN, dist: 1e-5, yaw: 0, pitch: 0 }, { target: GALAXIES[1].pos, dist: 60, yaw: 3, pitch: -0.5 }, { target: GALAXIES[1].pos, dist: 1500, yaw: 3, pitch: -0.5 }]) {
    c.fly(to);
    for (let i = 0; i < 2000 && c.update(0.016); i++) assert.ok(c.dist > 0 && c.dist < 5000 && c.target.every(Number.isFinite), `${c.dist}`);
    assert.deepEqual(c.target, to.target);
    assert.equal(c.dist, to.dist);
  }
});
