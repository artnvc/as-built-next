// Springs by perceived duration and bounce, the SwiftUI model. Mass 1, 4 ms steps.
// All springs share one clock, so the plan, its labels and the sheet are drawn once per frame, together.
export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const still = () => calm.matches;

const live = new Set(), after = [];
let raf = 0, last = 0;
export const onFrame = f => after.push(f);
const draw = () => after.forEach(f => f());
function tick(now) {
  const dt = Math.min(.064, Math.max(0, (now - last) / 1000)); last = now;
  for (const s of live) if (s.step(dt)) live.delete(s);
  raf = live.size ? requestAnimationFrame(tick) : 0;
  draw();
}
export class Spring {
  constructor(x, duration, bounce) {
    this.x = this.t = x; this.v = 0;
    this.k = (2 * Math.PI / duration) ** 2;
    this.c = bounce >= 0 ? 4 * Math.PI * (1 - bounce) / duration : 4 * Math.PI / (duration * (1 + bounce));
  }
  get moving() { return live.has(this); }
  // A new target mid-flight carries on from the current place and speed. v is a finger's release speed.
  to(t, v) {
    this.t = t; if (v != null) this.v = v;
    if (still()) return this.jump(t);
    live.add(this);
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }
  set(x) { this.x = this.t = x; this.v = 0; live.delete(this); }
  jump(x) { this.set(x); draw(); }
  stop() { this.set(this.x); }
  step(dt) {
    const n = Math.max(1, Math.ceil(dt / .004)), h = dt / n;
    for (let i = 0; i < n; i++) { this.v += (-this.k * (this.x - this.t) - this.c * this.v) * h; this.x += this.v * h; }
    if (Math.abs(this.x - this.t) < .01 && Math.abs(this.v) < .05) { this.x = this.t; this.v = 0; return true; }
    return false;
  }
}
// How fast a finger was going when it let go: the last 80 ms of movement, in units per second.
export class Speed {
  constructor() { this.p = []; }
  add(...v) { const t = performance.now(); this.p.push([t, ...v]); while (this.p.length > 2 && t - this.p[0][0] > 80) this.p.shift(); }
  get() {
    const a = this.p[0], b = this.p[this.p.length - 1], dt = (b?.[0] - a?.[0]) / 1000;
    return !(dt > .004) || performance.now() - b[0] > 80 ? b.slice(1).map(() => 0) : b.slice(1).map((v, i) => (v - a[i + 1]) / dt);
  }
}
