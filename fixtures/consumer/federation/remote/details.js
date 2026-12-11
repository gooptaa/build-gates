import { env } from 'build-gates/compile-time';

export const details = () => (env('E3') ? 'chunk-E3-only' : 'chunk-E2-only');
