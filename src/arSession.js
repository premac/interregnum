import * as THREE from 'three';

/**
 * AR session manager:
 * 1) Prefer WebXR immersive-ar (+ hit-test) when available
 * 2) Fall back to camera + DeviceOrientation (iPhone Safari path)
 * 3) Demo mode: synthetic room, no camera
 */
export class ArSession {
  constructor({ renderer, scene, camera, videoEl, worldMap }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.videoEl = videoEl;
    this.worldMap = worldMap;
    this.mode = 'none';
    this.xrSession = null;
    this.hitTestSource = null;
    this.refSpace = null;
    this.viewerSpace = null;
    this.orientation = { alpha: 0, beta: 90, gamma: 0 };
    this.orientationReady = false;
    this.baseAlpha = null;
    this._onOrient = this.onOrientation.bind(this);
    this.scanAccum = 0;
  }

  static async detect() {
    const hasXR =
      typeof navigator !== 'undefined' &&
      navigator.xr &&
      (await navigator.xr.isSessionSupported?.('immersive-ar').catch(() => false));
    const hasCamera = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    const isIOS =
      /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return { hasXR: !!hasXR, hasCamera, isIOS };
  }

  async start(preferred = 'auto') {
    const caps = await ArSession.detect();

    if (preferred === 'demo') {
      this.startDemo();
      return this.mode;
    }

    if (preferred !== 'fallback' && caps.hasXR) {
      try {
        await this.startWebXR();
        return this.mode;
      } catch (err) {
        console.warn('WebXR AR failed, falling back', err);
      }
    }

    if (caps.hasCamera) {
      await this.startCameraOrientation();
      return this.mode;
    }

    this.startDemo();
    return this.mode;
  }

