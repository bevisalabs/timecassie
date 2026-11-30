<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { initLocale, locale, locales, setLocale, t } from '#lib/i18n/index.svelte.ts';
	import { watchSession } from '#lib/ui/session.ts';
	import { app, refresh } from '#lib/ui/state.svelte.ts';
	import type { LayoutProps } from './$types';
	import '../../app.css';

	let { children, data }: LayoutProps = $props();

	const tabs = [
		{ href: '/', key: 'stamp' },
		{ href: '/verify', key: 'verify' },
		{ href: '/request', key: 'request' },
		{ href: '/trust', key: 'trust' },
		{ href: '/statistics', key: 'statistics' },
		{ href: '/how', key: 'how' },
		{ href: '/developers', key: 'api' }
	];

	onMount(() => {
		initLocale();
		try {
			const theme = localStorage.getItem('theme');
			if (theme) document.documentElement.dataset.theme = theme;
		} catch {
			// no stored preference
		}
		// A session that ends while the page is open (expired, user removed): back to the login.
		const unwatch = watchSession();
		void refresh();
		// Health is re-checked on the server every few minutes; pick the results up regularly.
		const timer = setInterval(() => void refresh(), 60_000);
		return () => {
			clearInterval(timer);
			unwatch();
		};
	});

	function toggleTheme() {
		const root = document.documentElement;
		const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
		root.dataset.theme = dark ? 'light' : 'dark';
		try {
			localStorage.setItem('theme', root.dataset.theme);
		} catch {
			// lasts for this visit only
		}
	}
</script>

<svelte:head>
	<title>TimeCassie</title>
	<meta name="description" content="TimeCassie – Cryptographic Attestation of Stamps Signed by Independent Eyewitnesses: proof that a file, a hash or a signature existed between two moments, confirmed by independent timestamp authorities." />
</svelte:head>

<header class="top">
	<a class="brand" href="/">Time<span>Cassie</span></a>
	<div class="row tools">
		<select aria-label="Language" value={locale()} onchange={(e) => setLocale(e.currentTarget.value)}>
			{#each locales as l (l.code)}<option value={l.code}>{l.name}</option>{/each}
		</select>
		<button class="chip" type="button" onclick={toggleTheme} title={t('theme.toggle')} aria-label={t('theme.toggle')}>◐</button>
		{#if data.user}
			<form method="POST" action="/logout" class="row session">
				<small title={t('login.signed_in', { name: data.user })}>{data.user}</small>
				<button class="chip" type="submit">{t('login.sign_out')}</button>
			</form>
		{/if}
	</div>
	<nav class="tabs" aria-label={t('nav.label')}>
		{#each tabs as tab (tab.href)}
			<a href={tab.href} aria-current={page.url.pathname === tab.href ? 'page' : undefined}>{t(`nav.${tab.key}`)}</a>
		{/each}
	</nav>
</header>

<main class="wrap">
	{@render children()}
	<footer>
		{#if app.service}
			<small>TimeCassie – {t('app.tagline_long')} · {t('footer.version', { version: app.service.version })} · {t('footer.key')}: <span class="mono">{app.service.public_key}</span> · <a href={app.service.source.url} rel="noopener">{t('footer.source')}</a> ({app.service.source.license})</small>
		{/if}
	</footer>
</main>

<style>
	.top {
		position: sticky;
		top: 0;
		z-index: 10;
		display: grid;
		grid-template-columns: auto 1fr auto;
		grid-template-areas: 'brand tabs tools';
		align-items: center;
		gap: 4px 28px;
		padding: 0 max(20px, calc((100vw - 1080px) / 2));
		border-bottom: 1px solid var(--line);
		background: color-mix(in srgb, var(--page) 82%, transparent);
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
	}
	.brand {
		grid-area: brand;
		font: 600 var(--fs-l)/1 var(--display);
		letter-spacing: 0.02em;
		color: var(--ink);
		text-decoration: none;
		padding: 16px 0;
	}
	.brand span {
		color: var(--signal);
	}
	.tabs {
		grid-area: tabs;
		display: flex;
		gap: 2px;
		overflow-x: auto;
		scrollbar-width: none;
		align-self: stretch;
	}
	.tabs a {
		display: flex;
		align-items: center;
		padding: 0 12px;
		color: var(--muted);
		text-decoration: none;
		font-weight: 400;
		font-size: var(--fs-m);
		white-space: nowrap;
		border-bottom: 2px solid transparent;
		margin-bottom: -1px;
	}
	.tabs a:hover {
		color: var(--ink);
	}
	.tabs a[aria-current='page'] {
		color: var(--ink);
		border-bottom-color: var(--signal);
	}
	.tools {
		grid-area: tools;
	}
	.tools select {
		padding: 5px 8px;
	}
	footer {
		padding: 8px 8px 48px;
		overflow-wrap: anywhere;
	}
	@media (max-width: 900px) {
		.top {
			grid-template-columns: 1fr auto;
			grid-template-areas: 'brand tools' 'tabs tabs';
			padding: 0 16px;
		}
		.brand {
			padding: 12px 0 6px;
		}
		.tabs a {
			padding: 10px 12px;
		}
	}
	.session {
		gap: 8px;
		margin: 0;
	}
</style>
