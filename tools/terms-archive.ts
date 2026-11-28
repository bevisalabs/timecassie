/**
 * Archive the terms documents of the timestamp authorities, versioned per authority.
 *
 *     node tools/terms-archive.ts [AUTHORITY_ID ...]
 *
 * Reads the document list from the trust document (config/services.json, `terms.sources`
 * with `archive: true`). Each document is downloaded, hashed and stored as
 * docs/terms/<archive>/<YYYY-MM-DD>_<title>.<ext> unless that SHA-256 is already archived;
 * a changed document becomes a new file, nothing is overwritten. A known version whose
 * file is missing locally is written again. docs/terms/<archive>/manifest.json records
 * every version and every failed retrieval.
 *
 * Downloaded documents are third-party material and gitignored; only manifests are committed.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { loadTrustDocument } from '../src/lib/server/services/registry.ts';

const ROOT = resolve(import.meta.dirname, '..');
const TERMS = join(ROOT, 'docs', 'terms');
const MAX_BYTES = 40 * 1024 * 1024;
const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'text/html': 'html', 'text/plain': 'txt', 'application/xhtml+xml': 'html' };

interface Source {
	url: string;
	title: string;
	version: string | null;
	lang: string;
}
interface ManifestEntry extends Source {
	retrieved: string;
	last_seen: string;
	sha256: string;
	size: number;
	content_type: string;
	file: string;
}
interface Manifest {
	authority: string;
	documents: ManifestEntry[];
	failures: { url: string; date: string; error: string }[];
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

async function fetchLimited(url: string): Promise<{ body: Buffer; type: string }> {
	const response = await fetch(url, {
		headers: { 'User-Agent': 'Mozilla/5.0 (compatible; timecassie-terms-archive/2)', Accept: '*/*' },
		signal: AbortSignal.timeout(60_000)
	});
	if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size > MAX_BYTES) throw new Error('document larger than 40 MB');
		chunks.push(Buffer.from(chunk));
	}
	return { body: Buffer.concat(chunks), type: (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim() };
}

async function archive(folderName: string, sources: Source[]): Promise<void> {
	if (!/^[a-z0-9-]+$/.test(folderName)) throw new Error(`bad archive folder ${folderName}`);
	const folder = join(TERMS, folderName);
	mkdirSync(folder, { recursive: true });
	const manifestPath = join(folder, 'manifest.json');
	const manifest: Manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { authority: folderName, documents: [], failures: [] };
	const today = new Date().toISOString().slice(0, 10);
	for (const source of sources) {
		const todays = manifest.documents.find((d) => d.url === source.url && d.retrieved === today);
		// Dynamic pages differ on every fetch; one version per URL and day is enough.
		if (todays && existsSync(join(folder, todays.file))) {
			console.log(`  today  ${folderName}: ${source.url}`);
			continue;
		}
		let body: Buffer;
		let type: string;
		try {
			({ body, type } = await fetchLimited(source.url));
		} catch (e) {
			manifest.failures.push({ url: source.url, date: today, error: String((e as Error).message).slice(0, 200) });
			console.log(`  FAILED ${folderName}: ${source.url}: ${(e as Error).message}`);
			continue;
		}
		const sha256 = createHash('sha256').update(body).digest('hex');
		const known = manifest.documents.find((d) => d.sha256 === sha256);
		if (known) {
			known.last_seen = today;
			if (!existsSync(join(folder, known.file))) {
				writeFileSync(join(folder, known.file), body);
				console.log(`  restored ${folderName}: ${known.file}`);
			} else console.log(`  same   ${folderName}: ${known.file}`);
			continue;
		}
		const ext = EXT[type] ?? (extname(new URL(source.url).pathname).slice(1).replace(/[^a-z0-9]/gi, '') || 'bin');
		const file = `${today}_${slug(source.title)}.${ext}`;
		writeFileSync(join(folder, file), body);
		manifest.documents.push({ ...source, retrieved: today, last_seen: today, sha256, size: body.length, content_type: type, file });
		console.log(`  saved  ${folderName}: ${file} (${body.length} bytes)`);
	}
	writeFileSync(manifestPath, JSON.stringify(manifest, null, '\t') + '\n');
}

const doc = loadTrustDocument(join(ROOT, 'config'));
// Authorities can share an archive folder; their documents are merged per folder.
const folders = new Map<string, Map<string, Source>>();
for (const a of doc.authorities) {
	const folder = a.terms.archive ?? a.id;
	const list = folders.get(folder) ?? new Map<string, Source>();
	for (const s of a.terms.sources) if (s.archive) list.set(s.url, { url: s.url, title: s.title, version: s.version, lang: s.lang });
	folders.set(folder, list);
}
const wanted = process.argv.slice(2);
for (const id of wanted) {
	if (!folders.has(id) && !doc.authorities.some((a) => a.id === id)) {
		console.error(`unknown authority ${id}`);
		process.exit(1);
	}
}
const selected = wanted.length ? new Set(wanted.map((id) => doc.authorities.find((a) => a.id === id)?.terms.archive ?? id)) : new Set(folders.keys());
for (const folder of selected) {
	const sources = [...(folders.get(folder)?.values() ?? [])];
	if (sources.length) await archive(folder, sources);
}
