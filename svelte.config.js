import adapter from '@sveltejs/adapter-vercel';
import nodeAdapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const local = process.env.LIGHTNOTE_LOCAL === '1';
/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: local ? nodeAdapter({out:'build-local'}) : adapter(),
		paths: { base: '' },
		...(local ? {
			files: {routes:'src/local-routes'},
			csp: {directives:{'default-src':['self'],'connect-src':['self','ws://127.0.0.1:4174'],'img-src':['self','data:'],'style-src':['self','unsafe-inline'],'object-src':['none'],'frame-ancestors':['none'],'base-uri':['none']}}
		} : {})
	}
};
export default config;
