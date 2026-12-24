struct Cam {
  tan: vec2f, res: vec2f,
  mlim: f32, omega: f32, frame: u32, steps: u32,
}
/** One galaxy, expressed in its own frame. Mirrors writeSystems() in renderer.ts. */
struct Sys {
  right: vec3f, a: f32,
  up: vec3f, youngShare: f32,
  fwd: vec3f, disc: f32,
  cam: vec3f, layer: f32,
  thin: vec3f, extent: f32,
  thick: vec3f, rMax: f32,
  young: vec3f, peak: f32,
  bulge: vec4f,
  bar: vec4f,
  halo: vec4f,
  dust: vec4f,
  bounds: vec4f,
}
@group(0) @binding(0) var<uniform> cam: Cam;
@group(0) @binding(1) var<storage, read> systems: array<Sys>;
@group(0) @binding(2) var<storage, read> unres: array<vec2f>;
@group(0) @binding(3) var maps: texture_2d_array<f32>;
@group(0) @binding(4) var cloud: texture_3d<f32>;
@group(0) @binding(5) var clampS: sampler;
@group(0) @binding(6) var wrapS: sampler;

const REDDENING = vec3f(0.75, 1.0, 1.32); // A_R, A_V, A_B relative to A_V
const TILT = mat3x3f(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);
const LN = 0.921034; // magnitudes to optical depth

/** young, old, dust, HII multipliers */
fn mapAt(s: Sys, p: vec3f, footprint: f32) -> vec4f {
  let lod = log2(max(footprint * 1024.0 / s.extent, 1.0));
  let t = textureSampleLevel(maps, clampS, p.xy / (2.0 * s.extent) + 0.5, i32(s.layer), lod);
  return vec4f(t.r * t.r * 8.0, t.g * 2.0, t.b * t.b * 4.0, t.a * t.a * 8.0);
}
fn boxy(p: vec3f, s: vec3f) -> f32 {
  let r = length(p.xy / s.xy);
  return pow(r * r * r + pow(p.z / s.z, 3.0), 0.333333);
}
/** Same formulas as density.ts: x = disc, y = spheroid part of the old population, z = young */
fn density(s: Sys, q: vec3f, m: vec4f) -> vec3f {
  let p = abs(q);
  let R = length(p.xy);
  let sech = 1.0 / cosh(min(p.z / s.thin.z, 40.0));
  let disc = m.y * (s.thin.x * exp(-R / s.thin.y) * sech * sech + s.thick.x * exp(-R / s.thick.y - p.z / s.thick.z));
  let bb = boxy(p, s.bar.yzw);
  let sph = s.bulge.x * exp(-boxy(p, s.bulge.yzw)) + s.bar.x * exp(-0.5 * bb * bb)
    + s.halo.x * pow(1.0 + dot(p, p) / (s.halo.y * s.halo.y), -1.6);
  return vec3f(disc, sph, m.x * s.young.x * exp(-R / s.young.y - p.z / s.young.z));
}
/** Dust opacity, A_V in mag/kpc, with cloud structure finer than the map. */
fn opacity(s: Sys, p: vec3f, m: vec4f, footprint: f32) -> f32 {
  let k = s.dust.x * exp(-length(p.xy) / s.dust.y - abs(p.z) / s.dust.z) * m.z;
  if (k < 0.002) { return k; }
  // From afar the map holds all the detail; close up, tiling noise takes over.
  // Rotated, incommensurate tiles keep the repetition out of sight.
  let near = smoothstep(0.06, 0.012, footprint);
  if (near <= 0.0) { return k; }
  let q1 = TILT * p / 3.1;
  let q2 = TILT * q1.zxy * 4.37 + 0.37;
  let n1 = textureSampleLevel(cloud, wrapS, q1, log2(max(footprint * 64.0 / 3.1, 1.0))).r - 0.5;
  let n2 = textureSampleLevel(cloud, wrapS, q2, log2(max(footprint * 64.0 / 0.71, 1.0))).r - 0.5;
  return k * exp(near * (7.0 * n1 + 6.0 * n2 - 0.5));
}
/** Sample points along a ray are concentrated where it crosses the plane. */
struct Warp { t0: f32, w: f32, u0: f32, du: f32 }
fn warp(o: vec3f, d: vec3f, a: f32, b: f32, h: f32, n: f32) -> Warp {
  let dz = max(abs(d.z), 1e-4);
  let t0 = clamp(-o.z / select(dz, -dz, d.z < 0.0), a, b);
  let w = clamp(1.5 * h / dz, 0.02, max(0.5 * (b - a), 0.021));
  let u0 = asinh((a - t0) / w);
  return Warp(t0, w, u0, (asinh((b - t0) / w) - u0) / n);
}
/** Light fraction (old, young) from stars too faint to be drawn one by one. */
fn unresolvedAt(d: f32, av: f32) -> vec2f {
  let x = clamp((cam.mlim - av - 5.0 * log2(max(d, 1e-9)) * 0.30103 - 10.0 + 12.0) * 4.0, 0.0, 122.99);
  let i = u32(x);
  return mix(unres[i], unres[i + 1u], fract(x));
}
