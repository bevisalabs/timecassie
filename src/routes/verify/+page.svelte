<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import VerifyPanel from '#lib/ui/VerifyPanel.svelte';
</script>

<section class="glass">
	<h2>{t('verify.title')}</h2>
	<p class="lead">{t('verify.intro')}</p>
	<VerifyPanel />
</section>
