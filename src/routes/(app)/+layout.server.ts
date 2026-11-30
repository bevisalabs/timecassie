/** Who is signed in, for the header (null when authentication is off). */
export const load = ({ locals }) => ({ user: locals.user?.name ?? null });
