// Vellum's screens on the live app's engine. The rules live in core.js, the walking route in walk.js, sharing in team.js and
// online.js, and the line to the laptop in desk.js: those five are the live app's own files, unchanged. house.js draws, stage.js moves, invite.js does short codes.
// The actions here have the same names and do the same things as the live app's, so the same taps give the same laptop file.
import * as c from './core.js';
import * as w from './walk.js';
import * as t from './team.js';
import * as h from './house.js';
import * as g from './stage.js';
import * as inv from './invite.js';
import { Desk, AWAKE } from './desk.js';
import { HOST, connect } from './online.js';
import { feel, tick, onLaser, laserKey } from './native.js';
import { KEY } from './config.js';

const { $, fill } = g;
const esc = s => String(s ?? '').replace(/[&<>"']/g, x => `&#${x.charCodeAt(0)};`);
const FLOOR = KEY + 'floor.', TEAM = KEY + 'team.', INVITE = KEY + 'invite.', UNDO_MS = 6000, SAMPLE = '94f5282bac55';
const FRACTIONS = Array.from({ length: 16 }, (_, i) => (i ? c.fmt(i / 16).replace('"', '') : 'none'));

/* ================= saving: every tap is written to the phone right away ================= */
let ui = { screen: 'home' }, state = null, pop = null, stuck = false, offline = 'checking', update = null, dialog = null, undo = null, clock = 0;
const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
function put(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); stuck = false; } catch { stuck = true; } }
const saveFloor = () => { put(FLOOR + state.uid, state); if (team?.state === state) team.kick(); };
const saveUi = () => put(KEY + 'ui', ui);
function floors() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i), f = k.startsWith(FLOOR) && read(k); if (f) out.push(f); }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}
// Screens keep the live app's names, so either app can pick up where the other left off.
function go(screen, more = {}) { ui = { screen, uid: state && state.uid, room: ui.room, one: ui.one, ...more }; pop = null; saveUi(); render(); }
const say = text => g.toast(text);

/* ================= people ================= */
const NAME_MAX = 20;
const people = () => read(KEY + 'people') || { list: [], now: null };
const user = () => { const p = people(); return p.list.find(x => x.id === p.now); };
const phoneId = () => { let id = read(KEY + 'phone'); if (!id) put(KEY + 'phone', id = c.uid()); return id; };
const initials = n => { const a = String(n).trim().split(/\s+/).filter(Boolean).map(x => [...x][0].toUpperCase()); return a.length > 1 ? a[0] + a[a.length - 1] : a[0] || '?'; };
const HUES = ['ana', 'sam', 'p3', 'p4'], hues = new Map();  // you're always blue. Everyone else gets a color from their phone's id
function hue(who) {
  if (who === phoneId()) return 'acc';
  if (!hues.has(who)) { let i = (parseInt(who.slice(0, 6), 16) || 0) % 4; const used = [...hues.values()]; for (let k = 0; k < 4 && used.includes(HUES[i]); k++) i = (i + 1) % 4; hues.set(who, HUES[i]); }
  return hues.get(who);
}
const av = (name, color = 'acc', size = 22) => `<span class="av" aria-hidden="true" style="background:var(--${color});width:${size}px;height:${size}px;font-size:${size < 24 ? 10.5 : Math.round(size * .39)}px">${esc(initials(name))}</span>`;
const mineAv = size => av(user()?.name || '?', 'acc', size), lockAv = (l, size) => av(l.name, l.quiet ? 'quiet' : hue(l.who), size);

/* ================= sharing ================= */
let team = null, opened = null, claiming;  // opened: a room you asked for that's free now. claiming: the room being claimed right now
function startTeam(floor, saved) {
  const mine = new t.Team({
    connect, state: floor, saved, me: { id: phoneId(), name: user()?.name || 'Someone' },
    hold: () => (undo && undo.uid === mine.state?.uid && Date.now() < undo.until ? [undo.res, undo.added] : []),
    on: {
      change() { if (team !== mine) return; if (state && mine.state?.uid === state.uid) state = mine.state; if (saved.solo) company(mine); refresh(); },
      save: () => { if (team === mine && mine.state && !mine.closed) { put(FLOOR + mine.state.uid, mine.state); put(TEAM + mine.state.uid, saved); desk?.kick(); } },
      floor(msg) {
        const have = read(FLOOR + msg.floor), s = c.openOnPhone(have, msg).state;
        put(FLOOR + s.uid, s); put(TEAM + s.uid, saved);
        if (team === mine && pop?.name === 'join') setTimeout(() => { state = mine.state; go('floor'); g.flash(); say(have ? 'Joined. Everything you measured is still here.' : `Joined ${s.name}`); });
        return s;
      },
      lost(list) {
        const n = mine.unsent(), who = and([...new Set(list.map(x => x.name))]), rooms = and(list.map(x => roomName(x.room, mine.state)));
        play(false); feel('miss');
        if (state === mine.state) ask(`${who} ${list.length > 1 && who.includes(' and ') ? 'have' : 'has'} ${rooms} now`, `This phone was out of touch for over an hour, so ${who} took over. Everything you measured is kept${n ? ' and is being shared now' : ' and shared'}. You can look, but not measure there.`);
      },
      free(x) { if (state === mine.state) { opened = x; if (!measuring() && !dialog) tellFree(); else refresh(); } },
    },
  });
  return mine;
}
function openTeam() {
  if (team && team.state === state) return;
  const saved = state && HOST && read(TEAM + state.uid);
  if (team) {
    const had = team.rooms().map(r => roomName(r, team.state));
    if (had.length) say(`Let go of ${and(had)} in ${team.state.name}.`);
    team.leave(); team = null; opened = null;
  }
  if (saved) team = startTeam(state, saved);
}
// A floor can be on the server just for the laptop, with nobody else on it (solo). Then there are no rooms to claim. The moment someone else
// turns up, it's an ordinary shared floor, and the room being measured right now is claimed so nobody has to stop.
const crew = () => (team && !team.saved.solo ? team : null);
function company(mine) {
  if (mine.joining || !Object.keys(mine.saved.people).some(k => k !== mine.me.id)) return;
  mine.joining = true;
  const end = () => { mine.saved.solo = false; mine.on.save(); if (team === mine) { say('Someone else is here now. Claim a room before you measure in it.'); refresh(); } };
  if (state === mine.state && (measuring() || pop?.name === 'add')) mine.claim(ui.room || null).then(end); else end();
}

/* ================= the laptop: one link for the whole phone. "Done, send to laptop" leaves word there, and the helper does the rest ================= */
let desk = null;
const DESK = KEY + 'desk';
function startDesk(saved) {
  const mine = new Desk({
    connect, saved, me: { id: phoneId(), name: user()?.name || 'Someone' },
    on: {
      change() { if (desk === mine && !measuring()) refresh(); },
      save() { if (desk === mine && saved.ok) put(DESK, saved); },
      linked() { if (desk !== mine) return; feel('claim'); say('Linked to your laptop'); if (pop?.name === 'link') openPop(pop.back === 'laptop' && state ? 'laptop' : 'link'); else refresh(); },
      wrong() { if (desk !== mine) return; desk = null; if (pop?.name === 'link') { pop.asked = 0; pop.err = 'That code is for a floor, not your laptop. Use Join for it.'; refresh(); } },
      has: id => !!read(FLOOR + id),
      floor(v, plan) {
        const at = team?.state?.uid === v.floor;
        if (plan && !read(FLOOR + v.floor)) {
          const s = c.openOnPhone(null, plan).state;
          s.received = plan.received || [];
          put(FLOOR + v.floor, s);
          if (!read(FLOOR + v.floor)) return false;  // the phone is full: don't pretend it's here
          if (ui.screen === 'home') say(`${s.name} is here from your laptop`);
        }
        if (!at && !read(TEAM + v.floor)) { put(TEAM + v.floor, { code: v.code, solo: true }); if (state?.uid === v.floor) openTeam(); }
        return true;
      },
      got(v) {
        const open = state?.uid === v.floor, s = open ? state : read(FLOOR + v.floor);
        if (!s) return;
        const ids = new Set(v.ids || []), more = ['readings', 'results', 'temp_shots', 'flags'].flatMap(k => Object.keys(s[k])).filter(i => ids.has(i.slice(0, 10)) && !s.received.includes(i));
        if (more.length) { s.received = [...s.received, ...more].sort(); put(FLOOR + s.uid, s); }
      },
      ready(id) {
        const live = team?.state?.uid === id, s = live ? team.state : read(FLOOR + id), v = live ? team.saved : read(TEAM + id);
        if (!s || v?.plan == null) return null;
        const all = ['readings', 'results', 'temp_shots'].flatMap(k => Object.keys(s[k])), sent = new Set(live ? team.sent : v.sent || []);
        return all.every(i => sent.has(i)) && !(live && team.waiting().length) ? all.length : null;
      },
    },
  });
  return mine;
}
const linked = () => !!desk?.saved.ok;
function sendDone() {
  undo = null;
  if (!team) { const saved = { code: t.newCode(), solo: true }; put(TEAM + state.uid, saved); team = startTeam(state, saved); }
  desk.ask(state.uid, state.name, team.saved.code, user()?.name || 'Someone'); team.kick(0); openPop('laptop');
}
const awake = () => { const a = desk.ago(); return a == null ? 'Not heard from yet' : a < AWAKE ? 'On now' : `Last on ${ago(a)}`; };

