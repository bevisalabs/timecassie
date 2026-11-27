<script lang="ts">
	import PlainReceipt from '#lib/plain/PlainReceipt.svelte';
	import { translator } from '#lib/plain/link.ts';

	let { data } = $props();
	const t = $derived(translator(data.lang));
</script>

<svelte:head>
	<!-- Without JavaScript the page asks again by itself, when the batch should be done. -->
	{#if data.state === 'pending'}<meta http-equiv="refresh" content={String(data.seconds)} />{/if}
</svelte:head>

<h1>{t('stamp.title')}</h1>
{#if data.state === 'pending'}
	<p>{t('plain.ticket_pending', { seconds: data.seconds })}</p>
{:else if data.state === 'failed'}
	<p role="alert"><strong>{t('plain.refused')}: {data.error}</strong></p>
{:else}
	<PlainReceipt receipt={data.receipt} lang={data.lang} />
{/if}
