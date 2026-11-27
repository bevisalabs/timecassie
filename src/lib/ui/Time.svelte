<script lang="ts">
	/**
	 * One moment, shown the same way everywhere (like the header clock): what it is on the
	 * left, the value on the right, UTC first. UTC and local use the same format,
	 * YYYY-MM-DD HH:MM:SS.mmm, so they line up; Unix is the exact stored value.
	 */
	import { onMount } from 'svelte';
	import { locale, t } from '#lib/i18n/index.svelte.ts';

	let { ms, large = false }: { ms: number; large?: boolean } = $props();
	let mounted = $state(false);
	onMount(() => (mounted = true));

	const utc = $derived(new Date(ms).toISOString().replace('T', ' ').replace('Z', ''));
	const unix = $derived((ms / 1000).toFixed(3));

	/** The browser's zone is only known on the client, so the local row appears after mount. */
	const local = $derived.by(() => {
		if (!mounted) return null;
		const date = new Date(ms);
		const parts = Object.fromEntries(
			new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' })
				.formatToParts(date)
				.map((p) => [p.type, p.value])
		);
		const zone = new Intl.DateTimeFormat(locale(), { timeZoneName: 'short' }).formatToParts(date).find((p) => p.type === 'timeZoneName')?.value ?? '';
		return { zone, value: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}` };
	});
</script>

<span class="time" class:large>
	<span class="label utc">UTC</span>
	<span class="value utc">{utc}</span>
	<!-- The local row only when it says something else than the UTC row. -->
	{#if local && local.value !== utc}
		<span class="label" title={t('time.local')}>{local.zone}</span>
		<span class="value">{local.value}</span>
	{/if}
	<span class="label" title={t('time.unix_hint')}>{t('time.unix')}</span>
	<span class="value">{unix}</span>
</span>

<style>
	.time {
		display: inline-grid;
		grid-template-columns: auto auto;
		gap: 0 12px;
		align-items: baseline;
		line-height: 1.4;
		font-size: var(--fs-s);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.label {
		font-weight: 600;
	}
	.value {
		font-family: var(--mono);
	}
	.utc {
		color: var(--ink);
	}
	.value.utc {
		font-weight: 600;
	}
	.large {
		font-size: var(--fs-s);
	}
	.large .value.utc {
		font-size: var(--fs-body);
		font-weight: 600;
	}
	.large .label.utc {
		color: var(--signal);
	}
</style>
