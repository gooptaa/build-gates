/**
 * True when the build's target is one of the named environments. Each name is
 * a string literal from the config's `environments`; Build Gates replaces the
 * call with `true` or `false` at build time.
 */
export declare function env(name: string, ...names: string[]): boolean;
