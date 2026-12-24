export class PersonError extends Error {}
const LINK_DAYS = 3;

// "Mom" and "mom " are the same person. Any alphabet works.
export function toId(name) {
  const slug = String(name || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-/, '');
  const id = Array.from(slug).slice(0, 40).join('').replace(/-$/, '');
  if (!id) throw new PersonError('Give a name, for example "Mom".');
  return id;
}

export const family = env => env.FAMILY.getByName('household');
export const listPeople = env => family(env).people();

export async function getPerson(env, name) {
  const id = toId(name);
  const record = await family(env).person(id);
  if (record) return record;
  const known = (await listPeople(env)).map(p => p.id);
  throw new PersonError(`Nobody called "${id}" is connected. ${known.length ? `Connected: ${known.join(', ')}.` : 'Nobody is connected yet.'} Use health_connect_link to add someone.`);
}

// Store a digest only. Rotating the access code invalidates outstanding links.
export async function linkKey(env, state) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.ACCESS_CODE + ':' + state));
  return 'link:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function createLink(env, name) {
  const id = toId(name);
  const state = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
  await family(env).invite(await linkKey(env, state), {id, name: String(name).trim().slice(0, 60), expires: Date.now() + LINK_DAYS * 86400000});
  return {id, state, days: LINK_DAYS};
}

export async function readLink(env, state) {
  if (!/^[0-9a-f]{48}$/.test(state || '')) return null;
  return family(env).invitation(await linkKey(env, state));
}
