// After `vite build`: put the Worker next to the site so Cloudflare Pages can run it too
// (Pages looks for dist/_worker.js/index.js). The Worker project ignores this folder (.assetsignore).
import { mkdirSync, readdirSync, copyFileSync } from 'node:fs';
const out = 'dist/_worker.js';
mkdirSync(out, { recursive: true });
for (const f of readdirSync('worker')) if (f.endsWith('.js') && !f.includes('.test.')) copyFileSync('worker/' + f, `${out}/${f}`);
