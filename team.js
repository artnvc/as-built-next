// Several people, one floor: who has which room, and getting everyone's measurements onto every phone.
// No screens here. online.js is the wire; core.js does the merging, by the same rules as the laptop.
//
// The server only ever sees scrambled text. The share code makes both the job's address and its key, and the code itself is never sent.
//   plan      the floor, replaced only by a newer version from the laptop
//   events    every reading and result, each written once and never changed or deleted
//   locks     one per room: who, and when they were last heard from (server's clock)
//   people    who's here
//   asks      "can I have this room?", one per person per room
import * as c from './core.js';

export const STALE = 60 * 60000;  // no word from a phone for this long and someone else can take the room. Must match desk/online/rules.json.
const BEAT = 45000, SOON = 250, KINDS = ['readings', 'results', 'temp_shots', 'flags'], NOW = { '.sv': 'timestamp' };
// Rooms one phone can have at once. A room is about 10 to 20 minutes, so three is roughly an hour of work, which is also how long
// a phone with no signal is sure to keep them (STALE). It leaves rooms for everyone else, too.
export const MOST = 3;
export const section = room => room || 'outside';
const unsection = s => (s === 'outside' ? null : s);

// ---- the code people share ----
const ABC = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';  // no I, L, O, U, 0 or 1 to mix up
export function newCode() {  // 25 letters, about 122 bits: can't be guessed
  let s = '';
  while (s.length < 25) for (const b of crypto.getRandomValues(new Uint8Array(40))) if (b < 240 && s.length < 25) s += ABC[b % 30];
  return s.match(/.{5}/g).join('-');
}
export function cleanCode(text) {
  const t = String(text || '').toUpperCase(), s = (t.match(/[A-Z0-9]{5}(-[A-Z0-9]{5}){4}/)?.[0] || t).replace(/[^A-Z0-9]/g, '');
  return s.length === 25 && [...s].every(k => ABC.includes(k)) ? s.match(/.{5}/g).join('-') : null;
}
const utf = new TextEncoder(), text = new TextDecoder();
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const un64 = s => Uint8Array.from(atob(s), x => x.charCodeAt(0));
export async function keys(code) {
  const base = await crypto.subtle.importKey('raw', utf.encode(code.replace(/-/g, '')), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const how = info => ({ name: 'HKDF', hash: 'SHA-256', salt: utf.encode('as-built'), info: utf.encode(info) });
  const id = new Uint8Array(await crypto.subtle.deriveBits(how('address'), base, 160));
  return { id: Array.from(id, b => b.toString(16).padStart(2, '0')).join(''), key: await crypto.subtle.deriveKey(how('key'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) };
}
// `place` is sealed in too, so the server can't pass one thing off as another.
export async function seal(key, place, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf.encode(place) }, key, utf.encode(JSON.stringify(value))));
  const all = new Uint8Array(12 + out.length); all.set(iv); all.set(out, 12);
  return b64(all);
}
export async function unseal(key, place, s) {
  const u = un64(s);
  return JSON.parse(text.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: utf.encode(place) }, key, u.subarray(12))));
}

