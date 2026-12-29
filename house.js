// The drawing of any floor file: solid walls, rooms, openings, door swings. Pure geometry and SVG text, no app state.
// Everything is in floor inches, y up, exactly as the laptop stores it. The wall outlines follow desk/plan_drawing.py,
// and desk/tests/vellum_live.py compares the two.
import * as w from './walk.js';
import { currentResults } from './core.js';

const cross = (a, b) => a[0] * b[1] - a[1] * b[0], sub = (a, b) => [a[0] - b[0], a[1] - b[1]], dot = (a, b) => a[0] * b[0] + a[1] * b[1];
export const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const unit = (a, b) => { const d = dist(a, b) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; };
const P = v => +v.toFixed(2);
export const poly = pts => 'M' + pts.map(p => `${P(p[0])} ${P(p[1])}`).join('L') + 'Z';
const seg = (a, b) => `M${P(a[0])} ${P(a[1])}L${P(b[0])} ${P(b[1])}`;

// ---- how thick each wall is ----
const THICKEST = 24, ASSUMED = 6, THIN_GAP = 12, SURE = { 5: .125, 4: .25, 3: .5, 2: 1.5, 1: 4 };
function facing(state, segs) {  // pairs of walls that are the two faces of one wall
  const out = {}, add = (a, b) => (out[a] ||= []).push(b);
  segs.forEach((s, i) => {
    const S = state.segments[s]; if (S.mid) return;
    const [a, b] = w.segEnds(state, s), u = unit(a, b);
    for (const t of segs.slice(i + 1)) {
      const T = state.segments[t]; if (T.room === S.room || T.mid) continue;
      const [c, d] = w.segEnds(state, t), v = unit(c, d);
      if (dot(u, v) > -.996) continue;
      const gap = ((c[0] + d[0]) / 2 - (a[0] + b[0]) / 2) * u[1] - ((c[1] + d[1]) / 2 - (a[1] + b[1]) / 2) * u[0];
      const ts = [c, d].map(p => dot(sub(p, a), u)).sort((x, y) => x - y), over = Math.min(ts[1], dist(a, b)) - Math.max(ts[0], 0);
      if (gap >= -.5 && gap <= THICKEST && over > 12) { add(s, t); add(t, s); }
    }
  });
  return out;
}
function outsideOf(state) {  // measured outside wall thickness: this wall's own, or like the others
  const all = [], results = currentResults(state);
  for (const [m, r] of Object.entries(results)) {
    const s = state.shots[m];
    if (s?.kind === 'ext_thickness' && !s.retired && r.value_in != null) all.push({ v: r.value_in, e: SURE[r.rating] || .5, segs: state.openings[s.opening].sides.map(x => x.seg) });
  }
  return sid => {
    for (const list of [all.filter(x => x.segs.includes(sid)), all]) if (list.length) {
      const good = Math.min(...list.map(x => x.e)), v = list.filter(x => x.e <= good * 2).map(x => x.v).sort((a, b) => a - b);
      return v[Math.floor(v.length / 2)];
    }
    return ASSUMED;
  };
}
function thickness(state, sid, behind, outside) {  // how far solid wall reaches behind this wall face
  const [a, b] = w.segEnds(state, sid), u = unit(a, b), len = dist(a, b), gaps = [], covered = [];
  for (const t of behind[sid] || []) {
    const e = w.segEnds(state, t), ts = e.map(p => dot(sub(p, a), u));
    gaps.push(Math.max(...e.map(p => (p[0] - a[0]) * u[1] - (p[1] - a[1]) * u[0])));
    covered.push([Math.max(0, Math.min(...ts)), Math.min(len, Math.max(...ts))]);
  }
  let at = 0, open = 0;
  for (const [lo, hi] of covered.sort((x, y) => x[0] - y[0] || x[1] - y[1])) { open = Math.max(open, lo - at); at = Math.max(at, hi); }
  open = Math.max(open, len - at);
  const inside = gaps.length ? Math.max(...gaps) : 0;
  return open > THIN_GAP || !gaps.length ? Math.max(inside, outside(sid)) : inside + .5;
}

