/**
 * Face-on maps of galactic discs: R = young stars, G = old stars, B = dust,
 * A = HII regions; multipliers of the smooth profiles (see mapAt in common.wgsl).
 */
struct Bake { extent: f32, kind: u32, arms: f32, pitch: f32, amp: f32, flocc: f32, bar: f32, seed: u32, cosBar: f32, sinBar: f32, ring: f32, layer: u32 }
@group(0) @binding(0) var<uniform> b: Bake;
@group(0) @binding(1) var dst: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(2) var src: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> cpu: array<u32>;

fn cellRand(c: vec2i, k: u32) -> vec3f { return rand3(vec3u(bitcast<vec2u>(c + 100000), b.seed * 16u + k)); }
fn corner(c: vec2i, k: u32) -> f32 {
  var h = (bitcast<u32>(c.x) * 0x9e3779b1u) ^ (bitcast<u32>(c.y) * 0x85ebca77u) ^ ((b.seed * 16u + k) * 0xc2b2ae3du);
  h = (h ^ (h >> 15u)) * 0x2c1b3c6du;
  h = (h ^ (h >> 12u)) * 0x297a2d39u;
  return f32((h ^ (h >> 15u)) >> 8u) / 16777216.0;
}
fn vnoise(p: vec2f, k: u32) -> f32 {
  let i = vec2i(floor(p)); let f = fract(p); let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(corner(i, k), corner(i + vec2i(1, 0), k), u.x),
             mix(corner(i + vec2i(0, 1), k), corner(i + vec2i(1, 1), k), u.x), u.y);
}
fn fbm(p0: vec2f, oct: i32, k: u32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0; var n = 0.0;
  for (var i = 0; i < oct; i++) { s += a * vnoise(p, k); n += a; a *= 0.55; p = mat2x2f(0.8, 0.6, -0.6, 0.8) * p * 2.03 + 17.3; }
  return s / n;
}
fn ridged(p0: vec2f, oct: i32, k: u32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0; var n = 0.0;
  for (var i = 0; i < oct; i++) { let v = 1.0 - abs(2.0 * vnoise(p, k) - 1.0); s += a * v * v; n += a; a *= 0.6; p = mat2x2f(0.8, 0.6, -0.6, 0.8) * p * 2.07 + 9.1; }
  return s / n;
}

/** Milky Way arms after Reid et al. 2019: kink azimuth (deg), kink radius, pitch before and after, gas and stellar strength */
struct Arm { beta: f32, R: f32, p0: f32, p1: f32, gas: f32, star: f32 }
const ARMS = array<Arm, 6>(
  Arm(18.0, 4.46, 6.0, 19.5, 0.8, 0.25), // Norma, continuing into the Outer arm
  Arm(23.0, 4.91, 14.1, 12.1, 1.1, 1.0), // Scutum-Centaurus
  Arm(24.0, 6.04, 17.1, 7.0, 0.9, 0.3), // Sagittarius-Carina
  Arm(9.0, 8.26, 11.4, 11.4, 0.5, 0.15), // Local arm: a short spur
  Arm(40.0, 8.87, 10.3, 8.7, 1.1, 1.0), // Perseus
  Arm(18.0, 12.24, 3.0, 9.4, 0.7, 0.1), // Outer
);
fn armRadius(a: Arm, d: f32) -> f32 {
  let near = clamp(d, -0.9, 0.9);
  let rest = d - near;
  return a.R * exp(-near * tan(radians(select(a.p1, a.p0, near < 0.0))) - rest * tan(radians(12.0)));
}

