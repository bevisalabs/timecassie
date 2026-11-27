/** Tickets of batched requests in SQLite (node:sqlite). Survives restarts; pending tickets of a previous run are failed. */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TicketRecord, TicketStore } from '../ports.ts';

const SCHEMA_VERSION = 1;
type Row = Record<string, number | string | null>;

export class SqliteTicketStore implements TicketStore {
	private readonly db: DatabaseSync;

	constructor(path: string) {
		if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(path);
		this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
		const version = Number((this.db.prepare('PRAGMA user_version').get() as Row).user_version);
		if (version > SCHEMA_VERSION) throw new Error(`${path}: schema version ${version} is newer than this program`);
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS tickets (
				id TEXT PRIMARY KEY,
				created_ms INTEGER NOT NULL,
				ready_ms INTEGER NOT NULL,
				hashes INTEGER NOT NULL,
				state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
				receipt TEXT,
				error_status INTEGER,
				error_detail TEXT
			);
			CREATE INDEX IF NOT EXISTS tickets_by_created ON tickets (created_ms);
			PRAGMA user_version = ${SCHEMA_VERSION};
		`);
		// Requests queued by a previous run were never attested.
		this.db.prepare("UPDATE tickets SET state = 'failed', error_status = 503, error_detail = ? WHERE state = 'pending'").run('the service restarted before the batch closed; send the request again');
	}

	create(t: Pick<TicketRecord, 'id' | 'created_ms' | 'ready_ms' | 'hashes'>): void {
		this.db.prepare("INSERT INTO tickets (id, created_ms, ready_ms, hashes, state) VALUES (?, ?, ?, ?, 'pending')").run(t.id, t.created_ms, t.ready_ms, t.hashes);
	}

	complete(id: string, receipt: string): void {
		this.db.prepare("UPDATE tickets SET state = 'done', receipt = ? WHERE id = ? AND state = 'pending'").run(receipt, id);
	}

	fail(id: string, error: { status: number; detail: string }): void {
		this.db.prepare("UPDATE tickets SET state = 'failed', error_status = ?, error_detail = ? WHERE id = ? AND state = 'pending'").run(error.status, error.detail, id);
	}

	get(id: string): TicketRecord | null {
		const r = this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as Row | undefined;
		if (!r) return null;
		return {
			id: String(r.id),
			created_ms: Number(r.created_ms),
			ready_ms: Number(r.ready_ms),
			hashes: Number(r.hashes),
			state: r.state as TicketRecord['state'],
			receipt: r.receipt === null ? null : String(r.receipt),
			error: r.error_status === null ? null : { status: Number(r.error_status), detail: String(r.error_detail) }
		};
	}

	prune(beforeMs: number): number {
		return Number(this.db.prepare('DELETE FROM tickets WHERE created_ms < ?').run(beforeMs).changes);
	}

	close(): void {
		this.db.close();
	}
}
