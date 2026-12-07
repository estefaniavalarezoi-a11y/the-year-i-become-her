# The Year I Become Her

Private vision board app for 2027: dream board, daily plan, habits, gratitude, manifestation studio with your own recorded voice, and a calendar of the year.

## How it works

- `index.html` + `src/login.js`: sign-in with a magic link (no password). After sign-in it loads your saved page from the cloud and opens `app.html`.
- `app.html`: the app itself. It is generated from the design prototype with `python3 build-app.py <prototype.html> app.html`.
- `src/sync.js`: every save in the app also goes to Supabase. Photos are uploaded to a private bucket; voice recordings too.
- `supabase/setup.sql`: tables, row level security and private storage. Run it once in the Supabase SQL editor.

Each person only ever sees her own row and her own storage folder, so the same code works for many users.

## Setup

1. Put your Supabase Project URL and anon (publishable) key in `src/config.js`.
2. Run `supabase/setup.sql` in Supabase.
3. In Supabase > Authentication > URL Configuration, set Site URL to your Netlify address and add it to Redirect URLs.
4. Connect this repository in Netlify (build: `npm run build`, publish: `dist`).
