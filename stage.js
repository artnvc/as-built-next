// The stage: the plan you can drag and turn, the labels on it, the sheet that slides over it, and pop-ups.
// It knows how things move, not what they mean. app.js decides what's on them.
import { Spring, Speed, onFrame, still, calm } from './motion.js';
import { feel } from './native.js';

export const $ = id => document.getElementById(id), root = document.documentElement;
const scr = $('scr'), plan = $('plan'), lbls = $('lbls'), sheet = $('sheet');
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const ask = new URLSearchParams(location.search);
const night = matchMedia('(prefers-color-scheme: dark)'), theme = () => { root.dataset.theme = ask.get('theme') || (night.matches ? 'night' : 'day'); };
theme(); night.addEventListener('change', theme);

// Fills a box only when what's in it changes, so a tap never loses its place and nothing flickers.
export function fill(e, html) {
  if (e._html === html) return false;
  const a = document.activeElement, was = a !== document.body && e.contains(a) && a.dataset?.act && a.dataset;
  e._html = html; e.innerHTML = html;
  if (was) [...e.querySelectorAll(`[data-act="${was.act}"]`)].find(b => b.dataset.k === was.k && b.dataset.n === was.n && b.dataset.id === was.id)?.focus({ preventScroll: true });
  return true;
}

/* ================= camera =================
   x, y in floor inches; z in pixels per foot; a in degrees, how far the plan is turned. */
let SW = 394, SH = 844, ST = 54, big = 1;
const cam = { x: new Spring(0, .6, .08), y: new Spring(0, .6, .08), z: new Spring(12, .6, .08), a: new Spring(0, .55, .05) };
const rest = new Spring(668, .6, .08), sheetY = new Spring(904, .5, .12);  // the sheet's resting top, which the plan follows, and the sheet itself
const HEAD = 98, floorTop = () => Math.min(rest.x, SH - 150), frameY = () => (ST + HEAD + floorTop()) / 2;
const turnOf = a => [Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)];
export function toScreen(p) {
  const k = cam.z.x / 12, u = (p[0] - cam.x.x) * k, v = -(p[1] - cam.y.x) * k, [c, s] = turnOf(cam.a.x);
  return [SW / 2 + u * c - v * s, frameY() + u * s + v * c];
}
const toFloor = ([x, y]) => { const k = cam.z.x / 12, u = x - SW / 2, v = y - frameY(), [c, s] = turnOf(cam.a.x); return [cam.x.x + (u * c + v * s) / k, cam.y.x - (-u * s + v * c) / k]; };
const Zed = z => clamp(z, 3, 170);
let aim = null, wandered = false;  // what the plan is showing, and whether a finger has moved it since
// Bring these points into view with `up` pointing up. most = the closest it may get, in pixels per foot.
export function show(to) { aim = to; wandered = false; go(); }
function go() {
  if (!aim) return;
  const { pts, up = [0, 1], most = 40, pad = [44, 40] } = aim;
  let a = -90 - Math.atan2(-up[1], up[0]) * 180 / Math.PI;
  const flat = Math.round(a / 90) * 90; if (Math.abs(a - flat) < 6) a = flat;  // an old house is never quite square. The page is.
  a = cam.a.t + ((a - cam.a.t + 540) % 360 + 360) % 360 - 180;                    // the short way round
  const [c, s] = turnOf(a), q = pts.map(p => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c]), xs = q.map(p => p[0]), ys = q.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), tall = Math.min(rest.t, SH - 150) - ST - HEAD, py = Math.min(pad[1], tall * .17);
  const m = [(x0 + x1) / 2, (y0 + y1) / 2], z = Math.min((SW - pad[0] * 2) / (x1 - x0 || 1), Math.max(40, tall - py * 2) / (y1 - y0 || 1)) * 12;
  gliding = false;
  cam.a.to(a); cam.x.to(m[0] * c - m[1] * s); cam.y.to(m[0] * s + m[1] * c); cam.z.to(Zed(Math.min(z, most)));
}
export const inch = () => 12 / cam.z.t;  // floor inches per dot once the camera settles
export function jumpTo(z) { cam.a.set(0); if (aim) { const xs = aim.pts.map(p => p[0]), ys = aim.pts.map(p => p[1]); cam.x.set((Math.min(...xs) + Math.max(...xs)) / 2); cam.y.set((Math.min(...ys) + Math.max(...ys)) / 2); } cam.z.set(z); }

