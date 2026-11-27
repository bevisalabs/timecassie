<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import HeroClock from '#lib/ui/HeroClock.svelte';
	import HeroTitle from '#lib/ui/HeroTitle.svelte';
	import StampPanel from '#lib/ui/StampPanel.svelte';
</script>

<div class="hero">
	<div class="copy">
		<HeroTitle />
		<p class="lead">{t('app.tagline')}</p>
	</div>
	<HeroClock />
</div>
<section class="glass">
	<h2>{t('stamp.title')}</h2>
	<p class="lead">{t('stamp.intro')}</p>
	<StampPanel />
</section>

<style>
	.hero {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 24px 48px;
		align-items: center;
		padding: 56px 4px 28px;
	}
	.copy .lead {
		font-size: 18px;
		max-width: 46ch;
	}
	@media (max-width: 860px) {
		.hero {
			grid-template-columns: minmax(0, 1fr);
			padding-top: 32px;
		}
	}
</style>