  async startWebXR() {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['hit-test', 'plane-detection', 'dom-overlay'],
      domOverlay: { root: document.getElementById('app') },
    });

    this.xrSession = session;
    this.renderer.xr.enabled = true;
    await this.renderer.xr.setSession(session);
    this.refSpace = await session.requestReferenceSpace('local-floor');
    this.viewerSpace = await session.requestReferenceSpace('viewer');

    if (session.requestHitTestSource) {
      try {
        this.hitTestSource = await session.requestHitTestSource({
          space: this.viewerSpace,
        });
      } catch {
        this.hitTestSource = null;
      }
    }

    session.addEventListener('end', () => {
      this.hitTestSource = null;
      this.xrSession = null;
      this.mode = 'none';
    });

    this.mode = 'webxr';
    this.videoEl.classList.add('hidden');
  }

  async startCameraOrientation() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    this.videoEl.srcObject = stream;
    this.videoEl.classList.remove('hidden');
    await this.videoEl.play().catch(() => {});

    await this.requestOrientationPermission();
    window.addEventListener('deviceorientation', this._onOrient, true);

    this.camera.position.set(0, 0, 0);
    this.camera.near = 0.05;
    this.camera.far = 40;
    this.camera.fov = 65;
    this.camera.updateProjectionMatrix();

    this.mode = 'camera-orientation';
  }

  startDemo() {
    this.videoEl.classList.add('hidden');
    this.camera.position.set(0, 0.2, 0.6);
    this.camera.lookAt(0, 0, -2);
    this.mode = 'demo';

    // Soft walls for demo collisions
    this.worldMap.addPlane(
      new THREE.Vector3(0, -1.2, 0),
      new THREE.Vector3(0, 1, 0),
      10,
      'demo-floor',
    );
    this.worldMap.addPlane(
      new THREE.Vector3(0, 0, -4),
      new THREE.Vector3(0, 0, 1),
      6,
      'demo-wall',
    );
  }

  async requestOrientationPermission() {
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      const res = await DOE.requestPermission();
      if (res !== 'granted') {
        throw new Error('Orientace zařízení nebyla povolena');
      }
    }
  }

  onOrientation(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return;
    if (this.baseAlpha == null) this.baseAlpha = e.alpha;
    this.orientation.alpha = e.alpha;
    this.orientation.beta = e.beta;
    this.orientation.gamma = e.gamma;
    this.orientationReady = true;
  }

  /**
   * Apply device orientation to Three.js camera (iOS Safari path).
   * Uses a simplified compass-relative look.
   */
  updateCameraFromOrientation() {
    if (!this.orientationReady) return;
    const { alpha, beta, gamma } = this.orientation;
    const deg = Math.PI / 180;
    // Three.js device orientation pattern (YXZ)
    const euler = new THREE.Euler();
    euler.set(
      (beta - 90) * deg,
      -(alpha - (this.baseAlpha || 0)) * deg,
      -gamma * deg,
      'YXZ',
    );
    this.camera.quaternion.setFromEuler(euler);
  }

  /**
   * Per-frame XR hit tests → grow world map.
   */
  ingestXrHits(frame) {
    if (!this.hitTestSource || !frame || !this.refSpace) return;
    const hits = frame.getHitTestResults(this.hitTestSource);
    if (!hits.length) return;
    const pose = hits[0].getPose(this.refSpace);
    if (!pose) return;
    const p = pose.transform.position;
    const point = new THREE.Vector3(p.x, p.y, p.z);
    // Approximate normal from orientation (up-ish for floors)
    const normal = new THREE.Vector3(0, 1, 0);
    const o = pose.transform.orientation;
    const q = new THREE.Quaternion(o.x, o.y, o.z, o.w);
    normal.applyQuaternion(q);
    if (Math.abs(normal.y) < 0.35) {
      // vertical-ish
      this.worldMap.addPlane(point, normal, 1.0, 'xr-hit');
    } else {
      this.worldMap.addPlane(point, new THREE.Vector3(0, 1, 0), 1.4, 'xr-floor');
    }
  }

  /**
   * Grow map while looking around in camera-orientation mode.
   */
  updateFallbackScan(dt) {
    if (this.mode !== 'camera-orientation') return;
    this.scanAccum += dt;
    if (this.scanAccum < 0.45) return;
    this.scanAccum = 0;

    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    // Soft floor assumption: if looking downward, reinforce floor at estimated distance
    if (dir.y < -0.35) {
      const t = Math.min(4, Math.abs((origin.y + 1.45) / dir.y));
      const hit = origin.clone().addScaledVector(dir, t);
      this.worldMap.markOccupied(hit);
      if (Math.random() < 0.25) {
        this.worldMap.addPlane(hit, new THREE.Vector3(0, 1, 0), 0.9, 'scan-floor');
      }
    }
  }

  /** Place a collision plane where the user is aiming (center of view). */
  addAnchorAhead(distance = 2.2) {
    const origin = this.camera.getWorldPosition(new THREE.Vector3());
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const existing = this.worldMap.probeRay(origin, dir, 5, false);
    const point = existing
      ? existing.point
      : origin.clone().addScaledVector(dir, distance);
    let normal;
    if (Math.abs(dir.y) > 0.55) {
      normal = new THREE.Vector3(0, Math.sign(-dir.y) || 1, 0);
    } else {
      normal = dir.clone().multiplyScalar(-1);
      normal.y = 0;
      if (normal.lengthSq() < 1e-4) normal.set(0, 0, 1);
      normal.normalize();
    }
    this.worldMap.addPlane(point, normal, 1.6, 'user-anchor');
    return point;
  }

  async stop() {
    window.removeEventListener('deviceorientation', this._onOrient, true);
    if (this.xrSession) {
      try {
        await this.xrSession.end();
      } catch {
        /* ignore */
      }
    }
    const stream = this.videoEl.srcObject;
    if (stream && stream.getTracks) {
      stream.getTracks().forEach((t) => t.stop());
    }
    this.videoEl.srcObject = null;
    this.mode = 'none';
  }
}
