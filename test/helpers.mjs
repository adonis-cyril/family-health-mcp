import {createHash, randomBytes} from 'node:crypto';
import {registerHooks} from 'node:module';
import {HEALTH_SCOPES} from '../src/google.mjs';
import {createLink, family} from '../src/people.mjs';
import {encrypt} from '../src/google.mjs';

// The OAuth library imports "cloudflare:workers", which exists only on Cloudflare.
const stub = 'data:text/javascript,export class WorkerEntrypoint{constructor(ctx,env){this.ctx=ctx;this.env=env}};export class DurableObject extends WorkerEntrypoint{}';
registerHooks({resolve: (name, context, next) => name === 'cloudflare:workers' ? {url: stub, shortCircuit: true} : next(name, context)});
globalThis.Cloudflare = {compatibilityFlags: {global_fetch_strictly_public: true}};

export const ORIGIN = 'https://health.example';
export const CODE = 'abcde-fghjk-mnpqr-stuvw-xyz23';

export function memoryKv() {
  const store = new Map();
  return {
    store,
    async get(key, options) {
      const value = store.get(key)?.value ?? null, type = options?.type ?? options;
      return value !== null && type === 'json' ? JSON.parse(value) : value;
    },
    async put(key, value, options) { store.set(key, {value: String(value), options}); },
    async delete(key) { store.delete(key); },
    async list({prefix = ''} = {}) { return {keys: [...store.keys()].filter(k => k.startsWith(prefix)).map(name => ({name})), list_complete: true}; },
  };
}

const {Family} = await import('../src/family.mjs');
export function newEnv() {
  const env = {OAUTH_KV: memoryKv(), TOKEN_KEY: Buffer.alloc(32, 7).toString('base64'), ACCESS_CODE: CODE, GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret'};
  const values = new Map();
  let alarm = null;
  const storage = {
    kv: {
      get: key => structuredClone(values.get(key)),
      put: (key, value) => values.set(key, structuredClone(value)),
      delete: key => values.delete(key),
      list: ({prefix}) => [...values].filter(([key]) => key.startsWith(prefix)),
    },
    transactionSync: fn => fn(),
    getAlarm: async () => alarm,
    setAlarm: async time => { alarm = time; },
  };
  const store = new Family({storage}, env);
  env.FAMILY = {getByName: () => store, store, run: async () => { alarm = null; await store.alarm(); }};
  return env;
}

export async function addPerson(env, id, extra = {}) {
  const store = family(env);
  const key = 'link:fixture-' + id;
  await store.invite(key, {id, expires: Date.now() + 10000});
  const status = store.claim(key, {id, name: id[0].toUpperCase() + id.slice(1), email: id + '@example.com', healthUserId: 'user-' + id, scopes: HEALTH_SCOPES, refresh: await encrypt(env, 'refresh-' + id), connectedAt: '2026-12-01T00:00:00Z', ...extra});
  if (status !== 'connected') throw new Error(status);
}
export const linkFor = async (env, name) => (await createLink(env, name)).state;

const idToken = email => ['{}', JSON.stringify({email, email_verified: true}), 's'].map(p => Buffer.from(p).toString('base64url')).join('.');

// Stands in for Google. `answers` maps part of a URL to a function that returns a Response.
export function fakeGoogle({answers = {}, email = 'mom@example.com', scope = HEALTH_SCOPES.join(' '), healthUserId = 'user-mom', refresh = 'refresh-new'} = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    url = String(url);
    calls.push({url, method: options.method || 'GET', headers: options.headers, body: options.body});
    for (const [part, answer] of Object.entries(answers)) if (url.includes(part)) return answer(url, options);
    if (url.endsWith('/token')) {
      const form = new URLSearchParams(options.body);
      if (form.get('grant_type') === 'refresh_token') return Response.json({access_token: 'access-' + form.get('refresh_token'), expires_in: 3600});
      return Response.json({access_token: 'access', refresh_token: refresh, scope, id_token: idToken(email)});
    }
    if (url.endsWith('/revoke')) return new Response('{}');
    if (url.endsWith('/identity')) return Response.json({healthUserId});
    return Response.json({});
  };
  return {fetchImpl, calls, api: () => calls.filter(c => c.url.startsWith('https://health.googleapis.com/'))};
}

// An AI app that signs in through the real Worker and the real OAuth library.
export async function newApp(worker, env, redirect = 'https://agent.example/callback') {
  const call = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env, {waitUntil() {}});
  const form = (path, body, headers = {}) => call(path, {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded', ...headers}, body: new URLSearchParams(body).toString()});
  const token = body => form('/oauth/token', {resource: ORIGIN + '/mcp', client_id: client.client_id, ...body});
  const client = await (await call('/oauth/register', {method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({client_name: '<b>Test</b> app', redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none'})})).json();
  return {
    call,
    async openSignIn(scope) {
      const verifier = randomBytes(32).toString('base64url');
      const response = await call('/authorize?' + new URLSearchParams({response_type: 'code', client_id: client.client_id, redirect_uri: redirect, state: 'st',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: ORIGIN + '/mcp', ...(scope && {scope})}));
      const html = await response.text();
      const handle = html.match(/name="handle" value="([^"]+)"/)?.[1];
      const cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
      const submit = (code, {decision = 'allow', origin = ORIGIN} = {}) => form('/authorize', {handle, code, decision}, {origin, cookie});
      return {response, html, verifier, submit};
    },
    async signIn(code = CODE, scope) {
      const signIn = await this.openSignIn(scope);
      const html = await (await signIn.submit(code)).text();
      const target = html.match(/<a class="button" href="([^"]+)"/)?.[1].replaceAll('&#38;', '&');
      if (!target) throw new Error('Sign-in failed: ' + html);
      return (await token({grant_type: 'authorization_code', code: new URL(target).searchParams.get('code'), redirect_uri: redirect, code_verifier: signIn.verifier})).json();
    },
    refresh: session => token({grant_type: 'refresh_token', refresh_token: session.refresh_token}),
    rpc: (session, method, params = {}) => call('/mcp', {method: 'POST', headers: {authorization: 'Bearer ' + session?.access_token, 'content-type': 'application/json', accept: 'application/json, text/event-stream'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}),
  };
}
