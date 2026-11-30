<script lang="ts">
	import type { AuthorityInfo } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import AuthorityRows from './AuthorityRows.svelte';
	import { ACCURACY_BUCKETS, accuracyBucket } from './format.ts';
	import { app, select } from './state.svelte.ts';

	type GroupBy = 'quality' | 'accuracy' | 'country' | 'region' | 'operator' | 'algorithm' | 'none';
	let groupBy = $state<GroupBy>('quality');
	const GROUPINGS: GroupBy[] = ['quality', 'accuracy', 'country', 'region', 'operator', 'algorithm', 'none'];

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
	const REASONS = ['terms', 'weak_algorithm', 'time_shift', 'rate_limited'] as const;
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
	type Base = 'community' | 'qualified' | 'public-ca' | 'eu' | 'all';
	const BASES: Record<Base, (a: AuthorityInfo) => boolean> = {
		community: (a) => a.quality === 'community',
		qualified: (a) => a.quality === 'qualified',
		'public-ca': (a) => a.quality === 'public-ca',
		eu: (a) => a.region === 'eu',
		all: () => true
	};
	// The quick pick sets the base; the accuracy filters narrow it, alone or combined.
	// Every visit starts with the community-run authorities (state.svelte.ts preselection).
	let base = $state<Base | null>('community');
	let inTokens = $state(false);
	let maxMs = $state<number | null>(null);
	const tokenStated = (a: AuthorityInfo) => a.clock_statements.some((s) => s.source === 'token');
	const passes = (a: AuthorityInfo, tokens = inTokens, ms = maxMs) => (!tokens || tokenStated(a)) && (ms === null || (a.stated_accuracy !== null && a.stated_accuracy.accuracy_ms <= ms));
	const result = (b: Base | null, tokens = inTokens, ms = maxMs) => usable.filter((a) => BASES[b ?? 'all'](a) && passes(a, tokens, ms)).map((a) => a.id);
	const sameAsSelection = (list: string[]) => list.length === app.selected.length && list.every((id) => app.selected.includes(id));
	/** The selection still is what the picks and filters produce (not changed by hand since). */
	const current = $derived(base !== null && sameAsSelection(result(base)));
	function pick(b: Base) {
		base = b;
		select(result(b));
	}
	function clearAll() {
		base = null;
		inTokens = false;
		maxMs = null;
		select([]);
	}
	function toggleTokens() {
		inTokens = !inTokens;
		base ??= 'all';
		select(result(base));
	}
	function toggleMs(ms: number) {
		maxMs = maxMs === ms ? null : ms;
		base ??= 'all';
		select(result(base));
	}
	const baseChips = $derived(
		(['community', 'qualified', 'public-ca', 'eu', 'all'] as Base[]).map((b) => ({ b, label: t(`stamp.pick.${b}`), count: result(b, false, null).length }))
	);
	const msLabel = (ms: number) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);
	const unusableCount = $derived(unavailable.reduce((n, g) => n + g.members.length, 0));
	const allSelected = (members: AuthorityInfo[]) => members.every((m) => app.selected.includes(m.id));
	function toggleGroup(members: AuthorityInfo[], on: boolean) {
		const ids = members.map((m) => m.id);
		select(on ? [...app.selected, ...ids] : app.selected.filter((id) => !ids.includes(id)));
	}
</script>

<!-- Two rows of the same kind: what to select, and how to group the list below. -->
<div class="toolbar">
	<div class="bar">
		<span class="bar-label" id="pick-label">{t('auth.select')}</span>
		<div class="row chips" role="group" aria-labelledby="pick-label">
			{#each baseChips as c (c.b)}
				<button type="button" class="chip" aria-pressed={current && base === c.b} disabled={c.count === 0} onclick={() => pick(c.b)}>{c.label}</button>
			{/each}
			<button type="button" class="chip" disabled={app.selected.length === 0 && !inTokens && maxMs === null} onclick={clearAll}>{t('stamp.pick.none')}</button>
		</div>
	</div>
	<div class="bar">
		<span class="bar-label" id="accuracy-label">{t('auth.accuracy_filter')}</span>
		<div class="row chips" role="group" aria-labelledby="accuracy-label">
			<button type="button" class="chip" aria-pressed={inTokens} disabled={!inTokens && result(base, true, maxMs).length === 0} onclick={toggleTokens}>{t('auth.filter.tokens', { count: result(base, true, maxMs).length })}</button>
			{#each [500, 1000] as ms (ms)}
				<button type="button" class="chip" aria-pressed={maxMs === ms} disabled={maxMs !== ms && result(base, inTokens, ms).length === 0} onclick={() => toggleMs(ms)}>{t('clock.quick_within', { accuracy: msLabel(ms), count: result(base, inTokens, ms).length })}</button>
			{/each}
		</div>
	</div>
	<div class="bar">
		<span class="bar-label" id="group-label">{t('auth.group_by')}</span>
		<div class="row chips" role="group" aria-labelledby="group-label">
			{#each GROUPINGS as g (g)}
				<button type="button" class="chip" aria-pressed={groupBy === g} onclick={() => (groupBy = g)}>{t(`auth.group.${g}`)}</button>
			{/each}
		</div>
	</div>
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
		display: grid;
		gap: 8px;
		margin-bottom: 6px;
	}
	.bar {
		display: grid;
		grid-template-columns: 7.5em 1fr;
		gap: 6px 12px;
		align-items: center;
	}
	.bar-label {
		font-weight: 600;
		font-size: var(--fs-s);
	}
	.chips {
		gap: 6px;
	}
	@media (max-width: 640px) {
		.bar {
			grid-template-columns: 1fr;
		}
	}
	.unusable {
		margin-top: 18px;
	}
	.unusable summary {
		cursor: pointer;
		color: var(--muted);
		font-weight: 400;
	}
	.group-head {
		display: flex;
		flex-wrap: wrap;
		gap: 6px 18px;
		align-items: baseline;
		padding: 10px 12px 6px;
	}
</style>
