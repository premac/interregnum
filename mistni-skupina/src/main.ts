import "./style.css";
import { Camera, type Pose } from "./camera.ts";
import { GALAXIES, radius, SUN } from "./catalog.ts";
import { Renderer, type Settings } from "./renderer.ts";
import { add, dot, len, mul, norm, sub, type V3 } from "./vec.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("view"), message = $("message");
const cam = new Camera();
const settings: Settings = { exposure: 1, budget: 300_000 };
const named = (part: string) => GALAXIES.find((g) => g.name.includes(part))!;

/** Looking at a galaxy as it appears from the Sun, from a given distance. */
function fromSun(part: string, dist: number): Pose {
  const g = named(part), d = norm(sub(g.pos, SUN));
  return { target: g.pos, dist, yaw: Math.atan2(d[1], d[0]), pitch: Math.asin(d[2]) };
}
const PLACES: Record<string, Pose> = {
  "Místní skupina": { target: mul(named("M31").pos, 0.5), dist: 1100, yaw: 0.55, pitch: -0.5 },
  "Mléčná dráha": { target: [0, 0, 0], dist: 46, yaw: 0.35, pitch: -0.95 },
  "Z boku": { target: [0, 0, 0], dist: 42, yaw: 1.1, pitch: -0.012 },
  "Obloha u Slunce": { target: SUN, dist: 1e-5, yaw: 0, pitch: 0.02 },
  "Okolí Slunce": { target: SUN, dist: 0.05, yaw: 0.6, pitch: -0.5 },
  "Střed Galaxie": { target: [0, 0, 0], dist: 0.03, yaw: 0.35, pitch: -0.6 },
  "Andromeda": fromSun("M31", 62),
  "Trojúhelník": fromSun("M33", 20),
  "Magellanova mračna": { ...fromSun("Velké", 45), target: mul(add(named("Velké").pos, named("Malé").pos), 0.5) },
  "ω Centauri": fromSun("ω", 0.09),
};
cam.set(PLACES["Mléčná dráha"]);

let dirty = true;
const wake = () => { dirty = true; };

// --- Controls ---------------------------------------------------------------
const ndc = (x: number, y: number): [number, number] => [(x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2];

/** Point under the cursor: a disc plane if the ray hits one, else the target's depth. */
function anchor(x: number, y: number): V3 {
  const ray = cam.ray(...ndc(x, y)), pos = cam.pos;
  let best = Infinity;
  for (const g of GALAXIES) {
    const rel = sub(g.pos, pos);
    if (g.disc) {
      const down = dot(ray, g.axes[2]);
      if (Math.abs(down) < 0.03) continue;
      const t = dot(rel, g.axes[2]) / down;
      if (t > 0 && t < best && len(sub(add(pos, mul(ray, t)), g.pos)) < g.disc.rMax * 0.7) best = t;
    }
  }
  // Inside a disc, or close to the target: zoom at the target's distance
  if (best === Infinity || cam.dist < 0.5) best = cam.dist / dot(ray, cam.basis.fwd);
  return add(pos, mul(ray, best));
}

const touches = new Map<number, [number, number]>();
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  touches.set(e.pointerId, [e.clientX, e.clientY]);
});
for (const t of ["pointerup", "pointercancel"] as const) canvas.addEventListener(t, (e) => touches.delete(e.pointerId));
canvas.addEventListener("pointermove", (e) => {
  const last = touches.get(e.pointerId);
  if (!last) return;
  const dx = e.clientX - last[0], dy = e.clientY - last[1];
  if (touches.size === 2) {
    const other = [...touches].find(([id]) => id !== e.pointerId)![1];
    const before = Math.hypot(last[0] - other[0], last[1] - other[1]), after = Math.hypot(e.clientX - other[0], e.clientY - other[1]);
    cam.pan(dx / innerWidth, -dy / innerHeight);
    if (before > 10 && after > 10) cam.zoom(Math.log(before / after), anchor((e.clientX + other[0]) / 2, (e.clientY + other[1]) / 2));
  } else if (e.buttons & 6 || e.shiftKey) cam.pan((2 * dx) / innerWidth, (-2 * dy) / innerHeight);
  else {
    // From inside, dragging grabs the sky; from outside it turns the object
    const inside = cam.dist < 1e-3, k = inside ? (2 * cam.tanY) / innerHeight : 0.005;
    cam.rotate((inside ? 1 : -1) * dx * k, (inside ? 1 : -1) * dy * k);
  }
  touches.set(e.pointerId, [e.clientX, e.clientY]);
  wake();
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const px = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
  cam.zoom(Math.max(-0.6, Math.min(0.6, px * (e.ctrlKey ? 0.012 : 0.0022))), anchor(e.clientX, e.clientY));
}, { passive: false });
canvas.addEventListener("dblclick", (e) => cam.zoom(-2.3, anchor(e.clientX, e.clientY)));
canvas.addEventListener("keydown", (e) => {
  const turn: Record<string, [number, number]> = { ArrowLeft: [0.08, 0], ArrowRight: [-0.08, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] };
  if (turn[e.key]) cam.rotate(...turn[e.key]);
  else if (e.key === "+" || e.key === "=") cam.zoom(-0.4, cam.target);
  else if (e.key === "-") cam.zoom(0.4, cam.target);
  else return;
  e.preventDefault();
  wake();
});

