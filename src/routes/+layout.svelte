<script lang="ts">
	/**
	 * Root layout: nothing but the page. The app's look lives in (app)/+layout.svelte; the
	 * plain style (?style=plain, routes/plain) has neither CSS nor JavaScript.
	 */
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

{@render children()}
