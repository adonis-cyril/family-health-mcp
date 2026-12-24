import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {z} from 'zod';
import {DATA_TYPES, LISTABLE, ROLLUP, pageCap, pointFilter} from './data-types.mjs';
import {disconnect, googleRequest, missingPermissions, PermissionDenied, ReconnectRequired} from './google.mjs';
import {createLink, family, getPerson, listPeople, PersonError, toId} from './people.mjs';

export const SERVER_INFO = {name: 'family-health', version: '1.0.0'};
const INSTRUCTIONS = `Read-only Google Health data for the people connected to this server: wearables, plus whatever their phone shares
from Apple Health or Android Health Connect (Samsung Health and others).
Every data tool needs \`person\`. Call health_people first if unsure who is meant or who is connected; never guess a person.
Use health_daily for day totals and trends (steps, distance, calories, active zone minutes, heart rate, weight).
Use health_points for everything else: sleep sessions with stages, exercise, daily resting heart rate, daily HRV, SpO2,
breathing rate, skin temperature, VO2 max, weight samples, raw heart-rate samples.
Dates are the person's local dates and the end date is exclusive. Sleep is filed under the date the night ended.
A day missing from a response means no data (not worn or not synced), never zero.
When a wearable and a phone record the same thing, health_daily and health_points view=reconcile merge them. view=list
returns every source separately, so never add list totals together.
Phones and wearables sync late, often by 15 to 60 minutes, so the newest reading is not live.
This is consumer data, not a diagnosis. Share it only with the person it belongs to or who asked for it.`;

const MAX_ROLLUP_CALLS = 8;
const DAY = 86_400_000;
const NO_DATA = 'Google Health has no data of this type in this range: the device was not worn, has not synced yet, or does not record it. Do not treat this as zero.';
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const civil = iso => { const [year, month, day] = iso.split('-').map(Number); return {date: {year, month, day}}; };
const addDays = (iso, days) => new Date(Date.parse(iso + 'T00:00:00Z') + days * DAY).toISOString().slice(0, 10);

