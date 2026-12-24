import commonCode from "./shaders/common.wgsl?raw";
import diffuseCode from "./shaders/diffuse.wgsl?raw";
import noiseCode from "./shaders/noise.wgsl?raw";
import pointsCode from "./shaders/points.wgsl?raw";
import screenCode from "./shaders/screen.wgsl?raw";
import starsCode from "./shaders/stars.wgsl?raw";
import type { Camera } from "./camera.ts";
import { GALAXIES, radius, type Galaxy } from "./catalog.ts";
import { peaks, plummerPeak } from "./density.ts";
import { unresolvedTable } from "./lf.ts";
import { bakeMaps, cloudTexture } from "./maps.ts";
import { JOB_WORDS, MAX_CANDIDATES, MAX_JOBS, StarTree } from "./octree.ts";
import { dot, len, sub, type V3 } from "./vec.ts";

const SYS_FLOATS = 48;
const MAX_STARS = 1_500_000;
const HDR: GPUTextureFormat = "rgba16float";
/** Still image: this many full-resolution frames are averaged, then rendering stops. */
const ACCUMULATE = 24;

export interface Settings { exposure: number; budget: number; frames?: number }

export class Renderer {
  mlim = 12;
  stars = 0;
  /** Resolution scale of the diffuse light while moving; adapts to the GPU. */
  motionScale = 0.5;

  private dev: GPUDevice;
  private ctx: GPUCanvasContext;
  private canvas: HTMLCanvasElement;
  private tree!: StarTree;
  private peaks: (ReturnType<typeof peaks> | null)[] = [];
  private sysData = new Float32Array(GALAXIES.length * SYS_FLOATS);
  private buf!: Record<"cam" | "sys" | "unres" | "jobs" | "stars" | "counter" | "args" | "blocks" | "total" | "meter" | "look", GPUBuffer>;
  private pipe!: { expand: GPUComputePipeline; finish: GPUComputePipeline; diffuse: GPURenderPipeline; measure: GPUComputePipeline; points: GPURenderPipeline; blend: GPURenderPipeline; tone: GPURenderPipeline };
  private sceneLayout!: GPUBindGroupLayout;
  private scene!: GPUBindGroup;
  private starsGroup!: GPUBindGroup;
  private pointsGroup!: GPUBindGroup;
  private smp!: GPUSampler;
  private tex: { low: GPUTexture; full: GPUTexture; accum: GPUTexture; points: GPUTexture } | null = null;
  private groups!: { meter: GPUBindGroup; low: GPUBindGroup; accum: GPUBindGroup; fresh: GPUBindGroup };
  private frame = 0;
  private still = 0;
  private settled = false;
  private reading = false;
  private inFlight = 0;
  /** Automatic exposure: only ever darkens, for views from inside bright nuclei. */
  private iris = 1;

  private constructor(dev: GPUDevice, canvas: HTMLCanvasElement) {
    this.dev = dev;
    this.canvas = canvas;
    this.ctx = canvas.getContext("webgpu")!;
  }

  static async create(canvas: HTMLCanvasElement, onLost: (why: string) => void): Promise<Renderer> {
    if (!navigator.gpu) throw new Error("no-webgpu");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("no-webgpu");
    const dev = await adapter.requestDevice();
    dev.lost.then((i) => i.reason !== "destroyed" && onLost(i.message));
    dev.onuncapturederror = (e) => console.error(e.error.message);
    const r = new Renderer(dev, canvas);
    await r.init();
    return r;
  }

