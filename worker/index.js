import { backup } from './backup.js';

// Private photos and voice recordings, stored in Cloudflare R2.
// Every person can only reach her own folder: <user id>/...
// Sign-in stays in Supabase; this worker asks Supabase who the token belongs to.

const SUPABASE_URL = 'https://yvvxmkcppwrlugdnwtaw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_6CR3JuEmBAUGsLq5onUItA_Pp4FBnOj';
const KEY_OBJECT = '_system/sign-key';
const MAX_BYTES = 25 * 1024 * 1024;
const LINK_SECONDS = 60 * 60 * 24 * 7;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
const fail = (status, error) => json({ error }, status);

/* ---------- who is asking ---------- */

const who = new Map(); // token -> { uid, until }

async function userId(request, env) {
  const auth = request.headers.get('authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return null;
  if (env.LOCAL_TEST_AUTH === 'yes' && token.startsWith('test-')) return token.slice(5); // only in local tests (.dev.vars)
  const hit = who.get(token);
  if (hit && hit.until > Date.now()) return hit.uid;
  const r = await fetch(SUPABASE_URL + '/auth/v1/user', {
    headers: { apikey: SUPABASE_ANON_KEY, authorization: 'Bearer ' + token },
  });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u || !u.id) return null;
  if (who.size > 500) who.clear();
  who.set(token, { uid: u.id, until: Date.now() + 5 * 60 * 1000 });
  return u.id;
}

const safePath = (p) => typeof p === 'string' && /^[0-9a-f-]{36}\/(img|audio)\/[A-Za-z0-9_.-]{1,120}$/.test(p) && !p.includes('..');
const owns = (uid, p) => safePath(p) && p.startsWith(uid + '/');

/* ---------- signed links for <img> and <audio> (they can't send headers) ---------- */

let keyPromise = null;

function signKey(env) {
  if (!keyPromise) {
    keyPromise = (async () => {
      let obj = await env.MEDIA.get(KEY_OBJECT);
      let raw;
      if (obj) raw = new Uint8Array(await obj.arrayBuffer());
      else {
        raw = crypto.getRandomValues(new Uint8Array(32));
        await env.MEDIA.put(KEY_OBJECT, raw);
        obj = await env.MEDIA.get(KEY_OBJECT); // if two requests raced, use whichever won
        raw = new Uint8Array(await obj.arrayBuffer());
      }
      return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    })().catch((e) => { keyPromise = null; throw e; });
  }
  return keyPromise;
}

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function sign(env, path, exp) {
  const key = await signKey(env);
  return b64u(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(path + '|' + exp)));
}

async function linkFor(env, origin, path) {
  // Links last a week and change once a day, so the browser can keep them cached.
  const day = 86400;
  const exp = (Math.floor(Date.now() / 1000 / day) * day) + LINK_SECONDS;
  return `${origin}/m/${path}?e=${exp}&s=${await sign(env, path, exp)}`;
}

