<script lang="ts">
	import PlainReceipt from '#lib/plain/PlainReceipt.svelte';
	import { translator } from '#lib/plain/link.ts';

	let { data, form } = $props();
	const t = $derived(translator(data.lang));
	const values = $derived(form?.values ?? null);
	const isChecked = (id: string) => (values ? values.servers.includes(id) : data.preselected.includes(id));
</script>

<h1>{t('stamp.title')}</h1>
<p>{t('plain.stamp_intro')}</p>
<p><code>sha256sum your-file.pdf</code></p>

{#if !data.clockSynced}<p><strong>{t('plain.clock_unsynced')}</strong></p>{/if}
{#if form?.error}<p role="alert"><strong>{t('plain.refused')}: {form.error}</strong></p>{/if}
{#if form?.receipt}<PlainReceipt receipt={form.receipt} lang={data.lang} /><hr />{/if}

<form method="post">
	<p>
		<label for="hashes"><strong>{t('plain.hashes_label')}</strong></label><br />
		<textarea id="hashes" name="hashes" rows="4" cols="72" required spellcheck="false" placeholder="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  file.pdf">{values?.hashes ?? ''}</textarea><br />
		<small>{t('plain.hashes_hint')}</small>
	</p>
	<p>
		<label for="quorum"><strong>{t('stamp.quorum')}</strong></label>
		<input id="quorum" name="quorum" type="number" min="1" value={values?.quorum || data.quorum} />
		<small>{t('plain.quorum_hint')}</small>
	</p>
	<p><label><input type="checkbox" name="strict" checked={values?.strict ?? false} /> {t('stamp.strict')}</label></p>
	<fieldset>
		<legend>{t('stamp.evidence')}</legend>
		<label><input type="checkbox" name="beacon" checked={values?.beacon ?? true} /> {t('stamp.evidence.beacon')}</label><br />
		<label><input type="checkbox" name="anchor" checked={values?.anchor ?? false} /> {t('stamp.evidence.anchor')}</label>
	</fieldset>
	<p><small>{t('plain.no_blinding')}</small></p>
	<p><button type="submit">{t('stamp.submit')}</button>{#if data.stampMode === 'batched'} <small>{t('plain.batched', { seconds: data.batchAt.map((s) => `:${String(s).padStart(2, '0')}`).join(', ') })}</small>{/if}</p>

	<h2>{t('stamp.authorities')}</h2>
	<p>{t('plain.authorities_hint')}</p>
	<table>
		<thead>
			<tr><th></th><th>{t('auth.col.name')}</th><th>{t('auth.col.operator')}</th><th>{t('auth.col.quality')}</th><th>{t('auth.col.location')}</th><th>{t('auth.col.accuracy')}</th><th>{t('auth.col.health')}</th></tr>
		</thead>
		<tbody>
			{#each data.authorities as a (a.id)}
				<tr>
					<td><input type="checkbox" name="servers" value={a.id} id={`a-${a.id}`} checked={isChecked(a.id)} /></td>
					<td><label for={`a-${a.id}`}>{a.name}</label> <code>{a.id}</code></td>
					<td>{a.operator}</td>
					<td>{t(`auth.quality.${a.quality}`)}</td>
					<td>{a.country}</td>
					<td>{a.accuracy ? `±${a.accuracy.accuracy_ms} ms (${t(`clock.source.${a.accuracy.source}`)})` : t('clock.not_stated')}</td>
					<td>{t(`auth.health.${a.health}`)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<p><button type="submit">{t('stamp.submit')}</button></p>
</form>
