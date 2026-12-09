import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

export const STATE_KEY = 'tyibh-proto-v3';
const URLMAP_KEY = 'tyibh-urlmap';
const BUCKET = 'media';
const SIGN_SECONDS = 60 * 60 * 24 * 7;

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' },
});

export async function currentUser() {
  const { data } = await sb.auth.getSession();
  return data.session ? data.session.user : null;
}

/* ---------- photos: data: URLs <-> private storage paths ---------- */

function walk(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return Promise.all(value.map((v) => walk(v, fn)));
  if (value && typeof value === 'object') {
    return Promise.all(Object.keys(value).map(async (k) => { value[k] = await walk(value[k], fn); })).then(() => value);
  }
  return value;
}

async function sha(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function dataUrlToBlob(u) {
  const [head, body] = u.split(',');
  const type = (head.match(/data:([^;]+)/) || [])[1] || 'application/octet-stream';
  const bin = atob(body);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type });
}

function readMap() {
  try { return JSON.parse(localStorage.getItem(URLMAP_KEY)) || {}; } catch { return {}; }
}
// Older saved maps kept bare Supabase paths; newer ones keep the full marker.
const marker = (m) => (m.startsWith('r2:') || m.startsWith('sb:') ? m : 'sb:' + m);

/* ---------- R2 (photos + voices) through our own worker ---------- */

async function token() {
  const { data } = await sb.auth.getSession();
  if (!data.session) throw new Error('signed out');
  return data.session.access_token;
}

async function r2(path, opts = {}) {
  const r = await fetch('/api/' + path, { ...opts, headers: { ...(opts.headers || {}), authorization: 'Bearer ' + await token() } });
  if (!r.ok || !(r.headers.get('content-type') || '').match(/json|image|audio|octet|video/)) throw new Error('media ' + r.status);
  return r;
}

const r2Put = (path, blob, type) => r2('file/' + encodeURIComponent(path), { method: 'PUT', body: blob, headers: { 'content-type': type || blob.type || 'application/octet-stream' } });
const r2Get = async (path) => (await r2('file/' + encodeURIComponent(path))).blob();
const r2Del = (path) => r2('file/' + encodeURIComponent(path), { method: 'DELETE' });
const r2List = async (kind) => (await (await r2('list?kind=' + kind)).json()).files || [];

async function r2Links(paths) {
  const links = {};
  for (let i = 0; i < paths.length; i += 400) {
    const r = await r2('sign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: paths.slice(i, i + 400) }) });
    Object.assign(links, (await r.json()).links || {});
  }
  return links;
}

/** Turn the app's local state into what is stored in the cloud: photos uploaded, only paths kept. */
// Photos already uploaded: remembered by fingerprint, so each photo goes up once, not on every save.
const UP_KEY = 'tyibh-up';
const upMem = new Map(); // data: URL -> marker, for this visit
function readUp() { try { return JSON.parse(localStorage.getItem(UP_KEY)) || {}; } catch { return {}; } }
function rememberUp(h, m) {
  const up = readUp(); up[h] = m;
  const keys = Object.keys(up); if (keys.length > 600) keys.slice(0, keys.length - 600).forEach((k) => delete up[k]);
  try { localStorage.setItem(UP_KEY, JSON.stringify(up)); } catch {}
}

export async function toCloud(state, uid) {
  const map = readMap();
  const up = readUp();
  const copy = JSON.parse(JSON.stringify(state));
  return walk(copy, async (s) => {
    if (map[s]) return marker(map[s]);
    if (s.startsWith('data:image/') && s.length > 200) {
      if (upMem.has(s)) return upMem.get(s);
      const job = uploadOne(s, uid, up);
      upMem.set(s, job);
      try { return await job; } catch (e) { upMem.delete(s); throw e; }
    }
    return s;
  });
}

async function uploadOne(s, uid, up) {
  const png = s.startsWith('data:image/png');
  const h = await sha(s);
  if (up[h] && up[h].startsWith('r2:')) return up[h];
  const path = `${uid}/img/${h}.${png ? 'png' : 'jpg'}`;
  const type = png ? 'image/png' : 'image/jpeg';
  try {
    await r2Put(path, dataUrlToBlob(s), type);
    rememberUp(h, 'r2:' + path);
    return 'r2:' + path;
  } catch (e) {
    // R2 unreachable: keep the photo safe in Supabase, it moves over on the next visit.
    console.warn('R2 upload failed, using Supabase', e);
    const { error } = await sb.storage.from(BUCKET).upload(path, dataUrlToBlob(s), { upsert: true, contentType: type });
    if (error && !/exists/i.test(error.message)) throw error;
    return 'sb:' + path;
  }
}

/** Move photos still kept in Supabase over to R2. Anything that fails stays where it was. */
async function migratePhotos(state) {
  const old = new Set();
  await walk(JSON.parse(JSON.stringify(state)), (s) => { if (s.startsWith('sb:')) old.add(s.slice(3)); return s; });
  if (!old.size) return false;
  const moved = {};
  for (const path of old) {
    try {
      const { data: blob, error } = await sb.storage.from(BUCKET).download(path);
      if (error || !blob) continue;
      await r2Put(path, blob, blob.type || (path.endsWith('.png') ? 'image/png' : 'image/jpeg'));
      moved[path] = true;
    } catch (e) { console.warn('photo not moved yet', path, e); }
  }
  if (!Object.keys(moved).length) return false;
  await walk(state, (s) => (s.startsWith('sb:') && moved[s.slice(3)] ? 'r2:' + s.slice(3) : s));
  return true;
}

/** Turn cloud state into local state: every stored path becomes a private link. */
export async function fromCloud(state) {
  const r2paths = new Set();
  const sbpaths = new Set();
  await walk(JSON.parse(JSON.stringify(state)), (s) => {
    if (s.startsWith('r2:')) r2paths.add(s.slice(3));
    else if (s.startsWith('sb:')) sbpaths.add(s.slice(3));
    return s;
  });
  const url = {}; // marker -> link
  if (r2paths.size) {
    const links = await r2Links([...r2paths]);
    Object.entries(links).forEach(([p, u]) => { url['r2:' + p] = u; });
  }
  const list = [...sbpaths];
  for (let i = 0; i < list.length; i += 100) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(list.slice(i, i + 100), SIGN_SECONDS);
    if (error) throw error;
    data.forEach((d) => { if (d.signedUrl) url['sb:' + d.path] = d.signedUrl; });
  }
  const map = {};
  Object.entries(url).forEach(([m, u]) => { map[u] = m; });
  localStorage.setItem(URLMAP_KEY, JSON.stringify(map));
  return walk(state, (s) => url[s] || s);
}

