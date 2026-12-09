import { sb, STATE_KEY, toCloud, pushState, pullStamp, pushAudio, hydrate } from './cloud.js';
import { report } from './report.js';

const uid = localStorage.getItem('tyibh-uid');
let pending = null;
let timer = 0;
let busy = false;
let fails = 0;
// Nothing is sent until this device has checked the cloud for a newer copy.
let ready = false;
const newer = (a, b) => !!a && (!b || Date.parse(a) > Date.parse(b) + 1000);
const reveal = () => document.documentElement.classList.remove('tyb-wait');

function status(text) {
  document.querySelectorAll('.me small').forEach((el) => { el.textContent = text; });
  const saved = document.getElementById('saved');
  if (saved) saved.textContent = text;
}

async function flush() {
  clearTimeout(timer);
  if (busy || pending === null) return;
  if (!ready) { timer = setTimeout(flush, 600); return; }
  busy = true;
  const raw = pending;
  pending = null;
  status('Saving…');
  try {
    const state = await toCloud(JSON.parse(raw), uid);
    const at = await pushState(uid, state);
    localStorage.setItem('tyibh-synced-at', at);
    fails = 0;
    status('All changes saved ✓');
  } catch (e) {
    console.error(e);
    fails += 1;
    if (fails === 3) report('save', e);
    if (pending === null) pending = raw;
    status(navigator.onLine ? 'Not saved yet, retrying…' : 'Offline, will save when back');
    timer = setTimeout(flush, 8000);
  } finally {
    busy = false;
    if (pending !== null && !timer) timer = setTimeout(flush, 1200);
  }
}

function schedule(raw) {
  pending = raw;
  clearTimeout(timer);
  timer = setTimeout(flush, 1200);
}

// Every save the app makes also goes to the cloud.
const setItem = Storage.prototype.setItem;
Storage.prototype.setItem = function (k, v) {
  setItem.call(this, k, v);
  if (this === localStorage && k === STATE_KEY && uid) schedule(v);
};

// Voice recordings follow the same path.
addEventListener('tyibh-audio', (e) => {
  const { id, blob } = e.detail || {};
  if (!id || !uid) return;
  status('Saving your voice…');
  pushAudio(uid, id, blob)
    .then(() => status('All changes saved ✓'))
    .catch((err) => { console.error(err); report('voice', err); status('Voice not saved, try again'); });
});

// Coming back to the app: save what's waiting, or bring in changes made on another device.
let lastCheck = 0;
async function checkNewer() {
  if (!ready || pending !== null || busy || !uid || Date.now() - lastCheck < 4000) return;
  lastCheck = Date.now();
  try {
    const stamp = await pullStamp(uid);
    const mine = localStorage.getItem('tyibh-synced-at') || '';
    if (newer(stamp, mine)) {
      const { data } = await sb.auth.getSession();
      if (data.session) { await hydrate(data.session.user); location.reload(); }
    }
  } catch (e) { console.error(e); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else checkNewer(); });
addEventListener('focus', checkNewer);
addEventListener('pageshow', (e) => { if (e.persisted) checkNewer(); });
addEventListener('online', flush);
addEventListener('pagehide', flush);

async function signOut() {
  await flush();
  await sb.auth.signOut();
  ['tyibh-uid', 'tyibh-synced-at', 'tyibh-urlmap', 'tyibh-audio-r2', 'tyibh-before-sync', STATE_KEY].forEach((k) => localStorage.removeItem(k));
  try { indexedDB.deleteDatabase('tyibh-audio'); } catch {}
  location.replace('/');
}

function addSignOut() {
  const css = document.createElement('style');
  css.textContent = '.signout{background:none;border:0;padding:4px 0 0;min-height:0;font-size:12px;color:var(--mute);text-decoration:underline;cursor:pointer}';
  document.head.appendChild(css);
  const mk = () => { const b = document.createElement('button'); b.className = 'signout'; b.type = 'button'; b.textContent = 'Sign out'; b.addEventListener('click', signOut); return b; };
  const me = document.querySelector('.me > span:last-child');
  if (me) me.appendChild(mk());
  const head = document.querySelector('#drawer header');
  if (head) head.insertBefore(mk(), head.querySelector('[data-act="close"]'));
}

(async () => {
  const { data } = await sb.auth.getSession();
  if (!data.session || !uid || data.session.user.id !== uid) { location.replace('/'); return; }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addSignOut); else addSignOut();
  // Opening the page: if another device saved something newer, bring it in before anything is saved from here.
  try {
    const stamp = await pullStamp(uid);
    const mine = localStorage.getItem('tyibh-synced-at') || '';
    if (newer(stamp, mine)) {
      pending = null;
      await hydrate(data.session.user);
      location.reload();
      return;
    }
    // Photos added on this device are kept in full inside the browser until they are uploaded.
    // Once a visit: upload them, then keep only light links, so the browser's space never fills up.
    const raw = localStorage.getItem(STATE_KEY) || '';
    if (raw.includes('"data:image/') && !sessionStorage.getItem('tyibh-lite')) {
      sessionStorage.setItem('tyibh-lite', '1');
      const at = await pushState(uid, await toCloud(JSON.parse(raw), uid));
      localStorage.setItem('tyibh-synced-at', at);
      pending = null;
      await hydrate(data.session.user);
      location.reload();
      return;
    }
  } catch (e) { console.error(e); report('sync-open', e); }
  ready = true;
  lastCheck = Date.now();
  reveal();
  if (pending !== null) flush();
  // First visit: store the starting page right away so it exists in the cloud.
  if (!localStorage.getItem('tyibh-synced-at')) {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) schedule(raw);
  }
})();
