import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CODE, newApp, newEnv, ORIGIN} from './helpers.mjs';

const {default: worker} = await import('../src/worker.mjs');

test('the right code signs an app in and the tools work', async () => {
  for (const scope of [undefined, 'health', 'offline_access']) {
    const app = await newApp(worker, newEnv());
    const session = await app.signIn(' ABCDE fghjk-mnpqr-stuvw-xyz23 ', scope);
    const response = await app.rpc(session, 'tools/list');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).result.tools.length, 7);
  }
});

test('the URL alone gives nothing', async () => {
  const app = await newApp(worker, newEnv());
  for (const session of [undefined, {access_token: 'made-up'}]) assert.equal((await app.rpc(session, 'tools/list')).status, 401);
  const signIn = await app.openSignIn();
  for (const wrong of ['', 'nope', CODE + 'x']) assert.equal((await signIn.submit(wrong)).status, 403);
  assert.equal((await signIn.submit(CODE)).status, 200, 'a typo does not burn the page');
});

test('a missing or short access code keeps the server shut', async () => {
  for (const ACCESS_CODE of [undefined, '', '1234', 'short-code']) {
    const env = {...newEnv(), ACCESS_CODE};
    const app = await newApp(worker, env);
    assert.equal((await app.openSignIn()).response.status, 503);
  }
});

test('two relatives using the same app do not sign each other out', async () => {
  const app = await newApp(worker, newEnv());
  const first = await app.signIn(), second = await app.signIn();
  assert.equal((await app.rpc(first, 'tools/list')).status, 200);
  assert.equal((await app.rpc(second, 'tools/list')).status, 200);
  assert.equal((await app.refresh(first)).status, 200);
});

test('changing the code signs every app out, at once and for good', async () => {
  const env = newEnv(), app = await newApp(worker, env), session = await app.signIn();
  env.ACCESS_CODE = 'zzzzz-zzzzz-zzzzz-zzzzz-zzzzz';
  const refused = await app.rpc(session, 'tools/list');
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get('www-authenticate'), /invalid_token/);
  const refresh = await app.refresh(session);
  assert.equal(refresh.status, 400);
  assert.equal((await refresh.json()).error, 'invalid_grant');
});

test('the sign-in page escapes the app name, cannot be framed and refuses other sites', async () => {
  const app = await newApp(worker, newEnv()), signIn = await app.openSignIn();
  assert.doesNotMatch(signIn.html, /<b>Test/);
  assert.match(signIn.html, /agent\.example/);
  assert.match(signIn.response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await signIn.submit(CODE, {origin: 'https://evil.example'})).status, 400);
  assert.match(await (await signIn.submit('', {decision: 'deny'})).text(), /error=access_denied/);
});

test('an app on this computer is named as one', async () => {
  const app = await newApp(worker, newEnv(), 'http://localhost:3118/callback');
  assert.match((await app.openSignIn()).html, /an app on this computer/);
});

test('the home page tells an agent the addresses and whether setup is complete', async () => {
  const env = newEnv(), app = await newApp(worker, env);
  const home = async () => (await app.call('/')).json();
  assert.deepEqual(await home(), {name: 'family-health', version: '1.0.0', ready: true, mcp: ORIGIN + '/mcp', google_redirect_uri: ORIGIN + '/google/callback'});
  delete env.TOKEN_KEY;
  assert.equal((await home()).ready, false);
  assert.equal((await app.call('/mcp')).status, 405);
});

test('login bursts are stopped before public registration can consume more KV writes', async () => {
  const env = newEnv();
  env.LOGIN_LIMIT = {limit: async () => ({success: false})};
  const request = new Request(ORIGIN + '/oauth/register', {method: 'POST'});
  const res = await worker.fetch(request, env, {});
  assert.equal(res.status, 429);
  assert.equal(env.OAUTH_KV.store.size, 0);
});
