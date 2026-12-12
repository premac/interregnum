/**
 * Touch / pointer drag steering.
 * Drag offset from viewport center steers heading so the nose aims toward center.
 */
export class DragSteering {
  constructor(element) {
    this.element = element;
    this.active = false;
    this.pointerId = null;
    /** Normalized drag vector in screen space: x right, y up, range roughly [-1,1] */
    this.offset = { x: 0, y: 0 };
    this.target = { x: 0, y: 0 };
    this._onDown = this.onDown.bind(this);
    this._onMove = this.onMove.bind(this);
    this._onUp = this.onUp.bind(this);

    element.addEventListener('pointerdown', this._onDown, { passive: false });
    window.addEventListener('pointermove', this._onMove, { passive: false });
    window.addEventListener('pointerup', this._onUp);
    window.addEventListener('pointercancel', this._onUp);
  }

  normFromEvent(e) {
    const rect = this.element.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const nx = (e.clientX - cx) / (rect.width * 0.45);
    const ny = -(e.clientY - cy) / (rect.height * 0.45);
    return {
      x: Math.max(-1.4, Math.min(1.4, nx)),
      y: Math.max(-1.2, Math.min(1.2, ny)),
    };
  }

  onDown(e) {
    if (e.target.closest && e.target.closest('button')) return;
    e.preventDefault();
    this.active = true;
    this.pointerId = e.pointerId;
    this.target = this.normFromEvent(e);
    try {
      this.element.setPointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  onMove(e) {
    if (!this.active || e.pointerId !== this.pointerId) return;
    e.preventDefault();
    this.target = this.normFromEvent(e);
  }

  onUp(e) {
    if (this.pointerId != null && e.pointerId !== this.pointerId) return;
    this.active = false;
    this.pointerId = null;
    // Soft recenter — keep a little residual for continuous feel
    this.target.x *= 0.35;
    this.target.y *= 0.35;
  }

  update(dt) {
    const follow = this.active ? 12 : 3.5;
    const k = 1 - Math.exp(-follow * dt);
    this.offset.x += (this.target.x - this.offset.x) * k;
    this.offset.y += (this.target.y - this.offset.y) * k;
    if (!this.active) {
      const decay = Math.exp(-1.8 * dt);
      this.target.x *= decay;
      this.target.y *= decay;
    }
    return this.offset;
  }

  dispose() {
    this.element.removeEventListener('pointerdown', this._onDown);
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    window.removeEventListener('pointercancel', this._onUp);
  }
}
