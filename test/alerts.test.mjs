import {test, beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {keyset, signatureFor} from './webhook.mjs';
import {addPerson, fakeGoogle, newEnv, ORIGIN} from './helpers.mjs';

const {handleAlert, limitsFor, outOfRange, validSignature} = await import('../src/alerts.mjs');
const tink = JSON.parse(readFileSync(new URL('./fixtures/tink.json', import.meta.url)));

test('signatures made by Google\'s Tink library pass, and changed ones do not', async () => {
  for (const {keyset, signature} of tink.cases) {
    assert.equal(await validSignature(signature, tink.body, keyset), true);
    assert.equal(await validSignature(signature, tink.body + ' ', keyset), false);
  }
  assert.equal(await validSignature(tink.cases[0].signature, tink.body, tink.cases[1].keyset), false);
  for (const junk of ['', 'AQ==', '%%%']) assert.equal(await validSignature(junk, tink.body, tink.cases[0].keyset), false);
});

const T0 = Date.parse('2026-12-20T10:00:00Z'), MIN = 60_000, iso = ms => new Date(ms).toISOString();
beforeEach(t => t.mock.timers.enable({apis: ['Date'], now: T0 + 20 * MIN}));
const windows = (...avgs) => avgs.map((avg, i) => ({startTime: iso(T0 + i * 5 * MIN), endTime: iso(T0 + (i + 1) * 5 * MIN), ...(avg && {heartRate: {beatsPerMinuteAvg: avg}})})).reverse();

test('only two neighbouring averages past a limit count', () => {
  const limits = {high: 120, low: 40};
  assert.equal(outOfRange(windows(80, 150, 80), limits), null);
  assert.equal(outOfRange(windows(150, null, 150), limits), null);
  assert.equal(outOfRange([], limits), null);
  assert.deepEqual(outOfRange(windows(80, 130, 140), limits), {kind: 'high', bpm: 135, limit: 120, start: T0 + 5 * MIN, end: T0 + 15 * MIN});
  assert.equal(outOfRange(windows(38, 39), limits).kind, 'low');
  const env = {ALERT_RULES: '{"default":{"high":130},"mom":{"low":50}}'};
  assert.deepEqual(limitsFor(env, 'mom'), {high: 130, low: 50});
});

async function setup({averages = [130, 140], agent = () => new Response('{}'), answers = {}} = {}) {
  const env = Object.assign(newEnv(), {GOOGLE_WEBHOOK_SECRET: 's3cret', ALERT_URL: 'https://agent.example/fire', ALERT_TOKEN: 'tok', ALERT_RULES: '{"default":{"high":120,"low":40}}'});
  await addPerson(env, 'mom');
  const google = fakeGoogle({answers: {keyset: () => Response.json(keyset), 'agent.example': agent, ':rollUp': () => Response.json({rollupDataPoints: windows(...averages)}), ...answers}});
  env.FAMILY.store.fetchExternal = google.fetchImpl;
  const deliver = async (payload, {auth = 'Bearer s3cret', signed = true, now = T0 + 20 * MIN} = {}) => {
    const body = JSON.stringify(payload), signature = signatureFor(signed ? body : 'other');
    const res = await handleAlert(new Request(ORIGIN + '/google/webhook', {method: 'POST', body, headers: {...(auth && {authorization: auth}), 'google-health-api-signature': signature}}), env, google.fetchImpl, now);
    if (res.status === 204) await env.FAMILY.run();
    return res;
  };
  return {env, google, deliver, fired: () => google.calls.filter(c => c.url === 'https://agent.example/fire')};
}
const event = (extra = {}, start = T0, end = T0 + 10 * MIN) => ({data: {healthUserId: 'user-mom', operation: 'UPSERT', dataType: 'heart-rate', intervals: [{physicalTimeInterval: {startTime: iso(start), endTime: iso(end)}}], ...extra}});

test('Google\'s two-step address check passes', async () => {
  const {deliver} = await setup();
  assert.equal((await deliver({type: 'verification'}, {signed: false})).status, 200);
  assert.equal((await deliver({type: 'verification'}, {auth: ''})).status, 401);
});

test('forged deliveries wake nobody, and the address is closed until alerts are set up', async () => {
  const {env, google, deliver} = await setup();
  assert.equal((await deliver([event()], {auth: 'Bearer wrong'})).status, 401);
  assert.equal(google.calls.length, 0);
  assert.equal((await deliver([event()], {signed: false})).status, 401);
  assert.equal(google.api().length, 0);
  delete env.ALERT_TOKEN;
  assert.equal((await deliver([event()])).status, 404);
});

test('an unusual heart rate wakes the agent once, however often Google repeats itself', async () => {
  const {env, google, deliver, fired} = await setup();
  assert.equal((await deliver([event(), event({}, T0 + 5 * MIN), event({healthUserId: 'stranger'}), event({operation: 'DELETE'}), event({dataType: 'steps'})])).status, 204);
  assert.equal(google.api().length, 1, 'one batch about one person is one read');
  assert.equal(fired().length, 1);
  assert.equal(fired()[0].headers.authorization, 'Bearer tok');
  assert.match(JSON.parse(fired()[0].body).text, /Mom \(ID mom\).*135 bpm, at or above the limit of 120.*may be a workout/);
  assert.equal(env.FAMILY.store.db.get('quiet:mom:high').until, Date.now() + 3600000);
  await deliver([event()]);
  assert.equal(fired().length, 1);
});

test('normal readings and old readings are quiet', async () => {
  const normal = await setup({averages: [70, 72]});
  assert.equal((await normal.deliver([event()])).status, 204);
  assert.equal(normal.fired().length, 0);
  const late = await setup();
  assert.equal((await late.deliver([event()], {now: T0 + 5 * 60 * MIN})).status, 204);
  assert.equal(late.google.api().length, 0);
});

test('a failed delivery stays queued and retries without another Google request', async t => {
  let down = true;
  const {deliver, fired, env} = await setup({agent: () => new Response('', {status: down ? 500 : 200})});
  assert.equal((await deliver([event()])).status, 204);
  assert.ok(env.FAMILY.store.db.get('job:mom:heart-rate'));
  down = false;
  t.mock.timers.tick(MIN);
  await env.FAMILY.run();
  assert.equal(env.FAMILY.store.db.get('job:mom:heart-rate'), undefined);
  assert.equal(fired().length, 2);
});

test('the wearable\'s own warning is passed on with its numbers', async () => {
  const warning = {heartRateNotification: {interval: {startTime: iso(T0), endTime: iso(T0 + 10 * MIN)}, notificationType: 'LOW', triggerValueBeatsPerMinute: '38', thresholdBeatsPerMinute: '40'}};
  const {google, deliver, fired} = await setup({answers: {'heart-rate-notification': () => Response.json({dataPoints: [warning]})}});
  await deliver([event({dataType: 'heart-rate-notification'})]);
  assert.match(google.api()[0].url, /\/v4beta\//);
  assert.match(JSON.parse(fired()[0].body).text, /38 bpm, at or below the limit of 40.*wearable raised this warning itself/);
});

test('a one-second partial bucket and an old pair do not wake the agent', async () => {
  const samples = windows(135, 135);
  samples[0].endTime = iso(T0 + 5 * MIN + 1000);
  assert.equal(outOfRange(samples, {high: 120, low: 40}), null);
  const {deliver, fired} = await setup();
  await deliver([event({}, T0 + 10 * MIN, T0 + 15 * MIN)]);
  assert.equal(fired().length, 0);
});

test('a key server outage returns a retryable status instead of discarding a signed batch', async () => {
  const {deliver} = await setup({answers: {keyset: () => Response.json({error: 'down'}, {status: 503})}});
  assert.equal((await deliver([event()])).status, 503);
});

test('a revoked account does not block healthy members or put names in logs', async t => {
  const log = t.mock.method(console, 'error', () => {});
  const {env, deliver, fired} = await setup({answers: {'/token': (_, opts) =>
    new URLSearchParams(opts.body).get('refresh_token') === 'refresh-mom'
      ? Response.json({error: 'invalid_grant'}, {status: 400})
      : Response.json({access_token: 'test', expires_in: 3600})}});
  await addPerson(env, 'dad');
  assert.equal((await deliver([event(), event({healthUserId: 'user-dad'})])).status, 204);
  assert.equal(fired().length, 1);
  assert.match(fired()[0].body, /Dad/);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(x => x.arguments)), /mom|dad|refresh/i);
});

