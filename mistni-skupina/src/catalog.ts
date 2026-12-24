/**
 * Local Group members. World frame: Galactic Cartesian in kpc, origin at the
 * Galactic Centre, x from the Sun towards the centre, y towards l = 90 deg, z north.
 *
 * Positions, distances, M_V and half-light radii are rounded literature values
 * (mostly the McConnachie 2012 compilation and later updates), entered by hand.
 */
import { M_SUN } from "./lf.ts";
import { add, cross, dot, mul, norm, sub, type V3 } from "./vec.ts";

export const SUN: V3 = [-8.178, 0, 0.0208];
const DEG = Math.PI / 180;

/** Rows: Galactic axes in equatorial J2000 coordinates. */
const EQ2GAL: V3[] = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [0.4941094279, -0.44482963, 0.7469822445],
  [-0.867666149, -0.1980763734, 0.4559837762],
];
const toGal = (v: V3): V3 => [dot(EQ2GAL[0], v), dot(EQ2GAL[1], v), dot(EQ2GAL[2], v)];

export function skyBasis(ra: number, dec: number) {
  const [a, d] = [ra * DEG, dec * DEG];
  return {
    out: toGal([Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)]),
    north: toGal([-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)]),
    east: toGal([-Math.sin(a), Math.cos(a), 0]),
  };
}

export const position = (ra: number, dec: number, dist: number): V3 =>
  add(SUN, mul(skyBasis(ra, dec).out, dist));

/** Disc axes (x = major axis on the sky, z = normal). Near side is at PA - 90 deg. */
export function discAxes(ra: number, dec: number, incl: number, pa: number): [V3, V3, V3] {
  const { out, north, east } = skyBasis(ra, dec);
  const major = add(mul(north, Math.cos(pa * DEG)), mul(east, Math.sin(pa * DEG)));
  const near = add(mul(north, Math.cos((pa - 90) * DEG)), mul(east, Math.sin((pa - 90) * DEG)));
  const minor = sub(mul(near, Math.cos(incl * DEG)), mul(out, Math.sin(incl * DEG)));
  return [major, minor, cross(major, minor)];
}

/** Component shares of the total V light; scale lengths in kpc. */
export interface Disc {
  thin: V3; // share, Rd, z scale (sech^2)
  thick: V3; // share, Rd, z scale (exp)
  young: V3; // share, Rd, z scale (exp)
  bulge: [number, number, number, number]; // share, a, b, c (exp of a boxy radius)
  bar: [number, number, number, number]; // share, a, b, c (Gaussian of a boxy radius)
  halo: [number, number]; // share, core radius
  dust: V3; // A_V in mag/kpc at the centre of the plane, Rd, z scale
  rMax: number;
  layer: number; // layer of the baked map
  extent: number; // half-width of the map
}

export interface Galaxy {
  name: string;
  pos: V3;
  L: number; // Lsun in V
  axes: [V3, V3, V3];
  disc?: Disc;
  a: number; // Plummer radius (projected half-light radius) for spheroids
  youngShare: number;
  labelPriority: number;
}

const IDENTITY: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const L = (Mv: number) => 10 ** (-0.4 * (Mv - M_SUN));

/** The bar's near end is at positive longitude, 28 deg from the Sun-centre line. */
const BAR = 28 * DEG;
const mwX: V3 = [-Math.cos(BAR), Math.sin(BAR), 0];
const milkyWay: Galaxy = {
  name: "Mléčná dráha", pos: [0, 0, 0], L: L(-21.2), a: 0, youngShare: 0, labelPriority: 0,
  axes: [mwX, cross([0, 0, 1], mwX), [0, 0, 1]],
  disc: {
    thin: [0.5, 2.9, 0.4], thick: [0.08, 2.2, 0.9], young: [0.2, 3.3, 0.1],
    bulge: [0.12, 0.62, 0.4, 0.27], bar: [0.08, 2.1, 0.45, 0.2], halo: [0.02, 1.5],
    dust: [10, 3.6, 0.1], rMax: 24, layer: 0, extent: 20,
  },
};

