import { defineConfig } from 'vite';
import { buildGates } from 'build-gates/vite';

export default defineConfig({ plugins: [buildGates()] });
