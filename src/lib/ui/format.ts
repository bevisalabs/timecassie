/** Small display helpers shared by the components. */
import type { Algorithm, AuthorityInfo, Condition } from '#lib/core/schemas.ts';
import { t } from '#lib/i18n/index.svelte.ts';

export const algorithmText = (a: Algorithm) => `${a.signature} ${a.key} / ${a.digest}`;

export const conditionText = (c: Condition) => t(`cond.${c.code}`, c.params ?? {});

/** The terms state shown as one badge: the verdict for this server's mode, or the review state. */
export const termsKey = (a: AuthorityInfo) => a.terms_verdict ?? a.terms.status;

export const usable = (a: AuthorityInfo) => a.availability === 'usable';

/** A stored probe failure code as text: timeout, network, http_503, token_signature, ... */
export function errorText(code: string | null): string {
	if (!code) return '';
	if (code.startsWith('http_')) return t('probe.error.http', { status: code.slice(5) });
	if (code.startsWith('token_')) return t('probe.error.token', { reason: t(`token.reason.${code.slice(6)}`) });
	return t(`probe.error.${code}`);
}
