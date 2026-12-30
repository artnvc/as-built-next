// The private line between this phone and the laptop's helper (desk/helper). No screens here.
// It's a job on the same server, scrambled the same way as a shared floor, with its own code: the link code on the laptop's page.
//   done    phone: "this floor is finished, come and get it"     floor   laptop: "here's a new floor"
//   got     laptop: "I have it", with what it saved              people  who's linked, and when the laptop was last awake
// Messages wait on the server until the other side is on. Nothing is ever removed, so nothing can be missed.
import { keys, seal, unseal } from './team.js';
import { uid } from './core.js';

const NOW = { '.sv': 'timestamp' }, WEEK = 7 * 86400000;
export const AWAKE = 150000;  // the laptop says it's there every 2 minutes
const SOON = 20000;  // an awake laptop answers in a few seconds

// saved: {code, ok, asks, have, offer, laptop, skew}, kept by the app.
// on.change(), on.save(), on.linked(), on.wrong(), on.floor(v, plan) true once it's stored, on.has(floor), on.got(v), on.ready(floor) the count of numbers once they're all on the server, or null.
export class Desk {
  constructor({ connect, saved, me, on }) {
    Object.assign(this, { connect, saved, me, on, up: false, closed: false, read: new Set(), met: false });
    saved.asks ||= {}; saved.have ||= []; saved.offer ||= {}; saved.since ||= Date.now();
    this.start = keys(saved.code).then(k => {
      this.key = k.key;
      if (this.closed) return;
      this.link = connect(k.id, { changed: () => this.kick(0), up: v => { this.up = v; if (v) this.met = false; on.change(); this.kick(0); } });
      this.clock = setInterval(() => this.kick(0), 4000);
    });
  }
  kick(ms = 200) { clearTimeout(this.timer); if (!this.closed) this.timer = setTimeout(() => this.sync(), ms); }
  sync() {
    if (this.busy) { this.more = true; return this.busy; }
    this.busy = this.pass().catch(e => { this.why = e; }).finally(() => { this.busy = null; if (this.more) { this.more = false; this.kick(); } });
    return this.busy;
  }
  async pass() {
    if (this.closed || !this.link?.up) return;
    const { saved, on, link } = this, t = link.tree;
    if (!saved.ok) {
      if (!t.plan) return;
      let p; try { p = await unseal(this.key, 'plan', t.plan.d); } catch (e) { /* not ours */ }
      if (this.closed) return;
      if (p?.type !== 'desk') { this.close(); return on.wrong(); }
      saved.ok = true; on.save(); on.linked();
    }
    if (!this.met && await link.put('people/' + this.me.id, { n: await seal(this.key, 'name/' + this.me.id, this.me.name), at: NOW })) { this.met = true; saved.skew = link.tree.people[this.me.id].at - Date.now(); on.save(); }
    const at = link.tree.people?.laptop?.at;
    if (at && at !== saved.laptop) { saved.laptop = at; on.save(); on.change(); }
    for (const [id, s] of Object.entries(link.tree.events || {})) {
      if (this.read.has(id)) continue;
      let e; try { e = await unseal(this.key, 'events/' + id, s); } catch (x) { this.read.add(id); continue; }
      if (this.closed) return;
      if (e.k === 'got') this.got(e.v);
      if (e.k === 'floor' && !saved.have.includes(id) && !await this.arrived(id, e.v)) continue;  // couldn't fetch it: look again on the next pass
      this.read.add(id);
    }
    for (const [floor, a] of Object.entries(saved.asks)) {
      if (a.sent) { if (!a.got && !a.slow && this.now() - a.sent > SOON) { a.slow = true; on.save(); on.change(); } continue; }
      const n = on.ready(floor);
      if (n == null) continue;
      const v = { floor, name: a.name, code: a.code, by: a.by, n, at: this.now() }, id = 'D' + a.id;
      if (!await link.put('events/' + id, await seal(this.key, 'events/' + id, { k: 'done', v }))) await link.refresh('events');  // a "no" means it got there the first time
      if (!link.tree.events?.[id]) continue;
      a.sent = this.now(); on.save(); on.change();
    }
  }
  got(v) {
    this.on.got(v);
    const a = this.saved.asks[v.floor];
    if (a && 'D' + a.id === v.ask && !a.got) { a.got = { at: v.at, added: v.added, total: v.total }; this.saved.laptop = Math.max(this.saved.laptop || 0, v.at); this.on.save(); this.on.change(); }
  }
  // A floor from the laptop. New ones are fetched right away, so they work with no signal. Ones from long before this phone was linked are only offered.
  async arrived(id, v) {
    const { saved, on } = this, done = () => { saved.have.push(id); delete saved.offer[v.floor]; on.save(); on.change(); return true; };
    if (on.has(v.floor)) { on.floor(v, null); return done(); }
    if (v.at < saved.since - WEEK && !saved.offer[v.floor]?.want) { if (!saved.offer[v.floor]) { saved.offer[v.floor] = { name: v.name }; on.save(); on.change(); } return true; }
    const plan = await this.fetch(v.code);
    return !!plan && !this.closed && on.floor(v, plan) && done();
  }
  want(floor) { this.saved.offer[floor].want = true; this.read.clear(); this.on.save(); this.on.change(); this.kick(0); }
  async fetch(code) {
    const k = await keys(code);
    return new Promise(done => {
      let link; const end = v => { clearTimeout(late); link?.close(); done(v); }, late = setTimeout(() => end(null), 25000);
      link = this.connect(k.id, { up() {}, changed: async t => { if (!t.plan) return; try { end(await unseal(k.key, 'plan', t.plan.d)); } catch (e) { end(null); } } });
    });
  }
  // "Done, send to laptop." Kept on the phone until the server has it.
  ask(floor, name, code, by) { this.saved.asks[floor] = { id: uid(), at: Date.now(), name, code, by }; this.on.save(); this.kick(0); }
  now() { return Date.now() + (this.saved.skew || 0); }
  ago() { return this.saved.laptop ? Math.max(0, this.now() - this.saved.laptop) : null; }
  retry() { this.link?.retry?.(); this.kick(0); }
  close() { this.closed = true; clearTimeout(this.timer); clearInterval(this.clock); this.link?.close(); }
}
