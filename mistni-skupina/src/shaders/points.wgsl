/** Stars as energy-conserving point-spread functions: a sharp core and a faint halo. */
struct Star { pos: vec2f, flux: f32, color: u32 }
struct Look { res: vec2f, exposure: f32, scale: f32, black: f32 }
@group(0) @binding(0) var<storage, read> stars: array<Star>;
@group(0) @binding(1) var<uniform> look: Look;
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) c: vec3f, @location(2) @interpolate(flat) r: f32 }

const WING = 0.05;
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) n: u32) -> V {
  let s = stars[n];
  let r = clamp(pow(s.flux * look.exposure * WING * 0.35, 0.3333) * look.scale, 2.2 * look.scale, 70.0 * look.scale);
  let q = (vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0) * r;
  let c = unpack4x8unorm(s.color).rgb;
  return V(vec4f(s.pos + q * 2.0 / look.res, 0.0, 1.0), q, c * s.flux / dot(c, vec3f(0.2126, 0.7152, 0.0722)), r);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
  let r2 = dot(v.q, v.q);
  let e = max(0.0, 1.0 - r2 / (v.r * v.r));
  let s2 = 0.5 * look.scale * look.scale;
  let a2 = 2.0 * look.scale * look.scale;
  let core = exp(-0.5 * r2 / s2) / (6.28319 * s2);
  let wing = pow(1.0 + r2 / a2, -1.5) / (6.28319 * a2);
  return vec4f(min(v.c * (core * (1.0 - WING) + wing * WING) * e * e * 0.0625, vec3f(3e4)), 1.0);
}
