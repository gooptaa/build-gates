# The command line

The `build-gates` command ships with the package.

| Command | What it does |
| --- | --- |
| `build-gates init` | Writes the config and prints what to add for each tool. See [above](setup.md#start-with-init). |
| `build-gates validate --all-targets src` | Compiles every module under `src` that uses `env()`, for every environment, without building. Finds errors in files no entry reaches yet. |
| `build-gates list src` | Shows each `env()` call and the environments where it is true, and counts those that are true everywhere. `--target E3` shows what E3 turns on. `--name E3` shows the calls that name E3. |
| `build-gates retire staging src` | Takes a finished environment or group out of the code. See [below](#retire-a-gate). |
| `build-gates test --all-targets -- npm test` | Runs a command once per target, with the target set, and reports each result. |
| `build-gates doctor` | Checks the config, target, installed tool versions, plugin setup, TypeScript resolution, sources, Nx or Turborepo cache inputs, and workspace libraries built with a plugin. |
| `build-gates report --verify dist/build-gates.json --target E3` | Checks that a build's manifest matches the config and was built for E3. |
| `build-gates scan dist` | Checks built output before you publish it: fails on a leftover `build-gates/compile-time` import, on source maps that embed modules that use it, and on output compiled for more than one target. |
| `build-gates scan dist --target E3` | Also checks that every Build Gates stamp in the output is E3's under the config. |

`test` starts the command directly, without a shell, so `&&`, `*` and `$VAR` in it are
passed on as they are. On Windows, where npm and the commands of packages are `.cmd`
files, it finds and starts them too.

[Build Gates in CI](ci.md) has a workflow, the exit codes, and the JSON and GitHub
annotation output (`--format`).

`scan` needs no config or target, and reads only the output, so it works
whichever tool built it. It checks `.js`, `.mjs`, `.cjs`, `.html`, and `.map`
files, and inline source maps, skipping `node_modules` and dot directories. A
build with Build Gates never emits the specifier, so `scan` reports every
occurrence, including one in a comment or string. A source map with sources
fails because it publishes the code the build removed (see
[source maps](semantics.md#source-maps-contain-removed-code)); pass
`--allow-map-sources` if you keep your maps private.

`scan` also reads the stamps builds record: in each `build-gates.json` under
the paths, dot directories and `node_modules` included, and in stamp
comments that survived in the files it checks, inline scripts in HTML included. It fails when it finds more
than one, a file for another target that a build left beside its manifest
included, as in a deploy directory that combines a Module Federation host
and a remote, or an app and a library, built for different targets. With
`--target`, which reads the config, every stamp must be that target's. A
stamp-shaped string is not a stamp. Output without a manifest whose comments
were minified away has no stamp for `scan` to read.

Whether gated code itself is gone depends on the bundler and on how the code
is written (see [how gated code is written](semantics.md#how-gated-code-is-written)).
To check it, put text that only one target's code contains into that code,
and forbid it in every other target's output:

```sh
BUILD_GATES_TARGET=E2 npm run build
npx build-gates scan dist --forbid 'new checkout'
```

Each `--forbid` fails on that exact text, with its line and column, and in
the sources a source map embeds. It reads every file under the paths,
whatever its type, so it finds text in a message catalog, a stylesheet, an
SVG, or an RSC payload that a gated feature adds. That includes dot
directories such as `.next` and `node_modules` directories inside the output,
such as a server bundle's, but not `.git`, and it does not follow symbolic
links. It decompresses `.gz`, `.br` and `.zst` files, and fails on one it cannot
decompress. In a binary file it reports the byte offset.

## Retire a gate

When an environment is gone, or a feature has shipped everywhere, `retire` takes its name
out of the code. It prints the change, and makes it when you add `--write`:

```sh
npx build-gates retire staging src                   # the environment is gone
npx build-gates retire new-search src --as true      # the group's code now ships everywhere
```

```diff
-  if (env('staging')) {
-    showBanner();
-  } else {
-    track();
-  }
+  track();
```

- `--as false`, the default for an environment, removes the gated code. `--as true` keeps it
  for every environment. A group needs one of the two.
- A call that names others too keeps them: `env('staging', 'qa')` becomes `env('qa')`.
- It simplifies `if`, `? :`, `&&`, `||` and `!` where the result is sure to do the same,
  and removes the import when nothing uses it. Everywhere else, such as
  `const on = env('staging')` or a Vue template's `v-if`, it writes `true` or `false` and
  **lists the place for you to look at**.
- It doesn't remove imports and variables that nothing uses any more. Run your linter,
  formatter and tests after it.
- Two things can change with it: `const f = env('staging') ? () => a : () => b` becomes
  `const f = () => b`, so the function's own `name` is now `f`. And a file whose only import
  was `env` gets `export {}`, so that it stays a module.
- Run it before you change the config, because every module has to compile. Then take the
  name out of the config, and update CI and hosting that set the target.
