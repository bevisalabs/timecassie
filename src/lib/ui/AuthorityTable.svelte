<script lang="ts">
	import type { AuthorityInfo } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import AuthorityRows from './AuthorityRows.svelte';
	import { ACCURACY_BUCKETS, accuracyBucket } from './format.ts';
	import { app, select } from './state.svelte.ts';

	type GroupBy = 'quality' | 'accuracy' | 'country' | 'region' | 'operator' | 'algorithm' | 'none';
	let groupBy = $state<GroupBy>('quality');

	const ORDER: Record<string, string[]> = {
		// The preselection (community) first, so what a stamp uses is visible on arrival.
		quality: ['community', 'qualified', 'public-ca', 'unknown'],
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
		if (groupBy === 'accuracy') return accuracyBucket(a);
		if (groupBy === 'algorithm') return `${a.algorithm.signature} / ${a.algorithm.digest}`;
		return a[groupBy];
	}
	function labelOf(key: string): { label: string; hint: string } {
		if (groupBy === 'quality') return { label: t(`auth.quality.${key}`), hint: t(`auth.quality.${key}.long`) };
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

	/**
	 * Quick picks: each one only ticks boxes in the list below, so the list always shows
	 * exactly what a stamp will use.
	 */
	const ids = (keep: (a: AuthorityInfo) => boolean) => usable.filter(keep).map((a) => a.id);
	const within = (ms: number) => ids((a) => a.stated_accuracy !== null && a.stated_accuracy.accuracy_ms <= ms);
	const picks = $derived([
		{ label: t('stamp.pick.community'), ids: ids((a) => a.quality === 'community') },
		{ label: t('stamp.pick.qualified'), ids: ids((a) => a.quality === 'qualified') },
		{ label: t('stamp.pick.public-ca'), ids: ids((a) => a.quality === 'public-ca') },
		{ label: t('stamp.pick.eu'), ids: ids((a) => a.region === 'eu') },
		{ label: t('stamp.pick.all'), ids: ids(() => true) }
	]);
	const accuracyPicks = $derived([500, 1000].map((ms) => ({ label: t('clock.quick_within', { accuracy: ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`, count: within(ms).length }), ids: within(ms) })));
	const isPicked = (list: string[]) => list.length > 0 && list.length === app.selected.length && list.every((id) => app.selected.includes(id));
	const unusableCount = $derived(unavailable.reduce((n, g) => n + g.members.length, 0));
	const allSelected = (members: AuthorityInfo[]) => members.every((m) => app.selected.includes(m.id));
	function toggleGroup(members: AuthorityInfo[], on: boolean) {
		const ids = members.map((m) => m.id);
		select(on ? [...app.selected, ...ids] : app.selected.filter((id) => !ids.includes(id)));
	}
</script>

<div class="toolbar">
	<div class="row picks" role="group" aria-label={t('stamp.pick')}>
		{#each picks as pick (pick.label)}
			<button type="button" class="chip" aria-pressed={isPicked(pick.ids)} disabled={pick.ids.length === 0} onclick={() => select(pick.ids)}>{pick.label}</button>
		{/each}
		<button type="button" class="chip" disabled={app.selected.length === 0} onclick={() => select([])}>{t('stamp.pick.none')}</button>
		<span class="divider" aria-hidden="true"></span>
		{#each accuracyPicks as pick (pick.label)}
			<button type="button" class="chip" aria-pressed={isPicked(pick.ids)} disabled={pick.ids.length === 0} onclick={() => select(pick.ids)}>{pick.label}</button>
		{/each}
	</div>
	<label class="row groupby">
		{t('auth.group_by')}
		<select bind:value={groupBy}>
			{#each ['quality', 'accuracy', 'country', 'region', 'operator', 'algorithm', 'none'] as g (g)}<option value={g}>{t(`auth.group.${g}`)}</option>{/each}
		</select>
	</label>
</div>
<p class="hint">{t('auth.intro', { minutes: app.healthIntervalMinutes })}</p>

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

	{#if unusableCount}
		<details class="unusable">
			<summary>{t('auth.unusable', { count: unusableCount })}</summary>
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
		</details>
	{/if}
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
	.toolbar {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		align-items: center;
		gap: 10px 18px;
		margin-bottom: 6px;
	}
	.picks {
		gap: 6px;
	}
	.divider {
		width: 1px;
		align-self: stretch;
		background: var(--line-strong);
		margin: 2px 4px;
	}
	.groupby {
		font-weight: 500;
		margin: 0;
	}
	.unusable {
		margin-top: 18px;
	}
	.unusable summary {
		cursor: pointer;
		color: var(--muted);
		font-weight: 500;
	}
	.group-head {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 18px;
		align-items: baseline;
		padding: 10px 12px 6px;
	}
</style>
