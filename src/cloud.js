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

/** Turn the app's local state into what is stored in the cloud: photos uploaded, only paths kept. */
export async function toCloud(state, uid) {
  const map = readMap();
  const copy = JSON.parse(JSON.stringify(state));
  return walk(copy, async (s) => {
    if (map[s]) return 'sb:' + map[s];
    if (s.startsWith('data:image/') && s.length > 200) {
      const ext = s.startsWith('data:image/png') ? 'png' : 'jpg';
      const path = `${uid}/img/${await sha(s)}.${ext}`;
      const { error } = await sb.storage.from(BUCKET).upload(path, dataUrlToBlob(s), { upsert: true, contentType: ext === 'png' ? 'image/png' : 'image/jpeg' });
      if (error && !/exists/i.test(error.message)) throw error;
      return 'sb:' + path;
    }
    return s;
  });
}

/** Turn cloud state into local state: every stored path becomes a private signed link. */
export async function fromCloud(state) {
  const paths = new Set();
  await walk(JSON.parse(JSON.stringify(state)), (s) => { if (s.startsWith('sb:')) paths.add(s.slice(3)); return s; });
  const signed = {};
  const list = [...paths];
  for (let i = 0; i < list.length; i += 100) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(list.slice(i, i + 100), SIGN_SECONDS);
    if (error) throw error;
    data.forEach((d) => { if (d.signedUrl) signed[d.path] = d.signedUrl; });
  }
  const map = {};
  Object.entries(signed).forEach(([p, u]) => { map[u] = p; });
  localStorage.setItem(URLMAP_KEY, JSON.stringify(map));
  return walk(state, (s) => (s.startsWith('sb:') && signed[s.slice(3)] ? signed[s.slice(3)] : s));
}

/* ---------- voice recordings: IndexedDB on the device <-> storage ---------- */

function audioDb() {
  return new Promise((resolve) => {
    const q = indexedDB.open('tyibh-audio', 1);
    q.onupgradeneeded = () => q.result.createObjectStore('aud');
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => resolve(null);
  });
}

export async function pullAudio(uid) {
  const { data, error } = await sb.storage.from(BUCKET).list(`${uid}/audio`, { limit: 200 });
  if (error || !data) return;
  const db = await audioDb();
  if (!db) return;
  await new Promise((r) => { const tx = db.transaction('aud', 'readwrite'); tx.objectStore('aud').clear(); tx.oncomplete = r; tx.onerror = r; });
  for (const f of data) {
    if (!f.name || f.name.startsWith('.')) continue;
    const { data: blob } = await sb.storage.from(BUCKET).download(`${uid}/audio/${f.name}`);
    if (!blob) continue;
    const id = f.name.replace(/\.[^.]+$/, '');
    await new Promise((r) => { const tx = db.transaction('aud', 'readwrite'); tx.objectStore('aud').put(blob, id); tx.oncomplete = r; tx.onerror = r; });
  }
}

export async function pushAudio(uid, id, blob) {
  const safe = String(id).replace(/[^a-zA-Z0-9_-]/g, '');
  const { data } = await sb.storage.from(BUCKET).list(`${uid}/audio`, { search: safe });
  const old = (data || []).filter((f) => f.name.replace(/\.[^.]+$/, '') === safe).map((f) => `${uid}/audio/${f.name}`);
  if (old.length) await sb.storage.from(BUCKET).remove(old);
  if (!blob) return;
  const ext = /mp4|m4a|aac/.test(blob.type) ? 'm4a' : /mpeg|mp3/.test(blob.type) ? 'mp3' : 'webm';
  const { error } = await sb.storage.from(BUCKET).upload(`${uid}/audio/${safe}.${ext}`, blob, { upsert: true, contentType: blob.type || 'audio/webm' });
  if (error) throw error;
}

/* ---------- the state row ---------- */

export async function pullState(uid) {
  const { data, error } = await sb.from('app_state').select('state, updated_at').eq('user_id', uid).maybeSingle();
  if (error) throw error;
  return data;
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
    const local = await fromCloud(row.state);
    localStorage.setItem(STATE_KEY, JSON.stringify(local));
    localStorage.setItem('tyibh-synced-at', row.updated_at);
  } else {
    // First visit: the app starts fresh; the first save creates the row.
    localStorage.removeItem(STATE_KEY);
    localStorage.removeItem('tyibh-synced-at');
  }
  await pullAudio(user.id);
  localStorage.setItem('tyibh-uid', user.id);
}
