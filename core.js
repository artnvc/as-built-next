// The on-site rules, in plain code: no screens, no network, no AI.
// Mirrors desk/floorfile.py and desk/merge.py. desk/tests/phone_check.html compares the two.

export const FORMAT = 1;
export const DEFAULTS = { match_in: 0.25, miss_in: 2, disagree_in: 1 };
export const PLAN = ['name', 'next', 'rooms', 'points', 'segments', 'openings', 'shots', 'placements'];
const EVENTS = ['readings', 'results', 'temp_shots', 'flags'];
const copy = v => JSON.parse(JSON.stringify(v));
const later = (a, b) => (a.at !== b.at ? (a.at < b.at ? -1 : 1) : a.id < b.id ? -1 : 1);

export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');

// Times always move forward, even if two taps land in the same millisecond or the clock is changed.
export function stamp(state) {
  let last = '';
  for (const e of Object.values(state.results)) if (e.at > last) last = e.at;
  for (const s of state.settings) if (s.at > last) last = s.at;
  const now = Date.now(), min = last ? Date.parse(last) + 1 : 0;
  return new Date(Math.max(now, min)).toISOString();
}

// ---- settings ----
export function setting(state, key) {
  const e = state.settings.filter(s => s.key === key).sort(later);
  return e.length ? e[e.length - 1].value : DEFAULTS[key];
}
export function setSetting(state, key, value) {
  state.settings.push({ id: uid(), key, value, at: stamp(state) });
}

// ---- results ----
const target = (state, e) => state.placements[e.id] || state.placements[e.shot] || e.shot;
// Older floor files can hold bow checks. They stay in the file, but nothing asks for them or uses them.
const isBow = (state, id) => state.shots[id]?.kind === 'bow';
export function currentResults(state) {
  const out = {};
  for (const r of Object.values(state.results).sort(later)) if (!isBow(state, target(state, r))) out[target(state, r)] = r;
  return out;
}
// Two people can measure the same thing without knowing: a door between their rooms, or a room with no signal.
// Each result lists the ones its maker could see (`over`). Results nobody has seen past are the shot's heads.
export function heads(state) {
  const all = Object.values(state.results), seen = new Set(all.flatMap(r => r.over || [])), out = {};
  for (const r of all.sort(later)) if (!seen.has(r.id) && r.by) (out[target(state, r)] ||= []).push(r);
  return out;
}
// Shots where two people got different numbers. The newest is used until someone measures it again.
export function clashes(state) {
  const out = {}, now = currentResults(state);
  for (const [m, all] of Object.entries(heads(state))) {
    const v = all.filter(r => r.value_in != null), n = v.map(r => r.value_in);
    if (now[m]?.by && new Set(v.map(r => r.by)).size > 1 && Math.max(...n) - Math.min(...n) > setting(state, 'match_in') + 1e-9) out[m] = v;
  }
  return out;
}
export function getShot(state, id) {
  if (state.shots[id]) return state.shots[id];
  const t = state.temp_shots[id];
  return t && { kind: 'temp', label: t.label, rooms: [t.room], when: [], why: '', expected_in: null, line: null, order: 1e7 };
}

