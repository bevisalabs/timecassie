/**
 * Canonical JSON for signing and hashing.
 *
 * RFC 8785 (JSON Canonicalization Scheme), restricted to the value types a receipt
 * uses: objects, arrays, strings, booleans, null and safe integers. Non-integer numbers
 * are rejected, which avoids the number serialization rules of RFC 8785 section 3.2.2.3.
 * Keys are sorted by UTF-16 code units (section 3.2.3), which is what Array.prototype.sort
 * does for strings; strings are serialized as JSON.stringify does (section 3.2.2.2).
 */
export function canonicalize(value: unknown): string {
	if (value === null || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'string') return JSON.stringify(value);
	if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) throw new Error('canonical JSON allows only safe integers');
		return String(value);
	}
	if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
	if (typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalize(v)).join(',') + '}';
	}
	throw new Error(`canonical JSON cannot encode ${typeof value}`);
}
