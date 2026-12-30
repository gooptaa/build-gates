# Security policy

## Reporting a vulnerability

Report it privately through
[GitHub's form](https://github.com/gooptaa/build-gates/security/advisories/new),
not in a public issue. Include the Build Gates, bundler and Node versions, what
happens, and the smallest project that shows it.

One person maintains Build Gates, so there is no guaranteed response time. If a
report is confirmed, the fix goes into a release, and an advisory credits you
unless you ask it not to.

## What counts

- A build that passes but contains code for another target, in a supported setup.
  If the code isn't sensitive, a public issue is fine.
- A way for a file that Build Gates reads, such as a dependency's manifest or
  source, to run code or to read or write files outside the project.
- A problem with how the npm package is built or published.

Your `build-gates.config.js` is code that your build runs, like the config of any
bundler, so what it can do is not a vulnerability. Nor is something the
[guarantees](docs/guide/guarantees.md) say Build Gates doesn't do. Report a
vulnerability in a bundler or another dependency to that project.

Build Gates removes code from a build. It doesn't protect a secret that is in the
source, or in a source map you publish.

## Supported versions

Fixes go into a new release of the newest major version, or of the newest beta
until 1.0. See [Stability and support](docs/guide/stability.md).
