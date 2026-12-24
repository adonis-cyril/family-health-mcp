// Optional. Google tells this server when new heart data arrives, the server checks it against
// ALERT_RULES, and only a reading outside the limits wakes an AI agent (ALERT_URL).
// Off until GOOGLE_WEBHOOK_SECRET, ALERT_URL and ALERT_TOKEN are set. See docs/AUTOMATIONS.md.
import {googleRequest} from './google.mjs';
import {family} from './people.mjs';
import {fingerprint} from './sign-in.mjs';

const KEYSET = 'https://www.gstatic.com/googlehealthapi/webhooks/webhooks_public_keyset.json';
const MINUTE = 60_000;
const WINDOW = 5 * MINUTE;
export const MAX_AGE = 3 * 60 * MINUTE; // A phone that was offline can deliver old data. That is history, not an alert.
const bytes = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));

// --- Google's signature: Tink ECDSA P-256. A 5-byte prefix names the key, then a DER signature.

// Reads the x and y coordinates (fields 3 and 4) out of Tink's EcdsaPublicKey message.
function publicPoint(proto) {
  const fields = {};
  for (let i = 0; i < proto.length;) {
    const tag = proto[i++];
    if ((tag & 7) === 2) { const length = proto[i++]; fields[tag >> 3] = proto.slice(i, i + length); i += length; }
    else while (proto[i++] & 0x80);
  }
  return Uint8Array.from([4, ...fixed32(fields[3]), ...fixed32(fields[4])]);
}
// Big-endian numbers come with a leading zero or without their leading zeros. Make them 32 bytes.
function fixed32(number) {
  const out = new Uint8Array(32), tail = number.slice(-32);
  out.set(tail, 32 - tail.length);
  return out;
}
function rawSignature(der) {
  const r = der.slice(4, 4 + der[3]);
  const s = der.slice(6 + der[3], 6 + der[3] + der[5 + der[3]]);
  return Uint8Array.from([...fixed32(r), ...fixed32(s)]);
}

export async function validSignature(header, body, keyset) {
  try {
    const signature = bytes(header);
    const keyId = new DataView(signature.buffer).getUint32(1);
    const entry = keyset.key.find(k => k.keyId === keyId && k.status === 'ENABLED');
    if (signature[0] !== 1 || !entry) return false;
    const key = await crypto.subtle.importKey('raw', publicPoint(bytes(entry.keyData.value)), {name: 'ECDSA', namedCurve: 'P-256'}, false, ['verify']);
    return await crypto.subtle.verify({name: 'ECDSA', hash: 'SHA-256'}, key, rawSignature(signature.slice(5)), new TextEncoder().encode(body));
  } catch {
    return false; // A malformed signature is a wrong one.
  }
}

// --- Deciding what deserves an alert

export function limitsFor(env, id) {
  const rules = JSON.parse(env.ALERT_RULES || '{}');
  const limits = {high: 120, low: 40, ...rules.default, ...rules[id]};
  if (![limits.low, limits.high].every(Number.isFinite) || limits.low >= limits.high) throw new Error('Invalid alert limits.');
  return limits;
}

// Two five-minute averages in a row past the limit. One spike is usually a loose strap.
export function outOfRange(windows, {high, low}) {
  const sorted = windows.filter(w => Number.isFinite(w.heartRate?.beatsPerMinuteAvg)).map(w => ({start: Date.parse(w.startTime), end: Date.parse(w.endTime), avg: w.heartRate.beatsPerMinuteAvg})).sort((a, b) => a.start - b.start);
  for (let i = sorted.length - 1; i > 0; i--) {
    const [before, last] = [sorted[i - 1], sorted[i]];
    if (before.end !== last.start || before.end - before.start !== WINDOW || last.end - last.start !== WINDOW) continue;
    const kind = before.avg >= high && last.avg >= high ? 'high' : before.avg <= low && last.avg <= low ? 'low' : null;
    if (kind) return {kind, bpm: Math.round((before.avg + last.avg) / 2), limit: kind === 'high' ? high : low, start: before.start, end: last.end};
  }
  return null;
}

async function checkHeartRate(env, person, {start, end}, fetchImpl, now) {
  const from = Math.max(start - 2 * WINDOW, now - MAX_AGE);
  const range = {startTime: new Date(Math.floor(from / WINDOW) * WINDOW).toISOString(), endTime: new Date(Math.min(end, now)).toISOString()};
  const {rollupDataPoints = []} = await googleRequest(env, person, 'users/me/dataTypes/heart-rate/dataPoints:rollUp', {body: {range, windowSize: '300s'}}, fetchImpl);
  const result = outOfRange(rollupDataPoints, limitsFor(env, person.id));
  return result && result.end > start && result.end > now - MAX_AGE ? result : null;
}

// The wearable's own high or low heart rate warning, which it raises only while the person is inactive.
async function readDeviceWarning(env, person, {start, end}, fetchImpl) {
  let pageToken, found;
  const since = Math.max(start, Date.now() - MAX_AGE) - 86400000;
  do {
    const page = await googleRequest(env, person, 'users/me/dataTypes/heart-rate-notification/dataPoints',
      {beta: true, query: {pageSize: 100, pageToken, filter: `heart_rate_notification.interval.start_time >= "${new Date(since).toISOString()}" AND heart_rate_notification.interval.start_time < "${new Date(end).toISOString()}"`}}, fetchImpl);
    found = (page.dataPoints || []).map(p => p.heartRateNotification).find(n => n && ['HIGH', 'LOW'].includes(n.notificationType)
      && Date.parse(n.interval?.startTime) < end && Date.parse(n.interval?.endTime) > start
      && Number.isFinite(Number(n.triggerValueBeatsPerMinute)) && Number.isFinite(Number(n.thresholdBeatsPerMinute)));
    pageToken = page.nextPageToken;
  } while (!found && pageToken);
  if (!found) return null;
  return {kind: found.notificationType === 'LOW' ? 'low' : 'high', fromDevice: true, bpm: Number(found.triggerValueBeatsPerMinute), limit: Number(found.thresholdBeatsPerMinute), start: Date.parse(found.interval.startTime), end: Date.parse(found.interval.endTime)};
}

