# Compatibility

RFC-001 tests a packed prototype installed in a temporary consumer outside the
workspace. Run `npm ci` and `npm test` from the repository root on Node 24.23.0.
The test runner uses real tool APIs and the TypeScript, Node, and Jest CLI entry
points. These are fixture results for pinned versions. Supported version ranges
will come with production adapters.

| Profile | RFC-001 result |
| --- | --- |
| TypeScript 6.0.3, `bundler` and `nodenext` | `noEmit` accepts the TS and TSX files. ESM and CommonJS transpilation preserve a runtime-visible dependency. |
| Node 24.23.0, ESM and CommonJS | Direct `import` and `require` exit nonzero with `ERR_PACKAGE_PATH_NOT_EXPORTED`. |
| Webpack 5.113.0, production mode, Node target | Minified configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. |
| esbuild 0.28.2, bundled/minified, Node platform | Configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. |
| Rollup 4.69.3 + node-resolve 16.0.3, CommonJS output, fatal unresolved imports | Configured builds pass. Omitted, skipped, missing target, and invalid target cases fail without an artifact. A configured watch session rebuilds after a source edit. |
| Rollup 4.69.3 + node-resolve 16.0.3, default warning policy | Omitted integration emits `UNRESOLVED_IMPORT` warnings and writes a bundle with a residual import. This profile fails the contract. |
| Jest 30.5.2, CommonJS and ESM, cache disabled | Both targets pass with the fixture transformer. Omitting or skipping the Build Gates step fails resolution. Missing and invalid targets fail validation. |
| Vite 8.4.1, dev server | A configured TS module request returns HTTP 200 with the transformed code. An omitted-integration request fails import analysis with HTTP 500. |
| Vite production build, Rspack, CLI | Pending. |

Positive bundler cases run the emitted artifact for E2 and E3, check the
observed marker, and inspect the bundle for a residual import or `env` call.
Negative cases distinguish resolution errors from target errors and check that
the build did not write the unique output file. Exact host options and commands
are in the [fixture runner](../fixtures/consumer/rfc-001/check.mjs) and
[bundler profiles](../fixtures/consumer/rfc-001/bundlers.mjs).

All three production bundlers can emit an artifact containing the unresolved
import if that specifier is explicitly externalized. Aliasing, persistent cache
isolation, watched configuration changes, browser bundle profiles, and
third-party Jest transformer composition still require evidence.

For future results, record the fixture, exact versions and options, commands,
exit status or host error, diagnostic, and artifact inspection.
