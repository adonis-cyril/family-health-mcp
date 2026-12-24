import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {addPerson, fakeGoogle, newEnv, ORIGIN} from './helpers.mjs';
import {buildServer} from '../src/tools.mjs';

async function setup(answers, people = ['mom']) {
  const env = newEnv(), google = fakeGoogle({answers});
  for (const p of people) await addPerson(env, p, {refresh: undefined, ...(await sealed(env, p))});
  const [a, b] = InMemoryTransport.createLinkedPair(), client = new Client({name: 'test', version: '1'});
  await Promise.all([buildServer(env, ORIGIN, google.fetchImpl).connect(a), client.connect(b)]);
  const call = async (name, args) => {
    const result = await client.callTool({name, arguments: args}), text = result.content[0].text;
    return result.isError ? {error: text} : JSON.parse(text);
  };
  return {env, google, client, call};
}
// A new token per test, because access tokens are cached for the life of the process.
let serial = 0;
async function sealed(env, person) {
  const {encrypt} = await import('../src/google.mjs');
  return {refresh: await encrypt(env, `${person}-${++serial}`)};
}
const week = {person: 'mom', start_date: '2026-11-01', end_date: '2026-11-08'};

test('each person is read with their own token, by ID or by name', async () => {
  const {google, call} = await setup({}, ['mom', 'dad']);
  await call('health_daily', {...week, data_type: 'steps'});
  await call('health_daily', {...week, person: 'Dad', data_type: 'steps'});
  const [mom, dad] = google.api().map(c => c.headers.authorization);
  assert.match(mom, /^Bearer access-mom-/);
  assert.match(dad, /^Bearer access-dad-/);
});

test('a long range is split at the limit Google allows, and rows come back flat and in order', async () => {
  const row = day => ({civilStartTime: {date: {year: 2026, month: 10, day}}, heartRate: {beatsPerMinuteAvg: '71.5'}});
  let part = 0;
  const {google, call} = await setup({dailyRollUp: () => Response.json({rollupDataPoints: [row(3 - part++)]})});
  const out = await call('health_daily', {person: 'mom', data_type: 'heart-rate', start_date: '2026-10-01', end_date: '2026-10-31'});
  const ranges = google.api().map(c => JSON.parse(c.body).range);
  assert.equal(ranges.length, 3);
  assert.deepEqual(ranges[2], {start: {date: {year: 2026, month: 10, day: 29}}, end: {date: {year: 2026, month: 10, day: 31}}});
  assert.deepEqual(out.days, [1, 2, 3].map(d => ({date: `2026-10-0${d}`, heartRate_beatsPerMinuteAvg: 71.5})));
});

test('bad ranges never reach Google', async () => {
  const {google, call} = await setup({});
  for (const [start_date, end_date] of [['2026-02-30', '2026-03-04'], ['2026-11-08', '2026-11-08'], ['2026-11-08', '2026-11-01'], ['2026-01-01', '2026-12-31'], ['2026-13-01', '2026-13-02']]) {
    assert.ok((await call('health_daily', {person: 'mom', data_type: 'total-calories', start_date, end_date})).error);
  }
  assert.equal(google.calls.length, 0);
});

test('sleep pages are capped, merged and filed under the morning; an empty page can have more', async () => {
  const {google, call} = await setup({'dataTypes/sleep': () => Response.json({nextPageToken: 'more'})});
  const out = await call('health_points', {...week, data_type: 'sleep'});
  const url = new URL(google.api()[0].url);
  assert.match(url.pathname, /sleep\/dataPoints:reconcile$/);
  assert.equal(url.searchParams.get('filter'), 'sleep.interval.civil_end_time >= "2026-11-01" AND sleep.interval.civil_end_time < "2026-11-08"');
  assert.equal(url.searchParams.get('pageSize'), '25');
  assert.equal(out.next_page_token, 'more');
});

test('no data is never reported as zero', async () => {
  const {call} = await setup({});
  assert.match((await call('health_points', {...week, data_type: 'daily-resting-heart-rate'})).note, /not treat this as zero/);
  assert.match((await call('health_daily', {...week, data_type: 'steps'})).note, /not treat this as zero/);
});