const CHECKS = {'heart-rate': checkHeartRate, 'heart-rate-notification': readDeviceWarning};

function describe(person, alert) {
  const time = ms => new Date(ms).toISOString().slice(0, 16) + 'Z';
  return `Family Health alert. Person: ${person.name} (ID ${person.id}). Heart rate around ${alert.bpm} bpm, ${alert.kind === 'high' ? 'at or above' : 'at or below'} the limit of ${alert.limit}, from ${time(alert.start)} to ${time(alert.end)}. `
    + (alert.fromDevice ? 'The wearable raised this warning itself while the person was inactive.' : 'Both five-minute averages reached the limit. This may be a workout. Check exercise and steps around that time with the Family Health connector first.');
}

// The same body works for a Claude scheduled task and a Grok Bot webhook.
async function wakeAgent(env, text, fetchImpl) {
  const target = new URL(env.ALERT_URL);
  if (target.protocol !== 'https:' || target.username || target.password) throw new Error('Alert delivery requires an HTTPS URL.');
  const res = await fetchImpl(target.href, {method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10000), body: JSON.stringify({text}),
    headers: {authorization: 'Bearer ' + env.ALERT_TOKEN, 'content-type': 'application/json', 'anthropic-version': '2026-10-21'}});
  if (!res.ok) throw new Error(`The agent webhook answered ${res.status}.`);
}

// One time span per person and data type, however many notifications Google batched together.
function spans(notifications, now) {
  const merged = new Map();
  for (const {data} of notifications) {
    if (data?.operation !== 'UPSERT' || !Object.hasOwn(CHECKS, data.dataType)) continue;
    for (const {physicalTimeInterval: t} of data.intervals || []) {
      const start = Date.parse(t?.startTime), end = Date.parse(t?.endTime);
      if (!(end > now - MAX_AGE && start < end && start < now)) continue;
      const key = data.healthUserId + ' ' + data.dataType, old = merged.get(key);
      merged.set(key, {user: data.healthUserId, type: data.dataType, start: Math.min(start, old?.start ?? start), end: Math.max(end, old?.end ?? end)});
    }
  }
  return [...merged.values()];
}

export async function processSpan(env, person, span, db, fetchImpl, now) {
  if (!env.ALERT_URL || !env.ALERT_TOKEN || !env.GOOGLE_WEBHOOK_SECRET) return;
  const alert = await CHECKS[span.type](env, person, span, fetchImpl, now);
  const current = () => db.get('person:' + person.id)?.refresh === person.refresh;
  if (!alert || !current() || alert.end <= now - MAX_AGE) return;
  const key = `quiet:${person.id}:${alert.kind}`;
  const last = db.get(key);
  if (last && (last.until > now || last.through >= alert.end)) return;
  const cooldown = Number(env.ALERT_COOLDOWN_MINUTES || 60);
  if (!Number.isFinite(cooldown) || cooldown < 1) throw new Error('Invalid cooldown.');
  await wakeAgent(env, describe(person, alert), fetchImpl);
  const until = now + cooldown * MINUTE;
  if (current()) db.put(key, {until, through: alert.end, expires: Math.max(until, alert.end + MAX_AGE)});
}

// Verify and durably enqueue before acknowledging. No outbound AI calls on Google's deadline.
export async function handleAlert(request, env, fetchImpl = fetch, now = Date.now()) {
  if (!env.GOOGLE_WEBHOOK_SECRET || !env.ALERT_URL || !env.ALERT_TOKEN) return new Response('Alerts are off.', {status: 404});
  if (request.method !== 'POST') return new Response(null, {status: 405, headers: {allow: 'POST'}});
  if (await fingerprint(request.headers.get('authorization') || '') !== await fingerprint('Bearer ' + env.GOOGLE_WEBHOOK_SECRET)) return new Response(null, {status: 401});
  const body = await request.text();
  let payload;
  try { payload = JSON.parse(body); } catch { return new Response(null, {status: 400}); }
  if (payload?.type === 'verification') return new Response(null, {status: 200});
  if (!Array.isArray(payload)) return new Response(null, {status: 400});
  try {
    const keys = await fetchImpl(KEYSET, {redirect: 'manual', cf: {cacheTtl: 3600, cacheEverything: true}});
    if (!keys.ok) return new Response(null, {status: 503});
    const keyset = await keys.json();
    if (!Array.isArray(keyset?.key) || !keyset.key.length) return new Response(null, {status: 503});
    if (!await validSignature(request.headers.get('google-health-api-signature') || '', body, keyset)) return new Response(null, {status: 401});
    const work = spans(payload, now);
    if (work.length) await family(env).enqueue(work);
  } catch {
    console.error('Webhook unavailable. Requesting redelivery.');
    return new Response(null, {status: 503});
  }
  return new Response(null, {status: 204});
}
