import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit()],
	ssr: {
		// The shared engine ships TypeScript source; let Vite compile it rather than handing it to Node.
		noExternal: ['@superpong/engine']
	}
});