test('the open-ended tool cannot write, leave users/me, or take loose input', async () => {
  const {google, call} = await setup({});
  for (const path of ['../v3/users/me', 'users/meX', 'https://evil.example/users/me', 'projects/1/subscribers', '//evil.example/v4/users/me']) assert.match((await call('health_api_get', {person: 'mom', path})).error, /Only users\/me/, path);
  for (const path of ['users/me/dataTypes/weight/dataPoints', 'users/me/dataTypes/weight/dataPoints:batchDelete', 'users/me/dataTypes/weight/dataPoints:batchDelete?x=:rollUp']) assert.match((await call('health_api_get', {person: 'mom', path, body_json: '{}'})).error, /only reads/, path);
  for (const query_json of ['[1]', 'nope', '"x"']) assert.match((await call('health_api_get', {person: 'mom', path: 'users/me/profile', query_json})).error, /JSON object/);
  assert.equal(google.calls.length, 0);
  await call('health_api_get', {person: 'mom', path: 'users/me/pairedDevices', query_json: '{"pageSize":"5"}'});
  await call('health_api_get', {person: 'mom', path: 'users/me/dataTypes/heart-rate-notification/dataPoints', beta: true});
  assert.deepEqual(google.api().map(c => c.url), ['https://health.googleapis.com/v4/users/me/pairedDevices?pageSize=5', 'https://health.googleapis.com/v4beta/users/me/dataTypes/heart-rate-notification/dataPoints']);
});

test('Google problems turn into instructions', async () => {
  const cases = [
    [{'/token': () => Response.json({error: 'invalid_grant'}, {status: 400})}, /still in Testing: publish it/],
    [{'/profile': () => new Response('{}', {status: 429, headers: {'retry-after': '12'}})}, /Retry in 12 seconds/],
    [{'/profile': () => new Response('{}', {status: 401})}, /Reconnect with health_connect_link/],
    [{'/profile': () => { throw new TypeError('fetch failed'); }}, /Could not reach Google/],
  ];
  await Promise.all(cases.map(async ([answers, expected]) => assert.match((await (await setup(answers)).call('health_profile', {person: 'mom'})).error, expected)));
});

test('one hiccup at Google is retried', async () => {
  let n = 0;
  const {call} = await setup({'/settings': () => n++ ? Response.json({ok: 1}) : new Response('busy', {status: 503})});
  assert.deepEqual((await call('health_profile', {person: 'mom'})).settings, {ok: 1});
});

test('people can be listed, invited and removed from a chat', async () => {
  const {env, call} = await setup({});
  const {link} = await call('health_connect_link', {name: 'Dad'});
  assert.match(link, /^https:\/\/health\.example\/connect\?state=[0-9a-f]{48}$/);
  assert.deepEqual((await call('health_people', {})).people.map(p => p.person), ['mom']);
  assert.match((await call('health_disconnect', {person: 'mom', confirm: 'dad'})).error, /must repeat/);
  assert.equal((await call('health_disconnect', {person: 'mom', confirm: 'Mom'})).disconnected, true);
  assert.equal(await env.OAUTH_KV.get('person:mom'), null);
  assert.match((await call('health_people', {})).note, /Nobody is connected/);
});

test('tool inputs stay inside what Gemini accepts, and reads are marked as reads', async () => {
  const {tools} = await (await setup({})).client.listTools();
  const schemas = JSON.stringify(tools.map(t => t.inputSchema));
  assert.ok(!/propertyNames|"additionalProperties":\{/.test(schemas));
  assert.deepEqual(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name), ['health_connect_link', 'health_disconnect']);
  assert.deepEqual(tools.filter(t => t.annotations.destructiveHint).map(t => t.name), ['health_disconnect']);
});

test('profile reports declined sections separately from empty device lists', async () => {
  const {call} = await setup({'/settings': () => Response.json({error: {details: [{reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'}]}}, {status: 403})});
  const profile = await call('health_profile', {person: 'mom'});
  assert.deepEqual(profile.profile, {});
  assert.deepEqual(profile.devices, []);
  assert.equal(profile.settings, null);
  assert.deepEqual(profile.permission_denied, ['settings']);
});

test('an invalid grant is visible and stops repeated refresh attempts until reconnect', async () => {
  const {env, call, google} = await setup({'/token': () => Response.json({error: 'invalid_grant'}, {status: 400})});
  const read = () => call('health_daily', {...week, data_type: 'steps'});
  assert.match((await read()).error, /Reconnect/);
  assert.equal((await call('health_people', {})).people[0].needs_reconnect, true);
  assert.match((await read()).error, /Reconnect/);
  assert.equal(google.calls.length, 1);
  const prior = env.FAMILY.store.person('mom');
  await addPerson(env, 'mom');
  env.FAMILY.store.markInvalid('mom', prior.refresh);
  assert.equal((await call('health_people', {})).people[0].needs_reconnect, false);
});
