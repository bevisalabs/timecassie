<script lang="ts">
	import { t } from '#lib/i18n/index.svelte.ts';
	import { shortName } from './format.ts';

	/**
	 * One file picker for the whole page: a styled button, a drop target, and the chosen
	 * file name shortened with an ellipsis (full name on hover).
	 */
	let {
		id,
		label,
		accept,
		busy = false,
		large = false,
		current = '',
		multiple = false,
		onfile,
		onfiles
	}: {
		id: string;
		label: string;
		accept?: string;
		busy?: boolean;
		large?: boolean;
		current?: string;
		multiple?: boolean;
		onfile?: (file: File | null) => void;
		onfiles?: (files: File[]) => void;
	} = $props();

	let name = $state('');
	let dragging = $state(false);

	function take(list: FileList | null | undefined) {
		const files = [...(list ?? [])].slice(0, multiple ? undefined : 1);
		name = files.length > 1 ? t('file.several', { count: files.length }) : (files[0]?.name ?? '');
		onfile?.(files[0] ?? null);
		onfiles?.(files);
	}
</script>

<div
	class="file"
	class:large
	class:dragging
	role="group"
	aria-labelledby="{id}-label"
	ondragover={(e) => (e.preventDefault(), (dragging = true))}
	ondragleave={() => (dragging = false)}
	ondrop={(e) => (e.preventDefault(), (dragging = false), take(e.dataTransfer?.files))}
>
	<input {id} type="file" {accept} {multiple} class="native" onchange={(e) => take(e.currentTarget.files)} />
	<label for={id} class="button pick" id="{id}-label">{label}</label>
	<span class="name" class:empty={!(name || current)} title={name || current}>{busy ? t('stamp.hashing') : shortName(name || current, 40) || t('file.none')}</span>
</div>

<style>
	.file {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
		padding: 8px;
		border: 1px dashed var(--line-strong);
		border-radius: var(--radius-small);
		background: var(--raised);
	}
	.file.large {
		padding: 18px;
	}
	.file.dragging {
		border-color: var(--signal);
		background: var(--signal-soft);
	}
	.native {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
		pointer-events: none;
	}
	.native:focus-visible + .pick {
		outline: 2px solid var(--signal);
		outline-offset: 2px;
	}
	.pick {
		flex: none;
		margin: 0;
	}
	.name {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-family: var(--mono);
		font-size: var(--fs-s);
	}
	.name.empty {
		font-family: var(--text);
		color: var(--muted);
	}
</style>
