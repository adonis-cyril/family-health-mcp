import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addPerson, fakeGoogle, linkFor, newApp, newEnv, ORIGIN} from './helpers.mjs';
import {disconnect, finishConnect, HEALTH_SCOPES} from '../src/google.mjs';
import {family, getPerson, listPeople, toId, readLink} from '../src/people.mjs';

const {default: worker} = await import('../src/worker.mjs');
const finish = (env, state, google = fakeGoogle(), extra = {code: 'c'}) => finishConnect(env, ORIGIN, new URLSearchParams({state, ...extra}), google.fetchImpl);

test('a person connects once per link and their Google sign-in is stored encrypted', async () => {
  const env = newEnv(), state = await linkFor(env, 'Mom');
  assert.deepEqual(await finish(env, state), {name: 'Mom', email: 'mom@example.com', missing: []});
  const stored = JSON.stringify(await family(env).person('mom'));
  assert.doesNotMatch(stored, /refresh-new/);
  assert.equal(JSON.parse(stored).healthUserId, 'user-mom');
  await assert.rejects(finish(env, state), /expired or was already used/);
});

test('a cancelled or empty Google screen can be retried with the same link', async () => {
  const env = newEnv(), state = await linkFor(env, 'Mom');
  await assert.rejects(finish(env, state, fakeGoogle(), {error: 'access_denied'}), /cancelled/);
  await assert.rejects(finish(env, state, fakeGoogle({scope: 'openid email'})), /No health permission/);
  assert.equal(await family(env).person('mom'), null);
  await finish(env, state);
});

test('some unticked boxes still connect, and the gaps are reported', async () => {
  const env = newEnv();
  const result = await finish(env, await linkFor(env, 'Mom'), fakeGoogle({scope: HEALTH_SCOPES[0]}));
  assert.ok(result.missing.includes('sleep') && !result.missing.includes('activity_and_fitness'));
});

test('an account without Google Health is refused with the fix', async () => {
  const env = newEnv();
  const unlinked = () => Response.json({error: {details: [{reason: 'ACCOUNT_NOT_LINKED'}]}}, {status: 400});
  await assert.rejects(finish(env, await linkFor(env, 'Mom'), fakeGoogle({answers: {'/identity': unlinked}})), /Install the Google Health app/);
  assert.equal(await family(env).person('mom'), null);
});

test('a person cannot be swapped for another account, or one account added twice', async () => {
  const env = newEnv();
  await finish(env, await linkFor(env, 'Mom'));
  await assert.rejects(finish(env, await linkFor(env, 'mom'), fakeGoogle({email: 'dad@example.com', healthUserId: 'user-dad'})), /different Google account/);
  await assert.rejects(finish(env, await linkFor(env, 'Dad')), /already connected as another person/);
  await finish(env, await linkFor(env, 'Mom'), fakeGoogle({refresh: 'refresh-2'}));
  assert.equal((await listPeople(env)).length, 1);
});

test('the invitation says who will see the data, survives link previews and expires', async () => {
  const env = newEnv(), app = await newApp(worker, env), state = await linkFor(env, 'Mom <3');
  assert.ok(Math.abs((await readLink(env, state)).expires - Date.now() - 3 * 86400000) < 5000);
  await app.call('/connect?state=' + state);
  const html = await (await app.call('/connect?state=' + state)).text();
  assert.match(html, /everyone who uses this Family Health server/i);
  assert.doesNotMatch(html, /Mom <3/);
  const google = new URL(html.match(/class="button" href="([^"]+)"/)[1].replaceAll('&#38;', '&'));
  assert.equal(google.host, 'accounts.google.com');
  assert.equal(google.searchParams.get('redirect_uri'), ORIGIN + '/google/callback');
  assert.equal(google.searchParams.get('access_type'), 'offline');
  assert.ok(google.searchParams.get('scope').split(' ').every(s => ['openid', 'email'].includes(s) || s.endsWith('.readonly')));
  assert.equal((await app.call('/connect?state=other')).status, 410);
});

test('names work in any alphabet and an unknown name lists who is connected', async () => {
  assert.equal(toId('  Mom '), 'mom');
  assert.equal(toId('दादी जी'), 'दादी-जी');
  assert.throws(() => toId('!!!'), /Give a name/);
  const env = newEnv();
  await assert.rejects(getPerson(env, 'mom'), /Nobody is connected yet/);
  await addPerson(env, 'dad');
  await assert.rejects(getPerson(env, 'mom'), /Connected: dad/);
});

