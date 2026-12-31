import { svelte } from '@sveltejs/vite-plugin-svelte';
import { buildGates } from 'build-gates/vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [buildGates(), svelte()] });