  private async init() {
    const { dev } = this;
    const format = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device: dev, format });
    const { texture: maps, max } = await bakeMaps(dev);
    const layerOf = (g: Galaxy) => (g.disc ? max[g.disc.layer] : null);
    this.peaks = GALAXIES.map((g) => (g.disc ? peaks(g, layerOf(g)!) : null));
    this.tree = new StarTree(GALAXIES, this.peaks, GALAXIES.map(layerOf));

    const B = GPUBufferUsage;
    const make = (size: number, usage: number) => dev.createBuffer({ size, usage });
    const unres = unresolvedTable();
    this.buf = {
      cam: make(32, B.UNIFORM | B.COPY_DST), sys: make(this.sysData.byteLength, B.STORAGE | B.COPY_DST),
      unres: make(unres.byteLength, B.STORAGE | B.COPY_DST), jobs: make((MAX_JOBS + 1) * JOB_WORDS * 4, B.STORAGE | B.COPY_DST),
      stars: make(MAX_STARS * 16, B.STORAGE), counter: make(4, B.STORAGE | B.COPY_DST | B.COPY_SRC),
      args: make(16, B.STORAGE | B.INDIRECT), blocks: make(MAX_CANDIDATES / 16, B.STORAGE | B.COPY_DST), meter: make(4, B.STORAGE | B.COPY_SRC), total: make(16, B.UNIFORM | B.COPY_DST), look: make(32, B.UNIFORM | B.COPY_DST),
    };
    dev.queue.writeBuffer(this.buf.unres, 0, unres);

    const V = GPUShaderStage.VERTEX, F = GPUShaderStage.FRAGMENT, C = GPUShaderStage.COMPUTE, all = V | F | C;
    this.sceneLayout = dev.createBindGroupLayout({ entries: [
      { binding: 0, visibility: all, buffer: { type: "uniform" } },
      { binding: 1, visibility: all, buffer: { type: "read-only-storage" } },
      { binding: 2, visibility: F | C, buffer: { type: "read-only-storage" } },
      { binding: 3, visibility: F | C, texture: { viewDimension: "2d-array" } },
      { binding: 4, visibility: F | C, texture: { viewDimension: "3d" } },
      { binding: 5, visibility: F | C, sampler: {} },
      { binding: 6, visibility: F | C, sampler: {} },
    ] });
    const starsLayout = dev.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
      ...[1, 2, 3].map((binding) => ({ binding, visibility: C, buffer: { type: "storage" as const } })),
      { binding: 4, visibility: C, buffer: { type: "uniform" } },
      { binding: 5, visibility: C, buffer: { type: "read-only-storage" } },
    ] });
    const linear = { magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" } as const;
    this.smp = dev.createSampler(linear);
    const wrap = dev.createSampler({ ...linear, addressModeU: "repeat", addressModeV: "repeat", addressModeW: "repeat" });
    const buffer = (binding: number, b: GPUBuffer) => ({ binding, resource: { buffer: b } });
    this.scene = dev.createBindGroup({ layout: this.sceneLayout, entries: [
      buffer(0, this.buf.cam), buffer(1, this.buf.sys), buffer(2, this.buf.unres),
      { binding: 3, resource: maps.createView({ dimension: "2d-array" }) },
      { binding: 4, resource: cloudTexture(dev).createView() },
      { binding: 5, resource: this.smp }, { binding: 6, resource: wrap },
    ] });
    this.starsGroup = dev.createBindGroup({ layout: starsLayout, entries: [
      buffer(0, this.buf.jobs), buffer(1, this.buf.stars), buffer(2, this.buf.counter), buffer(3, this.buf.args), buffer(4, this.buf.total), buffer(5, this.buf.blocks),
    ] });

    const mod = (...c: string[]) => dev.createShaderModule({ code: c.join("\n") });
    const starMod = mod(commonCode, noiseCode, starsCode), diffMod = mod(commonCode, noiseCode, diffuseCode);
    const pointMod = mod(pointsCode), screenMod = mod(screenCode);
    const starPipe = dev.createPipelineLayout({ bindGroupLayouts: [this.sceneLayout, starsLayout] });
    const plus = (srcFactor: GPUBlendFactor, dstFactor: GPUBlendFactor) => ({ srcFactor, dstFactor, operation: "add" as const });
    const same = (c: GPUBlendComponent): GPUBlendState => ({ color: c, alpha: c });
    const strip: GPUPrimitiveState = { topology: "triangle-strip" };
    const render = (layout: GPUPipelineLayout | "auto", module: GPUShaderModule, entryPoint: string, fmt: GPUTextureFormat, blend?: GPUBlendState, primitive?: GPUPrimitiveState) =>
      dev.createRenderPipelineAsync({ layout, vertex: { module }, fragment: { module, entryPoint, targets: [{ format: fmt, blend }] }, primitive });
    const [expand, finish, diffuse, points, blend, tone, measure] = await Promise.all([
      dev.createComputePipelineAsync({ layout: starPipe, compute: { module: starMod, entryPoint: "expand" } }),
      dev.createComputePipelineAsync({ layout: starPipe, compute: { module: starMod, entryPoint: "finish" } }),
      // Farther galaxies are drawn first and dimmed by the dust of nearer ones
      render(dev.createPipelineLayout({ bindGroupLayouts: [this.sceneLayout] }), diffMod, "fs", HDR, same(plus("one", "src-alpha")), strip),
      render("auto", pointMod, "fs", HDR, same(plus("one", "one")), strip),
      render("auto", screenMod, "copy", HDR, same(plus("constant", "one-minus-constant"))),
      render("auto", screenMod, "tone", format),
      dev.createComputePipelineAsync({ layout: "auto", compute: { module: screenMod, entryPoint: "measure" } }),
    ]);
    this.pipe = { expand, finish, diffuse, points, blend, tone, measure };
    this.pointsGroup = dev.createBindGroup({ layout: points.getBindGroupLayout(0), entries: [buffer(0, this.buf.stars), buffer(1, this.buf.look)] });
  }

  private lowSize() {
    return [this.canvas.width, this.canvas.height].map((v) => Math.max(1, Math.round(v * this.motionScale)));
  }

  private resize() {
    const { canvas, dev, tex } = this, [lw, lh] = this.lowSize();
    if (tex && tex.full.width === canvas.width && tex.full.height === canvas.height && tex.low.width === lw && tex.low.height === lh) return;
    if (tex) for (const t of Object.values(tex)) t.destroy();
    const make = (w: number, h: number) =>
      dev.createTexture({ size: [w, h], format: HDR, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const t = { low: make(lw, lh), full: make(canvas.width, canvas.height), accum: make(canvas.width, canvas.height), points: make(canvas.width, canvas.height) };
    this.tex = t;
    const tone = (src: GPUTexture) => dev.createBindGroup({ layout: this.pipe.tone.getBindGroupLayout(0), entries: [
      { binding: 0, resource: src.createView() }, { binding: 1, resource: this.smp },
      { binding: 2, resource: { buffer: this.buf.look } }, { binding: 3, resource: t.points.createView() },
    ] });
    this.groups = {
      meter: dev.createBindGroup({ layout: this.pipe.measure.getBindGroupLayout(0), entries: [
        { binding: 0, resource: t.low.createView() }, { binding: 4, resource: { buffer: this.buf.meter } },
      ] }),
      low: tone(t.low), accum: tone(t.accum),
      fresh: dev.createBindGroup({ layout: this.pipe.blend.getBindGroupLayout(0), entries: [{ binding: 0, resource: t.full.createView() }] }),
    };
    this.invalidate();
  }

  invalidate() {
    this.still = 0;
    this.settled = false;
  }

  /** Column of starlight above the plane at the camera: the glow no view from inside escapes. */
  private surroundings(pos: V3): number {
    let sum = 0;
    GALAXIES.forEach((g, i) => {
      const p = this.peaks[i], d = g.disc;
      if (!p || !d) return;
      const rel = sub(pos, g.pos), z = Math.abs(dot(rel, g.axes[2])), R = Math.sqrt(Math.max(0, dot(rel, rel) - z * z));
      sum += 1000 * p.thin * d.thin[2] * Math.exp(-R / d.thin[1] - (2 * z) / d.thin[2]);
    });
    return 12 * Math.min(sum, 25);
  }

  /** False while the GPU is still busy with earlier frames. */
  get ready() { return this.inFlight < 2; }

  /** Fill per-galaxy uniforms, farthest first; returns how many are on screen. */
  private writeSystems(cam: Camera): number[] {
    const { fwd, right, up } = cam.basis, pos = cam.pos, d = this.sysData;
    const visible: [number, number][] = [];
    GALAXIES.forEach((g, i) => {
      const rel = sub(pos, g.pos), c = g.disc, p = this.peaks[i];
      const local = (v: V3): V3 => [dot(v, g.axes[0]), dot(v, g.axes[1]), dot(v, g.axes[2])];
      const z = -dot(rel, fwd), dist = len(rel);
      const r = Math.max(radius(g), 8 * ((2 * cam.tanY) / this.canvas.height) * dist);
      // Screen-space bounds of the bounding sphere
      const range = (side: number, tan: number): [number, number] => {
        const flat = Math.hypot(side, z);
        if (flat <= r) return [-1, 1];
        const mid = Math.atan2(side, z), half = Math.asin(r / flat), lim = 1.5;
        if (mid - half > lim || mid + half < -lim) return [2, 2];
        const edge = (a: number) => (Math.abs(a) > lim ? Math.sign(a) : Math.tan(a) / tan);
        return [Math.max(-1, edge(mid - half)), Math.min(1, edge(mid + half))];
      };
      const [x0, x1] = range(-dot(rel, right), cam.tanX), [y0, y1] = range(-dot(rel, up), cam.tanY);
      if (x0 < x1 && y0 < y1) visible.push([i, dist]);
      d.set([
        ...local(right), g.a, ...local(up), g.youngShare, ...local(fwd), c ? 1 : 0, ...local(rel), c?.layer ?? 0,
        p?.thin ?? 0, c?.thin[1] ?? 1, c?.thin[2] ?? 1, c?.extent ?? 1,
        p?.thick ?? 0, c?.thick[1] ?? 1, c?.thick[2] ?? 1, radius(g),
        p?.young ?? 0, c?.young[1] ?? 1, c?.young[2] ?? 1, c ? 0 : plummerPeak(g),
        p?.bulge ?? 0, ...(c?.bulge.slice(1) ?? [1, 1, 1]), p?.bar ?? 0, ...(c?.bar.slice(1) ?? [1, 1, 1]),
        p?.halo ?? 0, c?.halo[1] ?? 1, 0, 0, ...(c?.dust ?? [0, 1, 1]), 0, x0, y0, x1, y1,
      ], i * SYS_FLOATS);
    });
    this.dev.queue.writeBuffer(this.buf.sys, 0, d);
    return visible.sort((a, b) => b[1] - a[1]).map((v) => v[0]);
  }

  /** Keep the number of drawn stars near the budget by moving the magnitude limit. */
  private async adapt(budget: number) {
    if (this.reading) return;
    this.reading = true;
    const { dev } = this;
    const { jobs, candidates } = this.tree, overflow = this.tree.overflow, at = this.mlim;
    const read = dev.createBuffer({ size: 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = dev.createCommandEncoder();
    enc.copyBufferToBuffer(this.buf.counter, 0, read, 0, 4);
    enc.copyBufferToBuffer(this.buf.meter, 0, read, 4, 4);
    dev.queue.submit([enc.finish()]);
    try {
      await read.mapAsync(GPUMapMode.READ);
      const data = read.getMappedRange();
      this.stars = new Uint32Array(data)[0];
      const light = new Float32Array(data)[1];
      const iris = Math.min(1, (150 / Math.max(light, 1)) ** 0.9), steady = Math.abs(Math.log(iris / this.iris)) < 0.03;
      this.iris *= (iris / this.iris) ** 0.35;
      // The view has already moved on to another limit: this sample says nothing about it
      if (this.mlim !== at) return;
      const load = Math.max(this.stars / budget, jobs / (MAX_JOBS * 0.85), candidates / (MAX_CANDIDATES * 0.85));
      let step = -1.6 * Math.log10(Math.max(load, 1e-3));
      if (overflow) step = Math.min(step, -0.4);
      const done = Math.abs(step) < 0.06;
      const next = Math.min(27, Math.max(-8, at + (done ? 0 : Math.max(-3, Math.min(0.5, step)))));
      this.settled = steady && (done || next === at);
      this.mlim = next;
    } catch {
      // Device lost; reported through dev.lost
    } finally {
      read.destroy();
      this.reading = false;
    }
  }

  /** Returns false when the image is finished and nothing had to be drawn. */
  render(cam: Camera, moving: boolean, set: Settings): boolean {
    this.resize();
    if (moving) this.invalidate();
    if (this.still >= (set.frames ?? ACCUMULATE)) return false;
    const { dev, buf, pipe, canvas } = this, tex = this.tex!;
    const w = canvas.width, h = canvas.height;
    const accumulate = !moving && this.settled;
    this.frame++;

    const target = accumulate ? tex.full : tex.low;
    const camData = new Float32Array([
      cam.tanX, cam.tanY, target.width, target.height, this.mlim, ((2 * cam.tanX) / w) * ((2 * cam.tanY) / h), 0, 0,
    ]);
    const camInts = new Uint32Array(camData.buffer);
    camInts[6] = this.frame;
    camInts[7] = accumulate ? 72 : 44;
    dev.queue.writeBuffer(buf.cam, 0, camData);
    dev.queue.writeBuffer(buf.look, 0, new Float32Array([w, h, set.exposure * this.iris, Math.max(1, Math.min(2, h / 1100)), this.surroundings(cam.pos), 0, 0, 0]));
    const order = this.writeSystems(cam);

    const enc = dev.createCommandEncoder();
    const target0 = (t: GPUTexture, loadOp: GPULoadOp = "clear") =>
      enc.beginRenderPass({ colorAttachments: [{ view: t.createView(), loadOp, storeOp: "store" }] });

    if (!accumulate) {
      // After a jump the old limit may ask for far too many stars; lower it at once
      for (let i = 0; i < 12; i++) {
        this.tree.collect({ pos: cam.pos, ...cam.basis, tanX: cam.tanX, tanY: cam.tanY, mlim: this.mlim });
        if (!this.tree.overflow) break;
        this.mlim -= 1.5;
      }
      camData[4] = this.mlim;
      dev.queue.writeBuffer(buf.cam, 0, camData);
      const n = this.tree.candidates, groups = Math.ceil(n / 64);
      dev.queue.writeBuffer(buf.jobs, 0, this.tree.f, 0, (this.tree.jobs + 1) * JOB_WORDS);
      dev.queue.writeBuffer(buf.blocks, 0, this.tree.blocks, 0, groups);
      dev.queue.writeBuffer(buf.total, 0, new Uint32Array([n, 0, 0, 0]));
      dev.queue.writeBuffer(buf.counter, 0, new Uint32Array(1));
      const c = enc.beginComputePass();
      c.setBindGroup(0, this.scene);
      c.setBindGroup(1, this.starsGroup);
      if (n) {
        c.setPipeline(pipe.expand);
        c.dispatchWorkgroups(Math.min(groups, 256), Math.ceil(groups / 256));
      }
      c.setPipeline(pipe.finish);
      c.dispatchWorkgroups(1);
      c.end();
      const p = target0(tex.points);
      p.setPipeline(pipe.points);
      p.setBindGroup(0, this.pointsGroup);
      p.drawIndirect(buf.args, 0);
      p.end();
    }

    const d = target0(target);
    d.setPipeline(pipe.diffuse);
    d.setBindGroup(0, this.scene);
    for (const i of order) d.draw(4, 1, 0, i);
    d.end();

    if (accumulate) {
      const b = target0(tex.accum, this.still ? "load" : "clear"), k = 1 / (this.still + 1);
      b.setPipeline(pipe.blend);
      b.setBlendConstant([k, k, k, k]);
      b.setBindGroup(0, this.groups.fresh);
      b.draw(3);
      b.end();
      this.still++;
    }
    if (!accumulate) {
      const m = enc.beginComputePass();
      m.setPipeline(pipe.measure);
      m.setBindGroup(0, this.groups.meter);
      m.dispatchWorkgroups(1);
      m.end();
    }
    const t = target0(this.ctx.getCurrentTexture());
    t.setPipeline(pipe.tone);
    t.setBindGroup(0, accumulate ? this.groups.accum : this.groups.low);
    t.draw(3);
    t.end();
    dev.queue.submit([enc.finish()]);
    this.inFlight++;
    void dev.queue.onSubmittedWorkDone().then(() => this.inFlight--, () => {});
    if (!accumulate) void this.adapt(set.budget);
    return true;
  }
}
