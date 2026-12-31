/**
 * The Build Gates ESLint plugin, for ESLint 9 and 10 flat config:
 * `export default [buildGates.configs.recommended]`. The config is found as
 * the build finds it, from ESLint's working directory, or set
 * `settings: { 'build-gates': { config: './path/to/config.js' } }`.
 */
declare const plugin: {
  meta: { name: string; version: string };
  rules: Record<'valid-gates' | 'no-unreachable-gate' | 'no-redundant-gate' | 'no-indirect-gate', any>;
  configs: {
    recommended: {
      name: string;
      plugins: Record<string, any>;
      rules: Record<string, 'error' | 'warn'>;
    };
  };
};

export default plugin;