const go = (p: Pose) => (matchMedia("(prefers-reduced-motion: reduce)").matches ? cam.set(p) : cam.fly(p), wake());
for (const [name, pose] of Object.entries(PLACES)) {
  const b = document.createElement("button");
  b.textContent = name;
  b.onclick = () => go(pose);
  $("places").append(b);
}

const cs = new Intl.NumberFormat("cs", { maximumSignificantDigits: 2 });
function bind(id: string, apply: (v: number) => string) {
  const input = $<HTMLInputElement>(id);
  const run = () => { $(id + "-o").textContent = apply(+input.value); wake(); };
  input.addEventListener("input", run);
  run();
}
bind("exposure", (v) => { settings.exposure = 1.6 * 2 ** v; return `${v > 0 ? "+" : ""}${v.toLocaleString("cs")} EV`; });
bind("budget", (v) => { settings.budget = 10 ** v; return cs.format(settings.budget); });
$("names").addEventListener("change", wake);

// --- Overlay ----------------------------------------------------------------
const marks = [
  { name: "Slunce", pos: SUN, size: 0, priority: 0, el: null as HTMLElement | null },
  ...GALAXIES.filter((g) => g.labelPriority < 9).map((g) => ({ name: g.name, pos: g.pos, size: radius(g), priority: g.labelPriority, el: null as HTMLElement | null })),
].sort((a, b) => a.priority - b.priority);
for (const m of marks) {
  const b = (m.el = document.createElement("button"));
  b.textContent = m.name;
  b.tabIndex = -1;
  if (m.name === "Slunce") b.className = "sun";
  b.onclick = () => go({ target: m.pos, dist: m.size ? m.size * 2 : 0.01, yaw: cam.yaw, pitch: cam.pitch });
  $("labels").append(b);
}
function drawLabels() {
  const on = $<HTMLInputElement>("names").checked, pos = cam.pos;
  const used: [number, number, number][] = [];
  for (const m of marks) {
    const p = on ? cam.project(m.pos) : null, d = len(sub(m.pos, pos));
    let show = !!p && Math.abs(p[0]) < 1 && p[1] < 1 && ((1 + p[1]) / 2) * innerHeight > 84;
    if (show && m.size) show = d > m.size * 0.6 && m.size / d > [0, 0.0015, 0.0008, 0.0022][m.priority];
    if (show && !m.size) show = d < 60 && d > 1e-4;
    if (show) {
      // Names of galaxies that fill the view sit above them, not on the nucleus
      const px = ((m.size / d) * innerHeight) / (2 * cam.tanY), lift = px > 6 ? Math.min(12 + px * 0.5, innerHeight * 0.38) : 0;
      m.el!.classList.toggle("lifted", lift > 0);
      const x = ((p![0] + 1) / 2) * innerWidth, y = ((1 - p![1]) / 2) * innerHeight - lift, w = m.name.length * 7 + 24;
      show = !used.some(([a, b, c]) => Math.abs(b - y) < 20 && x < a + c && a < x + w);
      if (show) {
        used.push([x, y, w]);
        m.el!.style.transform = `translate(${(x - 9).toFixed(1)}px, ${(y - 14).toFixed(1)}px)`;
      }
    }
    m.el!.style.display = show ? "" : "none";
  }
}
function drawScale() {
  const ly = 3261.56; // light years per kpc
  const perPx = ((2 * cam.tanY * cam.dist) / innerHeight) * ly;
  const raw = perPx * 150, e = 10 ** Math.floor(Math.log10(raw)), v = e * (raw / e >= 5 ? 5 : raw / e >= 2 ? 2 : 1);
  const el = $("scale");
  (el.firstElementChild as HTMLElement).style.width = `${v / perPx}px`;
  const AU = 63241;
  el.lastElementChild!.textContent =
    v >= 1e6 ? `${cs.format(v / 1e6)} mil. světelných let` : v >= 0.1 ? `${cs.format(v)} sv. let` : `${cs.format(v * AU)} au`;
}

