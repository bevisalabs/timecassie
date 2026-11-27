<script lang="ts">
	import type { AuthorityInfo } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import AuthorityRows from './AuthorityRows.svelte';
	import { ACCURACY_BUCKETS, accuracyBucket, termsKey } from './format.ts';
	import { app, setCustom } from './state.svelte.ts';

	type GroupBy = 'quality' | 'terms' | 'accuracy' | 'country' | 'region' | 'operator' | 'algorithm' | 'none';
	let groupBy = $state<GroupBy>('quality');

	const ORDER: Record<string, string[]> = {
		quality: ['qualified', 'public-ca', 'community', 'unknown'],
		terms: ['permitted', 'not_addressed', 'conditioned', 'no_terms_found', 'unreviewed'],
		accuracy: [...ACCURACY_BUCKETS]
	};
	const regionNames = $derived.by(() => {
		try {
			return new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'region' });
		} catch {
			return null;
		}
	});
	const countryName = (code: string) => (code === 'ZZ' ? t('auth.country_unknown') : (regionNames?.of(code) ?? code));

	const usable = $derived(app.authorities.filter((a) => a.availability === 'usable'));
	const REASONS = ['terms', 'weak_algorithm', 'time_shift'] as const;
	const unavailable = $derived(REASONS.map((reason) => ({ reason, members: app.authorities.filter((a) => a.availability === reason) })));
	const shift = $derived(app.service?.max_time_shift_seconds ?? 3);

	function keyOf(a: AuthorityInfo): string {
		if (groupBy === 'none') return '';
		if (groupBy === 'terms') return termsKey(a);
		if (groupBy === 'accuracy') return accuracyBucket(a);
		if (groupBy === 'algorithm') return `${a.algorithm.signature} / ${a.algorithm.digest}`;
		return a[groupBy];
	}
	function labelOf(key: string): { label: string; hint: string } {
		if (groupBy === 'quality') return { label: t(`auth.quality.${key}`), hint: t(`auth.quality.${key}.long`) };
		if (groupBy === 'terms') return { label: t(`terms.${key}`), hint: t(`terms.${key}.long`) };
		if (groupBy === 'accuracy') return { label: t(`clock.bucket.${key}`), hint: key === 'not-stated' ? t('clock.none') : '' };
		if (groupBy === 'region') return { label: t(`auth.region.${key}`), hint: '' };
		if (groupBy === 'country') return { label: `${countryName(key)} (${key})`, hint: '' };
		return { label: key, hint: '' };
	}
	const groups = $derived.by(() => {
		const map = new Map<string, AuthorityInfo[]>();
		for (const a of usable) map.set(keyOf(a), [...(map.get(keyOf(a)) ?? []), a]);
		const order = ORDER[groupBy];
		return [...map.entries()]
			.map(([key, members]) => ({ key, ...labelOf(key), members, operators: new Set(members.map((m) => m.operator)).size }))
			.sort((a, b) => (order ? order.indexOf(a.key) - order.indexOf(b.key) : a.label.localeCompare(b.label)));
	});

	/** Quick selection: every usable authority whose stated accuracy is at most `ms`. */
	const within = (ms: number) => usable.filter((a) => a.stated_accuracy !== null && a.stated_accuracy.accuracy_ms <= ms);
	const allSelected = (members: AuthorityInfo[]) => members.every((m) => app.selected.includes(m.id));
	function toggleGroup(members: AuthorityInfo[], on: boolean) {
		const ids = members.map((m) => m.id);
		setCustom(on ? [...app.selected, ...ids] : app.selected.filter((id) => !ids.includes(id)));
	}
</script>

<div class="row" style="justify-content: space-between; margin-bottom: 14px">
	<p class="lead" style="margin: 0">{t('auth.intro', { minutes: app.healthIntervalMinutes })}</p>
	<label class="row" style="font-weight: 500; margin: 0">
		{t('auth.group_by')}
		<select bind:value={groupBy}>
			{#each ['quality', 'terms', 'accuracy', 'country', 'region', 'operator', 'algorithm', 'none'] as g (g)}<option value={g}>{t(`auth.group.${g}`)}</option>{/each}
		</select>
	</label>
</div>
<div class="row quick" role="group" aria-label={t('clock.quick')}>
	<span>{t('clock.quick')}</span>
	{#each [500, 1000] as ms (ms)}
		<button type="button" disabled={within(ms).length === 0} onclick={() => setCustom(within(ms).map((a) => a.id))}>
			{t('clock.quick_within', { accuracy: ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`, count: within(ms).length })}
		</button>
	{/each}
</div>
{#if app.service}<p class="note">{t('terms.mode_note', { mode: t(`terms.mode.${app.service.deployment_mode}`) })}</p>{/if}

{#if app.loadError && !app.loaded}
	<p class="note bad">{t('auth.error')}</p>
{:else if !app.loaded}
	<p class="hint">{t('auth.loading')}</p>
{:else}
	{#each groups as group (group.key)}
		<div class="group">
			{#if groupBy !== 'none'}
				<div class="group-head">
					<label class="inline" title={t('auth.select_group')}>
						<input type="checkbox" checked={allSelected(group.members)} onchange={(e) => toggleGroup(group.members, e.currentTarget.checked)} />
						<span><strong>{group.label}</strong> <small>· {t('auth.operators', { count: group.operators })}</small></span>
					</label>
					{#if group.hint}<small>{group.hint}</small>{/if}
				</div>
			{/if}
			<AuthorityRows members={group.members} />
		</div>
	{/each}

	{#each unavailable as group (group.reason)}
		{#if group.members.length}
			<div class="group disabled">
				<div class="group-head">
					<span><strong>{t(`unavailable.${group.reason}`, { seconds: shift })}</strong> <small>· {group.members.length}</small></span>
					<small>{t(`unavailable.${group.reason}.hint`, { seconds: shift })}</small>
				</div>
				<AuthorityRows members={group.members} selectable={false} />
			</div>
		{/if}
	{/each}
{/if}

<style>
	.group {
		margin-top: 18px;
		padding: 6px 6px 2px;
		border-radius: var(--radius);
		background: var(--raised);
		border: 1px solid var(--line);
	}
	.group.disabled {
		border-style: dashed;
		background: transparent;
	}
	.quick {
		gap: 8px;
		margin-bottom: 10px;
		align-items: center;
	}
	.group-head {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 18px;
		align-items: baseline;
		padding: 10px 12px 6px;
	}
</style>
