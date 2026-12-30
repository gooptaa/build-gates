# When to use Build Gates

Use Build Gates when you know at build time which environment a build is for, and
code for another environment should not be in it. For anything that must change
after the build, use something else.

## A quick answer

| You need to | Use |
| --- | --- |
| Keep unfinished code out of the production bundle | Build Gates |
| Ship a feature to QA and not to production, from the same source | Build Gates |
| Turn a feature on or off without a deploy | A runtime feature flag |
| Release to 5% of users, or to one customer | A runtime feature flag |
| Stop a user from doing something they have no right to do | A check on your server |
| Give each environment its own API address or key name | Runtime config, or your bundler's `define` |
| Tell a development build of a library from a production one | `process.env.NODE_ENV`, as libraries expect |

Removing code from a bundle keeps it from running and from being read there. It
isn't access control: someone can still call the API the code would have called.

## Compared with what you may have now

| | If the build setup is missing | A misspelled environment | Decided |
| --- | --- | --- | --- |
| `env('prod')` | The build fails | The build fails, with `BG102` | At build time |
| `process.env.APP_ENV === 'prod'` | `false` where `APP_ENV` isn't set, or an error in a browser | `false` | At run time, or at build time with `DefinePlugin` |
| A `DefinePlugin` or `define` constant, `__PROD__` | An error when the code runs, or the wrong branch after `typeof __PROD__` | An error when the code runs | At build time |
| `import.meta.env.MODE === 'prod'` in Vite | An error, or `false`, outside Vite | `false` | At build time |
| A runtime feature flag | Depends on the service's default | Depends on the service | At run time |

All of the build-time rows give a minifier the same chance to remove code. The
difference is what happens when something is wrong: a constant or a comparison
gives you a build that looks fine, and Build Gates gives you no build. If your
setup is one app, one bundler and one constant that everyone knows, `define` may
be all you need. Build Gates helps more as there are more environments, more
repositories and tools, or more people who weren't there when it was set up.

You can use both kinds: Build Gates to keep a feature out of production until it is
ready, and then a runtime flag to release it gradually.

## If you build once and promote the same files

Many teams build once, test those files in QA, and promote the same files to
production. Build Gates compiles a different bundle for each target, so an
environment named `QA` conflicts with that: production would get files that QA
never tested.

Choose one of these:

- **Name your environments after what is in the build, not where it runs.** With
  `environments: ['PREVIEW', 'PUBLIC']`, a `PREVIEW` build has the unfinished work
  and goes only to development servers. A `PUBLIC` build doesn't, and is promoted
  unchanged from QA to production. You still test the exact files that you ship.
- **Build every target from one commit, and test each.** Production's files then
  differ from QA's by the gates and nothing else you control. Run
  `build-gates test --all-targets`, test the production build before it ships, and
  check it at deploy time with
  `build-gates report --verify dist/build-gates.json --target PROD`.
- **Don't use Build Gates for this.** If one set of files must behave differently in
  each place it runs, that is a decision at run time. Use runtime config.

## Next

- [Moving to Build Gates, and everyday recipes](recipes.md)
- [Setup](setup.md)
- [What Build Gates guarantees, and what it relies on](guarantees.md)
