#!/usr/bin/env node
// Setup steps an agent can run without ever printing a secret.
//   npm run setup -- secrets <client_secret.json> <https://server>   upload Google's file, create the other secrets
//   npm run setup -- new-code                       change the access code and sign every app out
//   npm run setup -- check <https://server>         test a deployed server from the outside
//   npm run setup -- alerts-on <project-number> <https://server>
//   npm run setup -- alerts-off <project-number> <https://server>
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, renameSync, existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const CODE_FILE = '.access-code';
const SUBSCRIBERS = {'family-health-hr': 'heart-rate', 'family-health-device': 'heart-rate-notification'};

class SetupError extends Error {}
const need = (ok, text) => { if (!ok) throw new SetupError(text); };
function run(command, args, input) {
  try {
    return execFileSync(command, args, {input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32', env: {...process.env, WRANGLER_HIDE_BANNER: 'true'}});
  } catch {
    // Child output can include request bodies. Only name the command.
    throw new SetupError(`${command} ${args.slice(0, 2).join(' ')} failed. Check the installation, login, account and deployment, then retry.`);
  }
}
const wrangler = (args, input) => run('npx', ['wrangler', ...args], input);

// 25 characters from 31 letters and digits without look-alikes: about 124 random bits.
export function newAccessCode() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  let code = '';
  while (code.length < 25) for (const b of randomBytes(32)) if (b < 248 && code.length < 25) code += letters[b % 31];
  return code.match(/.{5}/g).join('-');
}

// Catches the usual Google mistakes before anything is uploaded.
export function readGoogleClient(text) {
  let file;
  try { file = JSON.parse(text); } catch { throw new SetupError('That file is not JSON. Download it again from the Google "Client created" window.'); }
  need(!file.installed, 'This is a "Desktop app" client. Create a new one with the type "Web application".');
  need(file.web?.client_id && file.web?.client_secret, 'This file has no client ID and secret. Download the JSON from the "Client created" window of a "Web application" client.');
  const redirects = (file.web.redirect_uris || []).filter(uri => /^https:\/\/[^/]+\/google\/callback$/.test(uri));
  need(redirects.length, 'The Google client has no redirect address ending in /google/callback. Add the google_redirect_uri shown at your server\'s home page, then download the file again (or edit this one to match).');
  return {id: file.web.client_id, secret: file.web.client_secret, redirects};
}

export function serverOrigin(server) {
  let url;
  try { url = new URL(server); } catch { /* checked below */ }
  need(url?.protocol === 'https:' && !url.username && !url.password && ['/', '/mcp'].includes(url.pathname) && !url.search && !url.hash,
    'Give the HTTPS server address printed by the deploy.');
  return url.origin;
}

export function uploadSecrets(upload, send = wrangler) {
  // Preserve the current code on failure. A private pending file also handles
  // the ambiguous case where Cloudflare accepted the upload before a timeout.
  const pending = CODE_FILE + '.pending';
  if (upload.ACCESS_CODE) {
    need(!existsSync(pending), 'A previous upload was interrupted. Save the pending file privately and move it aside before retrying.');
    writeFileSync(pending, upload.ACCESS_CODE + '\n', {mode: 0o600, flag: 'wx'});
  }
  try {
    send(['secret', 'bulk'], JSON.stringify(upload));
  } catch {
    throw new SetupError('Cloudflare did not confirm the secret upload. Check the account and Worker. If .access-code.pending exists, keep both files private until you verify which code works.');
  }
  if (upload.ACCESS_CODE) {
    renameSync(pending, CODE_FILE);
    console.log('Open .access-code in this folder and save it in a password manager.');
  }
}

function secrets(path, server) {
  need(path, 'Give the path of the JSON file you downloaded from Google.');
  const google = readGoogleClient(readFileSync(path, 'utf8'));
  const origin = serverOrigin(server || (google.redirects.length === 1 ? new URL(google.redirects[0]).origin : undefined));
  need(google.redirects.includes(origin + '/google/callback'), 'The Google redirect does not match this server. Check the client and download again.');
  const existing = JSON.parse(wrangler(['secret', 'list', '--format', 'json'])).map(s => s.name);
  const upload = {GOOGLE_CLIENT_ID: google.id, GOOGLE_CLIENT_SECRET: google.secret};
  if (!existing.includes('TOKEN_KEY')) {
    need(!existing.includes('GOOGLE_CLIENT_ID'), 'TOKEN_KEY is missing from an existing installation. Restore it or plan to reconnect each person before replacing it.');
    upload.TOKEN_KEY = randomBytes(32).toString('base64');
  }
  if (!existing.includes('ACCESS_CODE')) {
    need(!existsSync(CODE_FILE), 'This folder already has an access code. Check the target Worker and account before setting up a new one.');
    upload.ACCESS_CODE = newAccessCode();
  }
  uploadSecrets(upload);
  console.log(`Uploaded ${Object.keys(upload).join(', ')}. Check the server before deleting the downloaded JSON.`);
  if (!upload.ACCESS_CODE) console.log('The existing access code was preserved. Use your password manager or run new-code if you lost it.');
}

function newCode() {
  uploadSecrets({ACCESS_CODE: newAccessCode()});
  console.log('Every AI app is signed out. Connect each one again with the new code.');
}

export async function check(server, fetchImpl = fetch, wait = 5000) {
  const origin = serverOrigin(server);
  const readHome = async () => { try { return await (await fetchImpl(origin + '/')).json(); } catch { return {}; } };
  // A new deploy or a new secret can take a few seconds to reach every Cloudflare location.
  let home = await readHome();
  for (let i = 0; i < 5 && !home.ready; i++) { await new Promise(resolve => setTimeout(resolve, wait)); home = await readHome(); }
  const locked = await fetchImpl(origin + '/mcp', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'});
  const metadata = await (await fetchImpl(origin + '/.well-known/oauth-protected-resource/mcp')).json().catch(() => ({}));
  const results = [
    ['The server answers', home.name === 'family-health'],
    ['All four secrets are set', home.ready === true],
    ['Strangers are refused', locked.status === 401],
    ['AI apps can find the sign-in page', metadata.resource === origin + '/mcp'],
  ];
  for (const [name, ok] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  console.log(`Google redirect address: ${origin}/google/callback\nConnector address for AI apps: ${origin}/mcp`);
  return results.every(([, ok]) => ok);
}

async function google(method, project, path, body) {
  need(/^\d+$/.test(project || ''), 'Give the Google Cloud project NUMBER (digits only), not the project ID.');
  const token = run('gcloud', ['auth', 'print-access-token']).trim();
  const res = await fetch(`https://health.googleapis.com/v4/projects/${project}/subscribers${path}`, {method,
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-goog-user-project': project}, ...(body && {body: JSON.stringify(body)})});
  const data = await res.json().catch(() => ({}));
  const error = data.error?.status;
  return {ok: res.ok && !data.error, status: res.status, data, error: /^[A-Z_]+$/.test(error || '') ? error : 'REQUEST_FAILED'};
}

export async function subscribers(project, server, request = google) {
  const endpoint = serverOrigin(server) + '/google/webhook';
  const found = new Set();
  let token;
  do {
    const res = await request('GET', project, token ? '?pageToken=' + encodeURIComponent(token) : '');
    need(res.ok, `Could not check subscribers (${res.status}). Check the Google project and permissions.`);
    for (const item of res.data.subscribers || []) {
      const id = item.name.split('/').pop();
      if (!Object.hasOwn(SUBSCRIBERS, id)) continue;
      need(item.endpointUri === endpoint, 'That Google project already serves a different address. Use a separate project.');
      found.add(id);
    }
    token = res.data.nextPageToken;
  } while (token);
  return found;
}

async function alertsOn(project, server) {
  const origin = serverOrigin(server);
  const existing = JSON.parse(wrangler(['secret', 'list', '--format', 'json'])).map(s => s.name);
  need(existing.includes('ALERT_URL') && existing.includes('ALERT_TOKEN'), 'Set ALERT_URL and ALERT_TOKEN first: npx wrangler secret put ALERT_URL, then npx wrangler secret put ALERT_TOKEN.');
  const current = await subscribers(project, origin);
  need(!current.size, 'Subscribers already exist. No changes made. To replace them, explicitly run alerts-off first.');
  const secret = randomBytes(32).toString('hex');
  wrangler(['secret', 'bulk'], JSON.stringify({GOOGLE_WEBHOOK_SECRET: secret}));
  for (const [id, dataType] of Object.entries(SUBSCRIBERS)) {
    const body = {endpointUri: origin + '/google/webhook', endpointAuthorization: {secret: 'Bearer ' + secret}, subscriberConfigs: [{dataTypes: [dataType], subscriptionCreatePolicy: 'AUTOMATIC'}]};
    // Google calls the server back while creating this, and a new secret takes a few seconds to reach it.
    let result;
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5000));
      result = await google('POST', project, '?subscriberId=' + id, body);
      if (result.ok) {
        result.ok = result.data.done === true && result.data.response?.state === 'ACTIVE';
        break;
      }
      if (result.error !== 'FAILED_PRECONDITION') break;
    }
    console.log(result.ok ? `ON    ${dataType}` : `FAIL  ${dataType}: ${result.status} ${result.error}`);
    if (!result.ok) process.exitCode = 1;
  }
}

async function alertsOff(project, server) {
  const current = await subscribers(project, server);
  for (const id of current) {
    const result = await google('DELETE', project, '/' + id);
    need((result.ok && result.data.done === true) || result.status === 404, `Google did not remove ${id}: ${result.status} ${result.error}`);
  }
  console.log('The Google subscriptions are off. Remove GOOGLE_WEBHOOK_SECRET on this Worker to disable queued deliveries.');
}

const commands = {secrets, 'new-code': newCode, check: async server => { if (!await check(server)) process.exitCode = 1; }, 'alerts-on': alertsOn, 'alerts-off': alertsOff};
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [name, ...args] = process.argv.slice(2);
  try {
    need(Object.hasOwn(commands, name ?? ''), `Use one of: ${Object.keys(commands).join(', ')}.`);
    await commands[name](...args);
  } catch (error) {
    // Only the message: a failed command's own details could contain what was sent to it.
    console.error(error instanceof SetupError ? error.message : 'Setup failed. Check the file path, permissions, network and account, then retry.');
    process.exitCode = 1;
  }
}
