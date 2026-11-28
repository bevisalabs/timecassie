<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { t } from '#lib/i18n/index.svelte.ts';

	// "Prove ___ existed." The middle word cycles file -> hash -> signature, each change
	// passing through scrambled glyphs, like a value resolving on a terminal.
	const GLYPHS = '0123456789abcdef#%&/<>=+*';
	const HOLD_MS = 2200;
	const STEP_MS = 45;
	const STEPS = 12;

	// A word may carry its article ("eine Datei"): the article stays plain, only the noun
	// is the coloured, scrambling part. English keeps its article in the prefix ("Prove a").
	const entries = $derived(
		t('hero.words')
			.split('|')
			.map((w) => {
				const at = w.lastIndexOf(' ');
				return at < 0 ? { article: '', noun: w } : { article: w.slice(0, at), noun: w.slice(at + 1) };
			})
	);
	const words = $derived(entries.map((e) => e.noun));
	let index = $state(0);
	let shown = $state('');
	const article = $derived(entries[index % entries.length]?.article ?? '');
	let motion = true;
	/** The scramble in progress, if any; a language switch cancels it. */
	let scramble: ReturnType<typeof setInterval> | undefined;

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
	// Only a change of language (not the next word of the cycle) cancels a running scramble.
	$effect(() => {
		const list = words;
		untrack(() => {
			clearInterval(scramble);
			shown = list[index % list.length];
		});
	});
</script>

<h1 aria-label={t('hero.sentence')}>
	<span aria-hidden="true">{t('hero.prefix')}</span>
	{#if article}<span aria-hidden="true">{article}</span>{/if}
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
