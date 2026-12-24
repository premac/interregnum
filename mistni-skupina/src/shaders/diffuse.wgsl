/** Unresolved starlight, dust and nebulae: one additive, attenuating quad per galaxy. */
struct V { @builtin(position) pos: vec4f, @location(0) ndc: vec2f, @location(1) @interpolate(flat) id: u32 }

@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) id: u32) -> V {
  let b = systems[id].bounds;
  let ndc = vec2f(select(b.x, b.z, (i & 1u) == 1u), select(b.y, b.w, i > 1u));
  return V(vec4f(ndc, 0.0, 1.0), ndc, id);
}

const OLD = vec3f(1.24, 0.965, 0.64);
const BULGE = vec3f(1.38, 0.93, 0.5);
const YOUNG = vec3f(0.7, 1.0, 1.62);
const HII = vec3f(3.1, 0.4, 0.6);
const RANGE = 0.0625; // keeps galactic nuclei within half-float range; undone in screen.wgsl

/** Integral of (1 + (b2 + t^2) / a2)^-2.5 from 0 to t */
fn plummer(t: f32, c2: f32, a: f32) -> f32 {
  let r = sqrt(c2 + t * t);
  return a * a * a * a * a * (t / (3.0 * c2 * r * r * r) + 2.0 * t / (3.0 * c2 * c2 * r));
}

@fragment fn fs(v: V) -> @location(0) vec4f {
  let s = systems[v.id];
  let px = 2.0 * cam.tan.y / cam.res.y;
  let rnd = rand3(vec3u(vec2u(v.pos.xy), cam.frame));
  let ndc = v.ndc + (rnd.xy - 0.5) * 2.0 / cam.res;
  let local = s.right * (ndc.x * cam.tan.x) + s.up * (ndc.y * cam.tan.y) + s.fwd;
  let d = normalize(local);
  let mid = -dot(s.cam, d);
  let nearest = s.cam + d * mid;
  let b2 = dot(nearest, nearest);

  if (s.disc < 0.5) {
    // Star cluster or spheroidal dwarf: closed form. Never thinner than a pixel.
    let a = max(s.a, 0.8 * px * max(mid, 0.0));
    let shrink = s.a / a;
    let c2 = a * a + b2;
    let edge = smoothstep(1.0, 0.6, sqrt(b2) / (10.0 * a));
    let col = 1000.0 * s.peak * shrink * shrink * shrink * edge * (plummer(1e3 * a, c2, a) + plummer(mid, c2, a));
    let U = unresolvedAt(sqrt(max(mid, 0.0) * max(mid, 0.0) + 0.25 * c2), 0.0);
    return vec4f(RANGE * col * (OLD * U.x * (1.0 - s.youngShare) + YOUNG * U.y * s.youngShare), 1.0);
  }

  let h2 = s.rMax * s.rMax - b2;
  if (h2 <= 0.0) { discard; }
  let h = sqrt(h2);
  let t1 = mid + h;
  if (t1 <= 0.0) { discard; }
  let n = f32(cam.steps);
  let w = warp(s.cam, d, max(mid - h, 0.0), t1, s.dust.z, n);
  var light = vec3f(0.0);
  var tau = 0.0; // A_V so far
  for (var i = 0u; i < cam.steps; i++) {
    let u = w.u0 + (f32(i) + rnd.z) * w.du;
    let t = w.t0 + w.w * sinh(u);
    let dt = w.w * cosh(u) * w.du;
    let p = s.cam + d * t;
    let foot = px * t;
    let m = mapAt(s, p, foot);
    let rho = density(s, p, m);
    let U = unresolvedAt(t, tau);
    let hii = 0.55 * m.w * s.young.x * exp(-length(p.xy) / s.young.y - abs(p.z) / (0.6 * s.young.z));
    let e = (OLD * rho.x + BULGE * rho.y) * U.x + YOUNG * rho.z * U.y + HII * hii;
    let k = opacity(s, p, m, foot) * dt;
    let od = max(k * LN * REDDENING, vec3f(1e-5));
    light += e * dt * exp(-LN * tau * REDDENING) * (1.0 - exp(-od)) / od;
    tau += k;
    if (tau > 14.0) { break; }
  }
  return vec4f(light * 1000.0 * RANGE, exp(-LN * tau)); // kpc -> pc: Lsun/pc^2
}
