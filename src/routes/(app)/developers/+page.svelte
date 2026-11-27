<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import ApiHelp from '#lib/ui/ApiHelp.svelte';
</script>

<section class="glass">
	<h2>{t('api.title')}</h2>
	<ApiHelp />
</section>
