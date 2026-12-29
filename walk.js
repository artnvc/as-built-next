// How to walk a room and a floor. Pure geometry: no screens.
//
// Rooms are stored with the room on the left of each wall (from -> to). You walk the other way round, with the
// wall on your left, so facing any wall you start at its "to" end (A, on your left) and finish at "from" (B, on your right).
import { getShot, liveShots } from './core.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]], dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = a => Math.hypot(a[0], a[1]), unit = a => { const d = len(a) || 1; return [a[0] / d, a[1] / d]; };
const near = (a, b) => len(sub(a, b)) < 0.01;
export const at = (state, p) => state.points[p].xy;
export const segEnds = (state, sid) => [at(state, state.segments[sid].from), at(state, state.segments[sid].to)];
export const outward = (state, sid) => { const [a, b] = segEnds(state, sid), d = unit(sub(b, a)); return [d[1], -d[0]]; };

// ---- rooms and doors ----
export const roomIds = state => Object.keys(state.rooms).filter(r => !state.rooms[r].segs.every(s => state.segments[s].missing))
  .sort((a, b) => state.rooms[a].order - state.rooms[b].order);
// Every door out of a room: {id, seg, to}, where "to" is the room behind it, or null for outside.
export function doors(state, room) {
  const out = [];
  for (const id of Object.keys(state.openings).sort()) {
    const o = state.openings[id];
    if (o.type !== 'door' || o.missing) continue;
    for (const side of o.sides) if (side.room === room) out.push({ id, seg: side.seg, to: o.sides.find(x => x !== side)?.room ?? null });
  }
  return out;
}
// The doors to go through from one room to another, fewest first. null if there's no way.
export function path(state, from, to) {
  const seen = { [from]: [] }, line = [from];
  while (line.length) {
    const r = line.shift();
    if (r === to) return seen[r];
    for (const d of doors(state, r)) if (d.to && !(d.to in seen)) { seen[d.to] = [...seen[r], d.id]; line.push(d.to); }
  }
  return null;
}
// Which room to do after which: in at the front door, then always the closest one left.
export function floorOrder(state) {
  const left = roomIds(state), out = [];
  if (!left.length) return out;
  let now = left.find(r => doors(state, r).some(d => d.to === null)) ?? left[0];
  while (now) {
    out.push(now); left.splice(left.indexOf(now), 1);
    const far = r => path(state, now, r)?.length ?? 1e6;
    now = left.length ? left.reduce((a, b) => (far(b) < far(a) ? b : a)) : null;
  }
  return out;
}
// The door you come into a room by: the one you said, or the one on the way from the room before.
export function entry(state, room) {
  const all = doors(state, room), said = state.entry?.[room];
  if (all.some(d => d.id === said)) return all.find(d => d.id === said);
  const order = floorOrder(state), i = order.indexOf(room), way = i > 0 && path(state, order[i - 1], room);
  return (way && way.length && all.find(d => d.id === way[way.length - 1])) || all.find(d => d.to === null) || all[0] || null;
}

// ---- walking one room ----
// Walls in the order you do them: from the corner on your left as you come in, around to the wall you came in through.
export function legs(state, room) {
  const segs = state.rooms[room].segs, n = segs.length, e = entry(state, room), d = Math.max(0, segs.indexOf(e?.seg));
  return segs.map((_, i) => segs[(d - 1 - i + 2 * n) % n]);
}
// Which way the room turns at the start of each wall. Below zero, the corner sticks into the room.
export function turns(state, room) {
  const dirs = state.rooms[room].segs.map(s => { const [a, b] = segEnds(state, s); return unit(sub(b, a)); });
  return dirs.map((d, i) => { const p = dirs[(i || dirs.length) - 1]; return Math.atan2(p[0] * d[1] - p[1] * d[0], dot(p, d)); });
}
// 'front' or 'side' for the walls of a bump (a chimney or chase), or '' for a plain wall.
export function bump(state, room, sid) {
  const segs = state.rooms[room].segs, n = segs.length, t = turns(state, room);
  const front = i => n > 4 && t[(i + n) % n] < -0.3 && t[(i + 1) % n] < -0.3, i = segs.indexOf(sid);
  return i < 0 ? '' : front(i) ? 'front' : front(i + 1) || front(i - 1) ? 'side' : '';
}
const RANK = { wall: 0, depth: 1, front: 3, opening: 1, thickness: 2, ext_thickness: 2, through: 3 };
function place(state, room, id, walls) {
  const s = getShot(state, id), side = s.opening && state.openings[s.opening].sides.find(x => x.room === room);
  const sid = side ? side.seg : s.seg, leg = walls.indexOf(sid);
  if (leg >= 0) {
    const seg = state.segments[sid], start = at(state, seg.to);
    if (!side) return { leg, sid, key: [leg, -1, (RANK[s.kind] ?? 4) + (1 - (s.at ?? 1)) / 2] };
    const along = Math.min(...[side.a, side.b].map(p => len(sub(at(state, p), start))));
    return { leg, sid, side, key: [leg, Math.round(along * 1000) / 1000, s.kind === 'offset' ? (s.from === seg.to ? 0 : 4) : RANK[s.kind] ?? 3] };
  }
  // corner to corner across the room: do it when you first stand at one of its corners (after the first wall)
  for (let i = 1; i < walls.length; i++) {
    const p = state.segments[walls[i]].to;
    if (s.from === p || s.to === p) return { leg: i, sid: walls[i], corner: p, key: [i, -2, 0] };
  }
  return { leg: walls.length, key: [walls.length, 0, 0] };
}
export function inOrder(state, room, ids = liveShots(state, room)) {
  if (!room) return ids;
  const walls = legs(state, room), k = Object.fromEntries(ids.map(m => [m, place(state, room, m, walls).key]));
  return ids.map((m, i) => [m, i]).sort(([a, i], [b, j]) => k[a][0] - k[b][0] || k[a][1] - k[b][1] || k[a][2] - k[b][2] || i - j).map(x => x[0]);
}
// Everything needed to draw a shot: its ends A (where you stand) and B, which way is up on the map, and its wall.
export function pose(state, room, id) {
  const s = getShot(state, id), walls = room ? legs(state, room) : [], w = room ? place(state, room, id, walls) : { leg: 0 };
  let [a, b] = s.line || [], up = w.sid ? outward(state, w.sid) : room && walls.length ? outward(state, walls[0]) : [0, 1];
  if (s.line) {
    const swap = () => { [a, b] = [b, a]; };
    if (s.kind === 'overall' || !room) {  // seen from outside, with the house in front of you
      const pts = roomIds(state).flatMap(r => state.rooms[r].segs.map(x => segEnds(state, x)[0])), d = unit(sub(b, a));
      const mid = [0, 1].map(i => pts.reduce((t, p) => t + p[i], 0) / pts.length);
      up = [-d[1], d[0]];
      if (dot(sub(mid, a), up) < 0) { up = [d[1], -d[0]]; swap(); }
    } else if (s.kind === 'through') {
      if (state.openings[s.opening].sides[0].room !== room) swap();
      const d = unit(sub(b, a)); up = [-d[1], d[0]];
    } else if (w.corner) { if (near(b, at(state, w.corner))) swap(); }
    else if (s.kind === 'thickness') { const p = at(state, state.segments[w.sid].from); if (Math.abs(dot(sub(a, p), up)) > Math.abs(dot(sub(b, p), up))) swap(); }
    else if (w.sid && s.kind !== 'depth' && s.kind !== 'ext_thickness') { const [p, q] = segEnds(state, w.sid); if (dot(sub(a, b), sub(q, p)) < 0) swap(); }
  }
  return { ...w, a, b, up, walls };
}

