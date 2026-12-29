// The only file that talks to the internet. HOST is empty until online sharing is switched on (see desk/online/SETUP.md).
// It speaks the Firebase Realtime Database web interface: plain requests plus one open stream, no library.
export const HOST = 'https://as-built-7a57d3-default-rtdb.firebaseio.com';

const QUIET = 80000;  // the server says something at least every 30 seconds, so silence means the line is dead

// job: the job's long ID. changed(tree) runs on every update, up(true|false) when the line opens or drops.
export function connect(job, { changed, up }, host = HOST) {
  const base = `${host}/jobs/${job}`;
  let tree = {}, line = null, last = 0, isUp = false, closed = false, wait = 1000, timer = 0;
  const say = v => { if (v !== isUp) { isUp = v; up(v); } };
  const set = (path, value) => {
    const keys = path.split('/').filter(Boolean);
    if (!keys.length) { tree = value || {}; return; }
    let at = tree;
    for (const k of keys.slice(0, -1)) at = at[k] ||= {};
    if (value === null) delete at[keys[keys.length - 1]]; else at[keys[keys.length - 1]] = value;
  };
  function drop() { line?.close(); line = null; say(false); }
  function open() {
    clearTimeout(timer);
    if (closed) return;
    line?.close();
    const me = line = new EventSource(base + '.json');
    last = Date.now();
    const heard = patch => e => {
      if (me !== line) return;
      const { path, data } = JSON.parse(e.data);
      last = Date.now(); wait = 1000;
      if (patch) for (const [k, v] of Object.entries(data || {})) set(`${path}/${k}`, v); else set(path, data);
      say(true); changed(tree);
    };
    me.addEventListener('put', heard(false));
    me.addEventListener('patch', heard(true));
    me.addEventListener('keep-alive', () => { if (me === line) last = Date.now(); });
    const lost = () => { if (me === line) again(); };
    me.addEventListener('cancel', lost);
    me.onerror = lost;
  }
  function again() {
    drop(); clearTimeout(timer);
    if (closed) return;
    timer = setTimeout(open, wait); wait = Math.min(wait * 2, 30000);
  }
  const wake = () => { if (document.visibilityState !== 'hidden' && (!isUp || Date.now() - last > 35000)) { wait = 1000; open(); } };
  const off = () => again();
  const watch = setInterval(() => { if (line && Date.now() - last > QUIET) again(); }, 5000);
  addEventListener('online', wake); addEventListener('offline', off); document.addEventListener('visibilitychange', wake);
  // true = saved, false = the server's rules said no. No answer at all throws.
  async function write(method, path, body) {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), 12000);
    try {
      const r = await fetch(`${base}/${path}.json`, { method, body: JSON.stringify(body), signal: stop.signal, cache: 'no-store' });
      if (r.status === 401 || r.status === 403) return false;
      if (!r.ok) throw new Error('Server answered ' + r.status);
      const got = await r.json();
      if (JSON.stringify(got).includes('".sv"')) { await me.refresh(path); return true; }  // ask for the time the server filled in
      if (method === 'PATCH') for (const [k, v] of Object.entries(got)) set(`${path}/${k}`, v); else set(path, got);
      return true;
    } catch (e) { if (!closed) again(); throw e; } finally { clearTimeout(t); }
  }
  const me = {
    get tree() { return tree; }, get up() { return isUp; },
    put: (path, v) => write('PUT', path, v), patch: (path, v) => write('PATCH', path, v),
    async refresh(path) {  // after a "no", see who beat us to it without waiting for the stream
      const r = await fetch(`${base}/${path}.json`, { cache: 'no-store', signal: AbortSignal.timeout?.(20000) });
      if (!r.ok) throw new Error('Server answered ' + r.status);
      set(path, await r.json());
    },
    retry: wake,  // look for a signal now instead of waiting for the next try
    close() { closed = true; clearTimeout(timer); clearInterval(watch); drop(); removeEventListener('online', wake); removeEventListener('offline', off); document.removeEventListener('visibilitychange', wake); },
  };
  open();
  return me;
}
