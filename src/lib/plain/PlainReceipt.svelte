<script lang="ts">
	/** A receipt in the plain style: both edges, every token, and the file to keep. */
	import { toBase64, utf8 } from '#lib/core/bytes.ts';
	import type { Receipt } from '#lib/core/schemas.ts';
	import { isoUtc, translator, unix } from './link.ts';

	let { receipt, lang }: { receipt: Receipt; lang: string } = $props();
	const t = $derived(translator(lang));
	const file = $derived(JSON.stringify({ timecassie: 1, receipt }, null, '\t') + '\n');
	// A data: link downloads without any script; the receipt is public data anyway.
	const href = $derived(`data:application/json;base64,${toBase64(utf8(file))}`);
	const name = $derived(`receipt-${receipt.hashes[0].hash.slice(0, 12)}.json`);
</script>

<h2>{t('plain.receipt')}</h2>
<p><a {href} download={name}><strong>{t('plain.download', { name })}</strong></a> · {t('plain.keep')}</p>
<dl>
	<dt>{t('result.not_before')}</dt>
	<dd><code>{isoUtc(receipt.window.not_before_ms)}</code> (Unix <code>{unix(receipt.window.not_before_ms)}</code>)</dd>
	<dt>{t('result.not_after')}</dt>
	<dd><code>{isoUtc(receipt.window.not_after_ms)}</code> (Unix <code>{unix(receipt.window.not_after_ms)}</code>)</dd>
	<dt>{t('plain.quorum')}</dt>
	<dd>{receipt.window.quorum} ({receipt.window.quorum_met ? t('plain.quorum_met') : t('plain.quorum_short', { requested: receipt.window.quorum_requested })})</dd>
	<dt>{t('plain.hashes')}</dt>
	<dd>
		{#each receipt.hashes as h (h.hash)}<code>{h.hash}</code> ({t('verify.hash_position', { position: h.index + 1, size: receipt.tree.size })})<br />{/each}
	</dd>
</dl>
<h3>{t('plain.tokens')}</h3>
<ul>
	{#each [...receipt.pre.map((e) => ['lower', e] as const), ...receipt.post.map((e) => ['upper', e] as const)] as [edge, e], i (i)}
		<li>{t(`part.${edge}`)}: <strong>{e.authority}</strong> <code>{isoUtc(e.time_ms)}</code>, {e.accuracy_ms === null ? t('clock.not_stated') : `±${e.accuracy_ms} ms`} ({t(`clock.source.${e.accuracy_source}`)})</li>
	{/each}
</ul>
<details>
	<summary>{t('plain.json')}</summary>
	<pre>{file}</pre>
</details>