// ---- which shots to ask for right now ----
const sum = a => a.reduce((x, y) => x + y, 0);
export function holds(state, c, results) {
  const value = m => (m in results ? results[m].value_in : null);
  if (c.if === 'disagree' || c.if === 'leaning') {
    const a = c.a.map(value), b = c.b.map(value), d = (c.shots || []).map(value);
    if ([...a, ...b, ...d].includes(null)) return false;
    const gap = c.if === 'disagree' ? sum(a) - sum(b) : Math.hypot(sum(a) / a.length, sum(b) / b.length) - d[0];
    return Math.abs(gap) > setting(state, 'disagree_in');
  }
  return c.shots.some(m => {
    const v = value(m);
    if (c.if === 'skipped') return m in results && v === null;
    if (c.if === 'measured') return v !== null;
    const e = state.shots[m].expected_in;
    return c.if === 'miss' && v !== null && e != null && Math.abs(v - e) > setting(state, 'miss_in');
  });
}
// Where a shot comes up while walking a room: wall by wall, then along the wall. A door between
// two rooms sits on a different wall in each, so this can't be one number stored with the shot.
const RANK = { wall: 0, depth: 1, front: 3, opening: 1, thickness: 2, ext_thickness: 2, through: 3 };
function spot(state, room, s) {
  const side = s.opening && state.openings[s.opening].sides.find(x => x.room === room);
  const sid = side ? side.seg : s.seg, segs = room && state.rooms[room] ? state.rooms[room].segs : [], wall = segs.indexOf(sid);
  if (wall < 0) return [segs.length, 0, 0];  // diagonals and anything added by hand come after the walls
  if (!side) return [wall, -1, (RANK[s.kind] ?? 4) + (s.at || 0) / 2];
  const first = state.segments[sid].from, p = state.points[first].xy;
  const along = Math.min(...[side.a, side.b].map(k => Math.hypot(state.points[k].xy[0] - p[0], state.points[k].xy[1] - p[1])));
  const rank = s.kind === 'offset' ? (s.key.endsWith(':far') ? 5 : s.from === first ? 0 : 4) : RANK[s.kind] ?? 3;
  return [wall, Math.round(along * 1000) / 1000, rank];
}
// Every live shot in a room, in the same order the laptop lists them. walk.js puts them in walking order. room = null means the outside lengths.
export function liveShots(state, room) {
  const inRoom = s => (room ? s.rooms.includes(room) : !s.rooms.length);
  const ids = Object.keys(state.shots).filter(m => !state.shots[m].retired && !isBow(state, m) && inRoom(state.shots[m]));
  const at = Object.fromEntries(ids.map(m => [m, spot(state, room, state.shots[m])]));
  ids.sort((a, b) => at[a][0] - at[b][0] || at[a][1] - at[b][1] || at[a][2] - at[b][2]
    || state.shots[a].order - state.shots[b].order || (a < b ? -1 : 1));
  const temps = Object.keys(state.temp_shots).filter(t => state.temp_shots[t].room === room && !state.placements[t]);
  return ids.concat(temps);
}
export function shotsToAsk(state, room, results = currentResults(state)) {
  return liveShots(state, room).filter(m => {
    if (m in results) return false;
    const w = getShot(state, m).when;
    return !w.length || w.some(c => holds(state, c, results));
  });
}
export function shotCount(state, room, results = currentResults(state)) {
  const ask = shotsToAsk(state, room, results);
  const maybe = liveShots(state, room).filter(m => !(m in results) && !ask.includes(m));
  return [ask.length, maybe.length];
}
// Shots to show in a room's list: done ones and ones being asked for.
export function visibleShots(state, room, results = currentResults(state)) {
  const ask = new Set(shotsToAsk(state, room, results));
  return liveShots(state, room).filter(m => m in results || ask.has(m));
}
// Groups of walls that should add up to the same number and don't.
export function troubles(state, room, results = currentResults(state)) {
  const out = [], seen = new Set();
  for (const m of liveShots(state, room)) for (const c of getShot(state, m).when) {
    if (c.if !== 'disagree' && c.if !== 'leaning') continue;
    const key = JSON.stringify(c);
    if (seen.has(key) || !holds(state, c, results)) continue;
    seen.add(key);
    const v = ids => ids.map(i => results[i].value_in);
    const gap = c.if === 'disagree' ? sum(v(c.a)) - sum(v(c.b))
      : v(c.shots)[0] - Math.hypot(sum(v(c.a)) / c.a.length, sum(v(c.b)) / c.b.length);
    out.push({ kind: c.if, a: c.a, b: c.b, gap: Math.abs(gap) });
  }
  return out;
}

