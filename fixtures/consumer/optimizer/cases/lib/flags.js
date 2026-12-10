import { env } from 'build-gates/compile-time';

// A flag computed once and shared between modules.
export const newCheckout = env('E3');
