/** Full-screen passes: temporal accumulation and tone mapping. */
struct Look { res: vec2f, exposure: f32, scale: f32, black: f32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> look: Look;
@group(0) @binding(3) var points: texture_2d<f32>;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
/** Light meter: mean surface brightness of the diffuse image on a sparse grid. */
@group(0) @binding(4) var<storage, read_write> meter: f32;
@compute @workgroup_size(1) fn measure() {
  var s = 0.0;
  for (var i = 0u; i < 256u; i++) {
    let uv = (vec2f(f32(i & 15u), f32(i >> 4u)) + 0.5) / 16.0;
    s += dot(textureLoad(src, vec2u(uv * vec2f(textureDimensions(src))), 0).rgb, vec3f(0.2126, 0.7152, 0.0722)) * 16.0;
  }
  meter = s / 256.0;
}
@fragment fn copy(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureLoad(src, vec2u(p.xy), 0);
}
@fragment fn tone(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let hdr = 16.0 * (textureSampleLevel(src, smp, p.xy / look.res, 0.0).rgb + textureLoad(points, vec2u(p.xy), 0).rgb);
  // Asinh stretch as used for astronomical colour images (Lupton et al. 2004)
  let y = dot(hdr, vec3f(0.2126, 0.7152, 0.0722)) + 1e-9;
  // Adaptation: light of the immediate surroundings is pushed towards black
  let seen = y * y / (y + look.black);
  let v = asinh(seen * look.exposure / 14.0) / asinh(4000.0 / 14.0);
  var c = v * pow(hdr / y, vec3f(0.58));
  let over = max(c.r, max(c.g, c.b));
  if (over > 1.0) { c = mix(c / over, vec3f(1.0), clamp((over - 1.0) * 0.7, 0.0, 1.0)); }
  let n = fract(52.9829189 * fract(dot(p.xy, vec2f(0.06711056, 0.00583715)))) - 0.5;
  return vec4f(c + vec3f(0.006, 0.007, 0.010) + n / 255.0, 1.0);
}