// ---- one phone's side of a shared floor ----
// state: the floor, or null when joining. me: {id, name}, where id belongs to the phone, so handing it to someone else keeps the room. saved: what this phone last knew, kept by the app.
// on.change() after anything new, on.lost([{room, name}]) when someone else took over rooms this phone had, on.free({room, name}) when a room we asked for opens up,
// on.floor(msg) when a joined floor arrives (gives back the opened floor), on.save() when `saved` or the floor changed. hold() lists IDs that can still be undone.
export class Team {
  constructor({ connect, state, me, saved, on, hold = () => [] }) {
    Object.assign(this, { state, me, saved, on, hold, up: false, bad: 0, closed: false });
    saved.locks ||= {}; saved.people ||= {}; saved.sent ||= []; saved.mine ||= []; saved.asks ||= {}; saved.nos ||= {};
    this.sent = new Set(saved.sent); this.names = new Map(); this.opened = new Set(); this.beat = 0; this.busy = null;
    this.ready = keys(saved.code).then(k => {
      this.key = k.key;
      if (this.closed) return;
      this.link = connect(k.id, { changed: () => { this.fresh = true; this.kick(0); }, up: v => { this.up = v; if (v) this.beat = 0; on.change(); this.kick(0); } });
      this.clock = setInterval(() => this.kick(0), 5000);
    });
  }
  kick(ms = SOON) {
    clearTimeout(this.timer);
    if (!this.closed) this.timer = setTimeout(() => this.sync(), ms);
  }
  // One pass at a time. A change that lands during a pass gets a pass of its own.
  sync() {
    if (this.busy) { this.more = true; return this.busy; }
    this.busy = this.pass().catch(e => { this.why = e; }).finally(() => { this.busy = null; if (this.more) { this.more = false; this.kick(0); } });
    return this.busy;
  }
  async pass() {
    if (this.closed || !this.link?.up) return;
    if (this.fresh) { this.fresh = false; await this.pull(); }
    if (!this.state) return;
    if (this.closed || !this.link.up) return;
    await this.plan();  // the server takes nothing for a job until its floor is there
    if (Date.now() - this.beat > BEAT) await this.hello();
    await this.beats();
    await this.push();
    await this.asks();
    await this.release();
    await this.settle();
  }
  now() { return Date.now() + (this.saved.skew || 0); }  // the server's clock, so a phone set wrong can't break locks

  // ---- in ----
  async pull() {
    const t = this.link.tree, before = JSON.stringify([this.saved.locks, this.saved.people, this.saved.asks]);
    let news = 0;
    if (t.plan && (!this.state || t.plan.v > this.state.version || !this.saved.plan)) {
      const msg = await this.read('plan', t.plan.d);
      if (msg) {
        const first = !this.state;
        this.state = first ? this.on.floor(msg) : c.openOnPhone(this.state, msg).state; this.saved.plan = Math.max(t.plan.v, this.saved.plan || 0); news++;
        this.state.received = [...new Set([...this.state.received, ...(msg.received || [])])].sort();
      }
    }
    if (!this.state) { this.on.change(); return; }
    const got = [];
    for (const [id, s] of Object.entries(t.events || {})) {
      if (this.opened.has(id)) continue;
      if (this.sent.has(id) && this.has(id)) { this.opened.add(id); continue; }
      const e = await this.read('events/' + id, s);
      this.opened.add(id);
      if (e) got.push([id, e]);
    }
    for (const [id, e] of got) {  // no waiting in here: the floor changes in one step
      const was = this.sent.has(id);
      this.sent.add(id);
      if (e.k === 'results') {  // kept for the next Sync to tell
        if (!(id in this.state.results)) { const n = (this.saved.news ||= {})[e.v.by_name || ''] ||= { n: 0, shots: [] }; n.n++; if (!n.shots.includes(e.v.shot)) n.shots.push(e.v.shot); }
        else if (!was) this.saved.out = (this.saved.out || 0) + 1;
      }
      if (e.k === 'settings') { if (!this.state.settings.some(x => x.id === id)) { this.state.settings.push(e.v); news++; } }
      else if (KINDS.includes(e.k) && !(id in this.state[e.k])) { this.state[e.k][id] = e.v; news++; }
    }
    const lock = {}, people = {}, asks = {};
    for (const [k, l] of Object.entries(t.locks || {})) if (l.at) lock[k] = { who: l.who, name: await this.name(l.who, l.n), at: l.at };
    for (const [k, p] of Object.entries(t.people || {})) people[k] = { name: await this.name(k, p.n), at: p.at };
    for (const [s, all] of Object.entries(t.asks || {})) for (const [k, a] of Object.entries(all)) if (a.at) (asks[s] ||= {})[k] = { name: await this.name(k, a.n), at: a.at, no: a.no };
    this.saved.locks = lock; this.saved.people = people; this.saved.asks = asks; this.saved.heard = this.now();
    this.keep();
    if (news || before !== JSON.stringify([lock, people, asks])) this.on.change();
  }
  has(id) { return KINDS.some(k => id in this.state[k]) || this.state.settings.some(s => s.id === id); }
  async read(place, s) {
    try { return await unseal(this.key, place, s); } catch (e) { this.bad++; return null; }
  }
  async name(who, s) {
    const k = who + s;
    if (!this.names.has(k)) this.names.set(k, String(await this.read('name/' + who, s) || 'Someone').slice(0, 40));
    return this.names.get(k);
  }
  keep() { this.saved.sent = [...this.sent]; this.on.save(); }

