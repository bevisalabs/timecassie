<script lang="ts">
	/** Plain style: semantic HTML only. No stylesheet, no style attributes, no scripts. */
	import type { Snippet } from 'svelte';
	import { locales } from '#lib/i18n/index.svelte.ts';
	import { plainHref, translator } from '#lib/plain/link.ts';

	let { data, children }: { data: { lang: string; serviceKey: string; mode: string; version: string; user: string | null; source: string }; children: Snippet } = $props();
	const t = $derived(translator(data.lang));
	const nav = [
		['/', 'nav.stamp'],
		['/verify', 'nav.verify'],
		['/request', 'nav.request'],
		['/trust', 'nav.trust']
	] as const;
</script>

<svelte:head>
	<title>TimeCassie</title>
	<meta name="description" content="TimeCassie – Cryptographic Attestation of Stamps Signed by Independent Eyewitnesses" />
</svelte:head>

<header>
	<p><a href={plainHref(data.lang, '/')}><strong>TimeCassie</strong></a> · {t('plain.tagline')}</p>
	<nav aria-label={t('nav.label')}>
		{#each nav as [path, key], i (path)}{#if i > 0} | {/if}<a href={plainHref(data.lang, path)}>{t(key)}</a>{/each}
		| <a href="/api/v1/openapi.json">{t('nav.api')}</a>
		| {#each locales as l, i (l.code)}{#if i > 0} / {/if}<a href={plainHref(l.code, '/')} hreflang={l.code}>{l.name}</a>{/each}
		| <a href="/">{t('plain.full')}</a>
	</nav>
	{#if data.user}
		<form method="POST" action="/logout?style=plain"><p>{t('login.signed_in', { name: data.user })} <button type="submit">{t('login.sign_out')}</button></p></form>
	{/if}
	<hr />
</header>

<main>
	{@render children()}
</main>

<footer>
	<hr />
	<p><small>TimeCassie – {t('app.tagline_long')} · {t('footer.version', { version: data.version })} · {t('footer.key')}: <code>{data.serviceKey}</code> · <a href={data.source}>{t('footer.source')}</a> (AGPL-3.0-only) · {t('plain.note')}</small></p>
</footer>
