<script lang="ts">
	import { blindHash, type ReceiptFile } from '#lib/core/blind.ts';
	import type { Receipt } from '#lib/core/schemas.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import { goto } from '$app/navigation';
	import AuthorityTable from './AuthorityTable.svelte';
	import FileField from './FileField.svelte';
	import { app, download, hashFile, operatorsIn } from './state.svelte.ts';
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
	/** Independent operators among all usable authorities: the highest quorum this server can reach. */
	const allOperators = $derived(operatorsIn(app.authorities.filter((a) => a.availability === 'usable').map((a) => a.id)));
	/** What must hold before Stamp can be pressed; shown as a checklist next to the button. */
	const hashGiven = $derived(files.length > 0 ? files.every((f) => /^[0-9a-f]{64}$/.test(f.hash)) : /^[0-9a-f]{64}$/.test(hash.trim().toLowerCase()));
	const prerequisites = $derived([
		{ key: 'hash', ok: hashGiven, text: hashGiven ? t('stamp.req.hash_ok', { count: Math.max(1, files.length) }) : t('stamp.req.hash') },
		{ key: 'selection', ok: app.selected.length > 0, text: t('stamp.req.selection', { count: app.selected.length, operators }) },
		{ key: 'quorum', ok: Number.isInteger(quorum) && quorum >= 1 && quorum <= operators, text: Number.isInteger(quorum) && quorum <= operators ? t('stamp.req.quorum_ok', { quorum }) : t('stamp.req.quorum', { quorum, operators }) },
		{ key: 'clock', ok: app.service?.clock.synced === true, text: app.service?.clock.synced ? t('stamp.req.clock_ok') : t('stamp.req.clock') }
	]);
	const ready = $derived(prerequisites.every((p) => p.ok));
	const quorumTooHigh = $derived(app.loaded && Number.isInteger(quorum) && quorum > operators);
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
			// Keep it, check it: save the receipt file at once, then show its verification.
			const savedAs = name();
			download(savedAs, receiptFile());
			app.handover = { file: receiptFile(), documents: chosen.map((d) => ({ name: d.name, hash: d.hash })), savedAs };
			void goto('/verify');
		} catch (e) {
			receipt = null;
			error = t('stamp.error.failed', { detail: (e as Error).message });
		} finally {
			busy = false;
		}
	}

	const receiptFile = (): ReceiptFile => ({ timecassie: 1, receipt, ...(salt ? { blinding: { salt } } : {}), ...(documents.length ? { documents } : {}) });
	const name = () => `receipt-${(files.length === 1 ? files[0].name : receipt!.hashes[0].hash.slice(0, 12)).replace(/[^\w.-]+/g, '_')}.json`;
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
			<input id="quorum" type="number" min="1" bind:value={quorum} aria-invalid={quorumTooHigh} aria-describedby="quorum-help" class:invalid={quorumTooHigh} />
			<small id="quorum-help" style="flex: 1 1 200px">{t('stamp.quorum_hint', { operators })}</small>
		</div>
		{#if quorumTooHigh}
			<p class="note bad quorum-why" role="alert">
				{t('stamp.quorum_too_high', { quorum, operators })}
				{t(quorum > allOperators ? 'stamp.quorum_beyond_all' : 'stamp.quorum_add', { all: allOperators })}
			</p>
		{/if}
		<label class="inline field">
			<input type="checkbox" bind:checked={strict} />
			<span>{t('stamp.strict')}<br /><small>{t('stamp.strict_hint')}</small></span>
		</label>
	</div>

	<div>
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

	{#if app.service?.stamp_mode === 'batched'}
		<p class="note" style="grid-column: 1 / -1">{t('stamp.batched_mode', { seconds: app.service.batch_at_seconds.map((n) => `:${String(n).padStart(2, '0')}`).join(', ') })}</p>
	{/if}
	<!-- What a stamp will use, and the button; the list below changes the selection. -->
	<div class="actionbar" style="grid-column: 1 / -1">
		<div class="summary">
			<ul class="prereq" aria-label={t('stamp.req.title')}>
				{#each prerequisites as p (p.key)}
					<li class:ok={p.ok} class:missing={!p.ok}><span class="mark" aria-hidden="true">{p.ok ? '✓' : '✕'}</span>{p.text}</li>
				{/each}
			</ul>
			{#if error}<small class="status-fail" role="alert">{error}</small>{/if}
		</div>
		<button class="primary" disabled={!ready || busy || hashing} title={ready ? undefined : t('stamp.req.title')}>{waiting ? t('stamp.waiting') : busy ? t('stamp.working') : t('stamp.submit')}</button>
	</div>

	<div id="authorities" class="authorities" role="region" style="grid-column: 1 / -1" aria-labelledby="authorities-title">
		<h3 id="authorities-title">{t('stamp.authorities')}</h3>
		<AuthorityTable />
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
	.authorities h3 {
		margin: 8px 0 10px;
	}
	input.invalid {
		border-color: var(--bad);
		outline-color: var(--bad);
	}
	.quorum-why {
		margin: -6px 0 14px;
	}
	.actionbar {
		display: flex;
		flex-wrap: wrap;
		gap: 10px 18px;
		align-items: center;
		justify-content: space-between;
		padding: 12px 14px;
		border: 1px solid var(--line-strong);
		border-radius: var(--radius);
		background: var(--raised);
	}
	.prereq {
		list-style: none;
		margin: 0;
		padding: 0;
		display: grid;
		gap: 3px;
		font-size: var(--fs-s);
	}
	.prereq li {
		display: flex;
		gap: 8px;
		align-items: baseline;
	}
	.prereq .mark {
		width: 1.1em;
		font-weight: 600;
		text-align: center;
	}
	.prereq .ok .mark {
		color: var(--ok);
	}
	.prereq .missing {
		color: var(--bad);
	}
	.actionbar .summary {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 0;
	}
</style>
