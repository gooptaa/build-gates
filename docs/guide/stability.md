# Stability and support

What a version number promises, from 1.0. Before 1.0, any release can break the
API, and the [changelog](../../CHANGELOG.md) says when one does. One person
maintains Build Gates, so this page promises only what one person can keep.

## What semver covers

A change that breaks something in the first column needs a new major version.

| Covered | Not covered |
| --- | --- |
| The package's exports, their options, and their TypeScript types | Anything the docs don't describe, such as the files inside the package |
| What `env()` accepts, and when it is `true` | The exact code a module compiles to |
| The config file's names, places and keys | Which unused code your bundler removes |
| The `build-gates` commands, their flags, their [exit codes, and the fields of their JSON output](ci.md#output-for-tools) | What the commands print for people, and the wording of messages in the JSON |
| Each `BG` error code and what it means | The text of an error or a warning |
| The documented fields of `build-gates.json` | New fields, and the order of fields |
| The supported Node and tool versions | How modules are cached |

A release that isn't a new major can still make a build fail that passed
before, when the build was wrong: Build Gates treats code for the wrong target
as a bug, and fixes it by failing. New error codes and new `doctor` and
`validate` warnings also come in minor versions.

Pin the version if a build must not change: `npm install --save-exact`.

## If the maintainer is away

Nobody else can merge a change or approve a release. If the project stops, the
[Apache 2.0 license](../../LICENSE) lets anyone fork it, and a published version
keeps working: a build needs no service of ours. To stop using Build Gates,
replace each `env()` call with a Boolean your bundler defines.

## Different versions together

A library and an app can use different versions of Build Gates.

- A library that publishes its `env()` calls is compiled by the app's version.
- A library that publishes compiled output has a `build-gates.json` from its own
  version. Within one major version, each release reads the manifests of every
  other, and ignores fields it doesn't know.

## Node and tool versions

[Setup](setup.md) lists the supported versions, and the
[compatibility record](../compatibility.md#supported-versions) the tested ones.

- **New versions.** The aim is to support a new Node LTS line, or a new major
  version of a supported tool, within a week to a month of its release. It counts
  as supported when it is in the peer range, or `engines`, of a release.
- **Old versions.** Dropping a Node line or a tool's major version is a breaking
  change. Node 22 stays supported after its own end of life, until something
  Build Gates needs there has a vulnerability that can't be fixed on it.

## Fixes and removals

- Fixes, security fixes included, go into a new release of the newest major
  version. There is no promise of fixes for older ones. Report a vulnerability
  [privately](../../SECURITY.md).
- Something covered above is deprecated in a minor version, with a note in the
  changelog and a warning where one is possible, before a major version removes it.
