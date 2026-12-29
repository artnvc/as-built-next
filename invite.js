// Short share codes: six characters that ring a doorbell, for 24 hours, once. No screens here.
//
// The short code never locks anything, because six characters can be guessed. It only says where the two phones meet on the server:
//   codes/<address>   c   a promise of the sharer's key, made before anyone joins   at   when (server's clock)
//                     j   the joiner's key       r   the sharer's key, kept to its promise       n   the joiner's name, scrambled
//                     d   the answer: the real 25-letter code, scrambled so only the joiner's phone can open it, or "no"
// Both phones work out the same 4-digit number from both keys. If someone sits in between, the numbers don't match, and the
// promise means they can't try again and again until they do. A person compares them and taps Let in.
import { seal, unseal } from './team.js';
import { HOST } from './online.js';

const ABC = 'ABCDEFGHJKMNPQRSTVWXYZ23456789', DAY = 24 * 3600000, NOW = { '.sv': 'timestamp' }, CURVE = { name: 'ECDH', namedCurve: 'P-256' };
export const GOOD_FOR = DAY;
export const cleanShort = t => [...String(t || '').toUpperCase()].filter(k => ABC.includes(k)).join('').slice(0, 6);
const utf = new TextEncoder(), hex = u => Array.from(new Uint8Array(u), b => b.toString(16).padStart(2, '0')).join('');
const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u))), un64 = s => Uint8Array.from(atob(s), x => x.charCodeAt(0));
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const sha = u => crypto.subtle.digest('SHA-256', u);

function shortCode() {
  let s = '';
  while (s.length < 6) for (const b of crypto.getRandomValues(new Uint8Array(12))) if (b < 240 && s.length < 6) s += ABC[b % 30];
  return s;
}
async function address(code) {  // slow on purpose, so looking for codes that are in use costs something
  const k = await crypto.subtle.importKey('raw', utf.encode(code), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: utf.encode('as-built short code'), iterations: 400000 }, k, 160));
}
async function shared(mine, theirs) {
  const pub = await crypto.subtle.importKey('raw', theirs, CURVE, false, []), bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, mine, 256);
  const base = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: utf.encode('as-built'), info: utf.encode('invite') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function number(sharer, joiner, nonce) {
  const d = new DataView(await sha(join(utf.encode('number'), sharer, joiner, nonce)));
  return String(d.getUint32(0) % 10000).padStart(4, '0');
}
// true or the answer = fine, false = the rules said no. No answer at all throws.
async function talk(path, method = 'GET', body) {
  const r = await fetch(`${HOST}/codes/${path}.json`, { method, cache: 'no-store', signal: AbortSignal.timeout?.(12000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (r.status === 401 || r.status === 403) return false;
  if (!r.ok) throw new Error('Server answered ' + r.status);
  const v = await r.json();
  return method === 'GET' ? v : true;
}

// ---- the phone that shares ----
// Makes a code. What comes back is plain data, kept with the floor, so the code still works after the app is closed and opened.
export async function makeCode() {
  for (let i = 0; i < 4; i++) {
    const pair = await crypto.subtle.generateKey(CURVE, true, ['deriveBits']), pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)), nonce = crypto.getRandomValues(new Uint8Array(16));
    const code = shortCode(), at = await address(code);
    if (await talk(at, 'PUT', { c: b64(await sha(join(pub, nonce))), at: NOW })) return { code, at, priv: await crypto.subtle.exportKey('jwk', pair.privateKey), pub: b64(pub), nonce: b64(nonce), made: Date.now() };
  }
  throw new Error('No free code');  // four codes in a row already in use: can't happen by chance
}
export const alive = (inv, now = Date.now()) => !!inv && now - inv.made < DAY - 60000 && now >= inv.made - 60000;
// One look at the doorbell. Gives back null, 'gone', or {name, number} once someone is there and both phones agree on a number.
export async function whoIsThere(inv) {
  const t = await talk(inv.at);
  if (!t || t.d) return 'gone';
  if (!t.j) return null;
  if (!t.r) { await talk(inv.at + '/r', 'PUT', { k: inv.pub, s: inv.nonce }); return null; }
  if (!t.n) return null;
  if (t.r.k !== inv.pub || t.r.s !== inv.nonce) return 'gone';  // someone else answered for us
  const key = await keyFor(inv, t.j.k);
  let name; try { name = String(await unseal(key, 'name', t.n)).slice(0, 20); } catch (e) { name = 'Someone'; }
  return { name, number: await number(un64(inv.pub), un64(t.j.k), un64(inv.nonce)), k: t.j.k };
}
const keyFor = async (inv, k) => shared(await crypto.subtle.importKey('jwk', inv.priv, CURVE, false, ['deriveBits']), un64(k));
// Hand over the real code to the person who was shown, and only to them.
export async function letIn(inv, who, longCode) { return talk(inv.at + '/d', 'PUT', { b: await seal(await keyFor(inv, who.k), 'code', longCode) }); }
export const turnAway = inv => talk(inv.at + '/d', 'PUT', { no: NOW });
export const tidy = inv => talk(inv.at, 'DELETE').catch(() => {});  // the server only allows it once the code is used up or a day old

// ---- the phone that joins ----
// tell({step}) as it goes: 'looking', 'waiting' with the number, then done. Returns the 25-letter code, or null with a reason in tell.
export async function knock(short, name, tell, stopped) {
  const wait = ms => new Promise(f => setTimeout(f, ms)), out = why => { tell({ step: 'no', why }); return null; };
  tell({ step: 'looking' });
  let at, pair, pub, t, key, mine;
  try { at = await address(short); t = await talk(at); } catch (e) { return out('signal'); }
  if (stopped()) return null;
  if (!t || !t.c) return out('none');
  if (t.j || t.d) return out('used');
  pair = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']); pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)); mine = b64(pub);
  const promise = t.c;
  try { if (!await talk(at + '/j', 'PUT', { k: mine, at: NOW })) return out('used'); } catch (e) { return out('signal'); }
  tell({ step: 'ringing' });
  for (let i = 0; !stopped(); i++) {
    try {
      t = await talk(at);
      if (!t || t.j?.k !== mine) return out('used');
      if (t.r && !key) {
        const theirs = un64(t.r.k), nonce = un64(t.r.s);
        if (b64(await sha(join(theirs, nonce))) !== promise) return out('unsafe');  // not the key that was promised
        key = await shared(pair.privateKey, theirs);
        if (!await talk(at + '/n', 'PUT', await seal(key, 'name', name))) return out('used');
        tell({ step: 'waiting', number: await number(theirs, pub, nonce) });
      }
      if (t.d) {
        if (t.d.no || !key) { tidy({ at }); return out('refused'); }
        const code = await unseal(key, 'code', t.d.b).catch(() => null);
        if (!code) return out('unsafe');
        tidy({ at });
        return code;
      }
    } catch (e) { tell({ step: key ? 'waiting' : 'ringing', weak: true }); }
    await wait(i < 60 ? 1500 : 4000);
  }
  return null;
}