const blocked = room => { const l = team?.lockOf(room); return l && !team.has_room(room) ? l : null; };  // who else has this room, or null
const mine = room => !crew() || team.has_room(room);  // anyone can look at a room, but only its owner measures in it
async function claim(room, then) {
  if (mine(room)) { team?.stay(room); return then(); }
  if (claiming !== undefined) return;
  const at = team, from = ui.screen; claiming = room; render();
  const got = await at.claim(room);
  claiming = undefined;
  if (got === 'yes') { feel('claim'); g.flash(); }
  if (team !== at || ui.screen !== from || (from === 'room' && (ui.room || null) !== room)) return render();  // walked off meanwhile: the room is still theirs
  if (got === 'yes') return then();
  play(false); feel('miss');
  say(got === 'no' ? `${blocked(room)?.name || 'Someone else'} got here first` : got === 'full' ? FULL : "Couldn't reach the server. Try again when you have a signal.");
  render();
}
const FULL = `You have ${t.MOST} rooms, which is the most. Sync, or let go of one first.`;
const full = () => team.rooms().length >= t.MOST;
const doneRooms = () => (crew() ? team.rooms().filter(r => team.done(r)) : []);
const and = l => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const clockTime = at => { const x = new Date(at - (team?.saved.skew || 0)), day = x.toDateString() === new Date().toDateString() ? '' : x.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', '; return day + x.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
const measuring = () => ['shot', 'rate'].includes(ui.screen);
function tellFree() {
  const x = opened; opened = null;
  if (!x || blocked(x.room)) return render();
  ask(`${roomName(x.room)} is free`, `${x.name} let go of it. It isn't saved for you, so claim it before someone else does.`, 'Go there', () => { arrive(x.room); go('room', { room: x.room }); }, 'Not now');
}
const ago = ms => (ms < 90000 ? 'just now' : ms < 90 * 60000 ? `${Math.round(ms / 60000)} min ago` : ms < 36 * 3600000 ? `${Math.round(ms / 3600000)} hours ago` : 'days ago');
const AGAIN = 5 * 60000;  // after a "not yet", wait this long before asking again
async function askFor(room) {
  const at = team, s = t.section(room);
  for (let i = 0; i < 40 && at.saved.unask?.includes(s); i++) await new Promise(f => setTimeout(f, 200));  // let "Stop asking" reach the server first, or it would take this question back too
  const ok = await at.askFor(room);
  if (team !== at) return;
  if (!ok) say("Couldn't reach the server. Try again when you have a signal.");
  render();
}
function sync(also) { undo = null; team.finish(also); }  // everything measured so far is final once you sync, so there's nothing left to undo

/* ================= short codes ================= */
const invite = () => { const i = team?.state && read(INVITE + team.state.uid); return i && i.code ? i : null; };
let caller = null, making = false, looking = false, rung = 0;  // caller: who is at the door
function dropInvite() { const i = invite(); caller = null; if (i) { inv.tidy(i); localStorage.removeItem(INVITE + team.state.uid); } }
async function doorbell() {
  const i = invite();
  if (!i || looking || document.hidden || !team.up || caller || Date.now() - rung < (pop?.name === 'share' ? 1900 : 14000)) return;
  if (!inv.alive(i, team.now())) { dropInvite(); return refresh(); }
  looking = true; rung = Date.now(); const at = team;
  try {
    const who = await inv.whoIsThere(i);
    if (team !== at || invite()?.at !== i.at) return;
    if (who === 'gone') { dropInvite(); refresh(); } else if (who) { caller = who; play(true); feel('claim'); refresh(); }
  } catch { /* no signal: look again later */ } finally { looking = false; }
}
setInterval(doorbell, 1000);

/* ================= sound: made on the phone, so it works offline. The colors always say the same thing. ================= */
let audio = null;
const soundOn = () => read(KEY + 'sound') !== false;
function wakeSound() {  // iPhones only allow sound that starts from a tap
  if (!soundOn()) return;
  try {
    if (!audio) { if (navigator.audioSession) navigator.audioSession.type = 'ambient'; audio = new (window.AudioContext || window.webkitAudioContext)(); }
    if (audio.state !== 'running') audio.resume().catch(() => {});
  } catch { audio = null; }
}
function play(good) {
  if (!audio || !soundOn()) return;
  try {
    for (const [hz, from, long] of good ? [[880, 0, 0.09], [1320, 0.09, 0.14]] : [[220, 0, 0.16], [165, 0.2, 0.3]]) {
      const o = audio.createOscillator(), v = audio.createGain(), at = audio.currentTime + from;
      o.type = good ? 'sine' : 'square'; o.frequency.value = hz;
      v.gain.setValueAtTime(good ? 0.3 : 0.12, at); v.gain.exponentialRampToValueAtTime(0.001, at + long);
      o.connect(v).connect(audio.destination); o.start(at); o.stop(at + long);
    }
  } catch { /* the color still shows it */ }
}

/* ================= small pieces ================= */
const S = (d, n = 18, more = '') => `<svg width="${n}" height="${n}" viewBox="0 0 18 18" class="ln" stroke-width="2" aria-hidden="true" ${more}>${d}</svg>`;
const ICON = {
  x: '<svg width="12" height="12" viewBox="0 0 12 12" class="ln" stroke-width="2" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg>', go: S('<path d="M6.5 3.5L12 9l-5.5 5.5"/>'),
  lock: S('<rect x="3.5" y="8" width="11" height="7.5" rx="2"/><path d="M6 8V5.8a3 3 0 0 1 6 0V8"/>'), check: S('<path d="M3.5 9.5l3.5 3.5 7.5-8"/>'),
  warn: S('<path d="M9 2.5L16.5 15.5H1.5Z"/><path d="M9 7.5v3.5M9 13.2v.1"/>'), dots: S('<path d="M4 9h.01M9 9h.01M14 9h.01" stroke-width="3"/>'),
  del: '<svg width="24" height="18" viewBox="0 0 22 16" class="ln" stroke-width="1.8" aria-hidden="true"><path d="M7 1.5h12.5v13H7L1.5 8z"/><path d="M10.5 5.5l5 5M15.5 5.5l-5 5"/></svg>',
  done: '<svg width="46" height="46" viewBox="0 0 56 56" class="ln" stroke-width="2" aria-hidden="true"><circle cx="28" cy="28" r="26"/><path d="M17 29l7.5 7.5L40 21" stroke-width="3"/></svg>',
};
const btn = (act, text, cls = '', extra = '') => `<button type="button" class="${cls}" data-act="${act}" ${extra}>${text}</button>`;
const cta = (act, text, cls = '', extra = '') => btn(act, text, 'cta ' + cls, extra), link = (act, text, extra = '') => btn(act, text, 'link', extra), links = (...l) => { const a = l.filter(Boolean); return a.length ? `<div class="links">${a.join('')}</div>` : ''; };
const shut = (act, label = 'Close') => btn(act, ICON.x, 'x', `aria-label="${label}"`);
const top = (code, title, text, right = '') => `<div class="h"><div>${code ? `<span class="code">${code}</span>` : ''}<h2>${title}</h2>${text ? `<p>${text}</p>` : ''}</div>${right}</div>`;
const card = (icon, big, small, more = '', cls = '') => `<div class="card ${cls}">${icon}<div><b>${big}</b><p>${small}</p></div>${more}</div>`;
const spin = '<span class="spin"></span>', bang = '<span class="bang" aria-hidden="true">!</span>';
const plural = (n, x) => `${n} ${x}${n === 1 ? '' : 's'}`;
const roomName = (r, s = state) => (r ? s.rooms[r]?.name || 'A room' : 'Outside');
const places = () => (c.liveShots(state, null).length ? [null] : []).concat(w.floorOrder(state));
const roomNo = r => (r ? 101 + w.floorOrder(state).indexOf(r) : 100);  // rooms are numbered in walking order
const asks = (r, results) => w.inOrder(state, r, c.shotsToAsk(state, r, results));
const shown = (r, results) => w.inOrder(state, r, c.visibleShots(state, r, results));
const undoing = () => undo && undo.uid === state?.uid && Date.now() < undo.until;
// Numbers in a room worth a second try: rated 1 or 2, far off and never matched, or two people who disagree.
const shaky = r => r && r.value_in != null && (r.rating <= 2 || r.status === 'kept_miss' || r.status === 'picked');
const begun = (r, results) => shown(r, results).some(m => m in results && c.getShot(state, m).rooms.length < 2);  // a door shared with the room before doesn't count
const recheck = (r, results, two = c.clashes(state)) => shown(r, results).filter(m => shaky(results[m]) || two[m]);
function why(b) {
  const names = ids => ids.map(i => c.fmt(c.currentResults(state)[i].value_in)).join(' + ');
  return b.kind === 'leaning' ? `The diagonal is ${c.fmt(b.gap)} away from a square room.` : `${names(b.a)} on one side, ${names(b.b)} on the other.`;
}
const wrongWalls = (r, results) => (r ? c.troubles(state, r, results).flatMap(b => [...b.a, ...b.b]) : []);
const bar = (all, results, now, r) => { const bad = new Set([...recheck(r, results), ...wrongWalls(r, results)]); return `<div class="pbar" role="img" aria-label="${all.filter(m => m in results).length} of ${all.length} readings">${all.map(m => `<i class="${m === now ? 'c' : bad.has(m) ? 'f' : m in results ? 'd' : ''}"></i>`).join('')}</div>`; };
const facts = r => { const results = c.currentResults(state), left = c.shotsToAsk(state, r, results).length, all = shown(r, results).length; return { results, left, all, did: all - left, lock: blocked(r), own: !!team?.has_room(r), fix: recheck(r, results).length + wrongWalls(r, results).length }; };
const progress = f => `<span class="pp"><i style="width:${f.all ? Math.round(f.did / f.all * 100) : 0}%"></i></span>`;
const statusOf = f => (f.lock ? (f.lock.quiet ? `${esc(f.lock.name)} went quiet` : `In use by ${esc(f.lock.name)}`) : (f.own ? 'Yours' + (f.left ? '' : ', measured') : f.left ? (f.did ? 'Started' : 'Open') : 'Measured'));

/* ================= the sheet over the plan ================= */
// The button that starts work in a room. With no signal it says why it can't.
const claimBtn = (room, text) => (mine(room) ? tick(cta('start', text + ICON.go)) : claiming !== undefined ? cta('no', spin + 'Claiming', '', 'disabled')
  : full() ? (doneRooms().length ? cta('sync', 'Sync to free up a claim') : cta('claims', `You have ${t.MOST} rooms. Let go of one.`, 'ghost')) : team.up || team.kept(room) ? tick(cta('start', `${ICON.lock}Claim and ${text === 'Next reading' ? 'keep going' : 'start'}`)) : cta('no', 'Needs a signal to claim', 'ghost', 'disabled'));
function askCard() {
  const q = team?.asked()[0], n = q && c.shotsToAsk(state, q.room).length;
  return q ? card(av(q.name, hue(q.who), 34), `${esc(q.name)} asks for ${esc(roomName(q.room))}`, n ? `You have ${plural(n, 'reading')} left there.` : 'You finished it.', `<div class="row2">${cta('notyet', 'Not yet', 'ghost')}${cta('give', 'Sync and let go')}</div>`, 'asks') : '';
}
const callerCard = () => (caller && team?.state === state ? card(av(caller.name, 'p3', 34), `${esc(caller.name)} wants to join`, `Same number on their phone? <span class="num4">${caller.number}</span>`, `<div class="row2">${cta('refuse', 'Not them', 'ghost')}${cta('letin', 'Let in')}</div>`, 'asks') : '');
function syncWords() {
  const own = team.rooms(), fin = doneRooms(), n = team.unsent(), at = team.saved.report?.at, name = l => and(l.map(r => esc(roomName(r))));
  return [!team.up ? 'No signal' : team.saved.leaving ? 'Syncing' : at ? `Synced ${clockTime(at)}` : 'Not synced yet',
    !team.up ? `${n ? `${plural(n, 'number')} waiting. ` : ''}${own.length ? `${name(own)} ${own.length > 1 ? 'stay' : 'stays'} yours.` : n ? '' : 'Nothing to send.'}`
      : fin.length ? `${name(fin)} ${fin.length > 1 ? 'are' : 'is'} done. Sync to let go of ${fin.length > 1 ? 'them' : 'it'}.` : n ? `Sharing ${plural(n, 'number')}` : own.length ? `${name(own)} ${own.length > 1 ? 'are' : 'is'} yours.` : 'Claim a room to measure in it.', fin.length];
}
const roomRow = r => { const f = facts(r); return `<button type="button" class="li" data-act="room" data-id="${esc(r || '')}"><span class="n">${roomNo(r)}</span><span><b>${esc(roomName(r))}</b>${progress(f)}</span><span>${f.lock ? lockAv(f.lock, 24) : `<small class="${f.left ? '' : 'good'}">${f.own ? 'Yours' + (f.left ? ', ' : '') : ''}${f.left ? `${f.left} left` : f.own ? '' : 'Measured'}</small>`}</span></button>`; };

const views = {
  // The whole floor: what's done, what's next, and how to get there.
  floor() {
    const results = c.currentResults(state), all = places(), left = all.reduce((n, r) => n + c.shotsToAsk(state, r, results).length, 0);
    const to = target(), unsent = c.notSentBack(state).length, taken = to === undefined && left, here = state.at in state.rooms ? state.at : null, started = to !== undefined && begun(to, results);
    const way = here && to && to !== here ? w.path(state, here, to) : null, mid = way ? stops(here, way).slice(0, -1) : [];
    const [big, small] = taken ? ['Others have the rest', 'Every room left has someone in it.'] : to === undefined ? ['All measured', unsent ? 'Send it to the laptop.' : 'The laptop has everything.']
      : [started ? esc(roomName(to)) : `${esc(roomName(to))} is next`, started ? `${plural(c.shotsToAsk(state, to, results).length, 'reading')} left here.` : !to ? 'Before you go in.' : mid.length ? `Through ${mid.map(x => esc(roomName(x))).join(', then ')}.` : way ? `Through the door from ${esc(roomName(here))}.` : 'Start here.'];
    const fix = all.find(r => !blocked(r) && recheck(r, results).length), n = fix !== undefined && recheck(fix, results).length;
    return top('', big, small, `<span class="code">${left ? `${left} left` : 'Done'}</span>`)
      + `<div class="pbar" role="img" aria-label="${all.filter(r => !c.shotsToAsk(state, r, results).length).length} of ${all.length} places measured">${all.map(r => { const f = facts(r); return `<i class="${f.lock || f.did && f.left ? 'c' : f.left ? '' : 'd'}"${f.lock ? ` style="background:var(--${f.lock.quiet ? 'quiet' : hue(f.lock.who)})"` : ''}></i>`; }).join('')}</div>`
      + callerCard() + askCard()
      + (taken ? cta('claims', "See who's where") : to === undefined ? cta('done', 'Done, send to laptop') : cta('room', (started ? 'Keep going' : to ? `Go to ${esc(roomName(to))}` : 'Go outside') + ICON.go, '', `data-id="${esc(to || '')}"`))
      + `<div id="below">${crew() ? (([a, b, hot]) => card(`<span class="stack">${mineAv(30)}${team.others().slice(0, 2).map(p => av(p.name, p.ago > t.STALE ? 'quiet' : hue(p.who), 30)).join('')}</span>`, a, b, btn('sync', 'Sync', hot ? 'pillb main' : 'pillb')))(syncWords()) : ''}
        ${n ? card(bang, esc(roomName(fix)), `${plural(n, 'number')} to recheck`, btn('list', 'Go', 'pillb', `data-room="${esc(fix || '')}"`)) : ''}
        ${crew() ? `<p class="under">${team.rooms().length} of ${t.MOST} rooms claimed. ${team.up ? full() ? 'Sync or let go of one to claim another.' : 'Losing signal soon? Claim the next few on the Rooms page.' : 'No signal, so no new rooms. The ones you have stay yours.'}</p>` : ''}
        <div class="list">${all.map(roomRow).join('')}</div>
        ${links(to === undefined && !taken ? '' : link('laptop', `Send to laptop${unsent && !crew() ? ` (${unsent} not confirmed)` : ''}`), HOST ? link('share', crew() ? `People (${team.others().length + 1})` : 'Share') : '', link('settings', 'Settings'))}</div>`;
  },

  // One room: where to start, how far along you are, or that it's done.
  room() {
    const r = ui.room || null, f = facts(r), { results, left: n, lock } = f, all = shown(r, results), code = `${roomNo(r)} · ${statusOf(f)}`, name = esc(roomName(r)), x = shut('floor', 'Back to the floor');
    if (lock) return lockedRoom(r, lock, f, all);
    const more = link('list', 'All readings', 'data-room=""'), drop = crew() && mine(r) && n ? link('letgo', 'Let go') : '', keep = crew() && mine(r), steps = bar(all, results, asks(r, results)[0], r);
    if (!n) {
      const bad = r ? c.troubles(state, r, results) : [], low = recheck(r, results).length, to = next(r), skips = all.filter(m => results[m].value_in == null).length;
      const text = bad.length ? (bad[0].kind === 'leaning' ? `Corners look ${c.fmt(bad[0].gap)} out of square.` : `Walls are ${c.fmt(bad[0].gap)} apart.`) : skips ? `${plural(all.length - skips, 'reading')} taken, ${skips} skipped.` : r ? `All ${all.length} readings in. Walls add up.` : `${plural(all.length, 'reading')} in.`;
      return top(code, bad.length ? 'Check the walls' : `${name} done`, text, x) + steps + callerCard()
        + (bad.length || low ? card(bang, bad.length ? (bad[0].kind === 'leaning' ? 'Could be real in an old house' : "Walls don't add up") : plural(low, 'number') + ' to recheck', bad.length ? why(bad[0]) : Object.keys(c.clashes(state)).some(m => all.includes(m)) ? 'Two people got different numbers.' : 'Rated low, or far from the drawing.', btn('list', 'Fix', 'pillb', `data-room="${esc(r || '')}"`), 'warn') : '')
        + (to !== undefined ? card(`<span class="n">${roomNo(to)}</span>`, `Next: ${esc(roomName(to))}, ${plural(c.shotsToAsk(state, to, results).length, 'reading')}`, `${team?.has_room(to) ? 'Yours already. ' : ''}${esc(wayText(r, to))}`)
          + (keep ? cta('syncnext', `Sync and go ${to ? `to ${esc(roomName(to))}` : 'outside'}`) + cta('nextroom', `Go ${to ? `to ${esc(roomName(to))}` : 'outside'}, sync later`, 'ghost next') : cta('nextroom', `Go to ${esc(to ? roomName(to) : 'the outside')}` + ICON.go))
          : keep ? cta('sync', 'Sync') + cta('floor', 'See the floor', 'ghost next') : cta('floor', 'See the floor'))
        + links(more, link('laptop', 'Send to laptop'));
    }
    const foot = team && !mine(r) ? '<p class="under">Claiming needs signal once. After that it stays yours offline.</p>' : '';
    if (begun(r, results) || (f.did && !r)) return top(code, name, `${f.did} done, ${n} to go.`, x) + steps + callerCard() + askCard() + claimBtn(r, 'Next reading') + foot + links(more, drop);
    if (!r) return top(code, 'Outside first', `${plural(n, 'reading')} along the outside. It saves readings inside.`, x) + steps + claimBtn(null, 'Start') + foot + `<p class="under">Can't get to it? Skip it and the app asks for other readings.</p>` + links(more, drop);
    const e = w.entry(state, r), extra = c.shotCount(state, r, results)[1];
    return top(code, name, `Start at A, ${e ? 'on your left as you walk in' : 'the corner marked on the plan'}. ${plural(n, 'reading')}${e ? ', ending back at this door' : ''}.`, x) + steps + callerCard()
      + claimBtn(r, "I'm at A") + foot + `<p class="under">Keep the wall on your left. Measure above the baseboard.${extra ? ` Up to ${extra} more readings if something looks off.` : ''}</p>` + links(w.doors(state, r).length > 1 ? link('door', 'I came in another way') : '', more, drop);
  },

  // Every reading in one room.
  list() {
    const results = c.currentResults(state), r = ui.room || null, all = shown(r, results), bad = r ? c.troubles(state, r, results) : [], l = blocked(r), two = c.clashes(state);
    return top(`${roomNo(r)} · ${all.length} readings`, esc(roomName(r)), l ? `In use by ${esc(l.name)}. You can look, but not measure.` : mine(r) ? 'Tap one to measure or fix it.' : 'Claim this room to measure or fix one.', shut('room', 'Back to the room'))
      + bad.map(b => card(bang, b.kind === 'leaning' ? 'The corners are not square' : "Walls don't add up", why(b), '', 'warn')).join('')
      + `<ul class="list">${all.map(m => shotRow(m, results, r, !!l, two)).join('')}</ul>${mine(r) ? cta('add', '+ Add a reading', 'ghost') : ''}`;
  },
};
// A room someone else is in: look, don't touch.
function lockedRoom(r, l, f, all) {
  const to = next(r), a = team.myAsk(r), can = l.sure && !l.quiet;
  const [big, small, more] = !l.sure ? [`${l.name} had this room`, `Last checked ${ago(l.ago)}. You need a signal to see if it's free.`]
    : l.quiet ? ['Went quiet', `${l.name} was last seen ${ago(l.ago)}. Anything they haven't shared is still on their phone.`, btn('take', claiming !== undefined ? 'Asking' : 'Take over', 'pillb main')]
      : [`${l.name} is measuring here`, !a ? `Seen ${ago(l.ago)}. It opens up when they let go of it, or after an hour with no word.` : a.no ? `${l.name} said not yet, ${ago(team.now() - a.no)}. You'll be told when it's free.` : `You asked ${ago(team.now() - a.at)}. ${l.name} sees it when their app is open with a signal.`];
  return top(`${roomNo(r)} · ${statusOf(f)}`, esc(roomName(r)), 'You can look, but not measure.', shut('floor', 'Back to the floor')) + bar(all, f.results, null, r) + card(lockAv(l, 34), esc(big), esc(small), more)
    + (can ? !a ? cta('askroom', `Ask ${esc(l.name)} to let go`, 'ghost') : a.no && team.now() - a.no > AGAIN ? cta('askroom', 'Ask again', 'ghost') : cta('unask', 'Stop asking', 'ghost') : '')
    + (to === undefined ? cta('floor', 'See the floor', 'next') : cta('nextroom', `Go to ${esc(to ? roomName(to) : 'the outside')}` + ICON.go, 'next')) + links(link('list', 'See the numbers', 'data-room=""'));
}
const TAGS = { drawing_off: ['warn', 'Drawing looks wrong'], kept_miss: ['bad', 'Far off, not re-checked'], picked: ['warn', "Readings didn't agree"], skipped: ['', 'Skipped'] };
function shotRow(id, results, room, look, two) {
  const s = c.getShot(state, id), r = results[id], bits = [], p = room && s.kind !== 'temp' ? w.pose(state, room, id) : {};
  const spot = p.sid ? w.whichWall(state, room, p.sid).replace(/\.$/, '') : '', name = !room || s.kind === 'temp' ? s.label : s.kind === 'wall' ? spot : w.title(state, room, id);
  if (spot && !p.corner && !['wall', 'front'].includes(s.kind)) bits.push(esc(spot));
  if (r) {
    if (TAGS[r.status]) bits.push(`<span class="${TAGS[r.status][0]}">${TAGS[r.status][1]}</span>`);
    if (two[id]) bits.push(`<span class="bad">Two people got different numbers: ${two[id].map(x => `${c.fmt(x.value_in)} ${esc(x.by_name)}`).join(', ')}</span>`);
    if (r.rating) bits.push(`<span class="${r.rating <= 2 ? 'warn' : ''}">Sure ${r.rating} of 5</span>`);
    if (r.by && r.by !== user()?.id && !two[id]) bits.push(`By ${esc(r.by_name)}`);
    if (s.expected_in != null && r.value_in != null) bits.push(`Drawing ${c.fmt(s.expected_in)}`);
  } else if (s.when.length && s.why) bits.push(`Extra: ${esc(s.why)}`);
  return `<li><button type="button" class="li two ${r ? '' : 'todo'}" ${look ? 'disabled' : ''} data-act="open" data-id="${esc(id)}" data-room="${esc(room || '')}"><span><b>${esc(name)}</b>${bits.length ? `<small>${bits.join(' · ')}</small>` : ''}</span><b class="v">${r ? (r.value_in == null ? 'Skipped' : c.fmt(r.value_in)) : 'To do'}</b></button></li>`;
}

/* ---- measuring: the number, how sure you are, and what comes next ---- */
function paintMeasure() {
  const id = ui.shot, r = ui.room || null, s = c.getShot(state, id), results = c.currentResults(state), all = shown(r, results), left = asks(r, results), e = draft(id), was = results[id], rating = ui.screen === 'rate';
  const after = left.filter(m => m !== id), nxt = after.find(m => all.indexOf(m) > all.indexOf(id)) || after[0], v = rating && c.readEntry(entryOf(e)).value;
  fill($('mH'), top(`${esc(roomName(r))} ${roomNo(r)} · ${left.length} left`, esc(w.title(state, r, id)) + (e.tries.length ? `<em>${['', '2nd', '3rd'][e.tries.length] || `${e.tries.length + 1}th`} time</em>` : ''), esc(w.tip(state, r, id)), shut('leave', 'Stop measuring')));
  fill($('mB'), bar(all, results, id, r));
  const ro = $('ro'), blank = x => x == null || x === '';
  if (rating) {
    const n = Math.round(v * 16), ft = Math.floor(n / 192), inch = Math.floor(n % 192 / 16), f = n % 16;
    ro.className = 'readout'; fill(ro, btn('fixnum', `${ft ? `${ft}<span class="u">ft</span>` : ''}${inch || !f ? inch : ''}<span class="u">${f ? FRACTIONS[f] + ' ' : ''}in</span>`, '', `aria-label="${esc(c.fmt(v))}. Tap to fix the number"`) + '<small>Tap to fix</small>');
  } else {
    const part = (k, x, unit, name) => btn('part', `${blank(x) ? (unit ? '--' : '') : esc(x)}${unit ? `<span class="u">${unit}</span>` : ''}`, `${k === 'six' ? 'u6 ' : ''}${e.step === k ? 'on' : ''} ${blank(x) ? 'none' : ''}`, `data-k="${k}" aria-label="${name}, ${blank(x) ? 'empty' : esc(x)}"`);
    ro.className = 'readout typing';
    fill(ro, part('ft', e.ft, 'ft', 'Feet') + part('inch', e.inch, 'in', 'Inches') + part('six', e.six == null ? null : e.six ? FRACTIONS[e.six] : '0', '', 'Fraction') + btn('del', ICON.del, 'del', 'aria-label="Delete"'));
  }
  $('vMeasure').classList.toggle('rating', rating);
  if (rating) return rate(id, r, s, e, v);
  const last = e.tries.length && e.tries[e.tries.length - 1].value, note = ui.err ? `<span class="bad" id="err" role="alert">${esc(ui.err)}</span>` : e.tries.length ? `You read ${c.fmt(last)}` : was ? `You saved ${was.value_in == null ? 'no number' : c.fmt(was.value_in)}` : s.expected_in != null ? `Drawing says ${c.fmt(s.expected_in)}` : '';
  fill($('mSay'), `<div class="exp"><b>${{ ft: 'Feet', inch: 'Inches', six: 'Fraction' }[e.step]}</b><span>${note}</span></div>`);
  fill($('mPad'), e.step === 'ft' ? `<div class="keys k3">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => btn('key', n, '', `data-k="${n}"`)).join('')}${btn('short', 'Under 1 ft', 'u')}${btn('key', 0, '', 'data-k="0"')}${btn('feet', 'ft' + ICON.go, 'go', 'aria-label="Feet done"')}</div>`
    : e.step === 'inch' ? `<div class="keys">${Array.from({ length: 12 }, (_, n) => btn('inch', n, e.inch === n ? 'on' : '', `data-n="${n}"`)).join('')}</div>`
      : `<div class="keys fr">${FRACTIONS.map((f, n) => btn('six', f, `${n % 4 ? (n % 2 ? 'f3' : 'f2') : ''} ${e.six === n ? 'on' : ''}`, `data-n="${n}"`)).join('')}</div>`);
  fill($('mFoot'), `<p class="then">Then: ${esc(w.thenText(state, r, id, nxt))}</p>` + links(link('back', 'Last'), was && !e.tries.length ? link('onward', 'Keep it, go on') : '', link('skip', "Can't measure"), state.uid === SAMPLE && s.expected_in != null ? link('demo', 'Demo laser') : ''));
}
// How sure are you? Nothing moves on until you pick a number and one of the two buttons.
function rate(id, r, s, e, v) {
  const exp = s.expected_in, j = judge(id, e), picks = [...e.tries, { value: v }], use = e.use ?? picks.length - 1, off = Math.abs(v - exp);
  const twin = j.accept && e.tries.length && e.tries.some(x => Math.abs(x.value - v) <= c.setting(state, 'match_in') + 1e-9);
  const box = (cls, big, small, more = '') => `<div class="verdict solid ${cls}" role="status">${cls === 'bad' ? ICON.warn : cls === 'ok' ? ICON.check : ''}${big}</div><p class="under">${small}</p>${more}`;
  fill($('mSay'), j.ask === 'again' ? box('bad', `${c.fmt(off)} ${v > exp ? 'more' : 'less'} than the drawing`, `Drawing says ${c.fmt(exp)}. Measure once more. Same number again means the drawing is wrong.`)
    : j.ask === 'pick' ? box('bad', "Your readings don't agree", 'Measure again, or pick the one to keep:', `<div class="miniseg picks">${picks.map((x, i) => btn('use', c.fmt(x.value), '', `data-i="${i}" aria-pressed="${i === use}"`)).join('')}</div>`)
      : twin ? box('ok', 'Same number twice', `${Math.abs(j.accept.value - v) > 1 / 64 ? `Saves ${c.fmt(j.accept.value)}, halfway between. ` : ''}${j.accept.status === 'drawing_off' ? `The drawing says ${c.fmt(exp)}, so it's probably wrong here.` : ''}`)
        : exp == null ? box('', 'Nothing to compare it with', 'The drawing has no number here.') : box('ok', off < 1 / 32 ? 'Matches the drawing' : `Within ${c.fmt(off)} of the drawing`, `Drawing says ${c.fmt(exp)}`));
  fill($('mPad'), `<p class="how ${ui.err ? 'bad' : ''}" id="how" role="${ui.err ? 'alert' : 'note'}">${esc(ui.err || 'How sure are you?')}</p><div class="five" role="group" aria-labelledby="how">${[1, 2, 3, 4, 5].map(n => btn('rate', n, '', `data-n="${n}" aria-pressed="${e.rating === n}"`)).join('')}</div><div class="ends"><span>A guess</span><span>Nailed it</span></div>`);
  const save = q => tick(cta('next', j.ask ? `Keep ${c.fmt(picks[use].value)}` : 'Save', `${q} ${e.rating ? '' : 'wait'}`)), again = q => cta('again', 'Measure again', `${q} ${j.ask && !e.rating ? 'wait' : ''}`);
  fill($('mFoot'), `<div class="row2">${j.ask ? save('ghost') + again('') : again('ghost') + save('')}</div>`);
}

/* ================= the plan ================= */
let house = null, houseKey = '', aimed = '';
const made = new Map();  // labels already on the plan, so they move instead of blinking
function label(key, cls, html, spec) {
  let l = made.get(key);
  if (!l) { l = { el: document.createElement('div') }; made.set(key, l); }
  if (l.el.className !== cls) l.el.className = cls;
  fill(l.el, html);
  for (const k of ['dir', 'shift', 'by', 'apart', 'keep', 'room', 'must', 'dim']) delete l[k];
  return Object.assign(l, { pri: 1 }, spec);
}
const still = () => read(KEY + 'still') === true;  // Settings: keep the plan still instead of turning it to face the wall
const CLOSE = ['opening', 'offset', 'thickness', 'ext_thickness'];
function paintPlan() {
  const results = c.currentResults(state), key = [state.uid, state.version, Object.keys(results).filter(m => state.shots[m]?.kind === 'ext_thickness').map(m => results[m].value_in)].join();
  if (key !== houseKey) { houseKey = key; house = h.geometry(state); g.drawing(h.under(house), h.over(state, house)); $('fills')._html = $('unm')._html = $('ov')._html = undefined; }
  const at = ui.screen, r = at === 'floor' ? undefined : ui.room || null, shot = measuring() && ui.shot, order = w.floorOrder(state), s = shot && c.getShot(state, shot), p = shot && w.pose(state, r, shot);
  const [x0, y0, x1, y1] = house.box, all = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], outline = r ? house.rooms[r] : all, left = r !== undefined ? asks(r, results) : [], fresh = r && !begun(r, results), entry = r && w.entry(state, r);

  // ---- where the camera goes ----
  let up = [0, 1], pts = all, most = 34, pad = [52, 30];
  if (r !== undefined && !shot) { pts = outline; pad = [50, 44]; if (r && !still()) up = fresh && entry ? w.outward(state, entry.seg).map(x => -x) : left.length ? w.pose(state, r, left[0]).up : up; }
  if (shot) {
    if (!still()) up = p.up;
    pts = s.kind === 'through' ? s.rooms.flatMap(x => house.rooms[x]) : outline; pad = [58, 24];
    if (r && CLOSE.includes(s.kind) && p.a) {  // fly into the opening: the wall is drawn cut open
      const o = p.up, side = state.openings[s.opening].sides.find(x => x.room === r), ends = ['thickness', 'ext_thickness'].includes(s.kind) ? [p.a, p.b] : [p.a, p.b, w.at(state, side.a), w.at(state, side.b)], more = s.kind.endsWith('thickness') ? 20 : 10, d = [o[1], -o[0]];
      pts = ends.flatMap(q => [[more, 10], [-more, 10], [0, -16]].map(([i, k]) => [q[0] + d[0] * i + o[0] * k, q[1] + d[1] * i + o[1] * k])); most = 150; pad[0] = 80;
    }
    const a = (ui.turn || 0) % 4 * Math.PI / 2; up = [up[0] * Math.cos(a) - up[1] * Math.sin(a), up[0] * Math.sin(a) + up[1] * Math.cos(a)];
  }
  up = up.map(x => +x.toFixed(4));
  const aim = [state.uid, at === 'rate' ? 'shot' : at, r, shot, up, most].join();
  if (aim !== aimed) { aimed = aim; g.show({ pts, up, most, pad }); }
  $('turn').hidden = !shot; $('fabs').classList.toggle('one', !!shot);
  const px = g.inch();  // inches per dot on the glass, so lines and gaps look the same size at any zoom

  // ---- rooms ----
  fill($('fills'), order.map(x => { const l = blocked(x), own = team?.has_room(x), q = l ? [l.quiet ? 'quiet' : hue(l.who), .14] : x === r ? ['acc', own || !crew() ? .13 : .08] : own ? ['acc', .1] : null; return q ? `<path fill="var(--${q[0]})" fill-opacity="${q[1]}" d="${h.poly(house.rooms[x])}"/>` : ''; }).join(''));
  fill($('unm'), at === 'floor' ? order.filter(x => !begun(x, results) && c.shotsToAsk(state, x, results).length).map(x => `<path class="thin" stroke-dasharray="5 4" d="${h.poly(h.inset(house.rooms[x], Math.min(4, 5 * px)))}"/>`).join('') : '');
  g.labels('rooms', order.map(x => {
    const f = facts(x), name = esc(roomName(x)), xs = house.rooms[x].map(q => q[0]), slim = (Math.max(...xs) - Math.min(...xs)) / px < 84, who = f.lock ? `<span class="who">${lockAv(f.lock)}${slim ? '' : `<span>${f.lock.quiet ? 'Went quiet' : 'Measuring'}</span>`}</span>` : f.own ? `<span class="who">${mineAv(22)}${slim ? '' : '<span>You</span>'}</span>` : '';
    const l = label('r' + x, 'tag' + (f.left ? '' : ' done'), `<span class="nm">${name}</span><span class="no">${roomNo(x)}</span>${who}`, { p: h.spot(state, x), pri: x === r ? 6 : 3, dim: shot ? (x === r ? .5 : .25) : 1 });
    for (const [k, v] of [['role', 'button'], ['data-act', 'room'], ['data-id', x], ['aria-label', `${roomName(x)} ${roomNo(x)}, ${statusOf(f).replace(/&#\d+;/g, '')}, ${f.did} of ${f.all} readings`]]) l.el.setAttribute(k, v);
    return l;
  }));

  // ---- lines and numbers laid over the drawing ----
  let o = ''; const tags = [];
  const move = (q, d, k) => [q[0] + d[0] * k, q[1] + d[1] * k], M = (a, b) => `M${a.map(x => x.toFixed(2)).join(' ')}L${b.map(x => x.toFixed(2)).join(' ')}`;
  const pin = (k, q, dir, apart) => tags.push(label('p' + k, 'pin', k, { p: q, shift: dir, by: 5, apart, pri: 20, must: true, keep: true }));
  const inward = (m, a, b) => { const q = w.pose(state, r, m), sh = c.getShot(state, m); return ['wall', 'opening', 'offset'].includes(sh.kind) && r ? q.up.map(x => -x) : !r ? q.up.map(x => -x) : [0, 0]; };
  function dim(m, cls, text, cur) {  // a dimension the way a drafter draws one: lines out from both ends, a slash at each, the number in the middle
    const q = w.pose(state, r, m); if (!q.a || h.dist(q.a, q.b) < .5) return;
    const n = inward(m), k = (cur ? 26 : 18) * px, a = move(q.a, n, k), b = move(q.b, n, k), u = h.unit(a, b), z = 4 * px, slash = e => M([e[0] - (u[0] - u[1]) * z, e[1] - (u[1] + u[0]) * z], [e[0] + (u[0] - u[1]) * z, e[1] + (u[1] + u[0]) * z]), color = { miss: 'red', cur: 'acc', ok: 'ink', todo: 'thin' }[cls];
    o += `<g stroke="var(--${color})" fill="none">${n[0] || n[1] ? `<path opacity=".7" d="${M(q.a, move(a, n, 4 * px))}${M(q.b, move(b, n, 4 * px))}"/>` : ''}<path stroke-width="${cur ? 1.8 : 1}" d="${M(a, b)}"/><path stroke-width="${cur ? 2.4 : 1.6}" d="${slash(a)}${slash(b)}"/></g>`;
    const tight = cur && h.dist(a, b) < 120 * px;  // a wall's thickness: the number goes beside the line, not on it
    const l = label('d' + m, 'dim ' + cls, `<span>${text}</span>`, { p: h.mix(a, b, .5), ...(tight ? { shift: [u[1], -u[0]], by: 20 } : { dir: [b[0] - a[0], b[1] - a[1]] }), pri: cur ? 15 : cls === 'miss' ? 12 : 8, room: cur ? 0 : h.dist(a, b), must: !!cur });
    l.el.setAttribute('role', 'img'); l.el.setAttribute('aria-label', `${w.title(state, r, m)}: ${l.el.textContent}`);
    tags.push(l); return { a, b, q };
  }
  if (r !== undefined) {
    const two = c.clashes(state), wrong = new Set([...wrongWalls(r, results), ...recheck(r, results, two)]);
    for (const m of shown(r, results)) {
      const sh = c.getShot(state, m), res = results[m];
      if (m === shot || !sh.line || (r && !['wall', 'front'].includes(sh.kind) && !wrong.has(m))) continue;
      if (shot && (r && CLOSE.includes(s.kind) || !res)) continue;
      const bad = wrong.has(m), q = w.pose(state, r, m);
      if (bad && q.a) o += h.cloud(q.a, q.b);
      if (res && res.value_in == null) continue;
      dim(m, bad ? 'miss' : res ? 'ok' : 'todo', two[m] ? two[m].map(x => `${esc(initials(x.by_name))} ${c.fmt(x.value_in)}`).join(' · ') : res ? c.fmt(res.value_in) : c.fmt(sh.expected_in ?? 0));
    }
    if (shot && p.a) {
      const e = draft(shot), v = at === 'rate' ? c.readEntry(entryOf(e)).value : null, miss = v != null && judge(shot, e).ask;
      if (miss) o += h.cloud(p.a, p.b);
      const d = dim(shot, miss ? 'miss' : 'cur', v != null ? c.fmt(v) : s.expected_in != null ? c.fmt(s.expected_in) : '?', true);
      if (s.kind === 'wall' && r) o += `<path class="now" d="${h.wallLine(state, s.seg)}"/>`;
      if (d) { pin('A', d.a, h.unit(d.b, d.a), d.b); pin('B', d.b, h.unit(d.a, d.b), d.a); }
    } else if (at === 'room' && r && left.length && !blocked(r)) {
      if (fresh) {
        const wk = h.walkPath(state, r); o += h.trail(wk.path, px); pin('A', wk.path[0], [0, 0]);
        if (entry) tags.push(label('door', 'note', 'You come in here', { p: h.doorMid(state, entry.id), shift: w.outward(state, entry.seg), by: 12, pri: 14, must: true, keep: true }));
      } else { const n = w.pose(state, r, left[0]), sh = c.getShot(state, left[0]); if (sh.kind === 'wall') o += `<path class="now" d="${h.wallLine(state, sh.seg)}"/>`; if (n.a) pin('A', n.a, n.up, n.b); }
    } else if (at === 'room' && r && !left.length) {
      const to = next(r), way = to && w.path(state, r, to);
      if (way?.length) { o += h.trail(h.wayTo(state, r, way), px); tags.push(label('door', 'note', `To ${esc(roomName(to))}`, { p: h.doorMid(state, way[0]), shift: w.outward(state, state.openings[way[0]].sides.find(x => x.room === r).seg), by: 12, pri: 14, must: true, keep: true })); }
    }
  } else {
    const to = target(), here = state.at in state.rooms ? state.at : null, way = here && to && to !== here && w.path(state, here, to);
    if (way?.length) o += h.trail(h.wayTo(state, here, way), px);
    if (here) { const q = way?.length ? h.wayTo(state, here, way)[0] : move(h.spot(state, here), [0, -1], 34 * px); o += `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="${(10 * px).toFixed(2)}" fill="var(--acc)" opacity=".2"/><circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="${(5 * px).toFixed(2)}" fill="var(--acc)" stroke="var(--paper)" stroke-width="2"/>`; }
  }
  fill($('ov'), o); g.labels('dims', tags);
  const close = shot && r && CLOSE.includes(s.kind) && p.a;
  $('mini').hidden = !close; if (close) fill($('mini'), h.mini(state, house, r, p.a, p.b, up));
  for (const [k, l] of made) if (!l.el.isConnected && made.size > 200) made.delete(k);
}
g.onTap(p => {
  const r = w.floorOrder(state).find(x => h.inside(state, x, p));
  if (r) { if (!(measuring() && r === ui.room)) actions.room({ id: r }); } else if (ui.screen === 'room') actions.floor({});
});

/* ================= the Rooms page ================= */
// Take or drop a room without going in.
function rowBtn(r, left) {
  const at = `data-room="${esc(r || '')}" aria-label="`, name = esc(roomName(r));
  if (!crew()) return '';
  if (team.has_room(r)) return btn('letgo', 'Let go', 'pillb', `${at}Let go of ${name}"`);
  if (blocked(r) || !left) return '';
  return claiming === r ? btn('no', spin, 'pillb', 'disabled') : team.up && !full() || team.kept(r) ? btn('hold', 'Claim', 'pillb', `${at}Claim ${name}"`) : '';
}
function paintRooms() {
  const all = places(), done = all.filter(r => !c.shotsToAsk(state, r).length).length, own = team?.rooms() || [], where = l => (l.length ? and(l.map(x => esc(roomName(x)))) : 'No room');
  const person = (a, name, small, live) => `<div class="person">${a}<b>${esc(name)}</b><small>${live ? '<span class="live"></span>' : ''}${small}</small></div>`;
  fill($('rooms'), `<h2>Rooms</h2><p class="sub">${esc(state.name)} · ${done} of ${all.length} measured</p>
    ${crew() ? `<div class="people">${person(mineAv(28), 'You', where(own), team.up)}${team.others().map(p => person(av(p.name, p.ago > t.STALE ? 'quiet' : hue(p.who), 28), p.name, `${where(p.rooms)}, ${p.ago > t.STALE ? 'went quiet' : ago(p.ago)}`, p.ago < 4 * 60000)).join('')}</div>` : ''}
    ${HOST ? `<div class="shr">${cta('share', crew() ? 'Add someone' : 'Share this floor', 'ghost')}</div>` : ''}
    ${crew() ? `<div class="shr">${card(`<span class="n">${own.length}/${t.MOST}</span>`, `${own.length} of ${t.MOST} rooms claimed`, team.up ? full() ? "That's the most. Sync or let go of one to claim another." : 'Losing signal soon? Claim the next few rooms before you go.' : 'No signal, so no new rooms. The ones you have stay yours.')}</div>` : ''}
    <div class="sched">${all.map(r => { const f = facts(r); return `<div class="r"><button type="button" class="rm" data-act="room" data-id="${esc(r || '')}"><span class="n">${roomNo(r)}</span><span><b>${esc(roomName(r))}</b><small>${statusOf(f)}${f.left ? ` · ${f.left} left` : ''}${f.fix ? ` · <span class="flagw">${f.fix} to recheck</span>` : ''}</small>${progress(f)}</span></button>${f.lock ? lockAv(f.lock, 28) : rowBtn(r, f.left)}</div>`; }).join('')}</div>
    <div class="titleblock"><div><small>Floor</small><b>${esc(state.name)}</b></div><div><small>File version</small><b>${esc(state.version)}</b></div><div><small>To laptop</small><b>${state.shared ? new Date(state.shared).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'Not sent'}</b></div></div>`);
}

/* ================= the front door ================= */
let shape = new Map();  // small drawings, made once per floor version
function thumbOf(f) {
  const k = f.uid + f.version; if (!shape.has(k)) { try { shape.set(k, h.geometry(f)); } catch { shape.set(k, null); } }
  const results = c.currentResults(f);
  return shape.get(k) ? h.thumb(shape.get(k), r => (c.shotsToAsk(f, r, results).length ? null : ['ink', .2])) : '';
}
function paintDoor() {
  const me = user(), fs = me ? floors() : [];
  $('lpName').hidden = !!me; $('lpName').inert = !!me; $('lpProj').hidden = !me; $('lpProj').inert = !me; $('lbar').hidden = !me; $('join').hidden = !HOST;
  fill($('lpName'), me ? '' : `<span class="code up">AS-BUILT</span><h1 class="ltitle">Who's measuring?</h1><p class="lsub">It shows on the room you are in, and on the numbers you save.</p>
    <div class="namebox"><span class="bigav" id="bigav">?</span><input class="nmin" id="who" maxlength="${NAME_MAX}" placeholder="Your name" aria-label="Your name" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="done"></div><p id="err" class="bad" role="alert"></p>
    <div class="nmfoot"><p class="fine">Saved on this phone. No password. People you share a floor with can see it.</p>${cta('saveuser', 'Continue')}</div>`);
  if (!me) return;
  const ready = { ready: `<p class="ready ok">${ICON.check}Ready to use with no signal</p>`, checking: '<p class="ready">Saving the app for use with no signal</p>', no: `<p class="ready bad">${ICON.warn}Not saved for offline yet. Open this once with a signal.</p>` }[offline];
  fill($('lpProj'), `<div class="lhead"><span class="code">AS-BUILT</span>${btn('people', mineAv(36), 'me', `aria-label="Who's measuring: ${esc(me.name)}"`)}</div><h1 class="ltitle">Projects</h1><p class="lsub">${plural(fs.length, 'floor')} on this phone · measuring as ${esc(me.name)}</p>${ready}
    ${update ? card('', 'A new version is ready', 'Your numbers stay as they are.', btn('update', 'Update now', 'pillb main')) : ''}
    ${HOST ? card('', 'Laptop', linked() ? esc(awake()) : 'Link it once, and floors go back and forth by themselves.', btn('link', linked() ? 'Show' : 'Link', 'pillb')) : ''}
    ${linked() ? Object.entries(desk.saved.offer).filter(([id]) => !read(FLOOR + id)).map(([id, x]) => card('', esc(x.name), 'On your laptop, not on this phone.', btn('fetch', x.want ? 'Getting it' : 'Get it', 'pillb', `data-id="${esc(id)}"`))).join('') : ''}
    <div class="plist">${fs.map(f => {
    const rooms = (c.liveShots(f, null).length ? [null] : []).concat(w.roomIds(f)), results = c.currentResults(f), done = rooms.filter(r => !c.shotsToAsk(f, r, results).length).length, n = c.notSentBack(f).length;
    return `<div class="prow"><button type="button" class="pmain" data-act="floor" data-id="${esc(f.uid)}"><span class="thumb">${thumbOf(f)}</span><span><b>${esc(f.name)}</b><small>${done} of ${rooms.length} measured${(x => x && !x.solo)(read(TEAM + f.uid)) ? ' · shared' : ''}</small>${n ? `<small class="warn">${plural(n, 'reading')} not confirmed by the laptop</small>` : ''}<span class="pp"><i style="width:${Math.round(done / rooms.length * 100)}%"></i></span></span></button>${btn('more', ICON.dots, 'dots', `data-id="${esc(f.uid)}" aria-label="More for ${esc(f.name)}"`)}</div>`;
  }).join('')}
    ${fs.length ? '' : `<div class="empty"><svg width="150" height="118" viewBox="0 0 150 118" fill="none" aria-hidden="true"><path d="M10 10H112V92H10Z" stroke="var(--ink2)" stroke-width="1.5" stroke-dasharray="5 5"/><path d="M10 104H43M79 104H112M10 97v11M112 97v11" stroke="var(--acc)" stroke-width="1.2"/><path d="M6 108l8-8M108 108l8-8" stroke="var(--acc)" stroke-width="1.6"/><text x="61" y="108" text-anchor="middle" style="font:500 12px var(--mono)" fill="var(--acc)">?'-?"</text></svg><h2>No floors on this phone yet</h2><p>Link your laptop, open the file it made, or join a teammate's floor with the code on their phone.</p></div>`}
    ${fs.some(f => f.uid === SAMPLE) ? '' : link('sample', 'Try the sample floor')}</div>`);
}

/* ================= pop-ups ================= */
const head = (code, title, text = '') => top(code, title, text, shut('x'));
const field = (label, id, value, more = '') => `<label class="fld"><span>${label}</span><input type="text" id="${id}" autocomplete="off" spellcheck="false" value="${esc(value)}" ${more}></label><p id="err" class="bad" role="alert">${esc(pop.err || '')}</p>`;
const row = (face, big, small, more = '') => `<li class="li"><span class="n">${face}</span><span><b>${big}</b><small>${small}</small></span>${more || '<span></span>'}</li>`;
const pops = {
  // Who's holding this phone. Typing a name is all it takes.
  people() {
    const p = people();
    return head('This phone', "Who's measuring?", 'Tap a name to switch.') + `<div class="list">${p.list.map(x => `<div class="r2"><button type="button" class="li" data-act="pick" data-id="${esc(x.id)}" aria-pressed="${x.id === p.now}">${av(x.name, x.id === p.now ? 'acc' : 'quiet', 34)}<span><b>${esc(x.name)}</b><small>${x.id === p.now ? 'Measuring now' : 'Tap to switch'}</small></span>${x.id === p.now ? `<span class="chk">${ICON.check}</span>` : '<span></span>'}</button>${btn('rename', 'Rename', 'link', `data-id="${esc(x.id)}" aria-label="Rename ${esc(x.name)}"`)}</div>`).join('')}</div>` + cta('adduser', 'Add a person', 'ghost');
  },
  user() { const p = people().list.find(x => x.id === pop.edit); return head('This phone', p ? 'Change name' : 'Add a person') + field('Name', 'who', pop.typed ?? p?.name ?? '', `maxlength="${NAME_MAX}" autocapitalize="words" enterkeyhint="done"`) + cta('saveuser', 'Save'); },

  // Six characters from the other phone, or the full code.
  join() {
    const step = pop.step, looking = team && !team.state, none = looking && team.up && pop.asked && Date.now() - pop.asked > 6000;
    if (step === 'waiting') return head('Join a floor', 'Same number on both phones?', 'If it matches, they tap Let in.') + `<div class="bigcode">${pop.number}</div><div class="verdict">${spin}Waiting for them</div>`;
    const status = none ? `<div class="verdict bad">${ICON.warn}No floor for that code yet. Check it, and that the other phone has a signal.</div>` : looking ? `<div class="verdict">${spin}${team.up ? 'Getting the floor' : 'Waiting for a signal'}</div>` : step === 'looking' ? `<div class="verdict">${spin}Finding the job</div>` : step === 'ringing' ? `<div class="verdict">${spin}Found it. Their phone needs the app open.</div>` : step === 'no' ? `<div class="verdict bad">${ICON.warn}${NO[pop.why]}</div>` : '<div class="verdict"></div>';
    if (pop.long) return head('Join a floor', 'Enter the full code', 'Paste the 25 letters and numbers they sent you.') + field('Code', 'code', pop.typed || '', 'autocapitalize="characters" enterkeyhint="go"') + status + cta('joingo', 'Join') + links(link('shortcode', 'Use a short code'));
    return head('Join a floor', 'Enter the short code', 'On the other phone: Share, then Make a short code.') + `<div class="codebox"><input id="short" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" aria-label="Short code, 6 letters and numbers" value="${esc(pop.typed || '')}"><div class="cells" id="cells" aria-hidden="true">${cells(pop.typed || '')}</div></div>${status}` + links(link('longcode', 'I have the full code'));
  },

  // Link this phone to the laptop, once. Works with no floor open, since new floors come from there.
  link() {
    if (linked()) return head('Your laptop', desk.up ? 'Linked' : 'No signal', desk.up ? `${esc(awake())}.` : 'Still linked. It catches up later.') + '<p class="body">New floors from the laptop show up on this phone by themselves. Finished floors go back when you tap Done.</p>'
      + (pop.code ? `<p class="longcode body">${esc(desk.saved.code)}</p>` : '') + '<p class="under">The link code is for another phone, or a new laptop. It opens every floor you put online, so treat it like a password.</p>' + cta('showcode', pop.code ? 'Hide the link code' : 'Show the link code', 'ghost') + cta('x', 'Done', 'next') + links(link('unlink', 'Unlink this phone'));
    const looking = desk && !desk.closed, none = looking && desk.up && Date.now() - pop.asked > 6000;
    return head('Your laptop', 'Link your laptop', 'Once for this phone.') + field('Link code', 'deskcode', pop.typed || '', 'autocapitalize="characters" enterkeyhint="go"')
      + (none ? `<div class="verdict bad">${ICON.warn}No laptop has that code. Check it, and that As-Built Helper says Running.</div>` : looking ? `<div class="verdict">${spin}${desk.up ? 'Looking for your laptop' : 'Waiting for a signal'}</div>` : '<p class="under">On the laptop, double-click As-Built Helper. The code is under Phones. To read it off the screen, press and hold the box and pick Scan Text.</p>') + cta('linkgo', 'Link');
  },

  // This floor and the laptop: send it, and see that it got there.
  laptop() {
    const file = links(link('send', 'Send a file instead')), a = desk?.saved.asks[state.uid], n = Object.keys(state.results).length, left = c.notSentBack(state).length, name = esc(state.name);
    if (!linked()) return head(name, 'Send to laptop', 'By itself, with no files to move.') + "<p class=\"body\">Link this phone to your laptop once. After that, one tap sends a floor. The laptop can be off. It gets the numbers when it wakes up.</p><p class=\"body\">The floor is scrambled before it leaves this phone. Only your laptop and people with the floor's code can read it.</p>" + cta('link', 'Link your laptop') + cta('send', 'Send a file instead', 'ghost next');
    const others = crew() ? team.others().filter(p => p.rooms.length).map(p => row(av(p.name, p.ago > t.STALE ? 'quiet' : hue(p.who), 30), esc(`${p.name} still has ${and(p.rooms.map(r => roomName(r)))}`), 'Numbers they have not shared yet come with your next send.')).join('') : '';
    if (!a || (a.got && left)) return head(name, 'Send to laptop', a ? `${plural(left, 'number')} since the last time.` : `${plural(n, 'number')} measured.`)
      + `<ul class="list">${row(desk.up ? ICON.check : ICON.warn, desk.up ? `Laptop: ${esc(awake().toLowerCase())}` : 'No signal here', !desk.up ? 'This goes when there is one.' : desk.ago() != null && desk.ago() < AWAKE ? 'It gets this right away.' : 'It gets this when it wakes up.')}${others}</ul>${team ? '' : '<p class="under">This puts the floor on the server, scrambled. To keep it off the internet, send a file instead.</p>'}` + cta('donego', 'Done, send to laptop') + file;
    const waiting = a.sent ? 0 : team?.unsent(), soon = !a.slow && desk.ago() != null && desk.ago() < AWAKE;
    return (a.got ? head(name, 'On your laptop', `Saved ${clockTime(a.got.at)}.`) : a.sent ? head(name, 'On the server', soon ? 'Your laptop is getting it.' : 'Waiting for your laptop.') : head(name, desk.up ? 'Sending' : 'No signal', desk.up ? 'Keep the app open.' : 'Not sent yet. Nothing is lost.'))
      + `<ul class="list">${a.got ? row(a.got.total, a.got.total === 1 ? 'Number saved' : 'Numbers saved', `${a.got.added} new this time. Run abReceive in Rhino.`)
        : a.sent ? row(soon ? spin : ICON.check, soon ? 'Laptop: on now' : `Laptop: last on ${ago(desk.ago() ?? 0)}`, soon ? 'This takes a few seconds.' : 'It gets this when it wakes up. You can close the app.') : row(waiting || n, 'Saved on this phone', 'It goes by itself once the app is open with a signal.')}${others}</ul>`
      + (a.got || a.sent ? '' : cta('deskretry', 'Try again', 'ghost')) + cta('x', 'Done', a.got || a.sent ? '' : 'next') + file;
  },

  // Who else is on this floor, and the code to let someone in.
  share() {
    if (!crew()) return head(esc(state.name), 'Measure together', 'Each person takes a different room.') + `<p class="body">Claim a room and it's locked for everyone else. That needs a signal. After that you can lose it and keep measuring.</p><p class="body">The floor is scrambled before it leaves this phone. Only people you let in can read it.</p>` + cta('sharego', 'Share this floor');
    const list = team.others(), n = team.unsent(), i = invite();
    return head(esc(state.name), list.length ? `${list.length + 1} people` : 'Sharing is on', team.up ? (n ? `Sharing ${plural(n, 'number')}` : 'Everything here is shared.') : n ? `No signal. ${plural(n, 'number')} waiting.` : 'No signal. Nothing is waiting.')
      + (caller ? callerCard() : i ? `<div class="bigcode">${i.code.slice(0, 3)}-${i.code.slice(3)}</div><p class="under">One person, once, within 24 hours. Keep the app open, and you'll see when they knock.</p>` + links(link('dropcode', 'Cancel this code'))
        : cta('invite', making ? spin + 'Making a code' : 'Make a short code', '', making || !team.up ? 'disabled' : '') + (pop.err ? `<p class="under bad" role="alert">${esc(pop.err)}</p>` : `<p class="under">Six characters to read out. You approve who gets in.</p>`))
      + `<ul class="list">${`<li class="li"><span>${mineAv(30)}</span><span><b>${esc(user().name)}</b><small>You${team.rooms().length ? `, with ${esc(and(team.rooms().map(r => roomName(r))))}` : ''}</small></span><span></span></li>`}${list.map(p => `<li class="li"><span>${av(p.name, p.ago > t.STALE ? 'quiet' : hue(p.who), 30)}</span><span><b>${esc(p.name)}</b><small>${p.rooms.length ? `Has ${esc(and(p.rooms.map(r => roomName(r))))}` : 'No room'}, seen ${ago(p.ago)}</small></span><span></span></li>`).join('')}</ul>
      <details${pop.full ? ' open' : ''}><summary>Full code</summary><p class="longcode">${esc(team.saved.code)}</p><p class="under">Anyone with this code can see and add to this floor, for good. Send it only to people you trust.</p>${cta('sendcode', 'Send full code', 'ghost')}</details>` + links(link('stopshare', 'Stop sharing on this phone'));
  },

  // What the last Sync did, or why it hasn't gone through yet.
  sync() {
    const own = team.rooms(), going = team.saved.leaving, n = team.unsent(), r = team.saved.report, name = l => and(l.map(x => esc(roomName(x)))), out = cta('x', 'Done');
    if (going && !team.up) {
      const free = own.filter(x => t.section(x) in going);
      return head(esc(state.name), 'No signal', 'Not synced yet. Nothing is lost.') + `<ul class="list">${row(n, n === 1 ? 'Number waiting' : 'Numbers waiting', 'Saved on this phone.')}${own.length ? row(own.length, `${name(own)} ${own.length > 1 ? 'stay' : 'stays'} yours`, free.length ? `Lets go of ${name(free)} when this goes through.` : 'You can keep measuring there.') : ''}</ul><p class="under">This syncs by itself once there's a signal and the app is open.</p>` + cta('retry', 'Try again', 'ghost') + cta('x', 'Done', 'next');
    }
    if (going || !r) return head(esc(state.name), going ? 'Syncing' : 'Not synced yet', going ? 'Sending your numbers and getting theirs.' : 'Numbers go out by themselves. Sync when you finish a room, to let go of it.') + (going ? `<div class="verdict">${spin}One moment</div>` : cta('sync', 'Sync now')) + (going ? out : '');
    const from = Object.entries(r.news).sort((a, b) => b[1].n - a[1].n), where = x => and([...new Set(x.shots.flatMap(m => { const s = c.getShot(state, m); return s ? s.rooms.length ? s.rooms.slice(0, 1) : [s.room || null] : []; }))].map(x => esc(roomName(x))));
    return head(esc(state.name), 'Synced', `Your numbers are in, ${clockTime(r.at)}.`) + `<ul class="list">${row(r.out, `${r.out === 1 ? 'Number' : 'Numbers'} sent`, r.out ? 'All of yours are on the server.' : 'Nothing new since the last sync.')}
      ${from.map(([who, x]) => row(x.n, `New from ${esc(who || 'before sharing')}`, where(x))).join('')}${r.freed.length ? row(ICON.check, `Let go of ${name(r.freed)}`, `Anyone can claim ${r.freed.length > 1 ? 'them' : 'it'} now.`) : ''}
      ${own.map(x => row(roomNo(x), `Kept ${esc(roomName(x))}`, team.done(x) ? 'Finished. Sync again to let go.' : `${plural(c.shotsToAsk(state, x).length, 'reading')} left.`, btn('letgo', 'Let go', 'pillb', `data-room="${esc(x || '')}"`))).join('')}</ul>` + cta('sync', 'Sync again', 'ghost') + cta('x', 'Done', 'next');
  },
  settings() {
    const opt = (key, list) => [...new Set([...list, c.setting(state, key)])].sort((a, b) => a - b).map(v => `<option value="${v}" ${c.setting(state, key) === v ? 'selected' : ''}>${c.fmt(v)}</option>`).join('');
    const gaps = Object.values(state.results).map(r => r.gap_in).filter(x => x != null && x <= 2).sort((a, b) => a - b), n = c.notSentBack(state).length, sw = (act, on, name) => btn(act, on ? 'On' : 'Off', on ? 'pillb main' : 'pillb', `aria-label="${name}" aria-pressed="${on}"`);
    return head(esc(state.name), 'Settings') + card('', 'Sound', "One for saved, another for a number that looks off. Your phone's silent switch can mute it.", sw('sound', soundOn(), 'Sound')) + card('', 'Turn the plan', 'The wall you face is always at the top.', sw('still', !still(), 'Turn the plan'))
      + (HOST ? card('', 'Laptop', linked() ? `Linked. ${esc(awake())}.` : 'Link it once, and floors go back and forth by themselves.', btn('link', linked() ? 'Show' : 'Link', 'pillb')) : '')
      + `<label class="fld"><span>Two readings match if they're within</span><select id="set-match_in">${opt('match_in', [0.125, 0.25, 0.375, 0.5, 0.75, 1])}</select></label><p class="under">${gaps.length ? `So far you've measured ${plural(gaps.length, 'thing')} more than once. The repeats were typically ${c.fmt(gaps[Math.floor(gaps.length / 2)])} apart.` : 'Loosen this if old plaster keeps giving slightly different numbers.'}</p>
      <label class="fld"><span>Ask me to measure again when I'm off by more than</span><select id="set-miss_in">${opt('miss_in', [0.5, 1, 2, 3, 6])}</select></label><p class="under">Numbers you already saved don't change.</p>
      <p class="under">${n ? `${plural(n, 'reading')} not confirmed by the laptop yet. They stay on this phone either way.` : 'The laptop has everything.'}${state.shared ? ` Last sent ${esc(new Date(state.shared).toLocaleString())}.` : ''} Floor file version ${esc(state.version)}.</p>` + links(link('remove', 'Remove floor'));
  },
  add() { return head(esc(roomName(ui.room)), 'Add a reading', "For something the list missed. You'll place it in the model later.") + field('What are you measuring?', 'newname', pop.typed || '', 'maxlength="80" placeholder="Like: closet depth" enterkeyhint="go"') + cta('addgo', 'Add and measure'); },
  more() { const f = floorOf(pop.id), n = c.notSentBack(f).length; return head('Project', esc(f.name), n ? `${plural(n, 'reading')} not confirmed by the laptop.` : 'The laptop has every reading.') + cta('laptop', 'Send to laptop', '', `data-id="${esc(f.uid)}"`) + cta('remove', 'Remove from this phone', 'ghost next', `data-id="${esc(f.uid)}"`); },
};
const NO = { signal: "Couldn't reach the server. Try again with a signal.", none: "That code isn't right, or it ran out. Ask for a new one.", used: 'That code was already used. Ask for a new one.', refused: "They didn't let this phone in. Ask for a new code.", unsafe: "Something didn't match, so nothing was shared. Ask for a new code." };
const cells = v => [0, 1, 2, -1, 3, 4, 5].map(i => (i < 0 ? '<em></em>' : `<i class="${i === v.length ? 'at' : ''}">${v[i] || ''}</i>`)).join('');
const floorOf = id => (!id ? state : team?.state?.uid === id ? team.state : state?.uid === id ? state : read(FLOOR + id));
const openPop = (name, more = {}) => { pop = { name, ...more }; render(); };
function closePop() {
  if (!pop) return;
  if (pop.name === 'join' && team && !team.state) { team.close(); team = null; }
  pop = null; render();
}
function ask(title, body, label, yes, other, no) { dialog = { title, body, label, yes, other, no }; render(); }

/* ================= getting around ================= */
// Where to go next: finish the room you're in, then the closest one left. undefined when the floor is done.
function target() {
  const has = r => c.shotsToAsk(state, r).length && !blocked(r), all = places();
  if (all.includes(state.at) && has(state.at)) return state.at;
  const own = all.find(r => team?.has_room(r) && has(r));
  if (own !== undefined) return own;
  return all.includes(state.at) ? next(state.at) : all.find(has);
}
function next(r) {
  const p = places(), i = p.indexOf(r), open = [...p.slice(i + 1), ...p.slice(0, i)].filter(x => c.shotsToAsk(state, x).length && !blocked(x)), own = open.find(x => team?.has_room(x));
  return own !== undefined ? own : open[0];  // rooms you already have come first
}
function stops(from, way) { let r = from; return way.map(id => (r = w.doors(state, r).find(x => x.id === id).to)); }  // the rooms you pass through, ending with the one you're going to
function wayText(from, to) {
  if (!to) return 'Back out the front door.';
  if (!from) return 'Go in and start on your left.';
  const way = w.path(state, from, to);
  if (!way) return 'Not joined by a door on the drawing.';
  const mid = stops(from, way).slice(0, -1);
  return mid.length ? `Through ${mid.map(x => roomName(x)).join(', then ')}. Start on your left.` : 'Through this door. Start on your left.';
}
function arrive(room) {  // walking into a room nobody has measured yet: remember which door you came through
  if (!room || !state.rooms[room]) return;
  const results = c.currentResults(state), here = state.at in state.rooms ? state.at : null;
  if (begun(room, results) || !here || here === room) return;
  const way = w.path(state, here, room);
  if (way?.length) { state.entry = { ...state.entry, [room]: way[way.length - 1] }; saveFloor(); }
}

/* ================= entry ================= */
function firstStep(id) { const s = c.getShot(state, id); return ['thickness', 'ext_thickness', 'depth'].includes(s.kind) || (s.expected_in != null && s.expected_in < 10) ? 'inch' : 'ft'; }
const emptyEntry = (id, tries = []) => ({ v: 2, ft: '', inch: null, six: null, step: firstStep(id), rating: null, use: null, tries });
function draft(id) { const e = state.drafts[id]; return e && e.v === 2 ? e : (state.drafts[id] = emptyEntry(id, e?.tries)); }
const entryOf = e => ({ ft: e.ft, inch: e.inch == null ? '' : String(e.inch), six: e.six || 0 });
const judge = (id, e) => c.decide([...e.tries, { value: c.readEntry(entryOf(e)).value, rating: e.rating }], c.getShot(state, id).expected_in, c.setting(state, 'match_in'), c.setting(state, 'miss_in'));
function openShot(id, room, from) {
  if (!mine(room || null)) { if (!blocked(room || null)) say('Claim this room first.'); return go('room', { room }); }
  team?.stay(room || null);
  go('shot', { shot: id, room, from });
}
function onward(id, e) {  // after typing one part, go to the next empty one. When all three are in, rate it
  ui.err = '';
  if (e.inch == null) e.step = 'inch'; else if (e.six == null) e.step = 'six'; else {
    if (c.readEntry(entryOf(e)).value === 0 && c.getShot(state, id).kind !== 'depth') { state.drafts[id] = emptyEntry(id, e.tries); saveFloor(); return fail("That's zero. Type it again."); }
    return landed(id, e);
  }
  saveFloor(); saveUi(); render();
}
function landed(id, e) { e.use = null; saveFloor(); go('rate', { shot: id, from: ui.from }); g.flash(); if (judge(id, e).ask) { play(false); feel('miss'); } }
function advance(id) {
  const room = ui.room || null, left = asks(room);
  if (ui.from === 'list') return go('list');
  if (!left.length) return go('room', { room });
  const all = shown(room), i = all.indexOf(id);
  openShot(left.find(m => all.indexOf(m) > i) || left[0], room, 'room');
}
function accept(id, result, tries, was, added) {
  const room = ui.room || null, before = c.shotsToAsk(state, room), res = c.addResult(state, id, result, tries, user());
  delete state.drafts[id];
  state.at = room;
  if (room && !state.entry?.[room] && w.entry(state, room)) state.entry = { ...state.entry, [room]: w.entry(state, room).id };
  saveFloor();
  const extra = c.shotsToAsk(state, room).filter(m => !before.includes(m)).length;
  undo = { uid: state.uid, shot: id, room, from: ui.from, one: ui.one, res, added, draft: was, screen: result.value == null ? 'shot' : 'rate', until: Date.now() + UNDO_MS,
    text: result.value == null ? 'Skipped' : c.fmt(result.value), note: [result.value == null ? '' : 'saved', extra ? `${plural(extra, 'extra reading')} added` : result.status === 'drawing_off' ? 'drawing is wrong' : ''].filter(Boolean).join(', ') };
  clearTimeout(clock);
  clock = setTimeout(() => { team?.kick(0); if (undo && !undoing()) { undo = null; paintUndo(); } }, UNDO_MS + 30);
  play(true); feel('save');
  advance(id);
}
function fail(text) { if (pop) pop.err = text; else ui.err = text; const e = document.querySelector(`${pop ? '#ms' : '#lpName'} #err`); if (e && (pop || !user())) { e.textContent = text; return; } render(); }
// A laser reading, typed by the laser itself or handed over by a native app: it lands as if you typed it.
onLaser(v => {
  if (!measuring() || pop || dialog || ui.tab || !(v > 0 && v < 6000)) return;
  const e = draft(ui.shot), n = Math.round(v * 16);
  undo = null; Object.assign(e, { ft: String(Math.floor(n / 192)), inch: Math.floor(n % 192 / 16), six: n % 16, step: 'six', rating: null }); ui.err = '';
  if (n) landed(ui.shot, e);
}, (was, cut) => {
  if (!measuring() || pop || dialog || ui.tab) return;
  if (cut && ui.screen === 'shot' && draft(ui.shot).step === 'ft') { draft(ui.shot).ft = ''; saveFloor(); render(); }  // a piece of it may have been taken for typing
  say(cut ? 'Only part of that number came through. Shoot again.' : "Couldn't tell the units. Set the laser to feet and inches.");
});

const actions = {
  no() { const f = dialog?.no; dialog = null; f ? f() : render(); },
  yes() { const f = dialog.yes; dialog = null; f ? f() : render(); },
  x: closePop,
  pill() { openPop(crew()?.state === state ? 'sync' : 'share'); },
  home() { if (team && !team.state) { team.close(); team = null; } state = null; go('home'); },
  floor(x) {
    if (x.id) { state = floorOf(x.id); openTeam(); }
    if (!state) return go('home');
    go('floor');
  },
  room(x) { const room = 'id' in x ? x.id || null : ui.room || null; if (!blocked(room)) arrive(room); go('room', { room }); },
  nextroom() { const room = next(ui.room || null); arrive(room); go('room', { room }); },
  take() { claim(ui.room || null, render); },
  letgo(x) {
    const room = 'room' in x ? x.room || null : ui.room || null, n = c.shotsToAsk(state, room).length;
    undo = null; team.letGo(room); say(`Let go of ${roomName(room)}.${n ? ` ${plural(n, 'reading')} left there.` : ''}`); render();
  },
  hold(x) { claim(x.room || null, () => { say(`${roomName(x.room || null)} is yours`); render(); }); },
  claims() { ui.tab = 'rooms'; saveUi(); render(); },
  tab(x) { ui.tab = x.v === 'rooms' ? 'rooms' : undefined; saveUi(); render(); },
  sync() { sync(); openPop('sync'); },
  syncnext() {
    const was = roomName(ui.room || null), room = next(ui.room || null);
    sync(); arrive(room);
    say(team.up ? `Syncing. Then ${was} is open to others.` : `No signal. ${was} stays yours until it can sync.`);
    go('room', { room });
  },
  askroom() { askFor(ui.room || null); },
  unask() { team.stopAsking(ui.room || null); render(); },
  asked() {
    const q = team.asked()[0], n = q && c.shotsToAsk(state, q.room).length;
    if (q) ask(`${q.name} asks for ${roomName(q.room)}`, n ? `You have ${plural(n, 'reading')} left there. What you measured is kept either way.` : 'You finished it.', 'Sync and let go', () => actions.give(), 'Not yet', () => actions.notyet());
  },
  freed: tellFree,
  notyet() { const q = team.asked()[0]; if (q) team.notYet(q); render(); },
  give() { const q = team.asked()[0]; if (!q) return render(); sync(q.room); if (measuring() && (ui.room || null) === q.room) go('floor'); openPop('sync'); },
  people() { openPop('people'); },
  adduser() { openPop('user', { edit: 'new' }); },
  rename(x) { openPop('user', { edit: x.id }); },
  pick(x) { put(KEY + 'people', { ...people(), now: x.id }); renamed(); closePop(); say('Measuring as ' + user().name); },
  saveuser() {
    const p = people(), typed = document.querySelector(pop ? '#ms #who' : '#lpName #who').value, name = typed.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX), edit = pop?.edit;
    if (!name) return fail('Type a name first.');
    if (p.list.some(x => x.id !== edit && x.name.toLowerCase() === name.toLowerCase())) return fail('That name is already on this phone.');
    const old = p.list.find(x => x.id === edit), id = old ? old.id : c.uid();
    if (old) old.name = name; else { p.list.push({ id, name }); p.now = id; }
    document.activeElement?.blur();
    put(KEY + 'people', p); renamed(); p.list.length > 1 || old ? openPop('people') : render();
  },
  join() { openPop('join'); },
  longcode() { openPop('join', { long: true }); },
  shortcode() { openPop('join'); },
  joingo() {
    const typed = $('code').value, code = t.cleanCode(typed);
    pop.typed = typed;
    if (!code) return fail("That code isn't right. It has 25 letters and numbers.");
    enterJob(code);
  },
  async shortgo() {
    const at = pop, short = at.typed; Object.assign(at, { step: 'looking' }); render();
    const code = await inv.knock(short, user().name, x => { if (pop === at) { Object.assign(at, x); if (x.step === 'no') { at.typed = ''; play(false); feel('miss'); } render(); } }, () => pop !== at);
    if (code && pop === at) enterJob(t.cleanCode(code));
  },
  share() { openPop('share'); },
  sharego() {
    if (team) { team.saved.solo = false; put(TEAM + state.uid, team.saved); return render(); }  // already on the server for the laptop
    const saved = { code: t.newCode() }; put(TEAM + state.uid, saved); team = startTeam(state, saved); render();
  },
  async invite() {
    const at = team; making = true; pop.err = ''; render();
    try { const i = await inv.makeCode(); if (team === at) { i.made = at.now(); put(INVITE + at.state.uid, i); } else inv.tidy(i); } catch (e) { if (pop) { pop.err = e.message === 'No free code' ? "Short codes aren't switched on for this server yet. Send the full code instead." : "Couldn't reach the server. Try again when you have a signal."; pop.full = true; } }
    making = false; rung = 0; render();
  },
  dropcode() { dropInvite(); render(); },
  async letin() {
    const who = caller, i = invite(), at = team; if (!who || !i) return;
    caller = null; render();
    try { if (await inv.letIn(i, who, at.saved.code)) { localStorage.removeItem(INVITE + at.state.uid); feel('claim'); say(`${who.name} is in`); } else { dropInvite(); say('That code ran out. Make a new one.'); } } catch { caller = who; say("Couldn't reach the server. Try again."); }
    render();
  },
  async refuse() { const i = invite(), at = team; caller = null; if (i) { localStorage.removeItem(INVITE + at.state.uid); inv.turnAway(i).catch(() => {}); setTimeout(() => inv.tidy(i), 20000); } say('Not let in. That code is used up.'); render(); },
  async sendcode() {
    const code = team.saved.code;
    try { if (navigator.share) await navigator.share({ text: code }); else { await navigator.clipboard.writeText(code); say('Code copied'); } } catch (e) { if (e.name !== 'AbortError') ask('Your code', code); }
  },
  stopshare() {
    const n = team.unsent();
    ask('Stop sharing on this phone?', `${n ? `${plural(n, 'number')} from this phone ${n === 1 ? "hasn't" : "haven't"} been shared yet. ` : ''}This phone stops getting updates. Your measurements stay here, and what's shared stays with the others.`, 'Stop', () => {
      dropInvite(); const old = team; team = null; old.leave(); localStorage.removeItem(TEAM + state.uid); go('floor');
    });
  },
  door() {
    const r = ui.room, all = w.doors(state, r), i = all.findIndex(x => x.id === w.entry(state, r).id);
    state.entry = { ...state.entry, [r]: all[(i + 1) % all.length].id }; saveFloor(); render();
  },
  list(x) { go('list', { one: true, ...(x.room ? { room: x.room } : 'room' in x && ui.screen !== 'room' ? { room: null } : {}) }); },
  settings() { openPop('settings'); },
  add() { openPop('add'); },
  addgo() {
    const label = $('newname').value.trim();
    if (!label) return fail('Give it a name first.');
    const id = 'T-' + c.uid();
    state.temp_shots[id] = { id, label, room: ui.room || null };
    saveFloor(); openShot(id, ui.room, 'room');
  },
  start() { claim(ui.room || null, () => { const id = asks(ui.room || null)[0]; id ? openShot(id, ui.room, 'room') : render(); }); },
  open(x) { openShot(x.id, x.room || null, 'list'); },
  leave() { if (ui.from === 'list') go('list'); else go('room'); },
  back() { const room = ui.room || null, all = shown(room), i = all.indexOf(ui.shot); if (i > 0) openShot(all[i - 1], room, ui.from); else actions.leave(); },
  onward() { advance(ui.shot); },
  turn() { ui.turn = ((ui.turn || 0) + 1) % 4; saveUi(); render(); },
  key(x) {
    const e = draft(ui.shot);
    undo = null; ui.err = '';
    if (e.ft.length < 3) e.ft = (e.ft === '0' ? '' : e.ft) + x.k;
    saveFloor(); render();
  },
  feet() { const e = draft(ui.shot); if (e.ft === '') return fail('Type the feet first.'); onward(ui.shot, e); },
  short() { const e = draft(ui.shot); undo = null; e.ft = ''; onward(ui.shot, e); },
  inch(x) { const e = draft(ui.shot); undo = null; e.inch = +x.n; onward(ui.shot, e); },
  six(x) { const e = draft(ui.shot); undo = null; e.six = +x.n; onward(ui.shot, e); },
  part(x) { const e = draft(ui.shot); e.step = x.k; undo = null; if (x.k === 'ft') e.ft = ''; ui.err = ''; saveFloor(); render(); },
  del() {
    const e = draft(ui.shot);
    ui.err = '';
    if (e.step === 'six') { e.step = 'inch'; e.six = null; e.inch = null; } else if (e.step === 'inch') { e.step = 'ft'; e.inch = null; } else if (e.ft) e.ft = e.ft.slice(0, -1);
    saveFloor(); render();
  },
  demo() { const v = c.getShot(state, ui.shot).expected_in; window.vellumLaser(Math.max(1, v + (Math.random() < .2 ? 5 : 0) + Math.round((Math.random() - .5) * 8) / 16)); },
  fixnum() { const e = draft(ui.shot); Object.assign(e, { step: 'six', rating: null, use: null }); saveFloor(); go('shot', { shot: ui.shot, from: ui.from }); },
  rate(x) { draft(ui.shot).rating = +x.n; ui.err = ''; saveFloor(); render(); },
  use(x) { draft(ui.shot).use = +x.i; saveFloor(); render(); },
  next() {
    const id = ui.shot, e = draft(id), j = judge(id, e), was = JSON.parse(JSON.stringify(e));
    if (!e.rating) return fail('Tap 1 to 5 first.');
    const r = c.addReading(state, id, c.readEntry(entryOf(e)).value, e.rating, user()), tries = [...e.tries, r];
    accept(id, j.accept || { ...tries[e.use ?? tries.length - 1], status: j.ask === 'again' ? 'kept_miss' : 'picked' }, tries, was, r.id);
  },
  again() {
    const id = ui.shot, e = draft(id);
    if (!e.rating && judge(id, e).ask) return fail('Tap 1 to 5 first.');  // it still counts toward "same number twice"
    const tries = e.rating ? [...e.tries, c.addReading(state, id, c.readEntry(entryOf(e)).value, e.rating, user())] : e.tries;
    state.drafts[id] = emptyEntry(id, tries);
    saveFloor(); go('shot', { shot: id, from: ui.from });
  },
  skip() { const id = ui.shot, e = draft(id); accept(id, { value: null, rating: null, status: 'skipped' }, e.tries, JSON.parse(JSON.stringify(e)), null); },
  undo() {
    if (!undoing()) return render();
    const u = undo; undo = null;
    delete state.results[u.res];
    if (u.added) delete state.readings[u.added];
    state.drafts[u.shot] = u.draft;
    saveFloor(); go(u.screen, { shot: u.shot, room: u.room, from: u.from, one: u.one });
  },
  sound() { put(KEY + 'sound', !soundOn()); wakeSound(); play(true); render(); },
  still() { put(KEY + 'still', !still()); render(); },
  async sample() { try { load(await (await fetch('sample.json')).json()); } catch (e) { ask('The sample would not load', e.message); } },
  // ---- the laptop ----
  laptop(x) { if (x?.id) actions.floor(x); if (HOST) openPop('laptop'); else actions.send({}); },
  done() { if (!HOST) actions.send({}); else if (linked() && team) sendDone(); else openPop('laptop'); },
  donego() { sendDone(); },
  deskretry() { desk.retry(); team?.link?.retry?.(); team?.kick(0); render(); },
  link() { openPop('link', { back: pop?.name }); },
  showcode() { pop.code = !pop.code; render(); },
  linkgo() {
    const typed = $('deskcode').value, code = t.cleanCode(typed);
    pop.typed = typed;
    if (!code) return fail("That code isn't right. It has 25 letters and numbers.");
    document.activeElement?.blur();
    desk?.close(); desk = startDesk({ code }); Object.assign(pop, { err: '', asked: Date.now() });
    setTimeout(() => { if (pop?.name === 'link' && !linked()) refresh(); }, 6100);
    render();
  },
  unlink() { ask('Unlink this phone?', 'Finished floors stop going to the laptop by themselves. Everything on this phone and on the laptop stays.', 'Unlink', () => { desk.close(); desk = null; localStorage.removeItem(DESK); closePop(); }); },
  fetch(x) { desk.want(x.id); render(); },
  async send(x) {
    const f = floorOf(x.id), name = c.fileName(f), file = new File([JSON.stringify(c.toLaptop(f))], name, { type: 'application/json' });
    let sent = false;
    if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); sent = true; } catch (e) { if (e.name === 'AbortError') return; } }
    if (!sent) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    f.shared = Date.now(); put(FLOOR + f.uid, f);
    say(`Sent ${name}. Everything is still on this phone too.`); if (pop?.name === 'more') pop = null;
    render();
  },
  more(x) { openPop('more', { id: x.id }); },
  remove(x) {
    const f = floorOf(x.id), n = c.notSentBack(f).length;
    ask(`Remove ${f.name}?`, n ? `${plural(n, 'reading')} on this phone ${n === 1 ? 'has' : 'have'} not been confirmed by the laptop and would be lost for good.` : 'The laptop has every reading. This only clears it from the phone.', 'Remove', () => {
      if (team?.state?.uid === f.uid) { dropInvite(); const old = team; team = null; old.leave(); }
      for (const k of [TEAM, INVITE, FLOOR]) localStorage.removeItem(k + f.uid);
      actions.home();
    });
  },
  retry() { team.finish(); render(); },
  update() { update.postMessage('update'); },
};
function enterJob(code) {
  document.activeElement?.blur();
  team?.leave();
  team = startTeam(null, { code }); Object.assign(pop, { err: '', step: '', asked: Date.now() });
  setTimeout(() => { if (pop?.name === 'join') refresh(); }, 6100);
  render();
}
function renamed() { if (desk) { desk.me.name = user().name; desk.met = false; desk.kick(0); } if (team) { team.me.name = user().name; team.beat = 0; team.kick(0); } }
function load(msg) {
  c.check(msg);
  const have = floorOf(msg.floor), { state: s, older } = c.openOnPhone(have, msg);
  if (team?.state?.uid === s.uid) { team.state = s; put(FLOOR + s.uid, s); }  // same shared floor, newer file
  state = s; openTeam(); saveFloor();
  go('floor');
  if (older) say(`Kept version ${s.version}. That file is older.`); else if (have) say('Updated. Everything you measured is still here.');
}

