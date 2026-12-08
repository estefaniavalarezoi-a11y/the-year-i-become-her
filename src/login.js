import { sb, currentUser, hydrate } from './cloud.js';

const $ = (s) => document.querySelector(s);
const msg = (t, err = false) => { $('#msg').textContent = t; $('#msg').classList.toggle('err', err); };

async function openApp(user) {
  msg('Opening your universe…');
  document.body.classList.add('loading');
  try {
    await hydrate(user);
    location.replace('/app.html');
  } catch (e) {
    document.body.classList.remove('loading');
    msg('Could not load your page. Check your connection and try again.', true);
    console.error(e);
  }
}

async function start() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get('error_description')) {
    msg(params.get('error_description').replace(/\+/g, ' ') + '. Ask for a new link below.', true);
    history.replaceState(null, '', location.pathname);
  }
  const user = await currentUser();
  if (user) return openApp(user);
  document.body.classList.remove('loading');
  if (!params.get('error_description')) msg('');
  sb.auth.onAuthStateChange((event, session) => { if (event === 'SIGNED_IN' && session) openApp(session.user); });
}

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email').value.trim();
  if (!email) return;
  $('#go').disabled = true;
  msg('Sending…');
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + '/' } });
  $('#go').disabled = false;
  if (error) {
    const busy = /rate limit|too many|seconds/i.test(error.message);
    return msg(busy ? 'Too many links for now ✦ Use the last email you got, or try again in about an hour.' : error.message, true);
  }
  msg('✦ Check your email. Tap the link, or type the code below.');
  $('#codeForm').hidden = false;
  $('#code').focus();
});

$('#codeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email').value.trim(), token = $('#code').value.replace(/\s/g, '');
  if (!email || !token) return;
  $('#goCode').disabled = true;
  msg('Checking your code…');
  const { data, error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
  $('#goCode').disabled = false;
  if (error) return msg('That code did not work ✦ Check it, or ask for a new one above.', true);
  if (data && data.user) openApp(data.user);
});

start();
