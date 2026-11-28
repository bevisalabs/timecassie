/**
 * Optional blinding, done by the client before it talks to the service: instead of the
 * document hash it submits SHA-256("timecassie/v1/blind\0" || salt(32) || document hash(32)).
 * The service and everyone who later sees the receipt learn nothing about the document,
 * not even whether two receipts belong to the same one. The client must keep the salt.
 */
import { concat, fromHex, sha256, toHex, utf8 } from './bytes.ts';

const TAG = utf8('timecassie/v1/blind\0');

export async function blindHash(saltHex: string, documentHashHex: string): Promise<string> {
	const salt = fromHex(saltHex);
	const hash = fromHex(documentHashHex);
	if (salt.length !== 32 || hash.length !== 32) throw new Error('salt and hash must be 32 bytes');
	return toHex(await sha256(concat(TAG, salt, hash)));
}

/** A receipt as saved by the page: the receipt plus, if blinding was used, the salt. */
export interface ReceiptFile {
	timecassie: 1;
	receipt: unknown;
	blinding?: { salt: string };
	/** Which file each stamped hash came from (names are not part of the proof). */
	documents?: { name: string; hash: string }[];
}

/**
 * The receipt, the salt and the file names a saved receipt file carries. Names are only
 * labels (not part of the proof); malformed entries are dropped, never trusted.
 */
export function unwrapReceiptFile(input: unknown): { receipt: unknown; salt: string | null; documents: { name: string; hash: string }[] } {
	if (typeof input === 'object' && input !== null && (input as ReceiptFile).timecassie === 1 && 'receipt' in input) {
		const file = input as ReceiptFile;
		const salt = file.blinding?.salt;
		if (salt !== undefined && !/^[0-9a-f]{64}$/.test(salt)) throw new Error('invalid blinding salt');
		const documents = (Array.isArray(file.documents) ? file.documents : [])
			.filter((d) => typeof d?.name === 'string' && d.name.length > 0 && d.name.length <= 1024 && typeof d?.hash === 'string' && /^[0-9a-f]{64}$/.test(d.hash))
			.slice(0, 10_000)
			.map((d) => ({ name: d.name, hash: d.hash }));
		return { receipt: file.receipt, salt: salt ?? null, documents };
	}
	return { receipt: input, salt: null, documents: [] };
}
