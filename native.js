// What a web page can only partly do: tap your hand, and hear from a laser.

// ---- haptics ----
// Real inside a native app, a short buzz on Android. On iPhone web pages the only tick Apple allows is a finger on a real switch,
// so buttons marked `tick` carry an invisible one.
const haptics = () => window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.Haptics;
export function feel(kind) {
  const h = haptics();
  try {
    if (h) ({ claim: () => h.impact({ style: 'LIGHT' }), save: () => h.impact({ style: 'LIGHT' }), miss: () => h.notification({ type: 'WARNING' }),
      detent: () => { h.selectionStart?.(); h.selectionChanged(); h.selectionEnd?.(); } })[kind]?.();
    else if (navigator.userActivation?.hasBeenActive) navigator.vibrate?.({ claim: 18, save: 10, miss: [30, 60, 30], detent: 5 }[kind] || 0);
  } catch { /* a phone that can't buzz just doesn't */ }
}
const hasSwitch = 'switch' in HTMLInputElement.prototype;
export const tick = button => (hasSwitch && !haptics() ? `<span class="hx">${button}<input type="checkbox" switch tabindex="-1" aria-hidden="true"></span>` : button);
document.addEventListener('click', e => { if (e.target.matches?.('.hx input')) e.target.previousElementSibling.click(); });

// ---- laser ----
// Two ways in, both ending in one call with inches: a native app calls window.vellumLaser(inches), or a laser in
// "keyboard mode" types its number like a keyboard, very fast, and presses Enter.
let landed = () => {}, unclear = () => {};
export const onLaser = (f, g) => { landed = f; unclear = g; };
window.vellumLaser = inches => landed(Number(inches));
// Reads what a laser types: 12' 3 1/4", 147.25 in, 12.27 ft, 3.740 m, 374 cm. A bare number could be anything, so it's refused.
export function readLaser(text) {
  const t = text.trim().replace(/[\u2019\u2032]/g, "'").replace(/[\u201d\u2033]|''/g, '"').replace(',', '.').toLowerCase(), num = '(\\d+(?:\\.\\d+)?)';
  let m = t.match(new RegExp(`^${num}\\s*(m|cm|mm|in|inch|ft)$`));
  if (m) return Number(m[1]) * { m: 1 / .0254, cm: 1 / 2.54, mm: 1 / 25.4, in: 1, inch: 1, ft: 12 }[m[2]];
  m = t.match(/^(?:(\d+)\s*(?:'|ft)\s*-?\s*)?(?:(\d+(?:\.\d+)?)(?:\s+|-)?(?=\s*\d+\/|\s*"|\s*in|\s*$))?(?:\s*(\d+)\/(\d+))?\s*(?:"|in)?$/);
  if (!m || (m[1] == null && !/["n]$/.test(t)) || (m[1] == null && m[2] == null && m[3] == null) || m[4] === '0') return null;
  return Number(m[1] || 0) * 12 + Number(m[2] || 0) + (m[3] ? m[3] / m[4] : 0);
}
let buffer = '', last = -1e9, cut = false;
const NEAR = 1500;  // ms. A pause shorter than this could be a hiccup in the middle of one number
// Gets every key first. True = this key belongs to a laser, not a person: people don't type 25 keys a second.
// If a number arrives in two pieces it is refused, never guessed at: "112.5 in" with a hiccup after the first key would read as 12.5 in.
export function laserKey(e, replay) {
  const now = e.timeStamp, gap = now - last, laser = buffer.length > 2, fast = gap < (laser ? 150 : 40); last = now;  // when the key was sent, however busy the phone is
  if (e.key === 'Enter' && laser && gap < NEAR) {
    const was = buffer, bad = cut || !fast, v = bad ? 0 : readLaser(was); buffer = ''; cut = false; last = -1e9;
    v > 0 ? landed(v) : unclear(was, bad); return true;
  }
  if (e.key.length !== 1) { if (e.key !== 'Shift') { buffer = ''; cut = false; } return false; }
  if (!fast && laser && gap < NEAR) { cut = true; buffer += e.key; return true; }
  if (!fast) { cut = gap < NEAR; buffer = e.key; return false; }
  buffer += e.key;
  if (buffer.length === 2) replay?.();  // the first key was taken for a person's: take it back
  return true;
}