  // ---- out ----
  async hello() {
    if (!await this.link.put('people/' + this.me.id, { n: await this.myName(), at: NOW })) return;
    this.saved.skew = this.link.tree.people[this.me.id].at - Date.now();
    this.beat = Date.now(); this.again = true;
  }
  async myName() { return this.mine?.of === this.me.id + this.me.name ? this.mine.s : (this.mine = { of: this.me.id + this.me.name, s: await seal(this.key, 'name/' + this.me.id, this.me.name) }).s; }
  all() { return [...KINDS.flatMap(k => Object.entries(this.state[k]).map(([id, v]) => [id, k, v])), ...this.state.settings.map(s => [s.id, 'settings', s])]; }
  waiting() {
    if (!this.state) return [];
    const held = new Set(this.hold());
    return this.all().filter(([id]) => !this.sent.has(id) && !held.has(id));
  }
  unsent() { return this.waiting().filter(([, k]) => k === 'results').length; }  // what people call "numbers": one per shot
  async plan() {
    const have = this.link.tree.plan?.v;
    if (have == null || this.state.version > have) {
      const s = this.state, msg = { type: 'to_phone', format: c.FORMAT, floor: s.uid, version: s.version, settings: [], events: Object.fromEntries(KINDS.map(k => [k, {}])), received: s.received };
      for (const k of c.PLAN) msg[k] = s[k];
      if (await this.link.put('plan', { v: s.version, d: await seal(this.key, 'plan', msg) })) { this.saved.plan = s.version; this.keep(); }
      else { await this.link.refresh('plan'); this.fresh = true; }  // someone else put a newer one up first
    }
  }
  async push() {
    let list = this.waiting();
    while (list.length) {
      const some = list.splice(0, 60), body = {};
      for (const [id, k, v] of some) body[id] = await seal(this.key, 'events/' + id, { k, v });
      if (this.closed) return;
      const gone = this.hold(); for (const id of gone) delete body[id];
      if (!Object.keys(body).length) continue;
      if (!await this.link.patch('events', body)) {  // another phone already sent one of these: look, then send the rest
        await this.link.refresh('events'); this.fresh = true; this.more = true; return;
      }
      for (const id of Object.keys(body)) { this.sent.add(id); this.opened.add(id); if (id in this.state.results) this.saved.out = (this.saved.out || 0) + 1; }
      this.keep(); this.on.change();
    }
  }

