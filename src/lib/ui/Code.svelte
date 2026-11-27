<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';

	let { text }: { text: string } = $props();
	let copied = $state(false);

	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
			copied = true;
			setTimeout(() => (copied = false), 1500);
		} catch {
			// clipboard not available: the text can still be selected
		}
	}
</script>

<div class="code">
	<button class="chip" type="button" onclick={copy}>{copied ? t('copied') : t('copy')}</button>
	<pre>{text}</pre>
</div>

<style>
	.code {
		position: relative;
		margin: 8px 0 16px;
	}
	button {
		position: absolute;
		top: 8px;
		right: 8px;
		background: rgba(255, 255, 255, 0.14);
		color: #e6e8ff;
		border-color: rgba(255, 255, 255, 0.2);
	}
</style>
