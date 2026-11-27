<script lang="ts">
	import { onMount } from 'svelte';
	import { locale, t } from '#lib/i18n/index.svelte.ts';

	let { ms, large = false }: { ms: number; large?: boolean } = $props();
	let mounted = $state(false);
	onMount(() => (mounted = true));

	const utc = $derived(new Date(ms).toISOString().replace('T', ' ').replace(/(\.000)?Z$/, ''));
	// The browser's zone is only known on the client, so the local line appears after mount.
	const local = $derived(mounted ? new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'long' }).format(new Date(ms)) : '');
</script>

<span class="time" class:large>
	<span class="utc mono">{utc} <small>{t('time.utc')}</small></span>
	{#if local}<span class="local">{local} <small>({t('time.local')})</small></span>{/if}
</span>

<style>
	.time {
		display: inline-flex;
		flex-direction: column;
		line-height: 1.35;
	}
	.local {
		color: var(--muted);
		font-size: 0.86em;
	}
	.large .utc {
		font-size: 21px;
		font-weight: 650;
	}
	.large .local {
		font-size: 15px;
	}
</style>
