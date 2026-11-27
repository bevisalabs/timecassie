<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import StatisticsPanel from '#lib/ui/StatisticsPanel.svelte';
</script>

<section class="glass">
	<h2>{t('stats.title')}</h2>
	<p class="lead">{t('stats.intro')}</p>
	<StatisticsPanel />
</section>
