<script lang="ts">
	/** Sign-in page of the plain style: semantic HTML only. */
	import { translator } from '#lib/plain/link.ts';

	let { data, form }: { data: { next: string; lang: string }; form: { error: 'invalid' | 'limited'; name: string; seconds?: number } | null } = $props();
	const t = $derived(translator(data.lang));
</script>

<h1>{t('login.title')}</h1>
<p>{t('login.intro')}</p>
<form method="POST">
	<input type="hidden" name="next" value={data.next} />
	<p><label>{t('login.name')}<br /><input type="text" name="name" autocomplete="username" required maxlength="64" value={form?.name ?? ''} /></label></p>
	<p><label>{t('login.password')}<br /><input type="password" name="password" autocomplete="current-password" required maxlength="200" /></label></p>
	{#if form?.error}<p role="alert"><strong>{form.error === 'limited' ? t('login.limited', { seconds: form.seconds ?? 60 }) : t('login.invalid')}</strong></p>{/if}
	<p><button type="submit">{t('login.submit')}</button></p>
</form>
<p><small>{t('login.api')}</small></p>
