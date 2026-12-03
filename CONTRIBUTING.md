# Contributing

Use the [roadmap](docs/roadmap.md) to pick a work package. Design feedback and
reproducible fixture plans can be proposed in a GitHub issue. Include the seed
section or ADR affected, the expected behavior, and how to verify it.

For a pull request, include the commands run, tool versions, expected failure
cases, and any unverified behavior. Preserve the original fixture and show
both the build with the adapter and the same build with the adapter omitted.
Use fresh output directories so a failed build cannot be mistaken for a
successful earlier artifact.

The maintainer still needs to select a project license. Coordinate licensing
before submitting implementation patches.
