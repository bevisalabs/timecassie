import { redirect } from '@sveltejs/kit';

/** The authority list lives on the Stamp page now; old links land there. */
export const load = () => redirect(308, '/#authorities');