type DiscRow = [name: string, ra: number, dec: number, d: number, Mv: number, incl: number, pa: number, priority: number, disc: Disc];
const DISCS: DiscRow[] = [
  ["Galaxie v Andromedě (M31)", 10.685, 41.269, 776, -21.6, 77, 38, 0, {
    thin: [0.5, 5.6, 0.5], thick: [0.08, 5, 1.2], young: [0.12, 7.5, 0.12],
    bulge: [0.24, 0.62, 0.55, 0.42], bar: [0.03, 1.9, 0.7, 0.35], halo: [0.03, 2.5],
    dust: [6, 8, 0.12], rMax: 36, layer: 1, extent: 30,
  }],
  ["Galaxie v Trojúhelníku (M33)", 23.462, 30.66, 840, -18.9, 55, 23, 0, {
    thin: [0.53, 1.8, 0.3], thick: [0.06, 1.8, 0.6], young: [0.38, 2.4, 0.1],
    bulge: [0.02, 0.15, 0.15, 0.12], bar: [0, 1, 1, 1], halo: [0.01, 1],
    dust: [2.6, 2.6, 0.1], rMax: 12, layer: 2, extent: 10,
  }],
  ["Velké Magellanovo mračno", 80.894, -69.756, 49.6, -18.1, 33, 135, 1, {
    thin: [0.38, 1.45, 0.35], thick: [0.05, 1.5, 0.7], young: [0.36, 1.6, 0.13],
    bulge: [0, 1, 1, 1], bar: [0.2, 1.1, 0.3, 0.25], halo: [0.01, 1],
    dust: [1.1, 1.8, 0.12], rMax: 8, layer: 3, extent: 7,
  }],
  ["Malé Magellanovo mračno", 13.187, -72.829, 62.4, -16.8, 60, 45, 1, {
    thin: [0.5, 0.8, 0.7], thick: [0.14, 1.1, 1], young: [0.35, 0.85, 0.4],
    bulge: [0, 1, 1, 1], bar: [0, 1, 1, 1], halo: [0.01, 0.8],
    dust: [0.45, 1, 0.3], rMax: 5, layer: 4, extent: 5,
  }],
];
/** Dwarf irregulars share one generic map, scaled with their half-light radius. */
const IRREGULARS: [string, number, number, number, number, number, number, number][] = [
  ["IC 10", 5.072, 59.304, 794, -15, 612, 45, 130],
  ["NGC 6822", 296.241, -14.803, 459, -15.2, 650, 55, 115],
  ["IC 1613", 16.199, 2.133, 755, -15.2, 1200, 38, 60],
  ["WLM", 0.492, -15.461, 933, -14.2, 1000, 74, 4],
];
const irregular = (rh: number): Disc => {
  const r = rh / 1000 / 1.68; // half-light radius of an exponential disc
  return {
    thin: [0.5, r, r * 0.4], thick: [0.1, r * 1.3, r * 0.6], young: [0.4, r, r * 0.25],
    bulge: [0, 1, 1, 1], bar: [0, 1, 1, 1], halo: [0, 1],
    dust: [0.5, r, r * 0.2], rMax: r * 6, layer: 5, extent: r * 6,
  };
};

