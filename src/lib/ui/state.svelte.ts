/** Page-wide client state: what the server told us and what the visitor selected. */
import type { ReceiptFile } from '#lib/core/blind.ts';
import type { AuthorityInfo, ServiceInfo } from '#lib/core/schemas.ts';

export const app = $state({
	authorities: [] as AuthorityInfo[],
	healthIntervalMinutes: 15,
	service: null as ServiceInfo | null,
	loaded: false,
	loadError: false,
	/** Authority ids a stamp will use. */
	selected: [] as string[],
	/** The selection last made by hand on the Authorities tab, kept in this browser. */
	custom: null as string[] | null,
	/** A receipt handed from the stamp panel to the verify panel. */
	handover: null as ReceiptFile | null
});

/** What a stamp uses until the visitor chooses: the community-run authorities. */
export function preselection(): string[] {
	return app.authorities.filter((a) => a.availability === 'usable' && a.quality === 'community').map((a) => a.id);
}

export function operatorsIn(ids: string[]): number {
	return new Set(app.authorities.filter((a) => ids.includes(a.id)).map((a) => a.operator)).size;
}

export function select(ids: string[]): void {
	const allowed = new Set(app.authorities.filter((a) => a.availability === 'usable').map((a) => a.id));
	app.selected = [...new Set(ids)].filter((id) => allowed.has(id)).sort();
}

const CUSTOM_KEY = 'customSelection';

/** A selection made by hand on the Authorities tab: becomes the custom selection. */
export function setCustom(ids: string[]): void {
	select(ids);
	app.custom = [...app.selected];
	try {
		localStorage.setItem(CUSTOM_KEY, JSON.stringify(app.custom));
	} catch {
		// kept for this visit only
	}
}

function storedCustom(): string[] | null {
	try {
		const value: unknown = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? 'null');
		return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : null;
	} catch {
		return null;
	}
}

export function toggle(id: string, on: boolean): void {
	setCustom(on ? [...app.selected, id] : app.selected.filter((x) => x !== id));
}

/** Load the authority list (and once, the service description). Called on mount and periodically. */
export async function refresh(): Promise<void> {
	try {
		const [list, service] = await Promise.all([
			fetch('/api/v1/authorities').then((r) => (r.ok ? r.json() : Promise.reject(r.status))),
			app.service ?? fetch('/api/v1/service').then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
		]);
		const first = !app.loaded;
		app.authorities = list.authorities;
		app.healthIntervalMinutes = list.health_interval_minutes;
		app.service = service;
		app.loaded = true;
		app.loadError = false;
		if (first) {
			app.custom = storedCustom();
			select(preselection());
		}
	} catch {
		app.loadError = true;
	}
}

export function download(name: string, data: unknown): void {
	const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, '\t') + '\n'], { type: 'application/json' }));
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function hashFile(file: File): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
	return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