// --- Main loop --------------------------------------------------------------
function resize() {
  // Cap the pixel count so that 4K and 5K screens stay fluid
  const dpr = Math.min(devicePixelRatio, 2, Math.sqrt(5e6 / (innerWidth * innerHeight)));
  canvas.width = Math.max(1, Math.round(innerWidth * dpr));
  canvas.height = Math.max(1, Math.round(innerHeight * dpr));
  cam.aspect = innerWidth / innerHeight;
  wake();
}
addEventListener("resize", resize);
resize();

let failed = false;
const fail = (e: unknown) => {
  failed = true;
  message.hidden = false;
  const no = e instanceof Error && e.message === "no-webgpu";
  message.textContent = no
    ? "Tento prohlížeč nebo grafická karta nezpřístupňuje WebGPU.\nZkuste aktuální Chrome, Edge, Safari nebo Firefox na počítači."
    : `Vykreslování selhalo. Zkuste stránku načíst znovu.\n${e instanceof Error ? e.message : e}`;
};

Renderer.create(canvas, (why) => fail(new Error(why))).then((r) => {
  if (import.meta.env.DEV) Object.assign(window, { renderer: r });
  let last = performance.now(), slow = 16, share = 1, lastStats = 0;
  const tick = (now: number) => {
    if (failed) return;
    requestAnimationFrame(tick);
    if (!r.ready) return;
    const ms = now - last;
    last = now;
    const moving = cam.update(Math.min(0.05, ms / 1000)) || dirty;
    dirty = false;
    const drew = r.render(cam, moving, { ...settings, budget: settings.budget * share });
    if (moving) {
      drawLabels();
      drawScale();
      // Trade diffuse resolution, then stars, for frame rate
      slow = slow * 0.9 + ms * 0.1;
      if (slow > 26 && r.motionScale > 0.25) { r.motionScale -= 0.05; slow = 16; }
      else if (slow > 26 && share > 0.15) { share *= 0.85; slow = 16; }
      else if (slow < 14 && share < 1) { share = Math.min(1, share * 1.08); slow = 16; }
      else if (slow < 12 && r.motionScale < 0.75) { r.motionScale += 0.05; slow = 16; }
    } else slow = 16;
    if (drew && now - lastStats > 250) {
      lastStats = now;
      $("stats").textContent = `Zobrazeno ${r.stars.toLocaleString("cs")} hvězd do ${r.mlim.toLocaleString("cs", { maximumFractionDigits: 1 })} mag`;
    }
    canvas.dataset.done = String(!drew);
    message.hidden = true;
  };
  requestAnimationFrame(tick);
}).catch(fail);

// Hook for automated screenshots during development
if (import.meta.env.DEV) Object.assign(window, { cam, PLACES, wake, settings });