/** name, RA, Dec (deg), distance (kpc), M_V, half-light radius (pc), young share */
const SPHEROIDS: [string, number, number, number, number, number, number?][] = [
  ["Trpasličí galaxie ve Střelci", 283.831, -30.545, 26, -13.5, 2587],
  ["Pec", 39.997, -34.449, 147, -13.4, 710], ["Lev I", 152.117, 12.306, 254, -12, 251],
  ["Sochař", 15.039, -33.709, 86, -11.1, 283], ["Lev II", 168.37, 22.152, 233, -9.8, 176],
  ["Sextant", 153.263, -1.615, 86, -9.3, 695], ["Lodní kýl", 100.403, -50.966, 105, -9.1, 250],
  ["Malá medvědice", 227.285, 67.223, 76, -8.8, 181], ["Drak", 260.052, 57.915, 76, -8.8, 221],
  ["Honicí psi I", 202.015, 33.556, 218, -8.6, 564], ["Pohár II", 177.31, -18.413, 117.5, -8.2, 1066],
  ["Vývěva II", 143.887, -36.767, 132, -9, 2920], ["Herkules", 247.758, 12.792, 132, -6.6, 330],
  ["Pastýř I", 210.025, 14.5, 66, -6.3, 242], ["Lev IV", 173.238, -0.533, 154, -5.8, 206],
  ["Lev V", 172.79, 2.22, 178, -5.2, 135], ["Velká medvědice I", 158.72, 51.92, 97, -5.5, 319],
  ["Velká medvědice II", 132.875, 63.13, 32, -4.2, 149], ["Honicí psi II", 194.292, 34.321, 160, -4.9, 74],
  ["Vlasy Bereniky", 186.746, 23.904, 44, -4.1, 77], ["Willman 1", 162.338, 51.05, 38, -2.7, 25],
  ["Segue 1", 151.767, 16.082, 23, -1.5, 29], ["Síť II", 53.925, -54.049, 30, -2.7, 32],
  ["Tukan II", 342.98, -58.57, 57, -3.8, 165], ["Eridanus II", 56.088, -43.533, 366, -7.1, 280],
  ["M32", 10.674, 40.865, 785, -16.4, 110], ["M110", 10.092, 41.685, 824, -16.5, 590],
  ["NGC 147", 8.301, 48.509, 676, -14.6, 623], ["NGC 185", 9.742, 48.337, 617, -14.8, 458, 0.03],
  ["Andromeda I", 11.415, 38.038, 745, -11.7, 672], ["Andromeda II", 19.112, 33.435, 652, -12.4, 1176],
  ["Andromeda III", 8.891, 36.498, 748, -10, 479], ["Andromeda V", 17.571, 47.628, 773, -9.1, 315],
  ["Andromeda VI", 357.943, 24.582, 783, -11.3, 524], ["Andromeda VII", 351.629, 50.676, 762, -12.6, 776],
  ["Andromeda IX", 13.22, 43.2, 766, -8.1, 557], ["Andromeda X", 16.64, 44.804, 670, -7.6, 265],
  ["Lev A", 149.86, 30.746, 798, -12.1, 499, 0.3], ["Lev T", 143.723, 17.051, 417, -8, 120, 0.15],
  ["Pegas", 352.151, 14.743, 920, -12.2, 562, 0.15], ["Střelec (dIrr)", 292.496, -17.681, 1067, -11.5, 282, 0.3],
  ["Vodnář", 311.716, -12.848, 1072, -10.6, 458, 0.2], ["Fénix", 27.776, -44.445, 415, -9.9, 454, 0.1],
  ["Velryba", 6.546, -11.044, 755, -11.2, 703], ["Tukan", 340.457, -64.419, 887, -9.5, 284],
  ["Ryby I", 15.98, 21.885, 769, -10.1, 470, 0.1],
  // Bright globular clusters
  ["ω Centauri", 201.697, -47.48, 5.43, -10.3, 7.6], ["47 Tucanae", 6.024, -72.081, 4.52, -9.4, 4.1],
  ["M13", 250.423, 36.46, 7.42, -8.6, 3.5], ["M22", 279.1, -23.905, 3.3, -8.5, 3.1],
  ["M15", 322.493, 12.167, 10.7, -9.2, 3], ["M3", 205.548, 28.377, 10.2, -8.9, 6.9],
  ["M5", 229.638, 2.081, 7.5, -8.8, 3.9], ["M92", 259.281, 43.136, 8.5, -8.2, 2.5],
  ["M54", 283.764, -30.48, 26.3, -10, 6.4],
];

const FAMOUS = new Set(["M32", "M110", "Trpasličí galaxie ve Střelci", "ω Centauri", "47 Tucanae"]);

export const GALAXIES: Galaxy[] = [
  milkyWay,
  ...DISCS.map(([name, ra, dec, d, Mv, incl, pa, labelPriority, disc]): Galaxy => ({
    name, pos: position(ra, dec, d), L: L(Mv), axes: discAxes(ra, dec, incl, pa), disc, a: 0, youngShare: 0, labelPriority,
  })),
  ...IRREGULARS.map(([name, ra, dec, d, Mv, rh, incl, pa]): Galaxy => ({
    name, pos: position(ra, dec, d), L: L(Mv), axes: discAxes(ra, dec, incl, pa), disc: irregular(rh), a: 0, youngShare: 0, labelPriority: 2,
  })),
  ...SPHEROIDS.map(([name, ra, dec, d, Mv, rh, young = 0]): Galaxy => ({
    name, pos: position(ra, dec, d), L: L(Mv), axes: IDENTITY, a: rh / 1000, youngShare: young,
    labelPriority: FAMOUS.has(name) ? 2 : 3,
  })),
  { name: "Jaderná hvězdokupa", pos: [0, 0, 0], L: 8e6, axes: IDENTITY, a: 0.0035, youngShare: 0.1, labelPriority: 9 },
];

export const radius = (g: Galaxy) => (g.disc ? g.disc.rMax : g.a * 10);
export const viewDirection = (yaw: number, pitch: number): V3 =>
  norm([Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch)]);
