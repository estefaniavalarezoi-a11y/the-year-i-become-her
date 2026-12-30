// Nightly safety copy of everyone's written data (Supabase app_state) into R2.
// Reading Supabase every day also counts as activity, so the free project is never paused for being idle.
// Copies live under _system/backups/ — the public routes only serve <user id>/img|audio/..., so these are never reachable.
// Needs the Worker secret SUPABASE_SERVICE_KEY (the same one the Hotmart webhook uses).

const SUPABASE_URL = 'https://yvvxmkcppwrlugdnwtaw.supabase.co';
const KEEP_DAYS = 14;
const PAGE = 20; // ~600 KB per heavy account, so a small page keeps memory low

export async function backup(env, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  try {
    if (!env.SUPABASE_SERVICE_KEY) throw new Error('SUPABASE_SERVICE_KEY is not set');
    let count = 0, bytes = 0;
    for (let from = 0; ; from += PAGE) {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/app_state?select=user_id,state,updated_at&order=user_id`, {
        headers: { apikey: env.SUPABASE_SERVICE_KEY, range: `${from}-${from + PAGE - 1}`, 'range-unit': 'items' },
      });
      if (!r.ok) throw new Error('read app_state ' + r.status);
      const rows = await r.json();
      for (const row of rows) {
        if (!/^[0-9a-f-]{36}$/.test(row.user_id)) continue;
        const body = JSON.stringify(row);
        await env.MEDIA.put(`_system/backups/${day}/${row.user_id}.json`, body, { httpMetadata: { contentType: 'application/json' } });
        count++; bytes += body.length;
      }
      if (rows.length < PAGE) break;
    }
    await prune(env, now);
    await env.MEDIA.put('_system/backups/last.json', JSON.stringify({ at: now.toISOString(), day, accounts: count, bytes, ok: true }));
    return { ok: true, count };
  } catch (e) {
    console.error('backup failed', e);
    await env.MEDIA.put(`_system/errors/${day}/backup-${now.toISOString().slice(11, 19).replace(/:/g, '')}.json`,
      JSON.stringify({ at: now.toISOString(), where: 'nightly-backup', msg: String(e && e.message || e).slice(0, 300) }, null, 2)).catch(() => {});
    await env.MEDIA.put('_system/backups/last.json', JSON.stringify({ at: now.toISOString(), day, ok: false, msg: String(e && e.message || e).slice(0, 300) })).catch(() => {});
    if (env.RESEND_KEY && env.ALERT_TO) {
      await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + env.RESEND_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: 'Become Her alerts <onboarding@resend.dev>', to: [env.ALERT_TO], subject: 'Nightly backup failed', text: `The nightly backup failed on ${day}: ${e && e.message}` }),
      }).catch(() => {});
    }
    return { ok: false };
  }
}

async function prune(env, now) {
  const cutoff = new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  const days = new Set();
  let cursor;
  do {
    const page = await env.MEDIA.list({ prefix: '_system/backups/', cursor, limit: 1000 });
    for (const o of page.objects) {
      const d = o.key.split('/')[2];
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff) await env.MEDIA.delete(o.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
