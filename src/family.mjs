import {DurableObject} from 'cloudflare:workers';
import {MAX_AGE, processSpan} from './alerts.mjs';
import {ReconnectRequired} from './google.mjs';

// The people whose Google Health accounts are connected, their open invitations and the alert
// queue. One object per server, so two requests can never change a record at the same time.
// Nobody is named in the code: adding a relative needs no code change and no deploy.
//   person:<id>          name, email, healthUserId, refresh (encrypted), scopes, connectedAt
//   user:<healthUserId>  <id>, so an incoming alert finds its person
//   link:<digest>        an open invitation, and pending:<id> points to the newest one
//   job: quiet:          alert time ranges to check, and recent alerts not to repeat
// Its storage calls commit together. Never await an outside call between checking and changing a record.
export class Family extends DurableObject {
  fetchExternal = (...args) => fetch(...args);
  get db() { return this.ctx.storage.kv; }

  person(id) { return this.db.get('person:' + id) ?? null; }
  people() { return Array.from(this.db.list({prefix: 'person:'}), ([, p]) => p); }

  #cancel(id) {
    const key = this.db.get('pending:' + id);
    if (key) this.db.delete(key);
    this.db.delete('pending:' + id);
  }

  async invite(key, link) {
    this.#cancel(link.id);
    this.db.put('pending:' + link.id, key);
    this.db.put(key, link);
    await this.#schedule(link.expires);
  }

  invitation(key) {
    const link = this.db.get(key);
    return link && link.expires > Date.now() ? link : null;
  }

  claim(key, person) {
    const link = this.invitation(key);
    if (!link || link.id !== person.id) return 'expired';
    const old = this.person(person.id);
    if (old && old.healthUserId !== person.healthUserId) return 'different';
    const owner = this.db.get('user:' + person.healthUserId);
    if (owner && owner !== person.id) return 'duplicate';
    if (this.db.get('revoking:' + person.healthUserId)?.until > Date.now()) return 'revoking';
    this.db.put('person:' + person.id, person);
    this.db.put('user:' + person.healthUserId, person.id);
    this.#cancel(person.id);
    return 'connected';
  }

  markInvalid(id, refresh) {
    const person = this.person(id);
    if (person?.refresh === refresh && !person.needsReconnect) this.db.put('person:' + id, {...person, needsReconnect: true});
  }

  async remove(id, refresh, nonce) {
    const person = this.person(id);
    if (!person || person.refresh !== refresh) return false;
    this.#cancel(id);
    this.db.delete('person:' + id);
    this.db.delete('user:' + person.healthUserId);
    for (const key of ['high', 'low']) this.db.delete('quiet:' + id + ':' + key);
    for (const [key] of this.db.list({prefix: 'job:' + id + ':'})) this.db.delete(key);
    const until = Date.now() + 60000;
    this.db.put('revoking:' + person.healthUserId, {nonce, until});
    await this.#schedule(until);
    return true;
  }

  finishRemoval(user, nonce) {
    if (this.db.get('revoking:' + user)?.nonce === nonce) this.db.delete('revoking:' + user);
  }

  async #schedule(time) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > time) await this.ctx.storage.setAlarm(time);
  }

  // Persist only the time range to query. A newer event may arrive during a fetch.
  async enqueue(spans) {
    let added = false;
    for (const span of spans) {
      const id = this.db.get('user:' + span.user);
      if (!id || this.person(id)?.healthUserId !== span.user) continue;
      const key = 'job:' + id + ':' + span.type;
      const prior = this.db.get(key);
      this.db.put(key, {...span, id, start: Math.min(span.start, prior?.start ?? span.start),
        end: Math.max(span.end, prior?.end ?? span.end), revision: crypto.randomUUID(), due: Date.now()});
      added = true;
    }
    if (added) await this.#schedule(Date.now());
  }

  // Cloudflare runs one alarm at a time per object. Keep a recovery alarm
  // scheduled across outbound calls. Isolate failures by member and data type.
  async alarm() {
    const now = Date.now();
    for (const [, link] of this.db.list({prefix: 'link:'})) if (link.expires <= now) this.#cancel(link.id);
    for (const [key, entry] of this.db.list({prefix: 'revoking:'})) if (entry.until <= now) this.db.delete(key);
    const jobs = [...this.db.list({prefix: 'job:'})].filter(([, job]) => job.due <= now);
    if (jobs.length) await this.#schedule(now + 60000);
    for (const [key, job] of jobs.slice(0, 8)) {
      const person = this.person(job.id);
      let retry = false;
      if (!person?.needsReconnect && person?.healthUserId === job.user && job.end > Date.now() - MAX_AGE) {
        try {
          await processSpan(this.env, person, job, this.db, this.fetchExternal, Date.now());
        } catch (error) {
          if (error instanceof ReconnectRequired) this.markInvalid(person.id, person.refresh);
          else {
            retry = true;
            console.error('Alert delivery failed. Retrying this time range.');
          }
        }
      }
      if (this.db.get(key)?.revision !== job.revision) continue;
      if (retry) this.db.put(key, {...job, due: Date.now() + 60000});
      else this.db.delete(key);
    }
    for (const [key, entry] of this.db.list({prefix: 'quiet:'})) if (entry.expires <= now) this.db.delete(key);
    let next = Infinity;
    for (const prefix of ['job:', 'link:', 'revoking:', 'quiet:']) {
      for (const [, record] of this.db.list({prefix})) next = Math.min(next, record.due ?? record.expires ?? record.until);
    }
    if (next < Infinity) await this.#schedule(next);
  }
}
