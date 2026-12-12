import * as THREE from 'three';

const CELL = 0.25;

/**
 * Approximate world occupancy map for collisions.
 * Seeds a ground plane, grows from XR hit-tests / user anchors / floor probes.
 */
export class WorldMap {
  constructor(scene) {
    this.scene = scene;
    this.surfaces = [];
    this.occupancy = new Map();
    this.debugGroup = new THREE.Group();
    this.debugGroup.name = 'worldMapDebug';
    this.debugGroup.visible = false;
    scene.add(this.debugGroup);

    this.markerMat = new THREE.MeshBasicMaterial({
      color: 0x6fcf97,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    // Default floor under the device (~eye height 1.45 m)
    this.addPlane(new THREE.Vector3(0, -1.45, 0), new THREE.Vector3(0, 1, 0), 8, 'floor');
  }

  key(x, y, z) {
    const ix = Math.floor(x / CELL);
    const iy = Math.floor(y / CELL);
    const iz = Math.floor(z / CELL);
    return `${ix},${iy},${iz}`;
  }

  markOccupied(point) {
    const k = this.key(point.x, point.y, point.z);
    this.occupancy.set(k, {
      x: Math.floor(point.x / CELL) * CELL + CELL / 2,
      y: Math.floor(point.y / CELL) * CELL + CELL / 2,
      z: Math.floor(point.z / CELL) * CELL + CELL / 2,
    });
  }

  addPlane(point, normal, size = 1.2, label = 'surface') {
    const n = normal.clone().normalize();
    const surface = {
      point: point.clone(),
      normal: n,
      size,
      label,
    };
    this.surfaces.push(surface);

    // Fill occupancy near the plane
    const steps = Math.max(3, Math.round(size / CELL));
    const tangent = new THREE.Vector3();
    const bitangent = new THREE.Vector3();
    if (Math.abs(n.y) < 0.9) {
      tangent.crossVectors(n, new THREE.Vector3(0, 1, 0)).normalize();
    } else {
      tangent.crossVectors(n, new THREE.Vector3(1, 0, 0)).normalize();
    }
    bitangent.crossVectors(n, tangent).normalize();

    for (let i = -steps; i <= steps; i += 1) {
      for (let j = -steps; j <= steps; j += 1) {
        const p = point
          .clone()
          .addScaledVector(tangent, i * CELL)
          .addScaledVector(bitangent, j * CELL);
        this.markOccupied(p);
      }
    }

    const geo = new THREE.PlaneGeometry(size, size);
    const mesh = new THREE.Mesh(geo, this.markerMat);
    mesh.position.copy(point);
    mesh.lookAt(point.clone().add(n));
    this.debugGroup.add(mesh);
    return surface;
  }

  /**
   * Probe along a world ray and optionally register a soft hit plane.
   * Used by iOS fallback to grow the map while looking around.
   */
  probeRay(origin, direction, maxDist = 4, register = false) {
    let best = null;
    let bestT = Infinity;

    for (const s of this.surfaces) {
      const denom = direction.dot(s.normal);
      if (Math.abs(denom) < 1e-4) continue;
      const t = s.point.clone().sub(origin).dot(s.normal) / denom;
      if (t < 0.15 || t > maxDist || t >= bestT) continue;
      const hit = origin.clone().addScaledVector(direction, t);
      const lateral = hit.clone().sub(s.point);
      const planar = lateral.length() - Math.abs(lateral.dot(s.normal));
      if (planar > s.size * 0.55) continue;
      bestT = t;
      best = { point: hit, normal: s.normal.clone(), distance: t, surface: s };
    }

    // Occupancy voxel fallback
    if (!best) {
      const steps = Math.ceil(maxDist / (CELL * 0.5));
      for (let i = 1; i <= steps; i += 1) {
        const t = i * CELL * 0.5;
        const p = origin.clone().addScaledVector(direction, t);
        if (this.occupancy.has(this.key(p.x, p.y, p.z))) {
          best = {
            point: p,
            normal: direction.clone().multiplyScalar(-1).normalize(),
            distance: t,
            surface: null,
          };
          break;
        }
      }
    }

    if (best && register && best.distance < 3.5) {
      this.markOccupied(best.point);
    }
    return best;
  }

  /**
   * Sphere cast against mapped surfaces / occupancy.
   * Returns push-out normal and penetration depth when colliding.
   */
  collideSphere(center, radius) {
    let deepest = null;

    for (const s of this.surfaces) {
      const toCenter = center.clone().sub(s.point);
      const dist = toCenter.dot(s.normal);
      if (dist > radius || dist < -radius * 2) continue;

      const onPlane = center.clone().addScaledVector(s.normal, -dist);
      const planar = onPlane.clone().sub(s.point);
      if (planar.length() > s.size * 0.6) continue;

      const penetration = radius - dist;
      if (penetration > 0 && (!deepest || penetration > deepest.penetration)) {
        deepest = {
          normal: s.normal.clone(),
          penetration,
          point: onPlane,
          label: s.label,
        };
      }
    }

    // Voxel neighborhood
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const cx = Math.floor(center.x / CELL) + dx;
          const cy = Math.floor(center.y / CELL) + dy;
          const cz = Math.floor(center.z / CELL) + dz;
          const cell = this.occupancy.get(`${cx},${cy},${cz}`);
          if (!cell) continue;
          const cellCenter = new THREE.Vector3(cell.x, cell.y, cell.z);
          const delta = center.clone().sub(cellCenter);
          const half = CELL * 0.5 + radius;
          if (
            Math.abs(delta.x) > half ||
            Math.abs(delta.y) > half ||
            Math.abs(delta.z) > half
          ) {
            continue;
          }
          // Approximate push along dominant axis
          const ax = Math.abs(delta.x);
          const ay = Math.abs(delta.y);
          const az = Math.abs(delta.z);
          let normal;
          let penetration;
          if (ay >= ax && ay >= az) {
            normal = new THREE.Vector3(0, Math.sign(delta.y) || 1, 0);
            penetration = half - ay;
          } else if (ax >= az) {
            normal = new THREE.Vector3(Math.sign(delta.x) || 1, 0, 0);
            penetration = half - ax;
          } else {
            normal = new THREE.Vector3(0, 0, Math.sign(delta.z) || 1);
            penetration = half - az;
          }
          if (penetration > 0 && (!deepest || penetration > deepest.penetration)) {
            deepest = {
              normal,
              penetration,
              point: cellCenter,
              label: 'occupancy',
            };
          }
        }
      }
    }

    return deepest;
  }

  setDebugVisible(visible) {
    this.debugGroup.visible = visible;
  }
}
