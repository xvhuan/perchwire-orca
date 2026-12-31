import type { DatabaseSync } from 'node:sqlite'
import type { Delivery } from './contracts.ts'

export class AgentSessions {
  private readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_sessions (
        session TEXT PRIMARY KEY, platform TEXT NOT NULL, remote TEXT, pending TEXT UNIQUE, acknowledged TEXT
      );
    `)
  }

  get(delivery: Delivery) {
    const row = this.db.prepare('SELECT * FROM agent_sessions WHERE session = ?').get(delivery.sessionKey)
    if (row?.pending) {
      throw new Error(`Unconfirmed Bot delivery ${row.pending}. Check this item's chat before retrying.`)
    }
    return { remote: row?.remote ? String(row.remote) : undefined, done: row?.acknowledged === delivery.deliveryId }
  }

  begin(delivery: Delivery, platform: 'orca-bot') {
    const result = this.db.prepare(`
      INSERT INTO agent_sessions(session, pending, platform) VALUES (?, ?, ?)
      ON CONFLICT(session) DO UPDATE SET pending = excluded.pending
      WHERE pending IS NULL AND acknowledged IS NOT excluded.pending AND platform = excluded.platform
    `).run(delivery.sessionKey, delivery.deliveryId, platform)
    if (!result.changes) throw new Error('CLI delivery already claimed. Check the active listener.')
  }

  created(deliveryId: string, remote: string) {
    const saved = this.db.prepare('UPDATE agent_sessions SET remote = ? WHERE pending = ? AND remote IS NULL')
      .run(remote, deliveryId)
    if (!saved.changes) throw new Error('Could not persist the new chat.')
  }

  resolve(deliveryId: string, remote?: string) {
    const result = remote === undefined
      ? this.db.prepare('UPDATE agent_sessions SET pending = NULL WHERE pending = ?').run(deliveryId)
      : this.db.prepare(`
        UPDATE agent_sessions SET remote = ?, acknowledged = pending, pending = NULL
        WHERE pending = ? AND remote = ?
      `).run(remote, deliveryId, remote)
    if (!result.changes) throw new Error('No matching unconfirmed delivery or chat ID.')
  }
}
