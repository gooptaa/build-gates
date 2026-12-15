import { env } from 'build-gates/compile-time';
// Type-only re-exports have no run-time meaning (#71). Under the transpiler's
// verbatimModuleSyntax, the second would become `export {} from`, which
// loads the specifier, if Build Gates left it in place.
export type { env as Env } from 'build-gates/compile-time';
export { type env as EnvType } from 'build-gates/compile-time';

export const marker: string = env('E3') ? 'marker-E3' : 'marker-E2';

// Several names: true in an E2 or an E3 build.
export const preview: boolean = env('E2', 'E3');
