<script lang="ts">
	import { blindHash, type ReceiptFile } from '#lib/core/blind.ts';
	import type { Receipt, TokenEntry } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { goto } from '$app/navigation';
	import AuthorityRows from './AuthorityRows.svelte';
	import FileField from './FileField.svelte';
	import { app, download, hashFile, operatorsIn, select } from './state.svelte.ts';
	import Time from './Time.svelte';

	let hash = $state('');
	/** Files chosen for this stamp, with their SHA-256 (computed here, never uploaded). */
	let files = $state<{ name: string; hash: string }[]>([]);
	let hashing = $state(false);
	// Blinding is on by default: the service then never sees the real hash.
	let blind = $state(true);
	let quorum = $state(2);
	let strict = $state(false);
	let anchor = $state(false);
	// A fresh public drand round in the lower edge, on by default.
	let beacon = $state(true);
	let busy = $state(false);
	let error = $state('');
	let receipt = $state<Receipt | null>(null);
	let salt = $state<string | null>(null);
	let documents = $state<{ name: string; hash: string }[]>([]);
	/** Batched mode: the ticket we are waiting for. */
	let waiting = $state<{ url: string; readyMs: number } | null>(null);
	let now = $state(Date.now());

	const operators = $derived(operatorsIn(app.selected));
	const usableAuthorities = $derived(app.authorities.filter((a) => a.availability === 'usable'));
	const ids = (keep: (a: (typeof usableAuthorities)[number]) => boolean) => usableAuthorities.filter(keep).map((a) => a.id);
	const picks = $derived([
		{ key: 'default', ids: ids((a) => a.in_default) },
		{ key: 'qualified', ids: ids((a) => a.quality === 'qualified') },
		{ key: 'public-ca', ids: ids((a) => a.quality === 'public-ca') },
		{ key: 'community', ids: ids((a) => a.quality === 'community') },
		{ key: 'eu', ids: ids((a) => a.region === 'eu') },
		{ key: 'all', ids: ids(() => true) }
	]);
	const algorithmPicks = $derived([
		{ label: 'RSA', ids: ids((a) => a.algorithm.signature === 'RSA') },
		{ label: 'ECDSA', ids: ids((a) => a.algorithm.signature === 'ECDSA') },
		{ label: 'SHA-256', ids: ids((a) => a.algorithm.digest === 'SHA-256') },
		{ label: 'SHA-384', ids: ids((a) => a.algorithm.digest === 'SHA-384') },
		{ label: 'SHA-512', ids: ids((a) => a.algorithm.digest === 'SHA-512') }
	]);
	const customIds = $derived(app.custom?.filter((id) => usableAuthorities.some((a) => a.id === id)) ?? []);
	const selectedAuthorities = $derived(app.selected.map((id) => app.authorities.find((a) => a.id === id)).filter((a) => a !== undefined));
	const isPicked = (ids: string[]) => ids.length === app.selected.length && ids.every((id) => app.selected.includes(id));

	async function take(chosen: File[]) {
		hashing = true;
		try {
			files = await Promise.all(chosen.map(async (f) => ({ name: f.name, hash: await hashFile(f) })));
			hash = files.length === 1 ? files[0].hash : '';
		} finally {
			hashing = false;
		}
	}

	const randomHex = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
	const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

	/** Batched mode: count down to the batch, then fetch the receipt (Retry-After while pending). */
	async function collect(url: string, readyMs: number): Promise<Receipt> {
		waiting = { url, readyMs };
		const tick = setInterval(() => (now = Date.now()), 250);
		try {
			await sleep(Math.max(0, readyMs - Date.now()) + 800);
			for (let attempt = 0; attempt < 120; attempt++) {
				const response = await fetch(url);
				const body = await response.json();
				if (response.status === 200) return body;
				if (response.status !== 202) throw new Error(body.detail ?? body.title ?? String(response.status));
				await sleep(Math.min(5, Math.max(1, Number(response.headers.get('retry-after') ?? 1))) * 1000);
			}
			throw new Error(t('stamp.error.timeout'));
		} finally {
			clearInterval(tick);
			waiting = null;
		}
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		const typed = hash.trim().toLowerCase();
		const chosen = files.length > 1 ? files : files.length === 1 && files[0].hash === typed ? files : typed ? [{ name: '', hash: typed }] : [];
		if (chosen.length === 0 || chosen.some((d) => !/^[0-9a-f]{64}$/.test(d.hash))) return void (error = t('stamp.error.hash'));
		if (app.selected.length === 0) return void (error = t('stamp.error.selection'));
		if (quorum > operators) return void (error = t('stamp.error.quorum', { operators }));
		busy = true;
		receipt = null;
		try {
			const newSalt = blind ? randomHex() : null;
			const submitted = newSalt ? await Promise.all(chosen.map((d) => blindHash(newSalt, d.hash))) : chosen.map((d) => d.hash);
			const response = await fetch('/api/v1/stamps', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					...(submitted.length === 1 ? { hash: submitted[0] } : { hashes: submitted }),
					quorum,
					servers: app.selected,
					on_shortfall: strict ? 'fail' : 'best_effort',
					evidence: [...(anchor ? ['anchor.bitcoin'] : []), ...(beacon ? ['beacon.drand'] : [])]
				})
			});
			const body = await response.json();
			if (response.status === 202) receipt = await collect(body.url, body.ready_at_ms);
			else if (response.ok) receipt = body;
			else throw new Error(body.detail ?? body.title ?? String(response.status));
			salt = newSalt;
			documents = chosen.filter((d) => d.name).map((d, i) => ({ name: d.name, hash: submitted[i] }));
		} catch (e) {
			receipt = null;
			error = t('stamp.error.failed', { detail: (e as Error).message });
		} finally {
			busy = false;
		}
	}

	const receiptFile = (): ReceiptFile => ({ timething: 1, receipt, ...(salt ? { blinding: { salt } } : {}), ...(documents.length ? { documents } : {}) });
	const name = () => `receipt-${(files.length === 1 ? files[0].name : receipt!.hashes[0].hash.slice(0, 12)).replace(/[^\w.-]+/g, '_')}.json`;
	function handOver() {
		app.handover = receiptFile();
		void goto('/verify');
	}
	/** How exact a token's time is: its step (1 s for whole seconds) and the accuracy it states. */
	const precision = (token: TokenEntry) =>
		`(${t('result.step', { step: token.resolution_ms === 1000 ? '1 s' : `${token.resolution_ms} ms` })}, ${
			token.accuracy_ms === null ? t('clock.not_stated') : `${token.accuracy_ms >= 1000 ? `±${token.accuracy_ms / 1000} s` : `±${token.accuracy_ms} ms`} ${t(`clock.source.${token.accuracy_source}`)}`
		})`;
	const countdown = $derived(waiting ? Math.max(0, Math.ceil((waiting.readyMs - now) / 1000)) : 0);
