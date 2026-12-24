/**
 * Deterministic, endless star field.
 *
 * Each galaxy is an octree. A magnitude bin is emitted at the first node where
 * its expected star count drops to CAPACITY, so rare luminous stars live in big
 * cells and red dwarfs in tiny ones. A star depends only on its cell's seed:
 * the same place always has the same stars, whatever path the camera took.
 * Only cells whose brightest star could pass the magnitude limit are visited.
 */
import { radius, type Galaxy } from "./catalog.ts";
import { bound, type MaxMap, type Peaks } from "./density.ts";
import { LEVELS, M_FIRST, PHI } from "./lf.ts";
import { dot, sub, type V3 } from "./vec.ts";

export const CAPACITY = 256;
export const JOB_WORDS = 12;
export const MAX_JOBS = 100_000;
/** Star candidates per frame, before rejection sampling. */
export const MAX_CANDIDATES = 8_000_000;
const MAX_NODES = 700_000;
const MAX_DEPTH = 40;

interface Node { x: number; y: number; z: number; h: number; seed: number; old: number; young: number; kids: (Node | null)[] | null }

export function hash(a: number): number {
  a = Math.imul(a ^ (a >>> 16), 0x7feb352d);
  a = Math.imul(a ^ (a >>> 15), 0x846ca68b);
  return (a ^ (a >>> 16)) >>> 0;
}

export interface View { pos: V3; right: V3; up: V3; fwd: V3; tanX: number; tanY: number; mlim: number }

export class StarTree {
  readonly f = new Float32Array((MAX_JOBS + 1) * JOB_WORDS);
  readonly u = new Uint32Array(this.f.buffer);
  /** Job holding the first candidate of each GPU workgroup of 64. */
  readonly blocks = new Uint32Array(MAX_CANDIDATES / 64);
  jobs = 0;
  candidates = 0;
  overflow = false;
  private roots: (Node | null)[];
  private nodes = 0;
  private g!: Galaxy;
  private gi = 0;
  private cam: V3 = [0, 0, 0];
  private axis: V3 = [0, 0, 0];
  private cosCone = 0;
  private sinCone = 0;
  private mlim = 0;

  private galaxies: Galaxy[];
  private peaks: (Peaks | null)[];
  private maps: (MaxMap | null)[];

  constructor(galaxies: Galaxy[], peaks: (Peaks | null)[], maps: (MaxMap | null)[]) {
    this.galaxies = galaxies;
    this.peaks = peaks;
    this.maps = maps;
    this.roots = galaxies.map(() => null);
  }

  private make(x: number, y: number, z: number, h: number, seed: number): Node {
    this.nodes++;
    const [old, young] = bound(this.g, this.peaks[this.gi], this.maps[this.gi], x, y, z, h);
    return { x, y, z, h, seed, old, young, kids: null };
  }

  collect(v: View): void {
    if (this.nodes > MAX_NODES) {
      this.roots.fill(null);
      this.nodes = 0;
    }
    this.jobs = 0;
    this.candidates = 0;
    this.overflow = false;
    this.mlim = v.mlim;
    const cone = Math.atan(Math.hypot(v.tanX, v.tanY));
    this.cosCone = Math.cos(cone);
    this.sinCone = Math.sin(cone);
    this.galaxies.forEach((g, i) => {
      this.g = g;
      this.gi = i;
      const rel = sub(v.pos, g.pos);
      this.cam = [dot(rel, g.axes[0]), dot(rel, g.axes[1]), dot(rel, g.axes[2])];
      this.axis = [dot(v.fwd, g.axes[0]), dot(v.fwd, g.axes[1]), dot(v.fwd, g.axes[2])];
      const root = (this.roots[i] ??= this.make(0, 0, 0, radius(g), hash(i + 1)));
      this.visit(root, Infinity, Infinity, 0);
    });
    this.u[this.jobs * JOB_WORDS + 11] = 0xffffffff; // sentinel for the search in stars.wgsl
  }

  private visit(n: Node, parentOld: number, parentYoung: number, depth: number): void {
    if (n.old + n.young <= 0) return;
    const dx = n.x - this.cam[0], dy = n.y - this.cam[1], dz = n.z - this.cam[2];
    // Cone test against the bounding sphere
    const r = n.h * 1.7321, along = dx * this.axis[0] + dy * this.axis[1] + dz * this.axis[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r * r && Math.sqrt(Math.max(0, d2 - along * along)) * this.cosCone - along * this.sinCone > r) return;

    const ex = Math.max(0, Math.abs(dx) - n.h), ey = Math.max(0, Math.abs(dy) - n.h), ez = Math.max(0, Math.abs(dz) - n.h);
    const near = Math.sqrt(ex * ex + ey * ey + ez * ez);
    const Mlim = near > 0 ? this.mlim - 5 * Math.log10(near) - 10 : Infinity; // kpc
    const last = Math.min(LEVELS - 1, Math.floor(Mlim + 0.5 - M_FIRST));
    if (last < 0) return;

    const vol = (n.h * 2000) ** 3; // pc^3
    const cOld = n.old * vol, cYoung = n.young * vol;
    let descend = false;
    for (let pop = 0; pop < 2; pop++) {
      const c = pop ? cYoung : cOld, parent = pop ? parentYoung : parentOld, phi = PHI[pop];
      if (c <= 0) continue;
      for (let l = 0; l <= last; l++) {
        const expected = phi[l] * c;
        if (expected > CAPACITY && depth < MAX_DEPTH) descend = true;
        else if (phi[l] * parent > CAPACITY) {
          const seed = hash(n.seed ^ Math.imul(l * 2 + pop + 1, 0x9e3779b1));
          const count = Math.min(CAPACITY, Math.floor(expected + seed / 2 ** 32));
          if (count) this.emit(n, dx, dy, dz, pop, l, seed, count);
        }
      }
    }
    if (!descend || this.overflow) return;
    if (!n.kids) {
      const q = n.h / 2;
      n.kids = [];
      for (let i = 0; i < 8; i++) {
        const k = this.make(n.x + (i & 1 ? q : -q), n.y + (i & 2 ? q : -q), n.z + (i & 4 ? q : -q), q, hash(Math.imul(n.seed, 31) + i + 1));
        n.kids.push(k.old + k.young > 0 ? k : null);
      }
    }
    for (const k of n.kids) if (k) this.visit(k, cOld, cYoung, depth + 1);
  }

  private emit(n: Node, dx: number, dy: number, dz: number, pop: number, level: number, seed: number, count: number): void {
    if (this.jobs >= MAX_JOBS || this.candidates + count > MAX_CANDIDATES) {
      this.overflow = true;
      return;
    }
    const first = this.candidates;
    this.candidates += count;
    for (let b = Math.ceil(first / 64); b * 64 < this.candidates; b++) this.blocks[b] = this.jobs;
    const o = this.jobs++ * JOB_WORDS, { f, u } = this;
    f[o] = dx; f[o + 1] = dy; f[o + 2] = dz; f[o + 3] = n.h;
    f[o + 4] = n.x; f[o + 5] = n.y; f[o + 6] = n.z; f[o + 7] = pop ? n.young : n.old;
    u[o + 8] = seed; u[o + 9] = level | (pop << 8) | (this.gi << 16); u[o + 10] = count; u[o + 11] = first;
  }
}
