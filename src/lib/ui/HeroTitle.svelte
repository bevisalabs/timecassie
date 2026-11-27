<script lang="ts">
	import { onMount } from 'svelte';
	import { t } from '#lib/i18n/index.svelte.ts';

	// "Prove ___ existed." The middle word cycles file -> hash -> signature, each change
	// passing through scrambled glyphs, like a value resolving on a terminal.
	const GLYPHS = '0123456789abcdef#%&/<>=+*';
	const HOLD_MS = 2200;
	const STEP_MS = 45;
	const STEPS = 12;

	const words = $derived(t('hero.words').split('|'));
	let index = $state(0);
	let shown = $state('');
	let motion = true;

	function scrambleTo(target: string) {
		let step = 0;
		const from = shown;
		const length = Math.max(from.length, target.length);
		const timer = setInterval(() => {
			step++;
			const settled = Math.floor((step / STEPS) * length);
			shown = Array.from({ length }, (_, i) => (i < settled ? (target[i] ?? '') : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]))
				.join('')
				.slice(0, step >= STEPS ? target.length : length);
			if (step >= STEPS) {
				clearInterval(timer);
				shown = target;
			}
		}, STEP_MS);
		return timer;
	}

	onMount(() => {
		motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
		shown = words[0];
		if (!motion) return;
		let scramble: ReturnType<typeof setInterval> | undefined;
		const cycle = setInterval(() => {
			index = (index + 1) % words.length;
			clearInterval(scramble);
			scramble = scrambleTo(words[index]);
		}, HOLD_MS);
		return () => {
			clearInterval(cycle);
			clearInterval(scramble);
		};
	});
	// A language switch shows the new word at once.
	$effect(() => {
		shown = words[index % words.length];
	});
</script>

<h1 aria-label={t('hero.sentence')}>
	<span aria-hidden="true">{t('hero.prefix')}</span>
	<span class="word" aria-hidden="true">{shown || words[0]}</span>
	<span aria-hidden="true">{t('hero.suffix')}</span>
</h1>

<style>
	h1 {
		font-size: clamp(34px, 5vw, 56px);
		margin-bottom: 14px;
		display: flex;
		flex-wrap: wrap;
		column-gap: 0.28em;
		align-items: baseline;
	}
	.word {
		color: var(--signal);
		font-family: var(--mono);
		font-weight: 500;
		font-size: 0.86em;
		/* Room for the longest word, so the line does not jump while it changes. */
		min-width: 9.2ch;
		white-space: nowrap;
	}
</style>