/* ================= putting it on the screen ================= */
function paintUndo() {
  const on = undoing() && ui.screen !== 'home';
  $('saved').classList.toggle('on', !!on); $('saved').inert = !on;
  if (on) fill($('saved'), `<span class="tickmark">${ICON.check}</span><b>${undo.text}</b><span>${esc(undo.note)}</span>${btn('undo', 'Undo', 'link')}`);
}
// Where the numbers of a floor nobody else is on have got to: the laptop, the server, or only this phone.
const soloAt = () => { const a = desk?.saved.asks[state.uid]; return !a || !linked() || c.notSentBack(state).length && a.got ? '' : a.got ? 'got' : a.sent && team?.state === state && !team.unsent() ? 'sent' : ''; };
function paintPill() {
  const e = $('sync'), q = team?.state === state && team?.asked()[0], n = team?.state === state ? team.unsent() : 0;
  const [cls, text, act] = caller && team?.state === state && ui.screen !== 'floor' && !pop ? ['hail', `${caller.name} wants to join`, 'share'] : q && (measuring() || ui.screen === 'list') ? ['hail', `${q.name} asks`, 'asked'] : opened && measuring() ? ['hail', `${roomName(opened.room)} is free`, 'freed']
    : crew()?.state !== state ? ['', { got: 'On your laptop', sent: 'On the server' }[soloAt()] || 'On this phone', soloAt() ? 'laptop' : 'pill'] : !team.up ? ['off', n ? `No signal · ${n} saved here` : 'No signal', 'pill'] : team.saved.leaving || n ? ['busy', n ? `Sending ${n}` : 'Syncing', 'pill'] : ['', 'Shared', 'pill'];
  e.className = 'sync pillg ' + cls; e.dataset.act = act; if ($('synct').textContent !== text) $('synct').textContent = text;
  if (q && act === 'asked') e.setAttribute('aria-label', `${q.name} asks for ${roomName(q.room)}`); else e.removeAttribute('aria-label');
}
const OLD = { share: 'share', sync: 'sync', settings: 'settings', link: 'link', laptop: 'laptop' };  // screens in the live app that are pop-ups here
function render() {
  if (!state && ui.screen !== 'home' || ui.screen === 'user' || ui.screen === 'join' || !user()) { if (user() || !state) ui = { screen: 'home' }; }
  if (OLD[ui.screen]) { pop ||= { name: OLD[ui.screen] }; ui = { screen: 'floor', uid: state.uid, room: ui.room }; }
  if (ui.screen === 'add') ui = { ...ui, screen: 'list', one: true };
  if (ui.screen === 'list' && !ui.one) ui = { screen: 'floor', uid: state.uid, tab: 'rooms' };
  if (pop && (['share', 'sync', 'settings', 'add', 'laptop'].includes(pop.name) && !state || pop.name === 'sync' && !crew() || pop.name === 'more' && !floorOf(pop.id))) pop = null;
  if (state) state.drafts ||= {};
  if (ui.room && !state?.rooms[ui.room]) ui.room = null;
  if (measuring() && !shown(ui.room || null).includes(ui.shot)) ui = { screen: 'floor', uid: state.uid };
  if (measuring() && !mine(ui.room || null)) ui.screen = 'room';
  if (ui.screen === 'rate' && c.readEntry(entryOf(draft(ui.shot))).error) ui.screen = 'shot';
  const home = ui.screen === 'home' || !user(), came = g.setPlace(home ? 'projects' : 'plan', !home && ui.tab === 'rooms');
  if (!home) {
    fill($('where'), `<b>${esc(state.name)}</b><small>${ui.screen === 'floor' ? `${places().filter(r => !c.shotsToAsk(state, r).length).length} of ${places().length} measured` : esc(roomName(ui.room || null))}</small>`);
    if (measuring()) { paintMeasure(); g.setView('vMeasure'); } else { const v = { floor: 'vHome', room: 'vRoom', list: 'vList' }[ui.screen]; fill($(v), views[ui.screen]()); g.setView(v); }
    if (came) aimed = '';
    paintPlan(); if (came) { g.jumpTo(3); aimed = ''; paintPlan(); }
    paintRooms(); paintPill();
  }
  paintDoor(); paintUndo();
  $('stuck').textContent = stuck ? 'This phone is not saving. Send your numbers to the laptop now, before closing.' : ''; $('stuck').classList.toggle('on', stuck);
  if (pop) g.showPop(pop.name + (pop.long ? 'long' : '') + (pop.edit || ''), pops[pop.name]() + (['sync', 'settings'].includes(pop.name) ? callerCard() : ''), closePop); else g.hidePop();
  fill($('over'), dialog ? `<div class="modal"><div role="alertdialog" aria-modal="true" aria-labelledby="dt" aria-describedby="dd"><h2 id="dt">${esc(dialog.title)}</h2><p id="dd">${esc(dialog.body)}</p><div class="row2">${dialog.yes ? cta('no', esc(dialog.other || 'Cancel'), 'ghost') + cta('yes', esc(dialog.label), dialog.other ? '' : 'red') : cta('no', 'OK', 'one')}</div></div></div>` : '');
  g.curtains(); g.root.dataset.screen = ui.screen;
}
// News from other phones redraws the screen, but never under a finger or while someone is typing.
let down = false, due = false;
function refresh() { if (down || ['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) { due = true; return; } due = false; render(); }
addEventListener('pointerdown', () => { down = true; }, true);
for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => setTimeout(() => { down = false; if (due) refresh(); }, 60), true);
document.addEventListener('focusout', () => setTimeout(() => { if (due) refresh(); }, 60));
document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && !b.disabled) { wakeSound(); actions[b.dataset.act](b.dataset); } });
$('seg').addEventListener('click', e => { const v = e.target.closest('button')?.dataset.v; if (v) actions.tab({ v }); });
document.addEventListener('input', e => {
  if (e.target.id === 'who' && $('bigav')) $('bigav').textContent = initials(e.target.value);
  if (e.target.id !== 'short') return;
  const long = t.cleanCode(e.target.value);  // someone pasted the full code here: fine, use it
  if (long) return enterJob(long);
  const v = e.target.value = inv.cleanShort(e.target.value);
  pop.typed = v; $('cells').innerHTML = cells(v);
  if (v.length === 6 && !['looking', 'ringing', 'waiting'].includes(pop.step)) { e.target.blur(); actions.shortgo(); }
});
document.addEventListener('change', async e => {
  if (e.target.id === 'file' && e.target.files[0]) {
    try {
      let msg; const text = await e.target.files[0].text(); e.target.value = '';
      try { msg = JSON.parse(text); } catch { throw new Error("That isn't a floor file, or it didn't finish downloading."); }
      load(msg);
    } catch (x) { ask("Couldn't load that file", x.message); }
  } else if (e.target.id.startsWith('set-')) { c.setSetting(state, e.target.id.slice(4), Number(e.target.value)); saveFloor(); e.target.blur(); say('Saved'); render(); }
});
document.addEventListener('keydown', e => {  // a real keyboard works too, and so does a laser that types
  if (e.key === 'Escape' && (dialog || pop)) return dialog ? actions.no() : closePop();
  if (e.key === 'Enter' && ['who', 'code', 'newname', 'deskcode'].includes(e.target.id)) { e.preventDefault(); return actions[{ who: 'saveuser', code: 'joingo', newname: 'addgo', deskcode: 'linkgo' }[e.target.id]](); }
  if (!measuring() || dialog || pop || ui.tab || e.metaKey || e.ctrlKey || e.altKey) return;
  const before = ui.screen === 'shot' && { ...draft(ui.shot) };
  if (laserKey(e, () => { if (typed && typed.id === ui.shot) { Object.assign(draft(ui.shot), typed.was); saveFloor(); render(); } })) return e.preventDefault();
  typed = null;
  if (ui.screen !== 'shot') return;
  const feet = draft(ui.shot).step === 'ft';
  if (feet && /^[0-9]$/.test(e.key)) { typed = { id: ui.shot, was: before }; actions.key({ k: e.key }); } else if (feet && e.key === 'Enter' && document.activeElement === document.body) actions.feet(); else if (e.key === 'Backspace') actions.del(); else return;
  e.preventDefault();
});
let typed = null;  // the last key a person typed, in case it turns out to be a laser's first

// Pick up exactly where the app was closed.
const old = read(KEY + 'ui');
if (old && old.uid) { state = read(FLOOR + old.uid); if (state) ui = old; }
if (HOST && read(DESK)?.code) desk = startDesk(read(DESK));
openTeam(); render(); g.relayout();
setInterval(() => { if ((team || desk) && !measuring() && !dialog && !undoing()) refresh(); }, 60000);  // keeps "seen 3 min ago" true
navigator.storage?.persist?.().catch(() => {});

async function setUpOffline() {
  const show = v => { offline = v; if (ui.screen === 'home') refresh(); };
  if (!navigator.serviceWorker) return show('no');
  const had = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !reloading) { reloading = true; location.reload(); } });
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    const watch = x => x && x.addEventListener('statechange', () => {
      if (x.state === 'installed' && navigator.serviceWorker.controller) { update = x; if (ui.screen === 'home') refresh(); }
      if (x.state === 'activated') show('ready');
      if (x.state === 'redundant' && !reg.active) show('no');
    });
    if (reg.waiting) update = reg.waiting;
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));
    if (reg.active) show('ready');
  } catch { show(navigator.serviceWorker.controller ? 'ready' : 'no'); }
}
setUpOffline();