/* ---------- voice recordings: IndexedDB on the device <-> R2 ---------- */

function audioDb() {
  return new Promise((resolve) => {
    const q = indexedDB.open('tyibh-audio', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('aud');
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => resolve(null);
  });
}

/** Voices still in Supabase are copied to R2 once (the Supabase copy stays as a backup). */
async function migrateAudio(uid, have) {
  const { data, error } = await sb.storage.from(BUCKET).list(`${uid}/audio`, { limit: 200 });
  if (error || !data) return { have, done: false };
  let done = true;
  const names = new Set(have.map((f) => f.path.split('/').pop()));
  for (const f of data) {
    if (!f.name || f.name.startsWith('.') || names.has(f.name)) continue;
    try {
      const { data: blob } = await sb.storage.from(BUCKET).download(`${uid}/audio/${f.name}`);
      if (!blob) { done = false; continue; }
      await r2Put(`${uid}/audio/${f.name}`, blob, blob.type || 'audio/webm');
      have.push({ path: `${uid}/audio/${f.name}` });
    } catch (e) { done = false; console.warn('voice not moved yet', f.name, e); }
  }
  return { have, done };
}

export async function pullAudio(uid) {
  let files;
  try {
    files = await r2List('audio');
    if (!localStorage.getItem('tyibh-audio-r2')) {
      const m = await migrateAudio(uid, files);
      files = m.have;
      if (m.done) localStorage.setItem('tyibh-audio-r2', '1');
      else return; // keep the voices already on this device until every one has moved
    }
  } catch (e) { console.warn('voices: R2 not reachable', e); return; }
  const db = await audioDb();
  if (!db) return;
  const blobs = [];
  for (const f of files) {
    try { blobs.push([f.path.split('/').pop().replace(/\.[^.]+$/, ''), await r2Get(f.path)]); } catch (e) { console.warn(e); }
  }
  await new Promise((r) => { const tx = db.transaction('aud', 'readwrite'); tx.objectStore('aud').clear(); tx.oncomplete = r; tx.onerror = r; });
  for (const [id, blob] of blobs) {
    await new Promise((r) => { const tx = db.transaction('aud', 'readwrite'); tx.objectStore('aud').put(blob, id); tx.oncomplete = r; tx.onerror = r; });
  }
}

export async function pushAudio(uid, id, blob) {
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
  const old = (await r2List('audio')).map((f) => f.path).filter((p) => p.split('/').pop().replace(/\.[^.]+$/, '') === safe);
  for (const p of old) await r2Del(p);
  if (!blob) return;
  const ext = /mp4|m4a|aac/.test(blob.type) ? 'm4a' : /mpeg|mp3/.test(blob.type) ? 'mp3' : 'webm';
  await r2Put(`${uid}/audio/${safe}.${ext}`, blob, blob.type || 'audio/webm');
}

/* ---------- the state row ---------- */

export async function pullState(uid) {
  const { data, error } = await sb.from('app_state').select('state, updated_at').eq('user_id', uid).maybeSingle();
  if (error) throw error;
  return data;
}

/** Only the time of the last save: tiny, so checking for changes from other devices costs almost nothing. */
export async function pullStamp(uid) {
  const { data, error } = await sb.from('app_state').select('updated_at').eq('user_id', uid).maybeSingle();
  if (error) throw error;
  return data ? data.updated_at : null;
}

export async function pushState(uid, state) {
  const updated_at = new Date().toISOString();
  const { error } = await sb.from('app_state').upsert({ user_id: uid, state, updated_at });
  if (error) throw error;
  return updated_at;
}

/** Pull everything for this person into the browser, ready for the app to open. */
export async function hydrate(user) {
  const row = await pullState(user.id);
  if (row && row.state && Object.keys(row.state).length) {
    if (await migratePhotos(row.state).catch((e) => { console.warn(e); return false; })) {
      row.updated_at = await pushState(user.id, row.state);
    }
    const local = await fromCloud(row.state);
    // Keep this device's last copy once, just in case, but never at the cost of space for the real copy.
    const prev = localStorage.getItem(STATE_KEY);
    localStorage.removeItem('tyibh-before-sync');
    const next = JSON.stringify(local);
    try { localStorage.setItem(STATE_KEY, next); } catch (e) { localStorage.removeItem(UP_KEY); localStorage.setItem(STATE_KEY, next); }
    try { if (prev && prev.length < 1500000) localStorage.setItem('tyibh-before-sync', prev); } catch {}
    localStorage.setItem('tyibh-synced-at', row.updated_at);
  } else {
    // First visit: the app starts fresh; the first save creates the row.
    localStorage.removeItem(STATE_KEY);
    localStorage.removeItem('tyibh-synced-at');
  }
  await pullAudio(user.id);
  localStorage.setItem('tyibh-uid', user.id);
}