/* ================= what's on the plan ================= */
export function drawing(a, b) { $('world').innerHTML = a; $('world2').innerHTML = b; }
// Labels float over the drawing at a fixed size. {el, p, dir, pri, dim, push}. The important ones win when two would touch.
const groups = {};
export function labels(group, list) {
  for (const l of groups[group] || []) if (!list.includes(l)) l.el.remove();
  for (const l of list) { if (!l.el.isConnected) lbls.append(l.el); l.w = l.el.offsetWidth; l.h = l.el.offsetHeight; }
  groups[group] = list; drawPlan();
}
const box = (l, x, y, t) => { const c = Math.abs(Math.cos(t)), s = Math.abs(Math.sin(t)); return [x, y, (l.w * c + l.h * s) / 2 + 2, (l.w * s + l.h * c) / 2 + 2]; };
export function drawPlan() {
  const k = cam.z.x / 12, [c, s] = turnOf(cam.a.x), fy = frameY(), at = `translate(${(SW / 2).toFixed(2)} ${fy.toFixed(2)}) rotate(${cam.a.x.toFixed(3)}) scale(${k.toFixed(5)} ${(-k).toFixed(5)}) translate(${(-cam.x.x).toFixed(3)} ${(-cam.y.x).toFixed(3)})`;
  $('world').setAttribute('transform', at); $('world2').setAttribute('transform', at);
  // a sheet of graph paper, big enough to turn: one light square a foot, one dark square four feet
  const D = Math.ceil(Math.hypot(SW, SH) * 1.3), g = $('grid').style, z = cam.z.x, f = z < 7 ? 4 : 1, ox = D / 2 - cam.x.x * k, oy = D / 2 + cam.y.x * k;
  g.width = g.height = D + 'px'; g.transform = `translate(${SW / 2 - D / 2}px,${fy - D / 2}px) rotate(${cam.a.x}deg)`;
  g.backgroundSize = [4 * f, 4 * f, f, f].map(n => `${z * n}px ${z * n}px`).join(); g.backgroundPosition = Array(4).fill(`${ox}px ${oy}px`).join();
  const used = [], all = Object.values(groups).flat().sort((a, b) => b.pri - a.pri);
  for (const l of all) {
    let [x, y] = toScreen(l.p), t = 0;
    if (l.dir) { t = cam.a.x - Math.atan2(l.dir[1], l.dir[0]) * 180 / Math.PI; t = ((t + 91) % 180 + 180) % 180 - 91; }
    if (l.shift) { const [ux, uy] = l.shift, px = ux * c + uy * s, py = ux * s - uy * c; x += px * (l.by + Math.abs(px) * l.w / 2); y += py * (l.by + Math.abs(py) * l.h / 2); }
    if (l.apart) { const q = toScreen(l.apart), d = Math.hypot(q[0] - x, q[1] - y) || 1, push = Math.max(0, (30 - d) / 2); x -= (q[0] - x) / d * push; y -= (q[1] - y) / d * push; }
    if (l.keep) { x = clamp(x, l.w / 2 + 6, SW - l.w / 2 - 6); }
    const b = box(l, x, y, t * Math.PI / 180), wide = !l.room || l.room * k > l.w * .9, off = !wide || (!l.must && used.some(q => Math.abs(q[0] - b[0]) < q[2] + b[2] && Math.abs(q[1] - b[1]) < q[3] + b[3]));
    if (!off) used.push(b);
    l.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${t.toFixed(2)}deg) translate(-50%,-50%)`;
    l.el.style.opacity = off ? 0 : l.dim ?? 1;
  }
}

/* ================= hands on the plan: drag, pinch, tap, wheel ================= */
let tapped = () => {}; export const onTap = f => { tapped = f; };
const fingers = new Map(); let grip = null, gliding = false;  // gliding: still moving from a flick
const spot = e => { const b = scr.getBoundingClientRect(), k = b.width / SW; return [(e.clientX - b.left) / k, (e.clientY - b.top) / k]; };
const middle = a => [0, 1].map(i => a.reduce((s, p) => s + p[i], 0) / a.length);
function hold() {
  const a = [...fingers.values()], c = middle(a);
  grip = { c, d: a.length > 1 ? Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]) : 0, z: cam.z.x, at: toFloor(c), speed: new Speed(), moved: grip?.moved || 0, many: grip?.many || a.length > 1 };
}
function stopCamera() {  // a finger is on the plan: nothing may move under it
  const fixed = [SW / 2, SH / 3], was = toFloor(fixed);
  for (const k in cam) cam[k].stop();
  if (rest.moving) { rest.set(rest.t); pin(was, fixed); }
}
function pin(p, [x, y]) {  // this spot of the floor sits under this spot of the screen
  const q = toFloor([x, y]); cam.x.set(cam.x.x + p[0] - q[0]); cam.y.set(cam.y.x + p[1] - q[1]);
}
plan.addEventListener('pointerdown', e => {
  try { plan.setPointerCapture(e.pointerId); } catch { /* already lifted */ }
  if (!fingers.size) grip = null;
  const k = cam.z.x / 12, caught = !fingers.size && gliding && Math.hypot(cam.x.v, cam.y.v) * k > 30;
  gliding = false;
  fingers.set(e.pointerId, spot(e)); stopCamera(); hold();
  if (caught) grip.moved = 7;  // a finger put down to stop the plan isn't a tap on a room
  plan.classList.add('held');
});
plan.addEventListener('pointermove', e => {
  if (!fingers.has(e.pointerId)) return;
  const was = grip.c;
  fingers.set(e.pointerId, spot(e));
  const a = [...fingers.values()], c = middle(a);
  grip.moved = Math.max(grip.moved, Math.hypot(c[0] - was[0], c[1] - was[1]));
  if (grip.moved >= 7 || grip.many) wandered = true;
  cam.z.set(grip.d ? Zed(grip.z * Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]) / grip.d) : grip.z); pin(grip.at, c);  // what was under your fingers stays under them
  grip.speed.add(cam.x.x, cam.y.x); drawPlan();
});
function lift(e) {
  if (!fingers.has(e.pointerId)) return;
  const p = fingers.get(e.pointerId);
  fingers.delete(e.pointerId);
  if (fingers.size) return hold();
  plan.classList.remove('held');
  if (e.type === 'pointercancel') return;
  if (grip.moved < 7 && !grip.many) { tapped(toFloor(p)); if (!wandered) go(); } else if (!grip.many && grip.speed.p.length > 1) {  // a flick keeps its speed
    const [vx, vy] = grip.speed.get(), k = cam.z.x / 12;
    if (Math.hypot(vx, vy) * k > 60) { cam.x.to(cam.x.x + vx * .18, vx); cam.y.to(cam.y.x + vy * .18, vy); gliding = true; }
  }
}
plan.addEventListener('pointerup', lift); plan.addEventListener('pointercancel', lift);
plan.addEventListener('wheel', e => { e.preventDefault(); stopCamera(); wandered = true; const p = spot(e), at = toFloor(p); cam.z.set(Zed(cam.z.x * Math.exp(-e.deltaY * .0015))); pin(at, p); drawPlan(); }, { passive: false });
for (const t of ['gesturestart', 'gesturechange', 'dblclick']) document.addEventListener(t, e => e.preventDefault(), { passive: false });
$('zin').onclick = () => { wandered = true; cam.z.to(Zed(cam.z.t * 1.5)); };
$('zout').onclick = () => { wandered = true; cam.z.to(Zed(cam.z.t / 1.5)); };
$('zfit').onclick = () => { wandered = false; go(); };

/* ================= the sheet =================
   Views are as tall as what's in them. Only the floor view has stops of its own: a peek, half, and full. */
export const on = { app: 'projects', view: 'vHome', rooms: false };
const VIEWS = ['vHome', 'vRoom', 'vMeasure', 'vList'];
const inner = () => { const v = $(on.view), e = v.lastElementChild; return e ? e.offsetTop + e.offsetHeight : 0; };
export function detents() {
  const full = ST + 104, up = h => Math.max(full, SH - h), low = 19 + bottom();
  return { peek: up(($('below')?.offsetTop || 150) + low - 6), half: up(Math.max(390 * big, ($('below')?.offsetTop || 150) + low + 60)), fit: up(inner() + low + 14), full, off: SH + 60 };
}
const bottom = () => $('probe2').offsetHeight;  // the strip iPhone keeps for its home bar
const allowed = () => (on.view === 'vHome' ? ['peek', 'half', 'full'] : on.view === 'vList' ? ['full'] : ['fit']);
export let detent = 'off';
let sized = '';
export function goDetent(name, v) {
  if (name !== detent && detent !== 'off' && name !== 'off' && v !== undefined) feel('detent');
  detent = name; d0 = null;
  const y = detents()[name], was = rest.t;
  sheet.style.setProperty('--vis', Math.max(0, SH - y - 19) + 'px');
  if (name !== 'off' && !(on.view === 'vHome' && name === 'full')) rest.to(y);
  sheetY.to(y, v ?? undefined);
  const e = $(on.view), full = on.view !== 'vHome' ? e.scrollHeight > e.clientHeight + 1 : name !== 'peek';
  for (const x of VIEWS) $(x).classList.toggle('scrolls', x === on.view && full);
  if (!wandered && rest.t !== was) go();
}
// Show a view, or notice that the one on screen grew. A finger on the sheet keeps it where it is.
export function setView(name) {
  const fresh = name !== on.view || detent === 'off'; d0 = null;
  on.view = name;
  for (const x of VIEWS) { const v = $(x); v.hidden = x !== name; v.inert = x !== name; if (fresh && x === name) v.scrollTop = 0; }
  const now = [name, SH, inner(), $('below')?.offsetTop].join();
  if (!fresh && (pull || now === sized)) return;
  sized = now;
  goDetent(fresh ? allowed()[0] : detent);
}
const stepDetent = () => { const a = allowed(), i = a.indexOf(detent); goDetent(a[(i + 1) % a.length], 0); };
function drawSheet() {
  const y = sheetY.x, d = detents0(), s = $('fabs').style, room = ST + 96 + $('fabs').offsetHeight;
  sheet.style.transform = `translate3d(0,${y}px,0)`;
  s.opacity = clamp((y - room + 26) / 26, 0, 1); s.pointerEvents = s.opacity < .2 ? 'none' : '';
  $('sync').style.opacity = on.rooms ? 1 : clamp((y - ST - 84) / 20, .1, 1);
  const list = $('below'); if (list) list.style.opacity = clamp((d.peek - y) / 60, 0, 1);  // what's under the peek belongs to half and full
}
let d0 = null; const detents0 = () => d0 || (d0 = detents());
onFrame(() => { drawPlan(); drawSheet(); });
export const repaint = () => { d0 = null; drawPlan(); drawSheet(); };
let pull = null;
sheet.addEventListener('pointerdown', e => {
  const grab = e.target.closest('#grab');
  if (!grab && (e.target.closest('button,.hx,input') || (e.target.closest('.view.scrolls') && !e.target.closest('.h')))) return;
  if (pull) return;
  sheet.setPointerCapture(e.pointerId); sheetY.stop();
  pull = { id: e.pointerId, y: spot(e)[1], from: sheetY.x, moved: 0, grab, speed: new Speed() };
  pull.speed.add(sheetY.x);
});
sheet.addEventListener('pointermove', e => {
  if (e.pointerId !== pull?.id) return;
  const d = detents(), a = allowed().map(n => d[n]), lo = Math.min(...a), hi = Math.max(...a), by = spot(e)[1] - pull.y;
  let y = pull.from + by;
  pull.speed.add(y); pull.moved = Math.max(pull.moved, Math.abs(by));
  if (y < lo) y = lo - (lo - y) ** .7; else if (y > hi) y = hi + (y - hi) ** .7;
  sheetY.set(y); drawSheet();
});
function letGo(e) {
  if (e.pointerId !== pull?.id) return;
  const { moved, grab, speed } = pull; pull = null;
  if (moved < 4) return grab && e.type === 'pointerup' ? stepDetent() : goDetent(detent);
  const [v] = speed.get(), d = detents(), aimed = sheetY.x + v * .18;
  goDetent(allowed().reduce((a, b) => (Math.abs(d[b] - aimed) < Math.abs(d[a] - aimed) ? b : a)), v);
}
sheet.addEventListener('pointerup', letGo); sheet.addEventListener('pointercancel', letGo);
$('grab').addEventListener('click', e => { if (e.detail === 0) stepDetent(); });  // Enter, Space and VoiceOver

/* ================= pop-ups ================= */
let returnTo = null, dismissed = () => {}, open = null;
export const popup = () => open;
export function showPop(key, html, close) {  // same key = same pop-up, so only what changed inside it changes
  const m = $('ms'), fresh = key !== open;
  dismissed = close;
  if (fresh && !open) returnTo = document.activeElement;
  open = key;
  if (fresh) m.innerHTML = '<div class="grab"><i></i></div><div id="msin"></div>';
  fill($('msin'), html);
  m.setAttribute('aria-label', m.querySelector('h2')?.textContent || '');
  if (!fresh) return;
  m.scrollTop = 0; m.classList.add('on'); $('scrim').classList.add('on'); curtains();
  setTimeout(() => { if (open === key) (m.querySelector('input:not([type=file])') || m.querySelector('.x'))?.focus({ preventScroll: true }); }, 350);
}
export function hidePop() {
  if (!open) return;
  open = null;
  $('ms').classList.remove('on'); $('scrim').classList.remove('on');
  if ($('ms').contains(document.activeElement)) document.activeElement.blur();
  curtains(); if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
}
$('scrim').onclick = () => dismissed();
let tug = null;  // the pop-up's grabber can be pulled down to close it
$('ms').addEventListener('pointerdown', e => { if (e.target.closest('.grab')) { tug = { y: spot(e)[1], by: 0, speed: new Speed() }; tug.speed.add(0); $('ms').setPointerCapture(e.pointerId); $('ms').classList.add('held'); } });
$('ms').addEventListener('pointermove', e => { if (tug) { const by = spot(e)[1] - tug.y; tug.speed.add(by); tug.by = by < 0 ? -((-by) ** .7) : by; $('ms').style.transform = `translateY(${tug.by}px)`; } });
const drop = () => { if (!tug) return; const far = tug.by + tug.speed.get()[0] * .18; tug = null; $('ms').classList.remove('held'); $('ms').style.transform = ''; if (far > $('ms').offsetHeight * .35) dismissed(); };
$('ms').addEventListener('pointerup', drop); $('ms').addEventListener('pointercancel', drop);

// Only what's in front can be reached by a tap, a key or VoiceOver.
export function curtains() {
  const box = !!$('over').firstChild, up = !!open || box, door = on.app === 'projects';
  $('ms').inert = !open || box; $('launch').inert = up || !door;
  for (const id of ['top', 'sync']) $(id).inert = up || door;
  for (const id of ['plan', 'fabs', 'sheet']) $(id).inert = up || door || on.rooms;
  $('rooms').inert = up || door || !on.rooms;
}
export function setPlace(app, rooms) {  // projects or a floor, and on a floor the plan or the list of rooms
  const back = on.app !== app;
  on.app = app; on.rooms = rooms;
  $('launch').classList.toggle('away', app === 'plan');
  $('rooms').hidden = !rooms; scr.classList.toggle('in-rooms', rooms);
  sheet.style.opacity = rooms ? 0 : 1; $('fabs').style.visibility = rooms ? 'hidden' : '';
  for (const b of $('seg').querySelectorAll('button')) b.setAttribute('aria-pressed', (b.dataset.v === 'rooms') === rooms);
  thumbSeg(); curtains();
  if (app === 'projects' && detent !== 'off') { detent = 'off'; sheetY.to(SH + 60); }
  return back;
}
function thumbSeg() { const b = $('seg').querySelector('[aria-pressed=true]'); $('segi').style.width = b.offsetWidth + 'px'; $('segi').style.transform = `translateX(${b.offsetLeft - 2}px)`; }

/* ================= short messages ================= */
let gone = 0;
export function toast(text) {
  const e = $('toast'); e.textContent = text;
  e.classList.add('on'); clearTimeout(gone);
  gone = setTimeout(() => { e.classList.remove('on'); gone = setTimeout(() => { e.textContent = ''; }, 300); }, 1600 + text.length * 45);
}
export function flash() { if (!still()) $('flash').animate([{ opacity: 0 }, { opacity: .06 }, { opacity: 0 }], { duration: 260, easing: 'ease-out' }); }

/* ================= the screen itself ================= */
function measureScreen() {
  if (ask.has('frame')) root.classList.add('framed');
  else { const wide = innerWidth >= 600 && innerHeight >= 500; root.classList.toggle('framed', wide); root.classList.toggle('desk', wide); root.style.setProperty('--fit', Math.min(1, innerHeight / 900)); }
  SW = scr.clientWidth; SH = scr.clientHeight; ST = $('probe').offsetHeight;
}
function textSize() {  // the iPhone's own text size setting (Dynamic Type), up to where the layout still holds
  const p = $('probe'); p.style.fontSize = '17px'; p.style.font = '-apple-system-body';
  const t = Number(ask.get('text')) || parseFloat(getComputedStyle(p).fontSize) / 17;
  big = clamp(t || 1, 1, 1.35); root.style.setProperty('--t', big); p.style.font = '';
}
export function relayout() {
  textSize(); measureScreen(); thumbSeg(); d0 = null; sized = '';
  if (on.app === 'projects') { sheetY.jump(SH + 60); rest.jump(detents().peek); return; }
  const y = detents()[detent === 'off' ? 'peek' : detent]; rest.jump(y); sheetY.jump(y); if (detent !== 'off') goDetent(detent); go();
}
addEventListener('resize', relayout);
document.addEventListener('visibilitychange', () => { if (!document.hidden) textSize(); });
calm.addEventListener('change', relayout);
const keyboard = () => { const kb = Math.max(0, innerHeight - visualViewport.height - visualViewport.offsetTop); root.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px'); };  // keep pop-ups above the phone's keyboard
visualViewport?.addEventListener('resize', keyboard); visualViewport?.addEventListener('scroll', keyboard);
document.fonts?.ready.then(() => { thumbSeg(); for (const g in groups) labels(g, groups[g]); });