struct Pattern { gas: f32, star: f32, lane: f32 }
fn milkyWay(R: f32, beta: f32, warpN: f32) -> Pattern {
  var o = Pattern(0.0, 0.0, 0.0);
  let width = 0.2 + 0.028 * R;
  for (var i = 0; i < 6; i++) {
    let a = ARMS[i];
    for (var k = -2; k <= 2; k++) {
      let d = beta + 6.283185 * f32(k) - radians(a.beta);
      var gate = 1.0;
      if (i == 3) { gate = smoothstep(1.3, 0.6, abs(d)); }
      if (i == 5) { gate = smoothstep(2.0, 1.2, abs(d)); }
      if (gate <= 0.0) { continue; }
      gate *= smoothstep(-5.6, -4.2, d) * smoothstep(3.6, 2.6, d);
      let x = R - armRadius(a, d) + warpN * (0.35 + 0.05 * R);
      let w = width * select(1.0, 0.7, i == 3);
      o.gas += gate * a.gas * exp(-0.5 * x * x / (w * w));
      o.star += gate * a.star * exp(-0.5 * x * x / (4.0 * w * w));
      let y = (x + 0.75 * w) / (0.6 * w); // dust sits on the inner edge
      o.lane += gate * a.gas * exp(-0.5 * y * y);
    }
  }
  return o;
}
fn generic(R: f32, phi: f32, warpN: f32) -> Pattern {
  if (b.arms < 0.5) { return Pattern(0.5, 0.5, 0.5); }
  let th = b.arms * (phi + log(max(R, 0.02)) / tan(radians(b.pitch)) + 1.3 * warpN);
  let c = 0.5 + 0.5 * cos(th);
  let l = 0.5 + 0.5 * cos(th - 0.75);
  return Pattern(1.6 * pow(c, 3.0), c, 1.6 * pow(l, 4.0));
}

@compute @workgroup_size(8, 8)
fn bake(@builtin(global_invocation_id) id: vec3u) {
  let size = vec2f(textureDimensions(dst));
  let q = ((vec2f(id.xy) + 0.5) / size * 2.0 - 1.0) * b.extent;
  let R = length(q);
  let unit = b.extent / 20.0; // structure scales with galaxy size
  // World direction for the Milky Way: x to the far side of the centre, beta from the Sun
  let w = vec2f(-q.x * b.cosBar - q.y * b.sinBar, q.x * b.sinBar - q.y * b.cosBar);
  let mw = b.kind == 0u;
  let phi = select(atan2(q.y, q.x), atan2(w.y, -w.x), mw);

  let big = fbm(q / (2.6 * unit) + 31.0, 5, 1u) - 0.5;
  // Differential rotation stretches clouds along the arms
  let pitch = radians(select(max(b.pitch, 8.0), 12.0, mw));
  let turn = log(max(R, 0.05 * unit)) / tan(pitch);
  let ang = phi + turn;
  let along = vec2f(cos(ang), sin(ang)) * 7.0;
  // Irregulars have weak rotation: mostly patches instead of drawn-out clouds
  let patches = select(0.0, 0.8, b.kind >= 3u);
  let shear = mix(fbm(along + vec2f(R / unit * 0.35), 6, 2u), fbm(q / (1.9 * unit) + 57.0, 6, 13u), patches) - 0.5;
  let fine = fbm(q / (0.55 * unit), 7, 3u) - 0.5;
  let fil = ridged(q / (1.5 * unit) + vec2f(shear, big) * 2.2, 7, 4u);

  var o: Pattern;
  if (mw) { o = milkyWay(R, phi, big); } else { o = generic(R, phi, big); }

  if (b.ring > 0.0) { // M31: star-forming ring at 10 kpc with weaker companions
    let e = R + 1.6 * big + 0.5 * cos(phi + 0.7);
    let r1 = exp(-0.5 * pow((e - b.ring) / 1.0, 2.0));
    let r2 = 0.45 * exp(-0.5 * pow((e - 0.55 * b.ring) / 0.6, 2.0)) + 0.55 * exp(-0.5 * pow((e - 1.45 * b.ring) / 0.9, 2.0));
    o.gas = 0.35 * o.gas + 2.2 * r1 + r2;
    o.lane = 0.5 * o.lane + 1.7 * r1 + 1.5 * r2;
  }
  let hole = select(1.0, smoothstep(0.35 * b.bar, 1.15 * b.bar, R + unit * big), b.bar > 0.0);
  let edge = smoothstep(1.0, 0.8, R / b.extent);
  let clump = exp(b.flocc * (4.5 * shear + 3.5 * fine) - 0.35 * b.flocc * b.flocc);
  var young = (0.22 + b.amp * o.gas) * clump * mix(0.12, 1.0, hole);
  let old = 1.0 + (0.42 * (o.star - 0.4) * b.amp + 0.25 * shear * b.flocc) * mix(0.0, 1.0, hole) * edge;
  var dust = (0.22 + 1.7 * b.amp * o.lane + 0.25 * o.gas) * exp(3.0 * shear + 1.5 * big) * (0.18 + 1.7 * fil * fil) * mix(0.3, 1.0, hole);

  if (b.bar > 0.0) { // straight dust lanes on the leading edges of the bar
    let s = select(-1.0, 1.0, q.x > 0.0);
    let y = q.y * s - 0.13 * b.bar - 0.12 * abs(q.x) + 0.3 * unit * big;
    dust += 1.3 * exp(-0.5 * pow(y / (0.035 * b.bar), 2.0)) * smoothstep(0.95 * b.bar, 0.6 * b.bar, abs(q.x)) * (0.3 + fil);
  }

  // HII regions and the OB associations that light them
  var hii = 0.0;
  let birth = 0.24 * young;
  for (var k = 0u; k < 3u; k++) {
    let cell = array<f32, 3>(0.7, 0.33, 0.16)[k] * unit;
    let c = vec2i(floor(q / cell));
    for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
      let n = c + vec2i(i, j);
      let r = cellRand(n, 5u + k); let r2 = cellRand(n, 9u + k);
      let on = smoothstep(r.z, r.z + 0.12, birth); // gradual, or nebulae would be cut where the arm ends
      if (on <= 0.0) { continue; }
      let d = length(q - (vec2f(n) + r.xy) * cell) / (cell * (0.07 + 0.2 * r2.x * r2.x));
      let g = on * exp(-0.5 * d * d);
      hii += g * (0.5 + 3.0 * r2.y * r2.y) * (0.5 + 1.2 * fil);
      young += 2.2 * g * r2.z;
    } }
  }
  if (b.kind == 3u) { // 30 Doradus
    let d = length(q - vec2f(1.0, 0.75)) / 0.09;
    hii += 5.0 * exp(-0.5 * d * d) * (0.4 + fil); young += 3.0 * exp(-0.5 * d * d);
  }
  young *= edge; hii *= edge; dust *= smoothstep(1.0, 0.7, R / b.extent);
  textureStore(dst, id.xy, vec4f(sqrt(clamp(young / 8.0, 0.0, 1.0)), clamp(old / 2.0, 0.0, 1.0), sqrt(clamp(dust / 4.0, 0.0, 1.0)), sqrt(clamp(hii / 8.0, 0.0, 1.0))));
}