  // ---- rooms ----
  // saved.mine lists the rooms this phone has claimed, up to MOST. Only the server can give a room out, so claiming needs a
  // signal. Once it's claimed, closing the app or losing signal doesn't give it up.
  has_room(room) { return this.saved.mine.includes(section(room)); }
  rooms() { return this.saved.mine.map(unsection); }
  done(room) { return !c.shotsToAsk(this.state, room).length; }
  // With no signal: is a room we just let go of still ours as far as the server knows?
  kept(room) { const l = this.saved.locks[section(room)]; return !!this.state && l?.who === this.me.id && this.now() - l.at < STALE; }
  // 'yes', 'no' (someone else has it), 'full' (MOST already) or 'offline' (couldn't ask)
  async claim(room) {
    const s = section(room), take = () => { if (!this.saved.mine.includes(s)) this.saved.mine.push(s); this.on.save(); return 'yes'; };
    if (this.has_room(room)) { this.stay(room); return 'yes'; }
    if (this.saved.mine.length >= MOST) return 'full';
    if (!this.up) return this.kept(room) ? take() : 'offline';  // still ours from before, and the server hasn't been told otherwise
    this.asking = s;
    try {
      if (await this.link.put('locks/' + s, { who: this.me.id, n: await this.myName(), at: NOW })) {
        this.saved.locks[s] = { who: this.me.id, name: this.me.name, at: this.now() };
        return take();
      }
      await this.link.refresh('locks');
      this.fresh = true;
      await this.sync();
      return 'no';
    } catch (e) { return 'offline'; } finally { this.asking = undefined; this.kick(0); }
  }
  // Let go of one room, or all of them. The server hears about it once every number is there.
  letGo(room) {
    this.saved.mine = room === undefined ? [] : this.saved.mine.filter(s => s !== section(room));
    this.on.save(); this.kick(0);
  }
  async beats() {  // tell the server we're still in our rooms
    const mine = l => l && l.at && l.who === this.me.id, lost = [];
    if (Date.now() > (this.pause || 0)) for (const s of [...this.saved.mine]) {
      if (mine(this.link.tree.locks?.[s]) && !this.again) continue;
      const ok = await this.link.put('locks/' + s, { who: this.me.id, n: await this.myName(), at: NOW });
      if (!ok && this.saved.mine.includes(s)) {
        this.pause = Date.now() + 3000;  // never hammer a server that says no
        await this.link.refresh('locks');
        const l = this.link.tree.locks?.[s];
        if (l && !mine(l)) { this.saved.mine = this.saved.mine.filter(x => x !== s); lost.push({ room: unsection(s), name: await this.name(l.who, l.n) }); }
      }
      this.fresh = true; this.more = true;
    }
    this.again = false;
    if (lost.length) this.on.lost(lost);
  }
  async release() {
    if (this.waiting().length) return;
    for (const [k, l] of Object.entries(this.link.tree.locks || {})) if (l.at && l.who === this.me.id && !this.saved.mine.includes(k) && k !== this.asking) {
      await this.link.put('locks/' + k, { who: this.me.id, n: l.n, at: 0 });
      this.fresh = true; this.more = true;
    }
  }

  // ---- Sync: "I'm done here" ----
  // Numbers go out by themselves all the time. This makes sure every one is on the server, gets everyone else's, then lets go of
  // the rooms that are finished right now, plus `also`, finished or not. With no signal it waits, and the rooms stay ours.
  finish(also) {
    const out = this.saved.leaving ||= {};
    for (const s of this.saved.mine) if (this.done(unsection(s))) out[s] ||= 'done';
    if (also !== undefined) out[section(also)] = 'now';
    this.on.save(); this.link?.retry?.(); this.kick(0);
  }
  // Back to work in a room that was about to be let go.
  stay(room) { if (this.saved.leaving && section(room) in this.saved.leaving) { delete this.saved.leaving[section(room)]; this.on.save(); } }
  async settle() {
    if (!this.saved.leaving || this.waiting().length) return;
    await this.link.refresh('events'); await this.link.refresh('locks');
    const there = this.link.tree.events || {}, gone = this.all().filter(([id]) => this.sent.has(id) && !(id in there));
    if (gone.length) { for (const [id] of gone) this.sent.delete(id); this.more = true; return; }  // the server lost some: send them again first
    await this.pull();
    const out = this.saved.leaving, freed = this.saved.freed ||= [];
    if (!out) return;
    for (const s of [...this.saved.mine]) if (out[s] === 'now' || (out[s] && this.done(unsection(s)))) { this.saved.mine = this.saved.mine.filter(x => x !== s); freed.push(s); }
    this.on.save();
    await this.release();
    this.saved.report = { at: this.now(), out: this.saved.out || 0, news: this.saved.news || {}, freed: freed.map(unsection) };
    for (const k of ['leaving', 'freed', 'out', 'news']) delete this.saved[k];
    this.on.save(); this.on.change();
  }

