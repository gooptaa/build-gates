import { env } from 'build-gates/compile-time';

// A workspace package that uses Build Gates, shared between host and remote.
export const label = () => (env('E3') ? 'shared-E3-only' : 'shared-E2-only');
