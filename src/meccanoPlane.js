import * as THREE from 'three';

const METAL = 0xc5ced8;
const METAL_DARK = 0x6e7884;
const RED = 0xe03131;
const WASHER_COLORS = [0xe8eef4, 0xd4dae2, 0xc0c6ce];

function metalMat(color = METAL, metalness = 0.78, roughness = 0.32) {
  return new THREE.MeshStandardMaterial({
    color,
    metalness,
    roughness,
  });
}

function redMat() {
  return new THREE.MeshStandardMaterial({
    color: RED,
    metalness: 0.15,
    roughness: 0.48,
    emissive: 0x3a0505,
    emissiveIntensity: 0.18,
  });
}

/** Flat Meccano strip with circular hole cutouts punched visually. */
function makeStrip(length, width, thickness, holes, material) {
  const group = new THREE.Group();
  const plate = new THREE.Mesh(
    new THREE.BoxGeometry(length, thickness, width),
    material,
  );
  plate.castShadow = true;
  plate.receiveShadow = true;
  group.add(plate);

  const holeMat = new THREE.MeshBasicMaterial({ color: 0x1a222c });
  const spacing = length / (holes + 1);
  const holeR = Math.min(width * 0.32, thickness * 3.2, 0.007);
  for (let i = 1; i <= holes; i += 1) {
    const hole = new THREE.Mesh(
      new THREE.CylinderGeometry(holeR, holeR, thickness * 1.6, 14),
      holeMat,
    );
    hole.position.x = -length / 2 + spacing * i;
    group.add(hole);
  }
  return group;
}

function makeBolt(size = 0.012) {
  const g = new THREE.Group();
  const head = new THREE.Mesh(
    new THREE.CylinderGeometry(size * 1.15, size * 1.15, size * 0.55, 6),
    metalMat(0xe4eaf0, 0.9, 0.22),
  );
  const nut = new THREE.Mesh(
    new THREE.CylinderGeometry(size, size, size * 0.4, 6),
    metalMat(0xb0b8c0, 0.88, 0.28),
  );
  nut.position.y = -size * 0.75;
  g.add(head, nut);
  return g;
}

function makeWheel(radius = 0.06, width = 0.032) {
  const g = new THREE.Group();
  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, width, 32),
    metalMat(0xd0d8e0, 0.82, 0.28),
  );
  rim.rotation.z = Math.PI / 2;
  const groove = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 0.78, width * 0.2, 10, 32),
    metalMat(0x7a848e, 0.75, 0.4),
  );
  groove.rotation.y = Math.PI / 2;
  const hub = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.24, radius * 0.24, width * 1.2, 16),
    metalMat(0xeef2f6, 0.92, 0.18),
  );
  hub.rotation.z = Math.PI / 2;
  g.add(rim, groove, hub);
  return g;
}

/**
 * Procedural Meccano-style monoplane:
 * silver perforated rails, bright red wing, oversized front wheels, bolts.
 */
export function createMeccanoPlane() {
  const root = new THREE.Group();
  root.name = 'meccanoPlane';

  const silver = metalMat();
  const red = redMat();

  const railLen = 0.44;
  const rail = (z) => {
    const strip = makeStrip(railLen, 0.026, 0.009, 12, silver);
    strip.position.set(0, 0.028, z);
    strip.rotation.y = z > 0 ? -0.045 : 0.045;
    return strip;
  };
  root.add(rail(0.032), rail(-0.032));

  for (const x of [-0.14, 0.0, 0.14]) {
    const brace = makeStrip(0.07, 0.018, 0.007, 2, silver);
    brace.rotation.y = Math.PI / 2;
    brace.position.set(x, 0.028, 0);
    root.add(brace);
  }

  // Bright red wing — wider chord so it reads as a plate, not a rod
  const wing = makeStrip(0.4, 0.07, 0.008, 10, red);
  wing.rotation.y = Math.PI / 2;
  wing.position.set(0.09, 0.055, 0);
  root.add(wing);

  const wingBoltL = makeBolt(0.011);
  wingBoltL.position.set(0.09, 0.068, 0.045);
  const wingBoltR = makeBolt(0.011);
  wingBoltR.position.set(0.09, 0.068, -0.045);
  root.add(wingBoltL, wingBoltR);

  const nose = new THREE.Group();
  for (let i = 0; i < 3; i += 1) {
    const washer = new THREE.Mesh(
      new THREE.CylinderGeometry(0.015 - i * 0.001, 0.015 - i * 0.001, 0.004, 18),
      metalMat(WASHER_COLORS[i], 0.9, 0.22),
    );
    washer.rotation.z = Math.PI / 2;
    washer.position.x = 0.225 + i * 0.005;
    nose.add(washer);
  }
  const noseBolt = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, 0.014, 6),
    metalMat(0xf0f4f8, 0.95, 0.16),
  );
  noseBolt.rotation.z = Math.PI / 2;
  noseBolt.position.x = 0.242;
  nose.add(noseBolt);

  const prop = makeStrip(0.06, 0.018, 0.006, 2, silver);
  prop.position.set(0.215, 0.028, 0);
  nose.add(prop);
  root.add(nose);

  const gear = new THREE.Group();
  gear.position.set(0.125, -0.005, 0);

  const bracketL = makeStrip(0.08, 0.018, 0.007, 3, silver);
  bracketL.rotation.z = Math.PI / 2;
  bracketL.position.set(0, -0.012, 0.05);
  const bracketR = bracketL.clone();
  bracketR.position.z = -0.05;
  gear.add(bracketL, bracketR);

  const axle = new THREE.Mesh(
    new THREE.CylinderGeometry(0.007, 0.007, 0.14, 12),
    metalMat(0xb4bec8, 0.88, 0.28),
  );
  axle.rotation.x = Math.PI / 2;
  axle.position.y = -0.05;
  gear.add(axle);

  const wheelL = makeWheel(0.062, 0.034);
  wheelL.position.set(0, -0.05, 0.075);
  const wheelR = makeWheel(0.062, 0.034);
  wheelR.position.set(0, -0.05, -0.075);
  gear.add(wheelL, wheelR);

  const axleBoltL = makeBolt(0.01);
  axleBoltL.rotation.x = Math.PI / 2;
  axleBoltL.position.set(0, -0.05, 0.095);
  const axleBoltR = axleBoltL.clone();
  axleBoltR.position.z = -0.095;
  gear.add(axleBoltL, axleBoltR);
  root.add(gear);

  const hStab = makeStrip(0.11, 0.024, 0.006, 3, silver);
  hStab.rotation.y = Math.PI / 2;
  hStab.position.set(-0.195, 0.034, 0);
  const vStab = makeStrip(0.075, 0.022, 0.006, 2, silver);
  vStab.rotation.z = Math.PI / 2;
  vStab.position.set(-0.21, 0.065, 0);
  root.add(hStab, vStab);

  const tailBolt = makeBolt(0.009);
  tailBolt.position.set(-0.195, 0.048, 0);
  root.add(tailBolt);

  const proxy = new THREE.Mesh(
    new THREE.BoxGeometry(0.42, 0.14, 0.3),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  proxy.position.set(0.02, 0.015, 0);
  proxy.name = 'collisionProxy';
  root.add(proxy);

  root.userData.wheels = [wheelL, wheelR];
  root.userData.proxy = proxy;

  return root;
}
