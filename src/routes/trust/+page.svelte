<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import TrustPanel from '#lib/ui/TrustPanel.svelte';
</script>

<section class="glass">
	<h2>{t('trust.title')}</h2>
	<p class="lead">{t('trust.intro')}</p>
	<TrustPanel />
</section>
