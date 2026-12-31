import vue from '@vitejs/plugin-vue';
import { buildGates } from 'build-gates/vite';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [buildGates(), vue()] });
