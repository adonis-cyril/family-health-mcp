// The sign-in an AI app goes through before it can read anything. Knowing the server's URL is
// not enough: the person must also type the private access code (the ACCESS_CODE secret).
import {OAuthError} from '@cloudflare/workers-oauth-provider';
import {escape, message, page, returnToApp} from './pages.mjs';

export const SCOPES = ['health', 'offline_access'];
const MIN_CODE = 20;
const normalize = code => String(code || '').toLowerCase().replace(/[\s-]/g, '');

export async function fingerprint(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

// The generated code has about 124 random bits, so guessing it is hopeless and no lockout is needed.
// A short hand-picked code would not be, so it is refused.
export const codeReady = env => normalize(env.ACCESS_CODE).length >= MIN_CODE;
const currentKey = env => fingerprint(normalize(env.ACCESS_CODE));

// Every sign-in remembers which code it used. Changing the code signs every app out.
export const signedIn = async (props, env) => codeReady(env) && Boolean(props?.key) && props.key === await currentKey(env);

export async function refuseOldCode({grantType, props, env}) {
  if (grantType === 'refresh_token' && !await signedIn(props, env)) throw new OAuthError('invalid_grant', {description: 'The access code changed. Connect again.'});
}

async function showForm(request, env) {
  const provider = env.OAUTH_PROVIDER;
  const auth = await provider.parseAuthRequest(request);
  if (!auth.codeChallenge || auth.codeChallengeMethod !== 'S256') throw new Error('This app does not support secure (PKCE) sign-in.');
  const app = await provider.describeConsent(auth);
  const consent = await provider.beginConsent(auth);
  const {protocol} = new URL(auth.redirectUri);
  const formAction = ['https:', 'http:'].includes(protocol) ? "'self'" : `'self' ${protocol}`;
  return page('Connect Family Health', `<p><strong>${escape(app.clientName)}</strong> wants to read the health data of everyone connected to this server. It can also invite or disconnect people. Only continue if you started this connection and recognize the destination.</p>
<p>Access will be sent to <strong>${escape(app.redirectHost)}</strong>.${app.redirectIsLoopback ? ' That is an app on this computer. Continue only if you just started this from it.' : ''}</p>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(consent.handle)}">
<label>Access code<input name="code" type="password" autocomplete="current-password" maxlength="200" required autofocus></label>
<button name="decision" value="allow">Connect</button><button name="decision" value="deny" formnovalidate>Cancel</button></form>`, {headers: consent.headers, formAction});
}

async function submitForm(request, env) {
  const provider = env.OAUTH_PROVIDER;
  if (request.headers.get('origin') !== new URL(request.url).origin) throw new Error('Start the connection again from your app.');
  const raw = await request.text();
  if (raw.length > 8192) throw new Error('Request too large.');
  const form = new URLSearchParams(raw);
  const handle = form.get('handle') || '';
  if (form.get('decision') === 'deny') {
    const denied = await provider.denyConsent(request, handle);
    return returnToApp(denied.redirectTo, denied.headers);
  }
  const key = await currentKey(env);
  if (await fingerprint(normalize(form.get('code'))) !== key) return message('Wrong access code', 'That code did not match. Press Back and try again.', 403);
  const approved = await provider.approveConsent(request, handle, {scope: SCOPES});
  // A fresh user ID per sign-in. The library drops older sign-ins of the same user and app, and
  // Claude uses one app ID for all its customers, so a shared user ID would let one relative's
  // sign-in disconnect another's.
  const {redirectTo} = await provider.completeAuthorization({request: approved.request, userId: crypto.randomUUID(), scope: approved.request.scope, metadata: {}, props: {key}});
  return returnToApp(redirectTo, approved.headers);
}

export async function authorize(request, env) {
  if (!codeReady(env)) return message('Not set up yet', 'This server has no access code. Run the setup script first.', 503);
  try {
    if (request.method === 'POST') return await submitForm(request, env);
    if (request.method === 'GET') return await showForm(request, env);
    return new Response(null, {status: 405, headers: {allow: 'GET, POST'}});
  } catch (error) {
    return message('Connection not completed', error.message || 'Start the connection again from your app.', 400);
  }
}
