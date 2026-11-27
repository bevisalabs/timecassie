<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { t } from '#lib/i18n/index.svelte.ts';
	import Code from './Code.svelte';
	import FileField from './FileField.svelte';
	import { algorithmText, conditionText, termsKey } from './format.ts';
	import { app, hashFile } from './state.svelte.ts';

	let authorityId = $state('');
	let hash = $state('');
	let fileName = $state('');
	let origin = $state('https://your-host');

	onMount(() => {
		origin = location.origin;
		authorityId = page.url.searchParams.get('authority') ?? '';
	});

	const authority = $derived(app.authorities.find((a) => a.id === authorityId) ?? null);
	const shift = $derived(app.service?.max_time_shift_seconds ?? 3);
	const validHash = $derived(/^[0-9a-f]{64}$/.test(hash.trim().toLowerCase()));
	const sorted = $derived(
		[...app.authorities].sort((a, b) => (a.availability === b.availability ? a.name.localeCompare(b.name) : a.availability === 'usable' ? -1 : 1))
	);
	// Shell-safe: authority ids and URLs come from the validated registry, the hash is checked above.
	const input = $derived(validHash ? `-digest ${hash.trim().toLowerCase()} -sha256` : `-data ${fileName ? `'${fileName.replace(/'/g, `'\\''`)}'` : 'file.pdf'} -sha256`);

	async function take(file: File | undefined) {
		if (!file) return;
		fileName = file.name;
		hash = await hashFile(file);
	}
</script>

<div class="grid cols-2">
	<div class="field">
		<label for="authority">{t('request.authority')}</label>
		<select id="authority" bind:value={authorityId} style="width: 100%">
			<option value="">{t('request.choose')}</option>
			{#each sorted as a (a.id)}
				<option value={a.id}>{a.name} ({a.id}){a.availability === 'usable' ? '' : ` – ${t(`unavailable.${a.availability}`, { seconds: shift })}`}</option>
			{/each}
		</select>
	</div>
	<div class="field">
		<span class="label">{t('request.file')}</span>
		<FileField id="rfile" label={t('file.choose')} onfile={(f) => take(f ?? undefined)} />
		<label for="rhash" style="margin-top: 10px">{t('stamp.hash')}</label>
		<input id="rhash" class="mono" type="text" spellcheck="false" autocomplete="off" maxlength="64" bind:value={hash} placeholder="e3b0c44298fc1c14…" />
		<small>{t('request.hash_hint')}</small>
	</div>
</div>

{#if authority}
	<div class="panel" style="margin: 8px 0 18px">
		<strong>{authority.name}</strong> · {authority.operator} · <span class="mono">{algorithmText(authority.algorithm)}</span><br />
		<span class="mono hint">{authority.url}</span><br />
		<span class="badge terms-{termsKey(authority)}">{t(`terms.${termsKey(authority)}`)}</span>
		{#if authority.terms.conditions.length}
			<ul>
				{#each authority.terms.conditions as c (c.code)}<li>{conditionText(c)}</li>{/each}
			</ul>
		{/if}
		{#if authority.terms.summary}<p class="hint">{authority.terms.summary}</p>{/if}
	</div>

	{#if authority.availability !== 'usable'}
		<p class="note bad">
			<strong>{t(`unavailable.${authority.availability}`, { seconds: shift })}.</strong>
			{t(`request.unavailable.${authority.availability}`, { seconds: shift })}
		</p>
	{/if}
	<p class="note warn">{t('request.own_responsibility')}</p>
	<h3>{t('request.step.query')}</h3>
	<Code text={`openssl ts -query ${input} -cert -out request.tsq`} />
	<p class="hint">{t('request.step.query_note')}</p>
	<h3>{t('request.step.send')}</h3>
	<Code text={`curl -sS -H 'Content-Type: application/timestamp-query' --data-binary @request.tsq \\\n  '${authority.url}' -o response.tsr`} />
	<h3>{t('request.step.read')}</h3>
	<Code text={`openssl ts -reply -in response.tsr -text`} />
	<p class="hint">{t('request.step.read_note')}</p>
	<h3>{t('request.step.verify')}</h3>
	<Code text={`curl -sS -o ${authority.id}.pem '${origin}/api/v1/authorities/${authority.id}/trust'\nopenssl ts -verify -queryfile request.tsq -in response.tsr -CAfile ${authority.id}.pem -partial_chain`} />
		<p class="hint">{t('request.step.verify_note', { source: t(`anchor.${authority.anchor_source}`) })}</p>
{:else}
	<p class="hint">{t('request.pick_first')}</p>
{/if}

<style>
	.label {
		font-weight: 600;
		display: block;
		margin-bottom: 6px;
	}
	ul {
		margin: 8px 0 0;
		padding-left: 18px;
	}
</style>
