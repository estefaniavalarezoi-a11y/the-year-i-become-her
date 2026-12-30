// Run: node --test worker/backup.test.mjs   (fake Supabase + fake R2)
import test from 'node:test';
import assert from 'node:assert/strict';
import { backup } from './backup.js';

const U = (n) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
function setup(nUsers, fail) {
  const store = new Map();
  globalThis.fetch = async (url, init) => {
    if (fail) return new Response('{}', { status: 401 });
    const [a, b] = init.headers.range.split('-').map(Number);
    const rows = Array.from({ length: nUsers }, (_, i) => ({ user_id: U(i), state: { i }, updated_at: 'x' })).slice(a, b + 1);
    return new Response(JSON.stringify(rows));
  };
  const MEDIA = {
    put: async (k, v) => { store.set(k, v); },
    delete: async (k) => { store.delete(k); },
    list: async ({ prefix }) => ({ objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
  };
  return { env: { SUPABASE_SERVICE_KEY: 'k', MEDIA }, store };
}
test('copies every account across pages and drops copies older than 14 days', async () => {
  const { env, store } = setup(45);
  store.set('_system/backups/2026-12-01/old.json', '1');
  store.set('_system/backups/2026-12-20/keep.json', '1');
  const r = await backup(env, new Date('2026-12-30T08:00:00Z'));
  assert.equal(r.count, 45);
  assert.ok(store.has('_system/backups/2026-12-30/' + U(44) + '.json'));
  assert.ok(!store.has('_system/backups/2026-12-01/old.json'));
  assert.ok(store.has('_system/backups/2026-12-20/keep.json'));
  assert.equal(JSON.parse(store.get('_system/backups/last.json')).ok, true);
});
test('a failure is recorded, not thrown', async () => {
  const { env, store } = setup(1, true);
  assert.equal((await backup(env, new Date('2026-12-30T08:00:00Z'))).ok, false);
  assert.equal(JSON.parse(store.get('_system/backups/last.json')).ok, false);
});
