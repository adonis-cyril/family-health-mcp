// Google sign-in and Google Health API calls. Refresh tokens are encrypted with TOKEN_KEY
// before they are stored, and access tokens stay in memory. Nothing here logs tokens or emails.
import {family, linkKey, readLink} from './people.mjs';

const SCOPE = 'https://www.googleapis.com/auth/googlehealth.';
export const HEALTH_SCOPES = ['activity_and_fitness', 'health_metrics_and_measurements', 'sleep', 'nutrition', 'irn', 'profile', 'settings'].map(name => `${SCOPE}${name}.readonly`);
const API = 'https://health.googleapis.com/';
const accessCache = new Map();

export class GoogleError extends Error {}
export class ReconnectRequired extends GoogleError {}
export class PermissionDenied extends GoogleError {}

export function keyReady(env) {
  try { return atob(env.TOKEN_KEY || '').length === 32; } catch { return false; }
}

const shortScope = scope => scope.slice(SCOPE.length).replace('.readonly', '');
export const missingPermissions = scopes => HEALTH_SCOPES.filter(s => !scopes.includes(s)).map(shortScope);

const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function tokenKey(env) {
  if (!keyReady(env)) throw new GoogleError('The TOKEN_KEY secret is missing or wrong. Run the setup script again.');
  return crypto.subtle.importKey('raw', fromBase64(env.TOKEN_KEY), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encrypt(env, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({name: 'AES-GCM', iv}, await tokenKey(env), new TextEncoder().encode(plaintext));
  return toBase64(iv) + '.' + toBase64(new Uint8Array(sealed));
}

async function decrypt(env, sealed) {
  const [iv, data] = sealed.split('.');
  const key = await tokenKey(env);
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv: fromBase64(iv)}, key, fromBase64(data)));
  } catch {
    throw new GoogleError('TOKEN_KEY changed since this person connected, so their saved sign-in cannot be read. Connect them again with health_connect_link.');
  }
}

export const callbackUrl = origin => origin + '/google/callback';

export function consentUrl(env, origin, state) {
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: callbackUrl(origin), response_type: 'code',
    scope: ['openid', 'email', ...HEALTH_SCOPES].join(' '), access_type: 'offline', prompt: 'consent select_account', state,
  });
}

// Reads and refreshes are safe to repeat, so one retry covers a dropped connection or a
// Google 5xx. The one-use sign-in code is never retried.
async function fetchRetry(fetchImpl, url, init, what) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetchImpl(url, {redirect: 'manual', signal: AbortSignal.timeout(10000), ...init});
      if (attempt > 1 || ![500, 502, 503, 504].includes(res.status)) return res;
    } catch (error) {
      if (attempt > 1) throw new GoogleError(`Could not reach Google while ${what} (${error.message}). Try again in a minute.`);
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}

async function tokenRequest(env, fields, send) {
  const res = await send('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'manual', headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...fields}),
  });
  return {res, data: await res.json().catch(() => ({}))};
}