test('disconnecting revokes at Google and deletes the sign-in even when Google is down', async () => {
  const env = newEnv(), google = fakeGoogle();
  await addPerson(env, 'mom');
  assert.equal(await disconnect(env, await getPerson(env, 'mom'), google.fetchImpl), true);
  assert.equal(new URLSearchParams(google.calls[0].body).get('token'), 'refresh-mom');
  await addPerson(env, 'mom');
  assert.equal(await disconnect(env, await getPerson(env, 'mom'), async () => { throw new Error('down'); }), false);
  assert.equal(await family(env).person('mom'), null);
});

test('two callbacks cannot both claim a name or leave an orphaned user index', async () => {
  const env = newEnv(), state = await linkFor(env, 'Mom');
  const outcomes = await Promise.allSettled(['one', 'two'].map(healthUserId =>
    finish(env, state, fakeGoogle({healthUserId, email: healthUserId + '@example.com'}))));
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  const people = await listPeople(env);
  assert.equal(people.length, 1);
  assert.deepEqual(env.FAMILY.store.db.list({prefix: 'user:'}), [['user:' + people[0].healthUserId, 'mom']]);
});

test('concurrent invitations for two names cannot bind one account twice', async () => {
  const env = newEnv();
  const results = await Promise.allSettled(['Mom', 'Dad'].map(async name => finish(env, await linkFor(env, name))));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal((await listPeople(env)).length, 1);
});

test('superseded, expired and pre-rotation invitations cannot be claimed', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const env = newEnv();
  const old = await linkFor(env, 'mom'), fresh = await linkFor(env, 'Mom');
  assert.equal(await readLink(env, old), null);
  assert.ok(await readLink(env, fresh));
  env.ACCESS_CODE = 'changed-configuration';
  assert.equal(await readLink(env, fresh), null);
  const third = await linkFor(env, 'Mom');
  t.mock.timers.tick(3 * 86400000);
  await assert.rejects(finish(env, third), /expired/);
  await env.FAMILY.run();
  assert.deepEqual(env.FAMILY.store.db.list({prefix: 'link:'}), []);
});

test('a stale removal cannot revoke a fresh grant and removal cancels reconnect links', async () => {
  const env = newEnv(), google = fakeGoogle();
  await addPerson(env, 'mom');
  const stale = await getPerson(env, 'mom');
  await finish(env, await linkFor(env, 'mom'));
  await assert.rejects(disconnect(env, stale, google.fetchImpl), /changed/);
  assert.equal(google.calls.length, 0);
  const pending = await linkFor(env, 'mom');
  await disconnect(env, await getPerson(env, 'mom'), google.fetchImpl);
  await assert.rejects(finish(env, pending), /expired/);
});

test('a Google account cannot reconnect during revocation, then can retry', async () => {
  const env = newEnv();
  await addPerson(env, 'mom');
  await disconnect(env, await getPerson(env, 'mom'), async () => {
    const state = await linkFor(env, 'mom');
    await assert.rejects(finish(env, state), /being removed/);
    return new Response('{}');
  });
  await finish(env, await linkFor(env, 'mom'));
  assert.equal((await listPeople(env)).length, 1);
});

test('callback needs its own browser cookie even with a valid invitation', async () => {
  const env = newEnv(), app = await newApp(worker, env);
  const state = await linkFor(env, 'mom');
  const first = await app.call('/connect?state=' + state);
  const second = await app.call('/connect?state=' + state);
  const challenge = (await first.text()).match(/state=([a-f0-9]{64})/)[1];
  assert.notEqual(state, challenge);
  const url = '/google/callback?error=access_denied&state=' + challenge;
  const callback = async r => (await app.call(url, {headers: {cookie: r.headers.get('set-cookie').split(';')[0]}})).text();
  assert.match(await callback(second), /Start again/);
  assert.match(await callback(first), /cancelled/);
  assert.ok(await readLink(env, state));
});

test('every returned ID remains usable even at a separator or Unicode boundary', () => {
  for (const name of ['a'.repeat(39) + ' b', 'a'.repeat(39) + '𐐀']) assert.equal(toId(toId(name)), toId(name));
});
