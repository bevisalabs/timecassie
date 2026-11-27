<script lang="ts">
	import type { Check, Part } from '#lib/core/verify.ts';
	import { isoUtc, translator, unix } from '#lib/plain/link.ts';

	let { data, form } = $props();
	const t = $derived(translator(data.lang));
	const PARTS: Part[] = ['document', 'batch', 'lower', 'upper', 'window', 'beacon', 'anchor', 'service'];
	const SYMBOL = { ok: '✓', fail: '✕', info: '·' } as const;
	const report = $derived(form?.report ?? null);
	const values = $derived(form?.values ?? null);
	const text = (c: Check) => t(`check.${c.code}`, { ...c.params, ...(c.params?.reason ? { reason: t(`token.reason.${c.params.reason}`) } : {}) });
	const checksOf = (part: Part) => report?.checks.filter((c) => c.part === part) ?? [];
	const given = $derived(values ? values.hashes.trim().length > 0 : false);
	const matched = $derived(new Set(report?.checks.filter((c) => c.code === 'document_match').map((c) => String(c.params?.hash)) ?? []));
	const named = $derived(new Map((form?.named ?? []).map((d) => [d.hash, d.name])));
</script>

<h1>{t('verify.title')}</h1>
<p>{t('plain.verify_intro')}</p>

{#if form?.error}<p role="alert"><strong>{t('plain.refused')}: {form.error}</strong></p>{/if}

<form method="post" enctype="multipart/form-data">
	<p>
		<label for="receipt"><strong>{t('verify.receipt')}</strong></label><br />
		<input id="receipt" name="receipt" type="file" accept="application/json,.json" required />
	</p>
	<p>
		<label for="hashes"><strong>{t('plain.verify_hashes')}</strong></label><br />
		<textarea id="hashes" name="hashes" rows="3" cols="72" spellcheck="false">{values?.hashes ?? ''}</textarea><br />
		<small>{t('plain.verify_hashes_hint')}</small>
	</p>
	<p>
		<label for="quorum">{t('verify.quorum')}</label>
		<input id="quorum" name="quorum" type="number" min="1" value={values?.quorum ?? ''} />
		<small>{t('verify.quorum_hint')}</small>
	</p>
	<p>
		<label><input type="checkbox" name="beacon" checked={values?.beacon ?? true} /> {t('verify.online_beacon')}</label><br />
		<label><input type="checkbox" name="anchor" checked={values?.anchor ?? true} /> {t('verify.online_anchor')}</label>
	</p>
	<p><button type="submit">{t('verify.submit')}</button></p>
</form>

{#if report}
	<hr />
	<h2>
		{#if !report.valid}✕ {t('verify.invalid')}{:else if !given}✓ {t('verify.valid_no_file')}{:else}✓ {t('verify.valid')}{/if}
	</h2>
	{#if report.receipt}
		<p>{t('verify.summary', { count: report.receipt.hashes.length })}</p>
		{#if report.valid && !given}<p><strong>{t('verify.no_file', { count: report.receipt.hashes.length })}</strong></p>{/if}
		<ul>
			{#each report.receipt.hashes as h (h.hash)}
				<li>
					{#if matched.has(h.hash)}<strong><code>{h.hash}</code> ✓ {t('plain.hash_yours')}</strong>{:else}<code>{h.hash}</code>{/if}
					({t('verify.hash_position', { position: h.index + 1, size: report.receipt.tree.size })}){#if !matched.has(h.hash) && named.has(h.hash)}: <em>{t('verify.hash_named', { name: named.get(h.hash) ?? '' })}</em>{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if report.window}
		<dl>
			<dt>{t('result.not_before')}</dt>
			<dd><code>{isoUtc(report.window.not_before_ms)}</code> (Unix <code>{unix(report.window.not_before_ms)}</code>)</dd>
			<dt>{t('result.not_after')}</dt>
			<dd><code>{isoUtc(report.window.not_after_ms)}</code> (Unix <code>{unix(report.window.not_after_ms)}</code>)</dd>
		</dl>
	{/if}
	<ol>
		{#each PARTS as part (part)}
			<li>
				<strong>{t(`part.${part}`)}</strong>: <small>{t(`part.${part}.attests`)}</small>
				<ul>
					{#each checksOf(part) as c, i (i)}
						<li>
							{SYMBOL[c.status]}
							{#if c.authority}<strong>{c.authority}</strong>:{/if}
							{text(c)}
							{#if c.token} <code>{isoUtc(c.token.time_ms)}</code>{/if}
							{#if c.params?.key}<br /><code>{c.params.key}</code>{/if}
							{#if c.blinding}<br /><small>SHA-256(file) <code>{c.blinding.file_hash}</code>, salt <code>{c.blinding.salt}</code> → <code>{c.blinding.blinded}</code></small>{/if}
						</li>
					{/each}
				</ul>
			</li>
		{/each}
	</ol>
{/if}
