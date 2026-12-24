/** Precomputed density maps: baked once on the GPU at start-up. */
import bakeCode from "./shaders/bake.wgsl?raw";
import noiseCode from "./shaders/noise.wgsl?raw";
import { buildMaxMap, MAP_SIZE, MAX_SIZE, OLD_MAX, YOUNG_MAX, type MaxMap } from "./density.ts";

// extent, kind, arms, pitch, amplitude, flocculence, bar half-length, seed, ring radius
const LAYERS = [
  [20, 0, 0, 12, 1.25, 0.8, 4.2, 11, 0], // Milky Way
  [30, 1, 2, 8, 0.7, 0.75, 0, 23, 10.5], // M31
  [10, 2, 2, 26, 1.0, 1.15, 0, 37, 0], // M33
  [7, 3, 1, 22, 0.5, 1.35, 0, 41, 0], // LMC
  [5, 4, 0, 15, 0.8, 1.2, 0, 53, 0], // SMC
  [5, 5, 0, 15, 0.8, 1.5, 0, 67, 0], // generic irregular
];
const BAR = (28 * Math.PI) / 180;

export async function bakeMaps(dev: GPUDevice): Promise<{ texture: GPUTexture; max: MaxMap[] }> {
  const mips = Math.log2(MAP_SIZE) - 2;
  const U = GPUTextureUsage;
  const texture = dev.createTexture({
    size: [MAP_SIZE, MAP_SIZE, LAYERS.length], format: "rgba8unorm", mipLevelCount: mips,
    usage: U.TEXTURE_BINDING | U.STORAGE_BINDING,
  });
  const module = dev.createShaderModule({ code: noiseCode + bakeCode });
  const pipe = (entryPoint: string) => dev.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint } });
  const [bake, mip, reduce] = await Promise.all([pipe("bake"), pipe("mip"), pipe("reduce")]);
  const view = (layer: number, level: number) =>
    texture.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1, baseMipLevel: level, mipLevelCount: 1 });
  const bytes = MAX_SIZE * MAX_SIZE * 4;

  const max = await Promise.all(LAYERS.map(async ([extent, kind, arms, pitch, amp, flocc, bar, seed, ring], layer) => {
    const params = dev.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const f = new Float32Array([extent, 0, arms, pitch, amp, flocc, bar, 0, Math.cos(BAR), Math.sin(BAR), ring, 0]);
    const u = new Uint32Array(f.buffer);
    u[1] = kind; u[7] = seed; u[11] = layer;
    dev.queue.writeBuffer(params, 0, f);
    const out = dev.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const read = dev.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = dev.createCommandEncoder();
    const run = (p: GPUComputePipeline, entries: GPUBindGroupEntry[], size: number) => {
      const pass = enc.beginComputePass();
      pass.setPipeline(p);
      pass.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries }));
      pass.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8));
      pass.end();
    };
    run(bake, [{ binding: 0, resource: { buffer: params } }, { binding: 1, resource: view(layer, 0) }], MAP_SIZE);
    for (let i = 1; i < mips; i++)
      run(mip, [{ binding: 1, resource: view(layer, i) }, { binding: 2, resource: view(layer, i - 1) }], MAP_SIZE >> i);
    run(reduce, [{ binding: 2, resource: view(layer, 0) }, { binding: 3, resource: { buffer: out } }], MAX_SIZE);
    enc.copyBufferToBuffer(out, 0, read, 0, bytes);
    dev.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(read.getMappedRange());
    const n = MAX_SIZE * MAX_SIZE;
    const young = new Float32Array(n), old = new Float32Array(n), mean = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      young[i] = (src[i * 4] / 255) ** 2 * YOUNG_MAX;
      old[i] = (src[i * 4 + 1] / 255) * OLD_MAX;
      mean[i] = (src[i * 4 + 2] / 255) ** 2 * YOUNG_MAX;
    }
    for (const b of [params, out, read]) b.destroy();
    return buildMaxMap(young, old, mean);
  }));
  return { texture, max };
}

/** Tileable 3D cloud noise with mip levels, centred on 0.5. */
export function cloudTexture(dev: GPUDevice): GPUTexture {
  const n = 64;
  let level = new Float32Array(n ** 3), seed = 9;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let amp = 1;
  for (let f = 4; f <= 32; f *= 2, amp *= 0.62) {
    const g = Float32Array.from({ length: f ** 3 }, rnd);
    for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const at = [x, y, z].map((v) => { const t = (v * f) / n, i = Math.floor(t), r = t - i; return [i, (i + 1) % f, r * r * (3 - 2 * r)]; });
      let s = 0;
      for (let c = 0; c < 8; c++) {
        const [cx, cy, cz] = [c & 1, (c >> 1) & 1, c >> 2];
        s += g[(at[2][cz] * f + at[1][cy]) * f + at[0][cx]] *
          (cx ? at[0][2] : 1 - at[0][2]) * (cy ? at[1][2] : 1 - at[1][2]) * (cz ? at[2][2] : 1 - at[2][2]);
      }
      level[(z * n + y) * n + x] += amp * (s - 0.5);
    }
  }
  const texture = dev.createTexture({
    size: [n, n, n], dimension: "3d", format: "r8unorm", mipLevelCount: 7,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  for (let m = 0, s = n; s >= 1; m++, s /= 2) {
    const bytes = Uint8Array.from(level, (v) => Math.max(0, Math.min(255, 127.5 + v * 160)));
    dev.queue.writeTexture({ texture, mipLevel: m }, bytes, { bytesPerRow: s, rowsPerImage: s }, [s, s, s]);
    const h = s / 2;
    if (h < 1) break;
    const next = new Float32Array(h ** 3);
    for (let i = 0; i < s ** 3; i++) {
      const x = i % s, y = Math.floor(i / s) % s, z = Math.floor(i / (s * s));
      next[((z >> 1) * h + (y >> 1)) * h + (x >> 1)] += level[i] / 8;
    }
    level = next;
  }
  return texture;
}
