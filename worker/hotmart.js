// Hotmart buyers only.
// Hotmart calls POST /api/hotmart when a sale changes. We then:
//   approved  -> make (or re-open) the buyer's account and have Supabase email her a personal sign-in link
//   refunded / chargeback -> close that account (only accounts this webhook opened)
// Sign-up in Supabase is switched OFF, so an email that never bought cannot get in.
// Secrets (set in Cloudflare, never in the code): HOTMART_HOTTOK, SUPABASE_SERVICE_KEY.
// Optional secret: HOTMART_PRODUCT_ID (ignore sales of any other product).

const SUPABASE_URL = 'https://yvvxmkcppwrlugdnwtaw.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_6CR3JuEmBAUGsLq5onUItA_Pp4FBnOj';

const GRANT = new Set(['PURCHASE_APPROVED', 'PURCHASE_COMPLETE']);
const REVOKE = new Set(['PURCHASE_REFUNDED', 'PURCHASE_CHARGEBACK', 'PURCHASE_CANCELED']);

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', enc.encode(String(s || '')))));
  const A = new Uint8Array(x), B = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < A.length; i++) diff |= A[i] ^ B[i];
  return diff === 0;
}

async function emailKey(email) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  return '_system/buyers/' + [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('') + '.json';
}

const admin = (env, path, init = {}) => fetch(SUPABASE_URL + '/auth/v1/admin' + path, {
  ...init,
  headers: { apikey: env.SUPABASE_SERVICE_KEY, authorization: 'Bearer ' + env.SUPABASE_SERVICE_KEY, 'content-type': 'application/json' },
});

async function findUser(env, email) {
  for (let page = 1; page <= 30; page++) {
    const r = await admin(env, `/users?page=${page}&per_page=1000`);
    if (!r.ok) throw new Error('list users ' + r.status);
    const { users } = await r.json();
    const hit = (users || []).find((u) => (u.email || '').toLowerCase() === email);
    if (hit) return hit;
    if (!users || users.length < 1000) return null;
  }
  return null;
}

// Returns { user, existed }
async function ensureUser(env, email) {
  const r = await admin(env, '/users', { method: 'POST', body: JSON.stringify({ email, email_confirm: true }) });
  if (r.ok) return { user: await r.json(), existed: false };
  const err = await r.json().catch(() => ({}));
  if (r.status === 422 || err.error_code === 'email_exists') {
    const user = await findUser(env, email);
    if (user) return { user, existed: true };
  }
  throw new Error('create user ' + r.status);
}

async function sendLink(env, email, origin) {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(origin + '/')}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_ANON_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ email, create_user: false }),
  });
  if (!r.ok) throw new Error('send link ' + r.status);
}

export async function hotmart(env, request, origin) {
  if (request.method !== 'POST') return json({ error: 'post only' }, 405);
  if (!env.HOTMART_HOTTOK || !env.SUPABASE_SERVICE_KEY) return json({ error: 'not set up yet' }, 503);

  let body;
  try { body = JSON.parse((await request.text()).slice(0, 200000)); } catch { return json({ error: 'bad body' }, 400); }
  const token = request.headers.get('x-hotmart-hottok') || body.hottok || '';
  if (!(await sameSecret(token, env.HOTMART_HOTTOK))) return json({ error: 'no' }, 401);

  const event = String(body.event || '');
  const data = body.data || {};
  const email = String((data.buyer && data.buyer.email) || '').trim().toLowerCase();
  const transaction = String((data.purchase && data.purchase.transaction) || '');
  const productId = String((data.product && data.product.id) || '');

  if (!GRANT.has(event) && !REVOKE.has(event)) return json({ ok: true, ignored: event });
  if (env.HOTMART_PRODUCT_ID && productId && productId !== String(env.HOTMART_PRODUCT_ID)) return json({ ok: true, ignored: 'other product' });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'no email' }, 400);
  if (email.endsWith('@example.com')) return json({ ok: true, ignored: 'test buyer' }); // Hotmart's "send test" button

  const key = await emailKey(email);
  const prev = await (await env.MEDIA.get(key))?.json().catch(() => null);
  const save = (o) => env.MEDIA.put(key, JSON.stringify({ email, at: new Date().toISOString(), event, ...o }), { httpMetadata: { contentType: 'application/json' } });

  if (GRANT.has(event)) {
    if (prev && prev.status === 'active') return json({ ok: true, already: true });
    const { user, existed } = await ensureUser(env, email);
    const wasBanned = !!(user.banned_until && new Date(user.banned_until) > new Date());
    if (wasBanned) {
      const r = await admin(env, '/users/' + user.id, { method: 'PUT', body: JSON.stringify({ ban_duration: 'none' }) });
      if (!r.ok) throw new Error('unban ' + r.status);
    }
    await sendLink(env, email, origin);
    // An account that was there before any sale (the owner's, a tester's) is never closed by a refund.
    const ours = prev ? prev.ours !== false : !existed || wasBanned;
    await save({ status: 'active', uid: user.id, transaction, ours });
    return json({ ok: true, granted: true });
  }

  // refund / chargeback / cancel: only close accounts this webhook opened, and only for the same sale
  if (!prev || prev.ours === false) return json({ ok: true, kept: true });
  if (prev.transaction && transaction && prev.transaction !== transaction) return json({ ok: true, kept: 'other sale' });
  if (prev.status === 'revoked') return json({ ok: true, already: true });
  if (prev.uid) {
    const r = await admin(env, '/users/' + prev.uid, { method: 'PUT', body: JSON.stringify({ ban_duration: '876000h' }) });
    if (!r.ok) throw new Error('ban ' + r.status);
  }
  await save({ status: 'revoked', uid: prev.uid, transaction: prev.transaction, ours: true });
  return json({ ok: true, revoked: true });
}

// Used by the media API: a closed account stops reaching its photos at once.
export async function isRevoked(env, email) {
  if (!email) return false;
  const obj = await env.MEDIA.get(await emailKey(String(email).toLowerCase()));
  if (!obj) return false;
  const rec = await obj.json().catch(() => null);
  return !!rec && rec.status === 'revoked';
}
