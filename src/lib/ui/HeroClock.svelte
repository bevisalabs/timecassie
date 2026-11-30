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
	/** Local time split into its zone (shown first, like "UTC") and the time itself. */
	const local = $derived.by(() => {
		if (!now) return null;
		const parts = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' }).formatToParts(now);
		const zone = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
		const time = parts
			.filter((p) => p.type !== 'timeZoneName')
			.map((p) => p.value)
			.join('')
			.trim();
		const localDate = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
		return { zone, time: localDate === date ? time : `${localDate} ${time}` };
	});
	const usable = $derived(app.authorities.filter((a) => a.availability === 'usable'));
	const up = $derived(usable.filter((a) => a.health.state === 'up').length);
</script>

<div class="hero-clock">
<div class="clock" aria-label={t('hero.clock_label', { time: `${date} ${utc} UTC` })} role="timer">
	<span class="edge left" aria-hidden="true"></span>
	<div class="face">
		<!-- One fixed-width cell per character: the display font's digits differ in width,
		     and the brackets must not move as the seconds change. -->
		<!-- What the large time is: UTC, with its date. Local time and Unix follow below. -->
		<dl class="lines top">
			<dt class="utc">UTC</dt>
			<dd class="utc">{date}</dd>
		</dl>
		<span class="time">{#each utc.split('') as ch, i (i)}<span class={ch === ':' ? 'colon' : 'digit'}>{ch}</span>{/each}</span>
		<!-- Same layout as the UTC line: what it is on the left, its value on the right. -->
		<dl class="lines">
			{#if local && now && now.getTimezoneOffset() !== 0}
				<dt>{local.zone}</dt>
				<dd>{local.time}</dd>
			{/if}
			{#if unix !== null}
				<dt title={t('time.unix_hint')}>{t('time.unix')}</dt>
				<dd>{unix}</dd>
			{/if}
		</dl>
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
	.lines.top {
		margin: 0 0 6px;
	}
	.lines {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: 2px 16px;
		margin: 8px 0 0;
		font-size: var(--fs-s);
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}
	.lines dt {
		font-weight: 600;
	}
	.lines dd {
		margin: 0;
		text-align: right;
	}
	.lines .utc {
		color: var(--signal);
		font: 600 var(--fs-m) var(--mono);
	}
	.status {
		margin: 14px 0 0;
		font-size: var(--fs-s);
		color: var(--muted);
	}
</style>