</script>

<form onsubmit={submit} class="grid cols-2">
	<div>
		<div class="field">
			<FileField id="file" label={t('stamp.file')} large multiple busy={hashing} onfiles={take} />
			{#if files.length > 1}<small>{t('stamp.files_hashed', { count: files.length })}</small>{/if}
			<small>{t('stamp.drop')}</small>
		</div>
		<div class="field">
			<label for="hash">{t('stamp.hash')}</label>
			<input id="hash" class="mono" type="text" spellcheck="false" autocomplete="off" maxlength="64" bind:value={hash} placeholder="e3b0c44298fc1c14…" />
			<small>{t('stamp.hash_hint')}</small>
		</div>
		<label class="inline field">
			<input type="checkbox" bind:checked={blind} />
			<span>{t('stamp.blind')}<br /><small>{t('stamp.blind_hint')}</small></span>
		</label>
		<div class="field row">
			<label for="quorum" style="margin: 0">{t('stamp.quorum')}</label>
			<input id="quorum" type="number" min="1" max={Math.max(1, operators)} bind:value={quorum} />
			<small style="flex: 1 1 200px">{t('stamp.quorum_hint', { operators })}</small>
		</div>
		<label class="inline field">
			<input type="checkbox" bind:checked={strict} />
			<span>{t('stamp.strict')}<br /><small>{t('stamp.strict_hint')}</small></span>
		</label>
	</div>

	<div>
		<div class="field">
			<span class="label">{t('stamp.pick')}</span>
			<div class="row">
				<button type="button" class="chip" aria-pressed={customIds.length > 0 && isPicked(customIds)} disabled={customIds.length === 0} title={customIds.length === 0 ? t('stamp.pick.custom_none') : ''} onclick={() => select(customIds)}>
					{t('stamp.pick.custom')}
				</button>
				{#each picks as pick (pick.key)}
					<button type="button" class="chip" aria-pressed={isPicked(pick.ids)} disabled={pick.ids.length === 0} onclick={() => select(pick.ids)}>{t(`stamp.pick.${pick.key}`)}</button>
				{/each}
			</div>
			<span class="label" style="margin-top: 12px">{t('stamp.pick.algorithm')}</span>
			<div class="row">
				{#each algorithmPicks as pick (pick.label)}
					<button type="button" class="chip mono" aria-pressed={isPicked(pick.ids)} disabled={pick.ids.length === 0} onclick={() => select(pick.ids)}>{pick.label}</button>
				{/each}
			</div>
			<small><a href="/authorities">{t('stamp.selection', { count: app.selected.length, operators })}</a></small>
			{#if app.loaded && operators < quorum}<p class="note warn" style="margin-top: 10px">{t('stamp.default_short', { operators })}</p>{/if}
		</div>
		<div class="field">
			<span class="label">{t('stamp.evidence')}</span>
			<label class="inline" style="margin-bottom: 10px">
				<input type="checkbox" bind:checked={beacon} />
				<span>{t('stamp.evidence.beacon')}<br /><small>{t('stamp.evidence.beacon_hint')}</small></span>
			</label>
			<label class="inline">
				<input type="checkbox" bind:checked={anchor} />
				<span>{t('stamp.evidence.anchor')}<br /><small>{t('stamp.evidence.anchor_hint')}</small></span>
			</label>
		</div>
	</div>

	<div class="selected" style="grid-column: 1 / -1">
		<span class="label">{t('stamp.selected', { count: selectedAuthorities.length, operators })}</span>
		{#if selectedAuthorities.length === 0}
			<p class="hint">{t('stamp.selected_none')}</p>
		{:else}
			<AuthorityRows members={selectedAuthorities} mode="remove" onremove={(id) => select(app.selected.filter((x) => x !== id))} />
		{/if}
	</div>

	{#if app.service?.stamp_mode === 'batched'}
		<p class="note" style="grid-column: 1 / -1">{t('stamp.batched_mode', { seconds: app.service.batch_at_seconds.map((n) => `:${String(n).padStart(2, '0')}`).join(', ') })}</p>
	{/if}
	<div class="row" style="grid-column: 1 / -1">
		<button class="primary" disabled={busy || hashing}>{waiting ? t('stamp.waiting') : busy ? t('stamp.working') : t('stamp.submit')}</button>
		{#if error}<span class="status-fail" role="alert">{error}</span>{/if}
	</div>
</form>

{#if waiting}
	<div class="batch-wait" role="status" aria-live="polite">
		<span class="count mono">{countdown}</span>
		<div>
			<strong>{t('stamp.batch_wait_title')}</strong>
			<p>{t('stamp.batch_wait', { seconds: countdown })}</p>
			<Time ms={waiting.readyMs} />
		</div>
	</div>
{/if}

{#if receipt}
	<div class="result" aria-live="polite">
		<h3>{t('result.title')}</h3>
		<div class="grid cols-2">
			<div class="panel">
				<small>{t('result.not_before')}</small><br />
				<Time ms={receipt.window.not_before_ms} large />
			</div>
			<div class="panel">
				<small>{t('result.not_after')}</small><br />
				<Time ms={receipt.window.not_after_ms} large />
			</div>
		</div>
		<p class="hint" style="margin-top: 12px">{t('result.width', { seconds: Math.max(0, (receipt.window.not_after_ms - receipt.window.not_before_ms) / 1000).toFixed(3) })}</p>
		{#if receipt.window.quorum_met}
			<p class="note ok">{t('result.quorum_met', { quorum: receipt.window.quorum })}</p>
		{:else}
			<p class="note warn">{t('result.quorum_short', { quorum: receipt.window.quorum, requested: receipt.window.quorum_requested })}</p>
		{/if}
		<p class="hint">
			{receipt.tree.size === receipt.hashes.length
				? t('result.batch_own', { count: receipt.hashes.length })
				: t('result.batch_shared', { count: receipt.hashes.length, size: receipt.tree.size })}
		</p>
		{#if receipt.anchor}
			<p class="note">{t('result.anchor_pending')}</p>
		{:else}
			<p class="note warn">{t('result.no_anchor')}</p>
		{/if}
		{#if salt}<p class="note">{t('result.blinded')}</p>{/if}
		<div class="grid cols-2">
			{#each [['lower', receipt.pre], ['upper', receipt.post]] as const as [edge, tokens] (edge)}
				<div class="panel">
					<strong>{t(`result.${edge}`)}</strong>
					<ul class="tokens">
						{#each tokens as token (token.authority)}
							<li>
								<span class="mono">{token.authority}</span>
								<span class="hint mono">{new Date(token.time_ms).toISOString().slice(11, 23)} UTC · {(token.time_ms / 1000).toFixed(3)} {precision(token)}</span>
							</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
		<div class="row" style="margin-top: 16px">
			<button type="button" class="primary" onclick={() => download(name(), receiptFile())}>{t('result.download')}</button>
			<button type="button" onclick={handOver}>{t('result.verify')}</button>
			<small style="flex: 1 1 240px">{t('result.keep')}</small>
		</div>
	</div>
{/if}

<style>
	.label {
		font-weight: 600;
		display: block;
		margin-bottom: 8px;
	}
	.batch-wait {
		display: flex;
		gap: 18px;
		align-items: center;
		margin-top: 22px;
		padding: 16px 20px;
		border: 1px solid var(--signal);
		border-radius: var(--radius-small);
		background: var(--signal-soft);
	}
	.batch-wait .count {
		font: 600 44px/1 var(--display);
		font-variant-numeric: tabular-nums;
		color: var(--signal);
		min-width: 2ch;
		text-align: right;
	}
	.batch-wait p {
		margin: 2px 0;
	}
	.result {
		margin-top: 26px;
		padding-top: 6px;
		border-top: 1px solid var(--line);
	}
	.result .note {
		margin: 10px 0;
	}
	.tokens {
		margin: 8px 0 0;
		padding: 0;
		list-style: none;
	}
	.tokens li {
		display: flex;
		justify-content: space-between;
		gap: 12px;
		padding: 3px 0;
	}
</style>
