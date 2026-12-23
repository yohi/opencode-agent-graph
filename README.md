# OpenCode Agent Graph

[日本語](README.ja.md)

A read-only TUI plugin that shows the parent-child session graph and activity
summary for agents under the same Root Session in OpenCode 2.5.1.

> **MVP — runtime partially verified.** Panel rendering, keyboard focus, and
> navigation were checked in an isolated OpenCode 2.5.1 TypeScript TUI with
> synthetic sessions and a local package build. Some items, including observed
> Running and Unknown states and the later changes to Tool lines, deep-tree rows,
> and capability checks, remain unverified in a live host. See the
> [compatibility and acceptance record](docs/compatibility.md).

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
tree** from the command palette.

## Usage

The Native Panel combines a graph of agent nodes with a separate
**Selected Agent** details box below it. The selected node is highlighted.

```text
Agent Graph / Wide
0 running · 4 idle · 0 unknown
┌──────────────────────┐    ┌──────────────────────┐    ┌──────────────────────┐
│ build                │─┬──│ explore              │────│ grand                │
│ ○ idle               │ │  │ ○ idle               │    │ ○ idle               │
│ sel: synthetic-model │ │  │ sel: synthetic-model │    │ sel: synthetic-model │
│ tools: ?             │ │  │ tools: ?             │    │ tools: ?             │
└──────────────────────┘ │  └──────────────────────┘    └──────────────────────┘
                         │  ┌──────────────────────┐
                         └──│ review               │
                            │ ○ idle               │
                            │ model ?              │
                            │ tools: ?             │
                            └──────────────────────┘
┌─Selected Agent──────────────────────────────────────────────────────────────────┐
│ Agent: build · idle                                                             │
│ Model: [selected] acceptance/synthetic-model                                    │
│ Parent: root                                                                    │
│ Location: same directory                                                        │
│ Elapsed: unknown                                                                │
│ tools: ?                                                                        │
└─────────────────────────────────────────────────────────────────────────────────┘
↑↓/←→ select · Enter session · f full
```

*Example rendered from synthetic sessions.*

With the panel focused:

| Key | Action |
| --- | --- |
| Up / Down | Select the previous or next agent |
| Left / Right | Select the parent or a child |
| `Enter` | Verify the selected session and navigate to it |
| `f` | Toggle fullscreen |

Host controls handle closing, Escape, and resizing.

The layout follows the width of the panel, not of the terminal:

| Panel width (cells) | Layout |
| --- | --- |
| 80 or more | Wide: generations in columns from left to right, or vertical if they do not fit |
| 40–79 | Vertical: indented nodes with connectors |
| 24–39 | Compact vertical nodes |
| Under 24 | Summary counts only |

If boxed nodes cannot fit, such as in a very deep hierarchy, the panel shows a
compact text tree instead. Each row keeps the status, model, location relation,
and Tool state; ancestry too deep to indent is shown as a depth number.

Each node shows the agent name, its status (`●` running, `○` idle, `?`
unknown), and a short model name. The marker states what the name is based on:
`sel:` selected for the session, `cur:` observed in the current run, `last:`
last observed, and `model ?` unknown. A selected model is not evidence of the
model actually used. A `via` line names the provider when the same model ID
appears under different providers, and wraps a long provider name instead of
shortening it. Long model IDs are shortened in the middle, but wrap in full when
two different IDs in the graph would otherwise look the same. The details box
shows the full provider, model ID, and provenance. Every node states its running
Tool count: `tools: ?` means unknown, not zero. Recorded elapsed time and a
location relation other than same directory also appear below the model.

## Features

- Adds a compact Running / Idle / Unknown summary to the Sidebar without
  replacing existing Sidebar content.
- Shows explicit session-parent relationships; this is not a task dependency
  graph (DAG).
- Draws each agent as a boxed node and connects only verified direct
  parent-child pairs.
- Adapts from a wide, generation-by-generation graph to vertical, compact, and
  summary views.
- Keeps the selection by session as data and panel size change.
- Shows the selected agent's model, status, last outcome, elapsed time, parent,
  location relation, and observed Tool information when available. The location
  relation distinguishes same, different, and unknown.
- Distinguishes observed activity from unknown or stale data.
- Has no required Herdr, Justice, Freedom, or tui-compact dependency.

## Configuration

Set `ascii` to `true` to render borders, connectors, and symbols using ASCII
only.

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
- Runtime acceptance is partial, and untested plugin combinations remain
  unverified; unit and static checks do not imply runtime acceptance.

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
