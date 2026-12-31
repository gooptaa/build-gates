# The build manifest

Every plugin writes `build-gates.json` into the output directory, unless you
pass `manifest: false`. Pass a file name or `{ fileName }` to name it
otherwise; only `build-gates.json` is read by other builds. With esbuild, a
build without `outdir` or `outfile` skips the manifest unless you asked for
it. The manifest names the target, the environments, the groups if the config has
any, a digest of the config, the config's path relative to the build's working
directory, and the Build Gates compiler version, plus a source revision if you pass one
(`manifest: { sourceRevision }`). When another source named a different target,
it also records `targetSource`, the source that decided, and `overridden`, each
source it overrode with the target it named. Otherwise neither field appears.
The config's path shows which file the build used. A project without a config
of its own uses the first one in a directory above it, even outside its
repository, and `build-gates doctor` warns about that.
A deployment can check what it received with
`build-gates report --verify dist/build-gates.json --target E3`. Always name the
target you expect: without `--target` or `BUILD_GATES_TARGET`, `--verify`
checks only that the manifest matches the config and that its target is a
configured environment, so it would accept an E2 build in an E3 deployment.

A build that compiled a module also records its `stamp`, a digest of the
target and the config, and the `outputs` that hold its code, whatever their names. Each compiled module
ends with the same stamp in a comment, `/*! build-gates bg1:… */`. A build
that bundles one of those outputs, or a module with that comment, compares
the stamp with its own and fails with `BG302` if they differ
([ADR 0016](../adr/0016-compiled-output-provenance.md)). With
`manifest: false`, a build writes neither, but still checks what it bundles.

Builds that write to the same directory for the same target and config, such
as one per library format, share the manifest: each keeps the outputs the
others recorded, as long as the files exist. A build for another target or
config names itself in the manifest and moves the files that an earlier build
left there to `others`, with the target of each. Bundling one still fails with
`BG302`, and `scan` and `report --verify` fail while such a file is there. Clean
the directory first, or use one directory per target.
Builds that run at the same time in separate processes can replace each
other's record; give those a directory each. A tool that runs esbuild with
`write: false` writes the manifest itself, and may write one per format to the
same path at once, as tsup does. The plugin rewrites it when the process exits
normally, so a watch session, or a script that bundles the library in the same
process, can see an incomplete one before that.

**Don't run a one-off build into a directory that a watch session writes to.** With a tool
that writes the files itself, such as tsup, the session can record a file as it built it,
after another process replaced it. An app that bundles the file then fails with `BG302`,
though the file is right. Clean the directory and build again.

The manifest contains no timestamps, so the same build into a clean directory
produces the same file.