async function serve(env, url, request) {
  const path = decodeURIComponent(url.pathname.slice(3));
  const exp = Number(url.searchParams.get('e'));
  const sig = url.searchParams.get('s') || '';
  if (!safePath(path) || !exp || exp < Date.now() / 1000) return fail(403, 'expired');
  if (sig !== await sign(env, path, exp)) return fail(403, 'bad link');
  const range = request.headers.get('range');
  const obj = await env.MEDIA.get(path, range ? { range: request.headers } : undefined);
  if (!obj) return fail(404, 'not found');
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('etag', obj.httpEtag);
  h.set('accept-ranges', 'bytes');
  h.set('cache-control', 'private, max-age=604800, immutable');
  if (range && obj.range) {
    const start = obj.range.offset ?? 0;
    const len = obj.range.length ?? (obj.size - start);
    h.set('content-range', `bytes ${start}-${start + len - 1}/${obj.size}`);
    h.set('content-length', String(len));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set('content-length', String(obj.size));
  return new Response(obj.body, { headers: h });
}

/* ---------- problems on someone's page: kept in R2, and a short email to the owner ---------- */

async function report(env, uid, request) {
  let b = {};
  try { b = JSON.parse((await request.text()).slice(0, 6000)); } catch {}
  const clip = (v, n) => String(v || '').slice(0, n);
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const note = {
    at: now.toISOString(), user: uid, where: clip(b.where, 40), msg: clip(b.msg, 300), stack: clip(b.stack, 1500),
    page: clip(b.page, 60), app: !!b.app, ua: clip(b.ua, 200),
  };
  const id = now.toISOString().slice(11, 19).replace(/:/g, '') + '-' + uid.slice(0, 8) + '-' + Math.random().toString(36).slice(2, 6);
  await env.MEDIA.put(`_system/errors/${day}/${id}.json`, JSON.stringify(note, null, 2), { httpMetadata: { contentType: 'application/json' } });

  // One email per kind of problem per day, at most 20 a day.
  if (env.RESEND_KEY && env.ALERT_TO) {
    const sig = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(note.where + '|' + note.msg))).slice(0, 16);
    const mark = `_system/alerts/${day}/${sig}`;
    if (!(await env.MEDIA.head(mark))) {
      const today = await env.MEDIA.list({ prefix: `_system/alerts/${day}/`, limit: 25 });
      if (today.objects.length < 20) {
        await env.MEDIA.put(mark, '1');
        const text = `Something went wrong on a customer's page.\n\nWhen: ${note.at}\nWhere: ${note.where} (${note.page}${note.app ? ', Home Screen app' : ''})\nProblem: ${note.msg}\nAccount: ${uid}\nDevice: ${note.ua}\n\nAll details are in R2 → tyibh-media → _system/errors/${day}/\nYou'll get one email per kind of problem per day.`;
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + env.RESEND_KEY, 'content-type': 'application/json' },
          body: JSON.stringify({ from: 'Become Her alerts <onboarding@resend.dev>', to: [env.ALERT_TO], subject: 'A customer hit a problem: ' + note.msg.slice(0, 60), text }),
        }).catch(() => {});
      }
    }
  }
  return json({ ok: true });
}

/* ---------- the API the page talks to ---------- */

async function api(env, url, request) {
  const uid = await userId(request, env);
  if (!uid) return fail(401, 'sign in again');
  const route = url.pathname.slice(5); // after /api/

  if (route === 'report' && request.method === 'POST') return report(env, uid, request);

  if (route === 'sign' && request.method === 'POST') {
    const { paths } = await request.json();
    if (!Array.isArray(paths) || paths.length > 500) return fail(400, 'bad request');
    const links = {};
    for (const p of paths) if (owns(uid, p)) links[p] = await linkFor(env, url.origin, p);
    return json({ links });
  }

  if (route === 'list' && request.method === 'GET') {
    const kind = url.searchParams.get('kind') === 'img' ? 'img' : 'audio';
    const out = [];
    let cursor;
    do {
      const page = await env.MEDIA.list({ prefix: `${uid}/${kind}/`, cursor, limit: 500 });
      page.objects.forEach((o) => out.push({ path: o.key, size: o.size }));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return json({ files: out });
  }

  if (route.startsWith('file/')) {
    const path = decodeURIComponent(route.slice(5));
    if (!owns(uid, path)) return fail(403, 'not yours');
    if (request.method === 'PUT') {
      const size = Number(request.headers.get('content-length') || 0);
      if (size > MAX_BYTES) return fail(413, 'too big');
      const body = await request.arrayBuffer();
      if (body.byteLength > MAX_BYTES) return fail(413, 'too big');
      await env.MEDIA.put(path, body, { httpMetadata: { contentType: request.headers.get('content-type') || 'application/octet-stream' } });
      return json({ ok: true, path });
    }
    if (request.method === 'DELETE') {
      await env.MEDIA.delete(path);
      return json({ ok: true });
    }
    if (request.method === 'GET') {
      const obj = await env.MEDIA.get(path);
      if (!obj) return fail(404, 'not found');
      const h = new Headers();
      obj.writeHttpMetadata(h);
      h.set('cache-control', 'no-store');
      return new Response(obj.body, { headers: h });
    }
  }
  return fail(404, 'unknown');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await api(env, url, request);
      if (url.pathname.startsWith('/m/') && (request.method === 'GET' || request.method === 'HEAD')) return await serve(env, url, request);
    } catch (e) {
      console.error(e);
      return fail(500, 'something went wrong');
    }
    return env.ASSETS.fetch(request);
  },
  // Daily: copy everyone's text data to R2 and touch Supabase so it never pauses.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(backup(env));
  },
};
