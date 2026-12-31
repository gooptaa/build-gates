# Build Gates in CI

One job per target: build it, then check the output before you deploy it.

```yaml
jobs:
  build:
    strategy:
      matrix:
        target: [E2, E3]
    runs-on: ubuntu-latest
    env:
      BUILD_GATES_TARGET: ${{ matrix.target }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npm ci
      - run: npx build-gates validate --all-targets --format github src
      - run: npm test
      - run: npm run build
      - run: npx build-gates report --verify dist/build-gates.json --target ${{ matrix.target }} --format github
      - run: npx build-gates scan dist --target ${{ matrix.target }} --format github
```

`validate` finds mistakes before the build does. `report --verify` checks that
the output was built for this target and config, and `scan` that nothing in it
came from another one. If another job deploys, run the last two there, on the
files it received. To run your tests for every target in one job, use
`npx build-gates test --all-targets -- npm test`.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The check passed. |
| 1 | The check found a problem: a module that doesn't compile, a failed test run, a manifest that doesn't match, or something in the output that shouldn't be there. |
| 2 | The command couldn't check: wrong usage, a missing or invalid config, a missing or unknown target, a file it couldn't read, nothing to scan, or a test command that didn't start. |

`doctor` checks the config and target themselves, so for it an invalid one is a
problem, with 1. Its warnings don't fail. When `scan` finds a problem and also
can't decompress a file, it exits with 1. Treat every code but 0 as a failure.

## Output for tools

`init`, `validate`, `list`, `retire`, `test`, `doctor`, `scan` and `report --verify` take `--format`:

- `text`, the default, is for people, and its wording can change in any release.
- `github` prints the text, then a GitHub Actions annotation for each problem and
  each `doctor` warning. GitHub shows them on the lines of the pull request, but
  only the first 10 errors and 10 warnings of a step.
- `json` prints one JSON document on stdout and no text. With `test`, the output
  of your command goes to stderr.

`report` without `--verify` prints the manifest, which is already JSON.

### The JSON document

Every document has these fields. A field without a value is left out, so allow
for fields you don't know. Paths are relative to the working directory, with
forward slashes, or absolute for a file outside it. Lines and columns start at 1.

| Field | Value |
| --- | --- |
| `tool` | `"build-gates"` |
| `command` | The command, such as `"scan"`. |
| `schemaVersion` | `1`. A change that could break a reader gets a new number. |
| `exitCode` | The exit code. |
| `problems` | What the check found: an empty list when it passed. |
| `error` | Only with exit code 2, why the command couldn't check. It has a `message`, and for a Build Gates error the `code`, `hint` and `file` too. When a `test` command didn't start, `problems` says so instead. |

Each problem has a `message`, and where they apply `file`, `line` and `column`.
The rest depends on the command:

| Command | Its own fields | In each problem |
| --- | --- | --- |
| `init` | `configFile`, `created` (whether it wrote the config), `environments`, and `steps`: what is left to add, each with a `tool`, the `file`, the `code` and a `note`. `warnings`, like `problems` | `check`, `code` and `hint`, as for `doctor` |
| `validate` | `configFile`, `targets`, and `modules`, the files that use `env()` | `code`, such as `BG102`, `hint`, and the `targets` it fails for |
| `list` | `configFile`, `environments`, `modules` as for `validate`, and `gates`: each `env()` call shown, with its `file`, `line`, `column`, `names` as written, and the `environments` where it is true | `code` and `hint`, for a module that doesn't compile. Its calls aren't in `gates` |
| `retire` | `configFile`, `written`, `names`, the `value` they have from now on, `files`: each `file` with the number of `calls`, and `left`: each `file`, `line` and `column` to look at yourself, with its `value`. Positions are those before the change | `code` and `hint`, for a module that doesn't compile. Then nothing is written |
| `test` | `results`: for each `target`, `passed`, and `failure` if it failed | `targets` |
| `doctor` | `checks`: for each `name`, a `status` of `ok`, `warn`, `fail` or `skip`, and `detail`. `warnings`, like `problems` | `check`, the name of the check, and `code` and `hint` if it has them |
| `scan` | `filesScanned`, `expectedTarget`, `stamps` (each `stamp`, with the `targets` and `files` that have it), and `unreadable`, the files it couldn't decompress | `kind`: `specifier`, `map-source`, `forbidden-text` or `stamp`. `text`, the forbidden text, and `offset`, its position in bytes in a binary file |
| `report --verify` | `manifestFile`, `configFile`, `target`, `expectedTarget` | `kind`: `manifest` (not a manifest), `config`, `target` or `leftover` (files of an earlier build for another target) |

```json
{
  "tool": "build-gates",
  "command": "validate",
  "schemaVersion": 1,
  "exitCode": 1,
  "configFile": "build-gates.config.js",
  "targets": ["E2", "E3"],
  "modules": ["src/checkout.ts"],
  "problems": [
    {
      "code": "BG102",
      "message": "…",
      "file": "src/checkout.ts",
      "line": 3,
      "column": 24,
      "targets": ["E2", "E3"]
    }
  ]
}
```

The wording of `message`, `detail`, `hint` and `failure` can change in any
release. Read the codes, kinds and other fields instead.
