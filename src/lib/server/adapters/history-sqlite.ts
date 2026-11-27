/** Health probe time series in SQLite (node:sqlite, built into Node). One file in DATA_DIR. */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { HealthHistory, HistoryBucket, ProbeRecord, ProbeSummary } from '../ports.ts';

const SCHEMA_VERSION = 1;

type Row = Record<string, number | string | null>;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v)));

function toRecord(r: Row): ProbeRecord {
	return {
		authority: String(r.authority),
		checked_ms: Number(r.checked_ms),
		ok: r.ok === 1,
		latency_ms: num(r.latency_ms),
		offset_ms: num(r.offset_ms),
		offset_low_ms: num(r.offset_low_ms),
		offset_high_ms: num(r.offset_high_ms),
		time_shift: r.time_shift === 1,
		observed_algorithm: r.observed_algorithm === null ? null : String(r.observed_algorithm),
		error: r.error === null ? null : String(r.error)
	};
}

export class SqliteHealthHistory implements HealthHistory {
	private readonly db: DatabaseSync;
	private readonly insert: StatementSync;
	private readonly bucketQuery: StatementSync;
	private readonly failureQuery: StatementSync;

	constructor(path: string) {
		if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		this.db = new DatabaseSync(path);
		this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
		const version = Number((this.db.prepare('PRAGMA user_version').get() as Row).user_version);
		if (version > SCHEMA_VERSION) throw new Error(`${path}: schema version ${version} is newer than this program`);
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS probes (
				authority TEXT NOT NULL,
				checked_ms INTEGER NOT NULL,
				ok INTEGER NOT NULL CHECK (ok IN (0, 1)),
				latency_ms INTEGER,
				offset_ms INTEGER,
				offset_low_ms INTEGER,
				offset_high_ms INTEGER,
				time_shift INTEGER NOT NULL CHECK (time_shift IN (0, 1)),
				observed_algorithm TEXT,
				error TEXT
			);
			CREATE INDEX IF NOT EXISTS probes_by_authority ON probes (authority, checked_ms);
			PRAGMA user_version = ${SCHEMA_VERSION};
		`);
		this.insert = this.db.prepare(
			'INSERT INTO probes (authority, checked_ms, ok, latency_ms, offset_ms, offset_low_ms, offset_high_ms, time_shift, observed_algorithm, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
		);
		this.bucketQuery = this.db.prepare(`
			SELECT CAST((checked_ms - :from) / :bucket AS INTEGER) AS b, count(*) AS checks, sum(ok) AS successes,
				min(latency_ms) AS lmin, avg(latency_ms) AS lavg, max(latency_ms) AS lmax,
				min(offset_ms) AS omin, avg(offset_ms) AS oavg, max(offset_ms) AS omax,
				min(offset_low_ms) AS olow, max(offset_high_ms) AS ohigh, sum(time_shift) AS shifts
			FROM probes WHERE authority = :authority AND checked_ms >= :from AND checked_ms < :to
			GROUP BY b ORDER BY b`);
		this.failureQuery = this.db.prepare('SELECT checked_ms, error FROM probes WHERE authority = ? AND ok = 0 AND checked_ms >= ? ORDER BY checked_ms DESC LIMIT ?');
	}

	record(p: ProbeRecord): void {
		this.insert.run(p.authority, p.checked_ms, p.ok ? 1 : 0, p.latency_ms, p.offset_ms, p.offset_low_ms, p.offset_high_ms, p.time_shift ? 1 : 0, p.observed_algorithm, p.error);
	}

	buckets(authority: string, fromMs: number, toMs: number, bucketMs: number): HistoryBucket[] {
		const rows = this.bucketQuery.all({ authority, from: fromMs, to: toMs, bucket: bucketMs }) as Row[];
		return rows.map((r) => ({
			start_ms: fromMs + Number(r.b) * bucketMs,
			checks: Number(r.checks),
			successes: Number(r.successes),
			latency: r.lavg === null ? null : { min: num(r.lmin)!, avg: num(r.lavg)!, max: num(r.lmax)! },
			offset: r.oavg === null ? null : { min: num(r.omin)!, avg: num(r.oavg)!, max: num(r.omax)!, low: num(r.olow)!, high: num(r.ohigh)! },
			time_shifts: Number(r.shifts)
		}));
	}

	failures(authority: string, fromMs: number, limit: number): Pick<ProbeRecord, 'checked_ms' | 'error'>[] {
		return (this.failureQuery.all(authority, fromMs, limit) as Row[]).map((r) => ({ checked_ms: Number(r.checked_ms), error: r.error === null ? null : String(r.error) }));
	}

	summaries(): ProbeSummary[] {
		const latest = this.db
			.prepare('SELECT p.* FROM probes p JOIN (SELECT authority, max(checked_ms) AS m FROM probes GROUP BY authority) l ON p.authority = l.authority AND p.checked_ms = l.m')
			.all() as Row[];
		const counts = new Map(
			(this.db.prepare('SELECT authority, count(*) AS n, sum(ok) AS ok FROM probes GROUP BY authority').all() as Row[]).map((r) => [String(r.authority), r])
		);
		const since = this.db.prepare(
			'SELECT min(checked_ms) AS s FROM probes WHERE authority = ? AND checked_ms > coalesce((SELECT max(checked_ms) FROM probes WHERE authority = ? AND ok != ?), -1)'
		);
		return latest.map((r) => {
			const record = toRecord(r);
			const c = counts.get(record.authority)!;
			const s = since.get(record.authority, record.authority, record.ok ? 1 : 0) as Row;
			return { latest: record, checks: Number(c.n), successes: Number(c.ok), since_ms: Number(s.s ?? record.checked_ms) };
		});
	}

	prune(beforeMs: number): number {
		return Number(this.db.prepare('DELETE FROM probes WHERE checked_ms < ?').run(beforeMs).changes);
	}

	close(): void {
		this.db.close();
	}
}
