/**
 * Add your config here so that `env()` accepts only its names. Any property
 * name works; with several, `env()` accepts the names of every config.
 *
 * ```ts
 * import type config from './build-gates.config.js';
 *
 * declare module 'build-gates/compile-time' {
 *   interface Register { config: typeof config }
 * }
 * ```
 */
export interface Register {}

/** A config's environments and groups; `string` when its names are not literals. */
type NamesOf<Config> = Config extends { readonly environments: readonly (infer Name extends string)[] }
  ? Name | (Config extends { readonly groups: infer Groups } ? keyof Groups & string : never)
  : never;
type EnvironmentName = [keyof Register] extends [never] ? string : NamesOf<Register[keyof Register]>;

/**
 * True when the build's target is one of the named environments, or is in
 * one of the named groups. Each name is a string literal from the config's
 * `environments` or `groups`; Build Gates replaces the call with `true` or
 * `false` at build time.
 */
export declare function env(name: EnvironmentName, ...names: EnvironmentName[]): boolean;

// Only what is marked with export above is public.
export {};
