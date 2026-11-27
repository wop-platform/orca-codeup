<div align="center">

# orca-codeup

**An Orca console + CLI for Alibaba Cloud Codeup / Projex — review MRs, move work items, render change diagrams.**
**云效 Codeup / Projex 的 Orca 控制台与 CLI —— MR 评审、工作项流转、变更图，一处搞定。**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node ≥18](https://img.shields.io/badge/node-%E2%89%A518-brightgreen?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero deps](https://img.shields.io/badge/dependencies-0-brightgreen)](cli.mjs)
[![Orca plugin](https://img.shields.io/badge/orca-plugin-≥1.4.215-purple)](orca-plugin.json)
[![Lens renderer](https://img.shields.io/badge/pr--lens-@coldtea%2Fpr--lens--cli-orange)](https://github.com/coldteadotai/pr-lens)

[Features](#-features) · [Screenshots](#-screenshots) · [Install](#-install) · [Quick start](#-quick-start) · [Change diagrams (`codeup lens`)](#-change-diagrams-codeup-lens) · [Commands](#-commands) · [Environment](#environment) · [Security](#-security) · [Limitations](#known-limitations) · [中文](README.md)

</div>

---

## ✨ Features

| | |
|---|---|
| **Full MR workflow** | List (conflict / unresolved-comment / size / WIP signals) · detail · full diff · create · comment (global / inline) · approve · merge (type auto-selected from repo capability) |
| **Projex work items** | Requirements / tasks / bugs · detail · status transition · one-shot claim |
| **Change diagrams `codeup lens`** | MR diff → architecture / data-flow / data-model diagrams → self-contained HTML; optional publish to a `pr-lens/<id>` branch + MR comment |
| **Zero-dependency CLI** | Plain Node ≥18, `node:*` imports only; the renderer runs as a subprocess and never enters the dependency tree |
| **Orca panel** | Sidebar console; buttons run in the background and render results in-panel (tables / key-value / ⚠ warnings); T2 writes require confirmation |
| **Write tiering** | T1 (create MR / comment / transition / claim) executes directly; T2 (approve / merge) uses danger-styled confirmation + fail-closed |
| **Graceful degradation** | 4xx on writes surfaces the server error verbatim + one-shot web fallback (`codeup open mr <id>`) |

## 📸 Screenshots

<p align="center">
  <img src="docs/assets/panel.png" alt="Orca sidebar panel" width="280">
  &nbsp;&nbsp;
  <img src="docs/assets/lens-architecture.png" alt="Change diagram: architecture" width="420">
</p>
<p align="center">
  <img src="docs/assets/lens-dataflow.png" alt="Change diagram: data flow" width="420">
  &nbsp;&nbsp;
  <img src="docs/assets/lens-datamodel@2x.png" alt="Change diagram: data model" width="420">
</p>

> Legend: node badges `CHANGED / NEW` = touched by the diff; `unchanged` nodes = blast radius (affected but not modified). All three diagrams come from one `graph.json`, rendered by [pr-lens](https://github.com/coldteadotai/pr-lens).

## 🔧 Install

### Prerequisites

- **Node ≥ 18** for the CLI (the Orca plugin mode uses Orca's bundled Node — no install)
- **Orca ≥ 1.4.215** (plugin mode only)
- An **Alibaba Cloud DevOps personal access token** with Codeup read/write + Projex work-item permissions
- `git` (`mr --diff` / `lens` need a local clone); `rsvg-convert` for `lens --png`

### Option A — CLI only (zero deps, try this first)

```sh
git clone https://github.com/wop-platform/orca-codeup.git
export PATH="$PWD/orca-codeup:$PATH"        # or symlink cli.mjs to ~/.local/bin/codeup
codeup selftest
```

### Option B — Orca plugin (sidebar panel + ⌘J commands)

1. Clone this repo anywhere; Orca → Settings → Plugins → Developer plugin paths → add that directory.
2. Restart Orca and enable `dreambt.codeup` (permissions: workspace:read / terminal:send / notifications:show).
3. ⌘J → **Codeup: redeploy CLI** (writes `~/.orca-codeup/bin/codeup`, runs on Orca's bundled Node).
4. Run `codeup auth` once in a terminal (reads `$YUNXIAO_ACCESS_TOKEN`, writes `~/.orca-codeup/token`, mode 0600).
5. Open the Codeup panel → **Self test**.

> ⚠️ Built on Orca pluginApi v1 (marked EXPERIMENTAL by upstream); Orca upgrades may break compatibility.

## 🚀 Quick start

```sh
export YUNXIAO_ACCESS_TOKEN=<your token>
codeup selftest                    # token / org / API reachability
codeup mrs                         # open MRs with conflict / comment / size signals
codeup mr 24 --diff                # detail + full patch (run inside the repo clone)
codeup comment 24 --text 'LGTM'    # T1
codeup workitems --category bug    # bug list
codeup claim KFPT-58               # claim: assign to self + move to "In progress"
```

## 📊 Change diagrams (`codeup lens`)

Turn one MR's diff into **architecture / data-flow / data-model** diagrams and a self-contained HTML report (inline SVG, no external refs — archive it or drop it into a chat).

```sh
# 1) Minimal: architecture diagram aggregated from diff directories (no model, no key, diff never leaves your machine)
codeup lens 24

# 2) With --graph: all three diagrams (graph document authored by an agent reading the diff; see docs/design/0001-codeup-lens.md)
codeup lens 24 --graph /tmp/graph-24.json --png

# 3) Publish: commit to branch pr-lens/24 + post an MR comment with raw links
codeup lens 24 --graph /tmp/graph-24.json --publish

# Cross-repo / batch: <mrId>@<repo> (numeric id or path suffix); >1 MR also writes index.html
codeup lens 24@gtsp-wop-callback 175@gtsp-wop-service
```

| Artifact | Path |
|---|---|
| Graph document | `~/.orca-codeup/lens/<repoId>/<mrId>/graph.json` (override with `--out DIR`) |
| SVG / PNG | `.../render/*.svg`, `*@2x.png` (with `--png`) |
| HTML report | `.../review.html` (multi-MR runs also write `~/.orca-codeup/lens/index.html`) |

**Self-check (falsifier)**: every node's `files[].path` must be inside `git diff --name-only base...tip`; strays are flagged in red — the diagram is not allowed to lie.

**Where the graph document comes from** (three modes; M1 recommended):

| Mode | How | Trade-off |
|---|---|---|
| **M1 In-session** | An agent reads the diff and writes `graph.json` (schema below) | Diff never leaves the intranet, zero key; needs a human in the loop |
| M2 CLI + model | `pr-lens analyze --provider openai-compatible --base-url <internal gateway>` | Unattended; cost scales linearly with diff size |
| M3 Static | No `--graph`; aggregate by directory | Deterministic, free; architecture layer only |

Minimal `graph.json` skeleton (the full schema is validated on the fly by `pr-lens validate`; unknown keys are rejected):

```json
{
  "schemaVersion": "0.3.1", "kind": "graph",
  "title": "MR !24 callback idempotency",
  "lenses": ["architecture", "data-flow", "data-model"],
  "provenance": { "repo": { "host": "codeup.aliyun.com", "owner": "gtsp/open-platform", "name": "gtsp-wop-callback" }, "base": { "sha": "…", "ref": "develop" }, "head": { "sha": "…", "ref": "feature/x" } },
  "lanes": [{ "id": "l1", "label": "Orchestration" }],
  "nodes": [{ "id": "n1", "label": "CallbackOrchestrator", "kind": "service", "lane": "l1", "delta": "modified", "files": [{ "path": "core/src/main/java/…/CallbackOrchestrator.java" }] }],
  "edges": [{ "id": "e1", "from": "n1", "to": "n2", "kind": "call", "delta": "added" }],
  "flows": [], "dataModel": {}
}
```

Key fields: `node.delta = added|modified|removed|unchanged` (`unchanged` marks blast radius), `node.files[]` (points back to diff lines), `edge.emphasis = hero|muted` (highlights the main path). Full example: [docs/design/0001-codeup-lens.example-graph.json](docs/design/0001-codeup-lens.example-graph.json).

## 🧰 Commands

```
codeup selftest                                  environment self-test
codeup auth                                      persist $YUNXIAO_ACCESS_TOKEN to ~/.orca-codeup/token (0600)
codeup repos                                     org repositories
codeup mrs [--repo R] [--all]                    MR list (open by default)
codeup mr <id> [--repo R] [--diff] [--json]      MR detail; --diff full patch (local clone, no API)
codeup create-mr [--title T] [--source B] [--target B]   create MR (source = current branch)
codeup comment <id> --text '...' [--file F --line N]     comment; --file + --line = inline
codeup approve <id> [--note '...']               approve (T2)
codeup merge <id> [--type ff-only|no-fast-forward|squash|rebase]   merge (T2)
codeup open mr <id>                              open MR in browser
codeup workitems [--category req|task|bug]       work items
codeup workitem <serial> [--json]                work item detail
codeup transition <serial> --status <id|name>    transition (T1)
codeup claim <serial>                            claim (T1)
codeup claim                                     unassigned requirements/bugs, top 10
codeup lens <id>[@repo]… [--graph G] [--out DIR] [--dir D] [--png] [--publish]   change diagrams
```

> `<id>` is the MR's local number (the `24` in `/change/24`), not a global id. Cross-repo: `<id>@<repo>` or `--repo <numeric id|path suffix>`.

## Environment

| Variable | Required | Description |
|---|---|---|
| `YUNXIAO_ACCESS_TOKEN` | ✅ | DevOps personal access token |
| `CODEUP_ORG` | | Organization id (built-in default; required for other orgs) |
| `CODEUP_SPACE` | | Projex space id |
| `CODEUP_API_BASE` | | API base (test doubles) |
| `CODEUP_LENS_ROOTS` | | Colon-separated roots for lens clone discovery, default `~/sources` |
| `CODEUP_PR_LENS_BIN` | | Pre-installed `pr-lens` binary; default `npx --yes @coldtea/pr-lens-cli` (network on first run) |

## 🔒 Security

- Token only ever travels in the `x-yunxiao-token` header; `codeup auth` persists it to `~/.orca-codeup/token` mode 0600 — worker read-only, panel never touches it ([ADR-0001](docs/adr/0001-panel-dashboard-data-channel.md)).
- T2 operations (approve / merge): panel confirmation; the CLI picks the merge type from repository capability and **refuses to guess on lookup failure** (fail-closed) — pass `--type` explicitly or fall back to the web UI.
- `lens` never sends the diff to a model provider: M1 / M3 are fully local; only an explicit M2 goes out.
- The renderer `@coldtea/pr-lens-cli` is MIT, renders locally, and emits SVG with no scripts and no external refs.

## Known limitations

- Built on Orca pluginApi v1 (EXPERIMENTAL); panel capabilities depend on the host version.
- Deep-pagination windows: up to 200 MRs, 300 repositories.
- Work items are scoped to a single space (`--space` / `CODEUP_SPACE`).
- `mr --diff` and `lens` need a local clone of the target repo.
- `lens` on an already-merged MR: the target branch already contains the commits, the diff is empty, and the command fails fast — pass `--graph` with a graph document saved before merge.
- Orca's built-in Tasks module cannot be fed by plugins (closed provider union); the Codeup entry points are the sidebar panel + ⌘J commands + CLI.

## 📁 Repository layout

```
cli.mjs            CLI (plain Node, zero deps) — all data-plane logic
main.mjs           Orca plugin worker: deploys the CLI wrapper, registers the cli.run channel, ⌘J commands
panel.html         Orca sidebar panel
orca-plugin.json   Orca plugin manifest
docs/adr/          Architecture decision records
docs/design/       Design docs (lens data contract, publishing options, example graph)
```

## 🤝 Contributing

- Commits follow [Conventional Commits](https://www.conventionalcommits.org/); Chinese bodies are fine.
- `cli.mjs` must stay zero-dependency (`node:*` only); new commands update `USAGE` and this README.
- Changes to `lens` behavior update `docs/design/0001-codeup-lens.md` too.

## License

[MIT](LICENSE) © dreambt