// Gemini rejects free-form object inputs, so health_api_get takes JSON strings.
export function jsonObject(text, field) {
  if (!text) return undefined;
  let value;
  try { value = JSON.parse(text); } catch { throw new Error(`${field} must be a JSON object string.`); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be a JSON object.`);
  return value;
}

export function checkRange(start, end) {
  const span = (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / DAY;
  if (!Number.isFinite(span) || addDays(start, 0) !== start || addDays(end, 0) !== end) throw new Error('start_date and end_date must be real dates (YYYY-MM-DD).');
  if (span <= 0) throw new Error('end_date must be after start_date. The end is exclusive: use the day after the last day you want.');
  return span;
}

// Google nests the date and wraps numbers in strings. Flatten each day to {date, ...values}.
function flatValues(value, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(value || {})) {
    const key = prefix ? prefix + '_' + k : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatValues(v, key, out);
    else out[key] = typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v;
  }
  return out;
}
function flattenDay({civilStartTime, civilEndTime, dataSource, ...values}) {
  const d = civilStartTime?.date;
  return {date: d ? [d.year, String(d.month).padStart(2, '0'), String(d.day).padStart(2, '0')].join('-') : null, ...flatValues(values)};
}

async function daily(request, {data_type, start_date, end_date}) {
  const {cap} = DATA_TYPES[data_type];
  if (checkRange(start_date, end_date) > cap * MAX_ROLLUP_CALLS) throw new Error(`${data_type} allows at most ${cap * MAX_ROLLUP_CALLS} days per call. Split the range.`);
  const days = [];
  for (let from = start_date; from < end_date; from = addDays(from, cap)) {
    const to = addDays(from, cap) < end_date ? addDays(from, cap) : end_date;
    const body = await request(`users/me/dataTypes/${data_type}/dataPoints:dailyRollUp`, {body: {range: {start: civil(from), end: civil(to)}, windowSizeDays: 1}});
    days.push(...(body.rollupDataPoints || []).map(flattenDay));
  }
  days.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return {data_type, start_date, end_date, days_returned: days.length, days, ...(!days.length && {note: NO_DATA})};
}

async function points(request, {data_type, start_date, end_date, limit, page_token, view}) {
  checkRange(start_date, end_date);
  const method = view === 'reconcile' && DATA_TYPES[data_type].reconcile ? 'dataPoints:reconcile' : 'dataPoints';
  const body = await request(`users/me/dataTypes/${data_type}/${method}`, {query: {
    filter: pointFilter(data_type, start_date, end_date), pageSize: Math.min(limit, pageCap(data_type)), pageToken: page_token,
  }});
  const found = body.dataPoints || [];
  // An empty page with a token is not the end: Google can hold points on later pages.
  const note = body.nextPageToken ? 'More points exist. Call again with page_token to continue.' : found.length ? undefined : NO_DATA;
  return {data_type, start_date, end_date, points_returned: found.length, points: found, next_page_token: body.nextPageToken || null, ...(note && {note})};
}

const answer = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});
const guarded = handler => async input => {
  try { return answer(await handler(input)); } catch (error) { return {isError: true, content: [{type: 'text', text: error.message || String(error)}]}; }
};

export function buildServer(env, origin, fetchImpl = fetch) {
  const server = new McpServer(SERVER_INFO, {instructions: INSTRUCTIONS});
  const person = z.string().min(1).max(60).describe('Whose data: a person ID or name from health_people');
  const read = {readOnlyHint: true, destructiveHint: false, openWorldHint: true};
  const dataTool = (name, description, inputSchema, handler) => server.registerTool(name, {description, inputSchema: {person, ...inputSchema}, annotations: read}, guarded(async input => {
    const who = await getPerson(env, input.person);
    try {
      return {person: who.id, ...await handler((path, options) => googleRequest(env, who, path, options, fetchImpl), input)};
    } catch (error) {
      if (error instanceof ReconnectRequired && !who.needsReconnect) await family(env).markInvalid(who.id, who.refresh);
      throw error;
    }
  }));

  dataTool('health_daily', 'One value per day for a data type over a date range. Best for totals and trends.',
    {data_type: z.enum(ROLLUP), start_date: isoDate, end_date: isoDate.describe('Exclusive')}, daily);
  dataTool('health_points', 'Raw data points or sessions for a data type: sleep with stages, exercise, weight, heart-rate samples. Paged.',
    {data_type: z.enum(LISTABLE), start_date: isoDate, end_date: isoDate.describe('Exclusive'),
      limit: z.number().int().min(1).max(1000).default(200).describe('Max points this page (sleep and exercise cap at 25)'),
      page_token: z.string().max(2000).optional(), view: z.enum(['list', 'reconcile']).default('reconcile').describe('reconcile merges duplicate sources')}, points);
  dataTool('health_profile', 'Profile (age, stride), settings (units, time zone) and paired devices, with last sync times for first-party devices only. Apple Health and Health Connect are not listed.', {}, async request => {
    const unavailable = [];
    const [profile, settings, devices] = await Promise.all(['profile', 'settings', 'pairedDevices'].map(async part => {
      try { return await request('users/me/' + part); }
      catch (error) {
        if (!(error instanceof PermissionDenied)) throw error;
        unavailable.push(part);
        return null;
      }
    }));
    return {profile, settings, devices: devices ? devices.pairedDevices || [] : null, ...(unavailable.length && {permission_denied: unavailable.sort()})};
  });
  dataTool('health_api_get', 'Any other read of the Google Health API under users/me, for example a dataPoints:rollUp with custom windows.',
    {path: z.string().max(500).describe('Relative to https://health.googleapis.com/v4/, starting users/me'),
      beta: z.boolean().default(false).describe('Use v4beta, needed for a few new types such as heart-rate-notification'),
      query_json: z.string().max(4000).optional().describe('Query parameters as a JSON object string, e.g. {"pageSize":"10"}'),
      body_json: z.string().max(8000).optional().describe('Body as a JSON object string, only for :rollUp and :dailyRollUp')},
    async (request, input) => ({result: await request(input.path, {beta: input.beta, query: jsonObject(input.query_json, 'query_json'), body: jsonObject(input.body_json, 'body_json')})}));

  server.registerTool('health_people', {
    description: 'Everyone connected to this server, their Google account, and any health permission they did not give.',
    inputSchema: {}, annotations: {readOnlyHint: true, destructiveHint: false},
  }, guarded(async () => {
    const people = (await listPeople(env)).map(p => ({person: p.id, name: p.name, google_account: p.email, connected_at: p.connectedAt, needs_reconnect: Boolean(p.needsReconnect), missing_permissions: missingPermissions(p.scopes)}));
    return {people, ...(!people.length && {note: 'Nobody is connected yet. Use health_connect_link to add the first person.'})};
  }));
  server.registerTool('health_connect_link', {
    description: 'Makes a private one-time link to connect a person, or reconnect them. Send it only to that person. They open it, pick the Google account their Google Health app uses, and choose the permissions they agree to share.',
    inputSchema: {name: z.string().min(1).max(60).describe('What to call this person, e.g. "Mom". Use the same name to reconnect someone. A new link replaces their previous one.')}, annotations: {readOnlyHint: false, destructiveHint: false},
  }, guarded(async ({name}) => {
    const link = await createLink(env, name);
    return {person: link.id, link: `${origin}/connect?state=${link.state}`, valid_for: `${link.days} days, one use`,
      tell_them: 'Everyone who uses this server can read the data of everyone connected to it. Only the newest invitation for this name works.'};
  }));
  server.registerTool('health_disconnect', {
    description: 'Removes a person: revokes this server\'s access at Google and deletes the saved sign-in. Their data in Google Health is not touched. Ask the human first.',
    inputSchema: {person, confirm: z.string().describe('The same person again, as a confirmation')}, annotations: {readOnlyHint: false, destructiveHint: true},
  }, guarded(async input => {
    if (toId(input.confirm) !== toId(input.person)) throw new PersonError('confirm must repeat the person.');
    const who = await getPerson(env, input.person);
    const revoked = await disconnect(env, who, fetchImpl);
    return {person: who.id, disconnected: true, revoked_at_google: revoked, ...(!revoked && {note: 'The saved sign-in is deleted. Google did not confirm the revocation, so also remove the app at myaccount.google.com/connections.'})};
  }));
  return server;
}