@compute @workgroup_size(8, 8)
fn mip(@builtin(global_invocation_id) id: vec3u) {
  let p = id.xy * 2u;
  var s = vec4f(0.0);
  for (var i = 0u; i < 4u; i++) {
    let t = textureLoad(src, p + vec2u(i & 1u, i >> 1u), 0);
    s += vec4f(t.r * t.r, t.g, t.b * t.b, t.a * t.a); // average the decoded values
  }
  s *= 0.25;
  textureStore(dst, id.xy, vec4f(sqrt(s.r), s.g, sqrt(s.b), sqrt(s.a)));
}

/** Copy for the CPU: maxima for the octree bounds and the mean for normalisation. */
@compute @workgroup_size(8, 8)
fn reduce(@builtin(global_invocation_id) id: vec3u) {
  let n = textureDimensions(src).x / 4u;
  if (id.x >= n || id.y >= n) { return; }
  var hi = vec2f(0.0); var mean = 0.0;
  for (var i = 0u; i < 16u; i++) {
    let t = textureLoad(src, id.xy * 4u + vec2u(i & 3u, i >> 2u), 0);
    hi = max(hi, t.rg);
    mean += t.r * t.r / 16.0;
  }
  cpu[id.y * n + id.x] = pack4x8unorm(vec4f(hi, sqrt(mean), 0.0));
}
