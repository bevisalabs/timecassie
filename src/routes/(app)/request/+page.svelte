<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import RequestPanel from '#lib/ui/RequestPanel.svelte';
</script>

<section class="glass">
	<h2>{t('request.title')}</h2>
	<p class="lead">{t('request.intro')}</p>
	<RequestPanel />
</section>
