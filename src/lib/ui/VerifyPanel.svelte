<script lang="ts">
	import { unwrapReceiptFile } from '#lib/core/blind.ts';
	import type { Check, Part, Report } from '#lib/core/verify.ts';
	import { accuracyText } from './format.ts';
	import { t } from '#lib/i18n/index.svelte.ts';
	import Code from './Code.svelte';
	import FileField from './FileField.svelte';
	import { manualCommands } from './manual.ts';
	import { app, download, hashFile } from './state.svelte.ts';
	import Time from './Time.svelte';

	let receiptInput = $state<unknown>(null);
	let salt = $state<string | null>(null);
	let receiptName = $state('');
	let documentFiles = $state<File[]>([]);
	let quorum = $state<number | null>(null);
	let online = $state(false);
	let pin = $state(true);
	let busy = $state(false);
	let error = $state('');
	let message = $state('');
	let report = $state<Report | null>(null);

	const PARTS: Part[] = ['document', 'batch', 'service', 'lower', 'upper', 'window', 'beacon', 'anchor'];
	const SYMBOL = { ok: '✓', fail: '✕', info: '·' } as const;

	// A receipt handed over from the stamp panel is loaded and verified at once.
	$effect(() => {
		const handed = app.handover;
		if (!handed) return;
		app.handover = null;
		const unwrapped = unwrapReceiptFile(handed);
		receiptInput = unwrapped.receipt;
		salt = unwrapped.salt;
		receiptName = 'receipt.json';
		void run();
	});

	async function loadReceipt(file: File | undefined) {
		report = null;
		error = message = '';
		if (!file) return;
		try {
			const unwrapped = unwrapReceiptFile(JSON.parse(await file.text()));
			receiptInput = unwrapped.receipt;
			salt = unwrapped.salt;
			receiptName = file.name;
		} catch {
			receiptInput = null;
			error = t('verify.error.json');
		}
	}

	/**
	 * The verifier's trust: this service's signed trust document (authorities, operators,
	 * pinned anchors, beacon chain, block explorers), checked against its signature first.
	 */
	async function trustOptions() {
		const { trustListOf, verifierSourcesOf, verifySignedTrust } = await import('#lib/core/trust.ts');
		const signed = await fetch('/api/v1/trust').then((r) => (r.ok ? r.json() : Promise.reject(new Error('trust document unavailable'))));
		const document = await verifySignedTrust(signed);
		return { trust: trustListOf(document), sources: verifierSourcesOf(document) };
	}

	async function run() {
		error = message = '';
		if (receiptInput === null) return void (error = t('verify.error.receipt'));
		busy = true;
		try {
			const { verifyReceipt } = await import('#lib/core/verify.ts');
			const documentHashes = await Promise.all(documentFiles.map((f) => hashFile(f)));
			report = await verifyReceipt($state.snapshot(receiptInput), {
				...(await trustOptions()),
				quorum: quorum ?? undefined,
				documentHashes,
				salt: salt ?? undefined,
				serviceKey: pin ? app.service?.public_key : undefined,
				online: online ? { fetch: (url, init) => fetch(url, init) } : undefined
			});
		} catch (e) {
			report = null;
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	async function upgrade() {
		busy = true;
		error = message = '';
		try {
			const response = await fetch('/api/v1/receipts/upgrade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ receipt: receiptInput }) });
			const body = await response.json();
			if (!response.ok) throw new Error(body.detail ?? body.title);
			if (body.anchored) {
				receiptInput = body.receipt;
				download(receiptName || 'receipt.json', salt ? { timething: 1, receipt: body.receipt, blinding: { salt } } : body.receipt);
				message = t('verify.upgraded');
				await run();
			} else message = t('verify.not_yet');
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}

	const checksOf = (part: Part): Check[] => report?.checks.filter((c) => c.part === part) ?? [];
	const partStatus = (part: Part) => (checksOf(part).some((c) => c.status === 'fail') ? 'fail' : checksOf(part).some((c) => c.status === 'ok') ? 'ok' : 'info');
	const text = (c: Check) => t(`check.${c.code}`, { ...c.params, ...(c.params?.reason ? { reason: t(`token.reason.${c.params.reason}`) } : {}) });
	const commands = $derived(report?.receipt ? manualCommands(report.receipt, location.origin) : null);
</script>

<div class="grid cols-2">
	<div class="field">
		<span class="label">{t('verify.receipt')}</span>
		<FileField id="receipt" label={t('file.choose')} accept="application/json,.json" current={receiptName} onfile={(f) => loadReceipt(f ?? undefined)} />
	</div>
	<div class="field">
		<span class="label">{t('verify.document')}</span>
		<FileField id="document" label={t('file.choose')} multiple onfiles={(f) => (documentFiles = f)} />
	</div>
	<div class="field row">
		<label for="vquorum" style="margin: 0">{t('verify.quorum')}</label>
		<input id="vquorum" type="number" min="1" max="16" bind:value={quorum} />
		<small style="flex: 1 1 200px">{t('verify.quorum_hint')}</small>
	</div>
	<div class="field">
		<label class="inline" style="margin-bottom: 10px">
			<input type="checkbox" bind:checked={online} />
			<span>{t('verify.online')}<br /><small>{t('verify.online_hint')}</small></span>
		</label>
		<label class="inline"><input type="checkbox" bind:checked={pin} /><span>{t('verify.pin')}</span></label>
	</div>
</div>
<div class="row">
	<button class="primary" type="button" disabled={busy} onclick={run}>{busy ? t('verify.working') : t('verify.submit')}</button>
	{#if report?.anchor.state === 'pending'}<button type="button" disabled={busy} onclick={upgrade}>{t('verify.upgrade')}</button>{/if}
	{#if error}<span class="status-fail" role="alert">{error}</span>{/if}
	{#if message}<span>{message}</span>{/if}
</div>

{#if report}
	<div class="verdict note {report.valid ? 'ok' : 'bad'}" aria-live="polite">
		<strong class={report.valid ? 'status-ok' : 'status-fail'}>{report.valid ? `✓ ${t('verify.valid')}` : `✕ ${t('verify.invalid')}`}</strong>
		{#if report.window && report.receipt}
			<p>{t('verify.summary', { count: report.receipt.hashes.length })}</p>
			{#if salt}<p>{t(documentFiles.length ? 'verify.salted' : 'verify.salted_no_file')}</p>{/if}
			<div class="grid cols-2">
				<div><small>{t('result.not_before')}</small><br /><Time ms={report.window.not_before_ms} large /></div>
				<div><small>{t('result.not_after')}</small><br /><Time ms={report.window.not_after_ms} large /></div>
			</div>
			<p class="hint" style="margin: 10px 0 0">
				{t('verify.confirmed', { lower: report.operators.lower, upper: report.operators.upper, qlower: report.qualified.lower, qupper: report.qualified.upper, quorum: report.window.quorum })}
			</p>
		{:else}
			{#each checksOf('format') as c (c.code)}<p>{text(c)}</p>{/each}
		{/if}
	</div>

	{#if report.receipt}
		<div class="parts">
			{#each PARTS as part, index (part)}
				<article class="panel part {partStatus(part)}">
					<header>
						<span class="step">{index + 1}</span>
						<div>
							<strong>{t(`part.${part}`)}</strong>
							<p class="hint">{t(`part.${part}.attests`)}</p>
						</div>
					</header>
					<ul>
						{#each checksOf(part) as c, i (i)}
							<li>
								<span class="status-{c.status} symbol">{SYMBOL[c.status]}</span>
								<div>
									{#if c.authority}
										<strong>{app.authorities.find((a) => a.id === c.authority)?.name ?? c.authority}</strong>
										<span class="hint mono">({c.authority})</span>
									{/if}
									{text(c)}
									{#if c.blinding}
										<dl class="salt">
											<dt>{t('salt.file')}{#if documentFiles[i]} <small>({documentFiles[i].name})</small>{/if}</dt>
											<dd class="mono">{c.blinding.file_hash}</dd>
											<dt>{t('salt.salt')}</dt>
											<dd class="mono">{c.blinding.salt}</dd>
											<dt>{t('salt.blinded')}</dt>
											<dd class="mono">{c.blinding.blinded}</dd>
										</dl>
										<small class="hint mono">SHA-256("timething/v2/blind\0" ‖ salt ‖ SHA-256(file))</small>
									{/if}
									{#if c.token}
										<br /><Time ms={c.token.time_ms} />
										<details>
											<summary class="hint">{c.token.signer.split(', ').find((p) => p.startsWith('CN='))?.slice(3) ?? c.token.signer}</summary>
											<dl>
												<dt>{t('token.signer')}</dt>
												<dd>{c.token.chain.join(' ← ')}</dd>
												<dt>{t('token.algorithm')}</dt>
												<dd>{c.token.algorithm}</dd>
												<dt>{t('token.policy')}</dt>
												<dd class="mono">{c.token.policy}</dd>
												<dt>{t('token.serial')}</dt>
												<dd class="mono">{c.token.serial}</dd>
												<dt>{t('token.resolution')}</dt>
												<dd>{c.token.resolution_ms === 1000 ? '1 s' : `${c.token.resolution_ms} ms`}</dd>
												<dt>{t('token.accuracy')}</dt>
												<dd>
													{typeof c.params?.accuracy_ms === 'number' ? accuracyText(c.params.accuracy_ms) : t('token.accuracy_none')}
													<small>({t(`clock.source.${c.params?.accuracy_source ?? 'none'}`)})</small>
												</dd>
											</dl>
											{#if c.token.qualified_statement}<span class="badge qualified">{t('token.qualified')}</span>{/if}
										</details>
									{:else if c.params?.time_ms}
										<br /><Time ms={Number(c.params.time_ms)} />
									{/if}
								</div>
							</li>
						{/each}
					</ul>
				</article>
			{/each}
		</div>
		<p class="hint">{t('verify.trust_note')}</p>

		{#if commands}
			<details class="manual">
				<summary><strong>{t('verify.manual.title')}</strong></summary>
				<p class="hint">{t('verify.manual.intro')}</p>
				<h3>{t('verify.manual.batch')}</h3>
				<Code text={commands.batch} />
				<h3>{t('verify.manual.imprints')}</h3>
				<Code text={commands.imprints} />
				<h3>{t('verify.manual.token')}</h3>
				<Code text={commands.token} />
				<p class="hint">{t('verify.manual.token_note')}</p>
				<h3>{t('verify.manual.service')}</h3>
				<Code text={commands.service} />
				{#if commands.anchor}
					<h3>{t('verify.manual.anchor')}</h3>
					<Code text={commands.anchor} />
				{/if}
			</details>
		{/if}
	{/if}
{/if}

<style>
	.verdict {
		margin: 22px 0 18px;
		padding: 18px 20px;
	}
	.verdict > strong {
		font-size: 22px;
	}
	.verdict p {
		margin: 6px 0 12px;
	}
	.parts {
		display: grid;
		gap: 14px;
		margin-bottom: 12px;
	}
	.part {
		border-left: 4px solid var(--line);
	}
	.part.ok {
		border-left-color: var(--ok);
	}
	.part.fail {
		border-left-color: var(--bad);
	}
	.part header {
		display: flex;
		gap: 14px;
		align-items: flex-start;
	}
	.part header p {
		margin: 2px 0 0;
		max-width: 78ch;
	}
	.step {
		flex: none;
		width: 28px;
		height: 28px;
		display: grid;
		place-items: center;
		border-radius: 50%;
		background: var(--signal);
		color: var(--on-signal);
		font-weight: 700;
		font-size: 14px;
	}
	ul {
		list-style: none;
		margin: 12px 0 0 42px;
		padding: 0;
	}
	li {
		display: flex;
		gap: 10px;
		padding: 7px 0;
		border-top: 1px solid var(--line);
	}
	.symbol {
		font-weight: 700;
		width: 1em;
		flex: none;
	}
	details summary {
		cursor: pointer;
	}
	dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 2px 14px;
		margin: 6px 0;
		font-size: 13.5px;
	}
	dt {
		color: var(--muted);
	}
	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
	.manual {
		margin-top: 20px;
	}
	.label {
		font-weight: 600;
		display: block;
		margin-bottom: 6px;
	}
	.salt {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 2px 12px;
		margin: 6px 0 2px;
	}
	.salt dd {
		margin: 0;
		overflow-wrap: anywhere;
	}
</style>
