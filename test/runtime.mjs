// Run after the dry build. Exercise the bundled Worker over real workerd RPC,
// with local KV, SQLite and an intercepted Google endpoint. No accounts needed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {keyset, signatureFor} from './webhook.mjs';
import {CODE, fakeGoogle, newApp} from './helpers.mjs';

test('real Worker bindings allow only one claim and remove the resulting grant', async t => {
  const end = Math.floor(Date.now() / 300000) * 300000;
  const iso = offset => new Date(end + offset * 300000).toISOString();
  const agent = [];
  const google = fakeGoogle({answers: {':rollUp': () => Response.json({rollupDataPoints: [-2, -1].map(i =>
    ({startTime: iso(i), endTime: iso(i + 1), heartRate: {beatsPerMinuteAvg: 130}}))})}});

  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: 'dist/worker.js', cf: false,
    compatibilityDate: '2026-12-01', compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    kvNamespaces: ['OAUTH_KV'], durableObjects: {FAMILY: {className: 'Family', useSQLite: true}},
    bindings: {ALERT_URL: 'https://agent.example/fire', ALERT_TOKEN: 'fake', GOOGLE_WEBHOOK_SECRET: 'mock', ACCESS_CODE: CODE, GOOGLE_CLIENT_ID: 'test', GOOGLE_CLIENT_SECRET: 'test', TOKEN_KEY: Buffer.alloc(32, 3).toString('base64')},
    outboundService: async request => {
      if (request.url.includes('www.gstatic.com/')) return Response.json(keyset);
      if (request.url === 'https://agent.example/fire') {
        agent.push(await request.json());
        return Response.json({});
      }
      assert.ok(['oauth2.googleapis.com', 'health.googleapis.com'].includes(new URL(request.url).hostname));
      return google.fetchImpl(request.url, {method: request.method, body: await request.text()});
    },
  }));
  t.after(() => mf.dispose());
  const app = await newApp({fetch: async req => mf.dispatchFetch(req.url, {method: req.method, headers: Object.fromEntries(req.headers),
    ...(req.method === 'POST' && {body: await req.text()})})}, {});
  const session = await app.signIn();
  const tool = async (name, args) => {
    const rpc = await (await app.rpc(session, 'tools/call', {name, arguments: args})).json();
    assert.ok(!rpc.error && !rpc.result.isError, JSON.stringify(rpc.error || rpc.result.content));
    return JSON.parse(rpc.result.content[0].text);
  };
  const link = new URL((await tool('health_connect_link', {name: 'Mom'})).link);
  const path = link.pathname + link.search;
  const consent = await app.call(path);
  const cookie = consent.headers.get('set-cookie').split(';')[0];
  const state = (await consent.text()).match(/state=([0-9a-f]{64})/)[1];
  const callback = '/google/callback?state=' + state + '&code=';
  assert.equal((await app.call(callback + 'missing-cookie')).status, 400);
  assert.equal(google.calls.length, 0);
  const attempts = await Promise.all(['first', 'second'].map(code => app.call(callback + code, {headers: {cookie}})));
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 400]);
  assert.equal((await app.call(path)).status, 410);
  assert.equal((await tool('health_people', {})).people.length, 1);
  const body = JSON.stringify([{data: {operation: 'UPSERT', healthUserId: 'user-mom', dataType: 'heart-rate',
    intervals: [{physicalTimeInterval: {startTime: iso(-2), endTime: iso(0)}}]}}]);
  const deliver = () => app.call('/google/webhook', {method: 'POST', body,
    headers: {authorization: 'Bearer mock', 'google-health-api-signature': signatureFor(body)}});
  const accepted = await Promise.all([deliver(), deliver()]);
  assert.deepEqual(accepted.map(r => r.status), [204, 204]);
  for (let i = 0; i < 100 && !agent.length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(agent.length, 1);
  assert.match(agent[0].text, /130 bpm/);
  assert.equal((await tool('health_disconnect', {person: 'mom', confirm: 'mom'})).revoked_at_google, true);
  assert.equal((await tool('health_people', {})).people.length, 0);
});
