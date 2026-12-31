import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { AgentSessions } from './agent-sessions.ts'
import type { Delivery, Destination, Discovery, Discovered, Signal, Snapshot, Source, Target, Watch } from './contracts.ts'

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export function sessionKey(target: Target): string {
  const key = `github:${target.account}:${target.repository}:${target.kind}:${target.number}`.toLowerCase()
  return key.length <= 128 ? key : `github:${digest(key)}`
}

function transition(snapshot: Snapshot, revision: number): Signal {
  const type = snapshot.state === 'open' ? 'reopened' : snapshot.state
  return {
    id: `transition:${revision}:${type}`,
    type,
    at: new Date().toISOString(),
    url: snapshot.url,
    summary: `State changed to ${snapshot.state}.`,
  }
}

export class Relay {
  private readonly db: DatabaseSync
  readonly sessions: AgentSessions

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS subjects (
        session TEXT PRIMARY KEY, route TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        sequence INTEGER PRIMARY KEY, session TEXT NOT NULL, delivery TEXT UNIQUE NOT NULL,
        payload TEXT, available INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS pending ON events(session, sequence) WHERE payload IS NOT NULL;
      CREATE TABLE IF NOT EXISTS discovery_start (account TEXT PRIMARY KEY, started INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS discovered (
        session TEXT PRIMARY KEY, account TEXT NOT NULL, item TEXT NOT NULL,
        version TEXT NOT NULL, checked INTEGER NOT NULL
      );
    `)
    this.sessions = new AgentSessions(this.db)
  }

  close(): void {
    this.db.close()
  }

  planDiscovery(rule: Discovery, items: Discovered[], explicit: Set<string>) {
    const account = rule.account.toLowerCase()
    this.db.prepare('INSERT OR IGNORE INTO discovery_start VALUES (?, ?)').run(account, Date.now())
    const started = Number(this.db.prepare('SELECT started FROM discovery_start WHERE account = ?').get(account)?.started)
    const remaining = new Map(this.db.prepare('SELECT * FROM discovered WHERE account = ?').all(account)
      .map(row => [String(row.session), row]))
    const jobs: { item: Discovered; missing: boolean; fresh: boolean }[] = []
    const seen = new Set(explicit)
    for (const item of items) {
      if (rule.repository && item.repository.toLowerCase() !== rule.repository.toLowerCase()) continue
      const key = sessionKey(item)
      const prior = remaining.get(key)
      remaining.delete(key)
      if (seen.has(key)) continue
      seen.add(key)
      if (!prior) {
        this.db.prepare('INSERT OR IGNORE INTO discovered VALUES (?, ?, ?, ?, 0)')
          .run(key, account, JSON.stringify(item), '')
      }
      if (prior && prior.version === item.version && Date.now() - Number(prior.checked) < 600_000
        && !this.db.prepare('SELECT 1 FROM events WHERE session = ? AND payload IS NOT NULL LIMIT 1').get(key)) continue
      jobs.push({ item, missing: false, fresh: Date.parse(item.createdAt) > started })
    }
    for (const [key, row] of remaining) {
      if (seen.has(key)) continue
      const item: Discovered = JSON.parse(String(row.item))
      if (rule.repository && item.repository.toLowerCase() !== rule.repository.toLowerCase()) continue
      jobs.push({ item, missing: true, fresh: Date.parse(item.createdAt) > started })
    }
    return jobs
  }

  finishDiscovery(item: Discovered, state: string) {
    const session = sessionKey(item)
    if (state !== 'open') {
      if (!this.db.prepare('SELECT 1 FROM events WHERE session = ? AND payload IS NOT NULL LIMIT 1').get(session)) {
        this.db.prepare('DELETE FROM discovered WHERE session = ?').run(session)
      }
      return
    }
    this.db.prepare('INSERT OR REPLACE INTO discovered VALUES (?, ?, ?, ?, ?)')
      .run(session, item.account.toLowerCase(), JSON.stringify(item), item.version, Date.now())
  }

  private record(watch: Watch, snapshot: Snapshot, fresh: boolean) {
    const { route, ...target } = watch
    const session = sessionKey(target)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const last = this.db.prepare('SELECT * FROM subjects WHERE session = ?').get(session)
      if (last && last.route !== route) throw new Error('Route changed. Use a separate state directory.')
      const changed = !!last && last.state !== snapshot.state
      const revision = Number(last?.revision ?? 0) + Number(changed)
      const signals = [...snapshot.signals].sort((left, right) => left.at.localeCompare(right.at))
      if (changed && snapshot.state !== 'open') {
        this.db.prepare('UPDATE events SET payload = NULL WHERE session = ? AND payload IS NOT NULL').run(session)
      }
      if (changed) signals.unshift(transition(snapshot, revision))
      const insert = this.db.prepare(
        'INSERT INTO events(session, delivery, payload) VALUES (?, ?, ?) ON CONFLICT(delivery) DO NOTHING',
      )
      let queued = 0
      for (const signal of signals) {
        const deliveryId = digest(JSON.stringify([session, signal.type, signal.id]))
        const delivery: Delivery = {
          sessionKey: session, deliveryId, target, title: '', url: snapshot.url,
          head: snapshot.head, signal: { ...signal, summary: '' },
        }
        const notify = (!!last || fresh) && (snapshot.state === 'open' || signal.type === 'merged' || signal.type === 'closed')
        const result = insert.run(session, deliveryId, notify ? JSON.stringify(delivery) : null)
        if (notify) queued += Number(result.changes)
      }
      this.db.prepare(`
        INSERT INTO subjects VALUES (?, ?, ?, ?)
        ON CONFLICT(session) DO UPDATE SET state = excluded.state, revision = excluded.revision
      `).run(session, route, snapshot.state, revision)
      this.db.exec('COMMIT')
      return { baseline: !last && !fresh, queued }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private async flush(session: string, destination: Destination) {
    const claim = this.db.prepare(`
      UPDATE events SET available = unixepoch() + 90
      WHERE sequence = (SELECT min(sequence) FROM events WHERE session = ? AND payload IS NOT NULL)
        AND available <= unixepoch()
      RETURNING delivery, payload
    `)
    const done = this.db.prepare('UPDATE events SET payload = NULL WHERE delivery = ?')
    let sent = 0
    for (;;) {
      const row = claim.get(session)
      if (!row) return sent
      try {
        await destination.send(JSON.parse(String(row.payload)) as Delivery)
      } catch (error) {
        this.db.prepare('UPDATE events SET available = 0 WHERE delivery = ?').run(row.delivery)
        throw error
      }
      done.run(row.delivery)
      sent++
    }
  }

  private retired(session: string, state: string): boolean {
    return state === 'merged' && !this.db.prepare(
      'SELECT 1 FROM events WHERE session = ? AND payload IS NOT NULL LIMIT 1',
    ).get(session)
  }

  async poll(watch: Watch, source: Source, destination?: Destination, fresh = false) {
    const session = sessionKey(watch)
    const previous = this.db.prepare('SELECT state, route FROM subjects WHERE session = ?').get(session)
    if (previous && previous.route !== watch.route) throw new Error('Route changed. Use a separate state directory.')
    if (previous?.state === 'merged') {
      const sent = destination ? await this.flush(session, destination) : 0
      return { session, state: 'merged', baseline: false, queued: 0, sent, retired: this.retired(session, 'merged') }
    }
    const snapshot = await source.read(watch)
    const result = this.record(watch, snapshot, fresh)
    const sent = destination ? await this.flush(session, destination) : 0
    return { session, state: snapshot.state, ...result, sent, retired: this.retired(session, snapshot.state) }
  }
}