// ---- outlines ----
function bulge(a, b, deep, n = 16) {  // points from a to b along an arc whose middle is `deep` to the right of the straight line
  if (Math.abs(deep) < .05) return [a];
  const c = dist(a, b), u = unit(a, b), h = Math.abs(deep), r = c * c / (8 * h) + h / 2;
  return Array.from({ length: n }, (_, i) => {
    const t = i / n, d = Math.sign(deep) * (Math.sqrt(Math.max(0, r * r - ((t - .5) * c) ** 2)) - (r - h));
    return [a[0] + (b[0] - a[0]) * t + u[1] * d, a[1] + (b[1] - a[1]) * t - u[0] * d];
  });
}
function grow(pts, thick) {  // push each side of an outline (room on the left) outward by its own thickness
  const n = pts.length, lines = pts.map((a, i) => { const u = unit(a, pts[(i + 1) % n]); return [[a[0] + u[1] * thick[i], a[1] - u[0] * thick[i]], u]; });
  return lines.map(([q, v], i) => {
    const [p, u] = lines[(i + n - 1) % n], den = cross(u, v);
    if (Math.abs(den) < .05) return q;
    const t = cross(sub(q, p), v) / den;
    return [p[0] + u[0] * t, p[1] + u[1] * t];
  });
}
export const inset = (pts, d) => grow(pts, pts.map(() => -d));
// {mass, rooms: {id: outline}, cuts, opens, box}: solid outlines, with the rooms and openings cut out of them
export function geometry(state) {
  const ids = w.roomIds(state), segs = ids.flatMap(r => state.rooms[r].segs), behind = facing(state, segs), outside = outsideOf(state);
  const g = { mass: [], rooms: {}, cuts: [], opens: [] }, deepness = {};
  for (const r of ids) {
    const list = state.rooms[r].segs, ends = list.map(s => w.segEnds(state, s)), pts = ends.map(e => e[0]), n = list.length;
    const deep = list.map((s, i) => { const m = state.segments[s].mid; return m ? -cross(unit(...ends[i]), sub(w.at(state, m), ends[i][0])) : 0; });
    const thick = list.map(s => thickness(state, s, behind, outside));
    g.rooms[r] = ends.flatMap(([a, b], i) => bulge(a, b, deep[i]));
    list.forEach((s, i) => { deepness[s] = thick[i] + Math.max(0, deep[i]); });
    g.mass.push(grow(pts, thick));
    deep.forEach((d, i) => {  // the outside follows the curve
      if (Math.abs(d) < .05) return;
      const a = pts[i], b = pts[(i + 1) % n], u = unit(a, b), k = thick[i], arc = [...bulge(a, b, d), b];
      g.mass.push([...arc, ...arc.map(p => [p[0] + u[1] * k, p[1] - u[0] * k]).reverse()]);
    });
    const turns = w.turns(state, r);
    if (n > 4) for (let i = 0; i < n; i++) if (turns[i] < 0 && turns[(i + 1) % n] < 0) {  // a chimney or chase that juts in is solid behind
      const [a, b, c, d] = [-1, 0, 1, 2].map(k => pts[(i + k + n) % n]), back = unit(a, d), k = thick[(i + n - 2) % n];
      g.mass.push([a, b, c, d, [d[0] + back[1] * k, d[1] - back[0] * k], [a[0] + back[1] * k, a[1] - back[0] * k]]);
    }
  }
  for (const id of Object.keys(state.openings)) {
    const o = state.openings[id], side = o.sides[0];
    if (o.missing || !(side.seg in deepness)) continue;
    const a = w.at(state, side.a), b = w.at(state, side.b), u = unit(...w.segEnds(state, side.seg)), out = [u[1], -u[0]], push = (p, k) => [p[0] + out[0] * k, p[1] + out[1] * k];
    let c, d;
    if (o.sides.length === 2) [c, d] = [o.sides[1].a, o.sides[1].b].map(p => w.at(state, p)).sort((p, q) => dist(p, b) - dist(q, b));
    else [c, d] = [b, a].map(p => push(p, deepness[side.seg]));
    g.cuts.push([push(a, -.5), push(b, -.5), push(c, .5), push(d, .5)]);
    g.opens.push({ id, type: o.type, quad: [a, b, c, d] });
  }
  const all = g.mass.flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  g.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return g;
}

// ---- door swings ----
// A floor file can say how a door hangs: opening.swing = {room, hinge: 'a' or 'b'}, or 'none' for a doorway with no door.
// Without that it's a guess, drawn dotted: into the room with fewer doors, hinged at the end nearer a corner.
export function swingOf(state, id) {
  const o = state.openings[id];
  if (o.swing === 'none') return null;
  let side = o.sides.find(s => s.room === o.swing?.room), sure = !!side, at = o.swing?.hinge;
  if (!side) {
    const size = r => Math.abs(state.rooms[r].segs.reduce((t, s) => t + cross(...w.segEnds(state, s)), 0));
    side = [...o.sides].sort((x, y) => w.doors(state, x.room).length - w.doors(state, y.room).length || size(x.room) - size(y.room))[0];
    const ends = w.segEnds(state, side.seg), d = p => Math.min(...ends.map(e => dist(w.at(state, p), e)));
    at = d(side.b) < d(side.a) ? 'b' : 'a';
  }
  const h = w.at(state, side[at]), c = w.at(state, side[at === 'a' ? 'b' : 'a']), u = unit(...w.segEnds(state, side.seg)), r = dist(h, c);
  return { h, c, o: [h[0] - u[1] * r, h[1] + u[0] * r], r, sure };
}