test('replayed windows after cooldown are still deduplicated', async t => {
  const {deliver, fired} = await setup();
  await deliver([event()]);
  t.mock.timers.tick(61 * MIN);
  await deliver([event()]);
  assert.equal(fired().length, 1);
});

test('repeated deliveries in flight are combined and the next run respects cooldown', async () => {
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  const {env, deliver, fired} = await setup({agent: async () => { entered(); await paused; return new Response('{}'); }});
  const first = deliver([event()]);
  await started;
  await env.FAMILY.store.enqueue([{user: 'user-mom', type: 'heart-rate', start: T0, end: T0 + 10 * MIN}]);
  release();
  await first;
  await env.FAMILY.run();
  assert.equal(fired().length, 1);
  assert.equal(env.FAMILY.store.db.get('job:mom:heart-rate'), undefined);
});

test('a non-HTTPS agent never receives health data or the token', async () => {
  const {env, google, deliver} = await setup();
  env.ALERT_URL = 'http://agent.example/fire';
  await deliver([event()]);
  assert.ok(!google.calls.some(c => c.url.includes('agent.example')));
});

test('an unknown device notification type is not treated as a high reading', async () => {
  const row = {heartRateNotification: {interval: {startTime: iso(T0), endTime: iso(T0 + MIN)}, notificationType: 'UNSPECIFIED'}};
  const {deliver, fired} = await setup({answers: {'heart-rate-notification': () => Response.json({dataPoints: [row]})}});
  await deliver([event({dataType: 'heart-rate-notification'})]);
  assert.equal(fired().length, 0);
});
