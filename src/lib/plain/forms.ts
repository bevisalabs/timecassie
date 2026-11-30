/** Server side of the plain forms: the same rules, limits and services as the API. */
import { fail, type RequestEvent } from '@sveltejs/kit';
import { StampRequest, type EvidenceKind } from '#lib/core/schemas.ts';
import { ApiError } from '#lib/server/api/http.ts';
import { StampError } from '#lib/server/services/stamp.ts';

/** SHA-256 values from free text: one per line, sha256sum output accepted ("HASH  name"). */
export function hashesFrom(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim().split(/\s+/)[0]?.toLowerCase() ?? '')
		.filter((h) => h.length > 0);
}

export function stampRequestFrom(form: FormData, defaultQuorum: number): StampRequest {
	const hashes = hashesFrom(String(form.get('hashes') ?? ''));
	if (hashes.length === 0) throw new ApiError(422, 'enter at least one SHA-256 hash');
	const evidence: EvidenceKind[] = [];
	if (form.get('beacon')) evidence.push('beacon.drand');
	if (form.get('anchor')) evidence.push('anchor.bitcoin');
	const parsed = StampRequest.safeParse({
		...(hashes.length === 1 ? { hash: hashes[0] } : { hashes }),
		quorum: Number(form.get('quorum') || defaultQuorum),
		servers: form.getAll('servers').map(String),
		on_shortfall: form.get('strict') ? 'fail' : 'best_effort',
		evidence
	});
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new ApiError(422, `${issue.path.join('.') || 'request'}: ${issue.message}`);
	}
	return parsed.data;
}

/** Any refusal as a form failure with the same status and reason the API would give. */
export function refusal<V>(e: unknown, values: V) {
	if (e instanceof ApiError || e instanceof StampError) return fail(e.status, { error: e.message, values });
	console.error('plain form', e);
	return fail(500, { error: 'internal error', values });
}

export function formValues(form: FormData) {
	return {
		hashes: String(form.get('hashes') ?? ''),
		servers: form.getAll('servers').map(String),
		quorum: String(form.get('quorum') ?? ''),
		strict: form.get('strict') !== null,
		beacon: form.get('beacon') !== null,
		anchor: form.get('anchor') !== null
	};
}

export type PlainEvent = RequestEvent;
