# Module Federation

A Webpack or Rspack Module Federation host and each of its remotes are separate builds,
each with its own target. Each build holds only its own target's code: the
remote entry, its chunks, and the host. Build and deploy them all for the
same target. Nothing at run time checks that a host and its remotes match.

A module in `shared` that uses `env()` runs one copy at run time. The copy
comes from whichever container wins the share scope, so a host built for E3
that loads a remote built for E2 can run the E2 copy. Scanning the host's own
output does not show this. Keep the manifest that every build writes, and verify
each one where you deploy it:

```sh
npx build-gates report --verify remote/build-gates.json --target E3
```

Rspack's `ModuleFederationPlugin` needs `@module-federation/runtime-tools`
installed. By default the Webpack plugin skips `node_modules`, so a published package in
`shared` is compiled only if its [`packages` option](libraries.md) names it. A workspace package that the package manager links
from outside `node_modules` is compiled.