  // ---- asking for a room someone has ----
  // One question per person per room: asks/<room>/<who> = {n, at, no}. at 0 = not asking any more, no = when the answer was "not yet".
  async askFor(room) {
    try {
      const s = section(room), ok = await this.link.put(`asks/${s}/${this.me.id}`, { n: await this.myName(), at: NOW });
      if (ok) (this.saved.asks[s] ||= {})[this.me.id] = { name: this.me.name, at: this.now() };
      this.fresh = true; this.kick(0);
      return ok;
    } catch (e) { return false; }
  }
  myAsk(room) { return this.saved.asks[section(room)]?.[this.me.id]; }
  // Questions about this phone's rooms that nobody has answered, oldest first.
  asked() {
    return this.saved.mine.filter(s => !this.saved.leaving?.[s]).flatMap(s => Object.entries(this.saved.asks[s] || {}).filter(([who, a]) => who !== this.me.id && !a.no && this.now() - a.at < STALE && this.saved.nos[s + '/' + who] !== a.at)
      .map(([who, a]) => ({ room: unsection(s), who, name: this.label({ who, name: a.name }), at: a.at }))).sort((a, b) => a.at - b.at);
  }
  notYet(q) { this.saved.nos[section(q.room) + '/' + q.who] = q.at; this.on.save(); this.kick(0); }
  async stopAsking(room) { const s = section(room); delete this.saved.asks[s]?.[this.me.id]; (this.saved.unask ||= []).push(s); this.on.save(); this.kick(0); }
  async asks() {
    const t = this.link.tree, me = this.me.id, free = [];
    for (const [k, at] of Object.entries(this.saved.nos)) {
      const [s, who] = k.split('/'), a = t.asks?.[s]?.[who];
      if (a?.at === at && !a.no && this.saved.mine.includes(s)) { await this.link.put(`asks/${k}/no`, NOW); this.fresh = true; this.more = true; } else delete this.saved.nos[k];
    }
    for (const [s, all] of Object.entries(t.asks || {})) {
      const a = all[me], l = t.locks?.[s], taken = l?.at && l.who !== me;
      if (!a?.at || (taken && !this.saved.unask?.includes(s))) continue;
      const tell = !taken && !this.saved.mine.includes(s) && this.asking !== s && !this.saved.unask?.includes(s);
      await this.link.put(`asks/${s}/${me}`, { n: a.n, at: 0 });
      this.fresh = true; this.more = true;
      if (tell) free.push({ room: unsection(s), name: l ? await this.name(l.who, l.n) : 'Someone' });
    }
    delete this.saved.unask;
    for (const f of free) this.on.free(f);
  }
  // Someone else in this room? {name, ago, quiet: could be taken over, sure: false when there's no signal to ask}
  lockOf(room) {
    const l = this.saved.locks[section(room)];
    if (!l || l.who === this.me.id) return null;
    const ago = Math.max(0, this.now() - l.at);
    return { who: l.who, name: this.label(l), ago, quiet: ago > STALE, sure: this.up };
  }
  label(p) { return p.who !== this.me.id && p.name.toLowerCase() === this.me.name.toLowerCase() ? p.name + ' (other phone)' : p.name; }
  // Everyone else heard from lately, and where they are.
  others() {
    return Object.entries(this.saved.people).filter(([k, p]) => k !== this.me.id && this.now() - p.at < 2 * STALE)
      .map(([k, p]) => ({ who: k, name: this.label({ who: k, name: p.name }), ago: Math.max(0, this.now() - p.at), rooms: Object.entries(this.saved.locks).filter(([, l]) => l.who === k).map(([s]) => unsection(s)) })).sort((a, b) => a.ago - b.ago);
  }
  // Let go of every room if there's signal, then stop. Without signal, others can take it over after STALE.
  async leave() { this.saved.unask = Object.keys(this.saved.asks).filter(s => this.saved.asks[s][this.me.id]); this.letGo(); for (let i = 0; i < 3; i++) await this.sync(); this.close(); }
  close() { this.closed = true; clearTimeout(this.timer); clearInterval(this.clock); this.link?.close(); }
}