// ---- words ----
const kindName = (state, s) => (state.openings[s.opening]?.type === 'window' ? 'window' : 'door');
const cap = t => t[0].toUpperCase() + t.slice(1);
export function title(state, room, id) {
  const s = getShot(state, id), o = kindName(state, s);
  if (s.kind === 'offset') return s.from === state.segments[s.seg].to ? `Corner to ${o}` : `${cap(o)} to corner`;
  if (s.kind === 'wall' && state.segments[s.seg].mid) return 'End to end';
  return { wall: 'Corner to corner', diagonal: 'Across the room', corner: 'Across the room', front: 'Full room width', depth: 'Curve depth', opening: `${cap(o)} width`,
    thickness: 'Wall thickness', ext_thickness: 'Wall thickness', through: `Through the ${o}`, overall: 'Outside length' }[s.kind] || 'Your own shot';
}
export function whichWall(state, room, sid) {
  const b = bump(state, room, sid), e = entry(state, room);
  if (b) return `${cap(b)} of the bump.`;
  if (!e) return `Wall ${legs(state, room).indexOf(sid) + 1} of ${state.rooms[room].segs.length}.`;
  if (e.seg === sid) return 'The wall you came in through.';
  const o = outward(state, sid), back = outward(state, e.seg), into = -dot(o, back);
  return into > 0.7 ? 'Wall across from the door.' : into < -0.7 ? 'Same side as the door.' : o[0] * -back[1] + o[1] * back[0] < 0 ? 'On your left as you came in.' : 'On your right as you came in.';
}
export function tip(state, room, id) {
  const s = getShot(state, id);
  if (s.kind === 'overall') return cap(s.label.replace(/^outside length[\s,]*/i, '') || 'End to end') + '.';
  if (s.kind === 'wall') return state.segments[s.seg].mid ? 'Straight across, ignore the curve.' : whichWall(state, room, s.seg);
  if (s.kind === 'offset') return s.from === state.segments[s.seg].to ? 'To the edge, not the trim.' : 'From the edge, not the trim.';
  if (s.kind === 'depth') return `String to wall, ${s.at === 0.5 ? 'at the middle' : s.at < 0.5 ? 'near the right end' : 'near the left end'}.`;
  return { diagonal: 'Same height at both ends.', corner: 'Same height at both ends.', front: 'Just in front of the bump.', opening: 'Edge to edge, not the trim.',
    thickness: 'In the doorway, not the trim.', ext_thickness: 'Inside wall to outside face.', through: 'Far wall to far wall, two rooms.' }[s.kind] || s.label + '.';
}
// "Then ..." line: where to go for the shot after this one.
export function thenText(state, room, id, next) {
  if (!next) return `${room ? state.rooms[room].name : 'Outside'} is done`;
  const s = getShot(state, next);
  if (!room) return title(state, room, next);
  const a = pose(state, room, id), b = pose(state, room, next);
  if (s.kind === 'diagonal' || s.kind === 'corner') return 'Across the room, from the next corner';
  if (s.kind === 'thickness') return 'Wall thickness, in the doorway';
  if (s.kind !== 'wall') return title(state, room, next);
  const what = bump(state, room, s.seg) ? `${cap(bump(state, room, s.seg))} of the bump` : 'Next wall';
  if (a.corner && a.leg === b.leg) return `Same corner. ${what}`;
  if (b.leg !== a.leg + 1) return what;
  const t = turns(state, room)[state.rooms[room].segs.indexOf(a.sid)];
  return `Turn ${t < 0 ? 'left' : 'right'}. ${what}`;
}
