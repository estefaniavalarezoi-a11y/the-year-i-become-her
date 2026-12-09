import { sb } from './cloud.js';

// When something breaks on someone's page, a short note goes to the owner (no personal content, only the error).
const seen = new Set();
let sent = 0;

export async function report(where, err) {
  try {
    const msg = String((err && (err.message || err.reason)) || err || 'unknown').slice(0, 300);
    const sig = where + '|' + msg;
    if (seen.has(sig) || sent >= 5 || !navigator.onLine) return;
    seen.add(sig);
    sent += 1;
    const { data } = await sb.auth.getSession();
    if (!data.session) return;
    await fetch('/api/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + data.session.access_token },
      body: JSON.stringify({
        where,
        msg,
        stack: String((err && err.stack) || '').slice(0, 1500),
        page: location.pathname,
        ua: navigator.userAgent.slice(0, 200),
        app: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
      }),
      keepalive: true,
    });
  } catch {}
}

addEventListener('error', (e) => {
  if (!e.error && !e.message) return; // a picture or file that failed to load, not a bug
  report('page', e.error || e.message);
});
addEventListener('unhandledrejection', (e) => report('page', e.reason));