// ---- SVG ----
export const under = g => `<g fill="var(--poche)">${g.mass.map(m => `<path d="${poly(m)}"/>`).join('')}</g><g fill="var(--paper)">${[...Object.values(g.rooms), ...g.cuts].map(m => `<path d="${poly(m)}"/>`).join('')}</g><g id="fills"></g>`;
export function over(state, g) {
  let o = '<g id="unm"></g><g>';
  for (const { id, type, quad: [a, b, c, d] } of g.opens) {
    if (type === 'window') { o += `<path class="ink" d="${seg(a, b)}${seg(d, c)}${seg(mix(a, d, .5), mix(b, c, .5))}"/><path class="ink" stroke-width="1.5" d="${seg(a, d)}${seg(b, c)}"/>`; continue; }
    const s = swingOf(state, id);
    if (!s) { o += `<path class="ink" stroke-width="1.5" d="${seg(a, d)}${seg(b, c)}"/><path class="thin" stroke-dasharray="3 4" d="${seg(mix(a, d, .5), mix(b, c, .5))}"/>`; continue; }
    const way = cross(sub(s.c, s.h), sub(s.o, s.h)) > 0 ? 1 : 0;
    o += `<path class="ink" stroke-width="${s.sure ? 2 : 1}" ${s.sure ? '' : 'stroke-dasharray="2 4" opacity=".6"'} d="${seg(s.h, s.o)}"/><path class="thin" stroke-width=".8" ${s.sure ? '' : 'stroke-dasharray="2 4"'} d="M${P(s.c[0])} ${P(s.c[1])}A${P(s.r)} ${P(s.r)} 0 0 ${way} ${P(s.o[0])} ${P(s.o[1])}"/>`;
  }
  return o + '</g><g id="ov"></g>';
}
export function wallLine(state, sid) {
  const s = state.segments[sid], [a, b] = w.segEnds(state, sid);
  if (!s.mid) return seg(a, b);
  return 'M' + [...bulge(a, b, -cross(unit(a, b), sub(w.at(state, s.mid), a))), b].map(p => `${P(p[0])} ${P(p[1])}`).join('L');
}
export function cloud(a, b, up) {  // the drafter's "look at this": a revision cloud around a line
  const u = unit(a, b), n = [-u[1], u[0]], L = dist(a, b), r = Math.max(4, Math.min(5.5, L / 6)), k = 7, corner = (p, i, j) => [p[0] + u[0] * k * i + n[0] * k * j, p[1] + u[1] * k * i + n[1] * k * j];
  const c = [corner(a, -1, -1), corner(b, 1, -1), corner(b, 1, 1), corner(a, -1, 1)];
  let d = `M${P(c[0][0])} ${P(c[0][1])}`;
  c.forEach((p, i) => { const q = c[(i + 1) % 4], m = Math.max(2, Math.round(dist(p, q) / (r * 1.7))); for (let j = 1; j <= m; j++) { const e = mix(p, q, j / m); d += `A${P(r)} ${P(r)} 0 0 1 ${P(e[0])} ${P(e[1])}`; } });
  return `<path class="cloud" d="${d}" fill="var(--redT)" stroke="var(--red)" stroke-width="1.6" stroke-linejoin="round"/>`;
}

// ---- walking ----
// Once around the room, a step in from the walls, from the start corner to the last one.
export function walkPath(state, room) {
  const walls = w.legs(state, room), pts = walls.map(s => w.segEnds(state, s)[1]), n = pts.length, xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const d = Math.min(14, (Math.max(...xs) - Math.min(...xs)) * .16, (Math.max(...ys) - Math.min(...ys)) * .16), dir = i => unit(pts[(i + n) % n], pts[(i + 1 + n) % n]);
  const path = pts.map((p, i) => {
    const e = dir(i - 1), f = dir(i), a = [e[1], -e[0]], b = [f[1], -f[0]], k = d / Math.max(1 + dot(a, b), .3);
    return [p[0] + (a[0] + b[0]) * k, p[1] + (a[1] + b[1]) * k];
  });
  for (let i = 0; i < path.length - 1; i++) if (dot(sub(path[i + 1], path[i]), dir(i)) < 0) path[i] = path[i + 1] = mix(path[i], path[i + 1], .5);  // a wall shorter than the step: cut the corner
  return { path: path.filter((p, i) => !i || dist(p, path[i - 1]) > .5), start: pts[0], end: pts[n - 1] };
}
export const doorMid = (state, id) => { const o = state.openings[id], p = o.sides.flatMap(s => [w.at(state, s.a), w.at(state, s.b)]); return [0, 1].map(i => p.reduce((t, q) => t + q[i], 0) / p.length); };
// From where you are to the next room, through the doors.
export function wayTo(state, from, way) {
  let r = from, last = from;
  const step = (id, room, k) => { const o = w.outward(state, state.openings[id].sides.find(x => x.room === room).seg), m = doorMid(state, id); return [m[0] - o[0] * k, m[1] - o[1] * k]; }, pts = [step(way[0], from, 30)];
  for (const id of way) { pts.push(doorMid(state, id)); last = r; r = state.openings[id].sides.find(x => x.room !== r)?.room ?? r; }
  pts.push(step(way[way.length - 1], r, 24));
  return pts;
}
export function trail(pts, px = 1) {  // a dotted path with an arrow at the end
  const [a, b] = pts.slice(-2), u = unit(a, b), n = [-u[1], u[0]], tip = [b[0] + u[0] * 11 * px, b[1] + u[1] * 11 * px], q = k => [b[0] + n[0] * k, b[1] + n[1] * k];
  return `<path class="trail" d="M${pts.map(p => `${P(p[0])} ${P(p[1])}`).join('L')}"/><path fill="var(--acc)" d="${poly([q(7 * px), tip, q(-7 * px)])}"/>`;
}