// The ID token comes straight from Google over TLS, so its payload can be read without
// checking the signature (OpenID Connect Core 3.1.3.7).
function verifiedEmail(idToken) {
  const payload = JSON.parse(atob(String(idToken || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  if (!payload.email || payload.email_verified !== true) throw new GoogleError('Google did not return a verified email address.');
  return String(payload.email).toLowerCase();
}

// The link is deleted only after success, so a person who cancelled or forgot to tick the
// boxes can open the same link again.
export async function finishConnect(env, origin, params, fetchImpl = fetch) {
  const link = await readLink(env, params.get('state'));
  if (!link) throw new GoogleError('This link expired or was already used. Ask for a new one.');
  if (params.get('error')) throw new GoogleError('Google sign-in was cancelled. Open the link again to retry.');
  const {res, data} = await tokenRequest(env, {code: params.get('code') || '', redirect_uri: callbackUrl(origin), grant_type: 'authorization_code'}, fetchImpl);
  if (!res.ok) throw new GoogleError(`Google refused the sign-in: ${data.error_description || data.error || res.status}`);
  const email = verifiedEmail(data.id_token);
  const scopes = String(data.scope || '').split(' ').filter(s => HEALTH_SCOPES.includes(s));
  if (!scopes.length) throw new GoogleError('No health permission was ticked. Open the invitation again and choose the data you agree to share.');
  if (!data.refresh_token) throw new GoogleError('Google returned no lasting sign-in. Remove this app at myaccount.google.com/connections, then open the link again.');
  const store = family(env);
  const existing = await store.person(link.id);
  if (existing && existing.email !== email) throw new GoogleError(`${existing.name} is already connected with a different Google account. Open the link again and pick that account, or disconnect ${existing.name} first.`);

  const identity = await fetchImpl(API + 'v4/users/me/identity', {redirect: 'manual', headers: {authorization: 'Bearer ' + data.access_token}});
  const identityText = await identity.text();
  if (!identity.ok) throw apiError(link, identity.status, identityText, identity.headers);
  const {healthUserId} = JSON.parse(identityText);
  if (!healthUserId) throw new GoogleError('Google Health returned no user ID for this account. Open the link again in a minute.');
  const person = {id: link.id, name: link.name, email, healthUserId, scopes, refresh: await encrypt(env, data.refresh_token), connectedAt: new Date().toISOString()};
  const result = await store.claim(await linkKey(env, params.get('state')), person);
  if (result === 'duplicate') throw new GoogleError('This Google account is already connected as another person.');
  if (result === 'different') throw new GoogleError('This person is connected with a different Google account.');
  if (result === 'revoking') throw new GoogleError('The previous sign-in is being removed. Try the link again in a minute.');
  if (result !== 'connected') throw new GoogleError('This link expired or was already used. Ask for a new one.');
  return {name: person.name, email, missing: missingPermissions(scopes)};
}

// Revoking at Google ends the permission itself. The saved sign-in is deleted either way.
export async function disconnect(env, person, fetchImpl = fetch) {
  const store = family(env);
  const nonce = crypto.randomUUID();
  if (!await store.remove(person.id, person.refresh, nonce)) throw new GoogleError('This sign-in changed. Check health_people before disconnecting again.');
  accessCache.delete(person.id);
  let revoked = false;
  try {
    const res = await fetchImpl('https://oauth2.googleapis.com/revoke', {method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({token: await decrypt(env, person.refresh)})});
    revoked = res.ok;
  } catch { /* reported below as revoked: false */ }
  finally { await store.finishRemoval(person.healthUserId, nonce); }
  return revoked;
}

// The cache is tied to the saved sign-in, so a reconnected person never gets an old token.
async function accessToken(env, person, fetchImpl) {
  if (person.needsReconnect) throw new ReconnectRequired('Google no longer accepts this sign-in. Reconnect with health_connect_link.');
  const cached = accessCache.get(person.id);
  if (cached && cached.refresh === person.refresh && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const {res, data} = await tokenRequest(env, {refresh_token: await decrypt(env, person.refresh), grant_type: 'refresh_token'}, (url, init) => fetchRetry(fetchImpl, url, init, 'refreshing the sign-in'));
  if (data.error === 'invalid_grant') throw new ReconnectRequired(`Google no longer accepts the saved sign-in for ${person.name}. Reconnect with health_connect_link. If this happens every 7 days, the Google app is still in Testing: publish it.`);
  if (!res.ok || !data.access_token) throw new GoogleError(`Google could not refresh the sign-in for ${person.name} (${data.error || res.status}).`);
  accessCache.set(person.id, {refresh: person.refresh, token: data.access_token, expiresAt: Date.now() + (data.expires_in || 3600) * 1000});
  return data.access_token;
}

function apiError(person, status, body, headers) {
  let detail = {};
  try { detail = JSON.parse(body).error || {}; } catch { /* not JSON: report the status only */ }
  if ((detail.details || []).some(d => d.reason === 'ACCOUNT_NOT_LINKED')) return new GoogleError(`${person.name}'s Google account has no Google Health profile. Install the Google Health app, sign in there with the same Google account, then connect again.`);
  if (status === 401) { accessCache.delete(person.id); return new GoogleError(`The Google sign-in for ${person.name} is no longer valid. Reconnect with health_connect_link.`); }
  if (status === 403 && (detail.details || []).some(d => d.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')) return new PermissionDenied('Permission not granted for this part of the profile.');
  if (status === 429) return new GoogleError(`Google Health rate limit hit. Retry in ${headers.get('retry-after') || 60} seconds, with a smaller range.`);
  return new GoogleError(`Google Health API ${status}: ${detail.message || body.slice(0, 400)}`);
}

// Only a person's own data (users/me), and only reads. Rollups are reads that Google takes as POST.
export async function googleRequest(env, person, path, {query, body, beta} = {}, fetchImpl = fetch) {
  const base = API + (beta ? 'v4beta/' : 'v4/');
  const url = new URL(path, base);
  if (!url.href.startsWith(base) || !/^users\/me([/:?]|$)/.test(url.href.slice(base.length))) throw new GoogleError('Only users/me paths of the Google Health API are allowed.');
  if (body && !/:(rollUp|dailyRollUp)$/.test(url.pathname)) throw new GoogleError('This server only reads. A body is accepted for :rollUp and :dailyRollUp only.');
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  const token = await accessToken(env, person, fetchImpl);
  const res = await fetchRetry(fetchImpl, url.href, {
    method: body ? 'POST' : 'GET',
    headers: {authorization: 'Bearer ' + token, accept: 'application/json', ...(body && {'content-type': 'application/json'})},
    ...(body && {body: JSON.stringify(body)}),
  }, `reading ${path}`);
  const text = await res.text();
  if (!res.ok) throw apiError(person, res.status, text, res.headers);
  return text ? JSON.parse(text) : {};
}
