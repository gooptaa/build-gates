import { env } from 'build-gates/compile-time';

export const marker: string = env('E3') ? 'marker-E3' : 'marker-E2';

// Several names: true in an E2 or an E3 build.
export const preview: boolean = env('E2', 'E3');
