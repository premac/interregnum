import * as THREE from 'three';
import { createMeccanoPlane } from './meccanoPlane.js';
import { WorldMap } from './worldMap.js';
import { DragSteering } from './controls.js';
import { FlightController } from './flight.js';
import { ArSession } from './arSession.js';

const canvas = document.getElementById('ar-canvas');
const videoEl = document.getElementById('camera-feed');
const splash = document.getElementById('splash');
const hud = document.getElementById('hud');
const modeBadge = document.getElementById('mode-badge');
const speedReadout = document.getElementById('speed-readout');
const hudHint = document.getElementById('hud-hint');
const compatNote = document.getElementById('compat-note');
const btnStart = document.getElementById('btn-start');
const btnDemo = document.getElementById('btn-demo');
const btnAnchor = document.getElementById('btn-anchor');

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setClearColor(0x000000, 0);
renderer.xr.enabled = false;

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(
  65,
  window.innerWidth / window.innerHeight,
  0.05,
  50,
);
camera.position.set(0, 0.2, 0.8);

const hemi = new THREE.HemisphereLight(0xf5f7ff, 0x4a3828, 1.35);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xffffff, 1.55);
key.position.set(2.2, 3.8, 2.2);
scene.add(key);
const fill = new THREE.DirectionalLight(0xb8cff0, 0.55);
fill.position.set(-2.4, 1.2, -1.2);
scene.add(fill);
const rim = new THREE.DirectionalLight(0xffc9a8, 0.4);
rim.position.set(0.5, 1.5, -3);
scene.add(rim);

// Subtle demo ground (hidden when camera fills background)
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(6, 48),
  new THREE.MeshStandardMaterial({
    color: 0x1c2433,
    metalness: 0.1,
    roughness: 0.95,
    transparent: true,
    opacity: 0.85,
  }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -1.2;
ground.name = 'demoGround';
scene.add(ground);

const worldMap = new WorldMap(scene);
const plane = createMeccanoPlane();
plane.scale.setScalar(2.4);
scene.add(plane);

const flight = new FlightController(plane, worldMap);
const steering = new DragSteering(canvas);
const ar = new ArSession({ renderer, scene, camera, videoEl, worldMap });

let running = false;
let clock = new THREE.Clock();

function modeLabel(mode) {
  switch (mode) {
    case 'webxr':
      return 'WebXR AR';
    case 'camera-orientation':
      return 'Kamera + orientace';
    case 'demo':
      return 'Demo';
    default:
      return mode;
  }
}

async function showCompat() {
  const caps = await ArSession.detect();
  if (caps.isIOS) {
    compatNote.textContent =
      'iPhone: Safari obvykle nemá plné WebXR world tracking — použijeme kameru a orientaci. Kolize rostou z podlahy a tlačítka „Přidat povrch“.';
  } else if (caps.hasXR) {
    compatNote.textContent =
      'Toto zařízení hlásí podporu WebXR immersive-ar. Zkusíme ji nejdřív.';
  } else {
    compatNote.textContent =
      'WebXR AR není k dispozici. Spustí se kamerový režim, případně demo.';
  }
}

showCompat();

function onResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}
window.addEventListener('resize', onResize);

function setHudForMode(mode) {
  modeBadge.textContent = modeLabel(mode);
  ground.visible = mode === 'demo';
  if (mode === 'demo') {
    renderer.setClearColor(0x0b1220, 1);
    hudHint.textContent = 'Táhni myší / prstem — nos míří do středu';
  } else if (mode === 'camera-orientation') {
    renderer.setClearColor(0x000000, 0);
    hudHint.textContent =
      'Táhni prstem — nos míří do středu. „Přidat povrch“ mapuje zeď/zem.';
  } else {
    renderer.setClearColor(0x000000, 0);
    hudHint.textContent = 'WebXR: mapujeme hit-testy. Táhni pro řízení.';
  }
}

async function begin(preferred) {
  btnStart.disabled = true;
  btnDemo.disabled = true;
  try {
    const mode = await ar.start(preferred);
    splash.classList.add('hidden');
    hud.classList.remove('hidden');
    setHudForMode(mode);
    flight.resetNearCamera(camera);
    running = true;
    clock.start();
    if (mode === 'webxr') {
      renderer.setAnimationLoop(xrLoop);
    } else {
      renderer.setAnimationLoop(fallbackLoop);
    }
  } catch (err) {
    console.error(err);
    compatNote.textContent =
      err?.message ||
      'Nepodařilo se spustit AR. Zkus demo bez kamery, nebo povol oprávnění.';
    btnStart.disabled = false;
    btnDemo.disabled = false;
  }
}

btnStart.addEventListener('click', () => begin('auto'));
btnDemo.addEventListener('click', () => begin('demo'));
btnAnchor.addEventListener('click', () => {
  const p = ar.addAnchorAhead();
  hudHint.textContent = `Povrch přidán (~${p.distanceTo(
    camera.getWorldPosition(new THREE.Vector3()),
  ).toFixed(1)} m)`;
  setTimeout(() => {
    hudHint.textContent = 'Táhni prstem — nos míří do středu obrazovky';
  }, 1800);
});

function stepFlight(dt) {
  const steer = steering.update(dt);
  const speed = flight.update(dt, steer, camera);
  const alt = plane.position.y + 1.45;
  speedReadout.textContent = `${speed.toFixed(1)} m/s · ${Math.max(0, alt).toFixed(1)} m`;
  ar.updateFallbackScan(dt);
}

function fallbackLoop() {
  if (!running) return;
  const dt = Math.min(0.05, clock.getDelta());
  if (ar.mode === 'camera-orientation') {
    ar.updateCameraFromOrientation();
  } else if (ar.mode === 'demo') {
    // Gentle idle orbit of light for polish
    key.position.x = Math.cos(performance.now() * 0.0004) * 2.5;
  }
  stepFlight(dt);
  renderer.render(scene, camera);
}

function xrLoop(_time, frame) {
  if (!running) return;
  const dt = Math.min(0.05, clock.getDelta());
  if (frame) ar.ingestXrHits(frame);
  stepFlight(dt);
  // XR renderer handles camera pose
  renderer.render(scene, camera);
}

// Idle preview: plane hero in upper half; framing adapts to portrait phones
function idlePreview() {
  if (running) return;
  const t = performance.now() * 0.001;
  const portrait = window.innerHeight > window.innerWidth * 1.15;
  const scale = portrait ? 1.75 : 2.15;
  const camZ = portrait ? 2.9 : 2.45;
  const planeY = portrait ? 0.48 : 0.5;

  plane.scale.setScalar(scale);
  plane.position.set(
    Math.sin(t * 0.28) * 0.05,
    planeY + Math.sin(t * 0.9) * 0.025,
    0.0,
  );
  // Limited yaw so wheels/wing stay readable and in-frame
  plane.rotation.set(
    0.22 + Math.sin(t * 0.55) * 0.03,
    0.55 + Math.sin(t * 0.22) * 0.55,
    Math.sin(t * 0.7) * 0.08,
  );
  camera.position.set(0.05, 0.18, camZ);
  camera.lookAt(0, 0.02, 0);
  renderer.setClearColor(0x0b1220, 1);
  ground.visible = true;
  ground.position.y = -1.05;
  renderer.render(scene, camera);
  requestAnimationFrame(idlePreview);
}
idlePreview();
