# Contributing

[日本語](CONTRIBUTING.ja.md)

Contributions should preserve the plugin's read-only behavior and its
documented OpenCode 2.5.1 support boundary. The MVP design specification is
the normative source for technical behavior; the
[compatibility record](docs/compatibility.md) is the source for verification
status.

## Prerequisites

- Node.js 24
- npm
- Git

## Local Checks

Install the locked dependencies and run the project checks:

```sh
npm ci
npm test
npm run typecheck
npm pack --dry-run --ignore-scripts
```

The package dry run inspects the package contents; it does not publish the
package. The published GitHub Packages package is private and requires
authenticated access.

When changing Markdown, validate headings, relative links, language parity,
and the applicable `markdownlint-cli2` rules. When changing GitHub Actions
workflows, validate the changed workflows with `actionlint` when available.
Review the full diff and run `git diff --check`.

## Verification Boundaries

Unit tests, type checking, package inspection, and workflow linting are
static/local checks. They do not prove that the plugin loads or behaves
correctly in a live OpenCode host. Do not update
[`docs/compatibility.md`](docs/compatibility.md) to claim runtime acceptance
without the isolated Host evidence required by that document.

Do not publish the package or run the release workflow as a validation step.
Release configuration and CI workflow changes must follow their documented
approval gates.

## Release Process

Use Conventional Commit subjects so Release Please can determine whether a
release is needed and generate the changelog. A push to `master` runs the
shared Release Please workflow, which creates or updates a release PR. Merging
that PR creates the version tag and GitHub Release. Review the generated
version and notes and ensure required checks have passed before merging.
GitHub may require a user with write access to approve workflows on the
Release Please PR before its checks run. Pending, skipped, or unrun checks are
not passing checks.

The root manifest starts at `0.1.0`; the configured bootstrap boundary excludes
pre-adoption history from initial release notes. When a new GitHub Release is
created, the workflow publishes the matching package version privately to
GitHub Packages. Existing releases are not republished. Do not run it to test
the integration; no release is created as part of this change. The workflow
does not upload release assets.

## Documentation Sources

- [README](README.md) — English project entry point
- [Compatibility and acceptance](docs/compatibility.md) — verification record
- [MVP design specification](docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md) — normative technical behavior

## License

By contributing, you agree that your contributions are licensed under the
project's MIT license.