// ---- the point in a room that is furthest from any wall, for its name ----
const spots = new Map();
export function spot(state, room) {
  const ends = state.rooms[room].segs.map(s => w.segEnds(state, s)), key = JSON.stringify(ends);
  if (spots.has(key)) return spots.get(key);
  const xs = ends.map(e => e[0][0]), ys = ends.map(e => e[0][1]), x0 = Math.min(...xs), y0 = Math.min(...ys), dx = Math.max(...xs) - x0, dy = Math.max(...ys) - y0, mid = [x0 + dx / 2, y0 + dy / 2];
  let best = mid, far = -1;
  for (let i = 1; i < 24; i++) for (let j = 1; j < 24; j++) {
    const p = [x0 + dx * i / 24, y0 + dy * j / 24];
    let d = 1e9;
    for (const [a, b] of ends) { const t = Math.max(0, Math.min(1, dot(sub(p, a), sub(b, a)) / (dist(a, b) ** 2 || 1))); d = Math.min(d, dist(p, mix(a, b, t))); }
    d -= dist(p, mid) * .02;  // ties go to the middle
    if (d > far && inside(state, room, p)) { far = d; best = p; }
  }
  spots.set(key, best);
  return best;
}
export function inside(state, room, p) {
  let hit = false;
  for (const s of state.rooms[room].segs) { const [a, b] = w.segEnds(state, s); if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) hit = !hit; }
  return hit;
}

// ---- small pictures ----
// The floor on a card. look(room) gives [color, opacity] or nothing.
export function thumb(g, look, size = 76, pad = 9) {
  const [x0, y0, x1, y1] = g.box, k = Math.min((size - pad * 2) / (x1 - x0), (size - pad * 2) / (y1 - y0));
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><g class="ns" transform="translate(${P(size / 2 - (x0 + x1) / 2 * k)} ${P(size / 2 + (y0 + y1) / 2 * k)}) scale(${k.toFixed(4)} ${(-k).toFixed(4)})"><path fill="var(--ink)" d="${g.mass.map(poly).join('')}"/>${Object.entries(g.rooms).map(([r, pts]) => { const c = look(r); return `<path fill="var(--paper)" d="${poly(pts)}"/>${c ? `<path fill="var(--${c[0]})" fill-opacity="${c[1]}" d="${poly(pts)}"/>` : ''}`; }).join('')}</g></svg>`;
}
// Where in the room a close-up is, the same way up as the big plan.
export function mini(state, g, room, a, b, up, W = 84, H = 68) {
  const n = Math.hypot(...up), u = [up[0] / n, up[1] / n], turn = p => [p[0] * u[1] - p[1] * u[0], -(p[0] * u[0] + p[1] * u[1])], q = g.rooms[room].map(turn), xs = q.map(p => p[0]), ys = q.map(p => p[1]);
  const k = Math.min((W - 18) / (Math.max(...xs) - Math.min(...xs)), (H - 18) / (Math.max(...ys) - Math.min(...ys))), X = p => [W / 2 + (p[0] - (Math.min(...xs) + Math.max(...xs)) / 2) * k, H / 2 + (p[1] - (Math.min(...ys) + Math.max(...ys)) / 2) * k];
  const m = X(turn(mix(a, b, .5)));
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path d="${poly(q.map(X))}" fill="none" stroke="var(--ink)" stroke-width="2.5" stroke-linejoin="round"/><circle cx="${P(m[0])}" cy="${P(m[1])}" r="6" fill="var(--acc)" stroke="var(--paper)" stroke-width="2"/></svg>`;
}
