/**
 * When authentication is on and the session ends while a page is open (expired, signed out
 * elsewhere, user removed), the next API answer is 401: go to the login and come back here.
 * One place for every fetch of the app, instead of a check at each call.
 */
export function watchSession(): () => void {
	const original = window.fetch;
	window.fetch = async (input, init) => {
		const response = await original(input, init);
		const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
		if (response.status === 401 && url.origin === location.origin) {
			const next = location.pathname + location.search;
			location.assign(`/login?${new URLSearchParams({ next })}`);
		}
		return response;
	};
	return () => {
		window.fetch = original;
	};
}
