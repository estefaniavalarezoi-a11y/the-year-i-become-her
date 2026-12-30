import { sb, currentUser, hydrate } from './cloud.js';

const $ = (s) => document.querySelector(s);
const msg = (t, err = false) => { $('#msg').textContent = t; $('#msg').classList.toggle('err', err); };
// Opened from the Home Screen or Dock: the email link opens in the browser, so this window signs in with the code.
const inApp = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
if (inApp) { $('#fine').textContent = 'No password. We email you a code to sign in.'; $('#go').textContent = '✦ Send my code'; }
function showCode() { $('#codeForm').hidden = false; $('#haveCode').hidden = true; setTimeout(() => $('#code').focus(), 50); }
$('#haveCode').addEventListener('click', showCode);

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
    if (/signups? not allowed|otp_disabled|not allowed/i.test(error.message)) return msg('This email isn’t on the list yet ✦ Use the email you bought with. If you just bought, give it a minute and check your inbox.', true);
    const busy = /rate limit|too many|seconds/i.test(error.message);
    return msg(busy ? 'Too many links for now ✦ Use the last email you got, or try again in about an hour.' : error.message, true);
  }
  if (inApp) { msg('✦ Check your email for your code.'); showCode(); }
  else { msg('✦ Check your email and tap the link to open your page. You can close this tab.'); $('#haveCode').hidden = false; }
});

$('#codeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#email').value.trim(), token = $('#code').value.replace(/\D/g, '');
  if (!email) return msg('Type your email above first ✦', true);
  if (token.length < 6) return msg('Type the 6 numbers from your email ✦', true);
  $('#goCode').disabled = true;
  msg('Checking your code…');
  const { data, error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
  $('#goCode').disabled = false;
  if (error) return msg('That code didn’t work ✦ Check it, or ask for a new one above.', true);
  if (data && data.user) openApp(data.user);
});

start();
