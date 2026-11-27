<script lang="ts">
	import { onMount } from 'svelte';
	import { locale, t } from '#lib/i18n/index.svelte.ts';
	import { app } from './state.svelte.ts';

	// The page's own idea: the current moment, between the two edges of a time window.
	let now = $state<Date | null>(null);
	onMount(() => {
		now = new Date();
		const timer = setInterval(() => (now = new Date()), 1000);
		return () => clearInterval(timer);
	});
	const utc = $derived(now ? now.toISOString().slice(11, 19) : '--:--:--');
	const date = $derived(now ? now.toISOString().slice(0, 10) : '');
	const unix = $derived(now ? Math.floor(now.getTime() / 1000) : null);
	const local = $derived(now ? new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).format(now) : '');
	const usable = $derived(app.authorities.filter((a) => a.availability === 'usable'));
	const up = $derived(usable.filter((a) => a.health.state === 'up').length);
</script>

<div class="hero-clock">
<div class="clock" aria-label={t('hero.clock_label', { time: `${date} ${utc} UTC` })} role="timer">
	<span class="edge left" aria-hidden="true"></span>
	<div class="face">
		<!-- One fixed-width cell per character: the display font's digits differ in width,
		     and the brackets must not move as the seconds change. -->
		<span class="time">{#each utc.split('') as ch, i (i)}<span class={ch === ':' ? 'colon' : 'digit'}>{ch}</span>{/each}</span>
		<span class="zone">UTC · {date}</span>
		{#if local}<span class="local">{local}</span>{/if}
		{#if unix !== null}<span class="unix" title={t('time.unix_hint')}>{t('time.unix')} {unix}</span>{/if}
	</div>
	<span class="edge right" aria-hidden="true"></span>
</div>
{#if app.loaded}<p class="status"><span class="dot up"></span>{t('hero.status', { up, total: usable.length })}</p>{/if}
</div>

<style>
	.clock {
		display: grid;
		grid-template-columns: 22px auto 22px;
		align-items: stretch;
		gap: 18px;
		width: fit-content;
	}
	.edge {
		border: 3px solid var(--signal);
		border-radius: 3px;
	}
	.edge.left {
		border-right: 0;
	}
	.edge.right {
		border-left: 0;
	}
	.face {
		display: flex;
		flex-direction: column;
		padding: 10px 0;
	}
	.time {
		font: 600 clamp(48px, 9vw, 86px) / 1 var(--display);
		font-variant-numeric: tabular-nums;
		letter-spacing: 0.02em;
	}
	.time .digit,
	.time .colon {
		display: inline-block;
		text-align: center;
	}
	.time .digit {
		width: 0.62em;
	}
	.time .colon {
		width: 0.3em;
	}
	.zone {
		margin-top: 8px;
		font: 500 15px var(--mono);
		color: var(--signal);
	}
	.local {
		font-size: 14px;
		color: var(--muted);
	}
	.unix {
		margin-top: 2px;
		font: 500 14px var(--mono);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.status {
		margin: 14px 0 0;
		font-size: 14px;
		color: var(--muted);
	}
</style>
