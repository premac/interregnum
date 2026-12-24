/** Expands octree cells into the individual stars that are visible right now. */
struct Job { rel: vec3f, half: f32, center: vec3f, bound: f32, seed: u32, info: u32, count: u32, first: u32 }
struct Star { pos: vec2f, flux: f32, color: u32 }
@group(1) @binding(0) var<storage, read> jobs: array<Job>;
@group(1) @binding(1) var<storage, read_write> stars: array<Star>;
@group(1) @binding(2) var<storage, read_write> counter: atomic<u32>;
@group(1) @binding(3) var<storage, read_write> args: array<u32, 4>;
@group(1) @binding(4) var<uniform> total: vec4u;
@group(1) @binding(5) var<storage, read> blocks: array<u32>;

/** Black-body colour in linear sRGB, unit luminance (fit valid for 2000-40000 K). */
fn blackbody(T: f32) -> vec3f {
  let t = T / 100.0;
  var c: vec3f;
  if (t <= 66.0) {
    c = vec3f(1.0, 0.39008 * log(t) - 0.63184, select(0.0, 0.54321 * log(max(t - 10.0, 1.0)) - 1.19625, t > 19.0));
  } else {
    c = vec3f(1.29294 * pow(t - 60.0, -0.13320), 1.12989 * pow(t - 60.0, -0.07551), 1.0);
  }
  c = pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(2.2));
  return c / dot(c, vec3f(0.2126, 0.7152, 0.0722));
}
fn temperature(M: f32, young: bool, r: vec2f) -> f32 {
  if (M > 3.8) { return max(2700.0, 6300.0 - 420.0 * (M - 3.8)) * (0.96 + 0.08 * r.x); } // main sequence
  if (young) {
    if (r.y < 0.1 && M < 0.5) { return 3500.0 + 1200.0 * r.x; } // red and yellow supergiants
    return clamp(9800.0 * exp(-0.2 * (M - 1.0)) * (0.8 + 0.4 * r.x), 6500.0, 34000.0);
  }
  if (M > 2.6) { return 5300.0 + 900.0 * r.x; } // subgiants
  return 4850.0 + 260.0 * clamp(M, -3.0, 1.0) + 500.0 * (r.x - 0.5); // red giants
}
fn dustTo(s: Sys, d: vec3f, dist: f32) -> f32 {
  // Only the slab that contains dust matters
  let H = 7.0 * s.dust.z;
  let z0 = s.cam.z; let dz = select(d.z, 1e-5, abs(d.z) < 1e-5);
  let ta = (-H - z0) / dz; let tb = (H - z0) / dz;
  let a = max(min(ta, tb), 0.0); let b = min(max(ta, tb), dist);
  if (b <= a) { return 0.0; }
  let w = warp(s.cam, d, a, b, s.dust.z, 10.0);
  var av = 0.0;
  for (var i = 0; i < 10; i++) {
    let u = w.u0 + (f32(i) + 0.5) * w.du;
    let p = s.cam + d * (w.t0 + w.w * sinh(u));
    let step = w.w * cosh(u) * w.du;
    av += opacity(s, p, mapAt(s, p, 0.02), 0.25 * step) * step;
  }
  return av;
}

@compute @workgroup_size(64)
fn expand(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) li: u32) {
  let block = wg.x + wg.y * 256u;
  let id = block * 64u + li;
  if (id >= total.x) { return; }
  var k0 = blocks[block];
  while (jobs[k0 + 1u].first <= id) { k0++; }
  let j = jobs[k0];
  let i = id - j.first;
  let s = systems[j.info >> 16u];
  let young = ((j.info >> 8u) & 1u) == 1u;
  let off = (rand3(vec3u(j.seed, i, 0u)) * 2.0 - 1.0) * j.half;
  let rel = j.rel + off;
  let z = dot(rel, s.fwd);
  if (z <= 0.0) { return; }
  let ndc = vec2f(dot(rel, s.right), dot(rel, s.up)) / (z * cam.tan);
  if (any(abs(ndc) > vec2f(1.02))) { return; }

  let r1 = rand3(vec3u(j.seed, i, 1u));
  let r2 = rand3(vec3u(j.seed, i, 2u));
  let dist = length(rel);
  let M = f32(j.info & 255u) - 9.0 + r1.x - 0.5;
  var m = M + 5.0 * log2(dist) * 0.30103 + 10.0;
  if (m >= cam.mlim) { return; }

  let p = j.center + off;
  if (dot(p, p) > s.rMax * s.rMax) { return; }
  var rho: f32;
  if (s.disc > 0.5) {
    let q = density(s, p, mapAt(s, p, 0.0));
    rho = select(q.x + q.y, q.z, young);
  } else {
    rho = s.peak * pow(1.0 + dot(p, p) / (s.a * s.a), -2.5) * select(1.0 - s.youngShare, s.youngShare, young);
  }
  if (r1.y * j.bound > rho) { return; }

  var av = 0.0;
  if (s.disc > 0.5) { av = dustTo(s, rel / dist, dist); }
  m += av;
  if (m >= cam.mlim) { return; }
  let k = atomicAdd(&counter, 1u);
  if (k >= arrayLength(&stars)) { return; }
  var c = blackbody(temperature(M, young, vec2f(r1.z, r2.x))) * exp(-LN * av * (REDDENING - 1.0));
  c = c / max(c.r, max(c.g, c.b));
  // Flux as the surface brightness it would give when spread over one pixel
  let flux = pow(10.0, -0.4 * (m - 4.83)) / 100.0 / cam.omega * clamp((cam.mlim - m) / 0.75, 0.0, 1.0);
  stars[k] = Star(ndc, flux, pack4x8unorm(vec4f(c, 1.0)));
}
@compute @workgroup_size(1)
fn finish() {
  args[0] = 4u;
  args[1] = min(atomicLoad(&counter), arrayLength(&stars));
  args[2] = 0u;
  args[3] = 0u;
}
