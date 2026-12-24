import OAuthProvider from '@cloudflare/workers-oauth-provider';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {handleAlert} from './alerts.mjs';
import {callbackUrl, consentUrl, finishConnect, GoogleError, keyReady} from './google.mjs';
import {escape, message, page} from './pages.mjs';
import {readLink} from './people.mjs';
import {authorize, codeReady, fingerprint, refuseOldCode, SCOPES, signedIn} from './sign-in.mjs';
import {buildServer, SERVER_INFO} from './tools.mjs';

export {Family} from './family.mjs';

// Each request gets a fresh, stateless MCP server.
async function mcp(request, env, ctx) {
  const {origin} = new URL(request.url);
  if (!await signedIn(ctx.props, env)) {
    return Response.json({error: 'The access code changed. Connect again.'}, {status: 401,
      headers: {'www-authenticate': `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`}});
  }
  if (!ctx.auth?.scope?.includes('health')) return Response.json({error: 'Not authorized.'}, {status: 403});
  const server = buildServer(env, origin);
  const transport = new WebStandardStreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
  await server.connect(transport);
  try { return await transport.handleRequest(request); } finally { await server.close(); }
}

async function invitation(env, url) {
  const state = url.searchParams.get('state');
  const link = await readLink(env, state);
  if (!link) return message('Link expired', 'This link expired or was already used. Ask for a new one.', 410);
  // The forwarded link is not Google's OAuth state. Bind each callback to the
  // browser that saw the disclosure, including when several tabs are open.
  const proof = state + '.' + crypto.randomUUID();
  const challenge = await fingerprint(proof);
  const headers = new Headers({'set-cookie': `__Host-connect-${challenge}=${proof}; Max-Age=1800; Path=/; HttpOnly; Secure; SameSite=Lax`});
  return page(`Connect ${link.name}'s health data`, `<p><strong>Everyone who uses this Family Health server can read your past and future Google Health data</strong>, and so can the AI apps they connected to it: activity, sleep, heart and body measurements, nutrition, heart rhythm notifications, profile and settings. They cannot change any of it.</p>
<p>Choose the Google account you use in the Google Health app, and tick what you want to share. Google may warn that the app is not verified, because this is a private server and not a public product. Continue only if you know the person who sent you this link.</p>
<p>You can stop sharing at any time at myaccount.google.com/connections.</p>
<a class="button" href="${escape(consentUrl(env, url.origin, challenge))}">Continue with Google</a>`, {headers});
}

async function connected(request, env, url) {
  const challenge = url.searchParams.get('state');
  const prefix = '__Host-connect-' + challenge + '=';
  const proof = request.headers.get('cookie')?.split(/;\s*/).find(item => item.startsWith(prefix))?.slice(prefix.length);
  if (!proof || await fingerprint(proof) !== challenge) return message('Start again', 'Open your invitation in this browser and finish within 30 minutes.', 400);
  url.searchParams.set('state', proof.split('.')[0]);
  try {
    const {name, email, missing} = await finishConnect(env, url.origin, url.searchParams);
    return message('Google Health connected', `${email} is now connected as ${name}. ${missing.length ? `These permissions were not ticked: ${missing.join(', ')}. You can request a new link if you want to add them. ` : ''}You can close this tab.`, 200);
  } catch (error) {
    return message('Google Health not connected', error instanceof GoogleError ? error.message : 'Could not complete sign-in. Try the invitation again.', 400);
  }
}

async function site(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/authorize') return authorize(request, env);
  if (url.pathname === '/google/webhook') return handleAlert(request, env);
  if (request.method !== 'GET') return new Response('Not found', {status: 404});
  if (url.pathname === '/connect') return invitation(env, url);
  if (url.pathname === '/google/callback') return connected(request, env, url);
  if (url.pathname === '/') {
    const ready = Boolean(codeReady(env) && keyReady(env) && env.FAMILY && env.OAUTH_KV && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
    return Response.json({name: SERVER_INFO.name, version: SERVER_INFO.version, ready, mcp: url.origin + '/mcp', google_redirect_uri: callbackUrl(url.origin)});
  }
  return new Response('Not found', {status: 404});
}

export default {
  async fetch(request, env, ctx) {
    const {origin, pathname} = new URL(request.url);
    // DCR and consent create KV records before an app has authenticated.
    if (env.LOGIN_LIMIT && ['/authorize', '/oauth/register', '/connect', '/google/callback'].includes(pathname)) {
      const key = origin + ':' + (request.headers.get('cf-connecting-ip') || 'local');
      if (!(await env.LOGIN_LIMIT.limit({key})).success) return new Response('Try again in one minute.', {status: 429, headers: {'retry-after': '60'}});
    }
    // This server sends no notifications. A 405 stops apps from reopening a stream in a loop.
    if (pathname === '/mcp' && request.method === 'GET') return new Response('Use POST.', {status: 405, headers: {allow: 'POST'}});
    return new OAuthProvider({
      apiRoute: '/mcp', apiHandler: {fetch: mcp}, defaultHandler: {fetch: site},
      authorizeEndpoint: '/authorize', tokenEndpoint: '/oauth/token', clientRegistrationEndpoint: '/oauth/register', clientIdMetadataDocumentEnabled: true,
      scopesSupported: SCOPES, requiredScopes: ['health'], tokenExchangeCallback: refuseOldCode,
      // A sign-in lasts as long as it is used at least once every 90 days.
      accessTokenTTL: 8 * 3600, refreshTokenTTL: 90 * 86400, refreshTokenIdleTTL: 90 * 86400,
      resourceMetadata: {resource: origin + '/mcp', authorization_servers: [origin]},
    }).fetch(request, env, ctx);
  },
};
