// The game talks to the server over WebSockets from the browser only.
export const ssr = false;

export function load({ params }) {
	return { code: params.code.toUpperCase() };
}
