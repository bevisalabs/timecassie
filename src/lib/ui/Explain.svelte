<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';

	const who = ['you', 'service', 'tsa', 'calendar', 'lookup'];
</script>

<div class="grid cols-2">
	<div>
		<h3>{t('how.steps.title')}</h3>
		<ol>
			{#each [1, 2, 3, 4, 5] as n (n)}<li>{t(`how.step${n}`)}</li>{/each}
		</ol>
	</div>
	<div>
		<h3>{t('how.quorum.title')}</h3>
		<p>{t('how.quorum.intro')}</p>
		<ul>
			{#each [1, 2, 3] as n (n)}<li>{t(`how.quorum.${n}`)}</li>{/each}
		</ul>
		<p class="hint">{t('how.quorum.verify')}</p>
	</div>
	<div>
		<h3>{t('how.anchor.title')}</h3>
		<p>{t('how.anchor.text')}</p>
		<p class="hint">{t('how.anchor.cost')}</p>
	</div>
	<div>
		<h3>{t('how.beacon.title')}</h3>
		<p>{t('how.beacon.text')}</p>
		<h3>{t('how.limits.title')}</h3>
		<ul>
			{#each [1, 2, 3] as n (n)}<li>{t(`how.limits.${n}`)}</li>{/each}
		</ul>
	</div>
</div>

<h3>{t('how.terms.title')}</h3>
<p>{t('how.terms.text')}</p>
<p class="hint">{t('how.terms.modes')}</p>

<h3>{t('how.data.title')}</h3>
<div class="table-scroll">
	<table>
		<tbody>
			{#each who as w (w)}
				<tr><td><strong>{t(`how.data.${w}`)}</strong></td><td>{t(`how.data.${w}.sees`)}</td></tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
	ol,
	ul {
		padding-left: 20px;
		margin: 0 0 12px;
	}
	li {
		margin-bottom: 7px;
	}
	td:first-child {
		white-space: nowrap;
	}
	@media (max-width: 640px) {
		td:first-child {
			white-space: normal;
		}
	}
</style>
