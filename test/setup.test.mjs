import {test} from 'node:test';
import assert from 'node:assert/strict';
import {newApp, newEnv, ORIGIN} from './helpers.mjs';
import {check, newAccessCode, readGoogleClient} from '../scripts/setup.mjs';

const {default: worker} = await import('../src/worker.mjs');
const {codeReady} = await import('../src/sign-in.mjs');

test('access codes are random and strong enough for the server', () => {
  const codes = Array.from({length: 200}, newAccessCode);
  assert.equal(new Set(codes).size, 200);
  for (const code of codes) assert.match(code, /^([a-z2-9]{5}-){4}[a-z2-9]{5}$/);
  assert.ok(codeReady({ACCESS_CODE: codes[0]}));
});

test('the usual Google mistakes are named', () => {
  const web = {client_id: 'i', client_secret: 's', redirect_uris: [ORIGIN + '/google/callback']};
  assert.equal(readGoogleClient(JSON.stringify({web})).id, 'i');
  assert.throws(() => readGoogleClient('nope'), /not JSON/);
  assert.throws(() => readGoogleClient('{"installed":{}}'), /Desktop app/);
  assert.throws(() => readGoogleClient(JSON.stringify({web: {...web, client_secret: undefined}})), /no client ID and secret/);
  assert.throws(() => readGoogleClient(JSON.stringify({web: {...web, redirect_uris: ['https://www.google.com']}})), /google_redirect_uri/);
});

test('the check passes on a finished server and fails on an unfinished one', async t => {
  t.mock.method(console, 'log', () => {});
  const env = newEnv();
  const {call} = await newApp(worker, env);
  const fetchImpl = (url, init) => call(url.slice(ORIGIN.length), init);
  assert.equal(await check(ORIGIN + '/mcp', fetchImpl, 1), true);
  delete env.GOOGLE_CLIENT_ID;
  assert.equal(await check(ORIGIN, fetchImpl, 1), false);
});

test('subscriber ownership is checked across pages before any change', async () => {
  const {subscribers} = await import('../scripts/setup.mjs');
  const one = {name: 'projects/123/subscribers/family-health-hr', endpointUri: ORIGIN + '/google/webhook'};
  const req = async (method, project, path) => {
    assert.equal(method, 'GET');
    return {ok: true, data: path ? {subscribers: [{...one, endpointUri: 'https://other.example/google/webhook'}]} : {subscribers: [one], nextPageToken: 'more'}};
  };
  await assert.rejects(subscribers('123', ORIGIN, req), /different address/);
  assert.deepEqual([...(await subscribers('123', ORIGIN, async () => ({ok: true, data: {subscribers: [one]}})))], ['family-health-hr']);
});

test('partial secret uploads preserve the old local code without exposing child output', async () => {
  const {uploadSecrets, serverOrigin} = await import('../scripts/setup.mjs');
  const fs = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  assert.throws(() => serverOrigin('http://example.org'));
  assert.throws(() => serverOrigin('https://example.org/other'));
  assert.equal(serverOrigin(ORIGIN + '/mcp'), ORIGIN);
  const cwd = process.cwd(), work = fs.mkdtempSync(join(tmpdir(), 'family-setup-'));
  try {
    process.chdir(work);
    fs.writeFileSync('.access-code', 'old');
    assert.throws(() => uploadSecrets({ACCESS_CODE: 'replacement'}, () => { throw new Error('private-value'); }),
      e => e.message.includes('pending') && !e.message.includes('private-value'));
    assert.equal(fs.readFileSync('.access-code', 'utf8'), 'old');
    assert.equal(fs.readFileSync('.access-code.pending', 'utf8').trim(), 'replacement');
    assert.throws(() => uploadSecrets({ACCESS_CODE: 'more'}, () => {}), /interrupted/);
  } finally {
    process.chdir(cwd);
    fs.rmSync(work, {recursive: true, force: true});
  }
});
