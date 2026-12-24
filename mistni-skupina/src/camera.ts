import { viewDirection } from "./catalog.ts";
import { add, cross, dot, len, mul, norm, sub, type V3 } from "./vec.ts";

export const MIN_DIST = 1e-6, MAX_DIST = 6000; // kpc
export interface Pose { target: V3; dist: number; yaw: number; pitch: number }

/** Orbit camera in double precision; yaw/pitch give the viewing direction. */
export class Camera implements Pose {
  target: V3 = [0, 0, 0];
  dist = 60;
  yaw = 0;
  pitch = -1;
  fov = (50 * Math.PI) / 180;
  aspect = 1;
  private flight: { from: Pose; to: Pose; t: number; time: number; at: (s: number) => [number, number] } | null = null;
  private zoomLeft = 0;
  private zoomAnchor: V3 = [0, 0, 0];

  get basis() {
    const fwd = viewDirection(this.yaw, this.pitch);
    const right: V3 = [Math.sin(this.yaw), -Math.cos(this.yaw), 0];
    return { fwd, right, up: cross(right, fwd) };
  }
  get pos(): V3 { return sub(this.target, mul(this.basis.fwd, this.dist)); }
  get tanY() { return Math.tan(this.fov / 2); }
  get tanX() { return this.tanY * this.aspect; }
  set(p: Pose) { Object.assign(this, { ...p, target: [...p.target] }); this.stop(); }
  stop() { this.flight = null; this.zoomLeft = 0; }

  ray(nx: number, ny: number): V3 {
    const { fwd, right, up } = this.basis;
    return norm(add(fwd, add(mul(right, nx * this.tanX), mul(up, ny * this.tanY))));
  }

  rotate(dx: number, dy: number) {
    this.flight = null;
    this.yaw += dx;
    this.pitch = Math.max(-1.5706, Math.min(1.5706, this.pitch + dy));
  }

  pan(nx: number, ny: number) {
    this.stop();
    const { right, up } = this.basis;
    this.target = add(this.target, add(mul(right, -nx * this.tanX * this.dist), mul(up, -ny * this.tanY * this.dist)));
  }

  /** Smooth zoom towards the point of interest under the cursor. */
  zoom(amount: number, anchor: V3) {
    this.flight = null;
    this.zoomLeft += amount;
    this.zoomAnchor = anchor;
  }

  /** Scale the whole view about a point; keeps it fixed on screen. */
  private scale(f: number, c: V3) {
    const g = Math.min(MAX_DIST, Math.max(MIN_DIST, this.dist * f)) / this.dist;
    this.target = add(c, mul(sub(this.target, c), g));
    this.dist *= g;
  }

  /** Optimal zoom-and-pan path (van Wijk & Nuij 2003). */
  fly(to: Pose) {
    this.stop();
    const turn = Math.PI * 2;
    const yaw = this.yaw + ((((to.yaw - this.yaw + Math.PI) % turn) + turn) % turn) - Math.PI;
    const from: Pose = { target: [...this.target], dist: this.dist, yaw: this.yaw, pitch: this.pitch };
    const u1 = len(sub(to.target, from.target)), w0 = from.dist, w1 = to.dist, rho = 1.2;
    let S: number, at: (s: number) => [number, number];
    if (u1 < 1e-3 * Math.min(w0, w1)) {
      S = Math.abs(Math.log(w1 / w0)) / rho;
      at = (s) => [s, w0 * (w1 / w0) ** s];
    } else {
      const b = (w: number, sign: number) => (w1 * w1 - w0 * w0 + sign * rho ** 4 * u1 * u1) / (2 * w * rho * rho * u1);
      // asinh form stays accurate for the huge ratios met here
      const r0 = -Math.asinh(b(w0, 1)), r1 = -Math.asinh(b(w1, -1));
      S = (r1 - r0) / rho;
      at = (k) => {
        const s = k * S * rho + r0;
        // (cosh r0 tanh s - sinh r0), written without cancellation
        const u = (w0 * Math.sinh(s - r0)) / (rho * rho * Math.cosh(s) * u1);
        return [Math.min(1, Math.max(0, u)), (w0 * Math.cosh(r0)) / Math.cosh(s)];
      };
    }
    this.flight = { from, to: { ...to, yaw }, t: 0, time: Math.min(9, 1.2 + S * 0.38), at };
  }

  /** Advance animations; returns true while moving. */
  update(dt: number): boolean {
    const f = this.flight;
    if (f) {
      f.t = Math.min(1, f.t + dt / f.time);
      const e = f.t * f.t * (3 - 2 * f.t);
      const [u, w] = f.at(e);
      this.target = f.t === 1 ? [...f.to.target] : add(f.from.target, mul(sub(f.to.target, f.from.target), u));
      this.dist = f.t === 1 ? f.to.dist : w;
      this.yaw = f.from.yaw + (f.to.yaw - f.from.yaw) * e;
      this.pitch = f.from.pitch + (f.to.pitch - f.from.pitch) * e;
      if (f.t === 1) this.flight = null;
      return true;
    }
    if (Math.abs(this.zoomLeft) > 1e-4) {
      const step = this.zoomLeft * (1 - Math.exp(-dt * 9));
      this.zoomLeft -= step;
      this.scale(Math.exp(step), this.zoomAnchor);
      return true;
    }
    return false;
  }

  /** Screen position in NDC, or null when behind the camera. */
  project(p: V3): [number, number, number] | null {
    const r = sub(p, this.pos), { fwd, right, up } = this.basis;
    const z = dot(r, fwd);
    return z <= 0 ? null : [dot(r, right) / (z * this.tanX), dot(r, up) / (z * this.tanY), z];
  }
}
