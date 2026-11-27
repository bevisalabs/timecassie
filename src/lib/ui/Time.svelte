<script lang="ts">
	import { onMount } from 'svelte';
	import { locale, t } from '#lib/i18n/index.svelte.ts';

	let { ms, large = false }: { ms: number; large?: boolean } = $props();
	let mounted = $state(false);
	onMount(() => (mounted = true));

	// Always to the millisecond, and the exact Unix timestamp the value is stored as.
	const utc = $derived(new Date(ms).toISOString().replace('T', ' ').replace('Z', ''));
	const unix = $derived((ms / 1000).toFixed(3));
	// The browser's zone is only known on the client, so the local line appears after mount.
	const local = $derived(
		mounted
			? new Intl.DateTimeFormat(locale(), { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, timeZoneName: 'short' }).format(new Date(ms))
			: ''
	);
</script>

<span class="time" class:large>
	<span class="utc mono">{utc} <small>{t('time.utc')}</small></span>
	{#if local}<span class="local">{local} <small>({t('time.local')})</small></span>{/if}
	<span class="unix mono" title={t('time.unix_hint')}>{t('time.unix')} {unix}</span>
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
	.unix {
		color: var(--muted);
		font-size: 0.8em;
	}
	.large .utc {
		font-size: 21px;
		font-weight: 650;
	}
	.large .local {
		font-size: 15px;
	}
</style>
