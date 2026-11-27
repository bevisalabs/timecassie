<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import AuthorityTable from '#lib/ui/AuthorityTable.svelte';
</script>

<section class="glass">
	<h2>{t('auth.title')}</h2>
	<AuthorityTable />
</section>
