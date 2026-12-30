// Run: node --test worker/hotmart.test.mjs   (fake Supabase + fake R2, nothing real is touched)
import test from 'node:test';
import assert from 'node:assert/strict';
import { hotmart, isRevoked } from './hotmart.js';

function setup(existing = []) {
  const users = existing.map((e, i) => ({ id: 'u-old-' + i, email: e }));
  const store = new Map(), calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url), m = init.method || 'GET';
    calls.push(m + ' ' + u.pathname);
    const ok = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
    if (u.pathname === '/auth/v1/admin/users' && m === 'POST') {
      const { email } = JSON.parse(init.body);
      if (users.find((x) => x.email === email)) return ok({ error_code: 'email_exists' }, 422);
      const n = { id: 'u-new-' + users.length, email }; users.push(n); return ok(n);
    }
    if (u.pathname === '/auth/v1/admin/users' && m === 'GET') return ok({ users });
    if (u.pathname.startsWith('/auth/v1/admin/users/') && m === 'PUT') {
      const x = users.find((y) => y.id === u.pathname.split('/').pop()); const b = JSON.parse(init.body);
      x.banned_until = b.ban_duration === 'none' ? null : '2999-01-01T00:00:00Z'; return ok(x);
    }
    if (u.pathname === '/auth/v1/otp') { calls.push('MAIL ' + JSON.parse(init.body).email + ' create_user=' + JSON.parse(init.body).create_user); return ok({}); }
    throw new Error('unexpected ' + url);
  };
  const MEDIA = {
    get: async (k) => store.has(k) ? { json: async () => JSON.parse(store.get(k)) } : null,
    put: async (k, v) => { store.set(k, v); },
  };
  return { env: { HOTMART_HOTTOK: 'tok', SUPABASE_SERVICE_KEY: 'svc', MEDIA }, users, calls };
}
const req = (event, email, tx = 'HP1', tok = 'tok') => new Request('https://x.dev/api/hotmart', {
  method: 'POST', headers: { 'x-hotmart-hottok': tok }, body: JSON.stringify({ event, data: { buyer: { email }, purchase: { transaction: tx }, product: { id: 1 } } }),
});
const go = async (env, r) => { const res = await hotmart(env, r, 'https://x.dev'); return [res.status, await res.json()]; };

test('wrong token is refused', async () => {
  const { env, users } = setup();
  assert.equal((await go(env, req('PURCHASE_APPROVED', 'a@b.com', 'HP1', 'nope')))[0], 401);
  assert.equal(users.length, 0);
});
test('approved: account made and exactly one email sent; repeat does nothing', async () => {
  const { env, users, calls } = setup();
  assert.deepEqual(await go(env, req('PURCHASE_APPROVED', 'Buyer@Mail.com')), [200, { ok: true, granted: true }]);
  assert.equal(users[0].email, 'buyer@mail.com');
  assert.equal(calls.filter((c) => c.startsWith('MAIL')).length, 1);
  assert.ok(calls.includes('MAIL buyer@mail.com create_user=false'));
  assert.equal((await go(env, req('PURCHASE_COMPLETE', 'buyer@mail.com')))[1].already, true);
  assert.equal(calls.filter((c) => c.startsWith('MAIL')).length, 1);
});
test('refund closes a buyer, a new purchase reopens her', async () => {
  const { env, users } = setup();
  await go(env, req('PURCHASE_APPROVED', 'b@x.com'));
  assert.equal((await go(env, req('PURCHASE_REFUNDED', 'b@x.com')))[1].revoked, true);
  assert.ok(users[0].banned_until);
  assert.equal(await isRevoked(env, 'b@x.com'), true);
  await go(env, req('PURCHASE_APPROVED', 'b@x.com', 'HP2'));
  assert.equal(users[0].banned_until, null);
  assert.equal(await isRevoked(env, 'b@x.com'), false);
});
test('existing accounts (owner, tester) are never closed by a refund', async () => {
  const { env, users } = setup(['estefi@x.com']);
  await go(env, req('PURCHASE_APPROVED', 'estefi@x.com'));
  assert.equal((await go(env, req('PURCHASE_REFUNDED', 'estefi@x.com')))[1].kept, true);
  assert.equal(users[0].banned_until, undefined);
});
test('refund of an older sale does not close a newer one', async () => {
  const { env, users } = setup();
  await go(env, req('PURCHASE_APPROVED', 'c@x.com', 'HP1'));
  assert.equal((await go(env, req('PURCHASE_REFUNDED', 'c@x.com', 'OTHER')))[1].kept, 'other sale');
  assert.equal(users[0].banned_until, undefined);
});
test('Hotmart test buyer and unknown events are ignored', async () => {
  const { env, users } = setup();
  assert.equal((await go(env, req('PURCHASE_APPROVED', 'test@example.com')))[1].ignored, 'test buyer');
  assert.equal((await go(env, req('PURCHASE_DELAYED', 'a@b.com')))[1].ignored, 'PURCHASE_DELAYED');
  assert.equal(users.length, 0);
});
