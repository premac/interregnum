import * as THREE from 'three';

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _look = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _aim = new THREE.Quaternion();

/**
 * Flight model: constant forward speed with drag-based aim toward viewport center.
 * Collisions bounce / skim using WorldMap sphere tests.
 */
export class FlightController {
  constructor(plane, worldMap) {
    this.plane = plane;
    this.worldMap = worldMap;
    this.speed = 1.55;
    this.baseSpeed = 1.55;
    this.yaw = 0;
    this.pitch = 0;
    this.bank = 0;
    this.velocity = new THREE.Vector3(1.55, 0, 0);
    this.radius = 0.16;
    this.position = plane.position;
  }

  /**
   * @param {number} dt
   * @param {{x:number,y:number}} steer normalized drag offset
   * @param {THREE.Camera} camera
   */
  update(dt, steer, camera) {
    // Desired aim: from plane toward a point on the camera forward ray near screen center,
    // offset inverted by drag so dragging left puts plane left while nose still seeks center.
    camera.getWorldDirection(_fwd);
    const camPos = camera.getWorldPosition(new THREE.Vector3());

    // Place a virtual aim point: screen-center depth ~ plane distance, then steer offset
    // moves the *plane* and nose turns back toward center.
    const depth = THREE.MathUtils.clamp(
      this.position.distanceTo(camPos),
      1.05,
      2.4,
    );
    const centerPoint = camPos.clone().addScaledVector(_fwd, depth);

    _right.crossVectors(_fwd, _up).normalize();
    if (_right.lengthSq() < 1e-4) {
      _right.set(1, 0, 0);
    }
    const camUp = new THREE.Vector3().crossVectors(_right, _fwd).normalize();

    // Drag moves plane laterally in camera frame; nose aims at viewport center point
    const lateral = steer.x * 1.15;
    const vertical = steer.y * 0.8;
    const desiredPos = centerPoint
      .clone()
      .addScaledVector(_right, lateral * depth * 0.42)
      .addScaledVector(camUp, vertical * depth * 0.32);

    // Soft leash keeps the plane readable on phone screens
    this.position.lerp(desiredPos, 1 - Math.exp(-2.6 * dt));
    this.speed = this.baseSpeed + Math.min(0.55, Math.hypot(steer.x, steer.y) * 0.35);

    // Nose aims at viewport center (centerPoint)
    _look.copy(centerPoint).sub(this.position).normalize();
    if (_look.lengthSq() < 1e-6) {
      _look.copy(_fwd);
    }

    _aim.setFromUnitVectors(new THREE.Vector3(1, 0, 0), _look);

    // Gentle bank with lateral steer (keep readable, avoid wild rolls)
    const targetBank = -steer.x * 0.38;
    this.bank += (targetBank - this.bank) * (1 - Math.exp(-5 * dt));
    const forwardAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(_aim);
    const bankQ = new THREE.Quaternion().setFromAxisAngle(forwardAxis, this.bank);
    _quat.copy(bankQ).multiply(_aim);
    this.plane.quaternion.slerp(_quat, 1 - Math.exp(-7 * dt));

    // Advance along nose
    const nose = new THREE.Vector3(1, 0, 0).applyQuaternion(this.plane.quaternion);
    this.velocity.copy(nose).multiplyScalar(this.speed);
    this.position.addScaledVector(this.velocity, dt);

    // Collision response
    const hit = this.worldMap.collideSphere(this.position, this.radius);
    if (hit) {
      this.position.addScaledVector(hit.normal, hit.penetration + 0.002);
      // Reflect velocity: bounce on hard hit, skim when grazing
      const vn = this.velocity.dot(hit.normal);
      if (vn < 0) {
        const graze = Math.abs(vn) < this.speed * 0.35;
        if (graze) {
          this.velocity.addScaledVector(hit.normal, -vn);
          this.velocity.multiplyScalar(0.92);
        } else {
          this.velocity.addScaledVector(hit.normal, -1.55 * vn);
          this.velocity.multiplyScalar(0.72);
        }
        if (this.velocity.length() > 0.2) {
          this.velocity.setLength(this.speed);
          const q = new THREE.Quaternion().setFromUnitVectors(
            new THREE.Vector3(1, 0, 0),
            this.velocity.clone().normalize(),
          );
          this.plane.quaternion.slerp(q, 0.65);
        }
      }
    }

    // Spin wheels
    const wheels = this.plane.userData.wheels || [];
    const spin = this.speed * dt * 8;
    for (const w of wheels) {
      w.rotation.z -= spin;
    }

    return this.speed;
  }

  resetNearCamera(camera) {
    this.plane.scale.setScalar(2.6);
    camera.getWorldDirection(_fwd);
    const camPos = camera.getWorldPosition(new THREE.Vector3());
    this.position.copy(camPos).addScaledVector(_fwd, 1.35);
    this.position.y -= 0.08;
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(1, 0, 0),
      _fwd.clone().normalize(),
    );
    this.plane.quaternion.copy(q);
    this.velocity.set(this.speed, 0, 0).applyQuaternion(this.plane.quaternion);
  }
}