// ---- the re-measure rule ----
// tries: [{value, rating, id}] in the order they were taken.
// Returns {accept: {...}}, or {ask: 'again'} (one far-off reading) or {ask: 'pick'} (none agree).
export function decide(tries, expected, match, miss) {
  const last = tries[tries.length - 1], off = v => expected != null && Math.abs(v - expected) > miss;
  const twins = tries.slice(0, -1).filter(t => Math.abs(t.value - last.value) <= match + 1e-9)
    .sort((a, b) => Math.abs(a.value - last.value) - Math.abs(b.value - last.value));
  if (twins.length) {
    const value = (twins[0].value + last.value) / 2;
    return { accept: { value, rating: last.rating, status: off(value) ? 'drawing_off' : 'ok' } };
  }
  if (!off(last.value)) return { accept: { value: last.value, rating: last.rating, status: 'ok' } };
  return { ask: tries.length === 1 ? 'again' : 'pick' };
}
export function addReading(state, shot, value, rating, by) {
  const id = uid();
  state.readings[id] = { id, shot, value_in: value, rating, at: stamp(state), ...who(by) };
  return { id, value, rating };
}
const who = by => (by ? { by: by.id, by_name: by.name } : {});
export function addResult(state, shot, { value, rating, status }, tries, by) {
  const over = by ? { ...who(by), over: heads(state)[shot]?.map(r => r.id) || [] } : {};
  const id = uid(), v = tries.map(t => t.value);
  state.results[id] = {
    id, shot, value_in: value, rating, status, at: stamp(state), readings: tries.map(t => t.id),
    match_in: setting(state, 'match_in'), gap_in: v.length > 1 ? Math.abs(v[v.length - 1] - v[v.length - 2]) : null, ...over,
  };
  return id;
}

// ---- files to and from the laptop ----
function union(mine, theirs) {
  for (const [k, v] of Object.entries(theirs || {})) if (!(k in mine)) mine[k] = copy(v);
}
export function check(msg) {
  if (!msg || typeof msg !== 'object' || !msg.type) throw new Error("That isn't a floor file.");
  if (msg.type === 'from_phone') throw new Error('That file goes from the phone to the laptop. Pick the one with "to-phone" in its name.');
  if (msg.type !== 'to_phone' || !msg.floor || !msg.shots || !msg.rooms || !msg.events) throw new Error("That isn't a floor file.");
  if (msg.format !== FORMAT) throw new Error('That file was made by a different version of the desk tool.');
}
export function openOnPhone(state, msg) {
  check(msg);
  if (state && state.uid !== msg.floor) throw new Error('That file is for a different floor.');
  if (!state) state = { format: FORMAT, uid: msg.floor, version: 0, settings: [], readings: {}, results: {}, temp_shots: {}, flags: {}, received: [], drafts: {} };
  const older = msg.version < state.version;
  if (!older) {
    state.version = msg.version;
    for (const k of PLAN) state[k] = copy(msg[k]);
  }
  const got = new Set(state.received);
  for (const k of EVENTS) {
    union(state[k], msg.events[k]);
    for (const id of Object.keys(msg.events[k] || {})) got.add(id);
  }
  state.received = [...got].sort();
  const have = new Set(state.settings.map(s => s.id));
  for (const s of msg.settings) if (!have.has(s.id)) state.settings.push(copy(s));
  return { state, older };
}
export const notSentBack = state => Object.keys(state.results).filter(i => !state.received.includes(i));
export function toLaptop(state) {
  return copy({
    type: 'from_phone', format: FORMAT, floor: state.uid, name: state.name, version: state.version, next: state.next,
    settings: state.settings, events: Object.fromEntries(EVENTS.map(k => [k, state[k]])),
  });
}
export const fileName = state => `${state.name.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'floor'}_from-phone_v${state.version}.json`;

// ---- feet and inches (shown to the nearest 1/16, stored exactly) ----
export function fmt(v) {
  if (v == null) return '';
  let n = Math.round(Math.abs(v) * 16);
  const ft = Math.floor(n / 192); n -= ft * 192;
  const inch = Math.floor(n / 16); n -= inch * 16;
  let d = 16;
  while (n && n % 2 === 0) { n /= 2; d /= 2; }
  const f = n ? `${n}/${d}` : '';
  const i = f ? (inch ? `${inch} ${f}` : f) : String(inch);
  return (v < 0 && (ft || inch || n) ? '-' : '') + (ft ? `${ft}' ${i}"` : `${i}"`);
}
// ft and inch are the typed text; six is a count of sixteenths.
export function readEntry({ ft, inch, six }) {
  if (ft === '' && inch === '' && !six) return { error: 'Type a number first, or skip this one.' };
  const f = Number(ft || 0), i = Number(inch || 0);
  if (!isFinite(f) || !isFinite(i)) return { error: "That number didn't read right." };
  if (ft !== '' && f > 0 && i + six / 16 >= 12) return { error: 'Inches go up to 12 when there are feet. Check the number.' };
  return { value: f * 12 + i + six / 16 };
}
