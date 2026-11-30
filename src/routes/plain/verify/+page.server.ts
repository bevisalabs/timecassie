import { fail } from '@sveltejs/kit';
import { unwrapReceiptFile } from '#lib/core/blind.ts';
import { verifyReceipt } from '#lib/core/verify.ts';
import { ApiError, rateLimit } from '#lib/server/api/http.ts';
import { getContainer } from '#lib/server/container.ts';
import { hashesFrom } from '#lib/plain/forms.ts';

const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;

export const actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const values = { hashes: String(form.get('hashes') ?? ''), quorum: String(form.get('quorum') ?? ''), beacon: form.get('beacon') !== null, anchor: form.get('anchor') !== null };
		try {
			rateLimit(event); // online checks make outbound requests
		} catch (e) {
			return fail(e instanceof ApiError ? e.status : 429, { error: (e as Error).message, values });
		}
		const file = form.get('receipt');
		if (!(file instanceof File) || file.size === 0) return fail(422, { error: 'choose a receipt file', values });
		if (file.size > MAX_RECEIPT_BYTES) return fail(413, { error: 'receipt file too large', values });
		let unwrapped: ReturnType<typeof unwrapReceiptFile>;
		try {
			unwrapped = unwrapReceiptFile(JSON.parse(await file.text()));
		} catch {
			return fail(422, { error: 'the receipt file is not valid JSON', values });
		}
		const hashes = hashesFrom(values.hashes);
		if (hashes.some((h) => !/^[0-9a-f]{64}$/.test(h))) return fail(422, { error: 'hashes must be 64 hex characters', values });
		const quorum = values.quorum ? Number(values.quorum) : undefined;
		if (quorum !== undefined && (!Number.isInteger(quorum) || quorum < 1)) return fail(422, { error: 'quorum must be a positive integer', values });
		const c = getContainer();
		const report = await verifyReceipt(unwrapped.receipt, {
			...c.registry.verifier(),
			quorum,
			documentHashes: hashes,
			salt: unwrapped.salt ?? undefined,
			serviceKey: c.signer.publicKeyHex,
			online: values.beacon || values.anchor ? { fetch: (url, init) => fetch(url, init), beacon: values.beacon, anchor: values.anchor } : undefined
		});
		return { report, values, named: unwrapped.documents, salted: unwrapped.salt !== null, fileName: file.name };
	}
};
