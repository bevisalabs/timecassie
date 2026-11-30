<script lang="ts">
	import { plainHref, translator } from '#lib/plain/link.ts';

	let { data } = $props();
	const t = $derived(translator(data.lang));
	const a = $derived(data.authority);
</script>

<h1>{t('request.title')}</h1>
<p>{t('request.intro')}</p>
<ul>
	{#each data.list as item (item.id)}
		<li>
			<a href={plainHref(data.lang, '/request', { authority: item.id })}>{item.name}</a> <code>{item.id}</code>
			{#if item.availability !== 'usable'} ({t(`unavailable.${item.availability}`, { seconds: data.shift })}){/if}
		</li>
	{/each}
</ul>

{#if a}
	<hr />
	<h2>{a.name}</h2>
	{#if a.availability !== 'usable'}<p><strong>{t(`unavailable.${a.availability}`, { seconds: data.shift })}.</strong> {t(`request.unavailable.${a.availability}`, { seconds: data.shift })}</p>{/if}
	<p>{t('request.own_responsibility')}</p>
	<h3>{t('request.step.query')}</h3>
	<pre>openssl ts -query -data your-file.pdf -sha256 -cert -out request.tsq</pre>
	<p>{t('request.step.query_note')}</p>
	<h3>{t('request.step.send')}</h3>
	<pre>curl -sS -H 'Content-Type: application/timestamp-query' --data-binary @request.tsq \
  '{a.url}' -o response.tsr</pre>
	<h3>{t('request.step.read')}</h3>
	<pre>openssl ts -reply -in response.tsr -text</pre>
	<p>{t('request.step.read_note')}</p>
	<h3>{t('request.step.verify')}</h3>
	<pre>curl -sS -o {a.id}.pem '{data.origin}/api/v1/authorities/{a.id}/trust'
openssl ts -verify -queryfile request.tsq -in response.tsr -CAfile {a.id}.pem -partial_chain</pre>
	<p>{t('request.step.verify_note', { source: t(`anchor.${a.anchorSource}`) })}</p>
{:else}
	<p>{t('request.pick_first')}</p>
{/if}
