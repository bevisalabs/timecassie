<script lang="ts">
	/** Sign-in page of the full style. Works without JavaScript: a plain form post. */
	import { translate } from '#lib/i18n/index.svelte.ts';
	import '../../app.css';

	let { data, form }: { data: { next: string; lang: string; source: string }; form: { error: 'invalid' | 'limited'; name: string; seconds?: number } | null } = $props();
	const t = (key: string, params: Record<string, string | number> = {}) => translate(data.lang, key, params);
</script>

<svelte:head>
	<title>{t('login.title')} – TimeCassie</title>
</svelte:head>

<main class="login">
	<p class="brand">Time<span>Cassie</span></p>
	<h1>{t('login.title')}</h1>
	<p class="hint">{t('login.intro')}</p>
	<form method="POST">
		<input type="hidden" name="next" value={data.next} />
		<label>
			<span>{t('login.name')}</span>
			<input type="text" name="name" autocomplete="username" required maxlength="64" value={form?.name ?? ''} />
		</label>
		<label>
			<span>{t('login.password')}</span>
			<input type="password" name="password" autocomplete="current-password" required maxlength="200" />
		</label>
		{#if form?.error}
			<p class="note bad" role="alert">{form.error === 'limited' ? t('login.limited', { seconds: form.seconds ?? 60 }) : t('login.invalid')}</p>
		{/if}
		<button class="primary" type="submit">{t('login.submit')}</button>
	</form>
	<p class="hint">{t('login.api')}</p>
	<p class="hint"><a href={data.source} rel="noopener">{t('footer.source')}</a> (AGPL-3.0-only)</p>
</main>

<style>
	.login {
		max-width: 380px;
		margin: 12vh auto 0;
		padding: 0 16px;
	}
	.brand {
		font: 700 var(--fs-l) var(--display);
	}
	.brand span {
		color: var(--signal);
	}
	h1 {
		font-size: var(--fs-xl);
	}
	form {
		display: grid;
		gap: 14px;
		margin: 20px 0;
	}
	label {
		display: grid;
		gap: 6px;
		font-weight: 600;
	}
	button {
		justify-self: start;
	}
</style>
