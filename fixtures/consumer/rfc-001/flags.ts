import { env } from 'build-gates/compile-time';

export const marker: string = env('E3') ? 'marker-E3' : 'marker-E2';
