<div align="center">

# orca-codeup

**云效 Codeup / Projex 的 Orca 控制台与 CLI —— MR 评审、工作项流转、变更图，一处搞定**
**An Orca console + CLI for Alibaba Cloud Codeup / Projex — review MRs, move work items, render change diagrams.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node ≥18](https://img.shields.io/badge/node-%E2%89%A518-brightgreen?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero deps](https://img.shields.io/badge/dependencies-0-brightgreen)](cli.mjs)
[![Orca plugin](https://img.shields.io/badge/orca-plugin-≥1.4.215-purple)](orca-plugin.json)
[![Lens renderer](https://img.shields.io/badge/pr--lens-@coldtea%2Fpr--lens--cli-orange)](https://github.com/coldteadotai/pr-lens)

[特性](#-特性--features) · [截图](#-截图--screenshots) · [安装](#-安装--install) · [快速开始](#-快速开始--quick-start) · [变更图 lens](#-变更图-codeup-lens--change-diagrams) · [命令](#-命令--commands) · [环境变量](#环境变量) · [安全](#-安全--security) · [已知限制](#已知限制) · [English](README.en.md)

</div>

---

## ✨ 特性 / Features

| | |
|---|---|
| **MR 全流程** | 列表（冲突 / 未解决评论 / 规模 / WIP 信号）· 详情 · 全量 diff · 建 MR · 评论（全局 / 行内）· 评审通过 · 合并（按仓库能力自动选型） |
| **Projex 工作项** | 需求 / 任务 / 缺陷列表 · 详情 · 状态流转 · 一键认领 |
| **变更图 `codeup lens`** | MR diff → 架构 / 数据流 / 数据模型三张图 → 自包含 HTML 报告；可发布到 `pr-lens/<id>` 分支并回帖到 MR |
| **零依赖 CLI** | 纯 Node ≥18，只 import `node:*`；渲染器走子进程，不进依赖树 |
| **Orca 面板** | 侧栏控制台，按钮后台执行、结果在面板内渲染（表格 / 键值 / ⚠ 警告）；T2 写操作二次确认 |
| **写操作分层** | T1（建 MR / 评论 / 流转 / 认领）直接执行；T2（评审通过 / 合并）危险色确认 + fail-closed |
| **离线降级** | 写操作 4xx 原样带回服务端报错 + 一键转网页（`codeup open mr <id>`） |

## 📸 截图 / Screenshots

<p align="center">
  <img src="docs/assets/panel.png" alt="Orca 侧栏面板" width="280">
  &nbsp;&nbsp;
  <img src="docs/assets/lens-architecture.png" alt="变更图：架构" width="420">
</p>
<p align="center">
  <img src="docs/assets/lens-dataflow.png" alt="变更图：数据流" width="420">
  &nbsp;&nbsp;
  <img src="docs/assets/lens-datamodel@2x.png" alt="变更图：数据模型" width="420">
</p>

> 图例：节点角标 `CHANGED / NEW` = diff 内变更；`unchanged` 节点 = 被牵连但未改的 blast radius。三张图来自同一份 `graph.json`，渲染器为 [pr-lens](https://github.com/coldteadotai/pr-lens)。

## 🔧 安装 / Install

### 前置

- **Node ≥ 18**（CLI 独立运行；Orca 插件模式用 Orca 自带 Node，免装）
- **Orca ≥ 1.4.215**（仅插件模式需要）
- **云效个人访问令牌**（Codeup 读写 + Projex 工作项权限）→ [云效 → 个人设置 → 个人访问令牌](https://account-devops.aliyun.com/settings/personalAccessToken)
- `git`（`mr --diff` / `lens` 需要本地 clone）；`lens --png` 需要 `rsvg-convert`

### 方式 A：仅用 CLI（零依赖，推荐先试这个）

```sh
git clone https://github.com/wop-platform/orca-codeup.git
export PATH="$PWD/orca-codeup:$PATH"        # 或把 cli.mjs 软链到 ~/.local/bin/codeup
codeup selftest
```

### 方式 B：Orca 插件（侧栏面板 + ⌘J 命令）

1. `git clone` 本仓到任意目录，Orca → 设置 → Plugins → 开发者插件路径，添加该目录。
2. 重启 Orca，启用 `dreambt.codeup`（权限：workspace:read / terminal:send / notifications:show）。
3. ⌘J → **Codeup: 重新部署 CLI**（写 `~/.orca-codeup/bin/codeup`，用 Orca 自带 Node）。
4. 终端跑一次 `codeup auth`（读 `$YUNXIAO_ACCESS_TOKEN`，写 `~/.orca-codeup/token`，0600）。
5. 打开 Codeup 面板 → 「环境自检」。

> ⚠️ 基于 Orca pluginApi v1（官方标注 EXPERIMENTAL），Orca 升级可能破坏兼容。

## 🚀 快速开始 / Quick start

```sh
export YUNXIAO_ACCESS_TOKEN=<你的令牌>
codeup selftest                    # token / org / API 连通
codeup mrs                         # 待合并 MR，带冲突 / 评论 / 规模信号
codeup mr 24 --diff                # 详情 + 全量补丁（需在仓库 clone 内）
codeup comment 24 --text 'LGTM'    # T1
codeup workitems --category bug    # 缺陷列表
codeup claim KFPT-58               # 认领：指派给自己 + 流转「处理中」
```

## 📊 变更图 `codeup lens` / Change diagrams

把一次 MR 的 diff 画成**架构 / 数据流 / 数据模型**三张图，输出一份自包含 HTML（SVG 内联、无外链，可整份存档或发群）。

```sh
# 1) 最简：按 diff 目录聚合出架构图（无模型、无 key、diff 不出内网）
codeup lens 24

# 2) 带 --graph：三张图齐全（图文档由 agent 读 diff 生成，见 docs/design/0001-codeup-lens.md）
codeup lens 24 --graph /tmp/graph-24.json --png

# 3) 发布：提交到 pr-lens/24 分支 + 在 MR 发一条带 raw 链接的评论
codeup lens 24 --graph /tmp/graph-24.json --publish

# 跨仓 / 批量：<mrId>@<repo>，repo 为数字 id 或路径后缀；多 MR 额外生成 index.html
codeup lens 24@gtsp-wop-callback 175@gtsp-wop-service
```

| 产物 | 路径 |
|---|---|
| 图文档 | `~/.orca-codeup/lens/<repoId>/<mrId>/graph.json`（`--out DIR` 可改） |
| SVG / PNG | `.../render/*.svg`、`*@2x.png`（`--png`） |
| HTML 报告 | `.../review.html`（多 MR 另有 `~/.orca-codeup/lens/index.html`） |

**自检（falsifier）**：每个节点的 `files[].path` 必须落在 `git diff --name-only base...tip` 内，越界红字告警——图不能说假话。

**图文档从哪来**（三选一，推荐 M1）：

| 模式 | 做法 | 取舍 |
|---|---|---|
| **M1 会话内生成** | agent 读 diff 直接写 `graph.json`（schema 见下方） | diff 不出内网、零 key；需人在场 |
| M2 CLI + 模型 | `pr-lens analyze --provider openai-compatible --base-url <内部网关>` | 无人值守；成本随 diff 线性涨 |
| M3 纯静态 | 不传 `--graph`，按目录聚合 | 确定、免费；只有架构层 |

`graph.json` 最小骨架（完整 schema 由 `pr-lens validate` 即时校验，未知 key 直接拒绝）：

```json
{
  "schemaVersion": "0.3.1", "kind": "graph",
  "title": "MR !24 回调幂等判重",
  "lenses": ["architecture", "data-flow", "data-model"],
  "provenance": { "repo": { "host": "codeup.aliyun.com", "owner": "gtsp/open-platform", "name": "gtsp-wop-callback" }, "base": { "sha": "…", "ref": "develop" }, "head": { "sha": "…", "ref": "feature/x" } },
  "lanes": [{ "id": "l1", "label": "编排与消费" }],
  "nodes": [{ "id": "n1", "label": "CallbackOrchestrator", "kind": "service", "lane": "l1", "delta": "modified", "files": [{ "path": "core/src/main/java/…/CallbackOrchestrator.java" }] }],
  "edges": [{ "id": "e1", "from": "n1", "to": "n2", "kind": "call", "delta": "added" }],
  "flows": [], "dataModel": {}
}
```

关键字段：`node.delta = added|modified|removed|unchanged`（`unchanged` 用来标 blast radius）、`node.files[]`（回指 diff 行）、`edge.emphasis = hero|muted`（标主线）。完整示例：[docs/design/0001-codeup-lens.example-graph.json](docs/design/0001-codeup-lens.example-graph.json)。

## 🧰 命令 / Commands

```
codeup selftest                                  环境自检
codeup auth                                      把 $YUNXIAO_ACCESS_TOKEN 落盘 ~/.orca-codeup/token（0600）
codeup repos                                     组织仓库列表
codeup mrs [--repo R] [--all]                    MR 列表（默认 open）
codeup mr <id> [--repo R] [--diff] [--json]      MR 详情；--diff 全量补丁（本地 clone 免 API）
codeup create-mr [--title T] [--description D] [--source B] [--target B]   建 MR（源=当前分支）
codeup comment <id> --text '...' [--file F --line N]     评论；--file+--line=行内
codeup approve <id> [--note '...']               评审通过（T2）
codeup merge <id> [--type ff-only|no-fast-forward|squash|rebase]   合并（T2）
codeup open mr <id>                              浏览器打开 MR
codeup workitems [--category req|task|bug]       工作项列表
codeup workitem <编号> [--json]                  工作项详情
codeup transition <编号> --status <id|名>         工作项流转（T1）
codeup claim <编号>                              认领（T1）
codeup claim                                     待认领：未指派需求/缺陷前 10 条
codeup lens <id>[@repo]… [--graph G] [--out DIR] [--dir D] [--png] [--publish]   变更图
```

> `<id>` 是 MR 的本地序号（URL 里 `/change/24` 的 24），不是全局 id。跨仓用 `<id>@<repo>` 或 `--repo <数字id|路径后缀>`。

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `YUNXIAO_ACCESS_TOKEN` | ✅ | 云效个人访问令牌 |
| `CODEUP_ORG` | | 组织 id（默认内置；他组织必设） |
| `CODEUP_SPACE` | | Projex 项目 space id |
| `CODEUP_API_BASE` | | API 域（测试桩用） |
| `CODEUP_LENS_ROOTS` | | lens 自动找 clone 的根目录，冒号分隔，默认 `~/sources` |
| `CODEUP_PR_LENS_BIN` | | 预装的 `pr-lens` 可执行路径；缺省 `npx --yes @coldtea/pr-lens-cli`（首次联网） |

## 🔒 安全 / Security

- 令牌只走 `x-yunxiao-token` 头；`codeup auth` 落盘 `~/.orca-codeup/token` 权限 0600，worker 只读、面板零接触（[ADR-0001](docs/adr/0001-panel-dashboard-data-channel.md)）。
- T2 操作（评审通过 / 合并）：面板二次确认；CLI 缺省按仓库能力自动选合并方式，**预读失败不猜默认**（fail-closed），要求显式 `--type` 或转网页。
- `lens` 不把 diff 发给任何模型供应商：M1 / M3 全程本地；只有你显式选 M2 才会出网。
- 渲染器 `@coldtea/pr-lens-cli` 为 MIT 开源、纯本地渲染；输出 SVG 无 script、无外链。

## 已知限制

- 基于 Orca pluginApi v1（EXPERIMENTAL）；面板能力受宿主版本影响。
- 列表深分页窗口：MR 最多 200 条、仓库 300 条。
- 工作项只在单个 space（`--space` / `CODEUP_SPACE`）。
- `mr --diff` 与 `lens` 需要对应仓库的本地 clone。
- 已合并 MR 的 `lens`：目标分支已含该提交，diff 为空，会直接报错；请用 `--graph` 指向合入前保存的图文档。
- Orca「任务」模块无法由插件贡献（宿主 provider 为封闭联合），Codeup 入口 = 侧栏面板 + ⌘J 命令 + CLI。

## 📁 仓库结构

```
cli.mjs            CLI（纯 Node，零依赖）—— 所有数据面逻辑
main.mjs           Orca 插件 worker：部署 CLI wrapper、注册 cli.run 通道、⌘J 命令
panel.html         Orca 侧栏面板
orca-plugin.json   Orca 插件清单
docs/adr/          架构决策记录
docs/design/       设计文档（lens 数据契约、发布层选型、示例图文档）
```

## 🤝 贡献 / Contributing

- 提交遵循 [Conventional Commits](https://www.conventionalcommits.org/)；中文正文可。
- `cli.mjs` 必须保持零依赖（只 `node:*`）；新命令同步更新 `USAGE` 与本 README。
- 改 `lens` 相关行为时同步 `docs/design/0001-codeup-lens.md`。

## License

[MIT](LICENSE) © dreambt
