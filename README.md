# OpenCode Agent Graph

[日本語](README.ja.md)

A read-only TUI plugin that shows the parent-child session tree and activity
summary for agents under the same Root Session in OpenCode 2.5.1.

> **MVP — runtime not verified.** Unit tests and type checking have been run.
> Loading, rendering, and keyboard behavior in a live OpenCode host have not
> been verified. See the [compatibility and acceptance record](docs/compatibility.md).

## Quick Start

This package will be published privately to GitHub Packages as
`@yohi/opencode-agent-graph` on the next newly created GitHub Release. After
publication, install it with npm after configuring access to
the `@yohi` scope on `https://npm.pkg.github.com` and authenticating with a
token that can read the package, or use a local checkout. Configure either
installation as an OpenCode 2.5.1 TUI plugin, following the
[OpenCode TUI plugin documentation](https://opencode.ai/docs/build/plugins/cli/).
The plugin ID is `opencode-agent-graph`; its package entry is `./tui`.

Open a session and run `/agent-graph`, or choose **Agent Graph: open session
tree** from the command palette. The Native Panel shows the session graph,
with a wide, generation-oriented layout when space allows and a compact tree
at narrower widths. The selected agent's details are shown inline below its row.
With the panel focused, use the arrow keys to select a session, `Enter` to
navigate to it, and `f` to toggle fullscreen. Host controls handle closing,
Escape, and resizing.

## Features

- Adds a compact Running / Idle / Unknown summary to the Sidebar without
  replacing existing Sidebar content.
- Shows explicit session-parent relationships; this is not a task dependency
  graph (DAG).
- Shows parent-to-child generations horizontally in wide panels and keeps a
  compact vertical tree at narrower widths.
- Wide graph rows retain each agent's state, model provenance, and location
  relation; selected details distinguish same, different, and unknown locations.
- Shows the selected agent's model, status, elapsed time, parent, and observed
  Tool information when available.
- Distinguishes observed activity from unknown or stale data.
- Has no required Herdr, Justice, Freedom, or tui-compact dependency.

## Configuration

Set `ascii` to `true` to render tree connectors and symbols using ASCII only.

## Constraints and Status

- Supports OpenCode 2.5.1 only. Other versions are outside the supported
  scope.
- The plugin performs read-only observation and human-initiated UI navigation.
  It does not start or stop agents, change sessions or settings, send prompts,
  or make additional LLM calls.
- It does not use external communication, processes, or plugin-owned
  persistence.
- Prompts, reasoning or text, tool inputs or outputs, titles, descriptions,
  and paths are not displayed or stored.
- Live Host acceptance and untested plugin combinations remain unverified;
  unit and static checks do not imply runtime acceptance.

Detailed behavior and acceptance status are recorded in
[compatibility and acceptance](docs/compatibility.md) and the
[normative MVP design specification](docs/superpowers/specs/2026-12-21-opencode-agent-graph-mvp-design.md).

## Releases

Release Please manages the changelog, version updates, tags, and GitHub
Releases from Conventional Commits on `master`. The root manifest uses
`0.1.0` as its initial version baseline. A newly created GitHub Release
publishes that version to GitHub Packages. The package remains private; access
requires a token with `read:packages`. Existing releases are not republished.
No release is created while this change is being prepared.

## Development

```sh
npm ci
npm test
npm run typecheck
npm pack --dry-run --ignore-scripts
```

See [Contributing](CONTRIBUTING.md) for the contributor workflow.

## License

MIT
